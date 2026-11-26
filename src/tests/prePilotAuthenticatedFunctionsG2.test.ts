/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G2 (BLOCO F)
 * Suíte Real de Integração Autenticada com Cloud Functions + Auth + Firestore Emulators.
 *
 * REGRAS DA EXECUÇÃO:
 * - Exercita o transporte HTTP Callable REAL no Firebase Functions Emulator (127.0.0.1:5001),
 *   Firebase Auth Emulator (127.0.0.1:9099) e Firebase Firestore Emulator (127.0.0.1:8088)
 *   no banco nomeado canônico ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c.
 * - NUNCA marca cenário não executado/BLOCKED como PASS.
 * - NÃO acessa Firestore remoto nem dados reais.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { initializeApp, deleteApp, type FirebaseApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInAnonymously } from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  deleteDoc
} from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from 'firebase-admin/app';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { REQUIRED_NAMED_DATABASE_ID } from '../infrastructure/firebase/FirestoreTransactionalAdapter';
import { RoutineConsistencyChecker } from '../domain/routine/routineConsistencyChecker';
import {
  createRoutineConsistencyFunctionsExecutors,
  RoutineConsistencyTransportError,
  RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
  RECONCILE_FAMILY_ROUTINES_FN
} from '../infrastructure/firebase/RoutineConsistencyFunctionsAdapter';
import { SuspensionReleaseService } from '../../functions/src/services/suspensionReleaseService';

export interface PrePilotG2ScenarioResult {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED';
  category:
    | 'AUTH'
    | 'RBAC'
    | 'INPUT_VALIDATION'
    | 'CONCURRENCY'
    | 'AUDIT'
    | 'RECONCILIATION'
    | 'FAIL_CLOSED'
    | 'ISOLATION'
    | 'BUNDLE_SECURITY';
  details?: string;
}

const EMULATOR_HOST = '127.0.0.1';
const FIRESTORE_PORT = 8088;
const AUTH_PORT = 9099;
const FUNCTIONS_PORT = 5001;
const FUNCTIONS_REGION = 'us-central1';
const PROJECT_ID = 'demo-no-project';

function callableEndpointUrl(fnName: string, port = FUNCTIONS_PORT): string {
  return `http://${EMULATOR_HOST}:${port}/${PROJECT_ID}/${FUNCTIONS_REGION}/${fnName}`;
}

async function checkEmulatorsReachable(): Promise<{
  firestore: boolean;
  auth: boolean;
  functions: boolean;
  diagnostic: string;
}> {
  let firestoreOk = false;
  let authOk = false;
  let functionsOk = false;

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

  try {
    const res = await fetch(callableEndpointUrl(RELEASE_FAMILY_ROUTINE_SUSPENSION_FN), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: {} })
    });
    // Emulator ativo e function carregada devolve 401 (UNAUTHENTICATED) ou 400 (nunca 404/connection refused)
    functionsOk = res.status === 401 || res.status === 400 || res.status === 403;
  } catch {
    functionsOk = false;
  }

  const diagnostic = `Firestore=${firestoreOk ? 'UP' : 'DOWN'}(${FIRESTORE_PORT}), Auth=${authOk ? 'UP' : 'DOWN'}(${AUTH_PORT}), Functions=${functionsOk ? 'UP' : 'DOWN'}(${FUNCTIONS_PORT})`;
  return { firestore: firestoreOk, auth: authOk, functions: functionsOk, diagnostic };
}

async function createEphemeralCallableSession(
  label: string,
  options?: { functionsPort?: number }
) {
  const appName = `g2-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake-g2-key' }, appName);
  const auth = getAuth(app);
  connectAuthEmulator(auth, `http://${EMULATOR_HOST}:${AUTH_PORT}`, { disableWarnings: true });
  const cred = await signInAnonymously(auth);
  const db = getFirestore(app, REQUIRED_NAMED_DATABASE_ID);
  connectFirestoreEmulator(db, EMULATOR_HOST, FIRESTORE_PORT);
  const fnClient = getFunctions(app, FUNCTIONS_REGION);
  connectFunctionsEmulator(fnClient, EMULATOR_HOST, options?.functionsPort ?? FUNCTIONS_PORT);
  const idToken = await cred.user.getIdToken();
  const executors = createRoutineConsistencyFunctionsExecutors({ auth, functions: fnClient });
  return { app, auth, db, fnClient, uid: cred.user.uid, idToken, executors };
}

async function rawCallablePost(
  fnName: string,
  data: unknown,
  authHeader?: string
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (authHeader !== undefined) {
    headers['Authorization'] = authHeader;
  }
  const res = await fetch(callableEndpointUrl(fnName), {
    method: 'POST',
    headers,
    body: JSON.stringify({ data })
  });
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

function buildExpiredEmulatorToken(validToken: string): string {
  const parts = validToken.split('.');
  const header = parts[0];
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const expiredAtSec = Math.floor(Date.now() / 1000) - 3600;
  payload.exp = expiredAtSec;
  payload.iat = expiredAtSec - 3600;
  const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${encodedPayload}.`;
}

export async function runPrePilotAuthenticatedFunctionsG2Tests(): Promise<{
  status: 'EXECUTED' | 'BLOCKED';
  summary: string;
  scenarios: PrePilotG2ScenarioResult[];
}> {
  process.env.FIRESTORE_EMULATOR_HOST = `${EMULATOR_HOST}:${FIRESTORE_PORT}`;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = `${EMULATOR_HOST}:${AUTH_PORT}`;

  const reachability = await checkEmulatorsReachable();
  if (!reachability.firestore || !reachability.auth || !reachability.functions) {
    return {
      status: 'BLOCKED',
      summary: `Emuladores necessários indisponíveis para suíte G2: ${reachability.diagnostic}`,
      scenarios: []
    };
  }

  const adminAppName = `g2-admin-${Date.now()}`;
  const adminApp = initializeAdminApp({ projectId: PROJECT_ID }, adminAppName);
  const adminDb = getAdminFirestore(adminApp, REQUIRED_NAMED_DATABASE_ID);

  const scenarios: PrePilotG2ScenarioResult[] = [];
  const tempApps: FirebaseApp[] = [];

  async function runScenario(
    id: string,
    name: string,
    category: PrePilotG2ScenarioResult['category'],
    fn: () => Promise<string | void>
  ) {
    try {
      const details = await fn();
      scenarios.push({ id, name, category, status: 'PASS', details: details || 'OK' });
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
    // G2-01: ADMIN ACTIVE executa reconciliação e liberação reais via Cloud Functions
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-01',
      'ADMIN ACTIVE executa reconciliação e liberação reais via Cloud Functions Callable no emulador',
      'RBAC',
      async () => {
        const s = await createEphemeralCallableSession('g2-01-admin');
        tempApps.push(s.app);
        const famId = `fam_g2_01_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        // Seed estado inconsistente para exigir reconciliação antes da liberação
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_01').set({
          id: 'ft_01',
          taskMasterId: 'tm_01',
          roomId: 'sala',
          active: true
        });

        const preRecState = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        const recRes = await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
          s.db,
          famId,
          {
            indexesToCreateOrUpdate: [
              {
                taskMasterId: 'tm_01',
                roomId: 'sala',
                canonicalRoutineId: 'ft_01',
                status: 'ACTIVE',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                lastOperationId: 'op_g2_01'
              }
            ]
          },
          {
            expectedConsistencyVersion: preRecState.consistencyVersion,
            expectedAuditStateHash: preRecState.auditStateHash,
            serverReconciliationExecutor: s.executors.reconciliationExecutor
          }
        );

        const relRes = await RoutineConsistencyChecker.executeSuspensionRelease(
          s.db,
          famId,
          s.uid,
          { serverReleaseExecutor: s.executors.releaseExecutor }
        );

        const famSnap = await adminDb.collection('families').doc(famId).get();
        const auditSnap = await adminDb
          .collection('families')
          .doc(famId)
          .collection('routineReleaseAudits')
          .doc(relRes.auditId)
          .get();

        if (recRes.reconciledCount !== 1 || recRes.newConsistencyVersion !== 2) {
          throw new Error(`Versão pós-reconciliação inesperada: ${JSON.stringify(recRes)}`);
        }
        if (!relRes.success || famSnap.data()?.routineSuspended !== false || famSnap.data()?.consistencyVersion !== 3) {
          throw new Error(`Estado final pós-liberação inválido: ${JSON.stringify(famSnap.data())}`);
        }
        if (auditSnap.data()?.status !== 'AUDIT_PASSED' || auditSnap.data()?.serverVerified !== true || auditSnap.data()?.performedBy !== s.uid) {
          throw new Error(`Documento de auditoria divergente: ${JSON.stringify(auditSnap.data())}`);
        }

        return 'Reconciliação (v1->v2) e Liberação (v2->v3, AUDIT_PASSED serverVerified) via HTTPS Callable reais';
      }
    );

    // -------------------------------------------------------------------------
    // G2-02: MEMBER tentando liberação e reconciliação via Cloud Functions -> PERMISSION_DENIED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-02',
      'MEMBER tentando liberação e reconciliação via Cloud Functions recebe PERMISSION_DENIED',
      'RBAC',
      async () => {
        const s = await createEphemeralCallableSession('g2-02-member');
        tempApps.push(s.app);
        const famId = `fam_g2_02_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: 'real_admin_owner',
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'MEMBER',
          status: 'ACTIVE',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('routineIndex').doc('tm_orph___sala').set({
          taskMasterId: 'tm_orph',
          roomId: 'sala',
          canonicalRoutineId: 'missing',
          status: 'ACTIVE',
          lastOperationId: 'op_02'
        });

        let recErrCode = '';
        try {
          const preRec2 = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            { indexesToArchive: ['tm_orph___sala'] },
            {
              expectedConsistencyVersion: preRec2.consistencyVersion,
              expectedAuditStateHash: preRec2.auditStateHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch (e: any) {
          recErrCode = e?.code || '';
        }

        let relErrCode = '';
        try {
          await s.executors.releaseExecutor({
            familyId: famId,
            performedByUid: s.uid,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], []),
            preflightAudit: {
              isConsistent: true,
              canSafelyResumeOrRollback: true,
              discrepancies: [],
              stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 }
            }
          });
        } catch (e: any) {
          relErrCode = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (recErrCode !== 'PERMISSION_DENIED' || relErrCode !== 'PERMISSION_DENIED' || famSnap.data()?.routineSuspended !== true) {
          throw new Error(`MEMBER não foi bloqueado corretamente: rec=${recErrCode}, rel=${relErrCode}`);
        }
        return 'MEMBER rejeitado com PERMISSION_DENIED em ambas as Cloud Functions';
      }
    );

    // -------------------------------------------------------------------------
    // G2-03: ADMIN PENDING -> PERMISSION_DENIED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-03',
      'ADMIN PENDING tentando liberação e reconciliação recebe PERMISSION_DENIED',
      'RBAC',
      async () => {
        const s = await createEphemeralCallableSession('g2-03-pending');
        tempApps.push(s.app);
        const famId = `fam_g2_03_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'PENDING',
          active: true
        });

        let code = '';
        try {
          await s.executors.releaseExecutor({
            familyId: famId,
            performedByUid: s.uid,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], []),
            preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
          });
        } catch (e: any) {
          code = e?.code || '';
        }
        if (code !== 'PERMISSION_DENIED') {
          throw new Error(`ADMIN PENDING deveria retornar PERMISSION_DENIED, obteve '${code}'`);
        }
        return 'ADMIN PENDING bloqueado (PERMISSION_DENIED)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-04: ADMIN REVOKED / REMOVED -> PERMISSION_DENIED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-04',
      'ADMIN REVOKED e REMOVED tentando liberação recebem PERMISSION_DENIED',
      'RBAC',
      async () => {
        for (const st of ['REVOKED', 'REMOVED'] as const) {
          const s = await createEphemeralCallableSession(`g2-04-${st.toLowerCase()}`);
          tempApps.push(s.app);
          const famId = `fam_g2_04_${st}_${Date.now()}`;

          await adminDb.collection('families').doc(famId).set({
            ownerUserId: s.uid,
            routineSuspended: true,
            consistencyVersion: 1
          });
          await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
            familyId: famId,
            userId: s.uid,
            memberId: s.uid,
            role: 'ADMIN',
            status: st,
            active: true
          });

          let code = '';
          try {
            await s.executors.releaseExecutor({
              familyId: famId,
              performedByUid: s.uid,
              expectedConsistencyVersion: 1,
              expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], []),
              preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
            });
          } catch (e: any) {
            code = e?.code || '';
          }
          if (code !== 'PERMISSION_DENIED') {
            throw new Error(`ADMIN ${st} deveria retornar PERMISSION_DENIED, obteve '${code}'`);
          }
        }
        return 'ADMIN REVOKED e REMOVED bloqueados (PERMISSION_DENIED)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-05: ADMIN com active=false -> PERMISSION_DENIED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-05',
      'ADMIN com active: false tentando liberação recebe PERMISSION_DENIED',
      'RBAC',
      async () => {
        const s = await createEphemeralCallableSession('g2-05-inactive');
        tempApps.push(s.app);
        const famId = `fam_g2_05_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: false
        });

        let code = '';
        try {
          await s.executors.releaseExecutor({
            familyId: famId,
            performedByUid: s.uid,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], []),
            preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
          });
        } catch (e: any) {
          code = e?.code || '';
        }
        if (code !== 'PERMISSION_DENIED') {
          throw new Error(`ADMIN active=false deveria retornar PERMISSION_DENIED, obteve '${code}'`);
        }
        return 'ADMIN active=false bloqueado (PERMISSION_DENIED)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-06: Membership com familyId ou userId divergente -> PERMISSION_DENIED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-06',
      'Membership com familyId ou userId divergente recebe PERMISSION_DENIED',
      'RBAC',
      async () => {
        const sA = await createEphemeralCallableSession('g2-06-a');
        const sB = await createEphemeralCallableSession('g2-06-b');
        tempApps.push(sA.app, sB.app);

        const famA = `fam_g2_06_a_${Date.now()}`;
        const famB = `fam_g2_06_b_${Date.now()}`;
        await adminDb.collection('families').doc(famA).set({ ownerUserId: sA.uid, routineSuspended: true, consistencyVersion: 1 });
        await adminDb.collection('families').doc(famB).set({ ownerUserId: sB.uid, routineSuspended: true, consistencyVersion: 1 });

        // Caso 1: familyId divergente dentro do doc de famA_sA
        await adminDb.collection('familyMemberships').doc(`${famA}_${sA.uid}`).set({
          familyId: 'other_family',
          userId: sA.uid,
          memberId: sA.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        // Caso 2: userId divergente dentro do doc de famB_sB
        await adminDb.collection('familyMemberships').doc(`${famB}_${sB.uid}`).set({
          familyId: famB,
          userId: 'other_uid',
          memberId: sB.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });

        for (const [sess, fid] of [[sA, famA], [sB, famB]] as const) {
          let code = '';
          try {
            await sess.executors.releaseExecutor({
              familyId: fid,
              performedByUid: sess.uid,
              expectedConsistencyVersion: 1,
              expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], []),
              preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
            });
          } catch (e: any) {
            code = e?.code || '';
          }
          if (code !== 'PERMISSION_DENIED') {
            throw new Error(`Divergência de identidade em ${fid} retornou '${code}' em vez de PERMISSION_DENIED`);
          }
        }
        return 'familyId divergente e userId divergente bloqueados (PERMISSION_DENIED)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-07: Token ausente -> UNAUTHENTICATED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-07',
      'Token ausente rejeitado via adaptador cliente e via HTTP POST direto no Callable (401 UNAUTHENTICATED)',
      'AUTH',
      async () => {
        const famId = `fam_g2_07_${Date.now()}`;
        const rawRes = await rawCallablePost(RELEASE_FAMILY_ROUTINE_SUSPENSION_FN, {
          familyId: famId,
          expectedConsistencyVersion: 1,
          expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], [])
        });
        if (rawRes.status !== 401 || rawRes.body?.error?.status !== 'UNAUTHENTICATED') {
          throw new Error(`HTTP sem token retornou status=${rawRes.status}, body=${JSON.stringify(rawRes.body)}`);
        }

        // Testar também adaptador frontend com sessão auth sem currentUser
        const unauthApp = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake' }, `g2-07-unauth-${Date.now()}`);
        tempApps.push(unauthApp);
        const unauthAuth = getAuth(unauthApp);
        connectAuthEmulator(unauthAuth, `http://${EMULATOR_HOST}:${AUTH_PORT}`, { disableWarnings: true });
        const unauthFn = getFunctions(unauthApp, FUNCTIONS_REGION);
        connectFunctionsEmulator(unauthFn, EMULATOR_HOST, FUNCTIONS_PORT);
        const unauthExec = createRoutineConsistencyFunctionsExecutors({ auth: unauthAuth, functions: unauthFn });

        let adapterCode = '';
        try {
          await unauthExec.releaseExecutor({
            familyId: famId,
            performedByUid: 'spoof',
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], []),
            preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
          });
        } catch (e: any) {
          adapterCode = e?.code || '';
        }
        if (adapterCode !== 'UNAUTHENTICATED') {
          throw new Error(`Adaptador sem sessão retornou '${adapterCode}' em vez de UNAUTHENTICATED`);
        }

        return 'HTTP 401 UNAUTHENTICATED e adaptador fail-closed UNAUTHENTICATED';
      }
    );

    // -------------------------------------------------------------------------
    // G2-08: Token inválido / malformado / usuário inexistente -> UNAUTHENTICATED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-08',
      'Token inválido/malformado/usuário inexistente rejeitado pelo servidor (401 UNAUTHENTICATED)',
      'AUTH',
      async () => {
        const famId = `fam_g2_08_${Date.now()}`;
        const fakeNonExistentJwt =
          Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url') +
          '.' +
          Buffer.from(
            JSON.stringify({
              sub: 'nonexistent_uid_attacker',
              user_id: 'nonexistent_uid_attacker',
              aud: PROJECT_ID,
              iss: `https://securetoken.google.com/${PROJECT_ID}`,
              exp: Math.floor(Date.now() / 1000) + 3600,
              iat: Math.floor(Date.now() / 1000)
            })
          ).toString('base64url') +
          '.';

        const invalidAuthHeaders = [
          'Bearer token-malformado-abc',
          'Basic dXNlcjpwYXNz',
          `Bearer ${fakeNonExistentJwt}`
        ];

        for (const authHeader of invalidAuthHeaders) {
          const res = await rawCallablePost(
            RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
            {
              familyId: famId,
              expectedConsistencyVersion: 1,
              expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], [])
            },
            authHeader
          );
          if (res.status !== 401 || res.body?.error?.status !== 'UNAUTHENTICATED') {
            throw new Error(`Header '${authHeader.slice(0, 20)}...' retornou status=${res.status}, body=${JSON.stringify(res.body)}`);
          }
        }
        return 'Tokens malformado, esquema Basic e UID inexistente rejeitados com 401 UNAUTHENTICATED';
      }
    );

    // -------------------------------------------------------------------------
    // G2-09: Token expirado -> UNAUTHENTICATED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-09',
      'Token expirado rejeitado no servidor mesmo pertencendo a um ADMIN ACTIVE real (401 UNAUTHENTICATED)',
      'AUTH',
      async () => {
        const s = await createEphemeralCallableSession('g2-09-exp');
        tempApps.push(s.app);
        const famId = `fam_g2_09_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });

        const expiredToken = buildExpiredEmulatorToken(s.idToken);
        const res = await rawCallablePost(
          RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
          {
            familyId: famId,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], [])
          },
          `Bearer ${expiredToken}`
        );
        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (res.status !== 401 || res.body?.error?.status !== 'UNAUTHENTICATED' || famSnap.data()?.routineSuspended !== true) {
          throw new Error(`Token expirado não foi rejeitado: status=${res.status}, body=${JSON.stringify(res.body)}`);
        }
        return 'Token expirado rejeitado com 401 UNAUTHENTICATED e suspensão preservada';
      }
    );

    // -------------------------------------------------------------------------
    // G2-10: Token válido de outra família -> PERMISSION_DENIED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-10',
      'Token válido de ADMIN ACTIVE da família B tentando operar na família A recebe PERMISSION_DENIED',
      'ISOLATION',
      async () => {
        const sB = await createEphemeralCallableSession('g2-10-other');
        tempApps.push(sB.app);
        const famA = `fam_g2_10_a_${Date.now()}`;
        const famB = `fam_g2_10_b_${Date.now()}`;

        await adminDb.collection('families').doc(famA).set({ ownerUserId: 'admin_a', routineSuspended: true, consistencyVersion: 1 });
        await adminDb.collection('families').doc(famB).set({ ownerUserId: sB.uid, routineSuspended: true, consistencyVersion: 1 });
        await adminDb.collection('familyMemberships').doc(`${famB}_${sB.uid}`).set({
          familyId: famB,
          userId: sB.uid,
          memberId: sB.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });

        let code = '';
        try {
          await sB.executors.releaseExecutor({
            familyId: famA,
            performedByUid: sB.uid,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: SuspensionReleaseService.computeAuditStateHash([], [], []),
            preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
          });
        } catch (e: any) {
          code = e?.code || '';
        }
        const famASnap = await adminDb.collection('families').doc(famA).get();
        if (code !== 'PERMISSION_DENIED' || famASnap.data()?.routineSuspended !== true) {
          throw new Error(`Cross-tenant deveria falhar com PERMISSION_DENIED, obteve '${code}'`);
        }
        return 'Cross-tenant bloqueado com PERMISSION_DENIED';
      }
    );

    // -------------------------------------------------------------------------
    // G2-11: familyId inválido ou ausente -> INVALID_ARGUMENT
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-11',
      'familyId ausente ou inválido rejeitado com INVALID_ARGUMENT em ambas as Cloud Functions',
      'INPUT_VALIDATION',
      async () => {
        const s = await createEphemeralCallableSession('g2-11');
        tempApps.push(s.app);
        const validHash = SuspensionReleaseService.computeAuditStateHash([], [], []);

        const invalidPayloads = [
          { expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
          { familyId: '', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
          { familyId: '../fam', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
          { familyId: 'fam/sub', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
          { familyId: 'fam with spaces', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash }
        ];

        for (const payload of invalidPayloads) {
          const res = await rawCallablePost(RELEASE_FAMILY_ROUTINE_SUSPENSION_FN, payload, `Bearer ${s.idToken}`);
          if (res.status !== 400 || res.body?.error?.status !== 'INVALID_ARGUMENT') {
            throw new Error(`Payload familyId inválido ${JSON.stringify(payload)} retornou ${res.status}: ${JSON.stringify(res.body)}`);
          }
        }
        const resRec = await rawCallablePost(
          RECONCILE_FAMILY_ROUTINES_FN,
          {
            familyId: '../bad',
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: validHash,
            actions: { tasksToDeactivate: ['t1'] }
          },
          `Bearer ${s.idToken}`
        );
        if (resRec.status !== 400 || resRec.body?.error?.status !== 'INVALID_ARGUMENT') {
          throw new Error(`Reconcile familyId inválido retornou ${resRec.status}`);
        }
        return 'familyId ausente, path traversal e espaços rejeitados com INVALID_ARGUMENT (400)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-12: expectedAuditStateHash ausente -> INVALID_ARGUMENT
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-12',
      'expectedAuditStateHash ausente rejeitado pelo endpoint com INVALID_ARGUMENT',
      'INPUT_VALIDATION',
      async () => {
        const s = await createEphemeralCallableSession('g2-12');
        tempApps.push(s.app);
        const famId = `fam_g2_12_${Date.now()}`;

        const res = await rawCallablePost(
          RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
          { familyId: famId, expectedConsistencyVersion: 1 },
          `Bearer ${s.idToken}`
        );
        if (res.status !== 400 || res.body?.error?.status !== 'INVALID_ARGUMENT') {
          throw new Error(`Hash ausente retornou ${res.status}: ${JSON.stringify(res.body)}`);
        }
        return 'expectedAuditStateHash ausente bloqueado (400 INVALID_ARGUMENT)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-13: expectedAuditStateHash malformado -> INVALID_ARGUMENT
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-13',
      'expectedAuditStateHash malformado rejeitado com INVALID_ARGUMENT',
      'INPUT_VALIDATION',
      async () => {
        const s = await createEphemeralCallableSession('g2-13');
        tempApps.push(s.app);
        const famId = `fam_g2_13_${Date.now()}`;

        for (const badHash of ['abc', 'A'.repeat(64), 'z'.repeat(64), '123456', 123456]) {
          const res = await rawCallablePost(
            RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
            { familyId: famId, expectedConsistencyVersion: 1, expectedAuditStateHash: badHash },
            `Bearer ${s.idToken}`
          );
          if (res.status !== 400 || res.body?.error?.status !== 'INVALID_ARGUMENT') {
            throw new Error(`Hash malformado '${String(badHash)}' retornou ${res.status}`);
          }
        }
        return '5 formatos inválidos de hash rejeitados com 400 INVALID_ARGUMENT';
      }
    );

    // -------------------------------------------------------------------------
    // G2-14: expectedAuditStateHash divergente -> CONCURRENCY_CONFLICT
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-14',
      'expectedAuditStateHash divergente do estado do servidor aborta com CONCURRENCY_CONFLICT',
      'CONCURRENCY',
      async () => {
        const s = await createEphemeralCallableSession('g2-14');
        tempApps.push(s.app);
        const famId = `fam_g2_14_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_14').set({
          id: 'ft_14',
          taskMasterId: 'tm_14',
          roomId: 'sala',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('routineIndex').doc('tm_14___sala').set({
          taskMasterId: 'tm_14',
          roomId: 'sala',
          canonicalRoutineId: 'ft_14',
          status: 'ACTIVE',
          lastOperationId: 'op_14'
        });

        const wrongEmptyHash = SuspensionReleaseService.computeAuditStateHash([], [], []);
        let code = '';
        try {
          await s.executors.releaseExecutor({
            familyId: famId,
            performedByUid: s.uid,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: wrongEmptyHash,
            preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 0, totalIndexes: 0, activeTasks: 0, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
          });
        } catch (e: any) {
          code = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (code !== 'CONCURRENCY_CONFLICT' || famSnap.data()?.routineSuspended !== true) {
          throw new Error(`Hash divergente retornou '${code}', suspended=${famSnap.data()?.routineSuspended}`);
        }
        return 'Hash divergente rejeitado com CONCURRENCY_CONFLICT (HTTP 409 aborted)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-15: Alteração concorrente entre pré-auditoria e chamada -> CONCURRENCY_CONFLICT
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-15',
      'Alteração concorrente entre pré-auditoria do cliente e liberação via Cloud Function aborta com CONCURRENCY_CONFLICT',
      'CONCURRENCY',
      async () => {
        const s = await createEphemeralCallableSession('g2-15');
        tempApps.push(s.app);
        const famId = `fam_g2_15_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_15').set({
          id: 'ft_15',
          taskMasterId: 'tm_15',
          roomId: 'sala',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('routineIndex').doc('tm_15___sala').set({
          taskMasterId: 'tm_15',
          roomId: 'sala',
          canonicalRoutineId: 'ft_15',
          status: 'ACTIVE',
          lastOperationId: 'op_15'
        });

        // Cliente realiza pré-auditoria
        const preState = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);

        // Mutação concorrente ocorre antes da chamada Callable
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_15_extra').set({
          id: 'ft_15_extra',
          taskMasterId: 'tm_15_extra',
          roomId: 'cozinha',
          active: true
        });

        let code = '';
        try {
          await s.executors.releaseExecutor({
            familyId: famId,
            performedByUid: s.uid,
            expectedConsistencyVersion: preState.consistencyVersion,
            expectedAuditStateHash: preState.auditStateHash,
            preflightAudit: RoutineConsistencyChecker.auditConsistency(preState.tasks, preState.indexes, preState.conflicts)
          });
        } catch (e: any) {
          code = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (code !== 'CONCURRENCY_CONFLICT' || famSnap.data()?.routineSuspended !== true) {
          throw new Error(`Race pós-pré-auditoria retornou '${code}'`);
        }
        return 'Mutação concorrente detectada via auditStateHash dentro da transação da Function';
      }
    );

    // -------------------------------------------------------------------------
    // G2-16: Auditoria reprovada no servidor -> AUDIT_FAILED e mantém routineSuspended=true
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-16',
      'Estado inconsistente rejeitado no servidor com AUDIT_FAILED e suspensão preservada',
      'AUDIT',
      async () => {
        const s = await createEphemeralCallableSession('g2-16');
        tempApps.push(s.app);
        const famId = `fam_g2_16_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });

        const brokenTask = { id: 'ft_broken_16', taskMasterId: 'tm_16', roomId: 'sala', active: true };
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_broken_16').set(brokenTask);

        const hashOfBroken = SuspensionReleaseService.computeAuditStateHash([brokenTask], [], []);
        let code = '';
        try {
          await s.executors.releaseExecutor({
            familyId: famId,
            performedByUid: s.uid,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: hashOfBroken,
            preflightAudit: { isConsistent: true, canSafelyResumeOrRollback: true, discrepancies: [], stats: { totalTasks: 1, totalIndexes: 0, activeTasks: 1, activeIndexes: 0, archivedTasks: 0, archivedIndexes: 0 } }
          });
        } catch (e: any) {
          code = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        const auditsSnap = await adminDb.collection('families').doc(famId).collection('routineReleaseAudits').get();
        const failedDocs = auditsSnap.docs.filter(d => d.data()?.status === 'AUDIT_FAILED');
        const passedDocs = auditsSnap.docs.filter(d => d.data()?.status === 'AUDIT_PASSED');

        if (code !== 'AUDIT_FAILED' || famSnap.data()?.routineSuspended !== true || failedDocs.length !== 1 || passedDocs.length !== 0) {
          throw new Error(`AUDIT_FAILED inconsistente: code=${code}, suspended=${famSnap.data()?.routineSuspended}, failedDocs=${failedDocs.length}, passedDocs=${passedDocs.length}`);
        }
        return 'AUDIT_FAILED emitido/persistido pelo servidor e routineSuspended=true preservado';
      }
    );

    // -------------------------------------------------------------------------
    // G2-17: Reconciliação sem routineSuspended=true -> FAILED_PRECONDITION
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-17',
      'Reconciliação em família não suspensa (routineSuspended=false) rejeitada com FAILED_PRECONDITION',
      'RECONCILIATION',
      async () => {
        const s = await createEphemeralCallableSession('g2-17');
        tempApps.push(s.app);
        const famId = `fam_g2_17_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: false,
          consistencyVersion: 2
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_17').set({
          id: 'ft_17',
          taskMasterId: 'tm_17',
          roomId: 'sala',
          active: true
        });

        let code = '';
        try {
          const preRec17 = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            { tasksToDeactivate: ['ft_17'] },
            {
              expectedConsistencyVersion: preRec17.consistencyVersion,
              expectedAuditStateHash: preRec17.auditStateHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch (e: any) {
          code = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (code !== 'FAILED_PRECONDITION' || famSnap.data()?.consistencyVersion !== 2) {
          throw new Error(`Esperado FAILED_PRECONDITION e version=2, obteve code=${code}, version=${famSnap.data()?.consistencyVersion}`);
        }
        return 'Reconciliação fora de suspensão bloqueada (FAILED_PRECONDITION)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-18: Adulteração de payload (role, isAdmin, callerUid, status AUDIT_PASSED fake)
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-18',
      'Tentativa de adulteração de payload (callerUid, role, isAdmin, status AUDIT_PASSED) rejeitada',
      'INPUT_VALIDATION',
      async () => {
        const sMember = await createEphemeralCallableSession('g2-18-member');
        const sAdmin = await createEphemeralCallableSession('g2-18-admin');
        tempApps.push(sMember.app, sAdmin.app);
        const famId = `fam_g2_18_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: sAdmin.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${sAdmin.uid}`).set({
          familyId: famId,
          userId: sAdmin.uid,
          memberId: sAdmin.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${sMember.uid}`).set({
          familyId: famId,
          userId: sMember.uid,
          memberId: sMember.uid,
          role: 'MEMBER',
          status: 'ACTIVE',
          active: true
        });

        const validHash = SuspensionReleaseService.computeAuditStateHash([], [], []);
        const tamperRes = await rawCallablePost(
          RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
          {
            familyId: famId,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: validHash,
            callerUid: sAdmin.uid,
            role: 'ADMIN',
            isAdmin: true,
            status: 'AUDIT_PASSED',
            totalDiscrepancies: 0
          },
          `Bearer ${sMember.idToken}`
        );

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (tamperRes.status < 400 || famSnap.data()?.routineSuspended !== true) {
          throw new Error(`Adulteração de payload não foi rejeitada: status=${tamperRes.status}`);
        }
        return `Adulteração de payload rejeitada (${tamperRes.status} ${tamperRes.body?.error?.status}) e suspensão intacta`;
      }
    );

    // -------------------------------------------------------------------------
    // G2-19: Idempotência e proteção contra execução repetida
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-19',
      'Chamada repetida de liberação e reconciliação não duplica AUDIT_PASSED nem incrementa versão em duplicidade',
      'CONCURRENCY',
      async () => {
        const s = await createEphemeralCallableSession('g2-19');
        tempApps.push(s.app);
        const famId = `fam_g2_19_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });

        // 1. Primeira liberação legítima (v1 -> v2)
        const preState = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        const firstRel = await RoutineConsistencyChecker.executeSuspensionRelease(
          s.db,
          famId,
          s.uid,
          { serverReleaseExecutor: s.executors.releaseExecutor }
        );

        // 2. Replay idêntico com versão/estado antigos deve falhar com CONCURRENCY_CONFLICT sem duplo bump
        let replayCode = '';
        try {
          await s.executors.releaseExecutor({
            familyId: famId,
            performedByUid: s.uid,
            expectedConsistencyVersion: preState.consistencyVersion,
            expectedAuditStateHash: preState.auditStateHash,
            preflightAudit: RoutineConsistencyChecker.auditConsistency(preState.tasks, preState.indexes, preState.conflicts)
          });
        } catch (e: any) {
          replayCode = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        const passedSnap = await adminDb
          .collection('families')
          .doc(famId)
          .collection('routineReleaseAudits')
          .where('status', '==', 'AUDIT_PASSED')
          .get();

        if (!firstRel.success || replayCode !== 'CONCURRENCY_CONFLICT' || famSnap.data()?.consistencyVersion !== 2 || passedSnap.size !== 1) {
          throw new Error(`Replay falhou: replayCode=${replayCode}, v=${famSnap.data()?.consistencyVersion}, passed=${passedSnap.size}`);
        }
        return 'Replay bloqueado (CONCURRENCY_CONFLICT), consistencyVersion=2 único, exatamente 1 AUDIT_PASSED';
      }
    );

    // -------------------------------------------------------------------------
    // G2-20: Falha de rede / endpoint indisponível -> fail-closed sem fallback
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-20',
      'Falha de rede / endpoint indisponível falha de forma fechada (fail-closed) sem fallback direto no Firestore',
      'FAIL_CLOSED',
      async () => {
        const sDead = await createEphemeralCallableSession('g2-20-dead', { functionsPort: 59999 });
        tempApps.push(sDead.app);
        const famId = `fam_g2_20_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: sDead.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${sDead.uid}`).set({
          familyId: famId,
          userId: sDead.uid,
          memberId: sDead.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });

        let relErr: any = null;
        try {
          await RoutineConsistencyChecker.executeSuspensionRelease(
            sDead.db,
            famId,
            sDead.uid,
            { serverReleaseExecutor: sDead.executors.releaseExecutor }
          );
        } catch (e) {
          relErr = e;
        }

        let recErr: any = null;
        try {
          const preRec20 = await RoutineConsistencyChecker.fetchServerConsistencyState(sDead.db, famId);
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            sDead.db,
            famId,
            { tasksToDeactivate: ['any_task'] },
            {
              expectedConsistencyVersion: preRec20.consistencyVersion,
              expectedAuditStateHash: preRec20.auditStateHash,
              serverReconciliationExecutor: sDead.executors.reconciliationExecutor
            }
          );
        } catch (e) {
          recErr = e;
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        const auditsSnap = await adminDb.collection('families').doc(famId).collection('routineReleaseAudits').get();

        if (
          !(relErr instanceof RoutineConsistencyTransportError) ||
          relErr.code !== 'BACKEND_UNAVAILABLE' ||
          !(recErr instanceof RoutineConsistencyTransportError) ||
          recErr.code !== 'BACKEND_UNAVAILABLE' ||
          famSnap.data()?.routineSuspended !== true ||
          auditsSnap.size !== 0
        ) {
          throw new Error(`Fail-closed falhou: rel=${relErr?.code}, rec=${recErr?.code}, suspended=${famSnap.data()?.routineSuspended}, audits=${auditsSnap.size}`);
        }
        return 'Endpoint indisponível retornou BACKEND_UNAVAILABLE; routineSuspended=true e zero escritas diretas';
      }
    );

    // -------------------------------------------------------------------------
    // G2-21: Preservação de registros COMPLETED/DONE durante reconciliação e liberação
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-21',
      'Preservação estrita de registros históricos COMPLETED/DONE durante reconciliação e liberação via Functions',
      'RECONCILIATION',
      async () => {
        const s = await createEphemeralCallableSession('g2-21');
        tempApps.push(s.app);
        const famId = `fam_g2_21_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_21').set({
          id: 'ft_21',
          taskMasterId: 'tm_21',
          roomId: 'cozinha',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('assignments').doc('asg_completed_21').set({
          id: 'asg_completed_21',
          family_id: famId,
          family_task_id: 'ft_21',
          member_id: 'm_21',
          status: 'COMPLETED',
          completed_by: 'm_21',
          completed_at: '2026-11-18T12:00:00Z'
        });

        const preRec21 = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
          s.db,
          famId,
          {
            indexesToCreateOrUpdate: [
              {
                taskMasterId: 'tm_21',
                roomId: 'cozinha',
                canonicalRoutineId: 'ft_21',
                status: 'ACTIVE',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                lastOperationId: 'op_21'
              }
            ]
          },
          {
            expectedConsistencyVersion: preRec21.consistencyVersion,
            expectedAuditStateHash: preRec21.auditStateHash,
            serverReconciliationExecutor: s.executors.reconciliationExecutor
          }
        );

        await RoutineConsistencyChecker.executeSuspensionRelease(s.db, famId, s.uid, {
          serverReleaseExecutor: s.executors.releaseExecutor
        });

        let clientDeleteBlocked = false;
        try {
          await deleteDoc(doc(s.db, 'families', famId, 'assignments', 'asg_completed_21'));
        } catch {
          clientDeleteBlocked = true;
        }

        const asgSnap = await adminDb.collection('families').doc(famId).collection('assignments').doc('asg_completed_21').get();
        if (!clientDeleteBlocked || asgSnap.data()?.status !== 'COMPLETED' || asgSnap.data()?.completed_by !== 'm_21') {
          throw new Error(`Histórico COMPLETED não preservado: delBlocked=${clientDeleteBlocked}, status=${asgSnap.data()?.status}`);
        }
        return 'Assignment COMPLETED preservado integralmente pós-reconciliação/liberação e protegido contra delete';
      }
    );

    // -------------------------------------------------------------------------
    // G2-22: Auditoria estática e de bundle: zero firebase-admin/secrets/localStorage de tokens
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-22',
      'Auditoria estática e de bundle: zero firebase-admin/credenciais no frontend e zero tokens em localStorage',
      'BUNDLE_SECURITY',
      async () => {
        const adapterPath = path.resolve('src/infrastructure/firebase/RoutineConsistencyFunctionsAdapter.ts');
        const checkerPath = path.resolve('src/domain/routine/routineConsistencyChecker.ts');
        const adapterSrc = fs.readFileSync(adapterPath, 'utf8');
        const checkerSrc = fs.readFileSync(checkerPath, 'utf8');

        const forbiddenRuntimeRefs = [
          /from\s+['"]firebase-admin/,
          /require\(\s*['"]firebase-admin/,
          /from\s+['"]firebase-functions/,
          /require\(\s*['"]firebase-functions/,
          /\blocalStorage\b/,
          /\bsessionStorage\b/,
          /BEGIN\s+(?:RSA\s+)?PRIVATE\s+KEY/,
          /type["']?\s*:\s*["']service_account["']/
        ];

        for (const regex of forbiddenRuntimeRefs) {
          if (regex.test(adapterSrc) || regex.test(checkerSrc)) {
            throw new Error(`Padrão proibido '${regex.source}' encontrado em adaptador/checker do frontend`);
          }
        }

        // Varrer arquivos fonte não-teste em src/ procurando importação de firebase-admin ou firebase-functions
        const srcRoot = path.resolve('src');
        const walk = (dir: string): string[] => {
          const out: string[] = [];
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              if (entry.name === 'tests') continue;
              out.push(...walk(full));
            } else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) {
              out.push(full);
            }
          }
          return out;
        };

        for (const file of walk(srcRoot)) {
          const content = fs.readFileSync(file, 'utf8');
          if (
            /from\s+['"]firebase-admin/.test(content) ||
            /from\s+['"]firebase-functions/.test(content) ||
            /require\(\s*['"]firebase-admin/.test(content) ||
            /require\(\s*['"]firebase-functions/.test(content)
          ) {
            throw new Error(`Importação proibida server-side em arquivo frontend ${path.relative(process.cwd(), file)}`);
          }
        }

        // Varrer dist/assets quando o bundle estiver compilado
        const distAssetsDir = path.resolve('dist/assets');
        let scannedBundles = 0;
        if (fs.existsSync(distAssetsDir)) {
          const jsFiles = fs.readdirSync(distAssetsDir).filter(f => f.endsWith('.js'));
          for (const jf of jsFiles) {
            scannedBundles++;
            const bundleText = fs.readFileSync(path.join(distAssetsDir, jf), 'utf8');
            for (const secretPattern of ['firebase-admin', 'BEGIN PRIVATE KEY', '"type":"service_account"']) {
              if (bundleText.includes(secretPattern)) {
                throw new Error(`Bundle dist/assets/${jf} contém padrão proibido '${secretPattern}'`);
              }
            }
          }
        }

        return `Zero imports/tokens/credenciais proibidos em src/ e ${scannedBundles} bundles dist/ verificados`;
      }
    );
  } finally {
    RoutineConsistencyChecker.setServerReleaseExecutor(null);
    RoutineConsistencyChecker.setServerReconciliationExecutor(null);
    for (const a of tempApps) {
      try {
        await deleteApp(a);
      } catch {}
    }
    try {
      await deleteAdminApp(adminApp);
    } catch {}
  }

  const passedCount = scenarios.filter(s => s.status === 'PASS').length;
  return {
    status: 'EXECUTED',
    summary: `${passedCount} de ${scenarios.length} cenários G2 APROVADOS contra Auth + Firestore + Functions Emulators (${reachability.diagnostic}).`,
    scenarios
  };
}
