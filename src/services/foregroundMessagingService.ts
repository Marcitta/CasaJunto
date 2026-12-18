/**
 * CasaJunto — Foreground FCM Listener Singleton
 * Garante registro único de onMessage em foreground, remoção limpa no logout/unmount
 * e deduplicação contra notificações repetidas enquanto o app está aberto.
 */

import { onMessage as firebaseOnMessage, Messaging, MessagePayload, Unsubscribe } from 'firebase/messaging';
import { getFirebaseMessaging } from '../infrastructure/firebase/firebaseConfig';

export interface ForegroundAlertPayload {
  id: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  receivedAt: number;
}

export interface SubscribeForegroundParams {
  userId: string;
  onMessageAlert: (alert: ForegroundAlertPayload) => void;
  getMessagingFn?: () => Promise<Messaging | null>;
  onMessageFn?: (messaging: Messaging, nextOrObserver: (payload: MessagePayload) => void) => Unsubscribe;
  nowFn?: () => number;
  dedupeWindowMs?: number;
}

const DEFAULT_DEDUPE_WINDOW_MS = 60_000;

export class ForegroundMessagingService {
  private static activeToken: symbol | null = null;
  private static activeUnsubscribe: (() => void) | null = null;
  private static activeListenerAttached = false;
  private static recentMessageMap: Map<string, number> = new Map();

  public static buildDedupeKey(payload: MessagePayload): string {
    const anyPayload = payload as any;
    const data = payload?.data || {};
    if (typeof anyPayload?.messageId === 'string' && anyPayload.messageId.trim()) {
      return anyPayload.messageId.trim();
    }
    if (typeof anyPayload?.fcmMessageId === 'string' && anyPayload.fcmMessageId.trim()) {
      return anyPayload.fcmMessageId.trim();
    }
    if (typeof data.idempotencyKey === 'string' && data.idempotencyKey.trim()) {
      return data.idempotencyKey.trim();
    }
    if (typeof data.type === 'string' && typeof data.assignmentId === 'string' && data.assignmentId.trim()) {
      return `${data.type}:${data.assignmentId.trim()}`;
    }
    const title = payload?.notification?.title || data.title || 'CasaJunto';
    const body = payload?.notification?.body || data.body || '';
    return `${title}::${body}`;
  }

  public static subscribeForegroundMessages(params: SubscribeForegroundParams): () => void {
    const {
      userId,
      onMessageAlert,
      getMessagingFn = getFirebaseMessaging,
      onMessageFn = firebaseOnMessage,
      nowFn = () => Date.now(),
      dedupeWindowMs = DEFAULT_DEDUPE_WINDOW_MS
    } = params;

    if (!userId || userId.trim() === '') {
      return () => {};
    }

    // Garante no máximo 1 registro ativo por vez
    if (this.activeUnsubscribe) {
      try {
        this.activeUnsubscribe();
      } catch {
        // noop
      }
    }

    const token = Symbol('fg-messaging-listener');
    this.activeToken = token;

    let cancelled = false;
    let firebaseUnsub: Unsubscribe | null = null;

    const cleanup = () => {
      if (cancelled) return;
      cancelled = true;
      if (firebaseUnsub) {
        try {
          firebaseUnsub();
        } catch {
          // noop
        }
        firebaseUnsub = null;
      }
      if (this.activeToken === token) {
        this.activeToken = null;
        this.activeUnsubscribe = null;
        this.activeListenerAttached = false;
      }
    };

    this.activeUnsubscribe = cleanup;

    Promise.resolve()
      .then(() => getMessagingFn())
      .then((messaging) => {
        if (cancelled || this.activeToken !== token || !messaging) {
          return;
        }

        this.activeListenerAttached = true;
        firebaseUnsub = onMessageFn(messaging, (payload: MessagePayload) => {
          if (cancelled || this.activeToken !== token) return;

          const now = nowFn();
          for (const [k, ts] of this.recentMessageMap.entries()) {
            if (now - ts >= dedupeWindowMs) {
              this.recentMessageMap.delete(k);
            }
          }

          const dedupeKey = this.buildDedupeKey(payload);
          const previousTs = this.recentMessageMap.get(dedupeKey);
          if (previousTs !== undefined && now - previousTs < dedupeWindowMs) {
            return;
          }
          this.recentMessageMap.set(dedupeKey, now);

          const data = payload?.data || {};
          const title = payload?.notification?.title || data.title || 'CasaJunto';
          const body = payload?.notification?.body || data.body || 'Você tem uma atualização de tarefa.';

          onMessageAlert({
            id: dedupeKey,
            title,
            body,
            data,
            receivedAt: now
          });
        });

        // Se foi cancelado exatamente durante o attach
        if (cancelled && firebaseUnsub) {
          try {
            firebaseUnsub();
          } catch {
            // noop
          }
          firebaseUnsub = null;
          if (this.activeToken === token) {
            this.activeToken = null;
            this.activeUnsubscribe = null;
            this.activeListenerAttached = false;
          }
        }
      })
      .catch(() => {
        // Falha silenciosa caso Messaging não seja suportado pelo navegador
      });

    return cleanup;
  }

  public static hasActiveListener(): boolean {
    return this.activeListenerAttached && this.activeToken !== null;
  }

  public static resetForTests(): void {
    if (this.activeUnsubscribe) {
      try {
        this.activeUnsubscribe();
      } catch {
        // noop
      }
    }
    this.activeToken = null;
    this.activeUnsubscribe = null;
    this.activeListenerAttached = false;
    this.recentMessageMap.clear();
  }
}
