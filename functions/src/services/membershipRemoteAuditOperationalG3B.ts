/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-B.1A
 * Infraestrutura Operacional da Auditoria Administrativa Read-Only e Store Persistente CAS em GCS.
 *
 * ESCOPO ESTRITO DO GATE G3-B.1A:
 * - Implementação, documentação e validação LOCAL apenas.
 * - REMOTE_EXECUTION_ENABLED === false e G3B_OPERATIONAL_REMOTE_GATE_ENABLED === false.
 * - PROIBIDO ler/gravar Firestore real, criar bucket/SA/IAM real, publicar rules ou gerar credenciais reais.
 * - ZERO métodos de escrita no Firestore (zero set/update/delete/add/create/commit/batch/runTransaction).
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
  SecurityRulesImpactReport,
  SingleUseExecutionStore,
  SingleUseReservationInput,
  SingleUseReservationResult,
  buildSecurityRulesImpactReport,
  collectPaginatedDataset,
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
  '93aadd3ab56d8eb796ba607c8ca220f1b1b6a1632fada74ad760da6c75e4bdc9'
]);

const GIT_FULL_COMMIT_SHA_REGEX = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/;
const SAFE_CAS_SEGMENT_REGEX = /^[A-Za-z0-9._-]{1,128}$/;

export const AUTHORIZED_COMBINED_IAM_EVIDENCE_SOURCES = Object.freeze([
  'CLOUD_ASSET_ANALYZER_PLUS_POLICY_TROUBLESHOOTER',
  'CLOUD_ASSET_AND_POLICY_TROUBLESHOOTER'
]);

export const FORBIDDEN_CAS_STORE_KINDS = Object.freeze([
  'LOCAL_TEST_PERSISTENT_MOCK_STORE',
  'EPHEMERAL_IN_MEMORY_ONLY'
]);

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
  readonly trustedIssuerIdentities: readonly string[];
  readonly trustedEd25519PublicKeysByIssuer: Readonly<Record<string, KeyLike | string | Buffer>>;
  readonly expectedAdminIdentity: string;
  readonly expectedControlPlaneIdentity: string;
  readonly expectedIamInspectorPrincipals: readonly string[];
  readonly approvedGitCommitSha: string;
  readonly approvedArtifactSha256: string;
  readonly expectedCasBucketName: string;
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

const IAM_PREFLIGHT_MAX_AGE_MS = 30 * 60 * 1000;

export async function validateOperationalIamPreflight(params: {
  contract: OperationalRemoteAuthorizationContract;
  preflightChecker: OperationalIamPreflightChecker | null | undefined;
  trustedPolicy: OperationalTrustedPolicy;
  now?: Date;
}): Promise<OperationalRuntimeIdentityEvidence> {
  if (!params.preflightChecker || typeof params.preflightChecker.inspectOperationalRuntimeIdentity !== 'function') {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Preflight IAM e de identidade operacional é obrigatório e não pode ser omitido.'
    );
  }

  const ev = await params.preflightChecker.inspectOperationalRuntimeIdentity();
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
      'Evidência IAM rejeitada: inspectorPrincipal deve ser distinto da SA auditora e pertencer às identidades confiáveis.'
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

  if (!AUTHORIZED_COMBINED_IAM_EVIDENCE_SOURCES.includes(ev.evidenceSource)) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      `Fonte de evidência IAM não homologada: "${String(ev.evidenceSource)}".`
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

  // Janela temporal válida da evidência IAM
  const nowMs = (params.now ?? new Date()).getTime();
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
// Bloco D & B.3 — Store Persistente Externo CAS via Google Cloud Storage (ifGenerationMatch=0)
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

export interface CloudStorageBucketSecurityConfig {
  readonly uniformBucketLevelAccess: boolean;
  readonly publicAccessPreventionEnforced: boolean;
  readonly retentionPolicySeconds: number;
  readonly isRetentionPolicyLockedOrMinimumCompliant?: boolean;
}

export interface CloudStorageSingleUseStoreParams {
  readonly bucketName: string;
  readonly expectedBucketName: string;
  readonly projectId: string;
  readonly controlPlaneIdentity: string;
  readonly executorIdentity: string;
  readonly bucketSecurityConfig: CloudStorageBucketSecurityConfig;
  readonly uploadTransport: CloudStorageConditionalUploadTransport;
  readonly requestTimeoutMs?: number;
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
        `Payload CAS contém conteúdo sensível proibido (${pat}).`
      );
    }
  }
  return json;
}

export class CloudStorageSingleUseExecutionStore implements SingleUseExecutionStore {
  public readonly storeKind = 'EXTERNAL_PERSISTENT_CAS_STORE' as const;
  private readonly bucketName: string;
  private readonly expectedBucketName: string;
  private readonly projectId: string;
  private readonly controlPlaneIdentity: string;
  private readonly executorIdentity: string;
  private readonly bucketSecurityConfig: CloudStorageBucketSecurityConfig;
  private readonly uploadTransport: CloudStorageConditionalUploadTransport;
  private readonly requestTimeoutMs: number;

  constructor(params: CloudStorageSingleUseStoreParams) {
    const bucket = typeof params.bucketName === 'string' ? params.bucketName.trim() : '';
    const expectedBucket = typeof params.expectedBucketName === 'string' ? params.expectedBucketName.trim() : '';
    const proj = typeof params.projectId === 'string' ? params.projectId.trim() : '';
    const ctrlId = typeof params.controlPlaneIdentity === 'string' ? params.controlPlaneIdentity.trim() : '';
    const execId = typeof params.executorIdentity === 'string' ? params.executorIdentity.trim() : '';

    if (proj !== CANONICAL_PROJECT_ID) {
      throw new RemoteExecutionNotAuthorizedError(
        'PROJECT_MISMATCH',
        `Projeto divergente na configuração do store CAS GCS: esperado "${CANONICAL_PROJECT_ID}".`
      );
    }
    if (!bucket || !expectedBucket || bucket !== expectedBucket) {
      throw new RemoteExecutionNotAuthorizedError(
        'CAS_BUCKET_MISMATCH',
        `Bucket GCS de controle diverge do configurado na política confiável (${bucket} !== ${expectedBucket}).`
      );
    }
    if (!ctrlId || !execId || ctrlId.toLowerCase() === execId.toLowerCase()) {
      throw new RemoteExecutionNotAuthorizedError(
        'ISSUER_EXECUTOR_SEPARATION_VIOLATION',
        'Identidade control-plane do store CAS deve ser estritamente distinta da identidade executora read-only.'
      );
    }
    if (
      !params.bucketSecurityConfig ||
      params.bucketSecurityConfig.uniformBucketLevelAccess !== true ||
      params.bucketSecurityConfig.publicAccessPreventionEnforced !== true ||
      !Number.isFinite(params.bucketSecurityConfig.retentionPolicySeconds) ||
      params.bucketSecurityConfig.retentionPolicySeconds < G3B_CAS_MIN_RETENTION_SECONDS
    ) {
      throw new RemoteExecutionNotAuthorizedError(
        'REPLAY_STORE_REQUIRED',
        `Bucket GCS CAS exige Uniform Bucket-Level Access, Public Access Prevention e Retention Policy >= ${G3B_CAS_MIN_RETENTION_SECONDS}s.`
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
    this.controlPlaneIdentity = ctrlId;
    this.executorIdentity = execId;
    this.bucketSecurityConfig = params.bucketSecurityConfig;
    this.uploadTransport = params.uploadTransport;
    this.requestTimeoutMs = params.requestTimeoutMs ?? 5000;
  }

  public async reserveSingleUseExecution(
    input: SingleUseReservationInput
  ): Promise<SingleUseReservationResult> {
    if (this.uploadTransport.isLiveGcpHttpTransport === true && (!REMOTE_EXECUTION_ENABLED || !G3B_OPERATIONAL_REMOTE_GATE_ENABLED)) {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Transporte HTTP real de GCS bloqueado no gate G3-B.1A.'
      );
    }

    if (!SAFE_CAS_SEGMENT_REGEX.test(input.authorizationId) || input.authorizationId.includes('..')) {
      throw new RemoteExecutionNotAuthorizedError(
        'MISSING_OR_MALFORMED_CONTRACT',
        'authorizationId inválido para gravação segura no CAS.'
      );
    }

    const objectName = buildDeterministicCasObjectName(input.executionId);
    const bodyJson = assertSafeMinimalCasPayload({
      schemaVersion: 'g3b-cas-v1',
      executionId: input.executionId,
      authorizationId: input.authorizationId,
      projectId: this.projectId,
      databaseId: CANONICAL_DATABASE_ID,
      issuerIdentity: input.issuerIdentity,
      expectedAdminIdentity: input.expectedAdminIdentity,
      controlPlaneIdentity: this.controlPlaneIdentity,
      expiresAt: input.expiresAt,
      retentionSeconds: this.bucketSecurityConfig.retentionPolicySeconds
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
    } catch (err: unknown) {
      throw new RemoteExecutionNotAuthorizedError(
        'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
        `Falha de rede/transporte no store CAS GCS (fail-closed sem retry automático): ${(err as Error)?.message || String(err)}`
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
        persistenceVerified: true
      };
    }

    if (response.outcome === 'CREATED' && response.httpStatus === 200) {
      if (response.bucketName !== this.expectedBucketName) {
        throw new RemoteExecutionNotAuthorizedError(
          'CAS_BUCKET_MISMATCH',
          `Resposta CAS retornou bucket divergente "${response.bucketName}".`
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
        persistenceVerified: true
      };
    }

    // Timeout, resposta perdida, 401, 403 ou erro de rede -> FAIL-CLOSED sem retry automático
    throw new RemoteExecutionNotAuthorizedError(
      'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
      `Reserva CAS GCS não confirmada (${response.outcome}): execução abortada em modo fail-closed sem retentativa automática.`
    );
  }
}

/**
 * Bloco B.3 — Validador operacional estrito de Store CAS.
 * Rejeita terminantemente LOCAL_TEST_PERSISTENT_MOCK_STORE, EPHEMERAL_IN_MEMORY_ONLY,
 * lojas desconhecidas ou flags não verificadas pelo store persistente externo.
 */
export async function validateAndConsumeOperationalCasStore(params: {
  contract: OperationalRemoteAuthorizationContract;
  singleUseStore: SingleUseExecutionStore | null | undefined;
  expectedExecutorSelfDeclaredBypass?: boolean;
}): Promise<SingleUseReservationResult> {
  if (params.expectedExecutorSelfDeclaredBypass === true) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Flag de bypass do store CAS declarada pelo executor é terminantemente proibida.'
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
      `Store anti-replay rejeitado no fluxo operacional: "${declaredKind}" não é EXTERNAL_PERSISTENT_CAS_STORE.`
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
      `Resultado do store CAS inválido para modo operacional (storeKind="${String(reservation?.storeKind)}", persistenceVerified=${String(reservation?.persistenceVerified)}).`
    );
  }

  if (!reservation.reserved) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_EXECUTION_ID',
      `executionId "${params.contract.executionId}" já foi consumido anteriormente (HTTP 412 / replay bloqueado).`
    );
  }

  return reservation;
}

// ---------------------------------------------------------------------------
// Bloco B.4 — Leitor Remoto Operacional Estritamente Read-Only (DI Testável / Sem Acesso Real no G3-B.1A)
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
    throw new RemoteExecutionNotAuthorizedError(
      'SCOPE_MISMATCH',
      `familyId inválido para leitura de subcoleção read-only: "${String(familyId)}".`
    );
  }
  return trimmed;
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
        `Projeto divergente no leitor remoto: esperado "${CANONICAL_PROJECT_ID}".`
      );
    }
    if (dbTrimmed !== CANONICAL_DATABASE_ID || dbTrimmed !== TOOL_CANONICAL_DATABASE_ID) {
      throw new RemoteExecutionNotAuthorizedError(
        'DATABASE_MISMATCH',
        `Database ID divergente no leitor remoto: esperado "${CANONICAL_DATABASE_ID}".`
      );
    }
    if (!params.transport || typeof params.transport.fetchCollectionPage !== 'function') {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Transporte read-only ausente.'
      );
    }
    if (params.transport.isLiveRemoteTransport && (!REMOTE_EXECUTION_ENABLED || !G3B_OPERATIONAL_REMOTE_GATE_ENABLED)) {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Leitor remoto live permanece 100% bloqueado no gate G3-B.1A.'
      );
    }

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
    const res = await this.transport.fetchCollectionPage({
      projectId: this.projectId,
      databaseId: this.databaseId,
      collectionPath: 'families',
      selectFields: FAMILY_REQUIRED_PROJECTION_FIELDS,
      orderByField: '__name__',
      startAfterCursor: cursor,
      limit: pageSize,
      timeoutMs: requestTimeoutMs
    });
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
    const res = await this.transport.fetchCollectionPage({
      projectId: this.projectId,
      databaseId: this.databaseId,
      collectionPath: 'familyMemberships',
      selectFields: MEMBERSHIP_REQUIRED_PROJECTION_FIELDS,
      orderByField: '__name__',
      startAfterCursor: cursor,
      limit: pageSize,
      timeoutMs: requestTimeoutMs
    });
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
    const res = await this.transport.fetchCollectionPage({
      projectId: this.projectId,
      databaseId: this.databaseId,
      collectionPath: `families/${safeFamilyId}/members`,
      selectFields: MEMBER_REQUIRED_PROJECTION_FIELDS,
      orderByField: '__name__',
      startAfterCursor: cursor,
      limit: pageSize,
      timeoutMs: requestTimeoutMs
    });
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
// Bloco G & H — Pipeline Fail-Closed de 16 Etapas (OperationalRemoteAuditOrchestrator)
// ---------------------------------------------------------------------------

export interface OperationalAuditInputParams {
  readonly contract: OperationalRemoteAuthorizationContract | null | undefined;
  readonly expectedCodeVersion: string | undefined | null;
  readonly runtimeProvenance: RuntimeArtifactProvenance | null | undefined;
  readonly trustedPolicy: OperationalTrustedPolicy;
  readonly preflightChecker: OperationalIamPreflightChecker | null | undefined;
  readonly singleUseStore: SingleUseExecutionStore | null | undefined;
  readonly readOnlyTransport: ReadOnlyRemoteFirestorePageTransport | null | undefined;
  readonly requestedLimitsOverride?: AuditExecutionLimits;
  readonly rawInputFlags?: Record<string, unknown>;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: Date;
  readonly onStepTrace?: (step: string) => void;
  readonly onLiveCredentialOrSdkAttempted?: () => void;
}

export interface OperationalAuditPipelineOutput {
  readonly report: SecurityRulesImpactReport;
  readonly executionTrace: readonly string[];
  readonly preflightEvidence: OperationalRuntimeIdentityEvidence;
  readonly casReservation: SingleUseReservationResult;
  readonly gateMode: 'LOCAL_DEPENDENCY_INJECTION_HARNESS_ONLY';
}

function assertOperationalLimitsWithinContractAndPolicy(params: {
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
        `Limite do contrato "${key}" (${resolvedContract[key]}) excede o teto confiável (${resolvedCeiling[key]}).`
      );
    }
    if (params.requestedLimitsOverride && params.requestedLimitsOverride[key] !== undefined) {
      const requestedVal = params.requestedLimitsOverride[key]!;
      if (requestedVal > resolvedContract[key] || requestedVal > resolvedCeiling[key]) {
        throw new RemoteExecutionNotAuthorizedError(
          'LIMITS_EXCEED_POLICY_CEILING',
          `Executor tentou elevar "${key}" (${requestedVal}) acima do limite assinado no contrato (${resolvedContract[key]}).`
        );
      }
    }
  }

  return resolvedContract;
}

export class OperationalRemoteAuditOrchestrator {
  public static readonly gateRemoteExecutionEnabled = REMOTE_EXECUTION_ENABLED;
  public static readonly gateG3BOperationalEnabled = G3B_OPERATIONAL_REMOTE_GATE_ENABLED;

  /**
   * Ponto de entrada operacional remoto.
   * No gate G3-B.1A (e enquanto ambas as travas compiladas forem false), falha fechado na 1a linha
   * ANTES de acionar verificador, proveniência, preflight IAM, store CAS, credenciais, SDK ou rede.
   */
  public static async executeAuthorizedOperationalRemoteAudit(
    _params: OperationalAuditInputParams
  ): Promise<never> {
    if (!REMOTE_EXECUTION_ENABLED || !G3B_OPERATIONAL_REMOTE_GATE_ENABLED) {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Execução remota operacional 100% desabilitada no gate B.5.5-PRE-PILOT-G3-B.1A (aguardando G3-B.1B e G3-B.2).'
      );
    }
    throw new RemoteExecutionNotAuthorizedError(
      'GATE_G3A_REMOTE_DISABLED',
      'Execução remota bloqueada.'
    );
  }

  /**
   * Executor do pipeline completo de 16 etapas para validação LOCAL via injeção de dependências.
   * Rejeita estritamente qualquer transporte live de GCP e garante que NENHUMA leitura de negócio
   * ocorra antes da conclusão das etapas 2..11 (contrato, assinatura, proveniência, IAM e CAS).
   */
  public static async runOperationalPipelineLocalDryTestHarness(
    params: OperationalAuditInputParams
  ): Promise<OperationalAuditPipelineOutput> {
    const trace: string[] = [];
    const recordStep = (step: string) => {
      trace.push(step);
      params.onStepTrace?.(step);
    };

    const env = params.env ?? process.env;
    const rawFlags = params.rawInputFlags ?? {};

    // Etapa 2: Bloqueio de flags simples, env vars de bypass e FIRESTORE_EMULATOR_HOST
    recordStep('STEP_02_ENV_AND_BYPASS_FLAGS_CHECK');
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

    // Etapa 3: Validação estrutural do contrato operacional e separação das 3 identidades
    recordStep('STEP_03_CONTRACT_AND_THREE_IDENTITIES_VALIDATION');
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

    // Etapa 4: Verificação criptográfica ED25519 usando exclusivamente chave pública externa confiável (por emissor)
    recordStep('STEP_04_EXTERNAL_TRUSTED_ED25519_VERIFICATION');
    const trustedPublicKey = policy.trustedEd25519PublicKeysByIssuer[issuerNormalized];
    if (!trustedPublicKey) {
      throw new RemoteExecutionNotAuthorizedError(
        'INVALID_SIGNATURE',
        `Nenhuma chave pública ED25519 confiável configurada para o emissor "${issuerNormalized}".`
      );
    }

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
      now: params.now,
      rawInputFlags: params.rawInputFlags,
      env
    });

    if (c.purpose !== EXPECTED_REMOTE_AUDIT_PURPOSE) {
      throw new RemoteExecutionNotAuthorizedError('PURPOSE_MISMATCH', 'Finalidade inválida.');
    }
    if (c.collectionScope.some(item => !(ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE as readonly string[]).includes(item))) {
      throw new RemoteExecutionNotAuthorizedError('SCOPE_MISMATCH', 'Escopo fora da allowlist.');
    }

    // Etapa 5: Bloco B.1 — Validação estrita de commit SHA completo e proveniência externa do artefato
    recordStep('STEP_05_COMMIT_SHA_AND_ARTIFACT_PROVENANCE_CHECK');
    verifyOperationalCodeProvenance({
      expectedCodeVersion: params.expectedCodeVersion,
      contractCodeVersion: c.codeVersion,
      contractArtifactSha256: c.artifactSha256,
      runtimeProvenance: params.runtimeProvenance,
      trustedPolicy: policy
    });

    // Etapa 6: Validação dos limites operacionais vinculados ao contrato e teto da política confiável
    recordStep('STEP_06_BOUNDED_LIMITS_VALIDATION');
    const appliedLimits = assertOperationalLimitsWithinContractAndPolicy({
      contractLimits: c.limits,
      policyCeiling: policy.requiredLimitsCeiling,
      requestedLimitsOverride: params.requestedLimitsOverride
    });

    // Etapa 7: Bloco B.2 & F — Preflight IAM & Identidade Obrigatório (evidência combinada e não inconclusiva)
    recordStep('STEP_07_MANDATORY_IAM_AND_IDENTITY_PREFLIGHT');
    const preflightEvidence = await validateOperationalIamPreflight({
      contract: c,
      preflightChecker: params.preflightChecker,
      trustedPolicy: policy,
      now: params.now
    });

    // Etapa 8: Bloco B.3 & D — Reserva single-use atômica em store CAS externo persistente (rejeita mock local/em memória)
    recordStep('STEP_08_EXTERNAL_PERSISTENT_CAS_RESERVATION');
    const casReservation = await validateAndConsumeOperationalCasStore({
      contract: c,
      singleUseStore: params.singleUseStore
    });

    // Etapa 9: Validação de transporte read-only e trava de não-execução live no G3-B.1A
    recordStep('STEP_09_READ_ONLY_TRANSPORT_AND_GATE_ISOLATION_CHECK');
    if (!params.readOnlyTransport) {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Transporte read-only não fornecido.'
      );
    }
    if (params.readOnlyTransport.isLiveRemoteTransport) {
      params.onLiveCredentialOrSdkAttempted?.();
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Transporte live remoto do GCP não pode ser acionado pelo harness local de G3-B.1A.'
      );
    }

    // Etapa 10: Instanciação do leitor remoto estritamente read-only com alvo canônico
    recordStep('STEP_10_READ_ONLY_READER_INITIALIZATION');
    const reader = new RemoteFirestoreReadOnlyAuditReader({
      projectId: c.projectId,
      databaseId: c.databaseId,
      transport: params.readOnlyTransport,
      env
    });

    // Etapa 11: Pré-condição de leitura verificada (zero leituras antes das etapas 2..10)
    recordStep('STEP_11_PRE_READ_BARRIER_PASSED');

    // Etapa 12: Coleta paginada com ordenação __name__, projeção mínima e controle rígido de cota/tempo
    recordStep('STEP_12_PAGINATED_PROJECTED_READ_ONLY_COLLECTION');
    const { dataset, metrics } = await collectPaginatedDataset(reader, appliedLimits);

    // Etapa 13: Avaliação de paridade com hasValidActiveMembership e isAdminOfFamily
    recordStep('STEP_13_RULES_PARITY_AND_ADMIN_LOCKOUT_ANALYSIS');

    // Etapa 14: Pseudonimização HMAC-SHA256 com chave confiável e eliminação de PII/IDs brutos
    recordStep('STEP_14_HMAC_PSEUDONYMIZATION_AND_PII_STRIPPING');
    const report = buildSecurityRulesImpactReport({
      readerMetadata: reader.getReaderMetadata(),
      dataset,
      executionMetrics: metrics,
      hmacSecret: policy.hmacPseudonymizationKey
    });

    // Etapa 15: Consolidação de recomendação GO/NO-GO (parcial bloqueia deploy; zero auto-remediação)
    recordStep('STEP_15_REPORT_AND_DEPLOY_GATE_DECISION');

    // Etapa 16: Finalização auditável sem mutação
    recordStep('STEP_16_COMPLETED_ZERO_MUTATIONS');

    return {
      report,
      executionTrace: Object.freeze([...trace]),
      preflightEvidence,
      casReservation,
      gateMode: 'LOCAL_DEPENDENCY_INJECTION_HARNESS_ONLY'
    };
  }
}
