/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G2
 * Testes unitários de contrato e segurança dos handlers Callable (routineConsistencyCallables.ts).
 * Valida rejeição de autenticação ausente/expirada/inválida, payloads adulterados, chaves proibidas e mapeamento de erros.
 */

import { HttpsError } from 'firebase-functions/v2/https';
import {
  handleReleaseFamilyRoutineSuspension,
  handleReconcileFamilyRoutines,
  mapDomainErrorToHttpsError
} from '../handlers/routineConsistencyCallables';
import { SuspensionReleaseError } from '../services/suspensionReleaseService';

export async function runRoutineConsistencyCallablesTests(): Promise<{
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
      results.push({ testName: `G2-Callables ${id}: ${name}`, passed: true });
    } catch (err: any) {
      failed++;
      results.push({
        testName: `G2-Callables ${id}: ${name}`,
        passed: false,
        message: err?.message || String(err)
      });
    }
  }

  const validHash = 'a'.repeat(64);
  const fakeAuthValid = (uid: string, expOffsetSec = 3600, disabled = false) =>
    ({
      verifyIdToken: async (token: string, _checkRevoked?: boolean) => {
        if (token !== 'valid-token') throw new Error('invalid token');
        return { uid, exp: Math.floor(Date.now() / 1000) + expOffsetSec };
      },
      getUser: async (u: string) => ({ uid: u, disabled })
    }) as any;

  await record('CF-01', 'rejeita chamada sem token ou sem request.auth com unauthenticated', async () => {
    let code = '';
    try {
      await handleReleaseFamilyRoutineSuspension(
        {
          data: { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
          acceptsStreaming: false,
          rawRequest: { headers: {} }
        } as any,
        { auth: fakeAuthValid('u1'), firestoreDb: {} as any }
      );
    } catch (e: any) {
      code = e?.code || '';
    }
    if (code !== 'unauthenticated') {
      throw new Error(`Esperado unauthenticated, obteve '${code}'`);
    }
  });

  await record('CF-02', 'rejeita token expirado mesmo quando context.auth foi decodificado pelo runtime', async () => {
    let code = '';
    try {
      await handleReleaseFamilyRoutineSuspension(
        {
          auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
          data: { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
          acceptsStreaming: false,
          rawRequest: { headers: { authorization: 'Bearer valid-token' } }
        } as any,
        { auth: fakeAuthValid('u1', -60), firestoreDb: {} as any }
      );
    } catch (e: any) {
      code = e?.code || '';
    }
    if (code !== 'unauthenticated') {
      throw new Error(`Esperado unauthenticated para token expirado, obteve '${code}'`);
    }
  });

  await record('CF-03', 'rejeita usuário desabilitado no Auth com unauthenticated', async () => {
    let code = '';
    try {
      await handleReconcileFamilyRoutines(
        {
          auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
          data: {
            familyId: 'fam1',
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: validHash,
            actions: { tasksToDeactivate: ['t1'] }
          },
          acceptsStreaming: false,
          rawRequest: { headers: { authorization: 'Bearer valid-token' } }
        } as any,
        { auth: fakeAuthValid('u1', 3600, true), firestoreDb: {} as any }
      );
    } catch (e: any) {
      code = e?.code || '';
    }
    if (code !== 'unauthenticated') {
      throw new Error(`Esperado unauthenticated para conta desabilitada, obteve '${code}'`);
    }
  });

  await record('CF-04', 'rejeita payloads adulterados com callerUid, role, isAdmin ou AUDIT_PASSED fake', async () => {
    const spoofedPayloads = [
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, callerUid: 'victim' },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, role: 'ADMIN' },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, isAdmin: true },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, status: 'AUDIT_PASSED' },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, preflightAudit: { isConsistent: true } }
    ];

    for (const payload of spoofedPayloads) {
      let code = '';
      try {
        await handleReleaseFamilyRoutineSuspension(
          {
            auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
            data: payload,
            acceptsStreaming: false,
            rawRequest: { headers: { authorization: 'Bearer valid-token' } }
          } as any,
          { auth: fakeAuthValid('u1'), firestoreDb: {} as any }
        );
      } catch (e: any) {
        code = e?.code || '';
      }
      if (code !== 'invalid-argument') {
        throw new Error(`Payload adulterado não foi rejeitado com invalid-argument: ${JSON.stringify(payload)} -> ${code}`);
      }
    }
  });

  await record('CF-05', 'rejeita familyId inválido, hash ausente/malformado e expectedConsistencyVersion ausente', async () => {
    const invalidCases = [
      { familyId: '../other', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
      { familyId: 'fam/sub', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
      { familyId: 'fam1', expectedConsistencyVersion: 0, expectedAuditStateHash: validHash },
      { familyId: 'fam1', expectedAuditStateHash: validHash },
      { familyId: 'fam1', expectedConsistencyVersion: 1 },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: 'xyz' }
    ];

    for (const payload of invalidCases) {
      let code = '';
      try {
        await handleReleaseFamilyRoutineSuspension(
          {
            auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
            data: payload,
            acceptsStreaming: false,
            rawRequest: { headers: { authorization: 'Bearer valid-token' } }
          } as any,
          { auth: fakeAuthValid('u1'), firestoreDb: {} as any }
        );
      } catch (e: any) {
        code = e?.code || '';
      }
      if (code !== 'invalid-argument') {
        throw new Error(`Caso inválido deveria retornar invalid-argument: ${JSON.stringify(payload)} -> ${code}`);
      }
    }
  });

  await record('CF-06', 'rejeita reconciliação vazia, sem versão/hash obrigatórios ou com chave desconhecida antes de tocar no banco', async () => {
    const invalidReconcile = [
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, actions: {} },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, actions: { routineSuspended: false } },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash, actions: { tasksToDeactivate: ['t1'] }, callerUid: 'admin_spoof' },
      { familyId: 'fam1', expectedAuditStateHash: validHash, actions: { tasksToDeactivate: ['t1'] } },
      { familyId: 'fam1', expectedConsistencyVersion: 0, expectedAuditStateHash: validHash, actions: { tasksToDeactivate: ['t1'] } },
      { familyId: 'fam1', expectedConsistencyVersion: 1.5, expectedAuditStateHash: validHash, actions: { tasksToDeactivate: ['t1'] } },
      { familyId: 'fam1', expectedConsistencyVersion: 1, actions: { tasksToDeactivate: ['t1'] } },
      { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: 'bad-hash', actions: { tasksToDeactivate: ['t1'] } }
    ];

    for (const payload of invalidReconcile) {
      let code = '';
      try {
        await handleReconcileFamilyRoutines(
          {
            auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
            data: payload,
            acceptsStreaming: false,
            rawRequest: { headers: { authorization: 'Bearer valid-token' } }
          } as any,
          { auth: fakeAuthValid('u1'), firestoreDb: {} as any }
        );
      } catch (e: any) {
        code = e?.code || '';
      }
      if (code !== 'invalid-argument') {
        throw new Error(`Reconciliação inválida deveria retornar invalid-argument: ${JSON.stringify(payload)} -> ${code}`);
      }
    }
  });

  await record('CF-07', 'mapeia erros de domínio deterministicamente para HttpsError sem vazar internos', () => {
    const cases: Array<[SuspensionReleaseError['code'], string, string]> = [
      ['UNAUTHENTICATED', 'unauthenticated', 'UNAUTHENTICATED'],
      ['PERMISSION_DENIED', 'permission-denied', 'PERMISSION_DENIED'],
      ['NOT_FOUND', 'not-found', 'NOT_FOUND'],
      ['CONCURRENCY_CONFLICT', 'aborted', 'CONCURRENCY_CONFLICT'],
      ['AUDIT_FAILED', 'failed-precondition', 'AUDIT_FAILED'],
      ['FAILED_PRECONDITION', 'failed-precondition', 'FAILED_PRECONDITION'],
      ['INVALID_ARGUMENT', 'invalid-argument', 'INVALID_ARGUMENT']
    ];

    for (const [domainCode, expectedHttpsCode, expectedDetail] of cases) {
      const mapped = mapDomainErrorToHttpsError(new SuspensionReleaseError(domainCode, 'msg'));
      if (!(mapped instanceof HttpsError) || mapped.code !== expectedHttpsCode) {
        throw new Error(`Mapeamento inválido para ${domainCode}: ${mapped.code}`);
      }
      if ((mapped.details as any)?.domainCode !== expectedDetail) {
        throw new Error(`domainCode divergente para ${domainCode}`);
      }
    }

    const internalMapped = mapDomainErrorToHttpsError(new Error('secret internal stack'));
    if (internalMapped.code !== 'internal' || internalMapped.message.includes('secret')) {
      throw new Error('Erro interno não foi sanitizado corretamente');
    }
  });

  await record('CF-08', 'verifica revogação explicitamente com checkRevoked=true em ambas as Callables', async () => {
    const checkRevokedCalls: boolean[] = [];
    const revokedAuth = {
      verifyIdToken: async (_token: string, checkRevoked?: boolean) => {
        checkRevokedCalls.push(Boolean(checkRevoked));
        const err: any = new Error('Token revoked');
        err.code = 'auth/id-token-revoked';
        throw err;
      },
      getUser: async (u: string) => ({ uid: u, disabled: false })
    } as any;

    let relCode = '';
    try {
      await handleReleaseFamilyRoutineSuspension(
        {
          auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
          data: { familyId: 'fam1', expectedConsistencyVersion: 1, expectedAuditStateHash: validHash },
          acceptsStreaming: false,
          rawRequest: { headers: { authorization: 'Bearer valid-token' } }
        } as any,
        { auth: revokedAuth, firestoreDb: {} as any }
      );
    } catch (e: any) {
      relCode = e?.code || '';
    }

    let recCode = '';
    try {
      await handleReconcileFamilyRoutines(
        {
          auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
          data: {
            familyId: 'fam1',
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: validHash,
            actions: { tasksToDeactivate: ['t1'] }
          },
          acceptsStreaming: false,
          rawRequest: { headers: { authorization: 'Bearer valid-token' } }
        } as any,
        { auth: revokedAuth, firestoreDb: {} as any }
      );
    } catch (e: any) {
      recCode = e?.code || '';
    }

    if (
      checkRevokedCalls.length !== 2 ||
      checkRevokedCalls.some(v => v !== true) ||
      relCode !== 'unauthenticated' ||
      recCode !== 'unauthenticated'
    ) {
      throw new Error(
        `Revogação não verificada corretamente: calls=${JSON.stringify(checkRevokedCalls)}, rel=${relCode}, rec=${recCode}`
      );
    }
  });

  await record('CF-09', 'rejeita usuário excluído/inexistente no Auth (getUser falha) com unauthenticated', async () => {
    const missingUserAuth = {
      verifyIdToken: async () => ({ uid: 'deleted_u', exp: Math.floor(Date.now() / 1000) + 3600 }),
      getUser: async () => {
        const err: any = new Error('user not found');
        err.code = 'auth/user-not-found';
        throw err;
      }
    } as any;

    let code = '';
    try {
      await handleReconcileFamilyRoutines(
        {
          auth: { uid: 'deleted_u', token: { uid: 'deleted_u' }, rawToken: 'valid-token' },
          data: {
            familyId: 'fam1',
            expectedConsistencyVersion: 1,
            expectedAuditStateHash: validHash,
            actions: { tasksToDeactivate: ['t1'] }
          },
          acceptsStreaming: false,
          rawRequest: { headers: { authorization: 'Bearer valid-token' } }
        } as any,
        { auth: missingUserAuth, firestoreDb: {} as any }
      );
    } catch (e: any) {
      code = e?.code || '';
    }
    if (code !== 'unauthenticated') {
      throw new Error(`Usuário removido deveria retornar unauthenticated, obteve '${code}'`);
    }
  });

  await record('CF-10', 'rejeita ações duplicadas e contraditórias em handleReconcileFamilyRoutines com invalid-argument', async () => {
    const contradictoryPayloads = [
      {
        familyId: 'fam1',
        expectedConsistencyVersion: 1,
        expectedAuditStateHash: validHash,
        actions: { tasksToDeactivate: ['ft_1', 'ft_1'] }
      },
      {
        familyId: 'fam1',
        expectedConsistencyVersion: 1,
        expectedAuditStateHash: validHash,
        actions: { indexesToArchive: ['tm_1___sala', 'tm_1___sala'] }
      },
      {
        familyId: 'fam1',
        expectedConsistencyVersion: 1,
        expectedAuditStateHash: validHash,
        actions: {
          indexesToCreateOrUpdate: [
            { taskMasterId: 'tm_1', roomId: 'sala', canonicalRoutineId: 'ft_1', status: 'ACTIVE', lastOperationId: 'op1' },
            { taskMasterId: 'tm_1', roomId: 'sala', canonicalRoutineId: 'ft_2', status: 'ACTIVE', lastOperationId: 'op2' }
          ]
        }
      },
      {
        familyId: 'fam1',
        expectedConsistencyVersion: 1,
        expectedAuditStateHash: validHash,
        actions: {
          indexesToArchive: ['tm_1___sala'],
          indexesToCreateOrUpdate: [
            { taskMasterId: 'tm_1', roomId: 'sala', canonicalRoutineId: 'ft_1', status: 'ACTIVE', lastOperationId: 'op1' }
          ]
        }
      }
    ];

    for (const payload of contradictoryPayloads) {
      let code = '';
      try {
        await handleReconcileFamilyRoutines(
          {
            auth: { uid: 'u1', token: { uid: 'u1' }, rawToken: 'valid-token' },
            data: payload,
            acceptsStreaming: false,
            rawRequest: { headers: { authorization: 'Bearer valid-token' } }
          } as any,
          { auth: fakeAuthValid('u1'), firestoreDb: {} as any }
        );
      } catch (e: any) {
        code = e?.code || '';
      }
      if (code !== 'invalid-argument') {
        throw new Error(`Lote contraditório/duplicado não retornou invalid-argument: obteve '${code}'`);
      }
    }
  });

  return { passed, failed, results };
}
