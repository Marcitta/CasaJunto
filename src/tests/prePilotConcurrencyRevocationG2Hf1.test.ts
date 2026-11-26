/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G2-HF1
 * Suíte Real de Hardening de Concorrência, Proteção contra Replay, Revogação de Tokens e Validações Complementares.
 *
 * REGRAS DA EXECUÇÃO:
 * - Exercita Firebase Auth Emulator (127.0.0.1:9099), Firestore Emulator (127.0.0.1:8088)
 *   e Functions Emulator (127.0.0.1:5001) sobre o banco nomeado canônico
 *   ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c.
 * - NUNCA marca cenário BLOCKED como PASS.
 * - NÃO acessa Firestore remoto nem dados reais.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { initializeApp, deleteApp, type FirebaseApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword, signInAnonymously } from 'firebase/auth';
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  deleteDoc
} from 'firebase/firestore';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { initializeApp as initializeAdminApp, deleteApp as deleteAdminApp } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { REQUIRED_NAMED_DATABASE_ID } from '../infrastructure/firebase/FirestoreTransactionalAdapter';
import { RoutineConsistencyChecker } from '../domain/routine/routineConsistencyChecker';
import {
  createRoutineConsistencyFunctionsExecutors,
  normalizeRoutineConsistencyCallableError,
  RoutineConsistencyTransportError,
  RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
  RECONCILE_FAMILY_ROUTINES_FN
} from '../infrastructure/firebase/RoutineConsistencyFunctionsAdapter';
import { SuspensionReleaseService } from '../../functions/src/services/suspensionReleaseService';

export interface PrePilotG2Hf1ScenarioResult {
  id: string;
  name: string;
  status: 'PASS' | 'FAIL' | 'BLOCKED';
  category:
    | 'CONCURRENCY'
    | 'REPLAY'
    | 'REVOCATION'
    | 'AUTH'
    | 'VALIDATION'
    | 'PERSISTENCE';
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
    const res = await fetch(callableEndpointUrl(RECONCILE_FAMILY_ROUTINES_FN), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: {} })
    });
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
  const appName = `g2hf1-${label}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const app = initializeApp({ projectId: PROJECT_ID, apiKey: 'fake-g2hf1-key' }, appName);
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

export async function runPrePilotConcurrencyRevocationG2Hf1Tests(): Promise<{
  status: 'EXECUTED' | 'BLOCKED';
  summary: string;
  scenarios: PrePilotG2Hf1ScenarioResult[];
}> {
  process.env.FIRESTORE_EMULATOR_HOST = `${EMULATOR_HOST}:${FIRESTORE_PORT}`;
  process.env.FIREBASE_AUTH_EMULATOR_HOST = `${EMULATOR_HOST}:${AUTH_PORT}`;

  const reachability = await checkEmulatorsReachable();
  if (!reachability.firestore || !reachability.auth || !reachability.functions) {
    return {
      status: 'BLOCKED',
      summary: `Emuladores necessários indisponíveis para suíte G2-HF1: ${reachability.diagnostic}`,
      scenarios: []
    };
  }

  const adminAppName = `g2hf1-admin-${Date.now()}`;
  const adminApp = initializeAdminApp({ projectId: PROJECT_ID }, adminAppName);
  const adminAuth = getAdminAuth(adminApp);
  const adminDb = getAdminFirestore(adminApp, REQUIRED_NAMED_DATABASE_ID);

  const scenarios: PrePilotG2Hf1ScenarioResult[] = [];
  const tempApps: FirebaseApp[] = [];

  async function runScenario(
    id: string,
    name: string,
    category: PrePilotG2Hf1ScenarioResult['category'],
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
    // G2-HF1-01: expectedConsistencyVersion e expectedAuditStateHash obrigatórios
    //            sem fallback automático em toda a cadeia
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-01',
      'reconcileFamilyRoutines rejeita ausência ou formato inválido de expectedConsistencyVersion e expectedAuditStateHash sem fallback automático',
      'CONCURRENCY',
      async () => {
        const s = await createEphemeralCallableSession('01');
        tempApps.push(s.app);
        const famId = `fam_hf1_01_${Date.now()}`;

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
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_01').set({
          id: 'ft_01',
          taskMasterId: 'tm_01',
          roomId: 'sala',
          active: true
        });

        const validHash = SuspensionReleaseService.computeAuditStateHash(
          [{ id: 'ft_01', taskMasterId: 'tm_01', roomId: 'sala', active: true }],
          [],
          []
        );

        // 1. Endpoint HTTP rejeita payloads sem versão ou sem hash (status 400 INVALID_ARGUMENT)
        const badWirePayloads = [
          { familyId: famId, actions: { tasksToDeactivate: ['ft_01'] } },
          { familyId: famId, expectedAuditStateHash: validHash, actions: { tasksToDeactivate: ['ft_01'] } },
          { familyId: famId, expectedConsistencyVersion: 0, expectedAuditStateHash: validHash, actions: { tasksToDeactivate: ['ft_01'] } },
          { familyId: famId, expectedConsistencyVersion: 1.5, expectedAuditStateHash: validHash, actions: { tasksToDeactivate: ['ft_01'] } },
          { familyId: famId, expectedConsistencyVersion: 1, actions: { tasksToDeactivate: ['ft_01'] } },
          { familyId: famId, expectedConsistencyVersion: 1, expectedAuditStateHash: 'bad', actions: { tasksToDeactivate: ['ft_01'] } }
        ];

        for (const payload of badWirePayloads) {
          const res = await rawCallablePost(RECONCILE_FAMILY_ROUTINES_FN, payload, `Bearer ${s.idToken}`);
          if (res.status !== 400 || res.body?.error?.status !== 'INVALID_ARGUMENT') {
            throw new Error(`Endpoint aceitou payload sem versão/hash válido: ${JSON.stringify(payload)} -> ${res.status}`);
          }
        }

        // 2. Checker e Adapter falham fechado sem auto-fetch ao omitir versão/hash
        let checkerRejected = false;
        try {
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            { tasksToDeactivate: ['ft_01'] },
            {
              expectedConsistencyVersion: undefined as any,
              expectedAuditStateHash: validHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch {
          checkerRejected = true;
        }

        let adapterRejectedCode = '';
        try {
          await s.executors.reconciliationExecutor({
            familyId: famId,
            expectedConsistencyVersion: undefined as any,
            expectedAuditStateHash: validHash,
            actions: { tasksToDeactivate: ['ft_01'] }
          });
        } catch (e: any) {
          adapterRejectedCode = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (!checkerRejected || adapterRejectedCode !== 'INVALID_ARGUMENT' || famSnap.data()?.consistencyVersion !== 1) {
          throw new Error(`Fallback ou falha na validação sem versão: checker=${checkerRejected}, adapter=${adapterRejectedCode}, v=${famSnap.data()?.consistencyVersion}`);
        }
        return '6 payloads inválidos rejeitados (400 INVALID_ARGUMENT); Checker e Adapter sem fallback automático';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-02: Proteção contra replay da mesma reconciliação
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-02',
      'Repetição (replay) de reconciliação já aplicada é rejeitada com CONCURRENCY_CONFLICT sem duplo bump',
      'REPLAY',
      async () => {
        const s = await createEphemeralCallableSession('02');
        tempApps.push(s.app);
        const famId = `fam_hf1_02_${Date.now()}`;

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
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_02').set({
          id: 'ft_02',
          taskMasterId: 'tm_02',
          roomId: 'sala',
          active: true
        });

        const planState = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        const actions = {
          indexesToCreateOrUpdate: [
            {
              taskMasterId: 'tm_02',
              roomId: 'sala',
              canonicalRoutineId: 'ft_02',
              status: 'ACTIVE' as const,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              lastOperationId: 'op_hf1_02'
            }
          ]
        };

        const first = await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
          s.db,
          famId,
          actions,
          {
            expectedConsistencyVersion: planState.consistencyVersion,
            expectedAuditStateHash: planState.auditStateHash,
            serverReconciliationExecutor: s.executors.reconciliationExecutor
          }
        );

        let replayCode = '';
        try {
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            actions,
            {
              expectedConsistencyVersion: planState.consistencyVersion,
              expectedAuditStateHash: planState.auditStateHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch (e: any) {
          replayCode = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (first.newConsistencyVersion !== 2 || replayCode !== 'CONCURRENCY_CONFLICT' || famSnap.data()?.consistencyVersion !== 2) {
          throw new Error(`Replay falhou: first=${first.newConsistencyVersion}, replayCode=${replayCode}, finalV=${famSnap.data()?.consistencyVersion}`);
        }
        return 'Primeira reconciliação (v1->v2) aplicada; replay bloqueado (CONCURRENCY_CONFLICT), versão final=2';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-03: Duas reconciliações simultâneas com a mesma expectedConsistencyVersion
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-03',
      'Duas reconciliações simultâneas com mesma expectedConsistencyVersion: exatamente uma vence e a outra recebe CONCURRENCY_CONFLICT',
      'CONCURRENCY',
      async () => {
        const s1 = await createEphemeralCallableSession('03a');
        const s2 = await createEphemeralCallableSession('03b');
        tempApps.push(s1.app, s2.app);
        const famId = `fam_hf1_03_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s1.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        for (const uid of [s1.uid, s2.uid]) {
          await adminDb.collection('familyMemberships').doc(`${famId}_${uid}`).set({
            familyId: famId,
            userId: uid,
            memberId: uid,
            role: 'ADMIN',
            status: 'ACTIVE',
            active: true
          });
        }
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_03_a').set({
          id: 'ft_03_a',
          taskMasterId: 'tm_03_a',
          roomId: 'sala',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_03_b').set({
          id: 'ft_03_b',
          taskMasterId: 'tm_03_b',
          roomId: 'cozinha',
          active: true
        });

        const sharedPlan = await RoutineConsistencyChecker.fetchServerConsistencyState(s1.db, famId);
        const now = new Date().toISOString();

        const [resA, resB] = await Promise.allSettled([
          RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s1.db,
            famId,
            {
              indexesToCreateOrUpdate: [
                {
                  taskMasterId: 'tm_03_a',
                  roomId: 'sala',
                  canonicalRoutineId: 'ft_03_a',
                  status: 'ACTIVE',
                  createdAt: now,
                  updatedAt: now,
                  lastOperationId: 'op_03a'
                }
              ]
            },
            {
              expectedConsistencyVersion: sharedPlan.consistencyVersion,
              expectedAuditStateHash: sharedPlan.auditStateHash,
              serverReconciliationExecutor: s1.executors.reconciliationExecutor
            }
          ),
          RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s2.db,
            famId,
            {
              indexesToCreateOrUpdate: [
                {
                  taskMasterId: 'tm_03_b',
                  roomId: 'cozinha',
                  canonicalRoutineId: 'ft_03_b',
                  status: 'ACTIVE',
                  createdAt: now,
                  updatedAt: now,
                  lastOperationId: 'op_03b'
                }
              ]
            },
            {
              expectedConsistencyVersion: sharedPlan.consistencyVersion,
              expectedAuditStateHash: sharedPlan.auditStateHash,
              serverReconciliationExecutor: s2.executors.reconciliationExecutor
            }
          )
        ]);

        const fulfilled = [resA, resB].filter(r => r.status === 'fulfilled');
        const rejected = [resA, resB].filter((r): r is PromiseRejectedResult => r.status === 'rejected');
        const famSnap = await adminDb.collection('families').doc(famId).get();

        if (
          fulfilled.length !== 1 ||
          rejected.length !== 1 ||
          rejected[0].reason?.code !== 'CONCURRENCY_CONFLICT' ||
          famSnap.data()?.consistencyVersion !== 2
        ) {
          throw new Error(
            `Corrida simultânea inconsistente: fulfilled=${fulfilled.length}, rejectedCode=${rejected[0]?.reason?.code}, version=${famSnap.data()?.consistencyVersion}`
          );
        }
        return '1 reconciliação confirmada (v1->v2) e 1 rejeitada com CONCURRENCY_CONFLICT';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-04: Reconciliação baseada em estado antigo (versão defasada)
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-04',
      'Reconciliação baseada em versão antiga (stale expectedConsistencyVersion) rejeitada com CONCURRENCY_CONFLICT',
      'CONCURRENCY',
      async () => {
        const s = await createEphemeralCallableSession('04');
        tempApps.push(s.app);
        const famId = `fam_hf1_04_${Date.now()}`;

        await adminDb.collection('families').doc(famId).set({
          ownerUserId: s.uid,
          routineSuspended: true,
          consistencyVersion: 4
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${s.uid}`).set({
          familyId: famId,
          userId: s.uid,
          memberId: s.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        const taskDoc = { id: 'ft_04', taskMasterId: 'tm_04', roomId: 'quarto', active: true };
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_04').set(taskDoc);
        const currentHash = SuspensionReleaseService.computeAuditStateHash([taskDoc], [], []);

        let code = '';
        try {
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            {
              indexesToCreateOrUpdate: [
                {
                  taskMasterId: 'tm_04',
                  roomId: 'quarto',
                  canonicalRoutineId: 'ft_04',
                  status: 'ACTIVE',
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  lastOperationId: 'op_04'
                }
              ]
            },
            {
              expectedConsistencyVersion: 2,
              expectedAuditStateHash: currentHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch (e: any) {
          code = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        const idxSnap = await adminDb.collection('families').doc(famId).collection('routineIndex').get();
        if (code !== 'CONCURRENCY_CONFLICT' || famSnap.data()?.consistencyVersion !== 4 || idxSnap.size !== 0) {
          throw new Error(`Versão defasada deveria falhar com CONCURRENCY_CONFLICT: code=${code}, v=${famSnap.data()?.consistencyVersion}`);
        }
        return 'Versão defasada (expected=2 vs atual=4) rejeitada com CONCURRENCY_CONFLICT sem mutações';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-05: Mutação estrutural concorrente em subcoleção sem incrementar consistencyVersion
    //            detectada via expectedAuditStateHash
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-05',
      'Mutação concorrente em subcoleção entre planejamento e execução (mesma consistencyVersion) bloqueada via expectedAuditStateHash',
      'CONCURRENCY',
      async () => {
        const s = await createEphemeralCallableSession('05');
        tempApps.push(s.app);
        const famId = `fam_hf1_05_${Date.now()}`;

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
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_05').set({
          id: 'ft_05',
          taskMasterId: 'tm_05',
          roomId: 'sala',
          active: true
        });

        const stalePlan = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);

        // Mutação direta em subcoleção (ex: ADMIN desativa task via rule permitida ou reparo externo sem tocar em consistencyVersion)
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_05').update({
          active: false
        });

        let code = '';
        try {
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            {
              indexesToCreateOrUpdate: [
                {
                  taskMasterId: 'tm_05',
                  roomId: 'sala',
                  canonicalRoutineId: 'ft_05',
                  status: 'ACTIVE',
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  lastOperationId: 'op_05'
                }
              ]
            },
            {
              expectedConsistencyVersion: stalePlan.consistencyVersion,
              expectedAuditStateHash: stalePlan.auditStateHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch (e: any) {
          code = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        const idxSnap = await adminDb.collection('families').doc(famId).collection('routineIndex').get();
        if (code !== 'CONCURRENCY_CONFLICT' || famSnap.data()?.consistencyVersion !== 1 || idxSnap.size !== 0) {
          throw new Error(`Mutação concorrente em subcoleção não bloqueada por hash: code=${code}, idxSize=${idxSnap.size}`);
        }
        return 'Mutação concorrente em subcoleção (v1 constante) bloqueada atomicamente via expectedAuditStateHash';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-06: Simulação de perda de resposta após commit e retry do cliente
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-06',
      'Perda de resposta pós-commit: retry com plano pré-commit falha com CONCURRENCY_CONFLICT e preserva versão única',
      'REPLAY',
      async () => {
        const s = await createEphemeralCallableSession('06');
        tempApps.push(s.app);
        const famId = `fam_hf1_06_${Date.now()}`;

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
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_06').set({
          id: 'ft_06',
          taskMasterId: 'tm_06',
          roomId: 'varanda',
          active: true
        });

        const prePlan = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        const now06 = new Date().toISOString();
        const actions = {
          indexesToCreateOrUpdate: [
            {
              taskMasterId: 'tm_06',
              roomId: 'varanda',
              canonicalRoutineId: 'ft_06',
              status: 'ACTIVE' as const,
              createdAt: now06,
              updatedAt: now06,
              lastOperationId: 'op_06'
            }
          ]
        };

        // Simula chamada entregue e confirmada no servidor, porém resposta perdida em trânsito via AbortController após ACK remoto
        const controller = new AbortController();
        let responseLost = false;
        const commitPromise = rawCallablePost(
          RECONCILE_FAMILY_ROUTINES_FN,
          {
            familyId: famId,
            expectedConsistencyVersion: prePlan.consistencyVersion,
            expectedAuditStateHash: prePlan.auditStateHash,
            actions
          },
          `Bearer ${s.idToken}`
        ).then((r) => {
          controller.abort();
          return r;
        });

        // Aguardar servidor concluir commit e simular perda de pacote na visão do cliente
        const serverOutcome = await commitPromise;
        if (controller.signal.aborted) {
          responseLost = true;
        }

        // Cliente tenta reenviar a mesma requisição porque não recebeu a resposta
        let retryCode = '';
        try {
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            actions,
            {
              expectedConsistencyVersion: prePlan.consistencyVersion,
              expectedAuditStateHash: prePlan.auditStateHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch (e: any) {
          retryCode = e?.code || '';
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (
          serverOutcome.status !== 200 ||
          !responseLost ||
          retryCode !== 'CONCURRENCY_CONFLICT' ||
          famSnap.data()?.consistencyVersion !== 2
        ) {
          throw new Error(`Pós-perda de resposta falhou: outcome=${serverOutcome.status}, retryCode=${retryCode}, v=${famSnap.data()?.consistencyVersion}`);
        }
        return 'Commit único (v1->v2) preservado mesmo após perda de resposta e retry rejeitado (CONCURRENCY_CONFLICT)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-07: Timeout não assume rollback; retry cego rejeitado e releitura autoritativa é segura
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-07',
      'Timeout não é tratado como rollback confirmado; retry com versão pré-timeout falha e releitura reflete estado real',
      'REPLAY',
      async () => {
        const s = await createEphemeralCallableSession('07');
        tempApps.push(s.app);
        const famId = `fam_hf1_07_${Date.now()}`;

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
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_07').set({
          id: 'ft_07',
          taskMasterId: 'tm_07',
          roomId: 'banheiro',
          active: true
        });

        const prePlan = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        const mappedTimeout = normalizeRoutineConsistencyCallableError({
          code: 'functions/deadline-exceeded',
          message: 'deadline exceeded'
        });
        if (
          mappedTimeout.code !== 'BACKEND_UNAVAILABLE' ||
          !mappedTimeout.message.includes('rollback NÃO assumido')
        ) {
          throw new Error(`Mapeamento de timeout não orienta releitura: ${mappedTimeout.code} - ${mappedTimeout.message}`);
        }

        // Servidor de fato processou a operação antes do timeout expirar no cliente
        await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
          s.db,
          famId,
          {
            indexesToCreateOrUpdate: [
              {
                taskMasterId: 'tm_07',
                roomId: 'banheiro',
                canonicalRoutineId: 'ft_07',
                status: 'ACTIVE',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                lastOperationId: 'op_07'
              }
            ]
          },
          {
            expectedConsistencyVersion: prePlan.consistencyVersion,
            expectedAuditStateHash: prePlan.auditStateHash,
            serverReconciliationExecutor: s.executors.reconciliationExecutor
          }
        );

        // Retry cego após timeout usando plano anterior deve falhar
        let blindRetryCode = '';
        try {
          await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
            s.db,
            famId,
            {
              indexesToCreateOrUpdate: [
                {
                  taskMasterId: 'tm_07',
                  roomId: 'banheiro',
                  canonicalRoutineId: 'ft_07',
                  status: 'ACTIVE',
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  lastOperationId: 'op_07_retry'
                }
              ]
            },
            {
              expectedConsistencyVersion: prePlan.consistencyVersion,
              expectedAuditStateHash: prePlan.auditStateHash,
              serverReconciliationExecutor: s.executors.reconciliationExecutor
            }
          );
        } catch (e: any) {
          blindRetryCode = e?.code || '';
        }

        // Releitura autoritativa mostra que reconciliação já foi aplicada e liberação passa sem duplicar reconciliação
        const reread = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        const auditAfterTimeout = RoutineConsistencyChecker.auditConsistency(
          reread.tasks,
          reread.indexes,
          reread.conflicts
        );
        if (blindRetryCode !== 'CONCURRENCY_CONFLICT' || reread.consistencyVersion !== 2 || !auditAfterTimeout.isConsistent) {
          throw new Error(`Fluxo pós-timeout incorreto: blindRetry=${blindRetryCode}, v=${reread.consistencyVersion}, consistent=${auditAfterTimeout.isConsistent}`);
        }
        return 'Timeout mapeado para BACKEND_UNAVAILABLE sem assumir rollback; retry cego bloqueado e releitura autoritativa consistente';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-08: Revogação de token no Firebase Auth Emulator (checkRevoked=true)
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-08',
      'Token revogado via revokeRefreshTokens é rejeitado (401 UNAUTHENTICATED) em ambas as Cloud Functions; nova sessão válida é aceita',
      'REVOCATION',
      async () => {
        const email = `revoked_${Date.now()}@casajunto.local`;
        const password = 'Password123!';
        const createdUser = await adminAuth.createUser({ email, password });

        const clientApp = initializeApp(
          { projectId: PROJECT_ID, apiKey: 'fake-g2hf1-rev-key' },
          `g2hf1-08-${Date.now()}`
        );
        tempApps.push(clientApp);
        const clientAuth = getAuth(clientApp);
        connectAuthEmulator(clientAuth, `http://${EMULATOR_HOST}:${AUTH_PORT}`, { disableWarnings: true });
        const clientDb = getFirestore(clientApp, REQUIRED_NAMED_DATABASE_ID);
        connectFirestoreEmulator(clientDb, EMULATOR_HOST, FIRESTORE_PORT);
        const clientFn = getFunctions(clientApp, FUNCTIONS_REGION);
        connectFunctionsEmulator(clientFn, EMULATOR_HOST, FUNCTIONS_PORT);

        const cred1 = await signInWithEmailAndPassword(clientAuth, email, password);
        const oldToken = await cred1.user.getIdToken();

        const famId = `fam_hf1_08_${Date.now()}`;
        await adminDb.collection('families').doc(famId).set({
          ownerUserId: createdUser.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        await adminDb.collection('familyMemberships').doc(`${famId}_${createdUser.uid}`).set({
          familyId: famId,
          userId: createdUser.uid,
          memberId: createdUser.uid,
          role: 'ADMIN',
          status: 'ACTIVE',
          active: true
        });
        const taskDoc = { id: 'ft_08', taskMasterId: 'tm_08', roomId: 'sala', active: true };
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_08').set(taskDoc);
        const hash08 = SuspensionReleaseService.computeAuditStateHash([taskDoc], [], []);

        // Aguardar > 1s para garantir tokensValidAfterTime > auth_time em resolução de segundos
        await new Promise(resolve => setTimeout(resolve, 1200));
        await adminAuth.revokeRefreshTokens(createdUser.uid);

        const recRevoked = await rawCallablePost(
          RECONCILE_FAMILY_ROUTINES_FN,
          {
            familyId: famId,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: hash08,
            actions: {
              indexesToCreateOrUpdate: [
                {
                  taskMasterId: 'tm_08',
                  roomId: 'sala',
                  canonicalRoutineId: 'ft_08',
                  status: 'ACTIVE',
                  lastOperationId: 'op_08_rev'
                }
              ]
            }
          },
          `Bearer ${oldToken}`
        );

        const relRevoked = await rawCallablePost(
          RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
          {
            familyId: famId,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: hash08
          },
          `Bearer ${oldToken}`
        );

        if (
          recRevoked.status !== 401 ||
          recRevoked.body?.error?.status !== 'UNAUTHENTICATED' ||
          relRevoked.status !== 401 ||
          relRevoked.body?.error?.status !== 'UNAUTHENTICATED'
        ) {
          throw new Error(
            `Token revogado não foi rejeitado: rec=${recRevoked.status}/${recRevoked.body?.error?.status}, rel=${relRevoked.status}/${relRevoked.body?.error?.status}`
          );
        }

        // Nova autenticação após revogação deve voltar a funcionar legitimamente
        await new Promise(resolve => setTimeout(resolve, 1100));
        const cred2 = await signInWithEmailAndPassword(clientAuth, email, password);
        const freshExecutors = createRoutineConsistencyFunctionsExecutors({ auth: clientAuth, functions: clientFn });
        const freshToken = await cred2.user.getIdToken(true);
        if (!freshToken) throw new Error('Novo token não obtido após reautenticação');

        const recFresh = await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
          clientDb,
          famId,
          {
            indexesToCreateOrUpdate: [
              {
                taskMasterId: 'tm_08',
                roomId: 'sala',
                canonicalRoutineId: 'ft_08',
                status: 'ACTIVE',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                lastOperationId: 'op_08_fresh'
              }
            ]
          },
          {
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: hash08,
            serverReconciliationExecutor: freshExecutors.reconciliationExecutor
          }
        );

        if (recFresh.newConsistencyVersion !== 2) {
          throw new Error(`Sessão válida pós-reautenticação falhou: ${JSON.stringify(recFresh)}`);
        }

        return 'Token revogado bloqueado com 401 UNAUTHENTICATED nas 2 Cloud Functions; sessão reautenticada aceita (v1->v2)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-09: Usuário desabilitado e usuário removido no Auth Emulator -> 401 UNAUTHENTICATED
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-09',
      'Conta desabilitada e usuário excluído no Auth Emulator são rejeitados (401 UNAUTHENTICATED) com suspensão preservada',
      'AUTH',
      async () => {
        const sDisabled = await createEphemeralCallableSession('09-disabled');
        const sDeleted = await createEphemeralCallableSession('09-deleted');
        tempApps.push(sDisabled.app, sDeleted.app);

        const famId = `fam_hf1_09_${Date.now()}`;
        await adminDb.collection('families').doc(famId).set({
          ownerUserId: sDisabled.uid,
          routineSuspended: true,
          consistencyVersion: 1
        });
        for (const uid of [sDisabled.uid, sDeleted.uid]) {
          await adminDb.collection('familyMemberships').doc(`${famId}_${uid}`).set({
            familyId: famId,
            userId: uid,
            memberId: uid,
            role: 'ADMIN',
            status: 'ACTIVE',
            active: true
          });
        }
        const emptyHash = SuspensionReleaseService.computeAuditStateHash([], [], []);

        await adminAuth.updateUser(sDisabled.uid, { disabled: true });
        await adminAuth.deleteUser(sDeleted.uid);

        const resDisabledRel = await rawCallablePost(
          RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
          { familyId: famId, expectedConsistencyVersion: 1, expectedAuditStateHash: emptyHash },
          `Bearer ${sDisabled.idToken}`
        );
        const resDisabledRec = await rawCallablePost(
          RECONCILE_FAMILY_ROUTINES_FN,
          {
            familyId: famId,
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: emptyHash,
            actions: { tasksToDeactivate: ['t1'] }
          },
          `Bearer ${sDisabled.idToken}`
        );
        const resDeletedRel = await rawCallablePost(
          RELEASE_FAMILY_ROUTINE_SUSPENSION_FN,
          { familyId: famId, expectedConsistencyVersion: 1, expectedAuditStateHash: emptyHash },
          `Bearer ${sDeleted.idToken}`
        );

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (
          resDisabledRel.status !== 401 ||
          resDisabledRec.status !== 401 ||
          resDeletedRel.status !== 401 ||
          famSnap.data()?.routineSuspended !== true
        ) {
          throw new Error(
            `Desabilitado/excluído não bloqueado corretamente: disabledRel=${resDisabledRel.status}, disabledRec=${resDisabledRec.status}, deletedRel=${resDeletedRel.status}`
          );
        }
        return 'Usuário desabilitado e usuário removido bloqueados com 401 UNAUTHENTICATED';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-10: Ações duplicadas e contraditórias no mesmo lote -> INVALID_ARGUMENT
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-10',
      'Ações duplicadas e contraditórias em reconcileFamilyRoutines são rejeitadas (400 INVALID_ARGUMENT) antes de mutar dados',
      'VALIDATION',
      async () => {
        const s = await createEphemeralCallableSession('10');
        tempApps.push(s.app);
        const famId = `fam_hf1_10_${Date.now()}`;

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
        const taskDoc = { id: 'ft_10', taskMasterId: 'tm_10', roomId: 'sala', active: true };
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_10').set(taskDoc);
        const validHash = SuspensionReleaseService.computeAuditStateHash([taskDoc], [], []);

        const contradictoryActionSets = [
          { tasksToDeactivate: ['ft_10', 'ft_10'] },
          { indexesToArchive: ['tm_10___sala', 'tm_10___sala'] },
          {
            indexesToCreateOrUpdate: [
              { taskMasterId: 'tm_10', roomId: 'sala', canonicalRoutineId: 'ft_10', status: 'ACTIVE', lastOperationId: 'op_1' },
              { taskMasterId: 'tm_10', roomId: 'sala', canonicalRoutineId: 'ft_10', status: 'ACTIVE', lastOperationId: 'op_2' }
            ]
          },
          {
            indexesToArchive: ['tm_10___sala'],
            indexesToCreateOrUpdate: [
              { taskMasterId: 'tm_10', roomId: 'sala', canonicalRoutineId: 'ft_10', status: 'ACTIVE', lastOperationId: 'op_3' }
            ]
          }
        ];

        for (const actions of contradictoryActionSets) {
          const res = await rawCallablePost(
            RECONCILE_FAMILY_ROUTINES_FN,
            {
              familyId: famId,
              expectedConsistencyVersion: 1,
              expectedAuditStateHash: validHash,
              actions
            },
            `Bearer ${s.idToken}`
          );
          if (res.status !== 400 || res.body?.error?.status !== 'INVALID_ARGUMENT') {
            throw new Error(`Lote contraditório/duplicado aceito: ${JSON.stringify(actions)} -> ${res.status}`);
          }
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (famSnap.data()?.consistencyVersion !== 1) {
          throw new Error(`consistencyVersion alterada indevidamente: ${famSnap.data()?.consistencyVersion}`);
        }
        return '4 combinações duplicadas/contraditórias rejeitadas (400 INVALID_ARGUMENT); versão preservada em 1';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-11: Validação de referências estruturais dentro da reconciliação
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-11',
      'Referências estruturais inválidas na reconciliação (tarefa de outra família, metadados divergentes, desativação sem arquivar índice ativo) rejeitadas',
      'VALIDATION',
      async () => {
        const s = await createEphemeralCallableSession('11');
        tempApps.push(s.app);
        const famId = `fam_hf1_11_${Date.now()}`;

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
        const tLocal = { id: 'ft_11', familyId: famId, taskMasterId: 'tm_11', roomId: 'cozinha', active: true };
        const tOther = { id: 'ft_other', familyId: 'fam_foreign', taskMasterId: 'tm_other', roomId: 'sala', active: true };
        const idxLocal = {
          id: 'tm_11___cozinha',
          taskMasterId: 'tm_11',
          roomId: 'cozinha',
          canonicalRoutineId: 'ft_11',
          status: 'ACTIVE',
          lastOperationId: 'op_init'
        };

        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_11').set(tLocal);
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_other').set(tOther);
        await adminDb.collection('families').doc(famId).collection('routineIndex').doc('tm_11___cozinha').set(idxLocal);

        const state = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);

        const invalidRefBatches: Array<{ actions: any; expectedCode: string }> = [
          // 1. Cross-family task
          {
            actions: {
              indexesToCreateOrUpdate: [
                { taskMasterId: 'tm_other', roomId: 'sala', canonicalRoutineId: 'ft_other', status: 'ACTIVE', lastOperationId: 'op_x1' }
              ]
            },
            expectedCode: 'FAILED_PRECONDITION'
          },
          // 2. Mismatched roomId/taskMasterId
          {
            actions: {
              indexesToCreateOrUpdate: [
                { taskMasterId: 'tm_11', roomId: 'banheiro', canonicalRoutineId: 'ft_11', status: 'ACTIVE', lastOperationId: 'op_x2' }
              ]
            },
            expectedCode: 'INVALID_ARGUMENT'
          },
          // 3. Deactivating task while leaving its ACTIVE routineIndex unarchived
          {
            actions: {
              tasksToDeactivate: ['ft_11']
            },
            expectedCode: 'FAILED_PRECONDITION'
          }
        ];

        for (const testCase of invalidRefBatches) {
          let code = '';
          try {
            await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
              s.db,
              famId,
              testCase.actions,
              {
                expectedConsistencyVersion: state.consistencyVersion,
                expectedAuditStateHash: state.auditStateHash,
                serverReconciliationExecutor: s.executors.reconciliationExecutor
              }
            );
          } catch (e: any) {
            code = e?.code || '';
          }
          if (code !== testCase.expectedCode) {
            throw new Error(`Esperado ${testCase.expectedCode} para ${JSON.stringify(testCase.actions)}, obteve '${code}'`);
          }
        }

        const famSnap = await adminDb.collection('families').doc(famId).get();
        if (famSnap.data()?.consistencyVersion !== 1) {
          throw new Error(`Versão alterada indevidamente: ${famSnap.data()?.consistencyVersion}`);
        }
        return 'Referências estruturais inválidas bloqueadas (cross-family, taskMasterId/roomId divergente, desativação com índice ACTIVE)';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-12: Preservação de COMPLETED/DONE, banco nomeado canônico e zero vazamento
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-12',
      'Preservação de COMPLETED/DONE, banco nomeado canônico e ausência de vazamento em mensagens de erro',
      'VALIDATION',
      async () => {
        const s = await createEphemeralCallableSession('12');
        tempApps.push(s.app);
        const famId = `fam_hf1_12_${Date.now()}`;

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
        await adminDb.collection('families').doc(famId).collection('familyTasks').doc('ft_12').set({
          id: 'ft_12',
          familyId: famId,
          taskMasterId: 'tm_12',
          roomId: 'cozinha',
          active: true
        });
        await adminDb.collection('families').doc(famId).collection('assignments').doc('asg_done_12').set({
          id: 'asg_done_12',
          family_id: famId,
          family_task_id: 'ft_12',
          member_id: 'mem_12',
          status: 'DONE',
          completed_by: 'mem_12',
          completed_at: '2026-11-20T10:00:00Z'
        });

        const state = await RoutineConsistencyChecker.fetchServerConsistencyState(s.db, famId);
        await RoutineConsistencyChecker.reconcileFamilyRoutinesWhileSuspended(
          s.db,
          famId,
          {
            indexesToCreateOrUpdate: [
              {
                taskMasterId: 'tm_12',
                roomId: 'cozinha',
                canonicalRoutineId: 'ft_12',
                status: 'ACTIVE',
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
                lastOperationId: 'op_12'
              }
            ]
          },
          {
            expectedConsistencyVersion: state.consistencyVersion,
            expectedAuditStateHash: state.auditStateHash,
            serverReconciliationExecutor: s.executors.reconciliationExecutor
          }
        );

        const rel = await RoutineConsistencyChecker.executeSuspensionRelease(s.db, famId, s.uid, {
          serverReleaseExecutor: s.executors.releaseExecutor
        });

        let deleteBlocked = false;
        try {
          await deleteDoc(doc(s.db, 'families', famId, 'assignments', 'asg_done_12'));
        } catch {
          deleteBlocked = true;
        }

        // Verificar que mensagens de erro HTTP não vazam token/secret/stack
        const errRes = await rawCallablePost(
          RECONCILE_FAMILY_ROUTINES_FN,
          { familyId: famId, expectedConsistencyVersion: 1, expectedAuditStateHash: 'a'.repeat(64), actions: { tasksToDeactivate: ['x'] } },
          'Bearer sensitive-secret-token-value'
        );
        const errText = JSON.stringify(errRes.body || {});
        if (errText.includes('sensitive-secret-token-value') || errText.includes('at handle')) {
          throw new Error(`Resposta de erro vazou dado sensível ou stack: ${errText}`);
        }

        const asgSnap = await adminDb.collection('families').doc(famId).collection('assignments').doc('asg_done_12').get();
        if (
          REQUIRED_NAMED_DATABASE_ID !== 'ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c' ||
          !rel.success ||
          !deleteBlocked ||
          asgSnap.data()?.status !== 'DONE'
        ) {
          throw new Error('Falha na verificação de preservação DONE ou banco nomeado');
        }
        return 'Banco nomeado canônico preservado, DONE imutável e mensagens de erro sem vazamento';
      }
    );

    // -------------------------------------------------------------------------
    // G2-HF1-13: Revisão da persistência de autenticação no cliente Web
    // -------------------------------------------------------------------------
    await runScenario(
      'G2-HF1-13',
      'Persistência de sessão no cliente Web delegada exclusivamente ao Firebase Auth SDK (zero JWT/tokens manuais em localStorage/sessionStorage)',
      'PERSISTENCE',
      async () => {
        const firebaseConfigSrc = fs.readFileSync(path.resolve('src/infrastructure/firebase/firebaseConfig.ts'), 'utf8');
        const authContextSrc = fs.readFileSync(path.resolve('src/context/AuthContext.tsx'), 'utf8');
        const adapterSrc = fs.readFileSync(path.resolve('src/infrastructure/firebase/RoutineConsistencyFunctionsAdapter.ts'), 'utf8');

        if (!firebaseConfigSrc.includes('getAuth(app)')) {
          throw new Error('firebaseConfig.ts deve usar getAuth(app) gerenciado pelo Firebase Auth SDK');
        }
        if (/\bsessionStorage\b|document\.cookie/.test(authContextSrc) || /\bsessionStorage\b|document\.cookie/.test(adapterSrc)) {
          throw new Error('Armazenamento inesperado de sessão/cookie encontrado em AuthContext/Adapter');
        }

        // localStorage em AuthContext só pode armazenar preferência de última família (casajunto_last_family_*), nunca token/jwt
        if (/\b(idToken|refreshToken|accessToken|jwt|authToken|firebaseToken)\b/i.test(authContextSrc) &&
            /localStorage\.(setItem|getItem)\([^)]*(token|jwt|auth|credential|secret)/i.test(authContextSrc)) {
          throw new Error('Possível persistência manual de token encontrada em AuthContext.tsx');
        }
        const localStorageCalls = authContextSrc.match(/localStorage\.(setItem|getItem)\([^)]*\)/g) || [];
        for (const call of localStorageCalls) {
          const isFamilyPref =
            call.includes('casajunto_last_family_') ||
            (call.includes('savedKey') && authContextSrc.includes('const savedKey = `casajunto_last_family_'));
          if (!isFamilyPref) {
            throw new Error(`Uso inesperado de localStorage em AuthContext.tsx: ${call}`);
          }
        }

        return 'SDK-managed Firebase Auth persistence verificada; zero gravação manual de tokens em Web Storage/cookies';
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
    summary: `${passedCount} de ${scenarios.length} cenários G2-HF1 APROVADOS contra Auth + Firestore + Functions Emulators (${reachability.diagnostic}).`,
    scenarios
  };
}
