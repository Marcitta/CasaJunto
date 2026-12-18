/**
 * CasaJunto — Helpers puros de reconciliação de estado e mensagens de erro amigáveis.
 * Garante rollback granular apenas no registro que falhou, preservando alterações concorrentes
 * em outros registros da lista local.
 */

import { ProtectedTime, Task } from '../types';

export interface AppFeedbackMessage {
  id: string;
  type: 'error' | 'info' | 'success';
  title: string;
  message: string;
}

export function formatPersistenceErrorMessage(error: unknown, fallbackMessage: string): string {
  const errObj = error as { code?: string; message?: string } | null | undefined;
  const code = typeof errObj?.code === 'string' ? errObj.code.toLowerCase() : '';
  const msg = typeof errObj?.message === 'string' ? errObj.message : '';

  if (code.includes('permission-denied') || msg.toLowerCase().includes('permission-denied') || msg.toLowerCase().includes('missing or insufficient permissions')) {
    return 'Você não tem permissão para realizar esta alteração no servidor.';
  }
  if (code.includes('not-found') || msg.toLowerCase().includes('no document to update')) {
    return 'O registro não foi encontrado no servidor. A lista foi sincronizada com o estado persistido.';
  }
  if (code.includes('unavailable') || code.includes('network') || msg.toLowerCase().includes('offline')) {
    return 'Sem conexão com o servidor no momento. A alteração não foi confirmada e o estado anterior foi restaurado.';
  }
  if (code.includes('unauthenticated')) {
    return 'Sua sessão expirou. Faça login novamente para salvar alterações.';
  }

  return fallbackMessage;
}

export function reconcileUpdateTaskRollback(
  prevTasks: Task[],
  taskId: string,
  authoritativeOrPreviousTask: Task | undefined
): Task[] {
  if (!authoritativeOrPreviousTask) {
    return prevTasks;
  }
  const exists = prevTasks.some(t => t.id === taskId);
  if (!exists) {
    return [...prevTasks, authoritativeOrPreviousTask];
  }
  return prevTasks.map(t => (t.id === taskId ? authoritativeOrPreviousTask : t));
}

export function reconcileDeleteTaskRollback(
  prevTasks: Task[],
  taskId: string,
  authoritativeOrPreviousTask: Task | undefined,
  preferredIndex?: number
): Task[] {
  if (!authoritativeOrPreviousTask) {
    return prevTasks;
  }
  const existingIdx = prevTasks.findIndex(t => t.id === taskId);
  if (existingIdx >= 0) {
    return prevTasks.map(t => (t.id === taskId ? authoritativeOrPreviousTask : t));
  }
  if (typeof preferredIndex === 'number' && preferredIndex >= 0 && preferredIndex <= prevTasks.length) {
    const next = [...prevTasks];
    next.splice(preferredIndex, 0, authoritativeOrPreviousTask);
    return next;
  }
  return [...prevTasks, authoritativeOrPreviousTask];
}

export function reconcileAddProtectedTimeRollback(
  prevList: ProtectedTime[],
  tempId: string
): ProtectedTime[] {
  return prevList.filter(pt => pt.id !== tempId);
}

export function reconcileUpdateProtectedTimeRollback(
  prevList: ProtectedTime[],
  id: string,
  authoritativeOrPreviousPt: ProtectedTime | undefined
): ProtectedTime[] {
  if (!authoritativeOrPreviousPt) {
    return prevList;
  }
  const exists = prevList.some(pt => pt.id === id);
  if (!exists) {
    return [...prevList, authoritativeOrPreviousPt];
  }
  return prevList.map(pt => (pt.id === id ? authoritativeOrPreviousPt : pt));
}

export function reconcileDeleteProtectedTimeRollback(
  prevList: ProtectedTime[],
  id: string,
  authoritativeOrPreviousPt: ProtectedTime | undefined,
  preferredIndex?: number
): ProtectedTime[] {
  if (!authoritativeOrPreviousPt) {
    return prevList;
  }
  const existingIdx = prevList.findIndex(pt => pt.id === id);
  if (existingIdx >= 0) {
    return prevList.map(pt => (pt.id === id ? authoritativeOrPreviousPt : pt));
  }
  if (typeof preferredIndex === 'number' && preferredIndex >= 0 && preferredIndex <= prevList.length) {
    const next = [...prevList];
    next.splice(preferredIndex, 0, authoritativeOrPreviousPt);
    return next;
  }
  return [...prevList, authoritativeOrPreviousPt];
}
