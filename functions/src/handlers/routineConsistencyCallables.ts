/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G2
 * Pontos de entrada Cloud Functions HTTPS Callable (v2) autenticados para operações críticas de consistência:
 * - releaseFamilyRoutineSuspension
 * - reconcileFamilyRoutines
 *
 * GARANTIAS DE SEGURANÇA (BLOCOS B, C, D):
 * 1. Nenhuma rota HTTP pública sem autenticação.
 * 2. UID do chamador derivado EXCLUSIVAMENTE da verificação server-side do Firebase ID Token.
 * 3. Nenhuma confiança em callerUid, performedByUid, role, isAdmin, status ou preflightAudit enviados pelo cliente.
 * 4. Validação estrita de payload, formatos, tipos, limites e rejeição de chaves inesperadas antes da transação.
 * 5. Delegação integral para SuspensionReleaseService operando no banco canônico ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c.
 */

import { onCall, HttpsError, CallableRequest } from 'firebase-functions/v2/https';
import type { Auth } from 'firebase-admin/auth';
import type { Firestore } from 'firebase-admin/firestore';
import { getAdminAuth, getAdminFirestore } from '../firebaseAdmin';
import {
  SuspensionReleaseService,
  SuspensionReleaseError,
  ServerSuspensionReleaseResult,
  ServerReconciliationResult,
  ServerReconciliationActions,
  MAX_RECONCILIATION_BATCH_SIZE
} from '../services/suspensionReleaseService';

export interface RoutineConsistencyCallableDeps {
  auth?: Auth;
  firestoreDb?: Firestore;
}

const RELEASE_ALLOWED_KEYS = new Set([
  'familyId',
  'expectedConsistencyVersion',
  'expectedAuditStateHash'
]);

const RECONCILE_ALLOWED_KEYS = new Set([
  'familyId',
  'actions',
  'expectedConsistencyVersion',
  'expectedAuditStateHash'
]);

const RECONCILE_ACTION_ALLOWED_KEYS = new Set([
  'indexesToArchive',
  'indexesToCreateOrUpdate',
  'tasksToDeactivate'
]);

function assertPlainObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpsError('invalid-argument', `${label} deve ser um objeto JSON válido.`, {
      domainCode: 'INVALID_ARGUMENT'
    });
  }
}

function assertAllowedKeysOnly(
  obj: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
  label: string
): void {
  const unexpected = Object.keys(obj).filter(k => !allowedKeys.has(k));
  if (unexpected.length > 0) {
    throw new HttpsError(
      'invalid-argument',
      `Campos não permitidos em ${label}: ${unexpected.join(', ')}.`,
      { domainCode: 'INVALID_ARGUMENT' }
    );
  }
}

function assertSafeId(value: unknown, fieldName: string, maxLength = 128): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value.trim() !== value ||
    value.includes('/') ||
    value.includes('..') ||
    /[\x00-\x1f\x7f\s]/.test(value)
  ) {
    throw new HttpsError('invalid-argument', `${fieldName} ausente ou em formato inválido.`, {
      domainCode: 'INVALID_ARGUMENT'
    });
  }
}

function extractRawBearerToken(request: CallableRequest<unknown>): string | null {
  if (request.auth && typeof (request.auth as any).rawToken === 'string') {
    const t = String((request.auth as any).rawToken).trim();
    if (t.length > 0) return t;
  }

  const rawHeaders = (request as any).rawRequest?.headers;
  const authHeader = rawHeaders?.authorization || rawHeaders?.Authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match && match[1] && match[1].trim().length > 0) {
      return match[1].trim();
    }
  }

  return null;
}

/**
 * Verificação criptográfica, de revogação e de sessão ativa no servidor via Firebase Admin Auth.
 * Usa `verifyIdToken(rawToken, true)` (checkRevoked=true) e valida expiração + disabled/existência
 * inclusive dentro do Firebase Emulator.
 */
export async function verifyAuthenticatedCallableUid(
  request: CallableRequest<unknown>,
  authInstance: Auth = getAdminAuth()
): Promise<string> {
  const rawToken = extractRawBearerToken(request);
  const contextUid = request.auth?.uid;

  if (!contextUid || !rawToken) {
    throw new HttpsError('unauthenticated', 'Autenticação obrigatória via Firebase Auth.', {
      domainCode: 'UNAUTHENTICATED'
    });
  }

  let decoded: { uid?: string; exp?: number };
  try {
    decoded = await authInstance.verifyIdToken(rawToken, true);
  } catch (err: any) {
    const errCode = typeof err?.code === 'string' ? err.code : '';
    if (errCode === 'auth/id-token-revoked') {
      throw new HttpsError('unauthenticated', 'Sessão revogada. Faça login novamente.', {
        domainCode: 'UNAUTHENTICATED'
      });
    }
    if (errCode === 'auth/user-disabled') {
      throw new HttpsError('unauthenticated', 'Conta de usuário desabilitada.', {
        domainCode: 'UNAUTHENTICATED'
      });
    }
    throw new HttpsError('unauthenticated', 'Token de autenticação inválido, revogado ou expirado.', {
      domainCode: 'UNAUTHENTICATED'
    });
  }

  if (!decoded?.uid || decoded.uid !== contextUid) {
    throw new HttpsError('unauthenticated', 'Identidade do token divergente da sessão.', {
      domainCode: 'UNAUTHENTICATED'
    });
  }

  if (typeof decoded.exp === 'number' && decoded.exp * 1000 <= Date.now()) {
    throw new HttpsError('unauthenticated', 'Token de autenticação expirado.', {
      domainCode: 'UNAUTHENTICATED'
    });
  }

  try {
    const userRecord = await authInstance.getUser(decoded.uid);
    if (userRecord.disabled) {
      throw new HttpsError('unauthenticated', 'Conta de usuário desabilitada.', {
        domainCode: 'UNAUTHENTICATED'
      });
    }
  } catch (err) {
    if (err instanceof HttpsError) {
      throw err;
    }
    throw new HttpsError('unauthenticated', 'Usuário autenticado não encontrado.', {
      domainCode: 'UNAUTHENTICATED'
    });
  }

  return decoded.uid;
}

export function mapDomainErrorToHttpsError(err: unknown): HttpsError {
  if (err instanceof HttpsError) {
    return err;
  }

  const domainErr = err as Partial<SuspensionReleaseError> | undefined;
  const code = domainErr?.code;
  const msg = typeof domainErr?.message === 'string' && domainErr.message.length > 0
    ? domainErr.message
    : 'Operação rejeitada pelo servidor.';

  switch (code) {
    case 'UNAUTHENTICATED':
      return new HttpsError('unauthenticated', msg, { domainCode: 'UNAUTHENTICATED' });
    case 'PERMISSION_DENIED':
      return new HttpsError('permission-denied', msg, { domainCode: 'PERMISSION_DENIED' });
    case 'NOT_FOUND':
      return new HttpsError('not-found', msg, { domainCode: 'NOT_FOUND' });
    case 'CONCURRENCY_CONFLICT':
      return new HttpsError('aborted', msg, { domainCode: 'CONCURRENCY_CONFLICT' });
    case 'AUDIT_FAILED':
      return new HttpsError('failed-precondition', msg, { domainCode: 'AUDIT_FAILED' });
    case 'FAILED_PRECONDITION':
      return new HttpsError('failed-precondition', msg, { domainCode: 'FAILED_PRECONDITION' });
    case 'INVALID_ARGUMENT':
      return new HttpsError('invalid-argument', msg, { domainCode: 'INVALID_ARGUMENT' });
    default:
      console.error('[RoutineConsistencyCallables] Erro interno não tratado:', {
        name: (err as Error)?.name || 'UnknownError',
        message: (err as Error)?.message || 'Internal error'
      });
      return new HttpsError(
        'internal',
        'Erro interno ao processar operação de consistência.',
        { domainCode: 'INTERNAL' }
      );
  }
}

export async function handleReleaseFamilyRoutineSuspension(
  request: CallableRequest<unknown>,
  deps: RoutineConsistencyCallableDeps = {}
): Promise<ServerSuspensionReleaseResult> {
  const authInstance = deps.auth || getAdminAuth();
  const firestoreDb = deps.firestoreDb || getAdminFirestore();

  const callerUid = await verifyAuthenticatedCallableUid(request, authInstance);

  assertPlainObject(request.data, 'payload');
  assertAllowedKeysOnly(request.data, RELEASE_ALLOWED_KEYS, 'releaseFamilyRoutineSuspension');

  const { familyId, expectedConsistencyVersion, expectedAuditStateHash } = request.data;
  assertSafeId(familyId, 'familyId', 128);

  if (
    typeof expectedConsistencyVersion !== 'number' ||
    !Number.isInteger(expectedConsistencyVersion) ||
    expectedConsistencyVersion < 1
  ) {
    throw new HttpsError(
      'invalid-argument',
      'expectedConsistencyVersion obrigatório e deve ser um inteiro >= 1.',
      { domainCode: 'INVALID_ARGUMENT' }
    );
  }

  if (typeof expectedAuditStateHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedAuditStateHash)) {
    throw new HttpsError(
      'invalid-argument',
      'expectedAuditStateHash obrigatório e deve ser SHA-256 hex válido de 64 caracteres.',
      { domainCode: 'INVALID_ARGUMENT' }
    );
  }

  try {
    return await SuspensionReleaseService.executeServerSuspensionRelease({
      firestoreDb,
      familyId,
      callerUid,
      expectedConsistencyVersion,
      expectedAuditStateHash
    });
  } catch (err) {
    throw mapDomainErrorToHttpsError(err);
  }
}

export async function handleReconcileFamilyRoutines(
  request: CallableRequest<unknown>,
  deps: RoutineConsistencyCallableDeps = {}
): Promise<ServerReconciliationResult> {
  const authInstance = deps.auth || getAdminAuth();
  const firestoreDb = deps.firestoreDb || getAdminFirestore();

  const callerUid = await verifyAuthenticatedCallableUid(request, authInstance);

  assertPlainObject(request.data, 'payload');
  assertAllowedKeysOnly(request.data, RECONCILE_ALLOWED_KEYS, 'reconcileFamilyRoutines');

  const { familyId, actions, expectedConsistencyVersion, expectedAuditStateHash } = request.data;
  assertSafeId(familyId, 'familyId', 128);

  if (
    typeof expectedConsistencyVersion !== 'number' ||
    !Number.isInteger(expectedConsistencyVersion) ||
    expectedConsistencyVersion < 1
  ) {
    throw new HttpsError(
      'invalid-argument',
      'expectedConsistencyVersion obrigatório e deve ser um inteiro >= 1.',
      { domainCode: 'INVALID_ARGUMENT' }
    );
  }

  if (typeof expectedAuditStateHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedAuditStateHash)) {
    throw new HttpsError(
      'invalid-argument',
      'expectedAuditStateHash obrigatório e deve ser SHA-256 hex válido de 64 caracteres.',
      { domainCode: 'INVALID_ARGUMENT' }
    );
  }

  assertPlainObject(actions, 'actions');
  assertAllowedKeysOnly(actions, RECONCILE_ACTION_ALLOWED_KEYS, 'actions');

  const typedActions = actions as ServerReconciliationActions;
  const totalRequested =
    (Array.isArray(typedActions.tasksToDeactivate) ? typedActions.tasksToDeactivate.length : 0) +
    (Array.isArray(typedActions.indexesToArchive) ? typedActions.indexesToArchive.length : 0) +
    (Array.isArray(typedActions.indexesToCreateOrUpdate) ? typedActions.indexesToCreateOrUpdate.length : 0);

  if (totalRequested === 0) {
    throw new HttpsError(
      'invalid-argument',
      'Reconciliação rejeitada: informe ao menos uma ação explícita permitida.',
      { domainCode: 'INVALID_ARGUMENT' }
    );
  }

  if (totalRequested > MAX_RECONCILIATION_BATCH_SIZE) {
    throw new HttpsError(
      'invalid-argument',
      `Limite máximo de operações por reconciliação excedido (${MAX_RECONCILIATION_BATCH_SIZE}).`,
      { domainCode: 'INVALID_ARGUMENT' }
    );
  }

  try {
    return await SuspensionReleaseService.executeServerReconciliation({
      firestoreDb,
      familyId,
      callerUid,
      expectedConsistencyVersion,
      expectedAuditStateHash,
      actions: typedActions
    });
  } catch (err) {
    throw mapDomainErrorToHttpsError(err);
  }
}

export const releaseFamilyRoutineSuspension = onCall(
  {
    region: 'us-central1',
    cors: true
  },
  async (request) => handleReleaseFamilyRoutineSuspension(request)
);

export const reconcileFamilyRoutines = onCall(
  {
    region: 'us-central1',
    cors: true
  },
  async (request) => handleReconcileFamilyRoutines(request)
);
