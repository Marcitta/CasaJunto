/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-B.1A (BLOCO J)
 * Suíte local de validação operacional da auditoria read-only, store CAS GCS (ifGenerationMatch=0),
 * proveniência de commit/artefato, preflight IAM obrigatório e pipeline fail-closed de 16 etapas.
 *
 * REGRAS DE TRANSPARÊNCIA:
 * - Cada cenário indica explicitamente [UNIT], [MOCK], [INTEGRATION-LOCAL], [STATIC] ou [DOCS].
 * - NENHUM teste acessa GCP/GCS/Firestore real nem cria recursos/credenciais reais.
 * - O comportamento real do GCS e IAM em nuvem depende exclusivamente do futuro gate G3-B.1B.
 */

import { generateKeyPairSync } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  CANONICAL_DATABASE_ID
} from '../services/membershipAuditTool';
import {
  ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE,
  CANONICAL_PROJECT_ID,
  EXPECTED_REMOTE_AUDIT_PURPOSE,
  REMOTE_EXECUTION_ENABLED,
  ReadOnlyPageResult,
  RemoteExecutionNotAuthorizedError,
  SingleUseExecutionStore,
  collectPaginatedDataset
} from '../services/membershipReadOnlyAuditArchitecture';
import {
  CloudStorageBucketSecurityConfig,
  CloudStorageConditionalUploadRequest,
  CloudStorageConditionalUploadResponse,
  CloudStorageConditionalUploadTransport,
  CloudStorageSingleUseExecutionStore,
  G3B_OPERATIONAL_REMOTE_GATE_ENABLED,
  G3B_RECOMMENDED_INITIAL_LIMITS,
  G3B_REFERENCE_IDENTITIES,
  OperationalIamPreflightChecker,
  OperationalRemoteAuditOrchestrator,
  OperationalRemoteAuthorizationContract,
  OperationalRuntimeIdentityEvidence,
  OperationalTrustedPolicy,
  ReadOnlyRemoteFirestorePageTransport,
  RemoteCollectionPageFetchParams,
  RemoteFirestoreReadOnlyAuditReader,
  RuntimeArtifactProvenance,
  buildDeterministicCasObjectName,
  createOperationalEd25519Signature,
  validateAndConsumeOperationalCasStore,
  validateOperationalIamPreflight,
  verifyOperationalCodeProvenance
} from '../services/membershipRemoteAuditOperationalG3B';

const APPROVED_COMMIT_SHA = '4f3c2b1a9e8d7c6b5a4f3c2b1a9e8d7c6b5a4f3c';
const APPROVED_ARTIFACT_SHA256 = 'a'.repeat(64);
const TEST_CAS_BUCKET = 'casajunto-g3b-cas-control-trusty-coder-386311';
const TEST_HMAC_KEY = 'g3b1a-dedicated-hmac-pseudonymization-key-32b';

const issuerKeyPair = generateKeyPairSync('ed25519');

function createTrustedPolicy(
  overrides: Partial<OperationalTrustedPolicy> = {}
): OperationalTrustedPolicy {
  return {
    trustedIssuerIdentities: [G3B_REFERENCE_IDENTITIES.issuerIdentity],
    trustedEd25519PublicKeysByIssuer: {
      [G3B_REFERENCE_IDENTITIES.issuerIdentity]: issuerKeyPair.publicKey
    },
    expectedAdminIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
    expectedControlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
    expectedIamInspectorPrincipals: [G3B_REFERENCE_IDENTITIES.iamPreflightInspectorIdentity],
    approvedGitCommitSha: APPROVED_COMMIT_SHA,
    approvedArtifactSha256: APPROVED_ARTIFACT_SHA256,
    expectedCasBucketName: TEST_CAS_BUCKET,
    requiredLimitsCeiling: G3B_RECOMMENDED_INITIAL_LIMITS,
    hmacPseudonymizationKey: TEST_HMAC_KEY,
    ...overrides
  };
}

function buildOperationalSignedContract(
  overrides: Partial<Omit<OperationalRemoteAuthorizationContract, 'signature'>> = {},
  signingKey = issuerKeyPair.privateKey
): OperationalRemoteAuthorizationContract {
  const now = Date.now();
  const unsigned: Omit<OperationalRemoteAuthorizationContract, 'signature'> = {
    authorizationId: `auth-g3b1a-${now}`,
    projectId: CANONICAL_PROJECT_ID,
    databaseId: CANONICAL_DATABASE_ID,
    purpose: EXPECTED_REMOTE_AUDIT_PURPOSE,
    collectionScope: [...ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE],
    issuerIdentity: G3B_REFERENCE_IDENTITIES.issuerIdentity,
    expectedAdminIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
    controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
    issuedAt: new Date(now - 30_000).toISOString(),
    expiresAt: new Date(now + 30 * 60_000).toISOString(),
    executionId: `exec-g3b1a-${now}-${Math.random().toString(36).slice(2, 7)}`,
    codeVersion: APPROVED_COMMIT_SHA,
    artifactSha256: APPROVED_ARTIFACT_SHA256,
    limits: G3B_RECOMMENDED_INITIAL_LIMITS,
    signatureAlgorithm: 'ED25519',
    ...overrides
  };
  return {
    ...unsigned,
    signature: createOperationalEd25519Signature(unsigned, signingKey)
  };
}

function buildValidProvenance(
  overrides: Partial<RuntimeArtifactProvenance> = {}
): RuntimeArtifactProvenance {
  return {
    verifiedViaExternalBuildProvenance: true,
    gitCommitSha: APPROVED_COMMIT_SHA,
    isGitWorkingTreeClean: true,
    artifactSha256: APPROVED_ARTIFACT_SHA256,
    provenanceSource: 'GITHUB_ACTIONS_ATTESTATION_V1',
    declaredSelfReportedByExecutor: false,
    ...overrides
  };
}

function buildValidOperationalIamEvidence(
  contract: OperationalRemoteAuthorizationContract,
  overrides: Partial<OperationalRuntimeIdentityEvidence> = {}
): OperationalRuntimeIdentityEvidence {
  const now = Date.now();
  return {
    activePrincipal: contract.expectedAdminIdentity,
    verifiedViaExternalRuntime: true,
    evidenceSource: 'CLOUD_ASSET_ANALYZER_PLUS_POLICY_TROUBLESHOOTER',
    evidenceReliability: 'AUTHORITATIVE_POLICY_EVALUATOR',
    effectiveRoles: ['roles/datastore.viewer'],
    inheritedRoles: [],
    effectivePermissions: [
      'datastore.entities.get',
      'datastore.entities.list',
      'datastore.databases.get'
    ],
    hasUnknownOrInconclusivePermissions: false,
    iamConditionVerified: true,
    iamConditionState: 'SCOPED_TO_CANONICAL_DATABASE',
    scopedDatabaseId: CANONICAL_DATABASE_ID,
    inspectorPrincipal: G3B_REFERENCE_IDENTITIES.iamPreflightInspectorIdentity,
    evaluatedProjectId: CANONICAL_PROJECT_ID,
    evaluatedDatabaseId: CANONICAL_DATABASE_ID,
    evaluatedCommitSha: APPROVED_COMMIT_SHA,
    evaluatedExecutionId: contract.executionId,
    verifiedAt: new Date(now - 5_000).toISOString(),
    validUntil: new Date(now + 15 * 60_000).toISOString(),
    denyPoliciesEvaluated: true,
    orgAndFolderPoliciesEvaluated: true,
    customRolesExpanded: true,
    policyTroubleshooterChecked: true,
    cloudAssetAnalyzeIamChecked: true,
    testIamPermissionsUsedAsSoleProof: false,
    ...overrides
  };
}

function buildValidBucketSecurity(
  overrides: Partial<CloudStorageBucketSecurityConfig> = {}
): CloudStorageBucketSecurityConfig {
  return {
    uniformBucketLevelAccess: true,
    publicAccessPreventionEnforced: true,
    retentionPolicySeconds: 86400,
    ...overrides
  };
}

class InMemorySimulatedGcsConditionalTransport implements CloudStorageConditionalUploadTransport {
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

function createFakeReadOnlyTransport(params?: {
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
      throw new Error(`Coleção inesperada fora do escopo: ${req.collectionPath}`);
    }
  };
}

async function expectNotAuthorized(
  fn: () => Promise<unknown> | unknown,
  expectedReason: RemoteExecutionNotAuthorizedError['reasonCode'],
  label: string
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  if (!(caught instanceof RemoteExecutionNotAuthorizedError) || caught.code !== 'REMOTE_EXECUTION_NOT_AUTHORIZED') {
    throw new Error(`${label}: esperado RemoteExecutionNotAuthorizedError, obteve ${String((caught as Error)?.message || caught)}`);
  }
  if (caught.reasonCode !== expectedReason) {
    throw new Error(`${label}: esperado reasonCode="${expectedReason}", obteve "${caught.reasonCode}" (${caught.message})`);
  }
}

export async function runPrePilotOperationalAuditG3B1ATests(): Promise<{
  passed: number;
  failed: number;
  results: Array<{ testName: string; passed: boolean; message?: string }>;
}> {
  const results: Array<{ testName: string; passed: boolean; message?: string }> = [];
  let passed = 0;
  let failed = 0;

  async function record(id: string, name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      passed++;
      results.push({ testName: `PrePilotG3B1A ${id}: ${name}`, passed: true });
    } catch (err: unknown) {
      failed++;
      results.push({
        testName: `PrePilotG3B1A ${id}: ${name}`,
        passed: false,
        message: (err as Error)?.message || String(err)
      });
    }
  }

  // G3B1A-01
  await record('G3B1A-01', '[UNIT] bloqueio incondicional na 1a linha de executeAuthorizedOperationalRemoteAudit (0 chamadas externas)', async () => {
    if (REMOTE_EXECUTION_ENABLED !== false || G3B_OPERATIONAL_REMOTE_GATE_ENABLED !== false) {
      throw new Error('Ambas as travas compiladas devem permanecer false no G3-B.1A.');
    }
    let spyCalls = 0;
    const contract = buildOperationalSignedContract();
    const policy = createTrustedPolicy();
    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.executeAuthorizedOperationalRemoteAudit({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              spyCalls++;
              return buildValidOperationalIamEvidence(contract);
            }
          },
          singleUseStore: {
            async reserveSingleUseExecution() {
              spyCalls++;
              return { reserved: true, storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE', persistenceVerified: true };
            }
          },
          readOnlyTransport: createFakeReadOnlyTransport({
            onFetch: () => {
              spyCalls++;
            }
          }),
          onStepTrace: () => {
            spyCalls++;
          },
          onLiveCredentialOrSdkAttempted: () => {
            spyCalls++;
          }
        }),
      'GATE_G3A_REMOTE_DISABLED',
      'G3B1A-01 gate block'
    );
    if (spyCalls !== 0) {
      throw new Error(`Esperado 0 chamadas externas, obteve ${spyCalls}`);
    }
  });

  // G3B1A-02
  await record('G3B1A-02', '[UNIT][B.1] rejeita expectedCodeVersion ausente, vazio ou formato nao-SHA completo', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    for (const badVersion of [undefined, null, '', '   ', 'g3b-short', '1234abcd']) {
      await expectNotAuthorized(
        () =>
          verifyOperationalCodeProvenance({
            expectedCodeVersion: badVersion,
            contractCodeVersion: contract.codeVersion,
            contractArtifactSha256: contract.artifactSha256,
            runtimeProvenance: buildValidProvenance(),
            trustedPolicy: policy
          }),
        'CODE_PROVENANCE_REJECTED',
        `expectedCodeVersion="${String(badVersion)}"`
      );
    }
  });

  // G3B1A-03
  await record('G3B1A-03', '[UNIT][B.1] rejeita hash de arquivo isolado (215dd6e...) confundido com commit SHA', async () => {
    const fileOnlyHash = '215dd6e2f25d7684a3e7acbb05c4a1e03350d944';
    const policy = createTrustedPolicy({ approvedGitCommitSha: fileOnlyHash });
    const contract = buildOperationalSignedContract({ codeVersion: fileOnlyHash });
    await expectNotAuthorized(
      () =>
        verifyOperationalCodeProvenance({
          expectedCodeVersion: fileOnlyHash,
          contractCodeVersion: fileOnlyHash,
          contractArtifactSha256: contract.artifactSha256,
          runtimeProvenance: buildValidProvenance({ gitCommitSha: fileOnlyHash }),
          trustedPolicy: policy
        }),
      'CODE_PROVENANCE_REJECTED',
      'Rejeição explícita de file SHA'
    );
  });

  // G3B1A-04
  await record('G3B1A-04', '[UNIT][B.1] rejeita commit divergente, working tree suja, artifact digest divergente e proveniencia autodeclarada', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();

    await expectNotAuthorized(
      () =>
        verifyOperationalCodeProvenance({
          expectedCodeVersion: 'f'.repeat(40),
          contractCodeVersion: contract.codeVersion,
          contractArtifactSha256: contract.artifactSha256,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy
        }),
      'CODE_PROVENANCE_REJECTED',
      'Commit divergente'
    );

    await expectNotAuthorized(
      () =>
        verifyOperationalCodeProvenance({
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          contractCodeVersion: contract.codeVersion,
          contractArtifactSha256: contract.artifactSha256,
          runtimeProvenance: buildValidProvenance({ isGitWorkingTreeClean: false }),
          trustedPolicy: policy
        }),
      'CODE_PROVENANCE_REJECTED',
      'Working tree suja'
    );

    await expectNotAuthorized(
      () =>
        verifyOperationalCodeProvenance({
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          contractCodeVersion: contract.codeVersion,
          contractArtifactSha256: contract.artifactSha256,
          runtimeProvenance: buildValidProvenance({ declaredSelfReportedByExecutor: true, provenanceSource: 'SELF_DECLARED' }),
          trustedPolicy: policy
        }),
      'CODE_PROVENANCE_REJECTED',
      'Proveniência autodeclarada'
    );

    await expectNotAuthorized(
      () =>
        verifyOperationalCodeProvenance({
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          contractCodeVersion: contract.codeVersion,
          contractArtifactSha256: contract.artifactSha256,
          runtimeProvenance: buildValidProvenance({ artifactSha256: 'b'.repeat(64) }),
          trustedPolicy: policy
        }),
      'CODE_PROVENANCE_REJECTED',
      'Digest de artefato divergente'
    );
  });

  // G3B1A-05
  await record('G3B1A-05', '[MOCK][B.2] preflight IAM e identidade obrigatorio (proibido omitir preflightChecker)', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    await expectNotAuthorized(
      () =>
        validateOperationalIamPreflight({
          contract,
          preflightChecker: null,
          trustedPolicy: policy
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Preflight omitido'
    );
  });

  // G3B1A-06
  await record('G3B1A-06', '[MOCK][B.2] rejeita hasUnknownOrInconclusivePermissions undefined ou true (exige false estrito)', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();

    for (const badFlag of [undefined, true]) {
      await expectNotAuthorized(
        () =>
          validateOperationalIamPreflight({
            contract,
            trustedPolicy: policy,
            preflightChecker: {
              async inspectOperationalRuntimeIdentity() {
                return buildValidOperationalIamEvidence(contract, {
                  hasUnknownOrInconclusivePermissions: badFlag
                });
              }
            }
          }),
        'IAM_PREFLIGHT_REJECTED',
        `hasUnknownOrInconclusivePermissions=${String(badFlag)}`
      );
    }
  });

  // G3B1A-07
  await record('G3B1A-07', '[MOCK][B.2/F] rejeita testIamPermissions isolado, fonte unica nao combinada ou falta de Deny/Org/Folder/CustomRole', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();

    const invalidCases: Array<Partial<OperationalRuntimeIdentityEvidence>> = [
      { testIamPermissionsUsedAsSoleProof: true },
      { evidenceSource: 'TEST_IAM_PERMISSIONS_ONLY' },
      { denyPoliciesEvaluated: false },
      { orgAndFolderPoliciesEvaluated: false },
      { customRolesExpanded: false },
      { policyTroubleshooterChecked: false },
      { cloudAssetAnalyzeIamChecked: false }
    ];

    for (const patch of invalidCases) {
      await expectNotAuthorized(
        () =>
          validateOperationalIamPreflight({
            contract,
            trustedPolicy: policy,
            preflightChecker: {
              async inspectOperationalRuntimeIdentity() {
                return buildValidOperationalIamEvidence(contract, patch);
              }
            }
          }),
        'IAM_PREFLIGHT_REJECTED',
        `Caso IAM incompleto ${JSON.stringify(patch)}`
      );
    }
  });

  // G3B1A-08
  await record('G3B1A-08', '[MOCK][B.2/F] rejeita permissao extra, escopo (default), evidencia expirada e commit divergente', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();

    await expectNotAuthorized(
      () =>
        validateOperationalIamPreflight({
          contract,
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, {
                effectivePermissions: [
                  'datastore.entities.get',
                  'datastore.entities.list',
                  'datastore.databases.get',
                  'datastore.entities.update'
                ]
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Permissão de escrita'
    );

    await expectNotAuthorized(
      () =>
        validateOperationalIamPreflight({
          contract,
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, {
                iamConditionState: 'UNBOUNDED',
                iamConditionVerified: false,
                scopedDatabaseId: '(default)'
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Escopo (default)'
    );

    await expectNotAuthorized(
      () =>
        validateOperationalIamPreflight({
          contract,
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, {
                verifiedAt: new Date(Date.now() - 3600_000).toISOString(),
                validUntil: new Date(Date.now() - 1_000).toISOString()
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Evidência IAM expirada'
    );
  });

  // G3B1A-09
  await record('G3B1A-09', '[MOCK][B.3] store CAS operacional rejeita LOCAL_TEST_PERSISTENT_MOCK_STORE, EPHEMERAL_IN_MEMORY_ONLY, ausente e bypass flag', async () => {
    const contract = buildOperationalSignedContract();

    await expectNotAuthorized(
      () => validateAndConsumeOperationalCasStore({ contract, singleUseStore: null }),
      'REPLAY_STORE_REQUIRED',
      'Store nulo'
    );

    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          singleUseStore: {
            async reserveSingleUseExecution() {
              return { reserved: true, storeKind: 'LOCAL_TEST_PERSISTENT_MOCK_STORE', persistenceVerified: true };
            }
          }
        }),
      'REPLAY_STORE_REQUIRED',
      'Mock local rejeitado no fluxo operacional'
    );

    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          singleUseStore: {
            async reserveSingleUseExecution() {
              return { reserved: true, storeKind: 'EPHEMERAL_IN_MEMORY_ONLY', persistenceVerified: false };
            }
          }
        }),
      'REPLAY_STORE_REQUIRED',
      'Memória rejeitada no fluxo operacional'
    );

    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          singleUseStore: {
            async reserveSingleUseExecution() {
              return { reserved: true, storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE', persistenceVerified: true };
            }
          },
          expectedExecutorSelfDeclaredBypass: true
        }),
      'REPLAY_STORE_REQUIRED',
      'Bypass flag autodeclarada rejeitada'
    );
  });

  // G3B1A-10
  await record('G3B1A-10', '[MOCK][D] CloudStorageSingleUseExecutionStore envia ifGenerationMatch=0 e confirma HTTP 200', async () => {
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: transport
    });
    const contract = buildOperationalSignedContract();
    const res = await validateAndConsumeOperationalCasStore({ contract, singleUseStore: store });
    if (!res.reserved || res.storeKind !== 'EXTERNAL_PERSISTENT_CAS_STORE' || !res.persistenceVerified) {
      throw new Error('Reserva CAS GCS válida deveria retornar reserved=true e EXTERNAL_PERSISTENT_CAS_STORE');
    }
    if (transport.uploadCalls !== 1) {
      throw new Error(`Esperado 1 upload condicional, obteve ${transport.uploadCalls}`);
    }
  });

  // G3B1A-11
  await record('G3B1A-11', '[MOCK][D] CloudStorageSingleUseExecutionStore mapeia HTTP 412 para REPLAY_EXECUTION_ID apos restart simulado', async () => {
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const contract = buildOperationalSignedContract();

    const storeA = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: transport
    });
    await validateAndConsumeOperationalCasStore({ contract, singleUseStore: storeA });

    const storeAfterRestart = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: transport
    });
    await expectNotAuthorized(
      () => validateAndConsumeOperationalCasStore({ contract, singleUseStore: storeAfterRestart }),
      'REPLAY_EXECUTION_ID',
      'Replay após restart'
    );
  });

  // G3B1A-12
  await record('G3B1A-12', '[MOCK][D] corrida concorrente no CAS GCS (1 vencedor HTTP 200, 4 concorrentes REPLAY_EXECUTION_ID)', async () => {
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: transport
    });
    const contract = buildOperationalSignedContract({ executionId: `exec-race-${Date.now()}` });

    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () => validateAndConsumeOperationalCasStore({ contract, singleUseStore: store }))
    );
    const okCount = settled.filter(r => r.status === 'fulfilled').length;
    const replayCount = settled.filter(
      r =>
        r.status === 'rejected' &&
        r.reason instanceof RemoteExecutionNotAuthorizedError &&
        r.reason.reasonCode === 'REPLAY_EXECUTION_ID'
    ).length;

    if (okCount !== 1 || replayCount !== 4) {
      throw new Error(`Esperado 1 vencedor e 4 replays, obteve ok=${okCount}, replay=${replayCount}`);
    }
  });

  // G3B1A-13
  await record('G3B1A-13', '[MOCK][D] timeout e resposta perdida/ambigua no CAS falham fechados com 0 retry automatico', async () => {
    for (const outcome of ['TIMEOUT', 'AMBIGUOUS_LOST_RESPONSE'] as const) {
      let calls = 0;
      const store = new CloudStorageSingleUseExecutionStore({
        bucketName: TEST_CAS_BUCKET,
        expectedBucketName: TEST_CAS_BUCKET,
        projectId: CANONICAL_PROJECT_ID,
        controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
        executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
        bucketSecurityConfig: buildValidBucketSecurity(),
        uploadTransport: {
          async uploadObjectConditionallyIfGenerationMatchZero() {
            calls++;
            return { outcome };
          }
        }
      });
      const contract = buildOperationalSignedContract();
      await expectNotAuthorized(
        () => validateAndConsumeOperationalCasStore({ contract, singleUseStore: store }),
        'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
        `Fail-closed em ${outcome}`
      );
      if (calls !== 1) {
        throw new Error(`${outcome}: proibido retry automático (chamadas=${calls})`);
      }
    }
  });

  // G3B1A-14
  await record('G3B1A-14', '[MOCK][D] erros HTTP 401, 403 e falha de rede no CAS falham fechados', async () => {
    const outcomes: CloudStorageConditionalUploadResponse[] = [
      { outcome: 'UNAUTHORIZED', httpStatus: 401 },
      { outcome: 'FORBIDDEN', httpStatus: 403 },
      { outcome: 'NETWORK_ERROR', reason: 'ECONNRESET' }
    ];
    for (const res of outcomes) {
      const store = new CloudStorageSingleUseExecutionStore({
        bucketName: TEST_CAS_BUCKET,
        expectedBucketName: TEST_CAS_BUCKET,
        projectId: CANONICAL_PROJECT_ID,
        controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
        executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
        bucketSecurityConfig: buildValidBucketSecurity(),
        uploadTransport: {
          async uploadObjectConditionallyIfGenerationMatchZero() {
            return res;
          }
        }
      });
      await expectNotAuthorized(
        () => validateAndConsumeOperationalCasStore({ contract: buildOperationalSignedContract(), singleUseStore: store }),
        'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
        `Erro ${res.outcome}`
      );
    }
  });

  // G3B1A-15
  await record('G3B1A-15', '[UNIT][D] rejeita bucket CAS divergente e projeto divergente', async () => {
    const transport = new InMemorySimulatedGcsConditionalTransport();
    await expectNotAuthorized(
      () =>
        Promise.resolve().then(
          () =>
            new CloudStorageSingleUseExecutionStore({
              bucketName: 'other-bucket',
              expectedBucketName: TEST_CAS_BUCKET,
              projectId: CANONICAL_PROJECT_ID,
              controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
              executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
              bucketSecurityConfig: buildValidBucketSecurity(),
              uploadTransport: transport
            })
        ),
      'CAS_BUCKET_MISMATCH',
      'Bucket mismatch no construtor'
    );

    await expectNotAuthorized(
      () =>
        Promise.resolve().then(
          () =>
            new CloudStorageSingleUseExecutionStore({
              bucketName: TEST_CAS_BUCKET,
              expectedBucketName: TEST_CAS_BUCKET,
              projectId: 'wrong-project',
              controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
              executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
              bucketSecurityConfig: buildValidBucketSecurity(),
              uploadTransport: transport
            })
        ),
      'PROJECT_MISMATCH',
      'Projeto mismatch no construtor'
    );

    const mismatchedResponseStore = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: {
        async uploadObjectConditionallyIfGenerationMatchZero(req) {
          return {
            outcome: 'CREATED',
            httpStatus: 200,
            bucketName: 'tampered-bucket',
            objectName: req.objectName,
            generation: '999'
          };
        }
      }
    });
    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract: buildOperationalSignedContract(),
          singleUseStore: mismatchedResponseStore
        }),
      'CAS_BUCKET_MISMATCH',
      'Bucket mismatch na resposta'
    );
  });

  // G3B1A-16
  await record('G3B1A-16', '[UNIT][D] bloqueia path traversal em executionId/authorizationId e proibe PII/segredos no payload CAS', async () => {
    for (const badId of ['../secret', 'foo/bar', 'a\\b', 'exec with space', '']) {
      await expectNotAuthorized(
        () => Promise.resolve().then(() => buildDeterministicCasObjectName(badId)),
        'MISSING_OR_MALFORMED_CONTRACT',
        `Traversal "${badId}"`
      );
    }

    let capturedBody = '';
    const baseTransport = new InMemorySimulatedGcsConditionalTransport();
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: {
        async uploadObjectConditionallyIfGenerationMatchZero(req) {
          capturedBody = req.bodyJson;
          return baseTransport.uploadObjectConditionallyIfGenerationMatchZero(req);
        }
      }
    });
    await validateAndConsumeOperationalCasStore({
      contract: buildOperationalSignedContract(),
      singleUseStore: store
    });
    for (const forbidden of ['PRIVATE KEY', 'Bearer ', 'fcmToken', 'email', 'phone']) {
      if (capturedBody.includes(forbidden)) {
        throw new Error(`Payload CAS não deve conter "${forbidden}"`);
      }
    }
  });

  // G3B1A-17
  await record('G3B1A-17', '[UNIT][D] exige UBLA, Public Access Prevention e Retention >= 7200s e zero metodos de delete no CAS', async () => {
    const transport = new InMemorySimulatedGcsConditionalTransport();
    for (const badSec of [
      buildValidBucketSecurity({ uniformBucketLevelAccess: false }),
      buildValidBucketSecurity({ publicAccessPreventionEnforced: false }),
      buildValidBucketSecurity({ retentionPolicySeconds: 600 })
    ]) {
      await expectNotAuthorized(
        () =>
          Promise.resolve().then(
            () =>
              new CloudStorageSingleUseExecutionStore({
                bucketName: TEST_CAS_BUCKET,
                expectedBucketName: TEST_CAS_BUCKET,
                projectId: CANONICAL_PROJECT_ID,
                controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
                executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
                bucketSecurityConfig: badSec,
                uploadTransport: transport
              })
          ),
        'REPLAY_STORE_REQUIRED',
        `Segurança insuficiente bucket: ${JSON.stringify(badSec)}`
      );
    }

    const protoKeys = Object.getOwnPropertyNames(CloudStorageSingleUseExecutionStore.prototype).map(k => k.toLowerCase());
    if (protoKeys.some(k => k.includes('delete') || k.includes('remove') || k.includes('overwrite'))) {
      throw new Error('Store CAS nunca pode expor métodos de exclusão ou sobrescrita.');
    }
  });

  // G3B1A-18
  await record('G3B1A-18', '[UNIT][E] separacao estrita das 3 identidades (Emissor, Control-Plane CAS, Executor RO) + Inspetor IAM', async () => {
    const policy = createTrustedPolicy();
    const selfCtrlContract = buildOperationalSignedContract({
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity
    });
    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
          contract: selfCtrlContract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: createTrustedPolicy({
            expectedControlPlaneIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity
          }),
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(selfCtrlContract); } },
          singleUseStore: new CloudStorageSingleUseExecutionStore({
            bucketName: TEST_CAS_BUCKET,
            expectedBucketName: TEST_CAS_BUCKET,
            projectId: CANONICAL_PROJECT_ID,
            controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
            executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
            bucketSecurityConfig: buildValidBucketSecurity(),
            uploadTransport: new InMemorySimulatedGcsConditionalTransport()
          }),
          readOnlyTransport: createFakeReadOnlyTransport()
        }),
      'ISSUER_EXECUTOR_SEPARATION_VIOLATION',
      'Control-plane igual à executora'
    );

    const sameInspectorContract = buildOperationalSignedContract();
    await expectNotAuthorized(
      () =>
        validateOperationalIamPreflight({
          contract: sameInspectorContract,
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(sameInspectorContract, {
                inspectorPrincipal: sameInspectorContract.expectedAdminIdentity
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Inspetor IAM igual à SA auditada'
    );
  });

  // G3B1A-19
  await record('G3B1A-19', '[UNIT][G] assinatura ED25519 valida exclusivamente via chave publica externa confiavel e protege limits contra adulteracao', async () => {
    const policy = createTrustedPolicy();
    const signed = buildOperationalSignedContract();
    const tamperedLimits: OperationalRemoteAuthorizationContract = {
      ...signed,
      limits: { ...signed.limits, maxDocuments: 99999 }
    };

    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
          contract: tamperedLimits,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(tamperedLimits); } },
          singleUseStore: new CloudStorageSingleUseExecutionStore({
            bucketName: TEST_CAS_BUCKET,
            expectedBucketName: TEST_CAS_BUCKET,
            projectId: CANONICAL_PROJECT_ID,
            controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
            executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
            bucketSecurityConfig: buildValidBucketSecurity(),
            uploadTransport: new InMemorySimulatedGcsConditionalTransport()
          }),
          readOnlyTransport: createFakeReadOnlyTransport()
        }),
      'INVALID_SIGNATURE',
      'Adulteração de limits invalidada por assinatura ED25519'
    );
  });

  // G3B1A-20
  await record('G3B1A-20', '[UNIT][B.4] RemoteFirestoreReadOnlyAuditReader bloqueia (default), emulator env e transporte live no G3-B.1A', async () => {
    await expectNotAuthorized(
      () =>
        Promise.resolve().then(
          () =>
            new RemoteFirestoreReadOnlyAuditReader({
              projectId: CANONICAL_PROJECT_ID,
              databaseId: '(default)',
              transport: createFakeReadOnlyTransport(),
              env: {}
            })
        ),
      'DEFAULT_DATABASE_FORBIDDEN',
      'Leitor remoto bloqueia (default)'
    );

    await expectNotAuthorized(
      () =>
        Promise.resolve().then(
          () =>
            new RemoteFirestoreReadOnlyAuditReader({
              projectId: CANONICAL_PROJECT_ID,
              databaseId: CANONICAL_DATABASE_ID,
              transport: createFakeReadOnlyTransport(),
              env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8088' }
            })
        ),
      'EMULATOR_CONFIG_IN_REMOTE_MODE',
      'Leitor remoto bloqueia FIRESTORE_EMULATOR_HOST'
    );

    await expectNotAuthorized(
      () =>
        Promise.resolve().then(
          () =>
            new RemoteFirestoreReadOnlyAuditReader({
              projectId: CANONICAL_PROJECT_ID,
              databaseId: CANONICAL_DATABASE_ID,
              transport: {
                isLiveRemoteTransport: true,
                async fetchCollectionPage() {
                  throw new Error('Nunca deve ser chamado');
                }
              },
              env: {}
            })
        ),
      'GATE_G3A_REMOTE_DISABLED',
      'Transporte live bloqueado no G3-B.1A'
    );
  });

  // G3B1A-21
  await record('G3B1A-21', '[UNIT][B.4] RemoteFirestoreReadOnlyAuditReader pagina deterministico por __name__, aplica projecao minima sem PII e valida familyId', async () => {
    const reader = new RemoteFirestoreReadOnlyAuditReader({
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      transport: createFakeReadOnlyTransport(),
      env: {}
    });

    const p1 = await reader.listFamiliesPage(null, 1, 5000);
    const p2 = await reader.listFamiliesPage(p1.nextCursor, 1, 5000);
    if (p1.items.length !== 1 || p2.items.length !== 1 || p2.hasMore) {
      throw new Error('Paginação por __name__ no leitor remoto operacional inconsistente');
    }
    if ('secretNote' in p1.items[0].data || 'name' in p1.items[0].data || 'phone' in p2.items[0].data) {
      throw new Error('Projeção do leitor remoto operacional não removeu campos PII!');
    }

    await expectNotAuthorized(
      () => reader.listFamilyMembersPage('../other/doc', null, 10, 5000),
      'SCOPE_MISMATCH',
      'familyId com traversal'
    );
  });

  // G3B1A-22
  await record('G3B1A-22', '[INTEGRATION-LOCAL][G] zero leituras de negocio ocorrem antes da conclusao das etapas 2..11 (IAM / CAS)', async () => {
    let businessReadsBeforeFail = 0;
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();

    // Falha no preflight IAM -> zero chamadas CAS e zero leituras
    let casCalls = 0;
    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, { hasUnknownOrInconclusivePermissions: true });
            }
          },
          singleUseStore: {
            async reserveSingleUseExecution() {
              casCalls++;
              return { reserved: true, storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE', persistenceVerified: true };
            }
          },
          readOnlyTransport: createFakeReadOnlyTransport({
            onFetch: () => {
              businessReadsBeforeFail++;
            }
          }),
          env: {}
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Bloqueio IAM antes do CAS e leitura'
    );

    // Falha no CAS (412) -> zero leituras
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: transport
    });
    await store.reserveSingleUseExecution({
      executionId: contract.executionId,
      authorizationId: contract.authorizationId,
      issuerIdentity: contract.issuerIdentity,
      expectedAdminIdentity: contract.expectedAdminIdentity,
      expiresAt: contract.expiresAt
    });
    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract);
            }
          },
          singleUseStore: store,
          readOnlyTransport: createFakeReadOnlyTransport({
            onFetch: () => {
              businessReadsBeforeFail++;
            }
          }),
          env: {}
        }),
      'REPLAY_EXECUTION_ID',
      'Bloqueio CAS replay antes de qualquer leitura'
    );

    if (casCalls !== 0 || businessReadsBeforeFail !== 0) {
      throw new Error(`Leituras ou CAS executados indevidamente após falha pré-leitura: cas=${casCalls}, reads=${businessReadsBeforeFail}`);
    }
  });

  // G3B1A-23
  await record('G3B1A-23', '[UNIT][H] limites iniciais recomendados (maxConcurrency=1, maxQueries=250, maxAttempts=350) e bloqueio de elevacao pelo executor', async () => {
    if (
      G3B_RECOMMENDED_INITIAL_LIMITS.pageSize !== 100 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.maxDocuments !== 5000 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.maxFamilies !== 1000 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.maxConcurrency !== 1 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.maxDurationMs !== 60000 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.requestTimeoutMs !== 10000 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.maxRetries !== 1 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.maxQueries !== 250 ||
      G3B_RECOMMENDED_INITIAL_LIMITS.maxAttempts !== 350
    ) {
      throw new Error('G3B_RECOMMENDED_INITIAL_LIMITS diverge dos parâmetros do Bloco H.');
    }

    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: new InMemorySimulatedGcsConditionalTransport()
    });

    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(contract); } },
          singleUseStore: store,
          readOnlyTransport: createFakeReadOnlyTransport(),
          requestedLimitsOverride: { maxConcurrency: 3 },
          env: {}
        }),
      'LIMITS_EXCEED_POLICY_CEILING',
      'Executor tentando elevar maxConcurrency'
    );
  });

  // G3B1A-24
  await record('G3B1A-24', '[UNIT][H] maxQueries interrompe varredura com MAX_QUERIES_REACHED, isPartialReport=true e bloqueia deploy', async () => {
    const reader = new RemoteFirestoreReadOnlyAuditReader({
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      transport: createFakeReadOnlyTransport(),
      env: {}
    });
    const res = await collectPaginatedDataset(reader, { pageSize: 1, maxQueries: 2 });
    if (!res.metrics.isPartialReport || res.metrics.abortReason !== 'MAX_QUERIES_REACHED') {
      throw new Error(`Esperado MAX_QUERIES_REACHED, obteve ${res.metrics.abortReason}`);
    }
    if (res.metrics.queriesExecuted > 2) {
      throw new Error(`Estouro de maxQueries=2: ${res.metrics.queriesExecuted}`);
    }
  });

  // G3B1A-25
  await record('G3B1A-25', '[UNIT][H] maxAttempts interrompe retries com MAX_ATTEMPTS_REACHED e contabiliza attemptsExecuted', async () => {
    const flakyReader = new RemoteFirestoreReadOnlyAuditReader({
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      transport: {
        isLiveRemoteTransport: false,
        async fetchCollectionPage() {
          throw new Error('TRANSIENT_FAILURE');
        }
      },
      env: {}
    });
    const res = await collectPaginatedDataset(flakyReader, {
      maxRetries: 3,
      maxAttempts: 2,
      maxQueries: 10
    });
    if (!res.metrics.isPartialReport || res.metrics.abortReason !== 'MAX_ATTEMPTS_REACHED') {
      throw new Error(`Esperado MAX_ATTEMPTS_REACHED, obteve ${res.metrics.abortReason}`);
    }
    if (res.metrics.attemptsExecuted !== 2) {
      throw new Error(`Esperado attemptsExecuted=2, obteve ${res.metrics.attemptsExecuted}`);
    }
  });

  // G3B1A-26
  await record('G3B1A-26', '[INTEGRATION-LOCAL][G/I] pipeline 16 etapas completo gera relatorio pseudonimizado sem PII e zero auto-remediacao', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract({
      limits: { ...G3B_RECOMMENDED_INITIAL_LIMITS, pageSize: 1 }
    });
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: new InMemorySimulatedGcsConditionalTransport()
    });

    const out = await OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
      contract,
      expectedCodeVersion: APPROVED_COMMIT_SHA,
      runtimeProvenance: buildValidProvenance(),
      trustedPolicy: policy,
      preflightChecker: {
        async inspectOperationalRuntimeIdentity() {
          return buildValidOperationalIamEvidence(contract);
        }
      },
      singleUseStore: store,
      readOnlyTransport: createFakeReadOnlyTransport(),
      env: {}
    });

    if (out.report.mode !== 'remote_operational' || out.report.remoteRuntimePreflightStatus !== 'REMOTE_PREFLIGHT_VERIFIED_OPERATIONAL') {
      throw new Error('Metadados do relatório operacional incorretos');
    }
    if (!out.report.readOnlyVerified || out.report.privacyPolicy.rawIdentifiersRemoved !== true) {
      throw new Error('Garantias de leitura e privacidade ausentes');
    }
    if (out.executionTrace[0] !== 'STEP_02_ENV_AND_BYPASS_FLAGS_CHECK' || out.executionTrace[out.executionTrace.length - 1] !== 'STEP_16_COMPLETED_ZERO_MUTATIONS') {
      throw new Error(`Trace das etapas inválido: ${out.executionTrace.join(',')}`);
    }
    if (out.report.executiveSummary.familiesWithoutValidAdminCount !== 1 || out.report.executiveSummary.deployGateRecommendation !== 'BLOCKED_CRITICAL_OR_ADMIN_LOCKOUT') {
      throw new Error('Detecção de família sem ADMIN / bloqueio de deploy incorreta');
    }
    const rawReport = JSON.stringify(out.report);
    for (const sensitive of ['fam-clean-01', 'fam-lockout-02', 'uid-admin-1', 'uid-pending-2', 'Maria PII', 'pii@example.com', 'fcm-secret-99', TEST_HMAC_KEY]) {
      if (rawReport.includes(sensitive)) {
        throw new Error(`Vazamento de dado sensível/bruto no relatório operacional: ${sensitive}`);
      }
    }
  });

  // G3B1A-27
  await record('G3B1A-27', '[UNIT][G] rejeita bypass flags, env vars isoladas e FIRESTORE_EMULATOR_HOST no pipeline operacional', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      bucketSecurityConfig: buildValidBucketSecurity(),
      uploadTransport: new InMemorySimulatedGcsConditionalTransport()
    });

    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(contract); } },
          singleUseStore: store,
          readOnlyTransport: createFakeReadOnlyTransport(),
          rawInputFlags: { allowRemoteReadOnly: true },
          env: {}
        }),
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Flag allowRemoteReadOnly'
    );

    await expectNotAuthorized(
      () =>
        OperationalRemoteAuditOrchestrator.runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(contract); } },
          singleUseStore: store,
          readOnlyTransport: createFakeReadOnlyTransport(),
          env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8088' }
        }),
      'EMULATOR_CONFIG_IN_REMOTE_MODE',
      'FIRESTORE_EMULATOR_HOST definido'
    );
  });

  // G3B1A-28
  await record('G3B1A-28', '[STATIC] modulo operacional nao contem metodos de escrita Firestore nem inicializacao SDK', () => {
    const opPath = path.resolve(__dirname, '../services/membershipRemoteAuditOperationalG3B.ts');
    const src = fs.readFileSync(opPath, 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    const forbidden = [
      /\.set\s*\(/,
      /\.update\s*\(/,
      /\.delete\s*\(/,
      /\.add\s*\(/,
      /\.create\s*\(/,
      /\.commit\s*\(/,
      /\.batch\s*\(/,
      /recursiveDelete/,
      /BulkWriter/,
      /runTransaction\s*\(/,
      /initializeApp\s*\(/,
      /getFirestore\s*\(/
    ];
    for (const re of forbidden) {
      if (re.test(src)) {
        throw new Error(`Padrão proibido detectado em membershipRemoteAuditOperationalG3B.ts: ${re}`);
      }
    }
  });

  // G3B1A-29
  await record('G3B1A-29', '[STATIC] functions/src/index.ts e frontend src/ nao expoem orquestrador operacional (0 Cloud Functions publicas)', () => {
    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf-8');
    if (
      indexSrc.includes('membershipRemoteAuditOperationalG3B') ||
      indexSrc.includes('OperationalRemoteAuditOrchestrator') ||
      indexSrc.includes('CloudStorageSingleUseExecutionStore')
    ) {
      throw new Error('functions/src/index.ts não deve expor a ferramenta administrativa G3-B.');
    }
    const appPath = path.resolve(__dirname, '../../../src/App.tsx');
    if (fs.existsSync(appPath)) {
      const appSrc = fs.readFileSync(appPath, 'utf-8');
      if (appSrc.includes('OperationalRemoteAuditOrchestrator') || appSrc.includes('CloudStorageSingleUseExecutionStore')) {
        throw new Error('Frontend App.tsx não deve importar infraestrutura administrativa G3-B.');
      }
    }
  });

  // G3B1A-30
  await record('G3B1A-30', '[DOCS] ADR GCS CAS, guia manual G3-B.1B (18 secoes + avisos G3-B.1A) e runbook atualizados existem', () => {
    const docsDir = path.resolve(__dirname, '../../../docs');
    const adr = fs.readFileSync(path.join(docsDir, 'ADR_G3B_SINGLE_USE_AUTHORIZATION_STORE.md'), 'utf-8');
    for (const option of ['Cloud Storage', 'Cloud SQL', 'Firestore', 'Redis', 'Cloud KMS', 'ifGenerationMatch=0', '412']) {
      if (!adr.includes(option)) {
        throw new Error(`ADR não menciona critério/opção obrigatória: ${option}`);
      }
    }

    const setup = fs.readFileSync(path.join(docsDir, 'B55_PRE_PILOT_G3B1B_GOOGLE_CLOUD_SETUP.md'), 'utf-8');
    if (!setup.includes('NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.')) {
      throw new Error('Guia G3-B.1B precisa marcar comandos reais como NÃO EXECUTAR NO G3-B.1A.');
    }
    for (let sec = 1; sec <= 18; sec++) {
      if (!setup.includes(`## ${sec}. `)) {
        throw new Error(`Guia G3-B.1B faltando seção ${sec}.`);
      }
    }

    const runbook = fs.readFileSync(path.join(docsDir, 'B55_PRE_PILOT_G3B_READONLY_AUDIT_RUNBOOK.md'), 'utf-8');
    if (!runbook.includes('ifGenerationMatch=0') || !runbook.includes('casajunto-g3b-cas-controller') || !runbook.includes('250') || !runbook.includes('350')) {
      throw new Error('Runbook G3-B não está alinhado com o modelo G3-B.1A.');
    }
  });

  return { passed, failed, results };
}
