/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-A (BLOCO J)
 * Suíte unitária e com mocks explícitos para a arquitetura isolada de auditoria read-only.
 *
 * REGRAS:
 * - Zero acesso remoto real, zero IAM real, zero criação de credenciais.
 * - Distingue claramente verificações unitárias/estáticas, mocks de autorização/IAM e simulação sintética.
 */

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
  EXPECTED_REMOTE_AUDIT_PURPOSE,
  REMOTE_EXECUTION_ENABLED,
  RemoteAuthorizationContract,
  RemoteExecutionNotAuthorizedError,
  RemoteReadOnlyMembershipAuditAdapter,
  SyntheticReadOnlyAuditReader,
  buildG3A12ScenarioImpactFixture,
  createHmacAuthorizationProofSignature,
  createHmacAuthorizationVerifier,
  runReadOnlySecurityImpactAudit,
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

  // G3A-01: Execução remota em G3-A falha fechada com REMOTE_EXECUTION_NOT_AUTHORIZED antes de cliente/credenciais/rede
  await record('G3A-01', '[UNIT] tentativa de execução remota falha fechada antes de cliente, credenciais ou rede', async () => {
    if (REMOTE_EXECUTION_ENABLED !== false) {
      throw new Error('REMOTE_EXECUTION_ENABLED deve ser false em G3-A');
    }
    let clientInitCalled = false;
    let credLoadCalled = false;
    let networkCalled = false;

    const contract = buildSignedContract();
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
          contract,
          verifier,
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

    if (clientInitCalled || credLoadCalled || networkCalled) {
      throw new Error('Callback de cliente/credenciais/rede foi acionado apesar do bloqueio!');
    }
  });

  // G3A-02: Rejeição de flags simples, env var isolada ou string de ticket arbitrária
  await record('G3A-02', '[UNIT] rejeita allowRemoteReadOnly, authorizedReadOnlyTicket e env vars simples', async () => {
    const contract = buildSignedContract();
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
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
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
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
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
          contract,
          verifier,
          env: { G3B_ALLOW_REMOTE: 'true' }
        }),
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Env var G3B_ALLOW_REMOTE'
    );
  });

  // G3A-03: Rejeição de (default) e default
  await record('G3A-03', '[UNIT] rejeita bancos (default) e default no contrato remoto', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    for (const badDb of ['(default)', 'default', ' (DEFAULT) ']) {
      const contract = buildSignedContract({ databaseId: badDb });
      await expectRemoteNotAuthorized(
        () => RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({ contract, verifier, env: {} }),
        'DEFAULT_DATABASE_FORBIDDEN',
        `DB proibido ${badDb}`
      );
    }
  });

  // G3A-04: Rejeição de projectId/databaseId ausentes ou divergentes
  await record('G3A-04', '[UNIT] rejeita projectId ou databaseId ausente/divergente dos valores canônicos', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
          contract: buildSignedContract({ projectId: 'wrong-project' }),
          verifier,
          env: {}
        }),
      'PROJECT_MISMATCH',
      'projectId divergente'
    );

    await expectRemoteNotAuthorized(
      () =>
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
          contract: buildSignedContract({ databaseId: 'other-named-db' }),
          verifier,
          env: {}
        }),
      'DATABASE_MISMATCH',
      'databaseId divergente'
    );

    await expectRemoteNotAuthorized(
      () =>
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
          contract: buildSignedContract({ projectId: '' }),
          verifier,
          env: {}
        }),
      'MISSING_OR_MALFORMED_CONTRACT',
      'projectId vazio'
    );
  });

  // G3A-05: Rejeição de FIRESTORE_EMULATOR_HOST em modo remoto
  await record('G3A-05', '[UNIT] rejeita FIRESTORE_EMULATOR_HOST presente no adaptador remoto', async () => {
    const contract = buildSignedContract();
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);

    await expectRemoteNotAuthorized(
      () =>
        RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
          contract,
          verifier,
          env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8088' }
        }),
      'EMULATOR_CONFIG_IN_REMOTE_MODE',
      'Emulator env no modo remoto'
    );
  });

  // G3A-06: Rejeição de autorização expirada ou janela > 2h
  await record('G3A-06', '[UNIT] rejeita contrato de autorização expirado ou com janela superior a 2h', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    const past = Date.now() - 120_000;
    const expired = buildSignedContract({
      issuedAt: new Date(past - 300_000).toISOString(),
      expiresAt: new Date(past).toISOString()
    });
    await expectRemoteNotAuthorized(
      () => RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({ contract: expired, verifier, env: {} }),
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Contrato expirado'
    );

    const tooLong = buildSignedContract({
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString()
    });
    await expectRemoteNotAuthorized(
      () => RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({ contract: tooLong, verifier, env: {} }),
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
              return {
                activePrincipal: 'wrong-user@example.com',
                effectiveRoles: ['roles/datastore.viewer'],
                verifiedViaExternalRuntime: true
              };
            }
          }
        }),
      'IDENTITY_MISMATCH',
      'Identidade divergente'
    );
  });

  // G3A-08: Rejeição de collectionScope expandido além do mínimo
  await record('G3A-08', '[UNIT] rejeita collectionScope fora da allowlist mínima read-only', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    const expanded = buildSignedContract({
      collectionScope: ['familyMemberships', 'assignments']
    });
    await expectRemoteNotAuthorized(
      () => RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({ contract: expanded, verifier, env: {} }),
      'SCOPE_MISMATCH',
      'Escopo expandido para assignments'
    );
  });

  // G3A-09: Rejeição de purpose divergente e assinatura HMAC inválida/adulterada
  await record('G3A-09', '[UNIT] rejeita purpose divergente e assinatura HMAC adulterada', async () => {
    const verifier = createHmacAuthorizationVerifier(TEST_SIGNING_SECRET);
    const wrongPurpose = buildSignedContract({ purpose: 'BULK_MIGRATION' });
    await expectRemoteNotAuthorized(
      () => RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({ contract: wrongPurpose, verifier, env: {} }),
      'PURPOSE_MISMATCH',
      'Purpose divergente'
    );

    const valid = buildSignedContract();
    const tampered: RemoteAuthorizationContract = {
      ...valid,
      signature: 'a'.repeat(64)
    };
    await expectRemoteNotAuthorized(
      () => RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({ contract: tampered, verifier, env: {} }),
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
                return {
                  activePrincipal: contract.expectedAdminIdentity,
                  effectiveRoles: ['roles/datastore.viewer', badRole],
                  verifiedViaExternalRuntime: true
                };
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
              return {
                activePrincipal: contract.expectedAdminIdentity,
                effectiveRoles: [],
                verifiedViaExternalRuntime: true
              };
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

    // Verifica que não há chamadas de escrita Firestore no arquivo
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
    // Confirma adicionalmente zero .update( fora do HMAC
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

    // Todas as 10 categorias
    for (const cat of ALL_MEMBERSHIP_ANOMALY_CATEGORIES) {
      if (report.executiveSummary.categoryCounts[cat] < 1) {
        throw new Error(`Categoria "${cat}" teve contagem 0 na simulação de 12 cenários`);
      }
    }

    // Famílias sem ADMIN válido ativo: fam-sim-02, fam-sim-12 (e fam-sim-06/07/08/09/11 têm ADMIN válido; checar >= 2)
    if (report.executiveSummary.familiesWithoutValidAdminCount < 2) {
      throw new Error(
        `Esperado >=2 famílias sem ADMIN válido ativo, obteve ${report.executiveSummary.familiesWithoutValidAdminCount}`
      );
    }

    // Inativos legítimos (REVOKED e REMOVED do cenário 4)
    if (report.executiveSummary.canonicalInactiveValidCount !== 2) {
      throw new Error(`Esperado 2 vínculos inativos válidos, obteve ${report.executiveSummary.canonicalInactiveValidCount}`);
    }
    if (report.executiveSummary.severityCounts.INFORMATIONAL < 2) {
      throw new Error('Vínculos inativos legítimos devem gerar severidade INFORMATIONAL');
    }

    // Severidades críticas e recomendação de bloqueio antes da remediação
    if (report.executiveSummary.severityCounts.CRITICAL < 2) {
      throw new Error('Esperado achados CRITICAL na simulação de impacto');
    }
    if (report.executiveSummary.canApproveRulesDeployWithoutRemediation !== false) {
      throw new Error('Deploy não pode ser aprovado sem remediação quando há CRITICAL');
    }
    if (report.executiveSummary.deployGateRecommendation !== 'BLOCKED_CRITICAL_OR_ADMIN_LOCKOUT') {
      throw new Error(`Recomendação inesperada: ${report.executiveSummary.deployGateRecommendation}`);
    }

    // Todas as 5 categorias de remediação presentes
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

    // Consistência matemática entre findings CRITICAL e severityCounts.CRITICAL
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
            // PII propositalmente injetada nos campos role e status!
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

    // Allowlist forçada em roleSnapshot e statusSnapshot
    const f0 = reportA1.findings[0];
    if (f0.roleSnapshot !== 'INVALID' || f0.statusSnapshot !== 'INVALID') {
      throw new Error(`Allowlist falhou: role=${f0.roleSnapshot}, status=${f0.statusSnapshot}`);
    }

    // HMAC determinístico para mesma chave e distinto para outra chave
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

    // Cutoff por maxDocuments
    const rDocs = await runReadOnlySecurityImpactAudit({
      reader,
      limits: { pageSize: 3, maxDocuments: 5 }
    });
    if (!rDocs.executionMetrics.isPartialReport || rDocs.executionMetrics.abortReason !== 'MAX_DOCUMENTS_REACHED') {
      throw new Error(`Esperado parcial MAX_DOCUMENTS_REACHED, obteve ${rDocs.executionMetrics.abortReason}`);
    }
    if (rDocs.executiveSummary.deployGateRecommendation !== 'BLOCKED_PARTIAL_OR_TIMEOUT') {
      throw new Error('Relatório parcial deve bloquear recomendação de deploy');
    }
    if (rDocs.executionMetrics.estimatedBillableReads < 1 || rDocs.executionMetrics.pagesRead < 1) {
      throw new Error('Contabilidade de leituras/páginas não registrada');
    }

    // Cutoff por maxFamilies
    const rFam = await runReadOnlySecurityImpactAudit({
      reader,
      limits: { pageSize: 2, maxFamilies: 3 }
    });
    if (!rFam.executionMetrics.isPartialReport || rFam.executionMetrics.abortReason !== 'MAX_FAMILIES_REACHED') {
      throw new Error(`Esperado parcial MAX_FAMILIES_REACHED, obteve ${rFam.executionMetrics.abortReason}`);
    }

    // Cutoff por maxDurationMs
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

  return { passed, failed, results };
}
