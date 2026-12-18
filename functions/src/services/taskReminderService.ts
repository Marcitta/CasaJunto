/**
 * CASA JUNTO — TASK REMINDER SERVICE (BACKEND / FIREBASE ADMIN)
 * Responsável por:
 * 1. Identificar ocorrências de tarefas que precisam de lembrete (15 min antes).
 * 2. Validar elegibilidade e executionTarget (HOUSEHOLD / FLEXIBLE / EXTERNAL_SUPPORT).
 * 3. Resolver destinatário (assignment -> member -> Firebase UID).
 * 4. Respeitar o horário local/timezone da família (padrão: America/Sao_Paulo).
 * 5. Garantir idempotência e claim atômico via Firestore (/notificationReminders/{idempotencyKey}).
 * 6. Invocar o PushDeliveryService existente com payload seguro e desacoplado.
 * 7. Política estrita de tenant isolation por familyId.
 *
 * PROIBIDO:
 * - Alterar Motor 2.0.
 * - Enviar push para tarefas EXTERNAL_SUPPORT, canceladas ou concluídas.
 * - Usar banco (default) — usar exclusivamente CASAJUNTO_FIRESTORE_DATABASE_ID.
 * - Expor credenciais ou tokens FCM em logs.
 */

import { getAdminFirestore, CASAJUNTO_FIRESTORE_DATABASE_ID } from '../firebaseAdmin';
import { PushDeliveryService, PushNotificationPayload } from './pushDeliveryService';

export const DEFAULT_FAMILY_TIMEZONE = 'America/Sao_Paulo';
export const REMINDER_LEAD_TIME_MS = 15 * 60 * 1000; // 15 minutos
export const MAX_REMINDER_ATTEMPTS = 3;
export const LEASE_DURATION_MS = 5 * 60 * 1000; // 5 minutos de trava de claim
export const SCHEDULER_WINDOW_BEFORE_MS = 10 * 60 * 1000; // tolera até 10 min de atraso no scheduler
export const SCHEDULER_WINDOW_AFTER_MS = 5 * 60 * 1000; // lookahead de até 5 min para a próxima janela

/**
 * Estados persistidos no Firestore (/notificationReminders/{idempotencyKey}).
 */
export type PersistedReminderStatus =
  | 'CLAIMED'
  | 'DELIVERING'
  | 'SENT'
  | 'FAILED'
  | 'DELIVERY_UNKNOWN'
  | 'SKIPPED_NO_ACTIVE_DEVICE';

/**
 * Estados efêmeros / observacionais do ciclo de execução (NÃO criam documento em /notificationReminders).
 */
export type EphemeralReminderStatus =
  | 'SKIPPED_NO_LINKED_USER'
  | 'SKIPPED_EXTERNAL_SUPPORT'
  | 'SKIPPED_UNASSIGNED'
  | 'SKIPPED_ALREADY_COMPLETED'
  | 'SKIPPED_OUT_OF_WINDOW'
  | 'SKIPPED_PROTECTED_TIME';

export type ReminderStatus = PersistedReminderStatus | EphemeralReminderStatus;

export interface NotificationReminderDoc {
  id: string; // e.g. TASK_REMINDER_15M:${familyId}:${assignmentId}
  familyId: string;
  assignmentId: string;
  userId?: string;
  type: 'TASK_REMINDER_15M';
  status: PersistedReminderStatus;
  scheduledAt: string; // ISO
  reminderAt: string; // ISO
  claimedAt: string; // ISO
  deliveringAt?: string; // ISO
  sentAt?: string; // ISO
  updatedAt: string; // ISO
  attemptCount: number;
  lastError?: string;
}

export interface ReminderCandidate {
  familyId: string;
  assignmentId: string;
  familyTaskId?: string;
  taskName: string;
  scheduledDate: string;
  scheduledStart: string;
  scheduledAt: Date;
  reminderAt: Date;
  assignedMemberId: string;
  userId: string;
  executionTarget: 'HOUSEHOLD' | 'FLEXIBLE';
}

export interface ProcessRemindersDetail {
  idempotencyKey: string;
  familyId: string;
  assignmentId: string;
  status: ReminderStatus;
  reason?: string;
}

export interface ProcessRemindersResult {
  candidatesEvaluated: number;
  remindersClaimed: number;
  remindersSent: number;
  remindersFailed: number;
  remindersSkipped: number;
  details: ProcessRemindersDetail[];
}

export interface ProcessTaskRemindersParams {
  firestoreDb?: any;
  messaging?: any;
  referenceTime?: Date;
  targetFamilyId?: string;
}

export class TaskReminderService {
  /**
   * Converte data ('YYYY-MM-DD') e hora ('HH:MM') no timezone especificado
   * em um objeto Date UTC exato usando APIs nativas (Intl).
   */
  public static calculateScheduledInstant(
    dateStr: string,
    timeStr: string,
    timeZone = DEFAULT_FAMILY_TIMEZONE
  ): Date {
    if (!dateStr || typeof dateStr !== 'string' || !dateStr.includes('-')) {
      throw new Error(`Data inválida fornecida para cálculo de agendamento: ${dateStr}`);
    }
    if (!timeStr || typeof timeStr !== 'string' || !timeStr.includes(':')) {
      throw new Error(`Horário inválido fornecido para cálculo de agendamento: ${timeStr}`);
    }

    const [year, month, day] = dateStr.trim().split('-').map(Number);
    const [hours, minutes] = timeStr.trim().split(':').map(Number);

    if (isNaN(year) || isNaN(month) || isNaN(day) || isNaN(hours) || isNaN(minutes)) {
      throw new Error(`Valores numéricos inválidos em data/hora: ${dateStr} ${timeStr}`);
    }

    // Criamos uma estimativa inicial em UTC
    const utcGuess = new Date(Date.UTC(year, month - 1, day, hours, minutes, 0));

    // Formatador para inspecionar como utcGuess se projeta no timezone desejado
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || DEFAULT_FAMILY_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });

    const parts = formatter.formatToParts(utcGuess);
    const partMap: Record<string, number> = {};
    for (const part of parts) {
      if (part.type !== 'literal') {
        partMap[part.type] = Number(part.value);
      }
    }

    const tzHour = partMap.hour === 24 ? 0 : partMap.hour;
    const tzAsUtc = Date.UTC(
      partMap.year,
      partMap.month - 1,
      partMap.day,
      tzHour,
      partMap.minute,
      partMap.second
    );

    // O offset em milissegundos
    const offsetMs = tzAsUtc - utcGuess.getTime();

    // O instante real UTC
    return new Date(utcGuess.getTime() - offsetMs);
  }

  /**
   * Converte um objeto Date em uma string 'YYYY-MM-DD' no timezone IANA especificado,
   * utilizando Intl.DateTimeFormat.formatToParts para garantir independência de localidade.
   */
  public static formatDateInTimeZone(
    date: Date,
    timeZone = DEFAULT_FAMILY_TIMEZONE
  ): string {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || DEFAULT_FAMILY_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });

    const parts = formatter.formatToParts(date);
    let year = '';
    let month = '';
    let day = '';

    for (const part of parts) {
      if (part.type === 'year') year = part.value;
      else if (part.type === 'month') month = part.value;
      else if (part.type === 'day') day = part.value;
    }

    if (!year || !month || !day) {
      throw new Error(`Falha ao formatar data no timezone ${timeZone}: year=${year}, month=${month}, day=${day}`);
    }

    return `${year}-${month}-${day}`;
  }

  /**
   * Calcula as datas candidatas ('YYYY-MM-DD') no timezone da família
   * com base no referenceTime, limites da janela do scheduler e lead time de lembrete.
   * Cobre de forma determinística transições de virada de dia (midnight).
   */
  public static getCandidateDates(
    referenceTime: Date = new Date(),
    timeZone = DEFAULT_FAMILY_TIMEZONE,
    leadTimeMs = REMINDER_LEAD_TIME_MS,
    windowBeforeMs = SCHEDULER_WINDOW_BEFORE_MS,
    windowAfterMs = SCHEDULER_WINDOW_AFTER_MS
  ): string[] {
    const refMs = referenceTime.getTime();

    // 1. Início da janela do scheduler (tolerância de atraso)
    const windowStart = new Date(refMs - windowBeforeMs);
    // 2. Instante de referência da execução
    const refInstant = referenceTime;
    // 3. Menor scheduledInstant que pode ter reminderAt na janela: (refTime - windowBefore + leadTime)
    const earliestScheduled = new Date(refMs - windowBeforeMs + leadTimeMs);
    // 4. Maior scheduledInstant que pode ter reminderAt na janela: (refTime + windowAfter + leadTime)
    const latestScheduled = new Date(refMs + windowAfterMs + leadTimeMs);

    const candidateSet = new Set<string>();
    for (const instant of [windowStart, refInstant, earliestScheduled, latestScheduled]) {
      candidateSet.add(this.formatDateInTimeZone(instant, timeZone));
    }

    return Array.from(candidateSet).sort();
  }

  /**
   * Avalia se a hora prevista do lembrete (reminderAt) está dentro da janela do scheduler.
   * Tolerância: entre [referenceTime - 10 min] e [referenceTime + 5 min].
   */
  public static isWithinReminderWindow(
    reminderAt: Date,
    referenceTime = new Date()
  ): boolean {
    const reminderTimeMs = reminderAt.getTime();
    const refTimeMs = referenceTime.getTime();

    const minAllowed = refTimeMs - SCHEDULER_WINDOW_BEFORE_MS;
    const maxAllowed = refTimeMs + SCHEDULER_WINDOW_AFTER_MS;

    return reminderTimeMs >= minAllowed && reminderTimeMs <= maxAllowed;
  }

  /**
   * Gera a chave de idempotência canônica determinística para o lembrete de ocorrência.
   * Invariante N1B2-18: baseada no assignmentId e familyId, NUNCA em TaskMasterId isolado.
   */
  public static buildIdempotencyKey(
    familyId: string,
    assignmentId: string,
    type = 'TASK_REMINDER_15M'
  ): string {
    if (!familyId || !assignmentId) {
      throw new Error('familyId e assignmentId são obrigatórios para idempotencyKey');
    }
    return `${type}:${familyId.trim()}:${assignmentId.trim()}`;
  }

  /**
   * Normaliza o executionTarget legado ou ausente.
   * Invariante N1B2-08: ausente -> 'HOUSEHOLD'.
   */
  public static resolveExecutionTarget(
    rawTarget?: string
  ): 'HOUSEHOLD' | 'EXTERNAL_SUPPORT' | 'FLEXIBLE' {
    if (!rawTarget || typeof rawTarget !== 'string') return 'HOUSEHOLD';
    const normalized = rawTarget.trim().toUpperCase();
    if (normalized === 'EXTERNAL_SUPPORT') return 'EXTERNAL_SUPPORT';
    if (normalized === 'FLEXIBLE') return 'FLEXIBLE';
    return 'HOUSEHOLD';
  }

  /**
   * Converte string 'HH:MM' em minutos desde meia-noite (0..1440).
   */
  public static parseTimeToMinutes(timeStr?: string): number | null {
    if (!timeStr || typeof timeStr !== 'string') return null;
    const parts = timeStr.trim().split(':');
    if (parts.length < 2) return null;
    const hours = Number(parts[0]);
    const minutes = Number(parts[1]);
    if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
    if (hours === 24 && minutes === 0) return 1440;
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
    return hours * 60 + minutes;
  }

  /**
   * Extrai dia da semana (0=Dom..6=Sáb) e minuto do dia (0..1439) de um instante UTC
   * no timezone IANA da família.
   */
  public static getLocalWeekdayAndMinutes(
    date: Date,
    timeZone = DEFAULT_FAMILY_TIMEZONE
  ): { weekday: number; minutes: number } {
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || DEFAULT_FAMILY_TIMEZONE,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    const parts = formatter.formatToParts(date);
    let weekdayStr = '';
    let hour = 0;
    let minute = 0;

    for (const part of parts) {
      if (part.type === 'weekday') weekdayStr = part.value;
      else if (part.type === 'hour') hour = Number(part.value);
      else if (part.type === 'minute') minute = Number(part.value);
    }

    const weekdayMap: Record<string, number> = {
      Sun: 0,
      Mon: 1,
      Tue: 2,
      Wed: 3,
      Thu: 4,
      Fri: 5,
      Sat: 6
    };
    const weekday = weekdayMap[weekdayStr];
    if (weekday === undefined || Number.isNaN(hour) || Number.isNaN(minute)) {
      throw new Error(`Falha ao extrair dia/hora local no timezone ${timeZone}`);
    }
    const normalizedHour = hour === 24 ? 0 : hour;
    return {
      weekday,
      minutes: normalizedHour * 60 + minute
    };
  }

  /**
   * Verifica se um instante UTC recai em algum horário protegido ativo do membro,
   * respeitando timezone da família, dias da semana, limites [start, end) e virada da meia-noite.
   */
  public static isInstantInProtectedTimeWindow(
    instant: Date,
    protectedTimes: any[],
    timeZone = DEFAULT_FAMILY_TIMEZONE
  ): boolean {
    if (!Array.isArray(protectedTimes) || protectedTimes.length === 0) {
      return false;
    }

    const { weekday, minutes } = this.getLocalWeekdayAndMinutes(instant, timeZone);
    const prevWeekday = (weekday + 6) % 7;

    for (const pt of protectedTimes) {
      if (!pt || pt.active === false) continue;

      const rawDays = pt.day_of_week ?? pt.days_of_week;
      if (!Array.isArray(rawDays) || rawDays.length === 0) continue;
      const validDays = rawDays
        .map((d: any) => Number(d))
        .filter((d: number) => Number.isInteger(d) && d >= 0 && d <= 6);
      if (validDays.length === 0) continue;

      const startMinutes = this.parseTimeToMinutes(pt.start_time ?? pt.startTime);
      const endMinutes = this.parseTimeToMinutes(pt.end_time ?? pt.endTime);
      if (startMinutes === null || endMinutes === null || startMinutes === endMinutes) continue;

      if (startMinutes < endMinutes) {
        if (validDays.includes(weekday) && minutes >= startMinutes && minutes < endMinutes) {
          return true;
        }
      } else {
        // Intervalo cruzando meia-noite (ex.: 22:00 - 07:00)
        const inEveningPart = validDays.includes(weekday) && minutes >= startMinutes;
        const inMorningCarryover = validDays.includes(prevWeekday) && minutes < endMinutes;
        if (inEveningPart || inMorningCarryover) {
          return true;
        }
      }
    }

    return false;
  }

  /**
   * Executa a rotina completa de resolução e despacho de lembretes para todas as famílias ativas.
   */
  public static async processAllTaskReminders(
    params?: ProcessTaskRemindersParams
  ): Promise<ProcessRemindersResult> {
    const db = params?.firestoreDb || getAdminFirestore(CASAJUNTO_FIRESTORE_DATABASE_ID);
    const messaging = params?.messaging;
    const referenceTime = params?.referenceTime || new Date();

    const aggregatedResult: ProcessRemindersResult = {
      candidatesEvaluated: 0,
      remindersClaimed: 0,
      remindersSent: 0,
      remindersFailed: 0,
      remindersSkipped: 0,
      details: []
    };

    // 1. Localizar famílias candidatas
    let familiesSnapshot: any;
    if (params?.targetFamilyId) {
      const famDoc = await db.collection('families').doc(params.targetFamilyId).get();
      familiesSnapshot = {
        size: famDoc.exists ? 1 : 0,
        docs: famDoc.exists ? [famDoc] : []
      };
    } else {
      familiesSnapshot = await db.collection('families').get();
    }

    if (familiesSnapshot.size === 0) {
      return aggregatedResult;
    }

    // 2. Iterar por família respeitando isolamento total de tenant
    for (const famDoc of familiesSnapshot.docs) {
      const familyData = famDoc.data() || {};
      const familyId = famDoc.id;

      if (familyData.active === false || familyData.status === 'ARCHIVED') {
        continue;
      }

      const famResult = await this.processFamilyReminders({
        familyId,
        familyData,
        firestoreDb: db,
        messaging,
        referenceTime
      });

      aggregatedResult.candidatesEvaluated += famResult.candidatesEvaluated;
      aggregatedResult.remindersClaimed += famResult.remindersClaimed;
      aggregatedResult.remindersSent += famResult.remindersSent;
      aggregatedResult.remindersFailed += famResult.remindersFailed;
      aggregatedResult.remindersSkipped += famResult.remindersSkipped;
      aggregatedResult.details.push(...famResult.details);
    }

    return aggregatedResult;
  }

  /**
   * Processa os lembretes para uma família específica, garantindo isolamento total de tenant.
   */
  public static async processFamilyReminders(options: {
    familyId: string;
    familyData: any;
    firestoreDb: any;
    messaging?: any;
    referenceTime?: Date;
  }): Promise<ProcessRemindersResult> {
    const { familyId, familyData, firestoreDb, messaging } = options;
    const now = options.referenceTime ?? new Date();
    const nowIso = now.toISOString();
    const nowMs = now.getTime();
    const familyTz = familyData?.timezone || DEFAULT_FAMILY_TIMEZONE;

    const result: ProcessRemindersResult = {
      candidatesEvaluated: 0,
      remindersClaimed: 0,
      remindersSent: 0,
      remindersFailed: 0,
      remindersSkipped: 0,
      details: []
    };

    // 1. Deriva datas candidatas no fuso horário da família
    const candidateDates = this.getCandidateDates(
      now,
      familyTz,
      REMINDER_LEAD_TIME_MS,
      SCHEDULER_WINDOW_BEFORE_MS,
      SCHEDULER_WINDOW_AFTER_MS
    );

    if (!candidateDates || candidateDates.length === 0) {
      return result;
    }

    // 2. Busca atribuições filtradas (scheduled_date e dueDate legada)
    // NUNCA executa assignmentsRef.get() sem filtro
    const assignmentsRef = firestoreDb.collection('families').doc(familyId).collection('assignments');
    const [snapScheduled, snapDueDate] = await Promise.all([
      assignmentsRef.where('scheduled_date', 'in', candidateDates).get(),
      assignmentsRef.where('dueDate', 'in', candidateDates).get()
    ]);

    // 3. Deduplica atribuições por ID do documento
    const docsById = new Map<string, any>();
    if (snapScheduled && snapScheduled.docs) {
      for (const doc of snapScheduled.docs) {
        docsById.set(doc.id, doc);
      }
    }
    if (snapDueDate && snapDueDate.docs) {
      for (const doc of snapDueDate.docs) {
        if (!docsById.has(doc.id)) {
          docsById.set(doc.id, doc);
        }
      }
    }

    if (docsById.size === 0) {
      return result;
    }

    // Cache preguiçoso por família: consulta protectedTimes no máximo 1x e apenas se houver candidato elegível
    let protectedTimesLoaded = false;
    let protectedTimesLoadFailed = false;
    const protectedTimesByMember = new Map<string, any[]>();

    for (const asgDoc of docsById.values()) {
      result.candidatesEvaluated++;
      const asg = asgDoc.data() || {};
      const assignmentId = asgDoc.id;

      // Invariante de tenant isolation estrito:
      const docFamilyId = asg.family_id || asg.familyId || familyId;
      if (docFamilyId !== familyId) {
        continue; // Descarta dados corrompidos de outro tenant
      }

      // Regra A: Validação de data e horário programado
      const scheduledDate = asg.scheduled_date || asg.dueDate;
      const scheduledStart = asg.scheduled_start || asg.scheduledStart;

      if (!scheduledDate || !scheduledStart || typeof scheduledStart !== 'string' || !scheduledStart.includes(':')) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_OUT_OF_WINDOW',
          reason: 'Sem scheduled_start válido'
        });
        continue;
      }

      // Regra B: Possui assignedMemberId e não é unassigned
      const memberId = asg.member_id || asg.assignedMemberId || asg.assigneeId;
      if (!memberId || asg.is_unassigned === true || asg.isUnassigned === true) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_UNASSIGNED',
          reason: 'Sem membro atribuído'
        });
        continue;
      }

      // Regra D: Ainda está pendente (não COMPLETED / DONE / CANCELLED)
      const rawStatus = (asg.status || 'SCHEDULED').toUpperCase();
      if (rawStatus === 'COMPLETED' || rawStatus === 'DONE' || asg.completed_at) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_ALREADY_COMPLETED',
          reason: 'Tarefa já concluída'
        });
        continue;
      }

      if (rawStatus === 'CANCELLED' || rawStatus === 'REMOVED') {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_ALREADY_COMPLETED',
          reason: 'Tarefa cancelada ou removida'
        });
        continue;
      }

      // Regra F: Calcular instante e avaliar janela de 15 minutos
      let scheduledAt: Date;
      try {
        scheduledAt = this.calculateScheduledInstant(scheduledDate, scheduledStart, familyTz);
      } catch (err: any) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_OUT_OF_WINDOW',
          reason: `Erro no cálculo de timezone: ${err?.message}`
        });
        continue;
      }

      const reminderAt = new Date(scheduledAt.getTime() - REMINDER_LEAD_TIME_MS);

      if (!this.isWithinReminderWindow(reminderAt, now)) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_OUT_OF_WINDOW',
          reason: 'Fora da janela de lembrete'
        });
        continue;
      }

      // Regra E: Resolver executionTarget da FamilyTask correspondente dentro do mesmo tenant
      const familyTaskId = asg.family_task_id || asg.familyTaskId;
      let taskName = asg.task_name || asg.title || 'Sua tarefa';
      let executionTarget: 'HOUSEHOLD' | 'EXTERNAL_SUPPORT' | 'FLEXIBLE' = 'HOUSEHOLD';

      if (familyTaskId) {
        const ftDoc = await firestoreDb.collection('families').doc(familyId).collection('familyTasks').doc(familyTaskId).get();
        if (ftDoc.exists) {
          const ftData = ftDoc.data() || {};
          // Tenant isolation check
          const ftFamilyId = ftData.family_id || ftData.familyId || familyId;
          if (ftFamilyId === familyId) {
            executionTarget = this.resolveExecutionTarget(ftData.executionTarget || ftData.execution_target);
            if (ftData.customTitle || ftData.custom_title || ftData.name) {
              taskName = ftData.customTitle || ftData.custom_title || ftData.name;
            }
          }
        }
      }

      // Invariante N1B2-02: EXTERNAL_SUPPORT nunca recebe notificação de morador
      if (executionTarget === 'EXTERNAL_SUPPORT') {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_EXTERNAL_SUPPORT',
          reason: 'executionTarget é EXTERNAL_SUPPORT'
        });
        continue;
      }

      // Regra C: Resolver Member -> userId (Firebase UID) estritamente no mesmo tenant
      const memberDoc = await firestoreDb.collection('families').doc(familyId).collection('members').doc(memberId).get();
      if (!memberDoc.exists) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_NO_LINKED_USER',
          reason: 'Membro não encontrado no tenant da família'
        });
        continue;
      }

      const memberData = memberDoc.data() || {};
      const memberFamilyId = memberData.family_id || memberData.familyId || familyId;
      if (memberFamilyId !== familyId) {
        // Violação de isolamento entre famílias
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_NO_LINKED_USER',
          reason: 'Membro pertence a outra família'
        });
        continue;
      }

      const linkedUserId = memberData.userId || memberData.user_id;
      if (!linkedUserId || typeof linkedUserId !== 'string' || linkedUserId.trim() === '') {
        // Invariante N1B2-07: Member sem userId -> SKIPPED_NO_LINKED_USER
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_NO_LINKED_USER',
          reason: 'Membro sem conta/userId Firebase associado'
        });
        continue;
      }

      // Se executionTarget for FLEXIBLE, confirma que o membro é morador da casa
      if (executionTarget === 'FLEXIBLE') {
        // Moradores da casa (ADMIN / MEMBER) são elegíveis
        const memberRole = (memberData.role || 'MEMBER').toUpperCase();
        if (memberRole !== 'ADMIN' && memberRole !== 'MEMBER') {
          result.remindersSkipped++;
          result.details.push({
            idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
            familyId,
            assignmentId,
            status: 'SKIPPED_EXTERNAL_SUPPORT',
            reason: 'FLEXIBLE atribuído a não-membro'
          });
          continue;
        }
      }

      // Regra G: Carregamento preguiçoso de protectedTimes (máx 1 consulta por família quando há candidato elegível)
      if (!protectedTimesLoaded) {
        protectedTimesLoaded = true;
        try {
          const ptSnap = await firestoreDb
            .collection('families')
            .doc(familyId)
            .collection('protectedTimes')
            .get();

          const ptDocs = ptSnap?.docs || [];
          for (const ptDoc of ptDocs) {
            const ptData = typeof ptDoc.data === 'function' ? (ptDoc.data() || {}) : {};
            const ptFamilyId = ptData.family_id || ptData.familyId || familyId;
            if (ptFamilyId !== familyId) continue;
            if (ptData.active === false) continue;

            const ptMemberId = ptData.member_id || ptData.memberId;
            if (!ptMemberId || typeof ptMemberId !== 'string') continue;

            const existing = protectedTimesByMember.get(ptMemberId) || [];
            existing.push(ptData);
            protectedTimesByMember.set(ptMemberId, existing);
          }
        } catch {
          protectedTimesLoadFailed = true;
          console.warn('[TaskReminder] Falha ao consultar horários protegidos; lembretes bloqueados preventivamente para a família.');
        }
      }

      if (protectedTimesLoadFailed) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
          familyId,
          assignmentId,
          status: 'SKIPPED_PROTECTED_TIME',
          reason: 'Falha ao validar horários protegidos (bloqueio preventivo)'
        });
        continue;
      }

      const memberProtectedTimes = protectedTimesByMember.get(memberId) || [];
      if (memberProtectedTimes.length > 0) {
        let isProtectedConflict = false;
        try {
          const triggerInProtected = this.isInstantInProtectedTimeWindow(now, memberProtectedTimes, familyTz);
          const scheduledInProtected = this.isInstantInProtectedTimeWindow(scheduledAt, memberProtectedTimes, familyTz);
          isProtectedConflict = triggerInProtected || scheduledInProtected;
        } catch {
          // Falha ao avaliar timezone/horário protegido falha fechado sem disparar lembrete indevido
          isProtectedConflict = true;
        }

        if (isProtectedConflict) {
          result.remindersSkipped++;
          result.details.push({
            idempotencyKey: this.buildIdempotencyKey(familyId, assignmentId),
            familyId,
            assignmentId,
            status: 'SKIPPED_PROTECTED_TIME',
            reason: 'Conflito com horário protegido do membro'
          });
          continue;
        }
      }

      // 7. Reserva Atômica de Idempotência (/notificationReminders/{idempotencyKey})
      const idempotencyKey = this.buildIdempotencyKey(familyId, assignmentId);
      const reminderRef = firestoreDb.collection('notificationReminders').doc(idempotencyKey);

      let canProceedWithDelivery = false;
      let skipStatus: ReminderStatus = 'SKIPPED_ALREADY_COMPLETED';
      let skipReason: string | undefined = undefined;

      // Execução da reserva atômica (transação ou fallback)
      try {
        if (typeof firestoreDb.runTransaction === 'function') {
          await firestoreDb.runTransaction(async (transaction: any) => {
            const snap = await transaction.get(reminderRef);

            if (!snap.exists) {
              // Primeiro claim: adquire com sucesso
              const newReminder: NotificationReminderDoc = {
                id: idempotencyKey,
                familyId,
                assignmentId,
                userId: linkedUserId,
                type: 'TASK_REMINDER_15M',
                status: 'CLAIMED',
                scheduledAt: scheduledAt.toISOString(),
                reminderAt: reminderAt.toISOString(),
                claimedAt: nowIso,
                updatedAt: nowIso,
                attemptCount: 1
              };
              transaction.set(reminderRef, newReminder);
              canProceedWithDelivery = true;
            } else {
              const current = snap.data() as NotificationReminderDoc;

              // 1. Estados terminais (SENT, SKIPPED_NO_ACTIVE_DEVICE, DELIVERY_UNKNOWN): nunca reenviar
              if (
                current.status === 'SENT' ||
                current.status === 'SKIPPED_NO_ACTIVE_DEVICE' ||
                current.status === 'DELIVERY_UNKNOWN'
              ) {
                canProceedWithDelivery = false;
                skipStatus = current.status;
                skipReason = `Estado terminal: ${current.status}`;
                return;
              }

              // 2. Estado DELIVERING:
              if (current.status === 'DELIVERING') {
                const deliveringAtMs = current.deliveringAt
                  ? new Date(current.deliveringAt).getTime()
                  : (current.updatedAt ? new Date(current.updatedAt).getTime() : (current.claimedAt ? new Date(current.claimedAt).getTime() : 0));
                const isDeliveringLeaseActive = nowMs - deliveringAtMs < LEASE_DURATION_MS;

                if (isDeliveringLeaseActive) {
                  // Outra execução ainda está efetuando o despacho (lease ativo)
                  canProceedWithDelivery = false;
                  skipStatus = 'DELIVERING';
                  skipReason = 'Entrega em andamento (lease ativo)';
                  return;
                } else {
                  // DELIVERING com lease expirado:
                  // Não sabemos se o FCM entregou e apenas a persistência final falhou.
                  // Regra crítica HF1-A / HF1-B: converter para DELIVERY_UNKNOWN, NUNCA reenviar automaticamente!
                  transaction.update(reminderRef, {
                    status: 'DELIVERY_UNKNOWN',
                    updatedAt: nowIso,
                    lastError: 'Lease expirou durante estado DELIVERING'
                  });
                  canProceedWithDelivery = false;
                  skipStatus = 'DELIVERY_UNKNOWN';
                  skipReason = 'DELIVERING expirado convertido para DELIVERY_UNKNOWN';
                  return;
                }
              }

              // 3. Estado CLAIMED:
              if (current.status === 'CLAIMED') {
                const claimedAtMs = current.claimedAt ? new Date(current.claimedAt).getTime() : 0;
                const isClaimLeaseActive = nowMs - claimedAtMs < LEASE_DURATION_MS;

                if (isClaimLeaseActive) {
                  // Claim ativo por outro processo concorrente
                  canProceedWithDelivery = false;
                  skipStatus = 'CLAIMED';
                  skipReason = 'Claim ativo por outro processo concorrente';
                  return;
                }

                // Lease de CLAIMED expirou antes de entrar em DELIVERING (ex: processo interrompido antes do despacho)
                if ((current.attemptCount || 0) >= MAX_REMINDER_ATTEMPTS) {
                  canProceedWithDelivery = false;
                  skipStatus = 'FAILED';
                  skipReason = 'Máximo de tentativas atingido';
                  return;
                }

                const nextAttempt = (current.attemptCount || 0) + 1;
                transaction.update(reminderRef, {
                  status: 'CLAIMED',
                  claimedAt: nowIso,
                  updatedAt: nowIso,
                  attemptCount: nextAttempt
                });
                canProceedWithDelivery = true;
                return;
              }

              // 4. Estado FAILED:
              if (current.status === 'FAILED') {
                if ((current.attemptCount || 0) >= MAX_REMINDER_ATTEMPTS) {
                  canProceedWithDelivery = false;
                  skipStatus = 'FAILED';
                  skipReason = 'Máximo de tentativas atingido';
                  return;
                }

                const nextAttempt = (current.attemptCount || 0) + 1;
                transaction.update(reminderRef, {
                  status: 'CLAIMED',
                  claimedAt: nowIso,
                  updatedAt: nowIso,
                  attemptCount: nextAttempt
                });
                canProceedWithDelivery = true;
                return;
              }

              canProceedWithDelivery = false;
              skipStatus = 'SKIPPED_ALREADY_COMPLETED';
              skipReason = `Status não elegível para claim: ${current.status}`;
            }
          });
        } else {
          // Fallback para ambientes sem runTransaction completo
          const snap = await reminderRef.get();
          if (!snap.exists) {
            const newReminder: NotificationReminderDoc = {
              id: idempotencyKey,
              familyId,
              assignmentId,
              userId: linkedUserId,
              type: 'TASK_REMINDER_15M',
              status: 'CLAIMED',
              scheduledAt: scheduledAt.toISOString(),
              reminderAt: reminderAt.toISOString(),
              claimedAt: nowIso,
              updatedAt: nowIso,
              attemptCount: 1
            };
            await reminderRef.set(newReminder);
            canProceedWithDelivery = true;
          } else {
            const current = snap.data() as NotificationReminderDoc;

            if (
              current.status === 'SENT' ||
              current.status === 'SKIPPED_NO_ACTIVE_DEVICE' ||
              current.status === 'DELIVERY_UNKNOWN'
            ) {
              canProceedWithDelivery = false;
              skipStatus = current.status;
              skipReason = `Estado terminal: ${current.status}`;
            } else if (current.status === 'DELIVERING') {
              const deliveringAtMs = current.deliveringAt
                ? new Date(current.deliveringAt).getTime()
                : (current.updatedAt ? new Date(current.updatedAt).getTime() : (current.claimedAt ? new Date(current.claimedAt).getTime() : 0));
              const isDeliveringLeaseActive = nowMs - deliveringAtMs < LEASE_DURATION_MS;

              if (isDeliveringLeaseActive) {
                canProceedWithDelivery = false;
                skipStatus = 'DELIVERING';
                skipReason = 'Entrega em andamento (lease ativo)';
              } else {
                await reminderRef.update({
                  status: 'DELIVERY_UNKNOWN',
                  updatedAt: nowIso,
                  lastError: 'Lease expirou durante estado DELIVERING'
                });
                canProceedWithDelivery = false;
                skipStatus = 'DELIVERY_UNKNOWN';
                skipReason = 'DELIVERING expirado convertido para DELIVERY_UNKNOWN';
              }
            } else if (current.status === 'CLAIMED') {
              const claimedAtMs = current.claimedAt ? new Date(current.claimedAt).getTime() : 0;
              const isClaimLeaseActive = nowMs - claimedAtMs < LEASE_DURATION_MS;

              if (isClaimLeaseActive) {
                canProceedWithDelivery = false;
                skipStatus = 'CLAIMED';
                skipReason = 'Claim ativo por outro processo concorrente';
              } else if ((current.attemptCount || 0) >= MAX_REMINDER_ATTEMPTS) {
                canProceedWithDelivery = false;
                skipStatus = 'FAILED';
                skipReason = 'Máximo de tentativas atingido';
              } else {
                const nextAttempt = (current.attemptCount || 0) + 1;
                await reminderRef.update({
                  status: 'CLAIMED',
                  claimedAt: nowIso,
                  updatedAt: nowIso,
                  attemptCount: nextAttempt
                });
                canProceedWithDelivery = true;
              }
            } else if (current.status === 'FAILED') {
              if ((current.attemptCount || 0) >= MAX_REMINDER_ATTEMPTS) {
                canProceedWithDelivery = false;
                skipStatus = 'FAILED';
                skipReason = 'Máximo de tentativas atingido';
              } else {
                const nextAttempt = (current.attemptCount || 0) + 1;
                await reminderRef.update({
                  status: 'CLAIMED',
                  claimedAt: nowIso,
                  updatedAt: nowIso,
                  attemptCount: nextAttempt
                });
                canProceedWithDelivery = true;
              }
            } else {
              canProceedWithDelivery = false;
              skipStatus = 'SKIPPED_ALREADY_COMPLETED';
              skipReason = `Status não elegível para claim: ${current.status}`;
            }
          }
        }
      } catch (claimErr: any) {
        canProceedWithDelivery = false;
        skipStatus = 'SKIPPED_ALREADY_COMPLETED';
        skipReason = claimErr?.message || 'Conflito de concorrência no claim';
      }

      if (!canProceedWithDelivery) {
        result.remindersSkipped++;
        result.details.push({
          idempotencyKey,
          familyId,
          assignmentId,
          status: skipStatus,
          reason: skipReason || 'Já processado ou em processamento concorrente'
        });
        continue;
      }

      result.remindersClaimed++;

      // HF1-A: Transição explícita CLAIMED -> DELIVERING antes de chamar FCM
      try {
        await reminderRef.update({
          status: 'DELIVERING',
          deliveringAt: nowIso,
          updatedAt: nowIso
        });
      } catch (deliveringErr: any) {
        result.remindersFailed++;
        result.details.push({
          idempotencyKey,
          familyId,
          assignmentId,
          status: 'FAILED',
          reason: `Falha ao persistir DELIVERING antes de chamar FCM: ${deliveringErr?.message || deliveringErr}`
        });
        continue;
      }

      // 8. Construção do Payload Seguro MVP (desacoplado de TaskAssignment)
      const payload: PushNotificationPayload = {
        title: 'CasaJunto · tarefa em 15 minutos',
        body: `${taskName} começa às ${scheduledStart}`,
        data: {
          type: 'TASK_REMINDER',
          assignmentId,
          familyId
        }
      };

      // 9. Despacho Multi-Dispositivo via PushDeliveryService existente
      let deliveryOutcome: PersistedReminderStatus = 'FAILED';
      let errorReason: string | undefined;

      try {
        const pushResult = await PushDeliveryService.sendPushToUser({
          userId: linkedUserId,
          payload,
          firestoreDb,
          messaging
        });

        // HF1-E: Semântica multi-device aprovada: ao menos 1 dispositivo com sucesso -> SENT
        if (pushResult.successCount > 0) {
          deliveryOutcome = 'SENT';
          result.remindersSent++;
        } else if (pushResult.devicesFound === 0 || pushResult.invalidTokensCount === pushResult.devicesFound) {
          deliveryOutcome = 'SKIPPED_NO_ACTIVE_DEVICE';
          result.remindersSkipped++;
          errorReason = 'Nenhum dispositivo ativo elegível';
        } else {
          deliveryOutcome = 'FAILED';
          result.remindersFailed++;
          errorReason = pushResult.details[0]?.errorMessage || 'Falha no envio FCM';
        }
      } catch (sendErr: any) {
        deliveryOutcome = 'FAILED';
        result.remindersFailed++;
        errorReason = sendErr?.message || String(sendErr);
      }

      // 10. Atualização final do estado no Firestore
      const updateData: Record<string, any> = {
        status: deliveryOutcome,
        updatedAt: nowIso
      };
      if (deliveryOutcome === 'SENT') {
        updateData.sentAt = nowIso;
      }
      if (errorReason) {
        updateData.lastError = errorReason;
      }

      try {
        await reminderRef.update(updateData);
      } catch (updateErr: any) {
        // HF1-C: Se a gravação SENT falhar, o documento permanece com status DELIVERING.
        // No futuro, quando o lease expirar, o scheduler detectará DELIVERING expirado
        // e converterá para DELIVERY_UNKNOWN, impedindo retry duplicado.
        console.warn(`[TaskReminder] Falha ao atualizar status final do lembrete ${idempotencyKey}:`, updateErr?.message || updateErr);
      }

      result.details.push({
        idempotencyKey,
        familyId,
        assignmentId,
        status: deliveryOutcome,
        reason: errorReason
      });
    }

    return result;
  }
}
