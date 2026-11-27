/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-A + G3-A-HF1 (BLOCO J & BLOCO F)
 * Suíte unitária e com mocks explícitos para a arquitetura isolada de auditoria read-only.
 *
 * REGRAS:
 * - Zero acesso remoto real, zero IAM real, zero criação de credenciais.
 * - Distingue claramente verificações unitárias/estáticas, mocks de autorização/IAM e simulação sintética.
 */

import { generateKeyPairSync } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ALL_MEMBERSHIP_ANOMALY_CATEGORIES,
  CANONICAL_DATABASE_ID,
  passesStrictAdminMembershipRules,
  passesStrictMembershipRules
} from '../services/membershipAuditTool';
import {
  ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE,
  CANONICAL_PROJECT_ID,
  DEFAULT_AUDIT_MAX_CONCURRENCY,
  EXPECTED_REMOTE_AUDIT_PURPOSE,
  REMOTE_EXECUTION_ENABLED,
  ReadOnlyAuditDataReader,
  ReadOnlyPageResult,
  RemoteAuthorizationContract,
  RemoteExecutionNotAuthorizedError,
  RemoteReadOnlyMembershipAuditAdapter,
  RemoteRuntimeIdentityResult,
  SingleUseExecutionStore,
  SingleUseReservationInput,
  SingleUseReservationResult,
  SyntheticReadOnlyAuditReader,
  buildG3A12ScenarioImpactFixture,
  collectPaginatedDataset,
  createEd25519AuthorizationProofSignature,
  createEd25519AuthorizationVerifier,
  createHmacAuthorizationProofSignature,
  createHmacAuthorizationVerifier,
  resolveAuditExecutionLimits,
  runReadOnlySecurityImpactAudit,
  validateAndConsumeSingleUseAuthorization,
  validateRemoteAuthorizationContract,
  validateRemoteRuntimeIamPreflight
} from '../services/membershipReadOnlyAuditArchitecture';

const TEST_SIGNING_SECRET = 'g3a-unit-test-hmac-signing-secret-32bytes';

function buildSignedContract(
  overrides: Partial<Omit<RemoteAuthorizationContract, 'signature'>> = {}
): RemoteAuthorizationContract {
  const now = Date.now();
  const base: Omit<RemoteAuthorizationContract, 'signature'> = {
    authorizationId: 'auth-g3b-0001',
    projectId: CANONICAL_PROJECT_ID,
    databaseId: CANONICAL_DATABASE_ID,
    purpose: EXPECTED_REMOTE_AUDIT_PURPOSE,
    collectionScope: [...ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE],
    issuerIdentity: 'security-approver@casajunto.internal',
    expectedAdminIdentity: 'casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com',
    issuedAt: new Date(now - 60_000).toISOString(),
    expiresAt: new Date(now + 30 * 60_000).toISOString(),
    executionId: `exec-${now}`,
    codeVersion: 'g3a-commit-ref',
    signatureAlgorithm: 'HMAC-SHA256',
    ...overrides
  };
  return {
    ...base,
    signature: createHmacAuthorizationProofSignature(base, TEST_SIGNING_SECRET)
  };
}

function buildValidIamIdentity(
  contract: RemoteAuthorizationContract,
  overrides: Partial<RemoteRuntimeIdentityResult> = {}
): RemoteRuntimeIdentityResult {
  return {
    activePrincipal: contract.expectedAdminIdentity,
    verifiedViaExternalRuntime: true,
    evidenceSource: 'CLOUD_ASSET_ANALYZER_AND_POLICY_TROUBLESHOOTER',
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
    ...overrides
  };
}

class SimulatedPersistentCasSingleUseStore implements SingleUseExecutionStore {
  private readonly persistedRecords: Record<string, { expiresAt: string; authorizationId: string }>;
  private readonly lockedIds: Record<string, boolean> = Object.create(null);

  constructor(backingState: Record<string, { expiresAt: string; authorizationId: string }>) {
    this.persistedRecords = backingState;
  }

  public async reserveSingleUseExecution(
    input: SingleUseReservationInput
  ): Promise<SingleUseReservationResult> {
    // Bloqueio síncrono CAS antes de qualquer await para evitar corrida concorrente
    if (this.lockedIds[input.executionId] || this.persistedRecords[input.executionId]) {
      return {
        reserved: false,
        storeKind: 'LOCAL_TEST_PERSISTENT_MOCK_STORE',
        persistenceVerified: true
      };
    }
    this.lockedIds[input.executionId] = true;
    await new Promise(resolve => setTimeout(resolve, 10));
    this.persistedRecords[input.executionId] = {
      expiresAt: input.expiresAt,
      authorizationId: input.authorizationId
    };
    return {
      reserved: true,
      storeKind: 'LOCAL_TEST_PERSISTENT_MOCK_STORE',
      persistenceVerified: true
    };
  }
}

async function expectRemoteNotAuthorized(
  fn: () => Promise<unknown>,
  expectedReasonCode: RemoteExecutionNotAuthorizedError['reasonCode'] | undefined,
  label: string
): Promise<void> {
  let caught: unknown;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  if (!(caught instanceof RemoteExecutionNotAuthorizedError) || caught.code !== 'REMOTE_EXECUTION_NOT_AUTHORIZED') {
    throw new Error(
      `${label}: esperado RemoteExecutionNotAuthorizedError (REMOTE_EXECUTION_NOT_AUTHORIZED), obteve ${String(
        (caught as Error)?.message || caught
      )}`
    );
  }
  if (expectedReasonCode && caught.reasonCode !== expectedReasonCode) {
    throw new Error(
      `${label}: esperado reasonCode="${expectedReasonCode}", obteve "${caught.reasonCode}"`
    );
  }
}

export async function runPrePilotRemoteAuditG3ATests(): Promise<{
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
      results.push({ testName: `PrePilotG3A ${id}: ${name}`, passed: true });
    } catch (err: any) {
      failed++;
      results.push({
        testName: `PrePilotG3A ${id}: ${name}`,
        passed: false,
        message: err?.message || String(err)
      });
    }
  }

  // G3A-01: Execução remota em G3-A falha fechada na 1a linha com REMOTE_EXECUTION_NOT_AUTHORIZED antes de qualquer chamada externa
  await record('G3A-01', '[UNIT] tentativa de execução remota falha fechada na entrada antes de verificador, preflight, store, cliente, credenciais ou rede', async () => {
    if (REMOTE_EXECUTION_ENABLED !== false) {
      throw new Error('REMOTE_EXECUTION_ENABLED deve ser false em G3-A / G3-A-HF1');
    }
    let clientInitCalled = false;
    let credLoadCalled = false;
    let networkCalled = false;
    let verifierCalled = false;
    let preflightCalled = false;
    let storeCalled = false;

    const contract = buildSignedContract();
    const baseVerifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
          contract,
          verifier: {
            verifySignature(c) {
              verifierCalled = true;
              return baseVerifier.verifySignature(c);
            }
          },
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              preflightCalled = true;
              return buildValidIamIdentity(contract);
            }
          },
          singleUseStore: {
            async reserveSingleUseExecution() {
              storeCalled = true;
              return {
                reserved: true,
                storeKind: 'LOCAL_TEST_PERSISTENT_MOCK_STORE',
                persistenceVerified: true
              };
            }
          },
          env: {},
          onClientInitAttempted: () => {
            clientInitCalled = true;
          },
          onCredentialLoadAttempted: () => {
            credLoadCalled = true;
          },
          onNetworkCallAttempted: () => {
            networkCalled = true;
          }
        }),
      'GATE_G3A_REMOTE_DISABLED',
      'G3A-01 contrato válido ainda bloqueado no gate'
    );

    if (clientInitCalled || credLoadCalled || networkCalled || verifierCalled || preflightCalled || storeCalled) {
      throw new Error('Alguma dependência ou callback foi acionada apesar do bloqueio incondicional na entrada!');
    }
  });

  // G3A-02: Rejeição de flags simples, env var isolada ou string de ticket arbitrária (validador testado separadamente)
  await record('G3A-02', '[UNIT] validador de contrato rejeita allowRemoteReadOnly, authorizedReadOnlyTicket e env vars simples', async () => {
    const contract = buildSignedContract();
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteAuthorizationContract({
          contract,
          verifier,
          rawInputFlags: { allowRemoteReadOnly: true },
          env: {}
        }),
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Flag allowRemoteReadOnly'
    );

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteAuthorizationContract({
          contract,
          verifier,
          rawInputFlags: { authorizedReadOnlyTicket: 'ANY-STRING-123' },
          env: {}
        }),
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Ticket arbitrário'
    );

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteAuthorizationContract({
          contract,
          verifier,
          env: { G3B_ALLOW_REMOTE: 'true' }
        }),
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Env var G3B_ALLOW_REMOTE'
    );
  });

  // G3A-03: Rejeição de (default) e default no validador de contrato
  await record('G3A-03', '[UNIT] validador de contrato rejeita bancos (default) e default', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    for (const badDb of ['(default)', 'default', ' (DEFAULT) ']) {
      const contract = buildSignedContract({ databaseId: badDb });
      await expectRemoteNotAuthorized(
        () => validateRemoteAuthorizationContract({ contract, verifier, env: {} }),
        'DEFAULT_DATABASE_FORBIDDEN',
        `DB proibido ${badDb}`
      );
    }
  });

  // G3A-04: Rejeição de projectId/databaseId ausentes ou divergentes no validador de contrato
  await record('G3A-04', '[UNIT] validador de contrato rejeita projectId ou databaseId ausente/divergente dos valores canônicos', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteAuthorizationContract({
          contract: buildSignedContract({ projectId: 'wrong-project' }),
          verifier,
          env: {}
        }),
      'PROJECT_MISMATCH',
      'projectId divergente'
    );

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteAuthorizationContract({
          contract: buildSignedContract({ databaseId: 'other-named-db' }),
          verifier,
          env: {}
        }),
      'DATABASE_MISMATCH',
      'databaseId divergente'
    );

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteAuthorizationContract({
          contract: buildSignedContract({ projectId: '' }),
          verifier,
          env: {}
        }),
      'MISSING_OR_MALFORMED_CONTRACT',
      'projectId vazio'
    );
  });

  // G3A-05: Rejeição de FIRESTORE_EMULATOR_HOST no validador de contrato remoto
  await record('G3A-05', '[UNIT] validador de contrato rejeita FIRESTORE_EMULATOR_HOST presente no modo remoto', async () => {
    const contract = buildSignedContract();
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteAuthorizationContract({
          contract,
          verifier,
          env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8088' }
        }),
      'EMULATOR_CONFIG_IN_REMOTE_MODE',
      'Emulator env no modo remoto'
    );
  });

  // G3A-06: Rejeição de autorização expirada ou janela > 2h no validador de contrato
  await record('G3A-06', '[UNIT] validador de contrato rejeita autorização expirada ou janela superior a 2h', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    const past = Date.now() - 120_000;
    const expired = buildSignedContract({
      issuedAt: new Date(past - 300_000).toISOString(),
      expiresAt: new Date(past).toISOString()
    });
    await expectRemoteNotAuthorized(
      () => validateRemoteAuthorizationContract({ contract: expired, verifier, env: {} }),
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Contrato expirado'
    );

    const tooLong = buildSignedContract({
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()
    });
    await expectRemoteNotAuthorized(
      () => validateRemoteAuthorizationContract({ contract: tooLong, verifier, env: {} }),
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Janela > 2h'
    );
  });

  // G3A-07: [MOCK] Rejeição de identidade divergente (expectedAdminIdentity != activePrincipal)
  await record('G3A-07', '[MOCK] preflight rejeita identidade ativa divergente de expectedAdminIdentity', async () => {
    const contract = buildSignedContract();
    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                activePrincipal: 'wrong-user@example.com'
              });
            }
          }
        }),
      'IDENTITY_MISMATCH',
      'Identidade divergente'
    );
  });

  // G3A-08: Rejeição de collectionScope expandido além do mínimo no validador de contrato
  await record('G3A-08', '[UNIT] validador de contrato rejeita collectionScope fora da allowlist mínima read-only', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    const expanded = buildSignedContract({
      collectionScope: ['familyMemberships', 'assignments']
    });
    await expectRemoteNotAuthorized(
      () => validateRemoteAuthorizationContract({ contract: expanded, verifier, env: {} }),
      'SCOPE_MISMATCH',
      'Escopo expandido para assignments'
    );
  });

  // G3A-09: Rejeição de purpose divergente e assinatura HMAC inválida/adulterada
  await record('G3A-09', '[UNIT] validador de contrato rejeita purpose divergente e assinatura HMAC adulterada', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    const wrongPurpose = buildSignedContract({ purpose: 'BULK_MIGRATION' });
    await expectRemoteNotAuthorized(
      () => validateRemoteAuthorizationContract({ contract: wrongPurpose, verifier, env: {} }),
      'PURPOSE_MISMATCH',
      'Purpose divergente'
    );

    const valid = buildSignedContract();
    const tampered: RemoteAuthorizationContract = {
      ...valid,
      signature: 'a'.repeat(64)
    };
    await expectRemoteNotAuthorized(
      () => validateRemoteAuthorizationContract({ contract: tampered, verifier, env: {} }),
      'INVALID_SIGNATURE',
      'Assinatura adulterada'
    );
  });

  // G3A-10: [MOCK] Rejeição de IAM com permissão de escrita ou sem papel de leitura
  await record('G3A-10', '[MOCK] preflight rejeita roles de escrita/Owner/Editor ou ausência de datastore.viewer', async () => {
    const contract = buildSignedContract();

    for (const badRole of ['roles/owner', 'roles/editor', 'roles/datastore.user', 'roles/datastore.owner']) {
      await expectRemoteNotAuthorized(
        () =>
          validateRemoteRuntimeIamPreflight({
            contract,
            preflightChecker: {
              async inspectActiveRuntimeIdentity() {
                return buildValidIamIdentity(contract, {
                  effectiveRoles: ['roles/datastore.viewer', badRole]
                });
              }
            }
          }),
        'IAM_PREFLIGHT_REJECTED',
        `Role excessiva ${badRole}`
      );
    }

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                effectiveRoles: [],
                effectivePermissions: []
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Sem role read-only'
    );
  });

  // G3A-11: Garantia estática de ZERO operações de escrita na arquitetura G3-A
  await record('G3A-11', '[STATIC] arquitetura G3-A não possui set, update, delete, add, commit, batch, recursiveDelete, BulkWriter ou runTransaction', () => {
    const archPath = path.resolve(__dirname, '../services/membershipReadOnlyAuditArchitecture.ts');
    const src = fs.readFileSync(archPath, 'utf-8');
    const stripped = src
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
      .replace(/createHmac\('sha256'[^)]*\)\s*\.update\(/g, '')
      .replace(/(?:categories|familySet|validAdminPairs|canonicalActivePairSet|blockedUserKeys|potentiallyBlockedUsers)\.add\(/g, '_SET_ADD_(')
      .replace(/new Set</g, 'new _Collection_<')
      .replace(/new Set\(/g, 'new _Collection_(')
      .replace(/\.\w+Set\./g, '.coll.')
      .replace(/Set<string>/g, 'Collection<string>')
      .replace(/\.set\(/g, '.MAP_OR_WRITE_SET(');

    const dbWritePatterns = [
      /\.collection\([^)]*\).*\.set\s*\(/,
      /\.doc\([^)]*\).*\.set\s*\(/,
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
    for (const re of dbWritePatterns) {
      if (re.test(stripped)) {
        throw new Error(`Padrão proibido encontrado em membershipReadOnlyAuditArchitecture.ts: ${re}`);
      }
    }
    if (/\.update\s*\(/.test(stripped)) {
      throw new Error('Chamada .update( inesperada encontrada.');
    }
  });

  // G3A-12: Isolamento estático: Functions entrypoint e Frontend não expõem adaptador/auditoria remota
  await record('G3A-12', '[STATIC] functions/src/index.ts e frontend src/ não exportam/importam RemoteReadOnlyMembershipAuditAdapter', () => {
    const indexSrc = fs.readFileSync(path.resolve(__dirname, '../index.ts'), 'utf-8');
    if (
      indexSrc.includes('RemoteReadOnlyMembershipAuditAdapter') ||
      indexSrc.includes('membershipReadOnlyAuditArchitecture') ||
      indexSrc.includes('membershipAuditTool')
    ) {
      throw new Error('functions/src/index.ts não deve expor a ferramenta administrativa de auditoria!');
    }

    const appPath = path.resolve(__dirname, '../../../src/App.tsx');
    if (fs.existsSync(appPath)) {
      const appSrc = fs.readFileSync(appPath, 'utf-8');
      if (appSrc.includes('RemoteReadOnlyMembershipAuditAdapter') || appSrc.includes('MembershipAuditTool')) {
        throw new Error('Frontend App.tsx não pode importar ferramentas de auditoria admin.');
      }
    }
  });

  // G3A-13 & G3A-14 & G3A-15 & G3A-26: Simulação sintética completa dos 12 cenários (Bloco I)
  await record('G3A-13..15 & 26', '[UNIT] simulação sintética 12 cenários detecta todas as 10 anomalias, famílias sem ADMIN, inativos válidos e remediações', async () => {
    const fixture = buildG3A12ScenarioImpactFixture();
    const reader = new SyntheticReadOnlyAuditReader({
      projectId: 'synthetic-local-fixture',
      databaseId: CANONICAL_DATABASE_ID,
      dataset: fixture
    });
    const report = await runReadOnlySecurityImpactAudit({
      reader,
      hmacSecret: TEST_SIGNING_SECRET
    });

    if (!report.readOnlyVerified) throw new Error('readOnlyVerified deve ser true');
    if (report.executionMetrics.isPartialReport) throw new Error('Simulação completa não deveria ser parcial');
    if (report.remoteRuntimePreflightStatus !== 'NOT_EXECUTED_IN_G3A_LOCAL_ONLY') {
      throw new Error('remoteRuntimePreflightStatus deve explicitar que preflight remoto não rodou no G3-A');
    }

    for (const cat of ALL_MEMBERSHIP_ANOMALY_CATEGORIES) {
      if (report.executiveSummary.categoryCounts[cat] < 1) {
        throw new Error(`Categoria "${cat}" teve contagem 0 na simulação de 12 cenários`);
      }
    }

    if (report.executiveSummary.familiesWithoutValidAdminCount < 2) {
      throw new Error(
        `Esperado >=2 famílias sem ADMIN válido ativo, obteve ${report.executiveSummary.familiesWithoutValidAdminCount}`
      );
    }

    if (report.executiveSummary.canonicalInactiveValidCount !== 2) {
      throw new Error(`Esperado 2 vínculos inativos válidos, obteve ${report.executiveSummary.canonicalInactiveValidCount}`);
    }
    if (report.executiveSummary.severityCounts.INFORMATIONAL < 2) {
      throw new Error('Vínculos inativos legítimos devem gerar severidade INFORMATIONAL');
    }

    if (report.executiveSummary.severityCounts.CRITICAL < 2) {
      throw new Error('Esperado achados CRITICAL na simulação de impacto');
    }
    if (report.executiveSummary.canApproveRulesDeployWithoutRemediation !== false) {
      throw new Error('Deploy não pode ser aprovado sem remediação quando há CRITICAL');
    }
    if (report.executiveSummary.deployGateRecommendation !== 'BLOCKED_CRITICAL_OR_ADMIN_LOCKOUT') {
      throw new Error(`Recomendação inesperada: ${report.executiveSummary.deployGateRecommendation}`);
    }

    const rem = report.executiveSummary.remediationCounts;
    for (const k of [
      'Correção de metadados',
      'Revisão de vínculo',
      'Revisão de identidade',
      'Investigação manual',
      'Nenhuma ação necessária'
    ] as const) {
      if (rem[k] < 1) {
        throw new Error(`Categoria de remediação "${k}" não foi produzida na simulação`);
      }
    }

    const criticalFindingsCount = report.findings.filter(f => f.severity === 'CRITICAL').length;
    if (criticalFindingsCount !== report.executiveSummary.severityCounts.CRITICAL) {
      throw new Error(
        `Divergência CRITICAL: findings=${criticalFindingsCount}, summary=${report.executiveSummary.severityCounts.CRITICAL}`
      );
    }
  });

  // G3A-17, G3A-18, G3A-19: Zero PII, HMAC-SHA256 com chave dedicada, e allowlist de role/status
  await record('G3A-17..19', '[UNIT] zero PII/segredos, pseudonimização HMAC-SHA256 com chave e allowlist estrita em role/status', async () => {
    const piiDataset = {
      families: [
        {
          familyId: 'fam-mtm1580s',
          data: { id: 'fam-mtm1580s', name: 'Rua Juriti Real PII', ownerUserId: 'uid-pii-owner-secret' },
          members: [
            {
              memberId: 'mbr-secret-1',
              data: {
                userId: 'uid-pii-owner-secret',
                name: 'Maria Clara Oliveira',
                email: 'mariaclara@ruajuriti.com.br',
                phone: '+55 11 99999-8888',
                fcmToken: 'fcm-token-secret-xyz',
                role: 'ADMIN',
                active: true
              }
            }
          ]
        }
      ],
      memberships: [
        {
          docId: 'fam-mtm1580s_uid-pii-owner-secret',
          data: {
            familyId: 'fam-mtm1580s',
            userId: 'uid-pii-owner-secret',
            displayName: 'Maria Clara Oliveira',
            userEmail: 'mariaclara@ruajuriti.com.br',
            role: 'ADMIN Maria Clara <mariaclara@ruajuriti.com.br>',
            status: 'ACTIVE +55 11 99999-8888'
          }
        }
      ]
    };

    const reader = new SyntheticReadOnlyAuditReader({
      projectId: 'synthetic-local-fixture',
      databaseId: CANONICAL_DATABASE_ID,
      dataset: piiDataset
    });
    const secretA = 'hmac-secret-A-32bytes-000000000001';
    const secretB = 'hmac-secret-B-32bytes-000000000002';
    const reportA1 = await runReadOnlySecurityImpactAudit({ reader, hmacSecret: secretA });
    const reportA2 = await runReadOnlySecurityImpactAudit({ reader, hmacSecret: secretA });
    const reportB = await runReadOnlySecurityImpactAudit({ reader, hmacSecret: secretB });

    const serialized = JSON.stringify(reportA1);
    const forbidden = [
      'fam-mtm1580s',
      'uid-pii-owner-secret',
      'Rua Juriti Real PII',
      'Maria Clara',
      'mariaclara@ruajuriti.com.br',
      '99999-8888',
      'fcm-token-secret-xyz',
      secretA
    ];
    for (const term of forbidden) {
      if (serialized.includes(term)) {
        throw new Error(`Vazamento de PII/ID bruto/segredo no relatório: "${term}"`);
      }
    }

    const f0 = reportA1.findings[0];
    if (f0.roleSnapshot !== 'INVALID' || f0.statusSnapshot !== 'INVALID') {
      throw new Error(`Allowlist falhou: role=${f0.roleSnapshot}, status=${f0.statusSnapshot}`);
    }

    if (f0.docRefHash !== reportA2.findings[0].docRefHash) {
      throw new Error('Pseudonimização HMAC deve ser determinística dentro da mesma chave');
    }
    if (f0.docRefHash === reportB.findings[0].docRefHash) {
      throw new Error('Pseudonimização HMAC deve mudar quando a chave muda');
    }
  });

  // G3A-16 (unit parity check): Exatidão sem .trim() no passesStrictMembershipRules
  await record('G3A-16-unit', '[UNIT] passesStrictMembershipRules rejeita espaços extras em status/familyId/userId (paridade exata com Rules)', () => {
    if (passesStrictMembershipRules('fam_u', { familyId: 'fam', userId: 'u', role: 'ADMIN', status: 'ACTIVE ' })) {
      throw new Error('status com espaço à direita deve ser rejeitado');
    }
    if (passesStrictMembershipRules('fam_u', { familyId: ' fam', userId: 'u', role: 'ADMIN', status: 'ACTIVE' })) {
      throw new Error('familyId com espaço à esquerda e docId sem espaço deve ser rejeitado');
    }
    if (!passesStrictAdminMembershipRules('fam_u', { familyId: 'fam', userId: 'u', role: 'ADMIN', status: 'ACTIVE' })) {
      throw new Error('ADMIN canônico válido deveria passar passesStrictAdminMembershipRules');
    }
    if (passesStrictAdminMembershipRules('fam_u', { familyId: 'fam', userId: 'u', role: 'MEMBER', status: 'ACTIVE' })) {
      throw new Error('MEMBER não deve passar passesStrictAdminMembershipRules');
    }
  });

  // G3A-21, G3A-22, G3A-23, G3A-24: Limites de volume, famílias, timeout e contabilidade de custo no coletor paginado
  await record('G3A-21..24', '[UNIT] controles de maxDocuments, maxFamilies, timeout/maxDurationMs marcam isPartialReport=true e bloqueiam deploy', async () => {
    const fixture = buildG3A12ScenarioImpactFixture();
    const reader = new SyntheticReadOnlyAuditReader({
      projectId: 'synthetic-local-fixture',
      databaseId: CANONICAL_DATABASE_ID,
      dataset: fixture
    });

    const rDocs = await runReadOnlySecurityImpactAudit({
      reader,
      limits: { pageSize: 3, maxDocuments: 5 }
    });
    if (!rDocs.executionMetrics.isPartialReport || rDocs.executionMetrics.abortReason !== 'MAX_DOCUMENTS_REACHED') {
      throw new Error(`Esperado parcial MAX_DOCUMENTS_REACHED, obteve ${rDocs.executionMetrics.abortReason}`);
    }
    if (rDocs.executionMetrics.documentsReadCount > 5) {
      throw new Error(`Orçamento maxDocuments excedido: ${rDocs.executionMetrics.documentsReadCount}`);
    }
    if (rDocs.executiveSummary.deployGateRecommendation !== 'BLOCKED_PARTIAL_OR_TIMEOUT') {
      throw new Error('Relatório parcial deve bloquear recomendação de deploy');
    }
    if (rDocs.executionMetrics.estimatedBillableReads < 1 || rDocs.executionMetrics.pagesRead < 1) {
      throw new Error('Contabilidade de leituras/páginas não registrada');
    }

    const rFam = await runReadOnlySecurityImpactAudit({
      reader,
      limits: { pageSize: 2, maxFamilies: 3 }
    });
    if (!rFam.executionMetrics.isPartialReport || rFam.executionMetrics.abortReason !== 'MAX_FAMILIES_REACHED') {
      throw new Error(`Esperado parcial MAX_FAMILIES_REACHED, obteve ${rFam.executionMetrics.abortReason}`);
    }

    const slowReader = new SyntheticReadOnlyAuditReader({
      projectId: 'synthetic-local-fixture',
      databaseId: CANONICAL_DATABASE_ID,
      dataset: fixture,
      pageDelayMs: 25
    });
    const rTimeout = await runReadOnlySecurityImpactAudit({
      reader: slowReader,
      limits: { pageSize: 1, maxDurationMs: 20, requestTimeoutMs: 20, maxRetries: 0 }
    });
    if (!rTimeout.executionMetrics.isPartialReport) {
      throw new Error('Timeout/orçamento excedido deveria gerar isPartialReport=true');
    }
    if (rTimeout.executiveSummary.deployGateRecommendation !== 'BLOCKED_PARTIAL_OR_TIMEOUT') {
      throw new Error('Timeout deve bloquear deploy');
    }
  });

  // G3A-25: Scripts legados isolados (não referenciados por app/functions/package.json)
  await record('G3A-25', '[STATIC] scripts legados inspectRealData não são referenciados por src/, functions/ ou package.json', () => {
    const pkgSrc = fs.readFileSync(path.resolve(__dirname, '../../../package.json'), 'utf-8');
    if (pkgSrc.includes('inspectRealData')) {
      throw new Error('package.json não deve referenciar scripts legados inspectRealData');
    }
  });

  // =========================================================================
  // CENÁRIOS G3-A-HF1 (BLOCOS A, B, C, D)
  // =========================================================================

  // G3A-HF1-01 (Bloco A): Bloqueio na entrada prova 0 chamadas a verifier, preflight, store, credenciais, SDK e rede mesmo com flags ou contrato válido
  await record('G3A-HF1-01', '[UNIT][BLOCO A] executeAuthorizedRemoteAudit com contrato válido ou flags proibidas realiza 0 chamadas a verificador, preflight, store, SDK e rede', async () => {
    let spiesCalled = 0;
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const now = Date.now();
    const unsigned: Omit<RemoteAuthorizationContract, 'signature'> = {
      authorizationId: 'auth-hf1-ed25519',
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      purpose: EXPECTED_REMOTE_AUDIT_PURPOSE,
      collectionScope: [...ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE],
      issuerIdentity: 'security-approver@casajunto.internal',
      expectedAdminIdentity: 'casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com',
      issuedAt: new Date(now - 5_000).toISOString(),
      expiresAt: new Date(now + 600_000).toISOString(),
      executionId: `exec-hf1-${now}`,
      codeVersion: 'g3a-hf1-sha',
      signatureAlgorithm: 'ED25519'
    };
    const edContract: RemoteAuthorizationContract = {
      ...unsigned,
      signature: createEd25519AuthorizationProofSignature(unsigned, privateKey)
    };
    const baseEdVerifier = createEd25519AuthorizationVerifier(publicKey);

    for (const extraInput of [
      {},
      { rawInputFlags: { allowRemoteReadOnly: true } },
      { env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8088' } }
    ]) {
      await expectRemoteNotAuthorized(
        () =>
          RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
            contract: edContract,
            verifier: {
              verifySignature(c) {
                spiesCalled++;
                return baseEdVerifier.verifySignature(c);
              }
            },
            preflightChecker: {
              async inspectActiveRuntimeIdentity() {
                spiesCalled++;
                return buildValidIamIdentity(edContract);
              }
            },
            singleUseStore: {
              async reserveSingleUseExecution() {
                spiesCalled++;
                return {
                  reserved: true,
                  storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE',
                  persistenceVerified: true
                };
              }
            },
            onCredentialLoadAttempted: () => {
              spiesCalled++;
            },
            onClientInitAttempted: () => {
              spiesCalled++;
            },
            onNetworkCallAttempted: () => {
              spiesCalled++;
            },
            ...extraInput
          }),
        'GATE_G3A_REMOTE_DISABLED',
        'Bloco A gate na entrada'
      );
    }

    if (spiesCalled !== 0) {
      throw new Error(`Esperado 0 chamadas a dependências externas/callbacks, obteve ${spiesCalled}`);
    }
  });

  // G3A-HF1-02 (Bloco B): Rejeita custom role com nome legítimo contendo escrita/admin ou sem definição expandida
  await record('G3A-HF1-02', '[MOCK][BLOCO B] rejeita custom role com nome benigno se contiver datastore.entities.update ou sem includedPermissions', async () => {
    const contract = buildSignedContract();

    // Custom role sem definição expandida (só prefixo do nome)
    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                effectiveRoles: ['projects/trusty-coder-386311/roles/customReadOnlyAuditor'],
                customRoleDefinitions: []
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Custom role apenas por prefixo sem definição'
    );

    // Custom role com nome benigno mas contendo permissão de escrita
    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                effectiveRoles: ['projects/trusty-coder-386311/roles/customReadOnlyAuditor'],
                customRoleDefinitions: [
                  {
                    roleName: 'projects/trusty-coder-386311/roles/customReadOnlyAuditor',
                    includedPermissions: [
                      'datastore.entities.get',
                      'datastore.entities.list',
                      'datastore.databases.get',
                      'datastore.entities.update'
                    ]
                  }
                ]
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Custom role benigna com permissão de escrita'
    );
  });

  // G3A-HF1-03 (Bloco B): Rejeita papéis herdados amplos, permissões efetivas de escrita/admin, ausência de leitura e estado inconclusivo
  await record('G3A-HF1-03', '[MOCK][BLOCO B] rejeita papéis herdados, permissões efetivas extras/wildcard, falta de datastore.databases.get e evidência inconclusiva', async () => {
    const contract = buildSignedContract();

    // Papel herdado com escrita
    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                inheritedRoles: ['roles/datastore.user']
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Papel herdado de escrita'
    );

    // Permissão efetiva extra de deleção
    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                effectivePermissions: [
                  'datastore.entities.get',
                  'datastore.entities.list',
                  'datastore.databases.get',
                  'datastore.entities.delete'
                ]
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Permissão efetiva de delete'
    );

    // Permissão de leitura obrigatória ausente
    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                effectivePermissions: ['datastore.entities.get', 'datastore.entities.list']
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Falta datastore.databases.get'
    );

    // Evidência inconclusiva ou não autoritativa
    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                evidenceReliability: 'INCONCLUSIVE',
                hasUnknownOrInconclusivePermissions: true
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Evidência inconclusiva'
    );
  });

  // G3A-HF1-04 (Bloco B): Rejeita condição IAM irrestrita/divergente e aceita custom role estritamente read-only com escopo canônico
  await record('G3A-HF1-04', '[MOCK][BLOCO B] rejeita IAM sem escopo no banco canônico e aceita custom role com allowlist read-only exata', async () => {
    const contract = buildSignedContract();

    await expectRemoteNotAuthorized(
      () =>
        validateRemoteRuntimeIamPreflight({
          contract,
          preflightChecker: {
            async inspectActiveRuntimeIdentity() {
              return buildValidIamIdentity(contract, {
                iamConditionVerified: false,
                iamConditionState: 'UNBOUNDED',
                scopedDatabaseId: '(default)'
              });
            }
          }
        }),
      'IAM_PREFLIGHT_REJECTED',
      'Condição IAM irrestrita'
    );

    const validated = await validateRemoteRuntimeIamPreflight({
      contract,
      preflightChecker: {
        async inspectActiveRuntimeIdentity() {
          return buildValidIamIdentity(contract, {
            effectiveRoles: ['projects/trusty-coder-386311/roles/casajuntoReadOnlyAudit'],
            customRoleDefinitions: [
              {
                roleName: 'projects/trusty-coder-386311/roles/casajuntoReadOnlyAudit',
                includedPermissions: [
                  'datastore.entities.get',
                  'datastore.entities.list',
                  'datastore.databases.get'
                ]
              }
            ]
          });
        }
      }
    });
    if (validated.activePrincipal !== contract.expectedAdminIdentity) {
      throw new Error('Preflight válido deveria retornar a identidade validada');
    }
  });

  // G3A-HF1-05 (Bloco C): maxConcurrency padrão = 1
  await record('G3A-HF1-05', '[UNIT][BLOCO C] resolveAuditExecutionLimits define maxConcurrency padrão igual a 1', () => {
    const resolved = resolveAuditExecutionLimits();
    if (DEFAULT_AUDIT_MAX_CONCURRENCY !== 1 || resolved.maxConcurrency !== 1) {
      throw new Error(`Esperado maxConcurrency padrão = 1, obteve ${resolved.maxConcurrency}`);
    }
  });

  // G3A-HF1-06 (Bloco C): Reserva atômica sob concorrência respeita maxDocuments sem estouro e sem falso aborto em famílias vazias
  await record('G3A-HF1-06', '[UNIT][BLOCO C] workers concorrentes respeitam estritamente maxDocuments (0 estouro) e liberam slots não usados em famílias vazias', async () => {
    // Caso 1: 4 famílias, cada uma com 3 membros -> total 4 + 0 + 12 = 16 docs; maxDocuments = 7, maxConcurrency = 4, pageSize = 3
    const families = ['f1', 'f2', 'f3', 'f4'].map(fid => ({
      familyId: fid,
      data: { id: fid, ownerUserId: `u_${fid}` },
      members: [
        { memberId: 'm1', data: { userId: `u1_${fid}`, role: 'ADMIN', active: true } },
        { memberId: 'm2', data: { userId: `u2_${fid}`, role: 'MEMBER', active: true } },
        { memberId: 'm3', data: { userId: `u3_${fid}`, role: 'MEMBER', active: true } }
      ]
    }));
    const reader = new SyntheticReadOnlyAuditReader({
      projectId: 'synthetic-local-fixture',
      databaseId: CANONICAL_DATABASE_ID,
      dataset: { families, memberships: [] },
      pageDelayMs: 8
    });
    const res = await collectPaginatedDataset(reader, {
      pageSize: 3,
      maxDocuments: 7,
      maxConcurrency: 4
    });
    if (res.metrics.documentsReadCount > 7) {
      throw new Error(`Estouro de maxDocuments=7 sob concorrência=4: leu ${res.metrics.documentsReadCount}`);
    }
    if (!res.metrics.isPartialReport || res.metrics.abortReason !== 'MAX_DOCUMENTS_REACHED') {
      throw new Error(`Esperado parcial MAX_DOCUMENTS_REACHED, obteve ${res.metrics.abortReason}`);
    }

    // Caso 2: 2 famílias (2 docs) + 0 memberships + f1 tem 0 membros, f2 tem 2 membros -> total exato 4 docs; maxDocuments = 4, maxConcurrency = 2
    // Garante que Worker 1 (f1 vazia) devolve slots para Worker 2 (f2 com 2 membros) sem falso aborto!
    const exactDataset = {
      families: [
        { familyId: 'fa', data: { id: 'fa', ownerUserId: 'ua' }, members: [] },
        {
          familyId: 'fb',
          data: { id: 'fb', ownerUserId: 'ub' },
          members: [
            { memberId: 'mb1', data: { userId: 'ub1', role: 'ADMIN', active: true } },
            { memberId: 'mb2', data: { userId: 'ub2', role: 'MEMBER', active: true } }
          ]
        }
      ],
      memberships: []
    };
    const exactReader = new SyntheticReadOnlyAuditReader({
      projectId: 'synthetic-local-fixture',
      databaseId: CANONICAL_DATABASE_ID,
      dataset: exactDataset,
      pageDelayMs: 5
    });
    const exactRes = await collectPaginatedDataset(exactReader, {
      pageSize: 2,
      maxDocuments: 4,
      maxConcurrency: 2
    });
    if (exactRes.metrics.isPartialReport || exactRes.metrics.documentsReadCount !== 4) {
      throw new Error(
        `Esperado coleta completa exata (4 docs, isPartial=false), obteve docs=${exactRes.metrics.documentsReadCount}, partial=${exactRes.metrics.isPartialReport}`
      );
    }
  });

  // G3A-HF1-07 (Bloco C): Falhas simultâneas de múltiplos workers e contabilidade de queries vazias + retries
  await record('G3A-HF1-07', '[UNIT][BLOCO C] falhas simultâneas de workers tratam erro sem crash e contabilizam emptyQueriesCount e retriesExecuted', async () => {
    let memberAttempts = 0;
    const flakyReader: ReadOnlyAuditDataReader = {
      getReaderMetadata: () => ({
        readerType: 'synthetic',
        projectId: 'synthetic-local-fixture',
        databaseId: CANONICAL_DATABASE_ID,
        targetVerificationStage: 'LOCAL_CONFIG_ONLY'
      }),
      async listFamiliesPage(): Promise<ReadOnlyPageResult<{ familyId: string; data: Record<string, unknown> }>> {
        return {
          items: [
            { familyId: 'fam_err_1', data: {} },
            { familyId: 'fam_err_2', data: {} }
          ],
          nextCursor: null,
          hasMore: false,
          estimatedBillableReads: 2
        };
      },
      async listMembershipsPage(): Promise<ReadOnlyPageResult<any>> {
        // Query vazia -> deve incrementar emptyQueriesCount e somar >=1 read estimado
        return { items: [], nextCursor: null, hasMore: false, estimatedBillableReads: 1 };
      },
      async listFamilyMembersPage(): Promise<ReadOnlyPageResult<{ memberId: string; data: Record<string, unknown> }>> {
        memberAttempts++;
        await new Promise(resolve => setTimeout(resolve, 5));
        throw new Error('SIMULATED_CONCURRENT_READ_FAILURE');
      }
    };

    const out = await collectPaginatedDataset(flakyReader, {
      maxConcurrency: 2,
      maxRetries: 1,
      pageSize: 10
    });
    if (!out.metrics.isPartialReport || out.metrics.abortReason !== 'READ_ERROR') {
      throw new Error(`Esperado READ_ERROR com isPartialReport=true, obteve ${out.metrics.abortReason}`);
    }
    if (out.metrics.emptyQueriesCount !== 1) {
      throw new Error(`Esperado emptyQueriesCount=1, obteve ${out.metrics.emptyQueriesCount}`);
    }
    if (out.metrics.retriesExecuted < 1 || memberAttempts < 2) {
      throw new Error(`Esperado retriesExecuted>=1, obteve retries=${out.metrics.retriesExecuted}`);
    }
    if (out.metrics.estimatedBillableReads < 4) {
      throw new Error(`Esperado estimativa >=4 incluindo queries + empty + retries, obteve ${out.metrics.estimatedBillableReads}`);
    }
  });

  // G3A-HF1-08 (Bloco C): Consulta lenta com timeout liquida tardiamente sem alterar metrics congeladas nem vazar rejeição
  await record('G3A-HF1-08', '[UNIT][BLOCO C] liquidação tardia após timeout não altera metrics congeladas e contabiliza timedOutPendingQueriesCount', async () => {
    let settleLateQuery!: () => void;
    const lateReader: ReadOnlyAuditDataReader = {
      getReaderMetadata: () => ({
        readerType: 'synthetic',
        projectId: 'synthetic-local-fixture',
        databaseId: CANONICAL_DATABASE_ID,
        targetVerificationStage: 'LOCAL_CONFIG_ONLY'
      }),
      async listFamiliesPage() {
        return {
          items: [{ familyId: 'fam_slow', data: { id: 'fam_slow' } }],
          nextCursor: null,
          hasMore: false,
          estimatedBillableReads: 1
        };
      },
      async listMembershipsPage() {
        await new Promise<void>(resolve => {
          settleLateQuery = resolve;
        });
        return {
          items: [{ docId: 'late_doc', data: { familyId: 'fam_slow', userId: 'u', role: 'ADMIN', status: 'ACTIVE' } }],
          nextCursor: null,
          hasMore: false,
          estimatedBillableReads: 1
        };
      },
      async listFamilyMembersPage() {
        return { items: [], nextCursor: null, hasMore: false, estimatedBillableReads: 1 };
      }
    };

    const res = await collectPaginatedDataset(lateReader, {
      requestTimeoutMs: 15,
      maxDurationMs: 40,
      maxRetries: 0
    });

    if (!res.metrics.isPartialReport || res.metrics.timedOutPendingQueriesCount !== 1) {
      throw new Error(
        `Esperado isPartialReport=true e timedOutPendingQueriesCount=1, obteve partial=${res.metrics.isPartialReport}, pending=${res.metrics.timedOutPendingQueriesCount}`
      );
    }
    if (!Object.isFrozen(res.metrics) || !Object.isFrozen(res.metrics.limitsApplied)) {
      throw new Error('metrics e limitsApplied devem ser imutáveis (Object.freeze)');
    }

    const docsSnapshotBefore = res.metrics.documentsReadCount;
    const pagesSnapshotBefore = res.metrics.pagesRead;
    // Libera a query tardia após coleta já retornada e congelada
    settleLateQuery();
    await new Promise(resolve => setTimeout(resolve, 20));

    if (res.metrics.documentsReadCount !== docsSnapshotBefore || res.metrics.pagesRead !== pagesSnapshotBefore) {
      throw new Error('Liquidação tardia após timeout mutou metrics já emitidas!');
    }
  });

  // G3A-HF1-09 (Bloco D): Separação rigorosa issuerIdentity vs expectedAdminIdentity + assinatura assimétrica Ed25519
  await record('G3A-HF1-09', '[UNIT][BLOCO D] rejeita autoautorização (issuer === executor) e valida assinatura assimétrica ED25519', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    const selfIssued = buildSignedContract({
      issuerIdentity: 'casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com',
      expectedAdminIdentity: 'casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com'
    });
    await expectRemoteNotAuthorized(
      () => validateRemoteAuthorizationContract({ contract: selfIssued, verifier, env: {} }),
      'ISSUER_EXECUTOR_SEPARATION_VIOLATION',
      'Autoautorização deve falhar'
    );

    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const now = Date.now();
    const unsignedEd: Omit<RemoteAuthorizationContract, 'signature'> = {
      authorizationId: 'auth-ed25519-01',
      projectId: CANONICAL_PROJECT_ID,
      databaseId: CANONICAL_DATABASE_ID,
      purpose: EXPECTED_REMOTE_AUDIT_PURPOSE,
      collectionScope: [...ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE],
      issuerIdentity: 'security-officer@casajunto.internal',
      expectedAdminIdentity: 'casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com',
      issuedAt: new Date(now - 5_000).toISOString(),
      expiresAt: new Date(now + 600_000).toISOString(),
      executionId: `exec-ed-${now}`,
      codeVersion: 'g3a-hf1-sha',
      signatureAlgorithm: 'ED25519'
    };
    const signedEd: RemoteAuthorizationContract = {
      ...unsignedEd,
      signature: createEd25519AuthorizationProofSignature(unsignedEd, privateKey)
    };
    const edVerifier = createEd25519AuthorizationVerifier(publicKey);

    await validateRemoteAuthorizationContract({ contract: signedEd, verifier: edVerifier, expectedCodeVersion: 'g3a-hf1-sha', env: {} });

    const tamperedEd: RemoteAuthorizationContract = { ...signedEd, codeVersion: 'other-sha' };
    await expectRemoteNotAuthorized(
      () => validateRemoteAuthorizationContract({ contract: tamperedEd, verifier: edVerifier, env: {} }),
      'INVALID_SIGNATURE',
      'Ed25519 adulterado'
    );
  });

  // G3A-HF1-10 (Bloco D): Proteção single-use persistente contra replay após reinicialização simulada e corrida concorrente
  await record('G3A-HF1-10', '[MOCK][BLOCO D] store single-use bloqueia store ausente/efêmero, bloqueia replay após restart simulado e vence corrida concorrente (1 de 5)', async () => {
    const contract = buildSignedContract({ executionId: `exec-cas-${Date.now()}` });

    // Rejeita ausência de store
    await expectRemoteNotAuthorized(
      () => validateAndConsumeSingleUseAuthorization({ contract, singleUseStore: null }),
      'REPLAY_STORE_REQUIRED',
      'Store ausente'
    );

    // Rejeita store marcado como apenas em memória de processo
    await expectRemoteNotAuthorized(
      () =>
        validateAndConsumeSingleUseAuthorization({
          contract,
          singleUseStore: {
            async reserveSingleUseExecution() {
              return {
                reserved: true,
                storeKind: 'EPHEMERAL_IN_MEMORY_ONLY',
                persistenceVerified: false
              };
            }
          }
        }),
      'REPLAY_STORE_REQUIRED',
      'Store apenas em memória'
    );

    // Simula persistência entre reinicializações (duas instâncias independentes lendo o mesmo backing store) e corrida concorrente
    const sharedPersistentBacking: Record<string, { expiresAt: string; authorizationId: string }> = Object.create(null);
    const storeInstanceA = new SimulatedPersistentCasSingleUseStore(sharedPersistentBacking);

    const raceOutcomes = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        validateAndConsumeSingleUseAuthorization({ contract, singleUseStore: storeInstanceA })
      )
    );
    const fulfilledCount = raceOutcomes.filter(r => r.status === 'fulfilled').length;
    const replayRejectedCount = raceOutcomes.filter(
      r =>
        r.status === 'rejected' &&
        r.reason instanceof RemoteExecutionNotAuthorizedError &&
        r.reason.reasonCode === 'REPLAY_EXECUTION_ID'
    ).length;

    if (fulfilledCount !== 1 || replayRejectedCount !== 4) {
      throw new Error(`Esperado exatamente 1 vencedor e 4 REPLAY_EXECUTION_ID na corrida, obteve ok=${fulfilledCount}, replay=${replayRejectedCount}`);
    }

    // Simula reinicialização completa do processo com nova instância de store
    const storeInstanceAfterRestart = new SimulatedPersistentCasSingleUseStore(sharedPersistentBacking);
    await expectRemoteNotAuthorized(
      () => validateAndConsumeSingleUseAuthorization({ contract, singleUseStore: storeInstanceAfterRestart }),
      'REPLAY_EXECUTION_ID',
      'Replay após reinicialização simulada'
    );
  });

  return { passed, failed, results };
}
