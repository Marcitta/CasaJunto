/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-B.1A / G3-B.1A-HF1
 * Infraestrutura Operacional da Auditoria Administrativa Read-Only e Store Persistente CAS em GCS.
 *
 * ESCOPO ESTRITO DO GATE G3-B.1A-HF1:
 * - Implementação, hardening, documentação e validação LOCAL apenas.
 * - REMOTE_EXECUTION_ENABLED === false e G3B_OPERATIONAL_REMOTE_GATE_ENABLED === false.
 * - PROIBIDO ler/gravar Firestore real, criar bucket/SA/IAM real, publicar rules ou gerar credenciais reais.
 * - Harness de testes locais e mocks isolados exclusivamente em src/tests/ (excluído do build lib/).
 * - ZERO métodos de escrita no Firestore e ZERO vazamento de PII/IDs/tokens em erros ou logs.
 */

import {
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyLike
} from 'node:crypto';
import {
  ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE,
  CANONICAL_DATABASE_ID,
  CANONICAL_PROJECT_ID,
  EXPECTED_REMOTE_AUDIT_PURPOSE,
  FAMILY_REQUIRED_PROJECTION_FIELDS,
  MEMBER_REQUIRED_PROJECTION_FIELDS,
  MEMBERSHIP_REQUIRED_PROJECTION_FIELDS,
  RECOMMENDED_FIRST_REAL_AUDIT_LIMITS,
  REMOTE_EXECUTION_ENABLED,
  ReadOnlyAuditDataReader,
  ReadOnlyPageResult,
  ReadOnlyReaderMetadata,
  RemoteAuthorizationContract,
  RemoteExecutionNotAuthorizedError,
  RemoteRuntimeIdentityResult,
  SingleUseExecutionStore,
  SingleUseReservationInput,
  SingleUseReservationResult,
  resolveAuditExecutionLimits,
  validateRemoteAuthorizationContract,
  validateRemoteRuntimeIamPreflight,
  type AuditExecutionLimits,
  type ResolvedAuditExecutionLimits
} from './membershipReadOnlyAuditArchitecture';
import {
  CANONICAL_DATABASE_ID as TOOL_CANONICAL_DATABASE_ID,
  SyntheticMembershipRecord
} from './membershipAuditTool';

/**
 * Trava rígida adicional específica do fluxo operacional G3-B.
 * Somada a REMOTE_EXECUTION_ENABLED === false, bloqueia incondicionalmente qualquer execução real neste gate.
 */
export const G3B_OPERATIONAL_REMOTE_GATE_ENABLED = false as const;

export const G3B_CAS_OBJECT_PREFIX = 'g3b-single-use-authorizations/v1' as const;
export const G3B_CAS_MIN_RETENTION_SECONDS = 7200 as const;

export const G3B_RECOMMENDED_INITIAL_LIMITS: ResolvedAuditExecutionLimits = RECOMMENDED_FIRST_REAL_AUDIT_LIMITS;

export const G3B_REFERENCE_IDENTITIES = Object.freeze({
  issuerIdentity: 'casajunto-g3b-auth-issuer@casajunto.internal',
  controlPlaneCasIdentity: 'casajunto-g3b-cas-controller@trusty-coder-386311.iam.gserviceaccount.com',
  readOnlyAuditorIdentity: 'casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com',
  iamPreflightInspectorIdentity: 'casajunto-g3b-iam-inspector@trusty-coder-386311.iam.gserviceaccount.com'
});

/**
 * Digests conhecidos de ARQUIVOS individuais (NÃO são commits Git completos).
 * Utilizado pela trava Bloco B.1 para impedir confusão entre hash de arquivo revisado e commit SHA aprovado.
 */
export const KNOWN_NON_COMMIT_FILE_DIGESTS = Object.freeze([
  '215dd6e2f25d7684a3e7acbb05c4a1e03350d944',
  'c482e1af00a496d877f58fede9d81cc43d61f7b3',
  '93aadd3ab56d8eb796ba607c8ca220f1b1b6a1632fada74ad760da6c75e4bdc9'
]);

const GIT_FULL_COMMIT_SHA_REGEX = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
const SAFE_CAS_SEGMENT_REGEX = /^[A-Za-z0-9._-]{1,128}$/;

export const AUTHORIZED_COMBINED_IAM_EVIDENCE_SOURCES = Object.freeze([
  'CLOUD_ASSET_ANALYZER_PLUS_POLICY_TROUBLESHOOTER',
  'CLOUD_ASSET_AND_POLICY_TROUBLESHOOTER'
]);

export const AUTHORIZED_CAS_INFRA_EVIDENCE_SOURCES = Object.freeze([
  'GCS_BUCKET_METADATA_AND_IAM_POLICY_INSPECTOR'
]);

export const FORBIDDEN_CAS_STORE_KINDS = Object.freeze([
  'LOCAL_TEST_PERSISTENT_MOCK_STORE',
  'EPHEMERAL_IN_MEMORY_ONLY'
]);

const IAM_PREFLIGHT_MAX_AGE_MS = 30 * 60 * 1000;
const MAX_CONTRACT_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Registro privado em memória para instâncias genuínas de CloudStorageSingleUseExecutionStore.
 * Impede que objetos planos falsificados reivindiquem storeKind='EXTERNAL_PERSISTENT_CAS_STORE'.
 */
const AUTHENTIC_CAS_STORES: CloudStorageSingleUseExecutionStore[] = [];

// ---------------------------------------------------------------------------
// Bloco A — Relógio Confiável e Rejeição de Relógio Arbitrário no Fluxo Operacional
// ---------------------------------------------------------------------------

/**
 * Relógio autoritativo do sistema para o fluxo operacional.
 * Rejeita explicitamente qualquer override de relógio/horário passado pelo executor.
 */
export function getOperationalTrustedNowMs(inputRecord?: unknown): number {
  if (inputRecord && typeof inputRecord === 'object') {
    const rec = inputRecord as Record<string, unknown>;
    if (
      rec.now !== undefined ||
      rec.clock !== undefined ||
      rec.getClockNowMs !== undefined ||
      rec.nowMs !== undefined
    ) {
      throw new RemoteExecutionNotAuthorizedError(
        'EXPIRED_OR_INVALID_TIMESTAMP',
        'Horário ou relógio arbitrário fornecido pelo executor é estritamente proibido no fluxo operacional.'
      );
    }
  }
  return Date.now();
}

// ---------------------------------------------------------------------------
// Bloco C — Detecção Estrutural de Dependências Reais GCP/SDK (Não Apenas Flags Booleanas)
// ---------------------------------------------------------------------------

const REAL_GCP_CONSTRUCTOR_PATTERN =
  /Firestore|Storage|GoogleAuth|IAMCredentials|AssetService|PolicyTroubleshooter|SecretManager/i;
const REAL_GCP_ENDPOINT_PATTERN =
  /googleapis\.com|firestore\.googleapis\.com|storage\.googleapis\.com|iam\.googleapis\.com|cloudasset\.googleapis\.com|metadata\.google\.internal/i;

function inspectValueForRealGcpDependency(value: unknown, seen: unknown[] = [], depth = 0): string | null {
  if (value === null || value === undefined || depth > 4) {
    return null;
  }
  if (typeof value === 'string') {
    if (REAL_GCP_ENDPOINT_PATTERN.test(value)) {
      return 'REAL_GCP_ENDPOINT_STRING';
    }
    return null;
  }
  if (typeof value !== 'object' && typeof value !== 'function') {
    return null;
  }
  if (seen.includes(value)) {
    return null;
  }
  seen.push(value);

  const rec = value as Record<string, unknown>;
  const ctorName =
    typeof (value as { constructor?: { name?: unknown } }).constructor?.name === 'string'
      ? String((value as { constructor?: { name?: unknown } }).constructor?.name)
      : '';
  if (
    ctorName &&
    ctorName !== 'Object' &&
    ctorName !== 'Array' &&
    ctorName !== 'CloudStorageSingleUseExecutionStore' &&
    ctorName !== 'RemoteFirestoreReadOnlyAuditReader' &&
    REAL_GCP_CONSTRUCTOR_PATTERN.test(ctorName)
  ) {
    return 'REAL_GCP_SDK_INSTANCE';
  }

  if (
    rec.isLiveRemoteTransport === true ||
    rec.isLiveGcpHttpTransport === true ||
    rec.isLiveGcpInfraApi === true
  ) {
    return 'LIVE_TRANSPORT_MARKER';
  }

  // Assinatura estrutural de cliente Firebase Admin / @google-cloud/firestore real ou GoogleAuth real
  if (
    typeof rec.getAccessToken === 'function' ||
    typeof rec.getRequestHeaders === 'function' ||
    typeof rec.authorizeRequest === 'function' ||
    (rec._settings !== undefined && typeof rec.collection === 'function') ||
    (rec._firestoreClient !== undefined) ||
    (typeof rec.collection === 'function' && typeof rec.runTransaction === 'function')
  ) {
    return 'REAL_SDK_OR_CREDENTIAL_CLIENT';
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      const hit = inspectValueForRealGcpDependency(item, seen, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  for (const key of Object.keys(rec)) {
    if (key === 'trustedEd25519PublicKeysByIssuer' || key === 'hmacPseudonymizationKey') {
      continue;
    }
    const val = rec[key];
    if (typeof val === 'string' && REAL_GCP_ENDPOINT_PATTERN.test(val)) {
      return 'REAL_GCP_ENDPOINT_PROPERTY';
    }
    if (val && typeof val === 'object') {
      const nested = inspectValueForRealGcpDependency(val, seen, depth + 1);
      if (nested) return nested;
    }
  }

  return null;
}

/**
 * Bloco C — Verifica estruturalmente (sem depender apenas de booleano autodeclarado) se alguma
 * dependência real do GCP, credencial ADC, endpoint de nuvem ou SDK oficial foi fornecida enquanto os gates estão travados.
 * Deve executar ANTES de acionar verificadores, preflight, CAS, credenciais, SDK ou rede.
 */
export function assertNoRealGcpDependenciesWhenGateDisabled(params: {
  env?: NodeJS.ProcessEnv;
  dependencies: ReadonlyArray<unknown>;
  onLiveCredentialOrSdkAttempted?: () => void;
}): void {
  if (REMOTE_EXECUTION_ENABLED && G3B_OPERATIONAL_REMOTE_GATE_ENABLED) {
    return;
  }

  const env = params.env ?? process.env;
  if (
    (typeof env.GOOGLE_APPLICATION_CREDENTIALS === 'string' && env.GOOGLE_APPLICATION_CREDENTIALS.trim().length > 0) ||
    (typeof env.GCE_METADATA_HOST === 'string' && env.GCE_METADATA_HOST.trim().length > 0) ||
    (typeof env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE === 'string' && env.CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE.trim().length > 0)
  ) {
    params.onLiveCredentialOrSdkAttempted?.();
    throw new RemoteExecutionNotAuthorizedError(
      'GATE_G3A_REMOTE_DISABLED',
      'Credenciais ou variáveis de ambiente reais de GCP são proibidas neste gate local.'
    );
  }

  for (const dep of params.dependencies) {
    const detection = inspectValueForRealGcpDependency(dep);
    if (detection !== null) {
      params.onLiveCredentialOrSdkAttempted?.();
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Dependência real de GCP, SDK administrativo ou transporte de nuvem bloqueada neste gate local.'
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Bloco B.1 — Verificação Obrigatória de Commit SHA + Proveniência de Artefato
// ---------------------------------------------------------------------------

export interface RuntimeArtifactProvenance {
  readonly verifiedViaExternalBuildProvenance: boolean;
  readonly gitCommitSha: string;
  readonly isGitWorkingTreeClean: boolean;
  readonly artifactSha256: string;
  readonly provenanceSource: string;
  readonly declaredSelfReportedByExecutor?: boolean;
}

export interface OperationalRemoteAuthorizationContract extends RemoteAuthorizationContract {
  readonly controlPlaneIdentity: string;
  readonly artifactSha256: string;
  readonly limits: ResolvedAuditExecutionLimits;
}

export interface OperationalTrustedPolicy {
  readonly expectedProjectId?: string;
  readonly expectedDatabaseId?: string;
  readonly trustedIssuerIdentities: readonly string[];
  readonly trustedEd25519PublicKeysByIssuer: Readonly<Record<string, KeyLike | string | Buffer>>;
  readonly expectedAdminIdentity: string;
  readonly expectedControlPlaneIdentity: string;
  readonly expectedIamInspectorPrincipals: readonly string[];
  readonly approvedGitCommitSha: string;
  readonly approvedArtifactSha256: string;
  readonly expectedCasBucketName: string;
  readonly minCasRetentionSeconds?: number;
  readonly requiredLimitsCeiling: ResolvedAuditExecutionLimits;
  readonly hmacPseudonymizationKey: string | Buffer;
}

function canonicalOperationalSigningPayload(
  contract: Omit<OperationalRemoteAuthorizationContract, 'signature'>
): string {
  const sortedScope = [...contract.collectionScope].sort();
  return JSON.stringify({
    authorizationId: contract.authorizationId,
    projectId: contract.projectId,
    databaseId: contract.databaseId,
    purpose: contract.purpose,
    collectionScope: sortedScope,
    issuerIdentity: contract.issuerIdentity,
    expectedAdminIdentity: contract.expectedAdminIdentity,
    controlPlaneIdentity: contract.controlPlaneIdentity,
    issuedAt: contract.issuedAt,
    expiresAt: contract.expiresAt,
    executionId: contract.executionId,
    codeVersion: contract.codeVersion,
    artifactSha256: contract.artifactSha256,
    limits: {
      pageSize: contract.limits.pageSize,
      maxDocuments: contract.limits.maxDocuments,
      maxFamilies: contract.limits.maxFamilies,
      maxDurationMs: contract.limits.maxDurationMs,
      requestTimeoutMs: contract.limits.requestTimeoutMs,
      maxConcurrency: contract.limits.maxConcurrency,
      maxRetries: contract.limits.maxRetries,
      maxQueries: contract.limits.maxQueries,
      maxAttempts: contract.limits.maxAttempts
    },
    signatureAlgorithm: contract.signatureAlgorithm
  });
}

export function createOperationalEd25519Signature(
  contractWithoutSig: Omit<OperationalRemoteAuthorizationContract, 'signature'>,
  privateKey: KeyLike | string | Buffer
): string {
  const payload = Buffer.from(canonicalOperationalSigningPayload(contractWithoutSig), 'utf8');
  return cryptoSign(null, payload, privateKey).toString('base64');
}

export function verifyOperationalEd25519Signature(
  contract: OperationalRemoteAuthorizationContract,
  trustedPublicKey: KeyLike | string | Buffer
): boolean {
  if (contract.signatureAlgorithm !== 'ED25519') {
    return false;
  }
  if (typeof contract.signature !== 'string' || contract.signature.trim().length === 0) {
    return false;
  }
  try {
    const sigBuf = Buffer.from(contract.signature, 'base64');
    if (sigBuf.length === 0) {
      return false;
    }
    const { signature: _ignored, ...unsigned } = contract;
    const payload = Buffer.from(canonicalOperationalSigningPayload(unsigned), 'utf8');
    return cryptoVerify(null, payload, trustedPublicKey, sigBuf);
  } catch {
    return false;
  }
}

export function validateOperationalEnvironmentAndFlags(params: {
  env?: NodeJS.ProcessEnv;
  rawInputFlags?: Record<string, unknown>;
}): void {
  const env = params.env ?? process.env;
  const rawFlags = params.rawInputFlags ?? {};

  if (
    'allowRemoteReadOnly' in rawFlags ||
    'authorizedReadOnlyTicket' in rawFlags ||
    'ticket' in rawFlags ||
    env.ALLOW_REMOTE_READONLY !== undefined ||
    env.G3B_ALLOW_REMOTE !== undefined ||
    env.CASAJUNTO_ALLOW_REMOTE_AUDIT !== undefined
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Flags simples ou variáveis de ambiente de bypass remoto são proibidas.'
    );
  }
  if (env.FIRESTORE_EMULATOR_HOST !== undefined && env.FIRESTORE_EMULATOR_HOST.trim().length > 0) {
    throw new RemoteExecutionNotAuthorizedError(
      'EMULATOR_CONFIG_IN_REMOTE_MODE',
      'FIRESTORE_EMULATOR_HOST não pode estar definido no fluxo operacional remoto.'
    );
  }
}

export function assertValidOperationalTrustedPolicy(policy: OperationalTrustedPolicy | null | undefined): void {
  if (!policy || typeof policy !== 'object') {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Política operacional confiável ausente.'
    );
  }
  if (
    policy.expectedProjectId !== undefined &&
    policy.expectedProjectId !== CANONICAL_PROJECT_ID
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'PROJECT_MISMATCH',
      'projectId na política confiável diverge do projeto canônico.'
    );
  }
  if (
    policy.expectedDatabaseId !== undefined &&
    policy.expectedDatabaseId !== CANONICAL_DATABASE_ID
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'DATABASE_MISMATCH',
      'databaseId na política confiável diverge do banco canônico.'
    );
  }
  if (typeof policy.expectedCasBucketName !== 'string' || policy.expectedCasBucketName.trim().length === 0) {
    throw new RemoteExecutionNotAuthorizedError(
      'CAS_BUCKET_MISMATCH',
      'Bucket CAS esperado não configurado na política confiável.'
    );
  }
  if (
    typeof policy.expectedAdminIdentity !== 'string' ||
    policy.expectedAdminIdentity.trim().length === 0 ||
    typeof policy.expectedControlPlaneIdentity !== 'string' ||
    policy.expectedControlPlaneIdentity.trim().length === 0
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Identidades esperadas ausentes na política confiável.'
    );
  }
  if (policy.expectedAdminIdentity.trim().toLowerCase() === policy.expectedControlPlaneIdentity.trim().toLowerCase()) {
    throw new RemoteExecutionNotAuthorizedError(
      'ISSUER_EXECUTOR_SEPARATION_VIOLATION',
      'Política confiável deve manter identidades executora e control-plane estritamente distintas.'
    );
  }
}

export async function validateOperationalContractAndThreeIdentities(params: {
  contract: OperationalRemoteAuthorizationContract | null | undefined;
  trustedPolicy: OperationalTrustedPolicy;
  rawInputFlags?: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
  /** Uso interno exclusivo do harness local de testes; fluxo operacional valida ausência de override do executor. */
  trustedClockNowMsOverride?: number;
}): Promise<OperationalRemoteAuthorizationContract> {
  if (params.trustedClockNowMsOverride === undefined) {
    getOperationalTrustedNowMs(params);
  }
  assertValidOperationalTrustedPolicy(params.trustedPolicy);
  const env = params.env ?? process.env;
  const c = params.contract;
  if (!c || typeof c !== 'object') {
    throw new RemoteExecutionNotAuthorizedError(
      'MISSING_OR_MALFORMED_CONTRACT',
      'Contrato operacional de autorização remota ausente.'
    );
  }

  const policy = params.trustedPolicy;
  const issuerNormalized = typeof c.issuerIdentity === 'string' ? c.issuerIdentity.trim() : '';
  const adminNormalized = typeof c.expectedAdminIdentity === 'string' ? c.expectedAdminIdentity.trim() : '';
  const controlNormalized = typeof c.controlPlaneIdentity === 'string' ? c.controlPlaneIdentity.trim() : '';

  if (
    !issuerNormalized ||
    !adminNormalized ||
    !controlNormalized ||
    !policy.trustedIssuerIdentities.includes(issuerNormalized) ||
    adminNormalized !== policy.expectedAdminIdentity ||
    controlNormalized !== policy.expectedControlPlaneIdentity
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Identidades emissor / control-plane / auditora read-only inválidas ou divergentes da política confiável.'
    );
  }

  if (
    issuerNormalized.toLowerCase() === adminNormalized.toLowerCase() ||
    issuerNormalized.toLowerCase() === controlNormalized.toLowerCase() ||
    controlNormalized.toLowerCase() === adminNormalized.toLowerCase()
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'ISSUER_EXECUTOR_SEPARATION_VIOLATION',
      'As 3 identidades operacionais (Emissor, Control-Plane CAS e Executor Read-Only) devem ser estritamente distintas.'
    );
  }

  const trustedPublicKey = policy.trustedEd25519PublicKeysByIssuer[issuerNormalized];
  if (!trustedPublicKey) {
    throw new RemoteExecutionNotAuthorizedError(
      'INVALID_SIGNATURE',
      'Nenhuma chave pública ED25519 confiável configurada para o emissor.'
    );
  }

  const clockNowMs = params.trustedClockNowMsOverride ?? getOperationalTrustedNowMs();
  await validateRemoteAuthorizationContract({
    contract: c,
    verifier: {
      verifySignature(contractToVerify) {
        return verifyOperationalEd25519Signature(
          contractToVerify as OperationalRemoteAuthorizationContract,
          trustedPublicKey
        );
      }
    },
    now: new Date(clockNowMs),
    rawInputFlags: params.rawInputFlags,
    env
  });

  if (c.purpose !== EXPECTED_REMOTE_AUDIT_PURPOSE) {
    throw new RemoteExecutionNotAuthorizedError('PURPOSE_MISMATCH', 'Finalidade inválida.');
  }
  if (c.collectionScope.some(item => !(ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE as readonly string[]).includes(item))) {
    throw new RemoteExecutionNotAuthorizedError('SCOPE_MISMATCH', 'Escopo fora da allowlist.');
  }

  return c;
}

export function verifyOperationalCodeProvenance(params: {
  expectedCodeVersion: string | undefined | null;
  contractCodeVersion: string | undefined | null;
  contractArtifactSha256: string | undefined | null;
  runtimeProvenance: RuntimeArtifactProvenance | null | undefined;
  trustedPolicy: OperationalTrustedPolicy;
}): void {
  const expectedSha = typeof params.expectedCodeVersion === 'string' ? params.expectedCodeVersion.trim() : '';
  const approvedSha = params.trustedPolicy.approvedGitCommitSha.trim();

  if (!expectedSha || !GIT_FULL_COMMIT_SHA_REGEX.test(expectedSha)) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'expectedCodeVersion obrigatório e deve ser o SHA completo do commit Git aprovado (40 ou 64 hexadecimais).'
    );
  }

  if (KNOWN_NON_COMMIT_FILE_DIGESTS.includes(expectedSha.toLowerCase())) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'Digest informado corresponde a hash de arquivo isolado, não a SHA completo do commit Git aprovado.'
    );
  }

  if (!GIT_FULL_COMMIT_SHA_REGEX.test(approvedSha)) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'Política confiável sem approvedGitCommitSha válido.'
    );
  }

  if (expectedSha !== approvedSha) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'expectedCodeVersion diverge do commit Git aprovado na política confiável.'
    );
  }

  if (!params.contractCodeVersion || params.contractCodeVersion.trim() !== approvedSha) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'codeVersion do contrato ausente ou divergente do commit Git aprovado.'
    );
  }

  const prov = params.runtimeProvenance;
  if (!prov || typeof prov !== 'object') {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'Evidência de proveniência do artefato em execução ausente.'
    );
  }

  if (
    !prov.verifiedViaExternalBuildProvenance ||
    prov.declaredSelfReportedByExecutor === true ||
    !prov.provenanceSource ||
    prov.provenanceSource.trim().toUpperCase() === 'SELF_DECLARED'
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'Proveniência do código autodeclarada ou não verificada por fonte externa confiável.'
    );
  }

  if (prov.isGitWorkingTreeClean !== true) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'Working tree com alterações locais não comitadas/não aprovadas é proibido no fluxo operacional remoto.'
    );
  }

  if (prov.gitCommitSha.trim() !== approvedSha) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'gitCommitSha do runtime diverge do commit aprovado.'
    );
  }

  const approvedDigest = params.trustedPolicy.approvedArtifactSha256.trim().toLowerCase();
  if (!SHA256_HEX_REGEX.test(approvedDigest)) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'approvedArtifactSha256 inválido na política confiável.'
    );
  }

  if (prov.artifactSha256.trim().toLowerCase() !== approvedDigest) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'Digest SHA-256 do artefato em execução diverge do manifesto aprovado.'
    );
  }

  if (!params.contractArtifactSha256 || params.contractArtifactSha256.trim().toLowerCase() !== approvedDigest) {
    throw new RemoteExecutionNotAuthorizedError(
      'CODE_PROVENANCE_REJECTED',
      'artifactSha256 do contrato diverge do digest do artefato aprovado.'
    );
  }
}

export function assertOperationalLimitsWithinContractAndPolicy(params: {
  contractLimits: ResolvedAuditExecutionLimits;
  policyCeiling: ResolvedAuditExecutionLimits;
  requestedLimitsOverride?: AuditExecutionLimits;
}): ResolvedAuditExecutionLimits {
  const resolvedContract = resolveAuditExecutionLimits(params.contractLimits);
  const resolvedCeiling = resolveAuditExecutionLimits(params.policyCeiling);

  const numericKeys: Array<keyof ResolvedAuditExecutionLimits> = [
    'pageSize',
    'maxDocuments',
    'maxFamilies',
    'maxDurationMs',
    'requestTimeoutMs',
    'maxConcurrency',
    'maxRetries',
    'maxQueries',
    'maxAttempts'
  ];

  for (const key of numericKeys) {
    if (resolvedContract[key] > resolvedCeiling[key]) {
      throw new RemoteExecutionNotAuthorizedError(
        'LIMITS_EXCEED_POLICY_CEILING',
        'Limite do contrato excede o teto estabelecido na política confiável.'
      );
    }
    if (params.requestedLimitsOverride && params.requestedLimitsOverride[key] !== undefined) {
      const requestedVal = params.requestedLimitsOverride[key]!;
      if (requestedVal > resolvedContract[key] || requestedVal > resolvedCeiling[key]) {
        throw new RemoteExecutionNotAuthorizedError(
          'LIMITS_EXCEED_POLICY_CEILING',
          'Executor tentou elevar limite operacional acima do contrato assinado.'
        );
      }
    }
  }

  return resolvedContract;
}

// ---------------------------------------------------------------------------
// Bloco B.2 & F — Preflight IAM Obrigatório + Contrato de Evidência Combinada
// ---------------------------------------------------------------------------

export interface OperationalRuntimeIdentityEvidence extends RemoteRuntimeIdentityResult {
  readonly inspectorPrincipal: string;
  readonly evaluatedProjectId: string;
  readonly evaluatedDatabaseId: string;
  readonly evaluatedCommitSha: string;
  readonly evaluatedExecutionId: string;
  readonly verifiedAt: string;
  readonly validUntil: string;
  readonly denyPoliciesEvaluated: boolean;
  readonly orgAndFolderPoliciesEvaluated: boolean;
  readonly customRolesExpanded: boolean;
  readonly policyTroubleshooterChecked: boolean;
  readonly cloudAssetAnalyzeIamChecked: boolean;
  readonly testIamPermissionsUsedAsSoleProof: boolean;
}

export interface OperationalIamPreflightChecker {
  inspectOperationalRuntimeIdentity(): Promise<OperationalRuntimeIdentityEvidence>;
}

export async function validateOperationalIamPreflight(params: {
  contract: OperationalRemoteAuthorizationContract;
  preflightChecker: OperationalIamPreflightChecker | null | undefined;
  trustedPolicy: OperationalTrustedPolicy;
  /** Uso interno exclusivo do harness local de testes; chamadas diretas do executor rejeitam relógio arbitrário. */
  trustedClockNowMsOverride?: number;
}): Promise<OperationalRuntimeIdentityEvidence> {
  if (params.trustedClockNowMsOverride === undefined) {
    getOperationalTrustedNowMs(params);
  }
  if (!params.preflightChecker || typeof params.preflightChecker.inspectOperationalRuntimeIdentity !== 'function') {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Preflight IAM e de identidade operacional é obrigatório e não pode ser omitido.'
    );
  }

  let ev: OperationalRuntimeIdentityEvidence;
  try {
    ev = await params.preflightChecker.inspectOperationalRuntimeIdentity();
  } catch (err) {
    if (err instanceof RemoteExecutionNotAuthorizedError) {
      throw new RemoteExecutionNotAuthorizedError(err.reasonCode, 'Falha na verificação de preflight IAM operacional.');
    }
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Erro ao consultar preflight IAM operacional.'
    );
  }

  if (!ev || typeof ev !== 'object') {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Evidência de preflight IAM retornou objeto inválido.'
    );
  }

  // Separação: o inspetor de IAM deve ser distinto da SA executora auditada e pertencer à lista confiável
  const inspector = typeof ev.inspectorPrincipal === 'string' ? ev.inspectorPrincipal.trim() : '';
  if (
    !inspector ||
    inspector.toLowerCase() === params.contract.expectedAdminIdentity.trim().toLowerCase() ||
    !params.trustedPolicy.expectedIamInspectorPrincipals.includes(inspector)
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Evidência IAM rejeitada: inspectorPrincipal inválido ou igual à identidade auditora.'
    );
  }

  // Bloco B.2 — Exigir explicitamente hasUnknownOrInconclusivePermissions === false (não aceitar undefined!)
  if (ev.hasUnknownOrInconclusivePermissions !== false) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Evidência IAM deve declarar explicitamente hasUnknownOrInconclusivePermissions === false.'
    );
  }

  // Bloco F — Rejeitar evidência que dependa exclusivamente de testIamPermissions ou fonte única não combinada
  if (ev.testIamPermissionsUsedAsSoleProof !== false) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'testIamPermissions não pode ser utilizado como prova isolada de menor privilégio.'
    );
  }

  if (
    !ev.policyTroubleshooterChecked ||
    !ev.cloudAssetAnalyzeIamChecked ||
    !ev.denyPoliciesEvaluated ||
    !ev.orgAndFolderPoliciesEvaluated ||
    !ev.customRolesExpanded
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Preflight IAM incompleto: exige Policy Troubleshooter, Cloud Asset Analyzer, Deny policies, herança Org/Pasta e custom roles expandidas.'
    );
  }

  if (
    typeof ev.evidenceSource !== 'string' ||
    !AUTHORIZED_COMBINED_IAM_EVIDENCE_SOURCES.includes(ev.evidenceSource)
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Fonte de evidência IAM não homologada.'
    );
  }

  // Vínculo estrito com alvo, execução e commit
  if (
    ev.evaluatedProjectId !== CANONICAL_PROJECT_ID ||
    ev.evaluatedDatabaseId !== CANONICAL_DATABASE_ID ||
    ev.evaluatedCommitSha !== params.trustedPolicy.approvedGitCommitSha ||
    ev.evaluatedExecutionId !== params.contract.executionId
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Evidência IAM não está vinculada ao projeto, banco canônico, commitSha e executionId correntes.'
    );
  }

  // Janela temporal válida da evidência IAM usando relógio autoritativo
  const nowMs = params.trustedClockNowMsOverride ?? getOperationalTrustedNowMs();
  const verifiedMs = Date.parse(ev.verifiedAt);
  const validUntilMs = Date.parse(ev.validUntil);
  if (
    !Number.isFinite(verifiedMs) ||
    !Number.isFinite(validUntilMs) ||
    validUntilMs <= verifiedMs ||
    nowMs < verifiedMs - 60_000 ||
    nowMs >= validUntilMs ||
    validUntilMs - verifiedMs > IAM_PREFLIGHT_MAX_AGE_MS
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Evidência de preflight IAM expirada, inválida ou com janela superior a 30 minutos.'
    );
  }

  // Delega as checagens base de allowlist, papéis proibidos, custom roles e condição no banco canônico
  await validateRemoteRuntimeIamPreflight({
    contract: params.contract,
    preflightChecker: {
      async inspectActiveRuntimeIdentity() {
        return ev;
      }
    }
  });

  return ev;
}

// ---------------------------------------------------------------------------
// Bloco B & D — Verificação de Infraestrutura CAS + Store Persistente GCS (ifGenerationMatch=0)
// ---------------------------------------------------------------------------

export interface CloudStorageConditionalUploadRequest {
  readonly bucketName: string;
  readonly objectName: string;
  readonly ifGenerationMatch: 0;
  readonly contentType: 'application/json';
  readonly bodyJson: string;
  readonly controlPlaneIdentity: string;
  readonly timeoutMs: number;
}

export type CloudStorageConditionalUploadResponse =
  | {
      readonly outcome: 'CREATED';
      readonly httpStatus: 200;
      readonly bucketName: string;
      readonly objectName: string;
      readonly generation: string;
    }
  | {
      readonly outcome: 'PRECONDITION_FAILED';
      readonly httpStatus: 412;
      readonly bucketName: string;
      readonly objectName: string;
    }
  | {
      readonly outcome: 'UNAUTHORIZED';
      readonly httpStatus: 401;
    }
  | {
      readonly outcome: 'FORBIDDEN';
      readonly httpStatus: 403;
    }
  | {
      readonly outcome: 'TIMEOUT';
    }
  | {
      readonly outcome: 'AMBIGUOUS_LOST_RESPONSE';
    }
  | {
      readonly outcome: 'NETWORK_ERROR';
      readonly reason?: string;
    };

export interface CloudStorageConditionalUploadTransport {
  readonly isLiveGcpHttpTransport?: boolean;
  uploadObjectConditionallyIfGenerationMatchZero(
    req: CloudStorageConditionalUploadRequest
  ): Promise<CloudStorageConditionalUploadResponse>;
}

/**
 * Evidência verificada externamente da infraestrutura real do bucket CAS e da identidade control-plane.
 * Rejeita configuração autodeclarada pelo executor (Bloco B).
 */
export interface VerifiedCasInfrastructureEvidence {
  readonly verifiedViaControlPlaneApi: boolean;
  readonly evidenceSource: string;
  readonly bucketName: string;
  readonly projectId: string;
  readonly databaseId: string;
  readonly uniformBucketLevelAccess: boolean;
  readonly publicAccessPreventionEnforced: boolean;
  readonly retentionPolicySeconds: number;
  readonly controlPlaneIdentity: string;
  readonly controlPlaneEffectiveRolesOnBucket: readonly string[];
  readonly auditorIdentity: string;
  readonly auditorHasAnyBucketAccess: boolean;
  readonly inspectorPrincipal: string;
  readonly verifiedAt: string;
  readonly validUntil: string;
}

export interface OperationalCasInfrastructureVerifier {
  readonly isLiveGcpInfraApi?: boolean;
  verifyCasBucketAndControlPlaneBinding(params: {
    projectId: string;
    databaseId: string;
    expectedBucketName: string;
    controlPlaneIdentity: string;
    auditorIdentity: string;
    minRetentionSeconds: number;
  }): Promise<VerifiedCasInfrastructureEvidence>;
}

export async function verifyOperationalCasInfrastructure(params: {
  contract: OperationalRemoteAuthorizationContract;
  trustedPolicy: OperationalTrustedPolicy;
  infraVerifier: OperationalCasInfrastructureVerifier | null | undefined;
  trustedClockNowMsOverride?: number;
  onLiveCredentialOrSdkAttempted?: () => void;
}): Promise<VerifiedCasInfrastructureEvidence> {
  if (params.trustedClockNowMsOverride === undefined) {
    getOperationalTrustedNowMs(params);
  }
  assertValidOperationalTrustedPolicy(params.trustedPolicy);

  assertNoRealGcpDependenciesWhenGateDisabled({
    dependencies: [params.infraVerifier],
    onLiveCredentialOrSdkAttempted: params.onLiveCredentialOrSdkAttempted
  });

  if (
    !params.infraVerifier ||
    typeof params.infraVerifier.verifyCasBucketAndControlPlaneBinding !== 'function'
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Verificador operacional da infraestrutura CAS (bucket/UBLA/PAP/retention/control-plane) é obrigatório.'
    );
  }

  const issuedMs = Date.parse(params.contract.issuedAt);
  const expiresMs = Date.parse(params.contract.expiresAt);
  const contractWindowSeconds =
    Number.isFinite(issuedMs) && Number.isFinite(expiresMs) && expiresMs > issuedMs
      ? Math.ceil((expiresMs - issuedMs) / 1000)
      : G3B_CAS_MIN_RETENTION_SECONDS;

  const minRequiredRetentionSeconds = Math.max(
    G3B_CAS_MIN_RETENTION_SECONDS,
    contractWindowSeconds,
    params.trustedPolicy.minCasRetentionSeconds ?? G3B_CAS_MIN_RETENTION_SECONDS
  );

  let ev: VerifiedCasInfrastructureEvidence;
  try {
    ev = await params.infraVerifier.verifyCasBucketAndControlPlaneBinding({
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      expectedBucketName: params.trustedPolicy.expectedCasBucketName,
      controlPlaneIdentity: params.trustedPolicy.expectedControlPlaneIdentity,
      auditorIdentity: params.trustedPolicy.expectedAdminIdentity,
      minRetentionSeconds: minRequiredRetentionSeconds
    });
  } catch (err) {
    if (err instanceof RemoteExecutionNotAuthorizedError) {
      throw new RemoteExecutionNotAuthorizedError(err.reasonCode, 'Falha ao verificar infraestrutura do store CAS.');
    }
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Erro ao consultar verificação operacional de bucket e control-plane CAS.'
    );
  }

  if (!ev || typeof ev !== 'object') {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Evidência de infraestrutura CAS inválida ou nula.'
    );
  }

  if (
    ev.verifiedViaControlPlaneApi !== true ||
    typeof ev.evidenceSource !== 'string' ||
    !AUTHORIZED_CAS_INFRA_EVIDENCE_SOURCES.includes(ev.evidenceSource)
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Evidência de segurança do bucket CAS autodeclarada ou sem verificação da API de control-plane.'
    );
  }

  if (ev.projectId !== CANONICAL_PROJECT_ID) {
    throw new RemoteExecutionNotAuthorizedError(
      'PROJECT_MISMATCH',
      'Projeto da infraestrutura CAS diverge do projeto canônico.'
    );
  }
  if (ev.databaseId !== CANONICAL_DATABASE_ID) {
    throw new RemoteExecutionNotAuthorizedError(
      'DATABASE_MISMATCH',
      'Database ID vinculado à infraestrutura CAS diverge do banco canônico.'
    );
  }
  if (ev.bucketName !== params.trustedPolicy.expectedCasBucketName) {
    throw new RemoteExecutionNotAuthorizedError(
      'CAS_BUCKET_MISMATCH',
      'Bucket verificado pela infraestrutura CAS diverge da política confiável.'
    );
  }

  const inspector = typeof ev.inspectorPrincipal === 'string' ? ev.inspectorPrincipal.trim() : '';
  if (
    !inspector ||
    inspector.toLowerCase() === params.trustedPolicy.expectedAdminIdentity.trim().toLowerCase() ||
    inspector.toLowerCase() === params.trustedPolicy.expectedControlPlaneIdentity.trim().toLowerCase() ||
    !params.trustedPolicy.expectedIamInspectorPrincipals.includes(inspector)
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Inspetor da infraestrutura CAS inválido ou sem separação de identidade.'
    );
  }

  if (
    ev.controlPlaneIdentity !== params.trustedPolicy.expectedControlPlaneIdentity ||
    ev.controlPlaneIdentity !== params.contract.controlPlaneIdentity ||
    ev.auditorIdentity !== params.trustedPolicy.expectedAdminIdentity ||
    ev.auditorIdentity !== params.contract.expectedAdminIdentity
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Identidade control-plane ou auditora na evidência CAS diverge da política confiável.'
    );
  }

  if (
    !Array.isArray(ev.controlPlaneEffectiveRolesOnBucket) ||
    ev.controlPlaneEffectiveRolesOnBucket.length !== 1 ||
    ev.controlPlaneEffectiveRolesOnBucket[0] !== 'roles/storage.objectCreator'
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Identidade control-plane CAS deve possuir exclusivamente roles/storage.objectCreator no bucket.'
    );
  }

  if (ev.auditorHasAnyBucketAccess !== false) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Identidade auditora read-only não pode possuir qualquer acesso ao bucket CAS.'
    );
  }

  if (
    ev.uniformBucketLevelAccess !== true ||
    ev.publicAccessPreventionEnforced !== true ||
    !Number.isFinite(ev.retentionPolicySeconds) ||
    ev.retentionPolicySeconds < minRequiredRetentionSeconds
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Bucket GCS CAS não comprova UBLA, Public Access Prevention ou Retention Policy suficiente para toda a janela do contrato.'
    );
  }

  const nowMs = params.trustedClockNowMsOverride ?? getOperationalTrustedNowMs();
  const verifiedMs = Date.parse(ev.verifiedAt);
  const validUntilMs = Date.parse(ev.validUntil);
  if (
    !Number.isFinite(verifiedMs) ||
    !Number.isFinite(validUntilMs) ||
    validUntilMs <= verifiedMs ||
    nowMs < verifiedMs - 60_000 ||
    nowMs >= validUntilMs ||
    validUntilMs - verifiedMs > IAM_PREFLIGHT_MAX_AGE_MS
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Evidência de infraestrutura do bucket CAS expirada ou inválida.'
    );
  }

  return ev;
}

export interface CloudStorageSingleUseStoreParams {
  readonly bucketName: string;
  readonly expectedBucketName: string;
  readonly projectId: string;
  readonly databaseId: string;
  readonly controlPlaneIdentity: string;
  readonly executorIdentity: string;
  readonly casInfraEvidence: VerifiedCasInfrastructureEvidence;
  readonly uploadTransport: CloudStorageConditionalUploadTransport;
  readonly requestTimeoutMs?: number;
}

export interface BoundCasStoreTargetConfiguration {
  readonly projectId: string;
  readonly databaseId: string;
  readonly bucketName: string;
  readonly expectedBucketName: string;
  readonly controlPlaneIdentity: string;
  readonly executorIdentity: string;
  readonly retentionPolicySeconds: number;
}

export function buildDeterministicCasObjectName(executionId: string): string {
  const cleanExec = typeof executionId === 'string' ? executionId.trim() : '';
  if (!SAFE_CAS_SEGMENT_REGEX.test(cleanExec) || cleanExec.includes('..')) {
    throw new RemoteExecutionNotAuthorizedError(
      'MISSING_OR_MALFORMED_CONTRACT',
      'executionId inválido para composição segura da chave no store CAS.'
    );
  }
  return `${G3B_CAS_OBJECT_PREFIX}/proj_${CANONICAL_PROJECT_ID}/db_${CANONICAL_DATABASE_ID}/exec_${cleanExec}.json`;
}

function assertSafeMinimalCasPayload(payloadObj: Record<string, unknown>): string {
  const json = JSON.stringify(payloadObj);
  const forbiddenPatterns = [
    'PRIVATE KEY',
    'Bearer ',
    'fcmToken',
    'email',
    'phone',
    'displayName',
    'familyMemberships'
  ];
  for (const pat of forbiddenPatterns) {
    if (json.includes(pat)) {
      throw new RemoteExecutionNotAuthorizedError(
        'MISSING_OR_MALFORMED_CONTRACT',
        'Payload CAS contém campo ou conteúdo sensível proibido.'
      );
    }
  }
  return json;
}

export interface OperationalSingleUseReservationResult extends SingleUseReservationResult {
  readonly bucketName?: string;
  readonly objectName?: string;
  readonly generation?: string;
  readonly controlPlaneIdentity?: string;
  readonly projectId?: string;
  readonly databaseId?: string;
}

export class CloudStorageSingleUseExecutionStore implements SingleUseExecutionStore {
  public readonly storeKind = 'EXTERNAL_PERSISTENT_CAS_STORE' as const;
  private readonly bucketName: string;
  private readonly expectedBucketName: string;
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly controlPlaneIdentity: string;
  private readonly executorIdentity: string;
  private readonly casInfraEvidence: VerifiedCasInfrastructureEvidence;
  private readonly uploadTransport: CloudStorageConditionalUploadTransport;
  private readonly requestTimeoutMs: number;

  constructor(params: CloudStorageSingleUseStoreParams) {
    const bucket = typeof params.bucketName === 'string' ? params.bucketName.trim() : '';
    const expectedBucket = typeof params.expectedBucketName === 'string' ? params.expectedBucketName.trim() : '';
    const proj = typeof params.projectId === 'string' ? params.projectId.trim() : '';
    const dbId = typeof params.databaseId === 'string' ? params.databaseId.trim() : '';
    const ctrlId = typeof params.controlPlaneIdentity === 'string' ? params.controlPlaneIdentity.trim() : '';
    const execId = typeof params.executorIdentity === 'string' ? params.executorIdentity.trim() : '';

    if (proj !== CANONICAL_PROJECT_ID) {
      throw new RemoteExecutionNotAuthorizedError(
        'PROJECT_MISMATCH',
        'Projeto divergente na configuração do store CAS GCS.'
      );
    }
    if (dbId.toLowerCase() === '(default)' || dbId.toLowerCase() === 'default') {
      throw new RemoteExecutionNotAuthorizedError(
        'DEFAULT_DATABASE_FORBIDDEN',
        'Banco "(default)" é proibido na configuração do store CAS GCS.'
      );
    }
    if (dbId !== CANONICAL_DATABASE_ID) {
      throw new RemoteExecutionNotAuthorizedError(
        'DATABASE_MISMATCH',
        'Database ID divergente na configuração do store CAS GCS.'
      );
    }
    if (!bucket || !expectedBucket || bucket !== expectedBucket) {
      throw new RemoteExecutionNotAuthorizedError(
        'CAS_BUCKET_MISMATCH',
        'Bucket GCS de controle diverge do configurado na política confiável.'
      );
    }
    if (!ctrlId || !execId || ctrlId.toLowerCase() === execId.toLowerCase()) {
      throw new RemoteExecutionNotAuthorizedError(
        'ISSUER_EXECUTOR_SEPARATION_VIOLATION',
        'Identidade control-plane do store CAS deve ser estritamente distinta da identidade executora read-only.'
      );
    }

    const ev = params.casInfraEvidence;
    if (
      !ev ||
      typeof ev !== 'object' ||
      ev.verifiedViaControlPlaneApi !== true ||
      typeof ev.evidenceSource !== 'string' ||
      !AUTHORIZED_CAS_INFRA_EVIDENCE_SOURCES.includes(ev.evidenceSource) ||
      ev.uniformBucketLevelAccess !== true ||
      ev.publicAccessPreventionEnforced !== true ||
      !Number.isFinite(ev.retentionPolicySeconds) ||
      ev.retentionPolicySeconds < G3B_CAS_MIN_RETENTION_SECONDS
    ) {
      throw new RemoteExecutionNotAuthorizedError(
        'REPLAY_STORE_REQUIRED',
        'Store CAS exige evidência operacional verificada de UBLA, Public Access Prevention e Retention Policy >= 7200s.'
      );
    }

    if (
      ev.bucketName !== bucket ||
      ev.projectId !== proj ||
      ev.databaseId !== dbId ||
      ev.controlPlaneIdentity !== ctrlId ||
      ev.auditorIdentity !== execId ||
      ev.auditorHasAnyBucketAccess !== false
    ) {
      throw new RemoteExecutionNotAuthorizedError(
        'IDENTITY_MISMATCH',
        'Evidência de infraestrutura CAS não corresponde ao bucket, banco ou identidades vinculadas ao store.'
      );
    }

    if (!params.uploadTransport || typeof params.uploadTransport.uploadObjectConditionallyIfGenerationMatchZero !== 'function') {
      throw new RemoteExecutionNotAuthorizedError(
        'REPLAY_STORE_REQUIRED',
        'Transporte condicional GCS ausente.'
      );
    }

    this.bucketName = bucket;
    this.expectedBucketName = expectedBucket;
    this.projectId = proj;
    this.databaseId = dbId;
    this.controlPlaneIdentity = ctrlId;
    this.executorIdentity = execId;
    this.casInfraEvidence = ev;
    this.uploadTransport = params.uploadTransport;
    this.requestTimeoutMs = params.requestTimeoutMs ?? 5000;

    AUTHENTIC_CAS_STORES.push(this);
  }

  public getBoundTargetConfiguration(): BoundCasStoreTargetConfiguration {
    return Object.freeze({
      projectId: this.projectId,
      databaseId: this.databaseId,
      bucketName: this.bucketName,
      expectedBucketName: this.expectedBucketName,
      controlPlaneIdentity: this.controlPlaneIdentity,
      executorIdentity: this.executorIdentity,
      retentionPolicySeconds: this.casInfraEvidence.retentionPolicySeconds
    });
  }

  public async reserveSingleUseExecution(
    input: SingleUseReservationInput
  ): Promise<OperationalSingleUseReservationResult> {
    assertNoRealGcpDependenciesWhenGateDisabled({
      dependencies: [this.uploadTransport]
    });

    if (!SAFE_CAS_SEGMENT_REGEX.test(input.authorizationId) || input.authorizationId.includes('..')) {
      throw new RemoteExecutionNotAuthorizedError(
        'MISSING_OR_MALFORMED_CONTRACT',
        'authorizationId inválido para gravação segura no CAS.'
      );
    }
    if (
      typeof input.expectedAdminIdentity !== 'string' ||
      input.expectedAdminIdentity.trim() !== this.executorIdentity
    ) {
      throw new RemoteExecutionNotAuthorizedError(
        'IDENTITY_MISMATCH',
        'Identidade auditora na reserva CAS diverge da identidade vinculada ao store.'
      );
    }

    const objectName = buildDeterministicCasObjectName(input.executionId);
    const bodyJson = assertSafeMinimalCasPayload({
      schemaVersion: 'g3b-cas-v1',
      executionId: input.executionId,
      authorizationId: input.authorizationId,
      projectId: this.projectId,
      databaseId: this.databaseId,
      issuerIdentity: input.issuerIdentity,
      expectedAdminIdentity: input.expectedAdminIdentity,
      controlPlaneIdentity: this.controlPlaneIdentity,
      expiresAt: input.expiresAt,
      retentionSeconds: this.casInfraEvidence.retentionPolicySeconds
    });

    let response: CloudStorageConditionalUploadResponse;
    try {
      response = await this.uploadTransport.uploadObjectConditionallyIfGenerationMatchZero({
        bucketName: this.bucketName,
        objectName,
        ifGenerationMatch: 0,
        contentType: 'application/json',
        bodyJson,
        controlPlaneIdentity: this.controlPlaneIdentity,
        timeoutMs: this.requestTimeoutMs
      });
    } catch {
      throw new RemoteExecutionNotAuthorizedError(
        'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
        'Falha de rede/transporte no store CAS GCS (fail-closed sem retry automático).'
      );
    }

    if (!response || typeof response !== 'object') {
      throw new RemoteExecutionNotAuthorizedError(
        'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
        'Resposta nula ou malformada do store CAS GCS (fail-closed).'
      );
    }

    if (response.outcome === 'PRECONDITION_FAILED' && response.httpStatus === 412) {
      return {
        reserved: false,
        storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE',
        persistenceVerified: true,
        bucketName: this.bucketName,
        objectName,
        controlPlaneIdentity: this.controlPlaneIdentity,
        projectId: this.projectId,
        databaseId: this.databaseId
      };
    }

    if (response.outcome === 'CREATED' && response.httpStatus === 200) {
      if (response.bucketName !== this.expectedBucketName || response.bucketName !== this.bucketName) {
        throw new RemoteExecutionNotAuthorizedError(
          'CAS_BUCKET_MISMATCH',
          'Resposta CAS retornou bucket divergente do esperado pela política confiável.'
        );
      }
      if (response.objectName !== objectName || typeof response.generation !== 'string' || !/^[0-9]+$/.test(response.generation)) {
        throw new RemoteExecutionNotAuthorizedError(
          'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
          'Resposta HTTP 200 do GCS sem objectName correspondente ou generation numérico válido (estado ambíguo -> fail-closed).'
        );
      }
      return {
        reserved: true,
        storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE',
        persistenceVerified: true,
        bucketName: response.bucketName,
        objectName: response.objectName,
        generation: response.generation,
        controlPlaneIdentity: this.controlPlaneIdentity,
        projectId: this.projectId,
        databaseId: this.databaseId
      };
    }

    // Timeout, resposta perdida, 401, 403 ou erro de rede -> FAIL-CLOSED sem retry automático (zero eco de resposta externa)
    throw new RemoteExecutionNotAuthorizedError(
      'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
      'Reserva CAS GCS não confirmada: execução abortada em modo fail-closed sem retentativa automática.'
    );
  }
}

export function createBoundOperationalCasStore(params: {
  trustedPolicy: OperationalTrustedPolicy;
  contract: OperationalRemoteAuthorizationContract;
  casInfraEvidence: VerifiedCasInfrastructureEvidence;
  uploadTransport: CloudStorageConditionalUploadTransport;
  requestTimeoutMs?: number;
}): CloudStorageSingleUseExecutionStore {
  assertValidOperationalTrustedPolicy(params.trustedPolicy);
  return new CloudStorageSingleUseExecutionStore({
    bucketName: params.trustedPolicy.expectedCasBucketName,
    expectedBucketName: params.trustedPolicy.expectedCasBucketName,
    projectId: CANONICAL_PROJECT_ID,
    databaseId: CANONICAL_DATABASE_ID,
    controlPlaneIdentity: params.trustedPolicy.expectedControlPlaneIdentity,
    executorIdentity: params.trustedPolicy.expectedAdminIdentity,
    casInfraEvidence: params.casInfraEvidence,
    uploadTransport: params.uploadTransport,
    requestTimeoutMs: params.requestTimeoutMs
  });
}

/**
 * Bloco B & B.3 — Validador operacional estrito de Store CAS vinculado à política confiável.
 * Rejeita lojas falsas/autodeclaradas, divergência de bucket/projeto/banco/control-plane ou bypass.
 */
export async function validateAndConsumeOperationalCasStore(params: {
  contract: OperationalRemoteAuthorizationContract;
  trustedPolicy: OperationalTrustedPolicy;
  casInfraEvidence: VerifiedCasInfrastructureEvidence | null | undefined;
  singleUseStore: SingleUseExecutionStore | null | undefined;
  expectedExecutorSelfDeclaredBypass?: boolean;
}): Promise<OperationalSingleUseReservationResult> {
  if (params.expectedExecutorSelfDeclaredBypass === true) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Flag de bypass do store CAS declarada pelo executor é terminantemente proibida.'
    );
  }
  assertValidOperationalTrustedPolicy(params.trustedPolicy);

  if (
    params.contract.projectId !== CANONICAL_PROJECT_ID ||
    params.contract.databaseId !== CANONICAL_DATABASE_ID
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'PROJECT_MISMATCH',
      'Alvo do contrato incompatível com o binding CAS confiável.'
    );
  }

  if (
    params.contract.controlPlaneIdentity !== params.trustedPolicy.expectedControlPlaneIdentity ||
    params.contract.expectedAdminIdentity !== params.trustedPolicy.expectedAdminIdentity
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Identidades do contrato divergem do binding CAS na política confiável.'
    );
  }

  const infra = params.casInfraEvidence;
  if (
    !infra ||
    infra.verifiedViaControlPlaneApi !== true ||
    infra.bucketName !== params.trustedPolicy.expectedCasBucketName ||
    infra.projectId !== CANONICAL_PROJECT_ID ||
    infra.databaseId !== CANONICAL_DATABASE_ID ||
    infra.controlPlaneIdentity !== params.trustedPolicy.expectedControlPlaneIdentity ||
    infra.auditorIdentity !== params.trustedPolicy.expectedAdminIdentity ||
    infra.auditorHasAnyBucketAccess !== false
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Evidência de infraestrutura CAS ausente ou desvinculada da política confiável.'
    );
  }

  if (!params.singleUseStore || typeof params.singleUseStore.reserveSingleUseExecution !== 'function') {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Store externo persistente CAS obrigatório no fluxo operacional remoto.'
    );
  }

  const declaredKind = (params.singleUseStore as { storeKind?: string }).storeKind;
  if (declaredKind && declaredKind !== 'EXTERNAL_PERSISTENT_CAS_STORE') {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Store anti-replay rejeitado no fluxo operacional por tipo não persistente/não confiável.'
    );
  }

  // Bloco B — Exige instância autêntica registrada (não aceita objeto plano falsificando storeKind/persistenceVerified)
  if (
    !(params.singleUseStore instanceof CloudStorageSingleUseExecutionStore) ||
    !AUTHENTIC_CAS_STORES.includes(params.singleUseStore)
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Implementação do store CAS não pertence à implementação confiável vinculada à política operacional.'
    );
  }

  const bound = params.singleUseStore.getBoundTargetConfiguration();
  if (
    bound.bucketName !== params.trustedPolicy.expectedCasBucketName ||
    bound.expectedBucketName !== params.trustedPolicy.expectedCasBucketName
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'CAS_BUCKET_MISMATCH',
      'Bucket vinculado ao store CAS diverge da política confiável.'
    );
  }
  if (
    bound.projectId !== CANONICAL_PROJECT_ID ||
    bound.databaseId !== CANONICAL_DATABASE_ID ||
    bound.controlPlaneIdentity !== params.trustedPolicy.expectedControlPlaneIdentity ||
    bound.executorIdentity !== params.trustedPolicy.expectedAdminIdentity
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Alvo ou identidades vinculadas ao store CAS divergem da política confiável.'
    );
  }

  const reservation = await params.singleUseStore.reserveSingleUseExecution({
    executionId: params.contract.executionId,
    authorizationId: params.contract.authorizationId,
    issuerIdentity: params.contract.issuerIdentity,
    expectedAdminIdentity: params.contract.expectedAdminIdentity,
    expiresAt: params.contract.expiresAt
  });

  if (
    !reservation ||
    reservation.persistenceVerified !== true ||
    reservation.storeKind !== 'EXTERNAL_PERSISTENT_CAS_STORE'
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Resultado do store CAS inválido ou sem comprovação de persistência.'
    );
  }

  if (!reservation.reserved) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_EXECUTION_ID',
      'executionId já foi consumido anteriormente (HTTP 412 / replay bloqueado).'
    );
  }

  const expectedObjectName = buildDeterministicCasObjectName(params.contract.executionId);
  if (
    reservation.bucketName !== params.trustedPolicy.expectedCasBucketName ||
    reservation.objectName !== expectedObjectName ||
    reservation.controlPlaneIdentity !== params.trustedPolicy.expectedControlPlaneIdentity ||
    reservation.projectId !== CANONICAL_PROJECT_ID ||
    reservation.databaseId !== CANONICAL_DATABASE_ID ||
    typeof reservation.generation !== 'string' ||
    !/^[0-9]+$/.test(reservation.generation)
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
      'Prova de consumo CAS sem vínculo completo com bucket, objeto, generation ou control-plane esperado.'
    );
  }

  return reservation;
}

// ---------------------------------------------------------------------------
// Bloco A — Revalidação Temporal Imediatamente Antes da Primeira Leitura
// ---------------------------------------------------------------------------

export interface PreReadTemporalRevalidationResult {
  readonly revalidatedAtMs: number;
  readonly authDeadlineMs: number;
  readonly remainingAuthWindowMs: number;
  readonly effectiveMaxDurationMs: number;
  readonly effectiveLimits: ResolvedAuditExecutionLimits;
}

export function revalidateTemporalStateBeforeRead(params: {
  contract: OperationalRemoteAuthorizationContract;
  iamEvidence: OperationalRuntimeIdentityEvidence;
  casInfraEvidence?: VerifiedCasInfrastructureEvidence;
  appliedLimits: ResolvedAuditExecutionLimits;
  /** Uso interno exclusivo do harness de testes locais; chamadas operacionais diretas proíbem relógio do executor. */
  trustedClockNowMsOverride?: number;
}): PreReadTemporalRevalidationResult {
  if (params.trustedClockNowMsOverride === undefined) {
    getOperationalTrustedNowMs(params);
  }
  const nowMs = params.trustedClockNowMsOverride ?? getOperationalTrustedNowMs();

  const issuedMs = Date.parse(params.contract.issuedAt);
  const expiresMs = Date.parse(params.contract.expiresAt);
  if (
    !Number.isFinite(issuedMs) ||
    !Number.isFinite(expiresMs) ||
    expiresMs <= issuedMs ||
    expiresMs - issuedMs > MAX_CONTRACT_WINDOW_MS ||
    nowMs < issuedMs - 60_000 ||
    nowMs >= expiresMs
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Contrato de autorização expirado ou fora da janela válida na revalidação imediatamente anterior à leitura.'
    );
  }

  const iamVerifiedMs = Date.parse(params.iamEvidence.verifiedAt);
  const iamValidUntilMs = Date.parse(params.iamEvidence.validUntil);
  if (
    !Number.isFinite(iamVerifiedMs) ||
    !Number.isFinite(iamValidUntilMs) ||
    iamValidUntilMs <= iamVerifiedMs ||
    iamValidUntilMs - iamVerifiedMs > IAM_PREFLIGHT_MAX_AGE_MS ||
    nowMs < iamVerifiedMs - 60_000 ||
    nowMs >= iamValidUntilMs
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Evidência de preflight IAM expirada ou inválida na revalidação imediatamente anterior à leitura.'
    );
  }

  let authDeadlineMs = Math.min(expiresMs, iamValidUntilMs);
  if (params.casInfraEvidence) {
    const casValidUntilMs = Date.parse(params.casInfraEvidence.validUntil);
    if (!Number.isFinite(casValidUntilMs) || nowMs >= casValidUntilMs) {
      throw new RemoteExecutionNotAuthorizedError(
        'REPLAY_STORE_REQUIRED',
        'Evidência de infraestrutura CAS expirada na revalidação pré-leitura.'
      );
    }
    authDeadlineMs = Math.min(authDeadlineMs, casValidUntilMs);
  }

  const remainingAuthWindowMs = Math.max(0, authDeadlineMs - nowMs);
  if (remainingAuthWindowMs <= 0) {
    throw new RemoteExecutionNotAuthorizedError(
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Janela remanescente de autorização zerada antes da primeira leitura.'
    );
  }

  const effectiveMaxDurationMs = Math.min(params.appliedLimits.maxDurationMs, remainingAuthWindowMs);
  const effectiveLimits: ResolvedAuditExecutionLimits = Object.freeze({
    ...params.appliedLimits,
    // Mantém mínimo técnico 10ms para resolveAuditExecutionLimits, enquanto authDeadlineMs impõe corte exato ao ms.
    maxDurationMs: Math.max(10, Math.min(params.appliedLimits.maxDurationMs, remainingAuthWindowMs))
  });

  return {
    revalidatedAtMs: nowMs,
    authDeadlineMs,
    remainingAuthWindowMs,
    effectiveMaxDurationMs,
    effectiveLimits
  };
}

// ---------------------------------------------------------------------------
// Bloco B.4 & D — Leitor Remoto Operacional Estritamente Read-Only com Sanitização
// ---------------------------------------------------------------------------

export interface RemoteCollectionPageFetchParams {
  readonly projectId: string;
  readonly databaseId: string;
  readonly collectionPath: string;
  readonly selectFields: readonly string[];
  readonly orderByField: '__name__';
  readonly startAfterCursor: string | null;
  readonly limit: number;
  readonly timeoutMs: number;
}

export interface ReadOnlyRemoteFirestorePageTransport {
  readonly isLiveRemoteTransport: boolean;
  fetchCollectionPage(
    req: RemoteCollectionPageFetchParams
  ): Promise<ReadOnlyPageResult<{ docId: string; data: Record<string, unknown> }>>;
}

function stripDisallowedFields<T extends Record<string, unknown>>(
  data: T,
  allowedFields: readonly string[]
): Record<string, unknown> {
  const projected: Record<string, unknown> = {};
  for (const field of allowedFields) {
    if (field in data && data[field] !== undefined) {
      projected[field] = data[field];
    }
  }
  return projected;
}

function assertValidFamilyIdSegment(familyId: string): string {
  const trimmed = typeof familyId === 'string' ? familyId.trim() : '';
  if (!trimmed || trimmed.includes('/') || trimmed.includes('..') || trimmed !== familyId) {
    // Bloco D — NUNCA ecoar o valor bruto de familyId na mensagem de erro
    throw new RemoteExecutionNotAuthorizedError(
      'SCOPE_MISMATCH',
      'Identificador de família inválido para leitura de subcoleção read-only.'
    );
  }
  return trimmed;
}

function sanitizeRemoteReadTransportError(err: unknown): Error {
  if (err instanceof RemoteExecutionNotAuthorizedError) {
    return new RemoteExecutionNotAuthorizedError(
      err.reasonCode,
      'Leitura remota read-only rejeitada pela política de autorização.'
    );
  }
  // Bloco D — Descarta completamente err.message / stack / tokens / PII vindos do transporte ou SDK externo
  return new Error('REMOTE_READ_TRANSPORT_FAILURE');
}

export class RemoteFirestoreReadOnlyAuditReader implements ReadOnlyAuditDataReader {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly transport: ReadOnlyRemoteFirestorePageTransport;

  constructor(params: {
    projectId: string;
    databaseId: string;
    transport: ReadOnlyRemoteFirestorePageTransport;
    env?: NodeJS.ProcessEnv;
  }) {
    const env = params.env ?? process.env;
    if (env.FIRESTORE_EMULATOR_HOST !== undefined && env.FIRESTORE_EMULATOR_HOST.trim().length > 0) {
      throw new RemoteExecutionNotAuthorizedError(
        'EMULATOR_CONFIG_IN_REMOTE_MODE',
        'FIRESTORE_EMULATOR_HOST não pode estar definido no RemoteFirestoreReadOnlyAuditReader.'
      );
    }

    const dbTrimmed = typeof params.databaseId === 'string' ? params.databaseId.trim() : '';
    if (dbTrimmed.toLowerCase() === '(default)' || dbTrimmed.toLowerCase() === 'default') {
      throw new RemoteExecutionNotAuthorizedError(
        'DEFAULT_DATABASE_FORBIDDEN',
        'Banco "(default)" é terminantemente proibido no leitor remoto operacional.'
      );
    }
    if (params.projectId !== CANONICAL_PROJECT_ID) {
      throw new RemoteExecutionNotAuthorizedError(
        'PROJECT_MISMATCH',
        'Projeto divergente no leitor remoto.'
      );
    }
    if (dbTrimmed !== CANONICAL_DATABASE_ID || dbTrimmed !== TOOL_CANONICAL_DATABASE_ID) {
      throw new RemoteExecutionNotAuthorizedError(
        'DATABASE_MISMATCH',
        'Database ID divergente no leitor remoto.'
      );
    }
    if (!params.transport || typeof params.transport.fetchCollectionPage !== 'function') {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Transporte read-only ausente.'
      );
    }
    assertNoRealGcpDependenciesWhenGateDisabled({
      env,
      dependencies: [params.transport]
    });

    this.projectId = params.projectId;
    this.databaseId = dbTrimmed;
    this.transport = params.transport;
  }

  public getReaderMetadata(): ReadOnlyReaderMetadata {
    return {
      readerType: 'remote_operational',
      projectId: this.projectId,
      databaseId: this.databaseId,
      targetVerificationStage: 'REMOTE_OPERATIONAL_READ_ONLY_VERIFIED'
    };
  }

  public async listFamiliesPage(
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<{ familyId: string; data: Record<string, unknown> }>> {
    let res: ReadOnlyPageResult<{ docId: string; data: Record<string, unknown> }>;
    try {
      res = await this.transport.fetchCollectionPage({
        projectId: this.projectId,
        databaseId: this.databaseId,
        collectionPath: 'families',
        selectFields: FAMILY_REQUIRED_PROJECTION_FIELDS,
        orderByField: '__name__',
        startAfterCursor: cursor,
        limit: pageSize,
        timeoutMs: requestTimeoutMs
      });
    } catch (err) {
      throw sanitizeRemoteReadTransportError(err);
    }
    return {
      items: res.items.map(item => ({
        familyId: item.docId,
        data: stripDisallowedFields(item.data || {}, FAMILY_REQUIRED_PROJECTION_FIELDS)
      })),
      nextCursor: res.nextCursor,
      hasMore: res.hasMore,
      estimatedBillableReads: res.estimatedBillableReads
    };
  }

  public async listMembershipsPage(
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<SyntheticMembershipRecord>> {
    let res: ReadOnlyPageResult<{ docId: string; data: Record<string, unknown> }>;
    try {
      res = await this.transport.fetchCollectionPage({
        projectId: this.projectId,
        databaseId: this.databaseId,
        collectionPath: 'familyMemberships',
        selectFields: MEMBERSHIP_REQUIRED_PROJECTION_FIELDS,
        orderByField: '__name__',
        startAfterCursor: cursor,
        limit: pageSize,
        timeoutMs: requestTimeoutMs
      });
    } catch (err) {
      throw sanitizeRemoteReadTransportError(err);
    }
    return {
      items: res.items.map(item => ({
        docId: item.docId,
        data: stripDisallowedFields(item.data || {}, MEMBERSHIP_REQUIRED_PROJECTION_FIELDS)
      })),
      nextCursor: res.nextCursor,
      hasMore: res.hasMore,
      estimatedBillableReads: res.estimatedBillableReads
    };
  }

  public async listFamilyMembersPage(
    familyId: string,
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<{ memberId: string; data: Record<string, unknown> }>> {
    const safeFamilyId = assertValidFamilyIdSegment(familyId);
    let res: ReadOnlyPageResult<{ docId: string; data: Record<string, unknown> }>;
    try {
      res = await this.transport.fetchCollectionPage({
        projectId: this.projectId,
        databaseId: this.databaseId,
        collectionPath: `families/${safeFamilyId}/members`,
        selectFields: MEMBER_REQUIRED_PROJECTION_FIELDS,
        orderByField: '__name__',
        startAfterCursor: cursor,
        limit: pageSize,
        timeoutMs: requestTimeoutMs
      });
    } catch (err) {
      throw sanitizeRemoteReadTransportError(err);
    }
    return {
      items: res.items.map(item => ({
        memberId: item.docId,
        data: stripDisallowedFields(item.data || {}, MEMBER_REQUIRED_PROJECTION_FIELDS)
      })),
      nextCursor: res.nextCursor,
      hasMore: res.hasMore,
      estimatedBillableReads: res.estimatedBillableReads
    };
  }
}

// ---------------------------------------------------------------------------
// Bloco C & G — Ponto de Entrada Operacional (Sem Harness de Teste / Sem Mocks)
// ---------------------------------------------------------------------------

export interface OperationalAuditInputParams {
  readonly contract: OperationalRemoteAuthorizationContract | null | undefined;
  readonly expectedCodeVersion: string | undefined | null;
  readonly runtimeProvenance: RuntimeArtifactProvenance | null | undefined;
  readonly trustedPolicy: OperationalTrustedPolicy;
  readonly preflightChecker: OperationalIamPreflightChecker | null | undefined;
  readonly casInfraVerifier: OperationalCasInfrastructureVerifier | null | undefined;
  readonly casUploadTransport: CloudStorageConditionalUploadTransport | null | undefined;
  readonly readOnlyTransport: ReadOnlyRemoteFirestorePageTransport | null | undefined;
  readonly requestedLimitsOverride?: AuditExecutionLimits;
  readonly rawInputFlags?: Record<string, unknown>;
  readonly env?: NodeJS.ProcessEnv;
  readonly onStepTrace?: (step: string) => void;
  readonly onLiveCredentialOrSdkAttempted?: () => void;
}

export class OperationalRemoteAuditOrchestrator {
  public static readonly gateRemoteExecutionEnabled = REMOTE_EXECUTION_ENABLED;
  public static readonly gateG3BOperationalEnabled = G3B_OPERATIONAL_REMOTE_GATE_ENABLED;

  /**
   * Ponto de entrada operacional remoto.
   * No gate G3-B.1A / G3-B.1A-HF1 (e enquanto ambas as travas compiladas forem false), falha fechado na 1a linha
   * ANTES de acionar verificador, proveniência, preflight IAM, infra CAS, store CAS, credenciais, SDK ou rede.
   */
  public static async executeAuthorizedOperationalRemoteAudit(
    _params: OperationalAuditInputParams
  ): Promise<never> {
    if (!REMOTE_EXECUTION_ENABLED || !G3B_OPERATIONAL_REMOTE_GATE_ENABLED) {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Execução remota operacional 100% desabilitada no gate B.5.5-PRE-PILOT-G3-B.1A-HF1 (aguardando G3-B.1B e G3-B.2).'
      );
    }
    getOperationalTrustedNowMs(_params);
    throw new RemoteExecutionNotAuthorizedError(
      'GATE_G3A_REMOTE_DISABLED',
      'Execução remota bloqueada.'
    );
  }
}
