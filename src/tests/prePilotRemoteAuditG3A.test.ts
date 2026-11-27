/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-A (BLOCO J — EMULADOR REAL)
 * Suíte real de validação da arquitetura read-only de auditoria e paridade com Security Rules
 * contra Firebase Auth + Firestore Emulator (127.0.0.1:9099 / 127.0.0.1:8088).
 */

import { initializeApp, deleteApp, FirebaseApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInAnonymously } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, getDoc, updateDoc } from 'firebase/firestore';
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from 'firebase-admin/app';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { REQUIRED_NAMED_DATABASE_ID } from '../infrastructure/firebase/FirestoreTransactionalAdapter';
import {
  passesStrictAdminMembershipRules,
  passesStrictMembershipRules
} from '../../functions/src/services/membershipAuditTool';
import {
  ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE,
  CANONICAL_PROJECT_ID,
  DEFAULT_AUDIT_MAX_CONCURRENCY,
  EXPECTED_REMOTE_AUDIT_PURPOSE,
  EmulatorReadOnlyAuditReader,
  RemoteExecutionNotAuthorizedError,
  RemoteReadOnlyMembershipAuditAdapter,
  createHmacAuthorizationProofSignature,
  createHmacAuthorizationVerifier,
  runReadOnlySecurityImpactAudit,
  validateRemoteAuthorizationContract
} from '../../functions/src/services/membershipReadOnlyAuditArchitecture';

export interface PrePilotG3AScenarioResult {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED';
  category: 'RULES_PARITY' | 'EMULATOR_PAGINATION' | 'LIMITS_PARTIAL' | 'FAIL_CLOSED';
  details?: string;
}

const EMULATOR_HOST = '127.0.0.1';
const FIRESTORE_PORT = 8088;
const AUTH_PORT = 9099;
const PROJECT_ID = 'demo-no-project';

async function isEmulatorReachable(): Promise<{ firestore: boolean; auth: boolean }> {
  let firestoreOk = false;
  let authOk = false;
  try {
    const res = await fetch(`http://${EMULATOR_HOST}:${FIRESTORE_PORT}/`);
    const txt = await res.text();
    firestoreOk = res.ok && (txt.includes('Ok') || txt.includes('firestore'));
  } catch {
    firestoreOk = false;
  }
  try {
    const res = await fetch(`http://${EMULATOR_HOST}:${AUTH_PORT}/`);
    authOk = res.status < 500;
  } catch {
    authOk = false;
  }
  return { firestore: firestoreOk, auth: authOk };
}

function isPermissionDeniedError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  const code = String(e?.code || '').toLowerCase();
  const msg = String(e?.message || '').toLowerCase();
  return (
    code.includes('permission-denied') ||
    code.includes('permission_denied') ||
    msg.includes('permission_denied') ||
    msg.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions')
  );
}

export async function runPrePilotRemoteAuditG3AEmulatorTests(): Promise<{
  status: 'EXECUTED' | 'BLOCKED';
  summary: string;
  scenarios: PrePilotG3AScenarioResult[];
}> {
  process.env.FIRESTORE_EMULATOR_HOST = `${EMULATOR_HOST}:${FIRESTORE_PORT}`;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = `${EMULATOR_HOST}:${AUTH_PORT}`;

  const reachable = await isEmulatorReachable();
  if (!reachable.firestore || !reachable.auth) {
    return {
      status: 'BLOCKED',
      summary: `Firebase Emulator indisponível (firestore=${reachable.firestore}, auth=${reachable.auth}).`,
      scenarios: []
    };
  }

  const adminApp = initializeAdminApp({ projectId: PROJECT_ID }, `g3a-admin-${Date.now()}`);
  const adminDb = getAdminFirestore(adminApp, REQUIRED_NAMED_DATABASE_ID);
  const ephemeralApps: FirebaseApp[] = [];
  const scenarios: PrePilotG3AScenarioResult[] = [];

  async function spawnClient(label: string) {
    const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake-g3a-key' }, `g3a-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
    ephemeralApps.push(app);
    const auth = getAuth(app);
    connectAuthEmulator(auth, `http://${EMULATOR_HOST}:${AUTH_PORT}`, { disableWarnings: true });
    const cred = await signInAnonymously(auth);
    const db = getFirestore(app, REQUIRED_NAMED_DATABASE_ID);
    connectFirestoreEmulator(db, EMULATOR_HOST, FIRESTORE_PORT);
    return { app, db, uid: cred.user.uid };
  }

  async function runScenario(
    id: string,
    name: string,
    category: PrePilotG3AScenarioResult['category'],
    fn: () => Promise<string>
  ) {
    try {
      const details = await fn();
      scenarios.push({ id, name, category, status: 'PASS', details });
    } catch (err: any) {
      scenarios.push({
        id,
        name,
        category,
        status: 'FAIL',
        details: err?.message || String(err)
      });
    }
  }

  try {
    // -------------------------------------------------------------------------
    // G3A-EMU-01 (G3A-16 Real): Paridade exata entre classificador local e Security Rules reais no Emulator
    // -------------------------------------------------------------------------
    await runScenario(
      'G3A-EMU-01',
      '[EMULATOR] Paridade 100% entre passesStrictMembershipRules/Admin e Security Rules reais (inclusive espaços extras)',
      'RULES_PARITY',
      async () => {
        const prefix = `g3a_par_${Date.now()}`;
        const testCases: Array<{
          label: string;
          buildDoc: (famId: string, uid: string) => { docId: string; data: Record<string, unknown> };
        }> = [
          {
            label: 'canonical_admin',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'ADMIN', status: 'ACTIVE' }
            })
          },
          {
            label: 'canonical_member_active_true',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'MEMBER', status: 'ACTIVE', active: true }
            })
          },
          {
            label: 'status_trailing_space',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'ADMIN', status: 'ACTIVE ' }
            })
          },
          {
            label: 'family_id_leading_space',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: ` ${famId}`, userId: uid, role: 'ADMIN', status: 'ACTIVE' }
            })
          },
          {
            label: 'active_false',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'ADMIN', status: 'ACTIVE', active: false }
            })
          },
          {
            label: 'pending_admin',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'ADMIN', status: 'PENDING' }
            })
          },
          {
            label: 'revoked_member',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'MEMBER', status: 'REVOKED' }
            })
          },
          {
            label: 'missing_status',
            buildDoc: (famId, uid) => ({
              docId: `${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'MEMBER' }
            })
          },
          {
            label: 'incompatible_doc_id',
            buildDoc: (famId, uid) => ({
              docId: `legacy_${famId}_${uid}`,
              data: { familyId: famId, userId: uid, role: 'ADMIN', status: 'ACTIVE' }
            })
          }
        ];

        for (let i = 0; i < testCases.length; i++) {
          const tc = testCases[i];
          const famId = `${prefix}_fam_${i}`;
          const client = await spawnClient(`par-${i}`);
          await adminDb.collection('families').doc(famId).set({
            id: famId,
            name: `Casa ${tc.label}`,
            ownerUserId: client.uid
          });
          const built = tc.buildDoc(famId, client.uid);
          await adminDb.collection('familyMemberships').doc(built.docId).set(built.data);

          const expectedMemberAllow = passesStrictMembershipRules(built.docId, built.data);
          const expectedAdminAllow = passesStrictAdminMembershipRules(built.docId, built.data);

          let actualMemberAllow = false;
          try {
            const snap = await getDoc(doc(client.db, 'families', famId));
            actualMemberAllow = snap.exists();
          } catch (err) {
            if (!isPermissionDeniedError(err)) throw err;
            actualMemberAllow = false;
          }

          let actualAdminAllow = false;
          try {
            await updateDoc(doc(client.db, 'families', famId), { name: `Updated ${tc.label}` });
            actualAdminAllow = true;
          } catch (err) {
            if (!isPermissionDeniedError(err)) throw err;
            actualAdminAllow = false;
          }

          if (actualMemberAllow !== expectedMemberAllow) {
            throw new Error(
              `Divergência de paridade MEMBER no caso "${tc.label}": rules=${actualMemberAllow}, auditor=${expectedMemberAllow}`
            );
          }
          if (actualAdminAllow !== expectedAdminAllow) {
            throw new Error(
              `Divergência de paridade ADMIN no caso "${tc.label}": rules=${actualAdminAllow}, auditor=${expectedAdminAllow}`
            );
          }
        }

        return `9 casos testados contra Security Rules reais do Emulator com 100% de paridade.`;
      }
    );

    // -------------------------------------------------------------------------
    // G3A-EMU-02 (G3A-20 Real): Paginação determinística no Emulator sem duplicatas, sem PII e zero escritas
    // -------------------------------------------------------------------------
    await runScenario(
      'G3A-EMU-02',
      '[EMULATOR] Paginação multi-página (pageSize=2) lê todas as famílias/vínculos/membros sem duplicação, sem PII e com 0 escritas',
      'EMULATOR_PAGINATION',
      async () => {
        const ts = Date.now();
        const seededFams = [`fam_g3a_p_${ts}_a`, `fam_g3a_p_${ts}_b`, `fam_g3a_p_${ts}_c`];

        for (let i = 0; i < seededFams.length; i++) {
          const famId = seededFams[i];
          const uid = `uid_g3a_p_${ts}_${i}`;
          await adminDb.collection('families').doc(famId).set({
            id: famId,
            name: `Família Sigilosa P${i}`,
            ownerUserId: uid
          });
          await adminDb.collection('families').doc(famId).collection('members').doc(`mbr_${i}`).set({
            id: `mbr_${i}`,
            userId: uid,
            name: `Nome Secreto ${i}`,
            email: `sigilo${i}@example.com`,
            role: i === 2 ? 'MEMBER' : 'ADMIN',
            active: true
          });
          await adminDb.collection('familyMemberships').doc(`${famId}_${uid}`).set({
            familyId: famId,
            userId: uid,
            memberId: `mbr_${i}`,
            displayName: `Nome Secreto ${i}`,
            role: i === 2 ? 'MEMBER' : 'ADMIN',
            status: 'ACTIVE'
          });
        }

        const reader = new EmulatorReadOnlyAuditReader({
          firestoreDb: adminDb as any,
          projectId: PROJECT_ID,
          databaseId: REQUIRED_NAMED_DATABASE_ID,
          expectedProjectId: PROJECT_ID,
          expectedDatabaseId: REQUIRED_NAMED_DATABASE_ID
        });

        const secret = 'g3a-emulator-hmac-secret-32bytes-01';
        const report = await runReadOnlySecurityImpactAudit({
          reader,
          limits: { pageSize: 2, maxDocuments: 5000, maxFamilies: 1000, maxConcurrency: 2 },
          hmacSecret: secret
        });

        if (report.mode !== 'emulator' || !report.readOnlyVerified) {
          throw new Error('Relatório inválido para modo emulator');
        }
        if (report.executionMetrics.isPartialReport) {
          throw new Error(`Varredura completa marcada indevidamente como parcial: ${report.executionMetrics.abortReason}`);
        }
        if (report.executionMetrics.pagesRead < 4) {
          throw new Error(`Esperado >=4 páginas com pageSize=2, obteve ${report.executionMetrics.pagesRead}`);
        }
        if (report.executiveSummary.familiesWithoutValidAdminCount < 1) {
          throw new Error('Deveria detectar família sem ADMIN ativo válido semeada no Emulator');
        }

        // Garante zero duplicidade de familyImpacts
        const famHashes = report.familyImpacts.map(f => f.familyRefHash);
        if (new Set(famHashes).size !== famHashes.length) {
          throw new Error('Paginação gerou familyImpacts duplicados!');
        }

        // Garante zero PII / IDs brutos
        const serialized = JSON.stringify(report);
        for (const sensitive of [...seededFams, `Nome Secreto 0`, `sigilo1@example.com`, `Família Sigilosa P2`, secret]) {
          if (serialized.includes(sensitive)) {
            throw new Error(`Vazamento de dado sensível no relatório do Emulator: ${sensitive}`);
          }
        }

        // Garante zero mutação nos docs semeados
        const checkSnap = await adminDb.collection('families').doc(seededFams[2]).get();
        if (checkSnap.data()?.name !== 'Família Sigilosa P2') {
          throw new Error('Documento no Emulator foi alterado após auditoria read-only');
        }

        return `Paginação multi-página no Emulator executada (${report.executionMetrics.pagesRead} páginas, ${report.executionMetrics.documentsReadCount} docs, 0 duplicatas, 0 PII).`;
      }
    );

    // -------------------------------------------------------------------------
    // G3A-EMU-03 (G3A-21 Real): Truncamento por maxDocuments no Emulator marca isPartialReport e bloqueia deploy
    // -------------------------------------------------------------------------
    await runScenario(
      'G3A-EMU-03',
      '[EMULATOR] Limite maxDocuments interrompe leitura com segurança, marca isPartialReport=true e bloqueia deploy',
      'LIMITS_PARTIAL',
      async () => {
        const reader = new EmulatorReadOnlyAuditReader({
          firestoreDb: adminDb as any,
          projectId: PROJECT_ID,
          databaseId: REQUIRED_NAMED_DATABASE_ID
        });
        const report = await runReadOnlySecurityImpactAudit({
          reader,
          limits: { pageSize: 2, maxDocuments: 3 }
        });

        if (!report.executionMetrics.isPartialReport) {
          throw new Error('Relatório deveria estar marcado como isPartialReport=true');
        }
        if (report.executionMetrics.abortReason !== 'MAX_DOCUMENTS_REACHED') {
          throw new Error(`Esperado MAX_DOCUMENTS_REACHED, obteve ${report.executionMetrics.abortReason}`);
        }
        if (report.executiveSummary.deployGateRecommendation !== 'BLOCKED_PARTIAL_OR_TIMEOUT') {
          throw new Error('Relatório parcial deve bloquear recomendação de deploy');
        }
        if (report.executiveSummary.canApproveRulesDeployWithoutRemediation !== false) {
          throw new Error('canApproveRulesDeployWithoutRemediation deve ser false em relatório parcial');
        }

        return `Corte seguro por maxDocuments=3 no Emulator -> isPartialReport=true, deploy bloqueado.`;
      }
    );

    // -------------------------------------------------------------------------
    // G3A-EMU-04 (G3A-22 Real): Truncamento por maxFamilies no Emulator marca isPartialReport
    // -------------------------------------------------------------------------
    await runScenario(
      'G3A-EMU-04',
      '[EMULATOR] Limite maxFamilies interrompe varredura no Emulator e marca isPartialReport=true',
      'LIMITS_PARTIAL',
      async () => {
        const reader = new EmulatorReadOnlyAuditReader({
          firestoreDb: adminDb as any,
          projectId: PROJECT_ID,
          databaseId: REQUIRED_NAMED_DATABASE_ID
        });
        const report = await runReadOnlySecurityImpactAudit({
          reader,
          limits: { pageSize: 1, maxFamilies: 2 }
        });

        if (!report.executionMetrics.isPartialReport || report.executionMetrics.abortReason !== 'MAX_FAMILIES_REACHED') {
          throw new Error(`Esperado parcial MAX_FAMILIES_REACHED, obteve ${report.executionMetrics.abortReason}`);
        }
        return `Corte seguro por maxFamilies=2 no Emulator -> isPartialReport=true (${report.executionMetrics.abortReason}).`;
      }
    );

    // -------------------------------------------------------------------------
    // G3A-EMU-05 (Bloco A + G3A-05 Real): Adaptador remoto bloqueado na entrada com 0 chamadas externas e validador rejeitando emulador
    // -------------------------------------------------------------------------
    await runScenario(
      'G3A-EMU-05',
      '[EMULATOR][HF1] Adaptador remoto falha na entrada (GATE_G3A_REMOTE_DISABLED, 0 chamadas) e validador rejeita FIRESTORE_EMULATOR_HOST',
      'FAIL_CLOSED',
      async () => {
        const secret = 'g3a-emu-contract-secret-32bytes-01';
        const now = Date.now();
        const unsigned = {
          authorizationId: 'auth-emu-05',
          projectId: CANONICAL_PROJECT_ID,
          databaseId: REQUIRED_NAMED_DATABASE_ID,
          purpose: EXPECTED_REMOTE_AUDIT_PURPOSE,
          collectionScope: [...ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE],
          issuerIdentity: 'security-approver@casajunto.internal',
          expectedAdminIdentity: 'casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com',
          issuedAt: new Date(now - 10_000).toISOString(),
          expiresAt: new Date(now + 600_000).toISOString(),
          executionId: `exec-emu-05-${now}`,
          codeVersion: 'g3a-commit'
        } as const;
        const contract = {
          ...unsigned,
          signatureAlgorithm: 'HMAC-SHA256' as const,
          signature: createHmacAuthorizationProofSignature(
            { ...unsigned, signatureAlgorithm: 'HMAC-SHA256' },
            secret
          )
        };
        const baseVerifier = createHmacAuthorizationVerifier(secret);

        let blockedWithEmuEnvValidator = false;
        try {
          await validateRemoteAuthorizationContract({
            contract,
            verifier: baseVerifier,
            env: { FIRESTORE_EMULATOR_HOST: `${EMULATOR_HOST}:${FIRESTORE_PORT}` }
          });
        } catch (err) {
          if (err instanceof RemoteExecutionNotAuthorizedError && err.reasonCode === 'EMULATOR_CONFIG_IN_REMOTE_MODE') {
            blockedWithEmuEnvValidator = true;
          }
        }
        if (!blockedWithEmuEnvValidator) {
          throw new Error('Validador de contrato deveria rejeitar FIRESTORE_EMULATOR_HOST presente');
        }

        let spyCalls = 0;
        const spyVerifier = {
          verifySignature(c: typeof contract) {
            spyCalls++;
            return baseVerifier.verifySignature(c);
          }
        };

        for (const testEnv of [
          { FIRESTORE_EMULATOR_HOST: `${EMULATOR_HOST}:${FIRESTORE_PORT}` },
          {}
        ]) {
          let blockedGate = false;
          try {
            await RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
              contract,
              verifier: spyVerifier,
              env: testEnv,
              onCredentialLoadAttempted: () => {
                spyCalls++;
              },
              onClientInitAttempted: () => {
                spyCalls++;
              },
              onNetworkCallAttempted: () => {
                spyCalls++;
              }
            });
          } catch (err) {
            if (err instanceof RemoteExecutionNotAuthorizedError && err.reasonCode === 'GATE_G3A_REMOTE_DISABLED') {
              blockedGate = true;
            }
          }
          if (!blockedGate) {
            throw new Error('Adaptador remoto deveria falhar imediatamente com GATE_G3A_REMOTE_DISABLED');
          }
        }

        if (spyCalls !== 0) {
          throw new Error(`Adaptador remoto realizou ${spyCalls} chamada(s) indevida(s) antes do bloqueio do gate!`);
        }

        return 'Adaptador remoto 100% bloqueado na entrada (0 chamadas externas) e validador rejeitou modo emulador.';
      }
    );

    // -------------------------------------------------------------------------
    // G3A-EMU-06 (G3-A-HF1 Bloco C Real): Default maxConcurrency=1, métricas congeladas e zero estouro sob concorrência no Emulator
    // -------------------------------------------------------------------------
    await runScenario(
      'G3A-EMU-06',
      '[EMULATOR][HF1] Default maxConcurrency=1, métricas congeladas e concorrência controlada sem estouro de maxDocuments no Emulator',
      'LIMITS_PARTIAL',
      async () => {
        const reader = new EmulatorReadOnlyAuditReader({
          firestoreDb: adminDb as any,
          projectId: PROJECT_ID,
          databaseId: REQUIRED_NAMED_DATABASE_ID
        });

        const defaultReport = await runReadOnlySecurityImpactAudit({
          reader,
          limits: { pageSize: 20 }
        });
        if (
          defaultReport.executionMetrics.limitsApplied.maxConcurrency !== DEFAULT_AUDIT_MAX_CONCURRENCY ||
          defaultReport.executionMetrics.limitsApplied.maxConcurrency !== 1
        ) {
          throw new Error(
            `Esperado maxConcurrency padrão = 1 no Emulator, obteve ${defaultReport.executionMetrics.limitsApplied.maxConcurrency}`
          );
        }
        if (!Object.isFrozen(defaultReport.executionMetrics)) {
          throw new Error('executionMetrics deve ser congelada (Object.freeze) após conclusão');
        }
        if (!defaultReport.executionMetrics.billableReadsEstimationCaveat) {
          throw new Error('billableReadsEstimationCaveat deve explicitar que estimativa não é faturamento oficial');
        }

        const concurrentCapped = await runReadOnlySecurityImpactAudit({
          reader,
          limits: { pageSize: 2, maxDocuments: 5, maxConcurrency: 3 }
        });
        if (concurrentCapped.executionMetrics.documentsReadCount > 5) {
          throw new Error(
            `Estouro de maxDocuments=5 sob concorrência=3 no Emulator: leu ${concurrentCapped.executionMetrics.documentsReadCount}`
          );
        }

        return `Emulator validou maxConcurrency=${defaultReport.executionMetrics.limitsApplied.maxConcurrency}, métricas congeladas e corte atômico <=5 (${concurrentCapped.executionMetrics.documentsReadCount} docs).`;
      }
    );
  } finally {
    for (const a of ephemeralApps) {
      await deleteApp(a).catch(() => {});
    }
    await deleteAdminApp(adminApp).catch(() => {});
  }

  const passCount = scenarios.filter(s => s.status === 'PASS').length;
  return {
    status: 'EXECUTED',
    summary: `${passCount} de ${scenarios.length} cenários de Emulator Real Pre-Pilot G3-A APROVADOS.`,
    scenarios
  };
}
