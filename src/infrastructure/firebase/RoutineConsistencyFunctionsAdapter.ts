/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G2 (BLOCO E)
 * Adaptador Frontend Autenticado para Cloud Functions Callable (releaseFamilyRoutineSuspension & reconcileFamilyRoutines).
 *
 * GARANTIAS DE SEGURANÇA:
 * 1. Utiliza exclusivamente o SDK Web do Firebase Auth + HTTPS Callable (`httpsCallable`).
 * 2. Sem dependências de SDK administrativo/servidor no código do cliente.
 * 3. Sem persistência de tokens em armazenamento web do navegador.
 * 4. Nunca envia `callerUid`, `performedByUid`, `role`, `isAdmin`, `status`, ou `preflightAudit` como claims confiáveis.
 * 5. Fail-closed: em caso de endpoint indisponível, rede offline, sessão expirada ou rejeição do servidor,
 *    NUNCA faz fallback para escritas diretas no Firestore.
 */

import type { Auth } from 'firebase/auth';
import { httpsCallable, type Functions, type FunctionsError } from 'firebase/functions';
import {
  RoutineConsistencyChecker,
  type ConsistencyAuditResult,
  type ServerSuspensionReleaseExecutor,
  type ServerReconciliationExecutor
} from '../../domain/routine/routineConsistencyChecker';
import type { RoutineIndexDoc } from '../../domain/routine/transactionalTypes';
import { auth as defaultAuth, functions as defaultFunctions } from './firebaseConfig';

export const RELEASE_FAMILY_ROUTINE_SUSPENSION_FN = 'releaseFamilyRoutineSuspension';
export const RECONCILE_FAMILY_ROUTINES_FN = 'reconcileFamilyRoutines';

export type RoutineConsistencyRemoteErrorCode =
  | 'UNAUTHENTICATED'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'CONCURRENCY_CONFLICT'
  | 'AUDIT_FAILED'
  | 'FAILED_PRECONDITION'
  | 'INVALID_ARGUMENT'
  | 'BACKEND_UNAVAILABLE';

export class RoutineConsistencyTransportError extends Error {
  public readonly code: RoutineConsistencyRemoteErrorCode;
  public readonly rawCode?: string;

  constructor(code: RoutineConsistencyRemoteErrorCode, message: string, rawCode?: string) {
    super(message);
    this.name = 'RoutineConsistencyTransportError';
    this.code = code;
    this.rawCode = rawCode;
  }
}

interface ReleaseCallableRequestPayload {
  familyId: string;
  expectedConsistencyVersion: number;
  expectedAuditStateHash: string;
}

interface ReleaseCallableResponsePayload {
  success: boolean;
  auditId: string;
  consistencyVersion: number;
  releasedConsistencyVersion: number;
  auditStateHash: string;
  audit?: ConsistencyAuditResult;
}

interface ReconcileCallableRequestPayload {
  familyId: string;
  expectedConsistencyVersion: number;
  expectedAuditStateHash: string;
  actions: {
    indexesToArchive?: string[];
    indexesToCreateOrUpdate?: RoutineIndexDoc[];
    tasksToDeactivate?: string[];
  };
}

interface ReconcileCallableResponsePayload {
  reconciledCount: number;
  previousConsistencyVersion: number;
  newConsistencyVersion: number;
  auditStateHash?: string;
}

export function normalizeRoutineConsistencyCallableError(
  err: unknown
): RoutineConsistencyTransportError {
  if (err instanceof RoutineConsistencyTransportError) {
    return err;
  }

  const fnErr = err as Partial<FunctionsError> & {
    details?: { domainCode?: string };
    message?: string;
  };
  const rawCode = typeof fnErr?.code === 'string' ? fnErr.code : '';
  const domainCode =
    typeof fnErr?.details?.domainCode === 'string' ? fnErr.details.domainCode : '';
  const rawMessage = typeof fnErr?.message === 'string' ? fnErr.message : String(err || '');

  if (rawCode === 'functions/unauthenticated' || domainCode === 'UNAUTHENTICATED') {
    return new RoutineConsistencyTransportError(
      'UNAUTHENTICATED',
      'Sessão de autenticação ausente ou expirada. Faça login novamente antes de executar esta operação.',
      rawCode
    );
  }

  if (rawCode === 'functions/permission-denied' || domainCode === 'PERMISSION_DENIED') {
    return new RoutineConsistencyTransportError(
      'PERMISSION_DENIED',
      rawMessage || 'Acesso negado: apenas um ADMIN ativo desta família pode executar esta operação.',
      rawCode
    );
  }

  if (rawCode === 'functions/not-found' || domainCode === 'NOT_FOUND') {
    return new RoutineConsistencyTransportError(
      'NOT_FOUND',
      rawMessage || 'Família ou recurso solicitado não encontrado no servidor.',
      rawCode
    );
  }

  if (rawCode === 'functions/aborted' || domainCode === 'CONCURRENCY_CONFLICT') {
    return new RoutineConsistencyTransportError(
      'CONCURRENCY_CONFLICT',
      rawMessage ||
        'Conflito de concorrência detectado no servidor. Recarregue o estado e reexecute a auditoria antes de tentar novamente.',
      rawCode
    );
  }

  if (domainCode === 'AUDIT_FAILED') {
    return new RoutineConsistencyTransportError(
      'AUDIT_FAILED',
      rawMessage || 'Auditoria estrutural falhou no servidor. A suspensão permanece ativa.',
      rawCode
    );
  }

  if (rawCode === 'functions/failed-precondition' || domainCode === 'FAILED_PRECONDITION') {
    return new RoutineConsistencyTransportError(
      'FAILED_PRECONDITION',
      rawMessage || 'Pré-condição operacional não atendida no servidor.',
      rawCode
    );
  }

  if (rawCode === 'functions/invalid-argument' || domainCode === 'INVALID_ARGUMENT') {
    return new RoutineConsistencyTransportError(
      'INVALID_ARGUMENT',
      rawMessage || 'Parâmetros inválidos enviados ao serviço de consistência.',
      rawCode
    );
  }

  if (rawCode === 'functions/deadline-exceeded' || rawCode === 'functions/unavailable') {
    return new RoutineConsistencyTransportError(
      'BACKEND_UNAVAILABLE',
      'Tempo esgotado ou serviço indisponível (rollback NÃO assumido). Releia o estado autoritativo no servidor via fetchServerConsistencyState antes de tentar novamente.',
      rawCode
    );
  }

  return new RoutineConsistencyTransportError(
    'BACKEND_UNAVAILABLE',
    `Serviço confiável de consistência indisponível (fail-closed, sem fallback local; releia o estado no servidor antes de retentar): ${rawMessage || 'endpoint inacessível'}`,
    rawCode || 'unavailable'
  );
}

async function ensureActiveAuthenticatedSession(auth: Auth): Promise<void> {
  const user = auth.currentUser;
  if (!user) {
    throw new RoutineConsistencyTransportError(
      'UNAUTHENTICATED',
      'Nenhum usuário autenticado no Firebase Auth. Faça login antes de acionar a Cloud Function.'
    );
  }

  try {
    const token = await user.getIdToken();
    if (!token || typeof token !== 'string' || token.trim() === '') {
      throw new RoutineConsistencyTransportError(
        'UNAUTHENTICATED',
        'Não foi possível obter um ID token válido da sessão atual.'
      );
    }
  } catch (err) {
    if (err instanceof RoutineConsistencyTransportError) {
      throw err;
    }
    throw new RoutineConsistencyTransportError(
      'UNAUTHENTICATED',
      'Sessão expirada ou inválida ao renovar credenciais. Reautentique-se.'
    );
  }
}

export function createRoutineConsistencyFunctionsExecutors(deps: {
  auth: Auth;
  functions: Functions;
}): {
  releaseExecutor: ServerSuspensionReleaseExecutor;
  reconciliationExecutor: ServerReconciliationExecutor;
} {
  const { auth, functions } = deps;

  const releaseExecutor: ServerSuspensionReleaseExecutor = async (params) => {
    await ensureActiveAuthenticatedSession(auth);

    if (!params?.familyId || typeof params.familyId !== 'string' || params.familyId.trim() === '') {
      throw new RoutineConsistencyTransportError('INVALID_ARGUMENT', 'familyId inválido.');
    }
    if (
      typeof params.expectedConsistencyVersion !== 'number' ||
      !Number.isInteger(params.expectedConsistencyVersion) ||
      params.expectedConsistencyVersion < 1
    ) {
      throw new RoutineConsistencyTransportError(
        'INVALID_ARGUMENT',
        'expectedConsistencyVersion obrigatório e deve ser inteiro >= 1.'
      );
    }
    if (
      typeof params.expectedAuditStateHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(params.expectedAuditStateHash)
    ) {
      throw new RoutineConsistencyTransportError(
        'INVALID_ARGUMENT',
        'expectedAuditStateHash obrigatório em formato SHA-256 hex válido.'
      );
    }

    // Enviar estritamente os identificadores esperados; nunca enviar performedByUid, role, isAdmin ou preflightAudit.
    const wirePayload: ReleaseCallableRequestPayload = {
      familyId: params.familyId,
      expectedConsistencyVersion: params.expectedConsistencyVersion,
      expectedAuditStateHash: params.expectedAuditStateHash
    };

    try {
      const callable = httpsCallable<ReleaseCallableRequestPayload, ReleaseCallableResponsePayload>(
        functions,
        RELEASE_FAMILY_ROUTINE_SUSPENSION_FN
      );
      const response = await callable(wirePayload);
      const data = response?.data;

      if (!data || data.success !== true || typeof data.auditId !== 'string' || !data.auditId) {
        throw new RoutineConsistencyTransportError(
          'BACKEND_UNAVAILABLE',
          'Resposta inválida do servidor ao liberar suspensão (fail-closed).'
        );
      }

      return {
        success: true,
        auditId: data.auditId,
        audit: data.audit
      };
    } catch (err) {
      throw normalizeRoutineConsistencyCallableError(err);
    }
  };

  const reconciliationExecutor: ServerReconciliationExecutor = async (params) => {
    await ensureActiveAuthenticatedSession(auth);

    if (!params?.familyId || typeof params.familyId !== 'string' || params.familyId.trim() === '') {
      throw new RoutineConsistencyTransportError('INVALID_ARGUMENT', 'familyId inválido.');
    }
    if (
      typeof params.expectedConsistencyVersion !== 'number' ||
      !Number.isInteger(params.expectedConsistencyVersion) ||
      params.expectedConsistencyVersion < 1
    ) {
      throw new RoutineConsistencyTransportError(
        'INVALID_ARGUMENT',
        'expectedConsistencyVersion obrigatório e deve ser inteiro >= 1.'
      );
    }
    if (
      typeof params.expectedAuditStateHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(params.expectedAuditStateHash)
    ) {
      throw new RoutineConsistencyTransportError(
        'INVALID_ARGUMENT',
        'expectedAuditStateHash obrigatório em formato SHA-256 hex válido.'
      );
    }
    if (!params.actions || typeof params.actions !== 'object' || Array.isArray(params.actions)) {
      throw new RoutineConsistencyTransportError(
        'INVALID_ARGUMENT',
        'Ações de reconciliação ausentes.'
      );
    }

    const wirePayload: ReconcileCallableRequestPayload = {
      familyId: params.familyId,
      expectedConsistencyVersion: params.expectedConsistencyVersion,
      expectedAuditStateHash: params.expectedAuditStateHash,
      actions: params.actions
    };

    try {
      const callable = httpsCallable<
        ReconcileCallableRequestPayload,
        ReconcileCallableResponsePayload
      >(functions, RECONCILE_FAMILY_ROUTINES_FN);
      const response = await callable(wirePayload);
      const data = response?.data;

      if (
        !data ||
        typeof data.reconciledCount !== 'number' ||
        typeof data.newConsistencyVersion !== 'number'
      ) {
        throw new RoutineConsistencyTransportError(
          'BACKEND_UNAVAILABLE',
          'Resposta inválida do servidor durante reconciliação (fail-closed).'
        );
      }

      return {
        reconciledCount: data.reconciledCount,
        newConsistencyVersion: data.newConsistencyVersion,
        auditStateHash: data.auditStateHash
      };
    } catch (err) {
      throw normalizeRoutineConsistencyCallableError(err);
    }
  };

  return {
    releaseExecutor,
    reconciliationExecutor
  };
}

export function registerDefaultRoutineConsistencyExecutors(deps?: {
  auth?: Auth;
  functions?: Functions;
}): {
  releaseExecutor: ServerSuspensionReleaseExecutor;
  reconciliationExecutor: ServerReconciliationExecutor;
} {
  const executors = createRoutineConsistencyFunctionsExecutors({
    auth: deps?.auth || defaultAuth,
    functions: deps?.functions || defaultFunctions
  });
  RoutineConsistencyChecker.setServerReleaseExecutor(executors.releaseExecutor);
  RoutineConsistencyChecker.setServerReconciliationExecutor(executors.reconciliationExecutor);
  return executors;
}
