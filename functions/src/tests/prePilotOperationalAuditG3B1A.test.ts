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
  RemoteExecutionNotAuthorizedError,
  collectPaginatedDataset
} from '../services/membershipReadOnlyAuditArchitecture';
import {
  CloudStorageConditionalUploadResponse,
  CloudStorageSingleUseExecutionStore,
  G3B_OPERATIONAL_REMOTE_GATE_ENABLED,
  G3B_RECOMMENDED_INITIAL_LIMITS,
  G3B_REFERENCE_IDENTITIES,
  OperationalRemoteAuditOrchestrator,
  OperationalRemoteAuthorizationContract,
  OperationalRuntimeIdentityEvidence,
  OperationalTrustedPolicy,
  RemoteFirestoreReadOnlyAuditReader,
  RuntimeArtifactProvenance,
  assertNoRealGcpDependenciesWhenGateDisabled,
  buildDeterministicCasObjectName,
  createOperationalEd25519Signature,
  revalidateTemporalStateBeforeRead,
  validateAndConsumeOperationalCasStore,
  validateOperationalIamPreflight,
  verifyOperationalCasInfrastructure,
  verifyOperationalCodeProvenance
} from '../services/membershipRemoteAuditOperationalG3B';
import {
  InMemorySimulatedGcsConditionalTransport,
  buildValidOperationalCasInfraEvidence,
  createFakeReadOnlyTransport,
  runOperationalPipelineLocalDryTestHarness
} from './operationalAuditLocalHarnessG3B1A';

const APPROVED_COMMIT_SHA = '4f3c2b1a9e8d7c6b5a4f3c2b1a9e8d7c6b5a4f3c';
const APPROVED_ARTIFACT_SHA256 = 'a'.repeat(64);
const TEST_CAS_BUCKET = 'casajunto-g3b-cas-control-trusty-coder-386311';
const TEST_HMAC_KEY = 'g3b1a-dedicated-hmac-pseudonymization-key-32b';

const issuerKeyPair = generateKeyPairSync('ed25519');

function createTrustedPolicy(
  overrides: Partial<OperationalTrustedPolicy> = {}
): OperationalTrustedPolicy {
  return {
    expectedProjectId: CANONICAL_PROJECT_ID,
    expectedDatabaseId: CANONICAL_DATABASE_ID,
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
    minCasRetentionSeconds: 7200,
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

// Transports locais isolados importados de ./operationalAuditLocalHarnessG3B1A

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
          casInfraVerifier: {
            async verifyCasBucketAndControlPlaneBinding() {
              spyCalls++;
              return buildValidOperationalCasInfraEvidence(contract, policy);
            }
          },
          casUploadTransport: {
            async uploadObjectConditionallyIfGenerationMatchZero() {
              spyCalls++;
              return { outcome: 'TIMEOUT' };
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
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);

    await expectNotAuthorized(
      () => validateAndConsumeOperationalCasStore({ contract, trustedPolicy: policy, casInfraEvidence: infra, singleUseStore: null }),
      'REPLAY_STORE_REQUIRED',
      'Store nulo'
    );

    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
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
          trustedPolicy: policy,
          casInfraEvidence: infra,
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
          trustedPolicy: policy,
          casInfraEvidence: infra,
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
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: transport
    });
    const res = await validateAndConsumeOperationalCasStore({
      contract,
      trustedPolicy: policy,
      casInfraEvidence: infra,
      singleUseStore: store
    });
    if (!res.reserved || res.storeKind !== 'EXTERNAL_PERSISTENT_CAS_STORE' || !res.persistenceVerified) {
      throw new Error('Reserva CAS GCS válida deveria retornar reserved=true e EXTERNAL_PERSISTENT_CAS_STORE');
    }
    if (transport.uploadCalls !== 1) {
      throw new Error(`Esperado 1 upload condicional, obteve ${transport.uploadCalls}`);
    }
  });

  // G3B1A-11
  await record('G3B1A-11', '[MOCK][D] CloudStorageSingleUseExecutionStore mapeia HTTP 412 para REPLAY_EXECUTION_ID apos restart simulado', async () => {
    const policy = createTrustedPolicy();
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const contract = buildOperationalSignedContract();
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);

    const storeA = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: transport
    });
    await validateAndConsumeOperationalCasStore({
      contract,
      trustedPolicy: policy,
      casInfraEvidence: infra,
      singleUseStore: storeA
    });

    const storeAfterRestart = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: transport
    });
    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
          singleUseStore: storeAfterRestart
        }),
      'REPLAY_EXECUTION_ID',
      'Replay após restart'
    );
  });

  // G3B1A-12
  await record('G3B1A-12', '[MOCK][D] corrida concorrente no CAS GCS (1 vencedor HTTP 200, 4 concorrentes REPLAY_EXECUTION_ID)', async () => {
    const policy = createTrustedPolicy();
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const contract = buildOperationalSignedContract({ executionId: `exec-race-${Date.now()}` });
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: transport
    });

    const settled = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        validateAndConsumeOperationalCasStore({
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
          singleUseStore: store
        })
      )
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
    const policy = createTrustedPolicy();
    for (const outcome of ['TIMEOUT', 'AMBIGUOUS_LOST_RESPONSE'] as const) {
      let calls = 0;
      const contract = buildOperationalSignedContract();
      const infra = buildValidOperationalCasInfraEvidence(contract, policy);
      const store = new CloudStorageSingleUseExecutionStore({
        bucketName: TEST_CAS_BUCKET,
        expectedBucketName: TEST_CAS_BUCKET,
        projectId: CANONICAL_PROJECT_ID,
        databaseId: CANONICAL_DATABASE_ID,
        controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
        executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
        casInfraEvidence: infra,
        uploadTransport: {
          async uploadObjectConditionallyIfGenerationMatchZero() {
            calls++;
            return { outcome };
          }
        }
      });
      await expectNotAuthorized(
        () =>
          validateAndConsumeOperationalCasStore({
            contract,
            trustedPolicy: policy,
            casInfraEvidence: infra,
            singleUseStore: store
          }),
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
    const policy = createTrustedPolicy();
    const outcomes: CloudStorageConditionalUploadResponse[] = [
      { outcome: 'UNAUTHORIZED', httpStatus: 401 },
      { outcome: 'FORBIDDEN', httpStatus: 403 },
      { outcome: 'NETWORK_ERROR', reason: 'ECONNRESET' }
    ];
    for (const res of outcomes) {
      const contract = buildOperationalSignedContract();
      const infra = buildValidOperationalCasInfraEvidence(contract, policy);
      const store = new CloudStorageSingleUseExecutionStore({
        bucketName: TEST_CAS_BUCKET,
        expectedBucketName: TEST_CAS_BUCKET,
        projectId: CANONICAL_PROJECT_ID,
        databaseId: CANONICAL_DATABASE_ID,
        controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
        executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
        casInfraEvidence: infra,
        uploadTransport: {
          async uploadObjectConditionallyIfGenerationMatchZero() {
            return res;
          }
        }
      });
      await expectNotAuthorized(
        () =>
          validateAndConsumeOperationalCasStore({
            contract,
            trustedPolicy: policy,
            casInfraEvidence: infra,
            singleUseStore: store
          }),
        'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
        `Erro ${res.outcome}`
      );
    }
  });

  // G3B1A-15
  await record('G3B1A-15', '[UNIT][D] rejeita bucket CAS divergente e projeto divergente', async () => {
    const policy = createTrustedPolicy();
    const transport = new InMemorySimulatedGcsConditionalTransport();
    const contract = buildOperationalSignedContract();
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);

    await expectNotAuthorized(
      () =>
        Promise.resolve().then(
          () =>
            new CloudStorageSingleUseExecutionStore({
              bucketName: 'other-bucket',
              expectedBucketName: TEST_CAS_BUCKET,
              projectId: CANONICAL_PROJECT_ID,
              databaseId: CANONICAL_DATABASE_ID,
              controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
              executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
              casInfraEvidence: infra,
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
              databaseId: CANONICAL_DATABASE_ID,
              controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
              executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
              casInfraEvidence: infra,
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
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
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
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
          singleUseStore: mismatchedResponseStore
        }),
      'CAS_BUCKET_MISMATCH',
      'Bucket mismatch na resposta'
    );
  });

  // G3B1A-16
  await record('G3B1A-16', '[UNIT][D] bloqueia path traversal em executionId/authorizationId e proibe PII/segredos no payload CAS', async () => {
    const policy = createTrustedPolicy();
    for (const badId of ['../secret', 'foo/bar', 'a\\b', 'exec with space', '']) {
      await expectNotAuthorized(
        () => Promise.resolve().then(() => buildDeterministicCasObjectName(badId)),
        'MISSING_OR_MALFORMED_CONTRACT',
        `Traversal "${badId}"`
      );
    }

    let capturedBody = '';
    const baseTransport = new InMemorySimulatedGcsConditionalTransport();
    const contract = buildOperationalSignedContract();
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: {
        async uploadObjectConditionallyIfGenerationMatchZero(req) {
          capturedBody = req.bodyJson;
          return baseTransport.uploadObjectConditionallyIfGenerationMatchZero(req);
        }
      }
    });
    await validateAndConsumeOperationalCasStore({
      contract,
      trustedPolicy: policy,
      casInfraEvidence: infra,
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
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    const transport = new InMemorySimulatedGcsConditionalTransport();
    for (const badSec of [
      buildValidOperationalCasInfraEvidence(contract, policy, { uniformBucketLevelAccess: false }),
      buildValidOperationalCasInfraEvidence(contract, policy, { publicAccessPreventionEnforced: false }),
      buildValidOperationalCasInfraEvidence(contract, policy, { retentionPolicySeconds: 600 })
    ]) {
      await expectNotAuthorized(
        () =>
          Promise.resolve().then(
            () =>
              new CloudStorageSingleUseExecutionStore({
                bucketName: TEST_CAS_BUCKET,
                expectedBucketName: TEST_CAS_BUCKET,
                projectId: CANONICAL_PROJECT_ID,
                databaseId: CANONICAL_DATABASE_ID,
                controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
                executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
                casInfraEvidence: badSec,
                uploadTransport: transport
              })
          ),
        'REPLAY_STORE_REQUIRED',
        'Segurança insuficiente bucket CAS'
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
        runOperationalPipelineLocalDryTestHarness({
          contract: selfCtrlContract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: createTrustedPolicy({
            expectedControlPlaneIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity
          }),
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(selfCtrlContract); } },
          casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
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
        runOperationalPipelineLocalDryTestHarness({
          contract: tamperedLimits,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(tamperedLimits); } },
          casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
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
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, { hasUnknownOrInconclusivePermissions: true });
            }
          },
          casUploadTransport: {
            async uploadObjectConditionallyIfGenerationMatchZero() {
              casCalls++;
              return { outcome: 'TIMEOUT' };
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
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);
    const store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: new InMemorySimulatedGcsConditionalTransport()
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
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract);
            }
          },
          casInfraVerifier: {
            async verifyCasBucketAndControlPlaneBinding() {
              return infra;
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

    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(contract); } },
          casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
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

    const out = await runOperationalPipelineLocalDryTestHarness({
      contract,
      expectedCodeVersion: APPROVED_COMMIT_SHA,
      runtimeProvenance: buildValidProvenance(),
      trustedPolicy: policy,
      preflightChecker: {
        async inspectOperationalRuntimeIdentity() {
          return buildValidOperationalIamEvidence(contract);
        }
      },
      casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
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

    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(contract); } },
          casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
          readOnlyTransport: createFakeReadOnlyTransport(),
          rawInputFlags: { allowRemoteReadOnly: true },
          env: {}
        }),
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Flag allowRemoteReadOnly'
    );

    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return buildValidOperationalIamEvidence(contract); } },
          casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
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

  // =========================================================================
  // HARDENING G3-B.1A-HF1 (BLOCOS A..F)
  // =========================================================================

  // G3B1A-HF1-01
  await record('G3B1A-HF1-01', '[INTEGRATION-LOCAL][HF1-A] autorizacao expirada durante preflight IAM aborta com 0 leituras', async () => {
    const policy = createTrustedPolicy();
    const baseMs = Date.now();
    let virtualNowMs = baseMs;
    const contract = buildOperationalSignedContract({
      issuedAt: new Date(baseMs - 10_000).toISOString(),
      expiresAt: new Date(baseMs + 5_000).toISOString()
    });
    let businessReads = 0;

    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          testClockNowMs: () => virtualNowMs,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              const ev = buildValidOperationalIamEvidence(contract, {
                verifiedAt: new Date(baseMs - 2_000).toISOString(),
                validUntil: new Date(baseMs + 300_000).toISOString()
              });
              // Simula passagem do tempo expirando o contrato durante o preflight
              virtualNowMs = baseMs + 6_000;
              return ev;
            }
          },
          casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
          readOnlyTransport: createFakeReadOnlyTransport({ onFetch: () => { businessReads++; } }),
          env: {}
        }),
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Expiração durante preflight IAM'
    );
    if (businessReads !== 0) {
      throw new Error(`Esperado 0 leituras após expiração no preflight, obteve ${businessReads}`);
    }
  });

  // G3B1A-HF1-02
  await record('G3B1A-HF1-02', '[INTEGRATION-LOCAL][HF1-A] autorizacao expirada durante reserva CAS aborta antes da leitura (0 reads) e executionId segue invalidado para replay', async () => {
    const policy = createTrustedPolicy();
    const baseMs = Date.now();
    let virtualNowMs = baseMs;
    const contract = buildOperationalSignedContract({
      issuedAt: new Date(baseMs - 10_000).toISOString(),
      expiresAt: new Date(baseMs + 5_000).toISOString()
    });
    const baseCasTransport = new InMemorySimulatedGcsConditionalTransport();
    let businessReads = 0;

    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          testClockNowMs: () => virtualNowMs,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, {
                verifiedAt: new Date(baseMs - 2_000).toISOString(),
                validUntil: new Date(baseMs + 300_000).toISOString()
              });
            }
          },
          casInfraVerifier: {
            async verifyCasBucketAndControlPlaneBinding() {
              return buildValidOperationalCasInfraEvidence(contract, policy, {}, baseMs);
            }
          },
          casUploadTransport: {
            async uploadObjectConditionallyIfGenerationMatchZero(req) {
              const res = await baseCasTransport.uploadObjectConditionallyIfGenerationMatchZero(req);
              // Avança o relógio além de expiresAt após o consumo no CAS e antes da 1ª leitura
              virtualNowMs = baseMs + 6_000;
              return res;
            }
          },
          readOnlyTransport: createFakeReadOnlyTransport({ onFetch: () => { businessReads++; } }),
          env: {}
        }),
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Revalidação pós-CAS antes da 1ª leitura'
    );
    if (businessReads !== 0) {
      throw new Error(`Esperado 0 leituras após expiração pós-CAS, obteve ${businessReads}`);
    }

    // Reutilização com o mesmo executionId (ainda dentro de uma janela válida simulada) DEVE continuar bloqueada como REPLAY_EXECUTION_ID!
    virtualNowMs = baseMs;
    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          testClockNowMs: () => virtualNowMs,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, {
                verifiedAt: new Date(baseMs - 2_000).toISOString(),
                validUntil: new Date(baseMs + 300_000).toISOString()
              });
            }
          },
          casInfraVerifier: {
            async verifyCasBucketAndControlPlaneBinding() {
              return buildValidOperationalCasInfraEvidence(contract, policy, {}, baseMs);
            }
          },
          casUploadTransport: baseCasTransport,
          readOnlyTransport: createFakeReadOnlyTransport({ onFetch: () => { businessReads++; } }),
          env: {}
        }),
      'REPLAY_EXECUTION_ID',
      'Consumo CAS persiste bloqueando replay após aborto pré-leitura'
    );
    if (businessReads !== 0) {
      throw new Error(`Esperado 0 leituras no replay pós-aborto, obteve ${businessReads}`);
    }
  });

  // G3B1A-HF1-03
  await record('G3B1A-HF1-03', '[INTEGRATION-LOCAL][HF1-A] evidencia IAM expirada apos reserva CAS e antes da 1a leitura aborta com 0 reads', async () => {
    const policy = createTrustedPolicy();
    const baseMs = Date.now();
    let virtualNowMs = baseMs;
    const contract = buildOperationalSignedContract({
      issuedAt: new Date(baseMs - 10_000).toISOString(),
      expiresAt: new Date(baseMs + 30 * 60_000).toISOString()
    });
    const baseCasTransport = new InMemorySimulatedGcsConditionalTransport();
    let businessReads = 0;

    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          testClockNowMs: () => virtualNowMs,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              return buildValidOperationalIamEvidence(contract, {
                verifiedAt: new Date(baseMs - 2_000).toISOString(),
                validUntil: new Date(baseMs + 4_000).toISOString()
              });
            }
          },
          casInfraVerifier: {
            async verifyCasBucketAndControlPlaneBinding() {
              return buildValidOperationalCasInfraEvidence(contract, policy, {}, baseMs);
            }
          },
          casUploadTransport: {
            async uploadObjectConditionallyIfGenerationMatchZero(req) {
              const res = await baseCasTransport.uploadObjectConditionallyIfGenerationMatchZero(req);
              // Evidência IAM expira antes da primeira leitura enquanto o contrato ainda está dentro do prazo
              virtualNowMs = baseMs + 5_000;
              return res;
            }
          },
          readOnlyTransport: createFakeReadOnlyTransport({ onFetch: () => { businessReads++; } }),
          env: {}
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Evidência IAM expirada antes da 1ª leitura'
    );
    if (businessReads !== 0) {
      throw new Error(`Esperado 0 leituras quando evidência IAM expira antes da leitura, obteve ${businessReads}`);
    }
  });

  // G3B1A-HF1-04
  await record('G3B1A-HF1-04', '[INTEGRATION-LOCAL][HF1-A] expiracao durante coleta interrompe com AUTH_WINDOW_EXPIRED, 0 novas queries e 0 retries apos vencimento', async () => {
    const policy = createTrustedPolicy();
    const baseMs = Date.now();
    let virtualNowMs = baseMs;
    const contract = buildOperationalSignedContract({
      issuedAt: new Date(baseMs - 10_000).toISOString(),
      expiresAt: new Date(baseMs + 10_000).toISOString(),
      limits: { ...G3B_RECOMMENDED_INITIAL_LIMITS, pageSize: 1, maxRetries: 1 }
    });

    let queriesAfterExpiry = 0;
    let callsTotal = 0;
    const baseTransport = createFakeReadOnlyTransport({
      onFetch: () => {
        callsTotal++;
        if (virtualNowMs >= baseMs + 10_000) {
          queriesAfterExpiry++;
        }
        // Na primeira consulta, o relógio avança além da expiração e falha para testar bloqueio de retry e novas queries
        if (callsTotal === 1) {
          virtualNowMs = baseMs + 12_000;
        }
      }
    });

    const out = await runOperationalPipelineLocalDryTestHarness({
      contract,
      expectedCodeVersion: APPROVED_COMMIT_SHA,
      runtimeProvenance: buildValidProvenance(),
      trustedPolicy: policy,
      testClockNowMs: () => virtualNowMs,
      preflightChecker: {
        async inspectOperationalRuntimeIdentity() {
          return buildValidOperationalIamEvidence(contract, {
            verifiedAt: new Date(baseMs - 2_000).toISOString(),
            validUntil: new Date(baseMs + 300_000).toISOString()
          });
        }
      },
      casInfraVerifier: {
        async verifyCasBucketAndControlPlaneBinding() {
          return buildValidOperationalCasInfraEvidence(contract, policy, {}, baseMs);
        }
      },
      casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
      readOnlyTransport: {
        isLiveRemoteTransport: false,
        async fetchCollectionPage(req) {
          const r = await baseTransport.fetchCollectionPage(req);
          if (callsTotal === 1) {
            throw new Error('SIMULATED_TRANSIENT_FAILURE_AT_EXPIRY');
          }
          return r;
        }
      },
      env: {}
    });

    if (
      out.report.executionMetrics.abortReason !== 'AUTH_WINDOW_EXPIRED' ||
      !out.report.executionMetrics.isPartialReport ||
      out.report.executiveSummary.deployGateRecommendation !== 'BLOCKED_PARTIAL_OR_TIMEOUT'
    ) {
      throw new Error(`Esperado aborto parcial AUTH_WINDOW_EXPIRED, obteve ${out.report.executionMetrics.abortReason}`);
    }
    if (out.report.executionMetrics.retriesExecuted !== 0 || queriesAfterExpiry !== 0 || callsTotal !== 1) {
      throw new Error(
        `Nenhuma nova consulta ou retry pode iniciar após expiração: retries=${out.report.executionMetrics.retriesExecuted}, afterExpiry=${queriesAfterExpiry}, calls=${callsTotal}`
      );
    }
  });

  // G3B1A-HF1-05
  await record('G3B1A-HF1-05', '[UNIT][HF1-A] limita duracao a janela restante e fluxo operacional rejeita relogio arbitrario do executor', async () => {
    const policy = createTrustedPolicy();
    const baseMs = Date.now();
    const contract = buildOperationalSignedContract({
      issuedAt: new Date(baseMs - 10_000).toISOString(),
      expiresAt: new Date(baseMs + 25_000).toISOString(),
      limits: { ...G3B_RECOMMENDED_INITIAL_LIMITS, maxDurationMs: 60_000 }
    });
    const iamEv = buildValidOperationalIamEvidence(contract, {
      verifiedAt: new Date(baseMs - 1_000).toISOString(),
      validUntil: new Date(baseMs + 15 * 60_000).toISOString()
    });

    const out = await runOperationalPipelineLocalDryTestHarness({
      contract,
      expectedCodeVersion: APPROVED_COMMIT_SHA,
      runtimeProvenance: buildValidProvenance(),
      trustedPolicy: policy,
      testClockNowMs: () => baseMs,
      preflightChecker: { async inspectOperationalRuntimeIdentity() { return iamEv; } },
      casInfraVerifier: { async verifyCasBucketAndControlPlaneBinding() { return buildValidOperationalCasInfraEvidence(contract, policy, {}, baseMs); } },
      casUploadTransport: new InMemorySimulatedGcsConditionalTransport(),
      readOnlyTransport: createFakeReadOnlyTransport(),
      env: {}
    });

    if (out.temporalRevalidation.effectiveMaxDurationMs > 25_000 || out.report.executionMetrics.limitsApplied.maxDurationMs > 25_000) {
      throw new Error(`maxDurationMs deveria ser limitado a 25000ms, obteve ${out.report.executionMetrics.limitsApplied.maxDurationMs}`);
    }

    // Fluxo operacional real deve recusar relógio/horário injetado pelo executor
    await expectNotAuthorized(
      () =>
        Promise.resolve().then(() =>
          revalidateTemporalStateBeforeRead({
            contract,
            iamEvidence: iamEv,
            appliedLimits: contract.limits,
            ...({ now: new Date(baseMs - 1000) } as Record<string, unknown>)
          })
        ),
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Relógio arbitrário rejeitado em revalidateTemporalStateBeforeRead'
    );

    await expectNotAuthorized(
      () =>
        validateOperationalIamPreflight({
          contract,
          trustedPolicy: policy,
          preflightChecker: { async inspectOperationalRuntimeIdentity() { return iamEv; } },
          ...({ clock: () => baseMs } as Record<string, unknown>)
        }),
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Relógio arbitrário rejeitado em validateOperationalIamPreflight'
    );
  });

  // G3B1A-HF1-06
  await record('G3B1A-HF1-06', '[UNIT][HF1-B] binding CAS rejeita bucket alternativo e identidade control-plane divergente da politica confiavel', async () => {
    const policy = createTrustedPolicy({ expectedCasBucketName: TEST_CAS_BUCKET });
    const contract = buildOperationalSignedContract();
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);

    const altBucketStore = new CloudStorageSingleUseExecutionStore({
      bucketName: 'alt-bucket-not-in-policy',
      expectedBucketName: 'alt-bucket-not-in-policy',
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: { ...infra, bucketName: 'alt-bucket-not-in-policy' },
      uploadTransport: new InMemorySimulatedGcsConditionalTransport()
    });

    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
          singleUseStore: altBucketStore
        }),
      'CAS_BUCKET_MISMATCH',
      'Bucket alternativo rejeitado contra política confiável'
    );

    const wrongCtrlStore = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: 'fake-ctrl@trusty-coder-386311.iam.gserviceaccount.com',
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: { ...infra, controlPlaneIdentity: 'fake-ctrl@trusty-coder-386311.iam.gserviceaccount.com' },
      uploadTransport: new InMemorySimulatedGcsConditionalTransport()
    });

    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
          singleUseStore: wrongCtrlStore
        }),
      'IDENTITY_MISMATCH',
      'Control-plane divergente rejeitado no store CAS'
    );
  });

  // G3B1A-HF1-07
  await record('G3B1A-HF1-07', '[UNIT][HF1-B] rejeita store falso autodeclarando EXTERNAL_PERSISTENT_CAS_STORE e HTTP 200 sem vinculo completo', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);

    // Objeto plano forjando storeKind='EXTERNAL_PERSISTENT_CAS_STORE' e persistenceVerified=true deve falhar
    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
          singleUseStore: {
            storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE',
            async reserveSingleUseExecution() {
              return {
                reserved: true,
                storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE',
                persistenceVerified: true,
                bucketName: TEST_CAS_BUCKET,
                objectName: buildDeterministicCasObjectName(contract.executionId),
                generation: '123',
                controlPlaneIdentity: policy.expectedControlPlaneIdentity,
                projectId: CANONICAL_PROJECT_ID,
                databaseId: CANONICAL_DATABASE_ID
              };
            }
          } as unknown as CloudStorageSingleUseExecutionStore
        }),
      'REPLAY_STORE_REQUIRED',
      'Fake plain store rejeitado sem instância autêntica registrada'
    );

    // HTTP 200 sem objectName ou generation numérico falha fechado
    const incompleteHttp200Store = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: {
        async uploadObjectConditionallyIfGenerationMatchZero() {
          return {
            outcome: 'CREATED',
            httpStatus: 200,
            bucketName: TEST_CAS_BUCKET,
            objectName: 'tampered/object/path.json',
            generation: 'not-numeric'
          };
        }
      }
    });

    await expectNotAuthorized(
      () =>
        validateAndConsumeOperationalCasStore({
          contract,
          trustedPolicy: policy,
          casInfraEvidence: infra,
          singleUseStore: incompleteHttp200Store
        }),
      'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE',
      'HTTP 200 sem vínculo válido'
    );
  });

  // G3B1A-HF1-08
  await record('G3B1A-HF1-08', '[MOCK][HF1-B] verificador de infra CAS rejeita evidencia autodeclarada, retencao insuficiente e acesso indevido', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();

    const invalidInfraCases = [
      { verifiedViaControlPlaneApi: false },
      { evidenceSource: 'SELF_DECLARED' },
      { retentionPolicySeconds: 3600 },
      { controlPlaneEffectiveRolesOnBucket: ['roles/storage.objectAdmin'] },
      { auditorHasAnyBucketAccess: true }
    ] as const;

    for (const patch of invalidInfraCases) {
      let rejected = false;
      try {
        await verifyOperationalCasInfrastructure({
          contract,
          trustedPolicy: policy,
          infraVerifier: {
            async verifyCasBucketAndControlPlaneBinding() {
              return buildValidOperationalCasInfraEvidence(contract, policy, patch);
            }
          }
        });
      } catch (err) {
        if (err instanceof RemoteExecutionNotAuthorizedError) {
          rejected = true;
        }
      }
      if (!rejected) {
        throw new Error(`Evidência CAS inválida deveria ter sido rejeitada: ${JSON.stringify(patch)}`);
      }
    }
  });

  // G3B1A-HF1-09
  await record('G3B1A-HF1-09', '[UNIT][HF1-B] bloqueia API live de verificacao da infra CAS antes de qualquer chamada externa', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    let liveCalls = 0;

    await expectNotAuthorized(
      () =>
        verifyOperationalCasInfrastructure({
          contract,
          trustedPolicy: policy,
          infraVerifier: {
            isLiveGcpInfraApi: true,
            async verifyCasBucketAndControlPlaneBinding() {
              liveCalls++;
              return buildValidOperationalCasInfraEvidence(contract, policy);
            }
          }
        }),
      'GATE_G3A_REMOTE_DISABLED',
      'API live CAS bloqueada neste gate'
    );
    if (liveCalls !== 0) {
      throw new Error(`Esperado 0 chamadas à API live CAS, obteve ${liveCalls}`);
    }
  });

  // G3B1A-HF1-10
  await record('G3B1A-HF1-10', '[UNIT][HF1-C] bloqueio estrutural de SDK/credencial/URL real ocorre ANTES de verificador, preflight ou CAS (sem depender so de boolean)', async () => {
    const policy = createTrustedPolicy();
    const contract = buildOperationalSignedContract();
    let dependencyCalls = 0;

    // Cliente estruturalmente real SEM flag booleana isLiveRemoteTransport=true
    const structuralRealSdkClient = {
      isLiveRemoteTransport: false,
      apiEndpoint: 'https://firestore.googleapis.com/v1',
      _settings: { projectId: CANONICAL_PROJECT_ID },
      async getAccessToken() {
        dependencyCalls++;
        return { token: 'should-never-run' };
      },
      async fetchCollectionPage() {
        dependencyCalls++;
        return { items: [], nextCursor: null, hasMore: false, estimatedBillableReads: 1 };
      }
    };

    await expectNotAuthorized(
      () =>
        runOperationalPipelineLocalDryTestHarness({
          contract,
          expectedCodeVersion: APPROVED_COMMIT_SHA,
          runtimeProvenance: buildValidProvenance(),
          trustedPolicy: policy,
          preflightChecker: {
            async inspectOperationalRuntimeIdentity() {
              dependencyCalls++;
              return buildValidOperationalIamEvidence(contract);
            }
          },
          casInfraVerifier: {
            async verifyCasBucketAndControlPlaneBinding() {
              dependencyCalls++;
              return buildValidOperationalCasInfraEvidence(contract, policy);
            }
          },
          casUploadTransport: {
            async uploadObjectConditionallyIfGenerationMatchZero() {
              dependencyCalls++;
              return { outcome: 'TIMEOUT' };
            }
          },
          readOnlyTransport: structuralRealSdkClient as unknown as ReturnType<typeof createFakeReadOnlyTransport>,
          env: {}
        }),
      'GATE_G3A_REMOTE_DISABLED',
      'Detecção estrutural de SDK/URL real antes de qualquer chamada externa'
    );

    await expectNotAuthorized(
      () =>
        Promise.resolve().then(() =>
          assertNoRealGcpDependenciesWhenGateDisabled({
            env: { GOOGLE_APPLICATION_CREDENTIALS: '/tmp/fake-sa.json' },
            dependencies: [],
            onLiveCredentialOrSdkAttempted: () => {
              dependencyCalls++;
            }
          })
        ),
      'GATE_G3A_REMOTE_DISABLED',
      'GOOGLE_APPLICATION_CREDENTIALS bloqueado'
    );
    // Notice onLiveCredentialOrSdkAttempted incremented only for the explicit callback check
    if (dependencyCalls !== 1) {
      throw new Error(`Dependências externas não poderiam ser invocadas (dependencyCalls=${dependencyCalls})`);
    }
  });

  // G3B1A-HF1-11
  await record('G3B1A-HF1-11', '[STATIC][HF1-C] harness de testes isolado em src/tests/, ausente de membershipRemoteAuditOperationalG3B.ts e excluido do build lib/', () => {
    const opSrc = fs.readFileSync(path.resolve(__dirname, '../services/membershipRemoteAuditOperationalG3B.ts'), 'utf-8');
    if (
      opSrc.includes('runOperationalPipelineLocalDryTestHarness') ||
      opSrc.includes('LOCAL_DEPENDENCY_INJECTION_HARNESS_ONLY') ||
      opSrc.includes('InMemorySimulatedGcsConditionalTransport')
    ) {
      throw new Error('Módulo operacional de produção não pode conter harness local de testes nem adaptadores mock.');
    }

    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf-8');
    if (indexSrc.includes('operationalAuditLocalHarnessG3B1A') || indexSrc.includes('runOperationalPipelineLocalDryTestHarness')) {
      throw new Error('functions/src/index.ts não pode importar ou exportar harness de teste.');
    }

    const tsconfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../tsconfig.json'), 'utf-8')) as {
      exclude?: string[];
    };
    if (!tsconfig.exclude?.includes('src/tests')) {
      throw new Error('functions/tsconfig.json precisa excluir src/tests do build operacional lib/.');
    }
  });

  // G3B1A-HF1-12
  await record('G3B1A-HF1-12', '[UNIT][HF1-D] sanitizacao rigorosa impede vazamento de familyId, userId, PII, tokens ou err.message bruto em erros e logs', async () => {
    const policy = createTrustedPolicy();
    const sensitiveStrings = [
      'fam-juriti-prod',
      'uid-secret-123',
      'maria@ruajuriti.com',
      '+5511999998888',
      'Bearer ya29.secret-oauth-token',
      '-----BEGIN PRIVATE KEY-----',
      'EXEC_SENSITIVE_TOKEN_XYZ',
      'tampered-bucket-pii@secret.com'
    ];

    const assertNoLeak = (err: unknown, context: string) => {
      const text = `${String((err as Error)?.message || '')}\n${String(err)}`;
      for (const s of sensitiveStrings) {
        if (text.includes(s)) {
          throw new Error(`Vazamento detectado em ${context}: contém "${s}"`);
        }
      }
    };

    // 1. familyId inválido com PII
    const reader = new RemoteFirestoreReadOnlyAuditReader({
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      transport: createFakeReadOnlyTransport(),
      env: {}
    });
    try {
      await reader.listFamilyMembersPage('../fam-juriti-prod/maria@ruajuriti.com', null, 10, 5000);
      throw new Error('Deveria rejeitar familyId inválido');
    } catch (err) {
      assertNoLeak(err, 'assertValidFamilyIdSegment');
    }

    // 2. Exceção bruta do transporte Firestore com token/PII
    const leakingReader = new RemoteFirestoreReadOnlyAuditReader({
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      transport: {
        isLiveRemoteTransport: false,
        async fetchCollectionPage() {
          throw new Error('SDK 403 on fam-juriti-prod uid-secret-123 Bearer ya29.secret-oauth-token +5511999998888');
        }
      },
      env: {}
    });
    try {
      await leakingReader.listFamiliesPage(null, 10, 5000);
      throw new Error('Deveria falhar leitura');
    } catch (err) {
      assertNoLeak(err, 'RemoteFirestoreReadOnlyAuditReader.listFamiliesPage');
    }

    // 3. Exceção bruta do transporte CAS com chave privada/PII e resposta bucket divergente
    const contract = buildOperationalSignedContract({ executionId: 'EXEC_SENSITIVE_TOKEN_XYZ' });
    const infra = buildValidOperationalCasInfraEvidence(contract, policy);
    const failingCasStore = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: {
        async uploadObjectConditionallyIfGenerationMatchZero() {
          throw new Error('GCS transport error -----BEGIN PRIVATE KEY----- maria@ruajuriti.com');
        }
      }
    });
    try {
      await validateAndConsumeOperationalCasStore({
        contract,
        trustedPolicy: policy,
        casInfraEvidence: infra,
        singleUseStore: failingCasStore
      });
      throw new Error('Deveria falhar CAS transport');
    } catch (err) {
      assertNoLeak(err, 'CloudStorageSingleUseExecutionStore.catch');
    }

    // 4. Bucket divergente na resposta CAS e replay de executionId
    const badBucketCasStore = new CloudStorageSingleUseExecutionStore({
      bucketName: TEST_CAS_BUCKET,
      expectedBucketName: TEST_CAS_BUCKET,
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      controlPlaneIdentity: G3B_REFERENCE_IDENTITIES.controlPlaneCasIdentity,
      executorIdentity: G3B_REFERENCE_IDENTITIES.readOnlyAuditorIdentity,
      casInfraEvidence: infra,
      uploadTransport: {
        async uploadObjectConditionallyIfGenerationMatchZero(req) {
          return {
            outcome: 'CREATED',
            httpStatus: 200,
            bucketName: 'tampered-bucket-pii@secret.com',
            objectName: req.objectName,
            generation: '12'
          };
        }
      }
    });
    try {
      await validateAndConsumeOperationalCasStore({
        contract,
        trustedPolicy: policy,
        casInfraEvidence: infra,
        singleUseStore: badBucketCasStore
      });
      throw new Error('Deveria falhar bucket mismatch');
    } catch (err) {
      assertNoLeak(err, 'CAS response bucket mismatch');
    }

    // 5. evidenceSource com PII
    try {
      await validateOperationalIamPreflight({
        contract,
        trustedPolicy: policy,
        preflightChecker: {
          async inspectOperationalRuntimeIdentity() {
            return buildValidOperationalIamEvidence(contract, {
              evidenceSource: 'Bearer ya29.secret-oauth-token maria@ruajuriti.com'
            });
          }
        }
      });
      throw new Error('Deveria rejeitar evidenceSource inválido');
    } catch (err) {
      assertNoLeak(err, 'validateOperationalIamPreflight.evidenceSource');
    }
  });

  // G3B1A-HF1-13
  await record('G3B1A-HF1-13', '[DOCS][HF1-E] docs G3-B.1B e Runbook sem startsWith na IAM Condition e com regras oficiais GCP de preco/Free Tier', () => {
    const docsDir = path.resolve(__dirname, '../../../docs');
    const setup = fs.readFileSync(path.join(docsDir, 'B55_PRE_PILOT_G3B1B_GOOGLE_CLOUD_SETUP.md'), 'utf-8');
    const runbook = fs.readFileSync(path.join(docsDir, 'B55_PRE_PILOT_G3B_READONLY_AUDIT_RUNBOOK.md'), 'utf-8');

    const exactCel = 'resource.service == "firestore.googleapis.com" && resource.type == "firestore.googleapis.com/Database" && resource.name == "projects/trusty-coder-386311/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c"';
    if (!setup.includes(exactCel) || !runbook.includes('resource.service == "firestore.googleapis.com"')) {
      throw new Error('Expressão CEL exata de IAM Condition ausente na documentação.');
    }
    if (/expression=resource\.name\.startsWith/.test(setup)) {
      throw new Error('Comando gcloud ainda usa startsWith na IAM Condition.');
    }
    if (!setup.includes('Standard') || !setup.includes('Enterprise') || !setup.includes('Free Tier') || !setup.includes('PENDENTE')) {
      throw new Error('Documentação precisa registrar verificação pendente de região/Edition e regra oficial de Free Tier único por projeto.');
    }
    if (!setup.includes('Classe A') || !runbook.includes('Classe A')) {
      throw new Error('Documentação precisa refletir custo oficial de operações Classe A do GCS.');
    }
  });

  return { passed, failed, results };
}
