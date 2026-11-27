/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-B.1A-HF1 (BLOCO C)
 * HARNESS DE TESTE LOCAL ISOLADO (MÓDULO EXCLUSIVO DE TESTES — EXCLUÍDO DE functions/lib/).
 *
 * IMPORTANTE:
 * - Este arquivo reside em functions/src/tests/ (excluído por tsconfig.json) e NÃO faz parte
 *   do código operacional de produção nem de functions/src/index.ts.
 * - O relógio injetável (testClockNowMs) e adaptadores simulados existem EXCLUSIVAMENTE aqui.
 * - Qualquer dependência real do GCP/SDK/credencial é bloqueada ANTES de acionar verificadores,
 *   preflight IAM, store CAS, carregamento de credenciais, inicialização de SDK ou transporte.
 */

import {
  CANONICAL_DATABASE_ID,
  CANONICAL_PROJECT_ID,
  ReadOnlyPageResult,
  RemoteExecutionNotAuthorizedError,
  SecurityRulesImpactReport,
  SingleUseExecutionStore,
  buildSecurityRulesImpactReport,
  collectPaginatedDataset,
  type AuditExecutionLimits
} from '../services/membershipReadOnlyAuditArchitecture';
import {
  CloudStorageConditionalUploadRequest,
  CloudStorageConditionalUploadResponse,
  CloudStorageConditionalUploadTransport,
  CloudStorageSingleUseExecutionStore,
  G3B_REFERENCE_IDENTITIES,
  OperationalCasInfrastructureVerifier,
  OperationalIamPreflightChecker,
  OperationalRemoteAuthorizationContract,
  OperationalRuntimeIdentityEvidence,
  OperationalSingleUseReservationResult,
  OperationalTrustedPolicy,
  PreReadTemporalRevalidationResult,
  ReadOnlyRemoteFirestorePageTransport,
  RemoteCollectionPageFetchParams,
  RemoteFirestoreReadOnlyAuditReader,
  RuntimeArtifactProvenance,
  VerifiedCasInfrastructureEvidence,
  assertNoRealGcpDependenciesWhenGateDisabled,
  assertOperationalLimitsWithinContractAndPolicy,
  createBoundOperationalCasStore,
  revalidateTemporalStateBeforeRead,
  validateAndConsumeOperationalCasStore,
  validateOperationalContractAndThreeIdentities,
  validateOperationalEnvironmentAndFlags,
  validateOperationalIamPreflight,
  verifyOperationalCasInfrastructure,
  verifyOperationalCodeProvenance
} from '../services/membershipRemoteAuditOperationalG3B';

export interface LocalDryTestHarnessInputParams {
  readonly contract: OperationalRemoteAuthorizationContract | null | undefined;
  readonly expectedCodeVersion: string | undefined | null;
  readonly runtimeProvenance: RuntimeArtifactProvenance | null | undefined;
  readonly trustedPolicy: OperationalTrustedPolicy;
  readonly preflightChecker: OperationalIamPreflightChecker | null | undefined;
  readonly casInfraVerifier?: OperationalCasInfrastructureVerifier | null | undefined;
  readonly singleUseStore?: SingleUseExecutionStore | null | undefined;
  readonly casUploadTransport?: CloudStorageConditionalUploadTransport | null | undefined;
  readonly readOnlyTransport: ReadOnlyRemoteFirestorePageTransport | null | undefined;
  readonly requestedLimitsOverride?: AuditExecutionLimits;
  readonly expectedExecutorSelfDeclaredBypass?: boolean;
  readonly rawInputFlags?: Record<string, unknown>;
  readonly env?: NodeJS.ProcessEnv;
  /** Relógio injetável exclusivo do harness de testes locais. Nunca existe no fluxo operacional real. */
  readonly testClockNowMs?: () => number;
  readonly onStepTrace?: (step: string) => void;
  readonly onLiveCredentialOrSdkAttempted?: () => void;
}

export interface LocalDryTestHarnessOutput {
  readonly report: SecurityRulesImpactReport;
  readonly executionTrace: readonly string[];
  readonly preflightEvidence: OperationalRuntimeIdentityEvidence;
  readonly casInfraEvidence: VerifiedCasInfrastructureEvidence;
  readonly casReservation: OperationalSingleUseReservationResult;
  readonly temporalRevalidation: PreReadTemporalRevalidationResult;
  readonly gateMode: 'LOCAL_DEPENDENCY_INJECTION_HARNESS_ONLY';
}

export function buildValidOperationalCasInfraEvidence(
  contract: OperationalRemoteAuthorizationContract,
  trustedPolicy: OperationalTrustedPolicy,
  overrides: Partial<VerifiedCasInfrastructureEvidence> = {},
  nowMs = Date.now()
): VerifiedCasInfrastructureEvidence {
  return {
    verifiedViaControlPlaneApi: true,
    evidenceSource: 'GCS_BUCKET_METADATA_AND_IAM_POLICY_INSPECTOR',
    bucketName: trustedPolicy.expectedCasBucketName,
    projectId: CANONICAL_PROJECT_ID,
    databaseId: CANONICAL_DATABASE_ID,
    uniformBucketLevelAccess: true,
    publicAccessPreventionEnforced: true,
    retentionPolicySeconds: 86400,
    controlPlaneIdentity: trustedPolicy.expectedControlPlaneIdentity,
    controlPlaneEffectiveRolesOnBucket: ['roles/storage.objectCreator'],
    auditorIdentity: trustedPolicy.expectedAdminIdentity,
    auditorHasAnyBucketAccess: false,
    inspectorPrincipal: trustedPolicy.expectedIamInspectorPrincipals[0] || G3B_REFERENCE_IDENTITIES.iamPreflightInspectorIdentity,
    verifiedAt: new Date(nowMs - 5_000).toISOString(),
    validUntil: new Date(nowMs + 15 * 60_000).toISOString(),
    ...overrides
  };
}

export class InMemorySimulatedGcsConditionalTransport implements CloudStorageConditionalUploadTransport {
  public readonly objects: Record<string, { generation: string; bodyJson: string }> = Object.create(null);
  private readonly inflightLocks: Record<string, boolean> = Object.create(null);
  private nextGeneration = 1000;
  public uploadCalls = 0;

  public async uploadObjectConditionallyIfGenerationMatchZero(
    req: CloudStorageConditionalUploadRequest
  ): Promise<CloudStorageConditionalUploadResponse> {
    this.uploadCalls++;
    const fullKey = `${req.bucketName}/${req.objectName}`;
    if (req.ifGenerationMatch !== 0) {
      throw new Error('ifGenerationMatch precisa ser estritamente 0');
    }
    if (this.inflightLocks[fullKey] || this.objects[fullKey]) {
      return {
        outcome: 'PRECONDITION_FAILED',
        httpStatus: 412,
        bucketName: req.bucketName,
        objectName: req.objectName
      };
    }
    this.inflightLocks[fullKey] = true;
    await new Promise(resolve => setTimeout(resolve, 5));
    const gen = String(++this.nextGeneration);
    this.objects[fullKey] = { generation: gen, bodyJson: req.bodyJson };
    return {
      outcome: 'CREATED',
      httpStatus: 200,
      bucketName: req.bucketName,
      objectName: req.objectName,
      generation: gen
    };
  }
}

export function createFakeReadOnlyTransport(params?: {
  onFetch?: (req: RemoteCollectionPageFetchParams) => void;
}): ReadOnlyRemoteFirestorePageTransport {
  const families = [
    {
      docId: 'fam-clean-01',
      data: { id: 'fam-clean-01', ownerUserId: 'uid-admin-1', name: 'PII Família Secreta', secretNote: 'NAO_VAZAR' }
    },
    {
      docId: 'fam-lockout-02',
      data: { id: 'fam-lockout-02', ownerUserId: 'uid-pending-2', name: 'PII Lockout Casa', phone: '+55 11 99999-0000' }
    }
  ];
  const memberships = [
    {
      docId: 'fam-clean-01_uid-admin-1',
      data: { familyId: 'fam-clean-01', userId: 'uid-admin-1', memberId: 'm1', role: 'ADMIN', status: 'ACTIVE', email: 'pii@example.com' }
    },
    {
      docId: 'fam-lockout-02_uid-pending-2',
      data: { familyId: 'fam-lockout-02', userId: 'uid-pending-2', memberId: 'm2', role: 'ADMIN', status: 'PENDING', fcmToken: 'fcm-secret-99' }
    }
  ];
  const membersByFam: Record<string, Array<{ docId: string; data: Record<string, unknown> }>> = {
    'fam-clean-01': [{ docId: 'm1', data: { id: 'm1', userId: 'uid-admin-1', role: 'ADMIN', active: true, name: 'Maria PII' } }],
    'fam-lockout-02': [{ docId: 'm2', data: { id: 'm2', userId: 'uid-pending-2', role: 'ADMIN', active: true, email: 'joao@pii.com' } }]
  };

  function sliceSorted(
    list: Array<{ docId: string; data: Record<string, unknown> }>,
    cursor: string | null,
    limit: number
  ): ReadOnlyPageResult<{ docId: string; data: Record<string, unknown> }> {
    const startIdx = cursor ? list.findIndex(x => x.docId > cursor) : 0;
    if (startIdx < 0) {
      return { items: [], nextCursor: null, hasMore: false, estimatedBillableReads: 1 };
    }
    const items = list.slice(startIdx, startIdx + limit);
    const hasMore = startIdx + items.length < list.length;
    return {
      items,
      nextCursor: hasMore && items.length > 0 ? items[items.length - 1].docId : null,
      hasMore,
      estimatedBillableReads: Math.max(1, items.length)
    };
  }

  return {
    isLiveRemoteTransport: false,
    async fetchCollectionPage(req) {
      params?.onFetch?.(req);
      if (req.collectionPath === 'families') {
        return sliceSorted(families, req.startAfterCursor, req.limit);
      }
      if (req.collectionPath === 'familyMemberships') {
        return sliceSorted(memberships, req.startAfterCursor, req.limit);
      }
      if (req.collectionPath.startsWith('families/') && req.collectionPath.endsWith('/members')) {
        const famId = req.collectionPath.split('/')[1];
        return sliceSorted(membersByFam[famId] || [], req.startAfterCursor, req.limit);
      }
      throw new Error('UNEXPECTED_COLLECTION_SCOPE');
    }
  };
}

/**
 * Harness isolado exclusivo para execução de testes locais com DI.
 * Mantém exatamente a ordenação operacional das etapas, incluindo detecção prévia de dependências reais
 * ANTES de chamar qualquer dependência externa e revalidação temporal pós-CAS antes da 1a leitura.
 */
export async function runOperationalPipelineLocalDryTestHarness(
  params: LocalDryTestHarnessInputParams
): Promise<LocalDryTestHarnessOutput> {
  const trace: string[] = [];
  const recordStep = (step: string) => {
    trace.push(step);
    params.onStepTrace?.(step);
  };

  const env = params.env ?? process.env;
  const nowFn = params.testClockNowMs ?? (() => Date.now());

  // Barreira Bloco C: rejeita qualquer dependência real GCP/SDK/credencial/URL ANTES de chamar
  // verificadores externos, preflight IAM, store CAS, carregamento de credenciais ou transporte.
  assertNoRealGcpDependenciesWhenGateDisabled({
    env,
    dependencies: [
      params.preflightChecker,
      params.casInfraVerifier,
      params.singleUseStore,
      params.casUploadTransport,
      params.readOnlyTransport
    ],
    onLiveCredentialOrSdkAttempted: params.onLiveCredentialOrSdkAttempted
  });

  // Etapa 2: Flags simples / bypass env / emulador
  recordStep('STEP_02_ENV_AND_BYPASS_FLAGS_CHECK');
  validateOperationalEnvironmentAndFlags({
    env,
    rawInputFlags: params.rawInputFlags
  });

  // Etapa 3 & 4: Contrato operacional, 3 identidades distintas e assinatura ED25519 via política confiável
  recordStep('STEP_03_CONTRACT_AND_THREE_IDENTITIES_VALIDATION');
  recordStep('STEP_04_EXTERNAL_TRUSTED_ED25519_VERIFICATION');
  const contract = await validateOperationalContractAndThreeIdentities({
    contract: params.contract,
    trustedPolicy: params.trustedPolicy,
    rawInputFlags: params.rawInputFlags,
    env,
    trustedClockNowMsOverride: nowFn()
  });

  // Etapa 5: Proveniência estrita de commit SHA e artefato
  recordStep('STEP_05_COMMIT_SHA_AND_ARTIFACT_PROVENANCE_CHECK');
  verifyOperationalCodeProvenance({
    expectedCodeVersion: params.expectedCodeVersion,
    contractCodeVersion: contract.codeVersion,
    contractArtifactSha256: contract.artifactSha256,
    runtimeProvenance: params.runtimeProvenance,
    trustedPolicy: params.trustedPolicy
  });

  // Etapa 6: Limites vinculados ao contrato e teto confiável
  recordStep('STEP_06_BOUNDED_LIMITS_VALIDATION');
  const appliedLimits = assertOperationalLimitsWithinContractAndPolicy({
    contractLimits: contract.limits,
    policyCeiling: params.trustedPolicy.requiredLimitsCeiling,
    requestedLimitsOverride: params.requestedLimitsOverride
  });

  // Etapa 7: Preflight IAM & Identidade Obrigatório
  recordStep('STEP_07_MANDATORY_IAM_AND_IDENTITY_PREFLIGHT');
  const preflightEvidence = await validateOperationalIamPreflight({
    contract,
    preflightChecker: params.preflightChecker,
    trustedPolicy: params.trustedPolicy,
    trustedClockNowMsOverride: nowFn()
  });

  // Etapa 7B: Verificação operacional de infraestrutura do bucket CAS e identidade control-plane
  recordStep('STEP_07B_CAS_INFRASTRUCTURE_AND_CONTROL_PLANE_VERIFICATION');
  const effectiveInfraVerifier: OperationalCasInfrastructureVerifier | null | undefined =
    params.casInfraVerifier === undefined
      ? {
          async verifyCasBucketAndControlPlaneBinding() {
            return buildValidOperationalCasInfraEvidence(contract, params.trustedPolicy, {}, nowFn());
          }
        }
      : params.casInfraVerifier;

  const casInfraEvidence = await verifyOperationalCasInfrastructure({
    contract,
    trustedPolicy: params.trustedPolicy,
    infraVerifier: effectiveInfraVerifier,
    trustedClockNowMsOverride: nowFn(),
    onLiveCredentialOrSdkAttempted: params.onLiveCredentialOrSdkAttempted
  });

  // Etapa 8: Consumo single-use em store CAS vinculado à política confiável
  recordStep('STEP_08_EXTERNAL_PERSISTENT_CAS_RESERVATION');
  const boundStore: SingleUseExecutionStore | null | undefined =
    params.singleUseStore !== undefined
      ? params.singleUseStore
      : params.casUploadTransport
        ? createBoundOperationalCasStore({
            trustedPolicy: params.trustedPolicy,
            contract,
            casInfraEvidence,
            uploadTransport: params.casUploadTransport
          })
        : null;

  const casReservation = await validateAndConsumeOperationalCasStore({
    contract,
    trustedPolicy: params.trustedPolicy,
    casInfraEvidence,
    singleUseStore: boundStore,
    expectedExecutorSelfDeclaredBypass: params.expectedExecutorSelfDeclaredBypass
  });

  // Etapa 9: Transporte read-only e trava de isolamento
  recordStep('STEP_09_READ_ONLY_TRANSPORT_AND_GATE_ISOLATION_CHECK');
  if (!params.readOnlyTransport) {
    throw new RemoteExecutionNotAuthorizedError(
      'GATE_G3A_REMOTE_DISABLED',
      'Transporte read-only não fornecido.'
    );
  }
  assertNoRealGcpDependenciesWhenGateDisabled({
    env,
    dependencies: [params.readOnlyTransport],
    onLiveCredentialOrSdkAttempted: params.onLiveCredentialOrSdkAttempted
  });

  // Etapa 10: Instanciação do leitor remoto estritamente read-only
  recordStep('STEP_10_READ_ONLY_READER_INITIALIZATION');
  const reader = new RemoteFirestoreReadOnlyAuditReader({
    projectId: contract.projectId,
    databaseId: contract.databaseId,
    transport: params.readOnlyTransport,
    env
  });

  // Etapa 10A (Bloco A): Revalidação temporal pós-CAS imediatamente antes da primeira leitura
  recordStep('STEP_10A_PRE_READ_TEMPORAL_REVALIDATION');
  const temporalRevalidation = revalidateTemporalStateBeforeRead({
    contract,
    iamEvidence: preflightEvidence,
    casInfraEvidence,
    appliedLimits,
    trustedClockNowMsOverride: nowFn()
  });

  // Etapa 11: Pré-condição de leitura verificada
  recordStep('STEP_11_PRE_READ_BARRIER_PASSED');

  // Etapa 12: Coleta paginada limitada ao menor valor entre maxDurationMs e janela restante da autorização
  recordStep('STEP_12_PAGINATED_PROJECTED_READ_ONLY_COLLECTION');
  const { dataset, metrics } = await collectPaginatedDataset(
    reader,
    temporalRevalidation.effectiveLimits,
    {
      authDeadlineMs: temporalRevalidation.authDeadlineMs,
      getClockNowMs: nowFn
    }
  );

  // Etapas 13–16: Paridade, pseudonimização e relatório sem mutação
  recordStep('STEP_13_RULES_PARITY_AND_ADMIN_LOCKOUT_ANALYSIS');
  recordStep('STEP_14_HMAC_PSEUDONYMIZATION_AND_PII_STRIPPING');
  const report = buildSecurityRulesImpactReport({
    readerMetadata: reader.getReaderMetadata(),
    dataset,
    executionMetrics: metrics,
    hmacSecret: params.trustedPolicy.hmacPseudonymizationKey
  });

  recordStep('STEP_15_REPORT_AND_DEPLOY_GATE_DECISION');
  recordStep('STEP_16_COMPLETED_ZERO_MUTATIONS');

  return {
    report,
    executionTrace: Object.freeze([...trace]),
    preflightEvidence,
    casInfraEvidence,
    casReservation,
    temporalRevalidation,
    gateMode: 'LOCAL_DEPENDENCY_INJECTION_HARNESS_ONLY'
  };
}
