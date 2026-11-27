/**
 * CASA JUNTO — B.5.5-PRE-PILOT-G3-A
 * Arquitetura Isolada de Auditoria Administrativa Read-Only e Avaliação de Impacto das Security Rules.
 *
 * GARANTIAS ESTRITAS (GATE G3-A):
 * 1. ZERO mutações: nenhuma interface ou adaptador expõe set, update, delete, add, create, commit,
 *    batch, recursiveDelete, BulkWriter ou runTransaction.
 * 2. Execução remota 100% DESABILITADA neste gate:
 *    - Constante de compilação REMOTE_EXECUTION_ENABLED = false (não controlável por env var).
 *    - Qualquer tentativa de execução remota falha fechada com code = 'REMOTE_EXECUTION_NOT_AUTHORIZED'
 *      ANTES de inicializar cliente remoto, carregar credenciais ou realizar chamadas de rede.
 * 3. Separação rigorosa de responsabilidades:
 *    - Motor de análise e impacto (membership + family + members + paridade hasValidActiveMembership/isAdminOfFamily).
 *    - Interface ReadOnlyAuditDataReader + leitores Synthetic e Emulator (paginados, ordenados, com projeção).
 *    - Validador criptográfico de contrato de autorização G3-B (HMAC-SHA256 com timingSafeEqual).
 *    - Gerador de relatório pseudonimizado via HMAC-SHA256 com segredo dedicado (zero PII / zero docs brutos).
 *    - Controles de volume, custo, timeout, concorrência e consistência temporal.
 */

import {
  createHmac,
  randomBytes,
  sign as cryptoSign,
  timingSafeEqual,
  verify as cryptoVerify,
  type KeyLike
} from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  ALL_MEMBERSHIP_ANOMALY_CATEGORIES,
  CANONICAL_DATABASE_ID,
  MembershipAnomalyCategory,
  MembershipAuditError,
  SyntheticAuditDataset,
  SyntheticFamilyRecord,
  SyntheticMembershipRecord,
  parseAndValidateLocalEmulatorHost,
  passesStrictAdminMembershipRules,
  passesStrictMembershipRules
} from './membershipAuditTool';

export const CANONICAL_PROJECT_ID = 'trusty-coder-386311';
export { CANONICAL_DATABASE_ID };

/**
 * Famílias protegidas — referência documental para bloqueio operacional no G3-A.
 */
export const PROTECTED_FAMILY_IDS = [
  'fam-mtm1580s',
  'fam-juriti-prod',
  'fam-test-b55-multiroom',
  'fam-pilot-alpha'
] as const;

export const ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE = [
  'familyMemberships',
  'families',
  'families/*/members'
] as const;

export type RemoteAuditCollectionScopeItem = (typeof ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE)[number];

export const EXPECTED_REMOTE_AUDIT_PURPOSE = 'PRE_PILOT_G3B_READ_ONLY_MEMBERSHIP_AUDIT' as const;

/**
 * Trava rígida de gate para B.5.5-PRE-PILOT-G3-A (e G3-A-HF1).
 * NÃO depende de variável de ambiente; impede qualquer execução remota neste gate
 * ANTES de verificar contrato, assinatura, preflight IAM, credenciais, SDK ou rede.
 */
export const REMOTE_EXECUTION_ENABLED = false as const;

export const DEFAULT_AUDIT_MAX_CONCURRENCY = 1 as const;

export const ALLOWED_IAM_READONLY_PERMISSIONS = [
  'datastore.entities.get',
  'datastore.entities.list',
  'datastore.databases.get'
] as const;

export const REQUIRED_IAM_READONLY_PERMISSIONS = [
  'datastore.entities.get',
  'datastore.entities.list',
  'datastore.databases.get'
] as const;

export type RemoteRejectionReasonCode =
  | 'GATE_G3A_REMOTE_DISABLED'
  | 'FORBIDDEN_SIMPLE_FLAG_OR_ENV'
  | 'MISSING_OR_MALFORMED_CONTRACT'
  | 'EXPIRED_OR_INVALID_TIMESTAMP'
  | 'PROJECT_MISMATCH'
  | 'DATABASE_MISMATCH'
  | 'DEFAULT_DATABASE_FORBIDDEN'
  | 'PURPOSE_MISMATCH'
  | 'SCOPE_MISMATCH'
  | 'IDENTITY_MISMATCH'
  | 'ISSUER_EXECUTOR_SEPARATION_VIOLATION'
  | 'INVALID_SIGNATURE'
  | 'EMULATOR_CONFIG_IN_REMOTE_MODE'
  | 'IAM_PREFLIGHT_REJECTED'
  | 'REPLAY_EXECUTION_ID'
  | 'REPLAY_STORE_REQUIRED'
  | 'CODE_PROVENANCE_REJECTED'
  | 'CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE'
  | 'CAS_BUCKET_MISMATCH'
  | 'LIMITS_EXCEED_POLICY_CEILING';

export class RemoteExecutionNotAuthorizedError extends Error {
  public readonly code = 'REMOTE_EXECUTION_NOT_AUTHORIZED' as const;
  public readonly reasonCode: RemoteRejectionReasonCode;

  constructor(reasonCode: RemoteRejectionReasonCode, message: string) {
    super(message);
    this.name = 'RemoteExecutionNotAuthorizedError';
    this.reasonCode = reasonCode;
  }
}

export type ImpactSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW' | 'INFORMATIONAL';

export type RemediationCategory =
  | 'Correção de metadados'
  | 'Revisão de vínculo'
  | 'Revisão de identidade'
  | 'Investigação manual'
  | 'Nenhuma ação necessária';

export type NormalizedRole = 'ADMIN' | 'MEMBER' | 'MISSING' | 'INVALID';
export type NormalizedStatus =
  | 'ACTIVE'
  | 'PENDING'
  | 'INVITED'
  | 'REVOKED'
  | 'REMOVED'
  | 'MISSING'
  | 'INVALID'
  | 'MISSING_CANONICAL_MEMBERSHIP';
export type NormalizedActiveFlag = 'ABSENT' | 'true' | 'false' | 'INVALID_TYPE';

const KNOWN_VALID_STATUSES = new Set(['ACTIVE', 'PENDING', 'INVITED', 'REVOKED', 'REMOVED']);

// Campos estritamente necessários — projeção mínima sem PII (sem name, email, phone, fcmToken)
export const MEMBERSHIP_REQUIRED_PROJECTION_FIELDS = [
  'familyId',
  'family_id',
  'userId',
  'user_id',
  'memberId',
  'member_id',
  'role',
  'status',
  'active'
] as const;

export const FAMILY_REQUIRED_PROJECTION_FIELDS = [
  'id',
  'ownerUserId',
  'routineSuspended',
  'routinesSuspended'
] as const;

export const MEMBER_REQUIRED_PROJECTION_FIELDS = [
  'id',
  'userId',
  'user_id',
  'role',
  'active'
] as const;

// ---------------------------------------------------------------------------
// 1. Contrato de Leitura Estritamente Read-Only e Paginação
// ---------------------------------------------------------------------------

export interface ReadOnlyPageResult<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
  /** Leituras faturáveis estimadas da página (Firestore cobra >=1 mesmo se vazio). */
  estimatedBillableReads: number;
}

export interface ReadOnlyReaderMetadata {
  readerType: 'synthetic' | 'emulator' | 'remote_operational';
  projectId: string;
  databaseId: string;
  targetVerificationStage:
    | 'LOCAL_CONFIG_ONLY'
    | 'LOCAL_EMULATOR_INSTANCE_VERIFIED'
    | 'REMOTE_OPERATIONAL_READ_ONLY_VERIFIED';
  emulatorEndpoint?: string;
}

/**
 * Interface estritamente READ-ONLY. Proibido expor métodos de escrita ou transação.
 */
export interface ReadOnlyAuditDataReader {
  getReaderMetadata(): ReadOnlyReaderMetadata;
  listFamiliesPage(
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<{ familyId: string; data: Record<string, unknown> }>>;
  listMembershipsPage(
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<SyntheticMembershipRecord>>;
  listFamilyMembersPage(
    familyId: string,
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<{ memberId: string; data: Record<string, unknown> }>>;
}

export interface AuditExecutionLimits {
  pageSize?: number;
  maxDocuments?: number;
  maxFamilies?: number;
  maxDurationMs?: number;
  requestTimeoutMs?: number;
  maxConcurrency?: number;
  maxRetries?: number;
  maxQueries?: number;
  maxAttempts?: number;
}

export interface ResolvedAuditExecutionLimits {
  pageSize: number;
  maxDocuments: number;
  maxFamilies: number;
  maxDurationMs: number;
  requestTimeoutMs: number;
  maxConcurrency: number;
  maxRetries: number;
  maxQueries: number;
  maxAttempts: number;
}

/**
 * Limites conservadores obrigatórios para a primeira auditoria real (Bloco H / G3-B.1A).
 */
export const RECOMMENDED_FIRST_REAL_AUDIT_LIMITS: ResolvedAuditExecutionLimits = Object.freeze({
  pageSize: 100,
  maxDocuments: 5000,
  maxFamilies: 1000,
  maxDurationMs: 60000,
  requestTimeoutMs: 10000,
  maxConcurrency: 1,
  maxRetries: 1,
  maxQueries: 250,
  maxAttempts: 350
});

export type AuditAbortReason =
  | 'NONE'
  | 'MAX_DOCUMENTS_REACHED'
  | 'MAX_FAMILIES_REACHED'
  | 'MAX_QUERIES_REACHED'
  | 'MAX_ATTEMPTS_REACHED'
  | 'MAX_DURATION_EXCEEDED'
  | 'AUTH_WINDOW_EXPIRED'
  | 'PAGE_TIMEOUT'
  | 'READ_ERROR';

export interface CollectPaginatedDatasetOptions {
  /** Prazo absoluto (epoch ms) de validade da autorização/evidência IAM; nenhuma nova query/retry pode iniciar após esse limite. */
  readonly authDeadlineMs?: number;
  /** Relógio injetável para testes locais de expiração; fluxo operacional sempre usa Date.now. */
  readonly getClockNowMs?: () => number;
}

export interface CollectionExecutionMetrics {
  readonly collectionStartedAt: string;
  readonly collectionFinishedAt: string;
  readonly durationMs: number;
  readonly consistencyWindowModel: 'NON_ATOMIC_PAGINATED_READ_ONLY_SNAPSHOT';
  readonly temporalConsistencyCaveat: string;
  readonly pagesRead: number;
  readonly queriesExecuted: number;
  readonly attemptsExecuted: number;
  readonly emptyQueriesCount: number;
  readonly documentsReadCount: number;
  readonly estimatedBillableReads: number;
  readonly billableReadsEstimationCaveat: string;
  readonly retriesExecuted: number;
  readonly timedOutPendingQueriesCount: number;
  readonly maxConcurrencyRecommendedForFirstRealAudit: 1;
  readonly limitsApplied: ResolvedAuditExecutionLimits;
  readonly isPartialReport: boolean;
  readonly abortReason: AuditAbortReason;
  readonly deployBlockingReason: string | null;
}

export function resolveAuditExecutionLimits(limits?: AuditExecutionLimits): ResolvedAuditExecutionLimits {
  const pageSize = clampInt(limits?.pageSize ?? 200, 1, 500, 'pageSize');
  const maxDocuments = clampInt(limits?.maxDocuments ?? 5000, 1, 100000, 'maxDocuments');
  const maxFamilies = clampInt(limits?.maxFamilies ?? 1000, 1, 50000, 'maxFamilies');
  const maxDurationMs = clampInt(limits?.maxDurationMs ?? 60000, 10, 600000, 'maxDurationMs');
  const requestTimeoutMs = clampInt(limits?.requestTimeoutMs ?? 10000, 10, 120000, 'requestTimeoutMs');
  const maxConcurrency = clampInt(limits?.maxConcurrency ?? DEFAULT_AUDIT_MAX_CONCURRENCY, 1, 5, 'maxConcurrency');
  const maxRetries = clampInt(limits?.maxRetries ?? 2, 0, 3, 'maxRetries');
  const maxQueries = clampInt(limits?.maxQueries ?? 10000, 1, 100000, 'maxQueries');
  const maxAttempts = clampInt(limits?.maxAttempts ?? 20000, 1, 200000, 'maxAttempts');
  return {
    pageSize,
    maxDocuments,
    maxFamilies,
    maxDurationMs,
    requestTimeoutMs,
    maxConcurrency,
    maxRetries,
    maxQueries,
    maxAttempts
  };
}

function clampInt(val: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(val) || val < min || val > max) {
    throw new MembershipAuditError(
      'INVALID_TARGET_CONFIG',
      `Limite "${name}" inválido (${val}). Intervalo permitido: ${min}..${max}.`
    );
  }
  return val;
}

function pickProjectedFields(
  data: Record<string, unknown>,
  fields: readonly string[]
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of fields) {
    if (key in data && data[key] !== undefined) {
      out[key] = data[key];
    }
  }
  return out;
}

function paginateSorted<T>(
  sortedItems: T[],
  getId: (item: T) => string,
  cursor: string | null,
  pageSize: number
): ReadOnlyPageResult<T> {
  const startIndex = cursor
    ? sortedItems.findIndex(item => getId(item) > cursor)
    : 0;
  if (startIndex < 0) {
    return { items: [], nextCursor: null, hasMore: false, estimatedBillableReads: 1 };
  }
  const slice = sortedItems.slice(startIndex, startIndex + pageSize);
  const hasMore = startIndex + slice.length < sortedItems.length;
  const nextCursor = hasMore && slice.length > 0 ? getId(slice[slice.length - 1]) : null;
  return {
    items: slice,
    nextCursor,
    hasMore,
    estimatedBillableReads: Math.max(1, slice.length)
  };
}

/**
 * Leitor sintético em memória (zero cliente Firestore, zero rede) com paginação determinística.
 */
export class SyntheticReadOnlyAuditReader implements ReadOnlyAuditDataReader {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly sortedFamilies: Array<{
    familyId: string;
    data: Record<string, unknown>;
    members: Array<{ memberId: string; data: Record<string, unknown> }>;
  }>;
  private readonly sortedMemberships: SyntheticMembershipRecord[];
  private readonly membersByFamily = new Map<string, Array<{ memberId: string; data: Record<string, unknown> }>>();
  private readonly pageDelayMs: number;

  constructor(params: {
    projectId: string;
    databaseId: string;
    dataset: SyntheticAuditDataset;
    pageDelayMs?: number;
  }) {
    validateLocalNonDefaultTarget(params.projectId, params.databaseId);
    this.projectId = params.projectId;
    this.databaseId = params.databaseId;
    this.pageDelayMs = params.pageDelayMs ?? 0;

    this.sortedFamilies = [...params.dataset.families]
      .sort((a, b) => (a.familyId < b.familyId ? -1 : a.familyId > b.familyId ? 1 : 0))
      .map(f => {
        const sortedMembers = [...(f.members || [])]
          .sort((a, b) => (a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0))
          .map(m => ({
            memberId: m.memberId,
            data: pickProjectedFields(m.data || {}, MEMBER_REQUIRED_PROJECTION_FIELDS)
          }));
        this.membersByFamily.set(f.familyId, sortedMembers);
        return {
          familyId: f.familyId,
          data: pickProjectedFields(f.data || {}, FAMILY_REQUIRED_PROJECTION_FIELDS),
          members: sortedMembers
        };
      });

    this.sortedMemberships = [...params.dataset.memberships]
      .sort((a, b) => (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0))
      .map(m => ({
        docId: m.docId,
        data: pickProjectedFields(m.data || {}, MEMBERSHIP_REQUIRED_PROJECTION_FIELDS)
      }));
  }

  public getReaderMetadata(): ReadOnlyReaderMetadata {
    return {
      readerType: 'synthetic',
      projectId: this.projectId,
      databaseId: this.databaseId,
      targetVerificationStage: 'LOCAL_CONFIG_ONLY'
    };
  }

  private async maybeDelay(): Promise<void> {
    if (this.pageDelayMs > 0) {
      await new Promise(resolve => setTimeout(resolve, this.pageDelayMs));
    }
  }

  public async listFamiliesPage(
    cursor: string | null,
    pageSize: number
  ): Promise<ReadOnlyPageResult<{ familyId: string; data: Record<string, unknown> }>> {
    await this.maybeDelay();
    const res = paginateSorted(this.sortedFamilies, f => f.familyId, cursor, pageSize);
    return {
      items: res.items.map(f => ({ familyId: f.familyId, data: f.data })),
      nextCursor: res.nextCursor,
      hasMore: res.hasMore,
      estimatedBillableReads: res.estimatedBillableReads
    };
  }

  public async listMembershipsPage(
    cursor: string | null,
    pageSize: number
  ): Promise<ReadOnlyPageResult<SyntheticMembershipRecord>> {
    await this.maybeDelay();
    return paginateSorted(this.sortedMemberships, m => m.docId, cursor, pageSize);
  }

  public async listFamilyMembersPage(
    familyId: string,
    cursor: string | null,
    pageSize: number
  ): Promise<ReadOnlyPageResult<{ memberId: string; data: Record<string, unknown> }>> {
    await this.maybeDelay();
    const list = this.membersByFamily.get(familyId) || [];
    return paginateSorted(list, m => m.memberId, cursor, pageSize);
  }
}

/**
 * Leitor paginado e estritamente READ-ONLY para Firebase Firestore Emulator local validado.
 * Utiliza ordenação determinística por __name__, cursor startAfter, limit e projeção mínima de campos.
 */
export class EmulatorReadOnlyAuditReader implements ReadOnlyAuditDataReader {
  private readonly db: Firestore;
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly emulatorEndpoint: string;

  constructor(params: {
    firestoreDb: Firestore;
    projectId: string;
    databaseId: string;
    expectedProjectId?: string;
    expectedDatabaseId?: string;
  }) {
    validateLocalNonDefaultTarget(
      params.projectId,
      params.databaseId,
      params.expectedProjectId,
      params.expectedDatabaseId
    );
    const emulator = parseAndValidateLocalEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST);
    verifyFirestoreInstanceMatchesLocalEmulator({
      firestoreDb: params.firestoreDb,
      projectId: params.projectId,
      databaseId: params.databaseId,
      emulatorHost: emulator.host,
      emulatorPort: emulator.port
    });
    this.db = params.firestoreDb;
    this.projectId = params.projectId;
    this.databaseId = params.databaseId;
    this.emulatorEndpoint = emulator.normalized;
  }

  public getReaderMetadata(): ReadOnlyReaderMetadata {
    return {
      readerType: 'emulator',
      projectId: this.projectId,
      databaseId: this.databaseId,
      targetVerificationStage: 'LOCAL_EMULATOR_INSTANCE_VERIFIED',
      emulatorEndpoint: this.emulatorEndpoint
    };
  }

  public async listFamiliesPage(
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<{ familyId: string; data: Record<string, unknown> }>> {
    let q = this.db
      .collection('families')
      .orderBy('__name__')
      .select(...FAMILY_REQUIRED_PROJECTION_FIELDS)
      .limit(pageSize);
    if (cursor) {
      q = q.startAfter(cursor);
    }
    const snap = await withTimeout(q.get(), requestTimeoutMs, 'PAGE_TIMEOUT_FAMILIES');
    const items = snap.docs.map(d => ({
      familyId: d.id,
      data: (d.data() || {}) as Record<string, unknown>
    }));
    const hasMore = snap.docs.length === pageSize;
    const nextCursor = hasMore ? snap.docs[snap.docs.length - 1].id : null;
    return {
      items,
      nextCursor,
      hasMore,
      estimatedBillableReads: Math.max(1, snap.docs.length)
    };
  }

  public async listMembershipsPage(
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<SyntheticMembershipRecord>> {
    let q = this.db
      .collection('familyMemberships')
      .orderBy('__name__')
      .select(...MEMBERSHIP_REQUIRED_PROJECTION_FIELDS)
      .limit(pageSize);
    if (cursor) {
      q = q.startAfter(cursor);
    }
    const snap = await withTimeout(q.get(), requestTimeoutMs, 'PAGE_TIMEOUT_MEMBERSHIPS');
    const items = snap.docs.map(d => ({
      docId: d.id,
      data: (d.data() || {}) as Record<string, unknown>
    }));
    const hasMore = snap.docs.length === pageSize;
    const nextCursor = hasMore ? snap.docs[snap.docs.length - 1].id : null;
    return {
      items,
      nextCursor,
      hasMore,
      estimatedBillableReads: Math.max(1, snap.docs.length)
    };
  }

  public async listFamilyMembersPage(
    familyId: string,
    cursor: string | null,
    pageSize: number,
    requestTimeoutMs: number
  ): Promise<ReadOnlyPageResult<{ memberId: string; data: Record<string, unknown> }>> {
    let q = this.db
      .collection('families')
      .doc(familyId)
      .collection('members')
      .orderBy('__name__')
      .select(...MEMBER_REQUIRED_PROJECTION_FIELDS)
      .limit(pageSize);
    if (cursor) {
      q = q.startAfter(cursor);
    }
    const snap = await withTimeout(q.get(), requestTimeoutMs, 'PAGE_TIMEOUT_MEMBERS');
    const items = snap.docs.map(d => ({
      memberId: d.id,
      data: (d.data() || {}) as Record<string, unknown>
    }));
    const hasMore = snap.docs.length === pageSize;
    const nextCursor = hasMore ? snap.docs[snap.docs.length - 1].id : null;
    return {
      items,
      nextCursor,
      hasMore,
      estimatedBillableReads: Math.max(1, snap.docs.length)
    };
  }
}

class PageTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageTimeoutError';
  }
}

class MaxQuotaAbortError extends Error {
  public readonly reason: 'MAX_QUERIES_REACHED' | 'MAX_ATTEMPTS_REACHED' | 'AUTH_WINDOW_EXPIRED';
  constructor(reason: 'MAX_QUERIES_REACHED' | 'MAX_ATTEMPTS_REACHED' | 'AUTH_WINDOW_EXPIRED', message: string) {
    super(message);
    this.name = 'MaxQuotaAbortError';
    this.reason = reason;
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let timedOut = false;

  // Evita UnhandledPromiseRejection caso a promise original rejeite ou resolva após o timeout
  const guarded = promise.then(
    val => {
      if (timedOut) {
        throw new PageTimeoutError(`${label}: liquidação tardia descartada após timeout.`);
      }
      return val;
    },
    err => {
      if (timedOut) {
        return undefined as never;
      }
      throw err;
    }
  );
  // Silencia eventual rejeição residual se o race já venceu pelo timeout
  guarded.catch(() => {});

  try {
    return await Promise.race([
      guarded,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          reject(new PageTimeoutError(`${label}: tempo limite de ${timeoutMs}ms excedido.`));
        }, timeoutMs);
      })
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function validateLocalNonDefaultTarget(
  projectId: string,
  databaseId: string,
  expectedProjectId?: string,
  expectedDatabaseId?: string
): void {
  const proj = typeof projectId === 'string' ? projectId.trim() : '';
  const dbId = typeof databaseId === 'string' ? databaseId.trim() : '';
  if (!proj || /\s/.test(proj)) {
    throw new MembershipAuditError('INVALID_TARGET_CONFIG', 'projectId explícito e não-vazio é obrigatório.');
  }
  if (!dbId || /\s/.test(dbId)) {
    throw new MembershipAuditError('INVALID_TARGET_CONFIG', 'databaseId explícito e não-vazio é obrigatório.');
  }
  if (dbId.toLowerCase() === '(default)' || dbId.toLowerCase() === 'default') {
    throw new MembershipAuditError('DEFAULT_DATABASE_FORBIDDEN', 'Banco "(default)" é terminantemente proibido.');
  }
  if (expectedProjectId !== undefined && proj !== expectedProjectId) {
    throw new MembershipAuditError(
      'TARGET_MISMATCH',
      `Divergência de projectId: informado "${proj}", esperado "${expectedProjectId}".`
    );
  }
  if (expectedDatabaseId !== undefined && dbId !== expectedDatabaseId) {
    throw new MembershipAuditError(
      'TARGET_MISMATCH',
      `Divergência de databaseId: informado "${dbId}", esperado "${expectedDatabaseId}".`
    );
  }
}

function verifyFirestoreInstanceMatchesLocalEmulator(params: {
  firestoreDb: Firestore;
  projectId: string;
  databaseId: string;
  emulatorHost: string;
  emulatorPort: number;
}): void {
  const dbAny = params.firestoreDb as unknown as Record<string, unknown> | null;
  if (!dbAny || typeof dbAny !== 'object' || typeof dbAny.collection !== 'function') {
    throw new MembershipAuditError('INSTANCE_NOT_VERIFIED_AS_LOCAL_EMULATOR', 'Instância Firestore inválida.');
  }
  const settings = (dbAny._settings ?? dbAny.settings) as Record<string, unknown> | undefined;
  if (!settings || typeof settings !== 'object') {
    throw new MembershipAuditError(
      'INSTANCE_NOT_VERIFIED_AS_LOCAL_EMULATOR',
      'Não foi possível verificar as configurações da instância Firestore.'
    );
  }
  if (settings.ssl === true) {
    throw new MembershipAuditError(
      'REMOTE_ACCESS_DISABLED_IN_GATE',
      'Instância Firestore com SSL remoto é proibida neste gate.'
    );
  }
  const instanceProjectId =
    (typeof settings.projectId === 'string' && settings.projectId.trim()) ||
    (typeof dbAny._projectId === 'string' && dbAny._projectId.trim()) ||
    '';
  const instanceDatabaseId =
    (typeof settings.databaseId === 'string' && settings.databaseId.trim()) ||
    (typeof dbAny._databaseId === 'string' && dbAny._databaseId.trim()) ||
    '';

  if (!instanceProjectId) {
    throw new MembershipAuditError('INSTANCE_NOT_VERIFIED_AS_LOCAL_EMULATOR', 'projectId da instância ausente.');
  }
  if (instanceProjectId !== params.projectId) {
    throw new MembershipAuditError('TARGET_MISMATCH', `projectId da instância diverge (${instanceProjectId}).`);
  }
  if (!instanceDatabaseId) {
    throw new MembershipAuditError('INSTANCE_NOT_VERIFIED_AS_LOCAL_EMULATOR', 'databaseId da instância ausente.');
  }
  if (instanceDatabaseId.toLowerCase() === '(default)' || instanceDatabaseId.toLowerCase() === 'default') {
    throw new MembershipAuditError('DEFAULT_DATABASE_FORBIDDEN', 'Instância apontando para "(default)" proibida.');
  }
  if (instanceDatabaseId !== params.databaseId) {
    throw new MembershipAuditError('TARGET_MISMATCH', `databaseId da instância diverge (${instanceDatabaseId}).`);
  }

  const rawHost =
    (typeof settings.servicePath === 'string' && settings.servicePath.trim()) ||
    (typeof settings.host === 'string' && settings.host.trim()) ||
    '';
  const rawPort =
    typeof settings.port === 'number'
      ? settings.port
      : typeof settings.port === 'string'
        ? Number.parseInt(settings.port, 10)
        : Number.NaN;

  if (!rawHost || !Number.isInteger(rawPort)) {
    throw new MembershipAuditError(
      'REMOTE_ACCESS_DISABLED_IN_GATE',
      'Instância Firestore sem endpoint local explícito de emulador.'
    );
  }
  const normalizedHost = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (normalizedHost !== params.emulatorHost || rawPort !== params.emulatorPort) {
    throw new MembershipAuditError(
      'TARGET_MISMATCH',
      'Endpoint da instância Firestore diverge do FIRESTORE_EMULATOR_HOST validado.'
    );
  }
}

// ---------------------------------------------------------------------------
// 2. Bloco H — Coletor Paginado com Limites de Volume, Custo, Timeout e Concorrência
// ---------------------------------------------------------------------------

export async function collectPaginatedDataset(
  reader: ReadOnlyAuditDataReader,
  rawLimits?: AuditExecutionLimits,
  options?: CollectPaginatedDatasetOptions
): Promise<{
  dataset: SyntheticAuditDataset;
  metrics: CollectionExecutionMetrics;
}> {
  const limits = resolveAuditExecutionLimits(rawLimits);
  const nowFn = options?.getClockNowMs ?? (() => Date.now());
  const startedMs = nowFn();
  const authDeadlineMs = options?.authDeadlineMs;
  const collectionStartedAt = new Date(startedMs).toISOString();

  let pagesRead = 0;
  let queriesExecuted = 0;
  let attemptsExecuted = 0;
  let emptyQueriesCount = 0;
  let documentsReadCount = 0;
  let reservedDocumentSlots = 0;
  let activeReservedQueries = 0;
  let estimatedBillableReads = 0;
  let retriesExecuted = 0;
  let timedOutPendingQueriesCount = 0;
  let abortReason: AuditAbortReason = 'NONE';
  let isPartialReport = false;
  let finalized = false;

  const memberships: SyntheticMembershipRecord[] = [];
  const rawFamilies: Array<{ familyId: string; data: Record<string, unknown> }> = [];
  const familyMembersMap = new Map<string, Array<{ memberId: string; data: Record<string, unknown> }>>();
  const slotWaiters: Array<() => void> = [];

  function notifySlotWaiters(): void {
    while (slotWaiters.length > 0) {
      const wake = slotWaiters.shift();
      wake?.();
    }
  }

  function markAbort(reason: AuditAbortReason): void {
    if (!isPartialReport) {
      isPartialReport = true;
      abortReason = reason;
    }
    notifySlotWaiters();
  }

  function isAuthWindowExpired(currentNowMs = nowFn()): boolean {
    return authDeadlineMs !== undefined && currentNowMs >= authDeadlineMs;
  }

  function remainingBudgetMs(): number {
    const currentNowMs = nowFn();
    const durationRem = limits.maxDurationMs - (currentNowMs - startedMs);
    if (authDeadlineMs === undefined) {
      return durationRem;
    }
    return Math.min(durationRem, authDeadlineMs - currentNowMs);
  }

  function checkDuration(): boolean {
    const currentNowMs = nowFn();
    if (isAuthWindowExpired(currentNowMs)) {
      markAbort('AUTH_WINDOW_EXPIRED');
      return false;
    }
    if (limits.maxDurationMs - (currentNowMs - startedMs) <= 0) {
      markAbort('MAX_DURATION_EXCEEDED');
      return false;
    }
    return true;
  }

  function tryReserveDocumentSlots(desiredPageSize: number): { granted: number } | 'WAIT' | 'EXHAUSTED' {
    if (finalized || isPartialReport) {
      return 'EXHAUSTED';
    }
    const availableSlots = limits.maxDocuments - reservedDocumentSlots;
    if (availableSlots > 0) {
      const granted = Math.min(desiredPageSize, availableSlots);
      reservedDocumentSlots += granted;
      activeReservedQueries++;
      return { granted };
    }
    if (documentsReadCount < limits.maxDocuments && activeReservedQueries > 0) {
      return 'WAIT';
    }
    return 'EXHAUSTED';
  }

  function commitDocumentSlots(granted: number, actualCollected: number): void {
    activeReservedQueries = Math.max(0, activeReservedQueries - 1);
    if (!finalized) {
      const safeCollected = Math.min(granted, actualCollected);
      const unused = Math.max(0, granted - safeCollected);
      reservedDocumentSlots = Math.max(0, reservedDocumentSlots - unused);
    }
    notifySlotWaiters();
  }

  function releaseReservedSlotsOnCleanError(granted: number): void {
    activeReservedQueries = Math.max(0, activeReservedQueries - 1);
    if (!finalized) {
      reservedDocumentSlots = Math.max(0, reservedDocumentSlots - granted);
    }
    notifySlotWaiters();
  }

  function abandonReservedSlotsOnTimeout(): void {
    // Não devolve os slots reservados quando houve timeout, pois a consulta pode seguir em execução remota
    activeReservedQueries = Math.max(0, activeReservedQueries - 1);
    notifySlotWaiters();
  }

  async function waitForSlotOrAbort(): Promise<void> {
    const remMs = remainingBudgetMs();
    if (remMs <= 0 || finalized || isPartialReport) {
      return;
    }
    await new Promise<void>(resolve => {
      let resolved = false;
      const done = () => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          resolve();
        }
      };
      const timer = setTimeout(done, Math.min(25, remMs));
      slotWaiters.push(done);
    });
  }

  async function executeWithRetry<T>(
    fn: (timeoutMs: number) => Promise<T>,
    onTimeoutAbandon?: () => void
  ): Promise<T> {
    if (isAuthWindowExpired()) {
      throw new MaxQuotaAbortError(
        'AUTH_WINDOW_EXPIRED',
        'Janela de autorização expirada antes da emissão de nova consulta.'
      );
    }
    if (queriesExecuted >= limits.maxQueries) {
      throw new MaxQuotaAbortError('MAX_QUERIES_REACHED', `Limite maxQueries (${limits.maxQueries}) atingido.`);
    }
    queriesExecuted++;

    let attempt = 0;
    while (true) {
      if (isAuthWindowExpired()) {
        throw new MaxQuotaAbortError(
          'AUTH_WINDOW_EXPIRED',
          'Janela de autorização expirada: nenhuma nova tentativa ou retry permitido.'
        );
      }
      if (finalized || isPartialReport) {
        throw new PageTimeoutError('ABORTED_BEFORE_ATTEMPT');
      }
      if (attemptsExecuted >= limits.maxAttempts) {
        throw new MaxQuotaAbortError('MAX_ATTEMPTS_REACHED', `Limite maxAttempts (${limits.maxAttempts}) atingido.`);
      }
      attemptsExecuted++;

      const rem = remainingBudgetMs();
      if (rem <= 0) {
        if (isAuthWindowExpired()) {
          throw new MaxQuotaAbortError(
            'AUTH_WINDOW_EXPIRED',
            'Janela de autorização expirada durante coleta.'
          );
        }
        timedOutPendingQueriesCount++;
        onTimeoutAbandon?.();
        throw new PageTimeoutError('MAX_DURATION_EXCEEDED');
      }
      const effectiveTimeout = Math.min(limits.requestTimeoutMs, rem);
      let attemptTimedOut = false;
      const attemptPromise = fn(effectiveTimeout);
      // Silencia eventual rejeição tardia caso o race/timeout vença antes
      attemptPromise.catch(() => {});

      let attemptTimer: NodeJS.Timeout | undefined;
      try {
        const result = await Promise.race([
          attemptPromise,
          new Promise<never>((_, reject) => {
            attemptTimer = setTimeout(() => {
              attemptTimedOut = true;
              timedOutPendingQueriesCount++;
              reject(new PageTimeoutError(`REQUEST_TIMEOUT_${effectiveTimeout}ms`));
            }, effectiveTimeout);
          })
        ]);
        if (finalized || attemptTimedOut) {
          throw new PageTimeoutError('LATE_SETTLEMENT_DISCARDED');
        }
        return result;
      } catch (err) {
        if (err instanceof PageTimeoutError) {
          if (!attemptTimedOut && err.message.includes('tempo limite')) {
            timedOutPendingQueriesCount++;
          }
          onTimeoutAbandon?.();
        }
        if (isAuthWindowExpired()) {
          throw new MaxQuotaAbortError(
            'AUTH_WINDOW_EXPIRED',
            'Janela de autorização expirada: retry bloqueado.'
          );
        }
        if (finalized || isPartialReport || attempt >= limits.maxRetries) {
          throw err;
        }
        attempt++;
        retriesExecuted++;
      } finally {
        if (attemptTimer) clearTimeout(attemptTimer);
      }
    }
  }

  try {
    // Fase 1: Paginação determinística de families com reserva atômica de orçamento
    let famCursor: string | null = null;
    while (checkDuration() && !isPartialReport) {
      if (rawFamilies.length >= limits.maxFamilies) {
        markAbort('MAX_FAMILIES_REACHED');
        break;
      }
      const remainingFamBudget = limits.maxFamilies - rawFamilies.length;
      const reservation = tryReserveDocumentSlots(Math.min(limits.pageSize, remainingFamBudget));
      if (reservation === 'EXHAUSTED') {
        markAbort('MAX_DOCUMENTS_REACHED');
        break;
      }
      if (reservation === 'WAIT') {
        await waitForSlotOrAbort();
        continue;
      }

      const granted = reservation.granted;
      let page: ReadOnlyPageResult<{ familyId: string; data: Record<string, unknown> }>;
      let timedOutAttempt = false;
      try {
        page = await executeWithRetry(
          t => reader.listFamiliesPage(famCursor, granted, t),
          () => {
            timedOutAttempt = true;
          }
        );
      } catch (err) {
        if (timedOutAttempt || err instanceof PageTimeoutError) {
          abandonReservedSlotsOnTimeout();
        } else {
          releaseReservedSlotsOnCleanError(granted);
        }
        throw err;
      }

      if (finalized) {
        releaseReservedSlotsOnCleanError(granted);
        break;
      }

      const acceptedItems = page.items.slice(0, granted);
      const truncatedLocally = page.items.length > acceptedItems.length;
      commitDocumentSlots(granted, acceptedItems.length);

      pagesRead++;
      if (acceptedItems.length === 0) {
        emptyQueriesCount++;
      }
      estimatedBillableReads += Math.max(1, page.estimatedBillableReads, acceptedItems.length);
      rawFamilies.push(...acceptedItems);
      documentsReadCount += acceptedItems.length;

      if (rawFamilies.length >= limits.maxFamilies && (page.hasMore || truncatedLocally)) {
        markAbort('MAX_FAMILIES_REACHED');
        break;
      }
      if (documentsReadCount >= limits.maxDocuments && (page.hasMore || truncatedLocally)) {
        markAbort('MAX_DOCUMENTS_REACHED');
        break;
      }
      if (!page.hasMore || !page.nextCursor) {
        break;
      }
      famCursor = page.nextCursor;
    }

    // Fase 2: Paginação determinística de familyMemberships com reserva atômica de orçamento
    if (!isPartialReport) {
      let memCursor: string | null = null;
      while (checkDuration() && !isPartialReport) {
        const reservation = tryReserveDocumentSlots(limits.pageSize);
        if (reservation === 'EXHAUSTED') {
          markAbort('MAX_DOCUMENTS_REACHED');
          break;
        }
        if (reservation === 'WAIT') {
          await waitForSlotOrAbort();
          continue;
        }

        const granted = reservation.granted;
        let page: ReadOnlyPageResult<SyntheticMembershipRecord>;
        let timedOutAttempt = false;
        try {
          page = await executeWithRetry(
            t => reader.listMembershipsPage(memCursor, granted, t),
            () => {
              timedOutAttempt = true;
            }
          );
        } catch (err) {
          if (timedOutAttempt || err instanceof PageTimeoutError) {
            abandonReservedSlotsOnTimeout();
          } else {
            releaseReservedSlotsOnCleanError(granted);
          }
          throw err;
        }

        if (finalized) {
          releaseReservedSlotsOnCleanError(granted);
          break;
        }

        const acceptedItems = page.items.slice(0, granted);
        const truncatedLocally = page.items.length > acceptedItems.length;
        commitDocumentSlots(granted, acceptedItems.length);

        pagesRead++;
        if (acceptedItems.length === 0) {
          emptyQueriesCount++;
        }
        estimatedBillableReads += Math.max(1, page.estimatedBillableReads, acceptedItems.length);
        memberships.push(...acceptedItems);
        documentsReadCount += acceptedItems.length;

        if (documentsReadCount >= limits.maxDocuments && (page.hasMore || truncatedLocally)) {
          markAbort('MAX_DOCUMENTS_REACHED');
          break;
        }
        if (!page.hasMore || !page.nextCursor) {
          break;
        }
        memCursor = page.nextCursor;
      }
    }

    // Fase 3: Paginação de subcoleções families/{familyId}/members com reserva síncrona atômica de orçamento
    if (!isPartialReport && rawFamilies.length > 0) {
      let idx = 0;
      const workerCount = Math.min(limits.maxConcurrency, rawFamilies.length);

      const worker = async () => {
        while (!isPartialReport && !finalized && checkDuration()) {
          const currentIdx = idx++;
          if (currentIdx >= rawFamilies.length) {
            return;
          }
          const fam = rawFamilies[currentIdx];
          const collectedMembers: Array<{ memberId: string; data: Record<string, unknown> }> = [];
          let mbrCursor: string | null = null;

          while (!isPartialReport && !finalized && checkDuration()) {
            const reservation = tryReserveDocumentSlots(limits.pageSize);
            if (reservation === 'EXHAUSTED') {
              markAbort('MAX_DOCUMENTS_REACHED');
              familyMembersMap.set(fam.familyId, collectedMembers);
              return;
            }
            if (reservation === 'WAIT') {
              await waitForSlotOrAbort();
              continue;
            }

            const granted = reservation.granted;
            let page: ReadOnlyPageResult<{ memberId: string; data: Record<string, unknown> }>;
            let timedOutAttempt = false;
            try {
              page = await executeWithRetry(
                t => reader.listFamilyMembersPage(fam.familyId, mbrCursor, granted, t),
                () => {
                  timedOutAttempt = true;
                }
              );
            } catch (err) {
              if (timedOutAttempt || err instanceof PageTimeoutError) {
                abandonReservedSlotsOnTimeout();
              } else {
                releaseReservedSlotsOnCleanError(granted);
              }
              familyMembersMap.set(fam.familyId, collectedMembers);
              throw err;
            }

            if (finalized) {
              releaseReservedSlotsOnCleanError(granted);
              return;
            }

            const acceptedItems = page.items.slice(0, granted);
            const truncatedLocally = page.items.length > acceptedItems.length;
            commitDocumentSlots(granted, acceptedItems.length);

            pagesRead++;
            if (acceptedItems.length === 0) {
              emptyQueriesCount++;
            }
            estimatedBillableReads += Math.max(1, page.estimatedBillableReads, acceptedItems.length);
            collectedMembers.push(...acceptedItems);
            documentsReadCount += acceptedItems.length;

            if (documentsReadCount >= limits.maxDocuments && (page.hasMore || truncatedLocally)) {
              markAbort('MAX_DOCUMENTS_REACHED');
              familyMembersMap.set(fam.familyId, collectedMembers);
              return;
            }
            if (!page.hasMore || !page.nextCursor) {
              break;
            }
            mbrCursor = page.nextCursor;
          }
          familyMembersMap.set(fam.familyId, collectedMembers);
        }
      };

      const settledWorkers = await Promise.allSettled(
        Array.from({ length: workerCount }, () => worker())
      );
      const firstRejected = settledWorkers.find(
        (r): r is PromiseRejectedResult => r.status === 'rejected'
      );
      if (firstRejected) {
        throw firstRejected.reason;
      }
    }
  } catch (err) {
    if (err instanceof MaxQuotaAbortError) {
      markAbort(err.reason);
    } else if (err instanceof PageTimeoutError) {
      markAbort(
        err.message.includes('MAX_DURATION_EXCEEDED') ? 'MAX_DURATION_EXCEEDED' : 'PAGE_TIMEOUT'
      );
    } else {
      markAbort('READ_ERROR');
    }
  } finally {
    finalized = true;
    notifySlotWaiters();
  }

  const finishedMs = nowFn();
  const totalEstimatedBillableReads =
    estimatedBillableReads + retriesExecuted + timedOutPendingQueriesCount;

  const families: SyntheticFamilyRecord[] = rawFamilies.map(f => ({
    familyId: f.familyId,
    data: f.data,
    members: familyMembersMap.get(f.familyId) || []
  }));

  const frozenLimits = Object.freeze({ ...limits });
  const frozenMetrics: CollectionExecutionMetrics = Object.freeze({
    collectionStartedAt,
    collectionFinishedAt: new Date(finishedMs).toISOString(),
    durationMs: Math.max(0, finishedMs - startedMs),
    consistencyWindowModel: 'NON_ATOMIC_PAGINATED_READ_ONLY_SNAPSHOT',
    temporalConsistencyCaveat:
      'Varredura paginada read-only não constitui snapshot atômico global entre coleções. ' +
      'Documentos alterados durante a janela de leitura podem gerar divergência transitória e exigem revalidação pontual antes de qualquer remediação.',
    pagesRead,
    queriesExecuted,
    attemptsExecuted,
    emptyQueriesCount,
    documentsReadCount,
    estimatedBillableReads: totalEstimatedBillableReads,
    billableReadsEstimationCaveat:
      'Estimativa local aproximada (NÃO equivale ao faturamento oficial do GCP, não cancela trabalho remoto em caso de timeout e deve ser reconciliada no Billing/Monitoring oficial do GCP).',
    retriesExecuted,
    timedOutPendingQueriesCount,
    maxConcurrencyRecommendedForFirstRealAudit: 1,
    limitsApplied: frozenLimits,
    isPartialReport,
    abortReason,
    deployBlockingReason: isPartialReport
      ? `Relatório parcial (${abortReason}): proibido aprovar deploy de Security Rules com base em auditoria incompleta.`
      : null
  });

  return {
    dataset: { families, memberships },
    metrics: frozenMetrics
  };
}

// ---------------------------------------------------------------------------
// 3. Blocos D & E — Validação Estrita de Alvo e Autorização Remota G3-B (Fail-Closed no G3-A)
// ---------------------------------------------------------------------------

export type RemoteAuthorizationSignatureAlgorithm = 'ED25519' | 'HMAC-SHA256';

export interface RemoteAuthorizationContract {
  readonly authorizationId: string;
  readonly projectId: string;
  readonly databaseId: string;
  readonly purpose: string;
  readonly collectionScope: readonly string[];
  /** Identidade emissora/aprovadora, obrigatoriamente distinta da executora. */
  readonly issuerIdentity: string;
  /** Identidade executora esperada no runtime (ex.: casajunto-ro-auditor@...). */
  readonly expectedAdminIdentity: string;
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly executionId: string;
  readonly codeVersion: string;
  readonly signatureAlgorithm: RemoteAuthorizationSignatureAlgorithm;
  readonly signature: string;
}

export interface RemoteAuthorizationVerifier {
  verifySignature(contract: RemoteAuthorizationContract): Promise<boolean> | boolean;
}

export interface RemoteCustomRoleDefinition {
  readonly roleName: string;
  readonly includedPermissions: readonly string[];
  readonly stage?: string;
}

export type IamEvidenceReliability =
  | 'AUTHORITATIVE_POLICY_EVALUATOR'
  | 'DECLARED_UNVERIFIED'
  | 'INCONCLUSIVE'
  | 'UNKNOWN';

export type IamDatabaseConditionState =
  | 'SCOPED_TO_CANONICAL_DATABASE'
  | 'UNBOUNDED'
  | 'MISMATCH'
  | 'UNKNOWN';

export interface RemoteRuntimeIdentityResult {
  readonly activePrincipal: string;
  readonly verifiedViaExternalRuntime: boolean;
  readonly evidenceSource: string;
  readonly evidenceReliability: IamEvidenceReliability;
  readonly effectiveRoles: readonly string[];
  readonly inheritedRoles?: readonly string[];
  readonly customRoleDefinitions?: readonly RemoteCustomRoleDefinition[];
  readonly effectivePermissions: readonly string[];
  readonly hasUnknownOrInconclusivePermissions?: boolean;
  readonly iamConditionVerified: boolean;
  readonly iamConditionState: IamDatabaseConditionState;
  readonly scopedDatabaseId?: string;
}

export interface RemoteRuntimePreflightChecker {
  inspectActiveRuntimeIdentity(): Promise<RemoteRuntimeIdentityResult>;
}

export interface SingleUseReservationInput {
  readonly executionId: string;
  readonly authorizationId: string;
  readonly issuerIdentity: string;
  readonly expectedAdminIdentity: string;
  readonly expiresAt: string;
}

export type SingleUseStoreKind =
  | 'EXTERNAL_PERSISTENT_CAS_STORE'
  | 'LOCAL_TEST_PERSISTENT_MOCK_STORE'
  | 'EPHEMERAL_IN_MEMORY_ONLY';

export interface SingleUseReservationResult {
  readonly reserved: boolean;
  readonly storeKind: SingleUseStoreKind;
  readonly persistenceVerified: boolean;
}

/**
 * Contrato de armazenamento externo persistente e atômico (CAS) para proteção anti-replay single-use.
 * IMPORTANTE (G3-B Blocker): a SA auditora read-only NÃO possui permissão de escrita no Firestore,
 * portanto este store DEVE residir fora do Firestore auditado (ex.: banco/cofre externo inacessível à SA auditora).
 */
export interface SingleUseExecutionStore {
  reserveSingleUseExecution(input: SingleUseReservationInput): Promise<SingleUseReservationResult>;
}

function canonicalContractSigningPayload(contract: Omit<RemoteAuthorizationContract, 'signature'>): string {
  return JSON.stringify({
    authorizationId: contract.authorizationId,
    projectId: contract.projectId,
    databaseId: contract.databaseId,
    purpose: contract.purpose,
    collectionScope: [...contract.collectionScope].sort(),
    issuerIdentity: contract.issuerIdentity,
    expectedAdminIdentity: contract.expectedAdminIdentity,
    issuedAt: contract.issuedAt,
    expiresAt: contract.expiresAt,
    executionId: contract.executionId,
    codeVersion: contract.codeVersion,
    signatureAlgorithm: contract.signatureAlgorithm
  });
}

export function createHmacAuthorizationProofSignature(
  contractWithoutSig: Omit<RemoteAuthorizationContract, 'signature'>,
  signingSecret: string | Buffer
): string {
  return createHmac('sha256', signingSecret)
    .update(canonicalContractSigningPayload(contractWithoutSig))
    .digest('hex');
}

export function createHmacAuthorizationVerifier(
  signingSecret: string | Buffer
): RemoteAuthorizationVerifier {
  return {
    verifySignature(contract: RemoteAuthorizationContract): boolean {
      if (contract.signatureAlgorithm !== 'HMAC-SHA256') {
        return false;
      }
      const secretBuf = typeof signingSecret === 'string' ? Buffer.from(signingSecret, 'utf8') : signingSecret;
      if (secretBuf.length < 16 || !/^[a-f0-9]{64}$/i.test(contract.signature)) {
        return false;
      }
      const { signature: _sig, ...rest } = contract;
      const expectedHex = createHmacAuthorizationProofSignature(rest, secretBuf);
      const actualBuf = Buffer.from(contract.signature.toLowerCase(), 'hex');
      const expectedBuf = Buffer.from(expectedHex.toLowerCase(), 'hex');
      if (actualBuf.length !== expectedBuf.length) {
        return false;
      }
      return timingSafeEqual(actualBuf, expectedBuf);
    }
  };
}

export function createEd25519AuthorizationProofSignature(
  contractWithoutSig: Omit<RemoteAuthorizationContract, 'signature'>,
  privateKey: KeyLike | string | Buffer
): string {
  const payload = Buffer.from(canonicalContractSigningPayload(contractWithoutSig), 'utf8');
  return cryptoSign(null, payload, privateKey).toString('base64');
}

export function createEd25519AuthorizationVerifier(
  publicKey: KeyLike | string | Buffer
): RemoteAuthorizationVerifier {
  return {
    verifySignature(contract: RemoteAuthorizationContract): boolean {
      if (contract.signatureAlgorithm !== 'ED25519') {
        return false;
      }
      if (typeof contract.signature !== 'string' || contract.signature.trim().length === 0) {
        return false;
      }
      try {
        const sigBuf = Buffer.from(contract.signature, 'base64');
        if (sigBuf.length === 0) {
          return false;
        }
        const { signature: _sig, ...rest } = contract;
        const payload = Buffer.from(canonicalContractSigningPayload(rest), 'utf8');
        return cryptoVerify(null, payload, publicKey, sigBuf);
      } catch {
        return false;
      }
    }
  };
}

/**
 * Valida contrato de autorização remota + alvo canônico + separação emissor/executor
 * SEM inicializar SDK, credenciais ou rede.
 */
export async function validateRemoteAuthorizationContract(params: {
  contract: RemoteAuthorizationContract | null | undefined;
  verifier: RemoteAuthorizationVerifier | null | undefined;
  expectedCodeVersion?: string;
  now?: Date;
  rawInputFlags?: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
}): Promise<void> {
  const env = params.env ?? process.env;
  const rawFlags = params.rawInputFlags ?? {};

  // 1. Rejeita expressamente flags simples, env vars isoladas ou tickets arbitrários
  if (
    'allowRemoteReadOnly' in rawFlags ||
    'authorizedReadOnlyTicket' in rawFlags ||
    'ticket' in rawFlags ||
    env.ALLOW_REMOTE_READONLY !== undefined ||
    env.G3B_ALLOW_REMOTE !== undefined ||
    env.CASAJUNTO_ALLOW_REMOTE_AUDIT !== undefined
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Autorização por flag simples, variável de ambiente isolada ou ticket arbitrário é estritamente proibida.'
    );
  }

  // 2. Rejeita configuração de emulador misturada ao modo remoto
  if (env.FIRESTORE_EMULATOR_HOST !== undefined && env.FIRESTORE_EMULATOR_HOST.trim().length > 0) {
    throw new RemoteExecutionNotAuthorizedError(
      'EMULATOR_CONFIG_IN_REMOTE_MODE',
      'Configuração de FIRESTORE_EMULATOR_HOST não é permitida no adaptador remoto.'
    );
  }

  const c = params.contract;
  if (!c || typeof c !== 'object') {
    throw new RemoteExecutionNotAuthorizedError(
      'MISSING_OR_MALFORMED_CONTRACT',
      'Contrato formal de autorização remota ausente.'
    );
  }

  const requiredStrings: Array<keyof RemoteAuthorizationContract> = [
    'authorizationId',
    'projectId',
    'databaseId',
    'purpose',
    'issuerIdentity',
    'expectedAdminIdentity',
    'issuedAt',
    'expiresAt',
    'executionId',
    'codeVersion',
    'signature'
  ];

  for (const field of requiredStrings) {
    const val = c[field];
    if (typeof val !== 'string' || val.trim().length === 0) {
      throw new RemoteExecutionNotAuthorizedError(
        'MISSING_OR_MALFORMED_CONTRACT',
        `Campo obrigatório do contrato ausente ou vazio: ${String(field)}.`
      );
    }
  }

  // Separação rigorosa entre emissor da autorização e identidade executora (proíbe autoautorização)
  if (c.issuerIdentity.trim().toLowerCase() === c.expectedAdminIdentity.trim().toLowerCase()) {
    throw new RemoteExecutionNotAuthorizedError(
      'ISSUER_EXECUTOR_SEPARATION_VIOLATION',
      'issuerIdentity não pode ser igual a expectedAdminIdentity (proibida autoautorização da SA executora).'
    );
  }

  // 3. Validação estrita de Target (Project ID & Named Database ID canônicos)
  if (c.databaseId.trim().toLowerCase() === '(default)' || c.databaseId.trim().toLowerCase() === 'default') {
    throw new RemoteExecutionNotAuthorizedError(
      'DEFAULT_DATABASE_FORBIDDEN',
      'Banco "(default)" é terminantemente proibido para auditoria remota.'
    );
  }
  if (c.projectId !== CANONICAL_PROJECT_ID) {
    throw new RemoteExecutionNotAuthorizedError(
      'PROJECT_MISMATCH',
      `Project ID divergente: esperado "${CANONICAL_PROJECT_ID}".`
    );
  }
  if (c.databaseId !== CANONICAL_DATABASE_ID) {
    throw new RemoteExecutionNotAuthorizedError(
      'DATABASE_MISMATCH',
      `Database ID divergente: esperado "${CANONICAL_DATABASE_ID}".`
    );
  }

  // 4. Validação de finalidade e escopo mínimo
  if (c.purpose !== EXPECTED_REMOTE_AUDIT_PURPOSE) {
    throw new RemoteExecutionNotAuthorizedError(
      'PURPOSE_MISMATCH',
      'Finalidade do contrato não autorizada.'
    );
  }

  if (!Array.isArray(c.collectionScope) || c.collectionScope.length === 0) {
    throw new RemoteExecutionNotAuthorizedError(
      'SCOPE_MISMATCH',
      'collectionScope deve declarar explicitamente as coleções read-only permitidas.'
    );
  }
  for (const scopeItem of c.collectionScope) {
    if (
      typeof scopeItem !== 'string' ||
      !(ALLOWED_REMOTE_AUDIT_COLLECTION_SCOPE as readonly string[]).includes(scopeItem)
    ) {
      throw new RemoteExecutionNotAuthorizedError(
        'SCOPE_MISMATCH',
        'Escopo de coleção fora da política mínima read-only.'
      );
    }
  }

  // 5. Validação de janela temporal (issuedAt <= now < expiresAt e janela máxima 2h)
  const nowMs = (params.now ?? new Date()).getTime();
  const issuedMs = Date.parse(c.issuedAt);
  const expiresMs = Date.parse(c.expiresAt);
  if (!Number.isFinite(issuedMs) || !Number.isFinite(expiresMs) || expiresMs <= issuedMs) {
    throw new RemoteExecutionNotAuthorizedError(
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Timestamps issuedAt/expiresAt inválidos no contrato de autorização.'
    );
  }
  if (nowMs < issuedMs - 60_000 || nowMs >= expiresMs) {
    throw new RemoteExecutionNotAuthorizedError(
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Contrato de autorização expirado ou fora da janela válida.'
    );
  }
  if (expiresMs - issuedMs > 2 * 60 * 60 * 1000) {
    throw new RemoteExecutionNotAuthorizedError(
      'EXPIRED_OR_INVALID_TIMESTAMP',
      'Janela de validade do contrato excede o máximo permitido de 2 horas.'
    );
  }

  if (params.expectedCodeVersion && c.codeVersion !== params.expectedCodeVersion) {
    throw new RemoteExecutionNotAuthorizedError(
      'MISSING_OR_MALFORMED_CONTRACT',
      'codeVersion do contrato diverge da versão em execução.'
    );
  }

  // 6. Verificação criptográfica da assinatura (ED25519 ou HMAC-SHA256 com verificador externo)
  if (
    (c.signatureAlgorithm !== 'ED25519' && c.signatureAlgorithm !== 'HMAC-SHA256') ||
    !params.verifier
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'INVALID_SIGNATURE',
      'Verificador criptográfico ausente ou algoritmo de assinatura não suportado.'
    );
  }
  const sigOk = await params.verifier.verifySignature(c);
  if (!sigOk) {
    throw new RemoteExecutionNotAuthorizedError(
      'INVALID_SIGNATURE',
      'Assinatura criptográfica da autorização remota inválida.'
    );
  }
}

/**
 * Garante uso único persistente via store externo CAS antes de qualquer execução remota (G3-B).
 * Rejeita stores apenas em memória ou inexistentes.
 */
export async function validateAndConsumeSingleUseAuthorization(params: {
  contract: RemoteAuthorizationContract;
  singleUseStore: SingleUseExecutionStore | null | undefined;
}): Promise<void> {
  if (!params.singleUseStore) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Store persistente externo (CAS) obrigatório para autorização single-use; proteção apenas em memória de processo não é aceita.'
    );
  }

  const reservation = await params.singleUseStore.reserveSingleUseExecution({
    executionId: params.contract.executionId,
    authorizationId: params.contract.authorizationId,
    issuerIdentity: params.contract.issuerIdentity,
    expectedAdminIdentity: params.contract.expectedAdminIdentity,
    expiresAt: params.contract.expiresAt
  });

  if (
    !reservation ||
    !reservation.persistenceVerified ||
    reservation.storeKind === 'EPHEMERAL_IN_MEMORY_ONLY'
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_STORE_REQUIRED',
      'Store anti-replay não garante persistência entre reinicializações (falha fechada).'
    );
  }

  if (!reservation.reserved) {
    throw new RemoteExecutionNotAuthorizedError(
      'REPLAY_EXECUTION_ID',
      'executionId já consumido anteriormente (proteção persistente contra replay).'
    );
  }
}

function isAllowedReadOnlyIamPermission(permission: string): boolean {
  return (ALLOWED_IAM_READONLY_PERMISSIONS as readonly string[]).includes(permission);
}

function isCustomRoleName(roleName: string): boolean {
  return roleName.includes('/roles/') || roleName.startsWith('projects/') || roleName.startsWith('organizations/');
}

/**
 * Pré-voo estrito de identidade e permissões IAM efetivas para futuro G3-B (testável por mock no G3-A; NUNCA invoca GCP real no G3-A).
 * Falha fechado para papéis customizados não expandidos, permissões de escrita/admin, herança indevida,
 * condições IAM irrestritas e evidências desconhecidas ou inconclusivas.
 */
export async function validateRemoteRuntimeIamPreflight(params: {
  contract: RemoteAuthorizationContract;
  preflightChecker: RemoteRuntimePreflightChecker;
}): Promise<RemoteRuntimeIdentityResult> {
  const identity = await params.preflightChecker.inspectActiveRuntimeIdentity();
  if (!identity.verifiedViaExternalRuntime || identity.activePrincipal !== params.contract.expectedAdminIdentity) {
    throw new RemoteExecutionNotAuthorizedError(
      'IDENTITY_MISMATCH',
      'Identidade ativa de execução não corresponde à expectedAdminIdentity autorizada.'
    );
  }

  if (
    identity.evidenceReliability !== 'AUTHORITATIVE_POLICY_EVALUATOR' ||
    typeof identity.evidenceSource !== 'string' ||
    identity.evidenceSource.trim().length === 0 ||
    identity.hasUnknownOrInconclusivePermissions === true
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      `Evidência de permissões IAM ausente, não autoritativa ou inconclusiva (${identity.evidenceReliability}).`
    );
  }

  if (
    !identity.iamConditionVerified ||
    identity.iamConditionState !== 'SCOPED_TO_CANONICAL_DATABASE' ||
    identity.scopedDatabaseId !== CANONICAL_DATABASE_ID
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      `Condição IAM/escopo de banco não restrito ao banco canônico "${CANONICAL_DATABASE_ID}" (estado: ${identity.iamConditionState}).`
    );
  }

  const allRoles = [...identity.effectiveRoles, ...(identity.inheritedRoles ?? [])];
  if (allRoles.length === 0) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'Identidade de auditoria sem nenhum papel IAM efetivo ou herdado declarado.'
    );
  }

  const forbiddenBroadOrWriteRoles = [
    'roles/owner',
    'roles/editor',
    'roles/datastore.owner',
    'roles/datastore.user',
    'roles/datastore.importExportAdmin',
    'roles/datastore.indexAdmin',
    'roles/firebase.admin',
    'roles/firebase.developAdmin',
    'roles/firebaseauth.admin',
    'roles/iam.securityAdmin',
    'roles/iam.serviceAccountTokenCreator'
  ];

  for (const role of allRoles) {
    if (
      forbiddenBroadOrWriteRoles.includes(role) ||
      role.startsWith('roles/iam.') ||
      role.endsWith('.admin') ||
      role.endsWith('.owner') ||
      role.endsWith('.editor')
    ) {
      throw new RemoteExecutionNotAuthorizedError(
        'IAM_PREFLIGHT_REJECTED',
        `Identidade possui papel amplo, herdado ou de escrita proibido pelo menor privilégio: ${role}.`
      );
    }

    if (isCustomRoleName(role)) {
      const customDef = identity.customRoleDefinitions?.find(d => d.roleName === role);
      if (!customDef || !Array.isArray(customDef.includedPermissions) || customDef.includedPermissions.length === 0) {
        throw new RemoteExecutionNotAuthorizedError(
          'IAM_PREFLIGHT_REJECTED',
          `Custom role "${role}" rejeitada: definição explícita de includedPermissions ausente (prefixo não basta).`
        );
      }
      for (const perm of customDef.includedPermissions) {
        if (!isAllowedReadOnlyIamPermission(perm)) {
          throw new RemoteExecutionNotAuthorizedError(
            'IAM_PREFLIGHT_REJECTED',
            `Custom role "${role}" contém permissão fora da allowlist estrita read-only: "${perm}".`
          );
        }
      }
    } else if (role !== 'roles/datastore.viewer') {
      throw new RemoteExecutionNotAuthorizedError(
        'IAM_PREFLIGHT_REJECTED',
        `Papel IAM "${role}" não reconhecido na allowlist estrita read-only.`
      );
    }
  }

  if (!Array.isArray(identity.effectivePermissions) || identity.effectivePermissions.length === 0) {
    throw new RemoteExecutionNotAuthorizedError(
      'IAM_PREFLIGHT_REJECTED',
      'effectivePermissions ausente ou vazio na evidência de preflight IAM.'
    );
  }

  for (const perm of identity.effectivePermissions) {
    if (typeof perm !== 'string' || !isAllowedReadOnlyIamPermission(perm)) {
      throw new RemoteExecutionNotAuthorizedError(
        'IAM_PREFLIGHT_REJECTED',
        `Permissão efetiva fora da allowlist estrita read-only (possível escrita/admin/wildcard): "${String(perm)}".`
      );
    }
  }

  for (const requiredPerm of REQUIRED_IAM_READONLY_PERMISSIONS) {
    if (!identity.effectivePermissions.includes(requiredPerm)) {
      throw new RemoteExecutionNotAuthorizedError(
        'IAM_PREFLIGHT_REJECTED',
        `Permissão mínima de leitura ausente nas permissões efetivas: "${requiredPerm}".`
      );
    }
  }

  return identity;
}

/**
 * Adaptador remoto administrativo estritamente DESABILITADO no gate B.5.5-PRE-PILOT-G3-A / G3-A-HF1.
 * O bloqueio incondicional REMOTE_EXECUTION_ENABLED === false ocorre ANTES de qualquer chamada externa,
 * verificador de assinatura, preflight IAM/identidade, store anti-replay, credenciais, SDK ou rede.
 */
export class RemoteReadOnlyMembershipAuditAdapter {
  public static readonly gateStatus = 'DISABLED_IN_G3A' as const;
  public static readonly remoteExecutionEnabled = REMOTE_EXECUTION_ENABLED;

  public static async executeAuthorizedRemoteAudit(params: {
    contract?: RemoteAuthorizationContract | null;
    verifier?: RemoteAuthorizationVerifier | null;
    preflightChecker?: RemoteRuntimePreflightChecker;
    singleUseStore?: SingleUseExecutionStore | null;
    expectedCodeVersion?: string;
    rawInputFlags?: Record<string, unknown>;
    env?: NodeJS.ProcessEnv;
    onClientInitAttempted?: () => void;
    onCredentialLoadAttempted?: () => void;
    onNetworkCallAttempted?: () => void;
  }): Promise<never> {
    // Bloqueio incondicional do Gate G3-A na primeira linha:
    // NUNCA invoca verificador externo, preflight, store anti-replay, credenciais, SDK ou rede.
    if (!REMOTE_EXECUTION_ENABLED || !this.remoteExecutionEnabled) {
      throw new RemoteExecutionNotAuthorizedError(
        'GATE_G3A_REMOTE_DISABLED',
        'Execução remota estritamente não autorizada no gate B.5.5-PRE-PILOT-G3-A (REMOTE_EXECUTION_NOT_AUTHORIZED).'
      );
    }

    // Pipeline abaixo é estrutural para futuro gate G3-B e 100% inatingível enquanto REMOTE_EXECUTION_ENABLED === false
    await validateRemoteAuthorizationContract({
      contract: params.contract,
      verifier: params.verifier,
      expectedCodeVersion: params.expectedCodeVersion,
      rawInputFlags: params.rawInputFlags,
      env: params.env
    });

    if (params.contract) {
      await validateAndConsumeSingleUseAuthorization({
        contract: params.contract,
        singleUseStore: params.singleUseStore
      });
    }

    if (params.preflightChecker && params.contract) {
      await validateRemoteRuntimeIamPreflight({
        contract: params.contract,
        preflightChecker: params.preflightChecker
      });
    }

    params.onCredentialLoadAttempted?.();
    params.onClientInitAttempted?.();
    params.onNetworkCallAttempted?.();
    throw new RemoteExecutionNotAuthorizedError(
      'GATE_G3A_REMOTE_DISABLED',
      'Execução remota bloqueada.'
    );
  }
}

// ---------------------------------------------------------------------------
// 4. Blocos F & G — Motor de Análise de Impacto, Paridade com Rules e Relatório Pseudonimizado
// ---------------------------------------------------------------------------

export interface ImpactFinding {
  docRefHash: string;
  familyRefHash: string | null;
  subjectRefHash: string | null;
  categories: MembershipAnomalyCategory[];
  severity: ImpactSeverity;
  remediationCategory: RemediationCategory;
  wouldBeAllowedUnderStrictRules: boolean;
  wouldBeAllowedAsAdminUnderStrictRules: boolean;
  isLegitimateInactiveLink: boolean;
  roleSnapshot: NormalizedRole;
  statusSnapshot: NormalizedStatus;
  activeFlagSnapshot: NormalizedActiveFlag;
  ruleParityExplanation: string;
}

export interface FamilyImpactSummary {
  familyRefHash: string;
  hasValidActiveAdmin: boolean;
  activeValidAdminCount: number;
  activeValidMemberCount: number;
  legitimateInactiveCount: number;
  potentiallyBlockedUserCount: number;
  ownerWithoutActiveAdminMembership: boolean;
  highestSeverity: ImpactSeverity;
}

export interface SecurityImpactExecutiveSummary {
  totalFamiliesScanned: number;
  totalMembershipsScanned: number;
  totalFamilyMembersScanned: number;
  canonicalActiveCount: number;
  canonicalInactiveValidCount: number;
  nonCompliantCount: number;
  potentiallyBlockedUsersCount: number;
  familiesWithoutValidAdminCount: number;
  categoryCounts: Record<MembershipAnomalyCategory, number>;
  severityCounts: Record<ImpactSeverity, number>;
  remediationCounts: Record<RemediationCategory, number>;
  canApproveRulesDeployWithoutRemediation: boolean;
  deployGateRecommendation:
    | 'BLOCKED_PARTIAL_OR_TIMEOUT'
    | 'BLOCKED_CRITICAL_OR_ADMIN_LOCKOUT'
    | 'REQUIRES_REMEDIATION_BEFORE_DEPLOY'
    | 'CLEAN_NO_BLOCKERS';
}

export interface PrivacyAndPseudonymizationPolicy {
  pseudonymizationAlgorithm: 'HMAC-SHA256';
  keyMode: 'EPHEMERAL_PER_RUN_256BIT' | 'DEDICATED_PROTECTED_SECRET';
  piiStrippedAtProjection: true;
  rawIdentifiersRemoved: true;
  rawDocumentsLogged: false;
  allowedReportFieldsOnly: true;
  storagePolicy: string;
  accessControlPolicy: string;
  retentionDaysMax: number;
}

export interface SecurityRulesImpactReport {
  reportVersion: 'G3A-IMPACT-1.0';
  generatedAt: string;
  mode: 'synthetic' | 'emulator' | 'remote_operational';
  projectId: string;
  databaseId: string;
  targetVerificationStage: ReadOnlyReaderMetadata['targetVerificationStage'];
  remoteRuntimePreflightStatus: 'NOT_EXECUTED_IN_G3A_LOCAL_ONLY' | 'REMOTE_PREFLIGHT_VERIFIED_OPERATIONAL';
  readOnlyVerified: true;
  privacyPolicy: PrivacyAndPseudonymizationPolicy;
  executionMetrics: CollectionExecutionMetrics;
  executiveSummary: SecurityImpactExecutiveSummary;
  familiesWithoutValidAdminHashes: string[];
  familyImpacts: FamilyImpactSummary[];
  findings: ImpactFinding[];
}

function asExactNonEmptyString(val: unknown): string | null {
  return typeof val === 'string' && val.length > 0 ? val : null;
}

function normalizeRoleAllowlist(val: unknown): NormalizedRole {
  if (val === undefined || val === null || (typeof val === 'string' && val.trim().length === 0)) {
    return 'MISSING';
  }
  if (val === 'ADMIN' || val === 'MEMBER') {
    return val;
  }
  return 'INVALID';
}

function normalizeStatusAllowlist(val: unknown): NormalizedStatus {
  if (val === undefined || val === null || (typeof val === 'string' && val.trim().length === 0)) {
    return 'MISSING';
  }
  if (typeof val === 'string' && KNOWN_VALID_STATUSES.has(val)) {
    return val as 'ACTIVE' | 'PENDING' | 'INVITED' | 'REVOKED' | 'REMOVED';
  }
  return 'INVALID';
}

function normalizeActiveFlagAllowlist(data: Record<string, unknown>): NormalizedActiveFlag {
  if (!('active' in data)) return 'ABSENT';
  if (data.active === true) return 'true';
  if (data.active === false) return 'false';
  return 'INVALID_TYPE';
}

const SEVERITY_ORDER: Record<ImpactSeverity, number> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
  INFORMATIONAL: 0
};

function maxSeverity(a: ImpactSeverity, b: ImpactSeverity): ImpactSeverity {
  return SEVERITY_ORDER[a] >= SEVERITY_ORDER[b] ? a : b;
}

function createEmptyCategoryCounts(): Record<MembershipAnomalyCategory, number> {
  const out = {} as Record<MembershipAnomalyCategory, number>;
  for (const cat of ALL_MEMBERSHIP_ANOMALY_CATEGORIES) {
    out[cat] = 0;
  }
  return out;
}

function createEmptySeverityCounts(): Record<ImpactSeverity, number> {
  return { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0, INFORMATIONAL: 0 };
}

function createEmptyRemediationCounts(): Record<RemediationCategory, number> {
  return {
    'Correção de metadados': 0,
    'Revisão de vínculo': 0,
    'Revisão de identidade': 0,
    'Investigação manual': 0,
    'Nenhuma ação necessária': 0
  };
}

export function pseudonymizeWithHmac(
  rawId: string,
  hmacKey: Buffer,
  domainPrefix: 'mem' | 'fam' | 'mbr' | 'usr'
): string {
  const digest = createHmac('sha256', hmacKey)
    .update(`${domainPrefix}:${rawId}`)
    .digest('hex')
    .slice(0, 16);
  return `${domainPrefix}_${digest}`;
}

/**
 * Motor puro de avaliação de impacto das Security Rules sobre dataset já coletado de forma read-only.
 */
export function buildSecurityRulesImpactReport(params: {
  readerMetadata: ReadOnlyReaderMetadata;
  dataset: SyntheticAuditDataset;
  executionMetrics: CollectionExecutionMetrics;
  hmacSecret?: string | Buffer;
}): SecurityRulesImpactReport {
  const usesDedicatedSecret = params.hmacSecret !== undefined;
  const hmacKey = usesDedicatedSecret
    ? typeof params.hmacSecret === 'string'
      ? Buffer.from(params.hmacSecret, 'utf8')
      : params.hmacSecret!
    : randomBytes(32);

  if (hmacKey.length < 16) {
    throw new MembershipAuditError(
      'INVALID_TARGET_CONFIG',
      'Segredo HMAC de pseudonimização deve possuir ao menos 16 bytes (recomendado >= 32 bytes).'
    );
  }

  const pseudoFam = (id: string) => pseudonymizeWithHmac(id, hmacKey, 'fam');
  const pseudoMem = (id: string) => pseudonymizeWithHmac(id, hmacKey, 'mem');
  const pseudoMbr = (id: string) => pseudonymizeWithHmac(id, hmacKey, 'mbr');
  const pseudoUsr = (id: string) => pseudonymizeWithHmac(id, hmacKey, 'usr');

  const { families, memberships } = params.dataset;
  const familySet = new Set<string>();
  const familyDataMap = new Map<string, Record<string, unknown>>();
  const familyMemberMaps = new Map<string, Map<string, Record<string, unknown>>>();
  let totalFamilyMembersScanned = 0;

  for (const fam of families) {
    familySet.add(fam.familyId);
    familyDataMap.set(fam.familyId, fam.data || {});
    const mMap = new Map<string, Record<string, unknown>>();
    for (const mbr of fam.members || []) {
      mMap.set(mbr.memberId, mbr.data || {});
      totalFamilyMembersScanned++;
    }
    familyMemberMaps.set(fam.familyId, mMap);
  }

  const pairOccurrences = new Map<string, number>();
  for (const rec of memberships) {
    const d = rec.data || {};
    const fId = asExactNonEmptyString(d.familyId) || asExactNonEmptyString(d.family_id);
    const uId = asExactNonEmptyString(d.userId) || asExactNonEmptyString(d.user_id);
    if (fId && uId) {
      const k = `${fId}::${uId}`;
      pairOccurrences.set(k, (pairOccurrences.get(k) || 0) + 1);
    }
  }

  // Pré-computa contagem de ADMINs válidos por família para identificar lockout iminente
  const validAdminCountByFamily = new Map<string, number>();
  const validMemberCountByFamily = new Map<string, number>();
  const validAdminPairs = new Set<string>();
  const canonicalActivePairSet = new Set<string>();

  for (const rec of memberships) {
    const d = rec.data || {};
    if (passesStrictMembershipRules(rec.docId, d)) {
      const fId = d.familyId as string;
      const uId = d.userId as string;
      canonicalActivePairSet.add(`${fId}::${uId}`);
      if (passesStrictAdminMembershipRules(rec.docId, d)) {
        validAdminPairs.add(`${fId}::${uId}`);
        validAdminCountByFamily.set(fId, (validAdminCountByFamily.get(fId) || 0) + 1);
      } else {
        validMemberCountByFamily.set(fId, (validMemberCountByFamily.get(fId) || 0) + 1);
      }
    }
  }

  const categoryCounts = createEmptyCategoryCounts();
  const severityCounts = createEmptySeverityCounts();
  const remediationCounts = createEmptyRemediationCounts();
  const findings: ImpactFinding[] = [];

  const familyStatsMap = new Map<string, {
    legitimateInactiveCount: number;
    potentiallyBlockedUsers: Set<string>;
    highestSeverity: ImpactSeverity;
    hadCriticalFinding: boolean;
  }>();
  for (const fam of families) {
    familyStatsMap.set(fam.familyId, {
      legitimateInactiveCount: 0,
      potentiallyBlockedUsers: new Set<string>(),
      highestSeverity: 'INFORMATIONAL',
      hadCriticalFinding: false
    });
  }

  let canonicalActiveCount = 0;
  let canonicalInactiveValidCount = 0;
  let nonCompliantCount = 0;
  const blockedUserKeys = new Set<string>();

  for (const rec of memberships) {
    const data = rec.data || {};
    const categories = new Set<MembershipAnomalyCategory>();

    const familyId = asExactNonEmptyString(data.familyId);
    const legacyFamilyId = asExactNonEmptyString(data.family_id);
    const effectiveFamilyId = familyId || legacyFamilyId;

    const userId = asExactNonEmptyString(data.userId);
    const legacyUserId = asExactNonEmptyString(data.user_id);
    const effectiveUserId = userId || legacyUserId;

    const rawRole = asExactNonEmptyString(data.role) || 'MISSING';
    const rawStatus = asExactNonEmptyString(data.status);
    const hasExplicitActiveFalse = 'active' in data && data.active === false;
    const hasInvalidActiveNonBool = 'active' in data && typeof data.active !== 'boolean';

    // 1. MISSING_OR_DIVERGENT_FAMILY_ID
    if (!familyId) {
      categories.add('MISSING_OR_DIVERGENT_FAMILY_ID');
    } else if (legacyFamilyId && legacyFamilyId !== familyId) {
      categories.add('MISSING_OR_DIVERGENT_FAMILY_ID');
    }

    // 2. MISSING_OR_DIVERGENT_USER_ID
    if (!userId) {
      categories.add('MISSING_OR_DIVERGENT_USER_ID');
    } else if (legacyUserId && legacyUserId !== userId) {
      categories.add('MISSING_OR_DIVERGENT_USER_ID');
    }

    // 7. INCOMPATIBLE_DOC_ID
    if (!effectiveFamilyId || !effectiveUserId) {
      categories.add('INCOMPATIBLE_DOC_ID');
    } else if (rec.docId !== `${effectiveFamilyId}_${effectiveUserId}`) {
      categories.add('INCOMPATIBLE_DOC_ID');
      const splitIdx = rec.docId.indexOf('_');
      if (splitIdx > 0) {
        const docPrefixFam = rec.docId.slice(0, splitIdx);
        const docSuffixUid = rec.docId.slice(splitIdx + 1);
        if (familyId && docPrefixFam !== familyId && docSuffixUid === userId) {
          categories.add('MISSING_OR_DIVERGENT_FAMILY_ID');
        }
        if (userId && docSuffixUid !== userId && docPrefixFam === familyId) {
          categories.add('MISSING_OR_DIVERGENT_USER_ID');
        }
      }
    }

    // 3. MISSING_OR_INVALID_STATUS
    if (!rawStatus || !KNOWN_VALID_STATUSES.has(rawStatus)) {
      categories.add('MISSING_OR_INVALID_STATUS');
    }

    // 6. EXPLICIT_ACTIVE_FALSE
    if (hasExplicitActiveFalse || hasInvalidActiveNonBool) {
      categories.add('EXPLICIT_ACTIVE_FALSE');
    }

    // 4. ADMIN_NON_ACTIVE_STATUS
    if (rawRole === 'ADMIN' && (rawStatus !== 'ACTIVE' || hasExplicitActiveFalse)) {
      categories.add('ADMIN_NON_ACTIVE_STATUS');
    }

    // 5. MEMBER_REVOKED_OR_REMOVED
    if (rawRole !== 'ADMIN' && (rawStatus === 'REVOKED' || rawStatus === 'REMOVED')) {
      categories.add('MEMBER_REVOKED_OR_REMOVED');
    }

    // 8. ORPHAN_MEMBERSHIP
    if (!effectiveFamilyId || !familySet.has(effectiveFamilyId)) {
      categories.add('ORPHAN_MEMBERSHIP');
    }

    // 9. POSSIBLE_DUPLICATE_MEMBERSHIP
    if (effectiveFamilyId && effectiveUserId) {
      if ((pairOccurrences.get(`${effectiveFamilyId}::${effectiveUserId}`) || 0) > 1) {
        categories.add('POSSIBLE_DUPLICATE_MEMBERSHIP');
      }
    }

    // 10. FAMILY_MEMBERS_INCOMPATIBILITY
    const memberIdRef = asExactNonEmptyString(data.memberId) || asExactNonEmptyString(data.member_id);
    if (effectiveFamilyId && familySet.has(effectiveFamilyId)) {
      const famMembers = familyMemberMaps.get(effectiveFamilyId);
      if (rawStatus === 'ACTIVE' && !hasExplicitActiveFalse) {
        if (!memberIdRef) {
          categories.add('FAMILY_MEMBERS_INCOMPATIBILITY');
        } else {
          const mDoc = famMembers?.get(memberIdRef);
          if (!mDoc) {
            categories.add('FAMILY_MEMBERS_INCOMPATIBILITY');
          } else {
            const mRole = asExactNonEmptyString(mDoc.role);
            const mUid = asExactNonEmptyString(mDoc.userId) || asExactNonEmptyString(mDoc.user_id);
            const mActive = 'active' in mDoc ? mDoc.active === true : true;
            if ((mRole && mRole !== rawRole) || (effectiveUserId && mUid && mUid !== effectiveUserId) || !mActive) {
              categories.add('FAMILY_MEMBERS_INCOMPATIBILITY');
            }
          }
        }
      }
    }

    const strictlyAllowed = passesStrictMembershipRules(rec.docId, data);
    const strictlyAllowedAsAdmin = passesStrictAdminMembershipRules(rec.docId, data);

    if (strictlyAllowed) {
      canonicalActiveCount++;
    }

    // Verifica se é um vínculo legitimamente inativo (INVITED, PENDING, REVOKED, REMOVED não-ADMIN, com ID/estrutura canônicos e família existente)
    const structuralErrors = Array.from(categories).filter(
      c =>
        c !== 'MEMBER_REVOKED_OR_REMOVED' &&
        c !== 'ADMIN_NON_ACTIVE_STATUS' &&
        c !== 'EXPLICIT_ACTIVE_FALSE'
    );
    const isLegitimateInactiveLink =
      !strictlyAllowed &&
      structuralErrors.length === 0 &&
      rawRole !== 'ADMIN' &&
      rawStatus !== null &&
      rawStatus !== 'ACTIVE' &&
      KNOWN_VALID_STATUSES.has(rawStatus) &&
      !hasExplicitActiveFalse &&
      !hasInvalidActiveNonBool;

    if (isLegitimateInactiveLink) {
      canonicalInactiveValidCount++;
      if (effectiveFamilyId && familyStatsMap.has(effectiveFamilyId)) {
        familyStatsMap.get(effectiveFamilyId)!.legitimateInactiveCount++;
      }
    }

    if (categories.size > 0 || !strictlyAllowed) {
      for (const cat of categories) {
        categoryCounts[cat]++;
      }

      if (!isLegitimateInactiveLink && categories.size > 0) {
        nonCompliantCount++;
      }

      // Identifica usuário possivelmente bloqueado (parece ativo ou é ADMIN pretendido ou não-revogado estruturalmente quebrado)
      const isPotentiallyBlocked =
        !strictlyAllowed &&
        !isLegitimateInactiveLink &&
        (rawStatus === 'ACTIVE' ||
          rawRole === 'ADMIN' ||
          categories.has('MISSING_OR_INVALID_STATUS') ||
          categories.has('MISSING_OR_DIVERGENT_FAMILY_ID') ||
          categories.has('MISSING_OR_DIVERGENT_USER_ID') ||
          categories.has('INCOMPATIBLE_DOC_ID'));

      if (isPotentiallyBlocked) {
        const uKey = `${effectiveFamilyId || 'no_fam'}::${effectiveUserId || rec.docId}`;
        blockedUserKeys.add(uKey);
        if (effectiveFamilyId && familyStatsMap.has(effectiveFamilyId)) {
          familyStatsMap.get(effectiveFamilyId)!.potentiallyBlockedUsers.add(effectiveUserId || rec.docId);
        }
      }

      const famHasValidAdmin = effectiveFamilyId ? (validAdminCountByFamily.get(effectiveFamilyId) || 0) > 0 : false;
      const { severity, remediationCategory, ruleParityExplanation } = classifyFindingImpact({
        categories,
        strictlyAllowed,
        isLegitimateInactiveLink,
        rawRole,
        rawStatus,
        famHasValidAdmin
      });

      if (effectiveFamilyId && familyStatsMap.has(effectiveFamilyId)) {
        const fStat = familyStatsMap.get(effectiveFamilyId)!;
        fStat.highestSeverity = maxSeverity(fStat.highestSeverity, severity);
        if (severity === 'CRITICAL') {
          fStat.hadCriticalFinding = true;
        }
      }

      if (categories.size > 0 || !strictlyAllowed) {
        severityCounts[severity]++;
        remediationCounts[remediationCategory]++;
        findings.push({
          docRefHash: pseudoMem(rec.docId),
          familyRefHash: effectiveFamilyId ? pseudoFam(effectiveFamilyId) : null,
          subjectRefHash: effectiveUserId ? pseudoUsr(effectiveUserId) : null,
          categories: Array.from(categories),
          severity,
          remediationCategory,
          wouldBeAllowedUnderStrictRules: strictlyAllowed,
          wouldBeAllowedAsAdminUnderStrictRules: strictlyAllowedAsAdmin,
          isLegitimateInactiveLink,
          roleSnapshot: normalizeRoleAllowlist(data.role),
          statusSnapshot: normalizeStatusAllowlist(data.status),
          activeFlagSnapshot: normalizeActiveFlagAllowlist(data),
          ruleParityExplanation
        });
      }
    }
  }

  // Verificação reversa: members ativos sem membership canônica ativa + famílias sem ADMIN válido
  const familiesWithoutValidAdminHashes: string[] = [];
  const familyImpacts: FamilyImpactSummary[] = [];

  for (const fam of families) {
    const fStat = familyStatsMap.get(fam.familyId)!;
    const famMembers = fam.members || [];
    const validAdmins = validAdminCountByFamily.get(fam.familyId) || 0;
    const validMembers = validMemberCountByFamily.get(fam.familyId) || 0;
    const famData = familyDataMap.get(fam.familyId) || {};
    const ownerUserId = asExactNonEmptyString(famData.ownerUserId);
    const ownerWithoutActiveAdminMembership = ownerUserId
      ? !validAdminPairs.has(`${fam.familyId}::${ownerUserId}`)
      : true;

    for (const mbr of famMembers) {
      const mData = mbr.data || {};
      const mUid = asExactNonEmptyString(mData.userId) || asExactNonEmptyString(mData.user_id);
      const mActive = 'active' in mData ? mData.active === true : true;
      const mRole = normalizeRoleAllowlist(mData.role);
      if (mUid && mActive && !canonicalActivePairSet.has(`${fam.familyId}::${mUid}`)) {
        categoryCounts.FAMILY_MEMBERS_INCOMPATIBILITY++;
        nonCompliantCount++;
        blockedUserKeys.add(`${fam.familyId}::${mUid}`);
        fStat.potentiallyBlockedUsers.add(mUid);

        const sev: ImpactSeverity = mRole === 'ADMIN' || validAdmins === 0 ? 'CRITICAL' : 'HIGH';
        fStat.highestSeverity = maxSeverity(fStat.highestSeverity, sev);
        if (sev === 'CRITICAL') {
          fStat.hadCriticalFinding = true;
        }
        severityCounts[sev]++;
        remediationCounts['Revisão de vínculo']++;

        findings.push({
          docRefHash: pseudoMbr(`${fam.familyId}/${mbr.memberId}`),
          familyRefHash: pseudoFam(fam.familyId),
          subjectRefHash: pseudoUsr(mUid),
          categories: ['FAMILY_MEMBERS_INCOMPATIBILITY'],
          severity: sev,
          remediationCategory: 'Revisão de vínculo',
          wouldBeAllowedUnderStrictRules: false,
          wouldBeAllowedAsAdminUnderStrictRules: false,
          isLegitimateInactiveLink: false,
          roleSnapshot: mRole,
          statusSnapshot: 'MISSING_CANONICAL_MEMBERSHIP',
          activeFlagSnapshot: mActive ? 'true' : 'false',
          ruleParityExplanation:
            'Membro ativo na subcoleção members não possui documento canônico ACTIVE em familyMemberships/${familyId}_${uid}; acesso negado pelas Rules estritas.'
        });
      }
    }

    const hasValidActiveAdmin = validAdmins > 0;
    if (!hasValidActiveAdmin) {
      const famHash = pseudoFam(fam.familyId);
      familiesWithoutValidAdminHashes.push(famHash);
      fStat.highestSeverity = maxSeverity(fStat.highestSeverity, 'CRITICAL');
      if (!fStat.hadCriticalFinding) {
        fStat.hadCriticalFinding = true;
        severityCounts.CRITICAL++;
        remediationCounts['Revisão de vínculo']++;
        findings.push({
          docRefHash: famHash,
          familyRefHash: famHash,
          subjectRefHash: null,
          categories: [],
          severity: 'CRITICAL',
          remediationCategory: 'Revisão de vínculo',
          wouldBeAllowedUnderStrictRules: false,
          wouldBeAllowedAsAdminUnderStrictRules: false,
          isLegitimateInactiveLink: false,
          roleSnapshot: 'ADMIN',
          statusSnapshot: 'MISSING',
          activeFlagSnapshot: 'ABSENT',
          ruleParityExplanation:
            'Família sem nenhum vínculo ADMIN ACTIVE válido; sob as novas Security Rules haverá bloqueio administrativo total até restauração legítima de vínculo.'
        });
      }
    }

    familyImpacts.push({
      familyRefHash: pseudoFam(fam.familyId),
      hasValidActiveAdmin,
      activeValidAdminCount: validAdmins,
      activeValidMemberCount: validMembers,
      legitimateInactiveCount: fStat.legitimateInactiveCount,
      potentiallyBlockedUserCount: fStat.potentiallyBlockedUsers.size,
      ownerWithoutActiveAdminMembership,
      highestSeverity: fStat.highestSeverity
    });
  }

  const hasCriticalOrLockout = severityCounts.CRITICAL > 0 || familiesWithoutValidAdminHashes.length > 0;
  const hasHighOrMedium = severityCounts.HIGH > 0 || severityCounts.MEDIUM > 0 || nonCompliantCount > 0;

  let deployGateRecommendation: SecurityImpactExecutiveSummary['deployGateRecommendation'] = 'CLEAN_NO_BLOCKERS';
  if (params.executionMetrics.isPartialReport) {
    deployGateRecommendation = 'BLOCKED_PARTIAL_OR_TIMEOUT';
  } else if (hasCriticalOrLockout) {
    deployGateRecommendation = 'BLOCKED_CRITICAL_OR_ADMIN_LOCKOUT';
  } else if (hasHighOrMedium) {
    deployGateRecommendation = 'REQUIRES_REMEDIATION_BEFORE_DEPLOY';
  }

  return {
    reportVersion: 'G3A-IMPACT-1.0',
    generatedAt: new Date().toISOString(),
    mode: params.readerMetadata.readerType,
    projectId: params.readerMetadata.projectId,
    databaseId: params.readerMetadata.databaseId,
    targetVerificationStage: params.readerMetadata.targetVerificationStage,
    remoteRuntimePreflightStatus:
      params.readerMetadata.readerType === 'remote_operational'
        ? 'REMOTE_PREFLIGHT_VERIFIED_OPERATIONAL'
        : 'NOT_EXECUTED_IN_G3A_LOCAL_ONLY',
    readOnlyVerified: true,
    privacyPolicy: {
      pseudonymizationAlgorithm: 'HMAC-SHA256',
      keyMode: usesDedicatedSecret ? 'DEDICATED_PROTECTED_SECRET' : 'EPHEMERAL_PER_RUN_256BIT',
      piiStrippedAtProjection: true,
      rawIdentifiersRemoved: true,
      rawDocumentsLogged: false,
      allowedReportFieldsOnly: true,
      storagePolicy: 'Armazenamento restrito a artefato administrativo criptografado em repouso; proibido em repositório Git ou logs públicos.',
      accessControlPolicy: 'Leitura restrita ao operador administrativo autorizado e revisores de segurança.',
      retentionDaysMax: 30
    },
    executionMetrics: params.executionMetrics,
    executiveSummary: {
      totalFamiliesScanned: families.length,
      totalMembershipsScanned: memberships.length,
      totalFamilyMembersScanned,
      canonicalActiveCount,
      canonicalInactiveValidCount,
      nonCompliantCount,
      potentiallyBlockedUsersCount: blockedUserKeys.size,
      familiesWithoutValidAdminCount: familiesWithoutValidAdminHashes.length,
      categoryCounts,
      severityCounts,
      remediationCounts,
      canApproveRulesDeployWithoutRemediation:
        !params.executionMetrics.isPartialReport && !hasCriticalOrLockout && !hasHighOrMedium,
      deployGateRecommendation
    },
    familiesWithoutValidAdminHashes,
    familyImpacts,
    findings
  };
}

function classifyFindingImpact(params: {
  categories: Set<MembershipAnomalyCategory>;
  strictlyAllowed: boolean;
  isLegitimateInactiveLink: boolean;
  rawRole: string;
  rawStatus: string | null;
  famHasValidAdmin: boolean;
}): {
  severity: ImpactSeverity;
  remediationCategory: RemediationCategory;
  ruleParityExplanation: string;
} {
  const { categories, strictlyAllowed, isLegitimateInactiveLink, rawRole, rawStatus, famHasValidAdmin } = params;

  if (isLegitimateInactiveLink) {
    return {
      severity: 'INFORMATIONAL',
      remediationCategory: 'Nenhuma ação necessária',
      ruleParityExplanation: `Vínculo legitimamente inativo (${rawStatus}): negação pelas novas Rules é o comportamento esperado.`
    };
  }

  if (!strictlyAllowed && rawRole === 'ADMIN' && !famHasValidAdmin) {
    return {
      severity: 'CRITICAL',
      remediationCategory:
        categories.has('MISSING_OR_DIVERGENT_USER_ID') || categories.has('MISSING_OR_DIVERGENT_FAMILY_ID')
          ? 'Revisão de identidade'
          : categories.has('ADMIN_NON_ACTIVE_STATUS')
            ? 'Revisão de vínculo'
            : 'Correção de metadados',
      ruleParityExplanation:
        'Risco de lockout administrativo: ADMIN bloqueado por hasValidActiveMembership/isAdminOfFamily sem outro ADMIN válido ativo na família.'
    };
  }

  if (
    !strictlyAllowed &&
    rawStatus === 'ACTIVE' &&
    (categories.has('MISSING_OR_DIVERGENT_FAMILY_ID') ||
      categories.has('MISSING_OR_DIVERGENT_USER_ID') ||
      categories.has('INCOMPATIBLE_DOC_ID'))
  ) {
    return {
      severity: 'CRITICAL',
      remediationCategory: categories.has('INCOMPATIBLE_DOC_ID') ? 'Correção de metadados' : 'Revisão de identidade',
      ruleParityExplanation:
        'Vínculo com status ACTIVE seria bloqueado pelas Security Rules devido a docId ou chaves familyId/userId incompatíveis.'
    };
  }

  if (
    categories.has('ADMIN_NON_ACTIVE_STATUS') ||
    categories.has('EXPLICIT_ACTIVE_FALSE') ||
    categories.has('POSSIBLE_DUPLICATE_MEMBERSHIP') ||
    categories.has('FAMILY_MEMBERS_INCOMPATIBILITY')
  ) {
    const remediationCategory: RemediationCategory =
      categories.has('EXPLICIT_ACTIVE_FALSE') || categories.has('FAMILY_MEMBERS_INCOMPATIBILITY')
        ? 'Revisão de vínculo'
        : categories.has('POSSIBLE_DUPLICATE_MEMBERSHIP')
          ? 'Investigação manual'
          : 'Revisão de vínculo';

    return {
      severity: 'HIGH',
      remediationCategory,
      ruleParityExplanation: strictlyAllowed
        ? 'Documento passa hasValidActiveMembership, mas possui divergência estrutural ou duplicidade que exige saneamento.'
        : 'Documento seria bloqueado por hasValidActiveMembership (status não ACTIVE, active=false ou divergência com subcoleção members).'
    };
  }

  if (categories.has('ORPHAN_MEMBERSHIP') || categories.has('MISSING_OR_INVALID_STATUS')) {
    return {
      severity: 'MEDIUM',
      remediationCategory: categories.has('ORPHAN_MEMBERSHIP') ? 'Investigação manual' : 'Correção de metadados',
      ruleParityExplanation:
        'Documento sem família correspondente ou com status ausente/inválido; bloqueado por hasValidActiveMembership.'
    };
  }

  return {
    severity: 'LOW',
    remediationCategory: 'Investigação manual',
    ruleParityExplanation: 'Inconsistência secundária detectada para revisão antes de limpeza histórica.'
  };
}

/**
 * Executa a auditoria completa sobre qualquer ReadOnlyAuditDataReader (synthetic ou emulator).
 */
export async function runReadOnlySecurityImpactAudit(params: {
  reader: ReadOnlyAuditDataReader;
  limits?: AuditExecutionLimits;
  hmacSecret?: string | Buffer;
}): Promise<SecurityRulesImpactReport> {
  const { dataset, metrics } = await collectPaginatedDataset(params.reader, params.limits);
  return buildSecurityRulesImpactReport({
    readerMetadata: params.reader.getReaderMetadata(),
    dataset,
    executionMetrics: metrics,
    hmacSecret: params.hmacSecret
  });
}

// ---------------------------------------------------------------------------
// 5. Bloco I — Simulação Sintética Completa (12 Cenários Obrigatórios)
// ---------------------------------------------------------------------------

export function buildG3A12ScenarioImpactFixture(): SyntheticAuditDataset {
  return {
    families: [
      // 1. Família saudável com ADMIN e MEMBER canônicos
      {
        familyId: 'fam-sim-01-healthy',
        data: { id: 'fam-sim-01-healthy', ownerUserId: 'uid-sim-01-admin' },
        members: [
          { memberId: 'mbr-01-adm', data: { userId: 'uid-sim-01-admin', role: 'ADMIN', active: true } },
          { memberId: 'mbr-01-mem', data: { userId: 'uid-sim-01-member', role: 'MEMBER', active: true } }
        ]
      },
      // 2. ADMIN com status ausente (sem outro admin -> lockout)
      {
        familyId: 'fam-sim-02-admin-nostatus',
        data: { id: 'fam-sim-02-admin-nostatus', ownerUserId: 'uid-sim-02-adm' },
        members: [
          { memberId: 'mbr-02-adm', data: { userId: 'uid-sim-02-adm', role: 'ADMIN', active: true } }
        ]
      },
      // 3. ADMIN com status PENDING (com outro admin saudável nesta família para isolar cenário 3)
      {
        familyId: 'fam-sim-03-admin-pending',
        data: { id: 'fam-sim-03-admin-pending', ownerUserId: 'uid-sim-03-adm-ok' },
        members: [
          { memberId: 'mbr-03-adm-ok', data: { userId: 'uid-sim-03-adm-ok', role: 'ADMIN', active: true } },
          { memberId: 'mbr-03-adm-pend', data: { userId: 'uid-sim-03-adm-pend', role: 'ADMIN', active: false } }
        ]
      },
      // 4. MEMBER com REVOKED e REMOVED (legitimamente inativos)
      {
        familyId: 'fam-sim-04-member-revoked-removed',
        data: { id: 'fam-sim-04-member-revoked-removed', ownerUserId: 'uid-sim-04-adm' },
        members: [
          { memberId: 'mbr-04-adm', data: { userId: 'uid-sim-04-adm', role: 'ADMIN', active: true } }
        ]
      },
      // 5. Membership com active: false e status: 'ACTIVE'
      {
        familyId: 'fam-sim-05-active-false',
        data: { id: 'fam-sim-05-active-false', ownerUserId: 'uid-sim-05-adm' },
        members: [
          { memberId: 'mbr-05-adm', data: { userId: 'uid-sim-05-adm', role: 'ADMIN', active: true } },
          { memberId: 'mbr-05-mem', data: { userId: 'uid-sim-05-mem', role: 'MEMBER', active: false } }
        ]
      },
      // 6. Membership com family_id legado sem familyId
      {
        familyId: 'fam-sim-06-legacy-family-id',
        data: { id: 'fam-sim-06-legacy-family-id', ownerUserId: 'uid-sim-06-adm' },
        members: [
          { memberId: 'mbr-06-adm', data: { userId: 'uid-sim-06-adm', role: 'ADMIN', active: true } },
          { memberId: 'mbr-06-mem', data: { userId: 'uid-sim-06-mem', role: 'MEMBER', active: true } }
        ]
      },
      // 7. Membership com user_id legado sem userId
      {
        familyId: 'fam-sim-07-legacy-user-id',
        data: { id: 'fam-sim-07-legacy-user-id', ownerUserId: 'uid-sim-07-adm' },
        members: [
          { memberId: 'mbr-07-adm', data: { userId: 'uid-sim-07-adm', role: 'ADMIN', active: true } },
          { memberId: 'mbr-07-mem', data: { userId: 'uid-sim-07-mem', role: 'MEMBER', active: true } }
        ]
      },
      // 8. docId fora do padrão ${familyId}_${userId}
      {
        familyId: 'fam-sim-08-bad-docid',
        data: { id: 'fam-sim-08-bad-docid', ownerUserId: 'uid-sim-08-adm' },
        members: [
          { memberId: 'mbr-08-adm', data: { userId: 'uid-sim-08-adm', role: 'ADMIN', active: true } },
          { memberId: 'mbr-08-mem', data: { userId: 'uid-sim-08-mem', role: 'MEMBER', active: true } }
        ]
      },
      // 9. Membership duplicada para mesmo usuário na mesma família
      {
        familyId: 'fam-sim-09-duplicate',
        data: { id: 'fam-sim-09-duplicate', ownerUserId: 'uid-sim-09-adm' },
        members: [
          { memberId: 'mbr-09-adm', data: { userId: 'uid-sim-09-adm', role: 'ADMIN', active: true } }
        ]
      },
      // 11. Divergência entre familyMemberships e families/{familyId}/members
      {
        familyId: 'fam-sim-11-members-mismatch',
        data: { id: 'fam-sim-11-members-mismatch', ownerUserId: 'uid-sim-11-adm' },
        members: [
          { memberId: 'mbr-11-adm', data: { userId: 'uid-sim-11-adm', role: 'ADMIN', active: true } },
          { memberId: 'mbr-11-role-diff', data: { userId: 'uid-sim-11-diff', role: 'MEMBER', active: true } },
          { memberId: 'mbr-11-unlinked', data: { userId: 'uid-sim-11-unlinked', role: 'MEMBER', active: true } }
        ]
      },
      // 12. Família sem nenhum ADMIN ativo válido (somente MEMBER ativo)
      {
        familyId: 'fam-sim-12-no-valid-admin',
        data: { id: 'fam-sim-12-no-valid-admin', ownerUserId: 'uid-sim-12-missing-owner' },
        members: [
          { memberId: 'mbr-12-mem', data: { userId: 'uid-sim-12-mem', role: 'MEMBER', active: true } }
        ]
      }
    ],
    memberships: [
      // Cenário 1: Saudável
      {
        docId: 'fam-sim-01-healthy_uid-sim-01-admin',
        data: {
          familyId: 'fam-sim-01-healthy',
          userId: 'uid-sim-01-admin',
          memberId: 'mbr-01-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'fam-sim-01-healthy_uid-sim-01-member',
        data: {
          familyId: 'fam-sim-01-healthy',
          userId: 'uid-sim-01-member',
          memberId: 'mbr-01-mem',
          role: 'MEMBER',
          status: 'ACTIVE',
          active: true
        }
      },
      // Cenário 2: ADMIN sem status
      {
        docId: 'fam-sim-02-admin-nostatus_uid-sim-02-adm',
        data: {
          familyId: 'fam-sim-02-admin-nostatus',
          userId: 'uid-sim-02-adm',
          memberId: 'mbr-02-adm',
          role: 'ADMIN'
        }
      },
      // Cenário 3: ADMIN PENDING (ao lado de ADMIN válido)
      {
        docId: 'fam-sim-03-admin-pending_uid-sim-03-adm-ok',
        data: {
          familyId: 'fam-sim-03-admin-pending',
          userId: 'uid-sim-03-adm-ok',
          memberId: 'mbr-03-adm-ok',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'fam-sim-03-admin-pending_uid-sim-03-adm-pend',
        data: {
          familyId: 'fam-sim-03-admin-pending',
          userId: 'uid-sim-03-adm-pend',
          memberId: 'mbr-03-adm-pend',
          role: 'ADMIN',
          status: 'PENDING'
        }
      },
      // Cenário 4: MEMBER REVOKED e REMOVED (legitimamente inativos)
      {
        docId: 'fam-sim-04-member-revoked-removed_uid-sim-04-adm',
        data: {
          familyId: 'fam-sim-04-member-revoked-removed',
          userId: 'uid-sim-04-adm',
          memberId: 'mbr-04-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'fam-sim-04-member-revoked-removed_uid-sim-04-revoked',
        data: {
          familyId: 'fam-sim-04-member-revoked-removed',
          userId: 'uid-sim-04-revoked',
          memberId: 'mbr-04-rev',
          role: 'MEMBER',
          status: 'REVOKED'
        }
      },
      {
        docId: 'fam-sim-04-member-revoked-removed_uid-sim-04-removed',
        data: {
          familyId: 'fam-sim-04-member-revoked-removed',
          userId: 'uid-sim-04-removed',
          memberId: 'mbr-04-rem',
          role: 'MEMBER',
          status: 'REMOVED'
        }
      },
      // Cenário 5: active: false com status: ACTIVE
      {
        docId: 'fam-sim-05-active-false_uid-sim-05-adm',
        data: {
          familyId: 'fam-sim-05-active-false',
          userId: 'uid-sim-05-adm',
          memberId: 'mbr-05-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'fam-sim-05-active-false_uid-sim-05-mem',
        data: {
          familyId: 'fam-sim-05-active-false',
          userId: 'uid-sim-05-mem',
          memberId: 'mbr-05-mem',
          role: 'MEMBER',
          status: 'ACTIVE',
          active: false
        }
      },
      // Cenário 6: family_id legado sem familyId
      {
        docId: 'fam-sim-06-legacy-family-id_uid-sim-06-adm',
        data: {
          familyId: 'fam-sim-06-legacy-family-id',
          userId: 'uid-sim-06-adm',
          memberId: 'mbr-06-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'fam-sim-06-legacy-family-id_uid-sim-06-mem',
        data: {
          family_id: 'fam-sim-06-legacy-family-id',
          userId: 'uid-sim-06-mem',
          memberId: 'mbr-06-mem',
          role: 'MEMBER',
          status: 'ACTIVE'
        }
      },
      // Cenário 7: user_id legado sem userId
      {
        docId: 'fam-sim-07-legacy-user-id_uid-sim-07-adm',
        data: {
          familyId: 'fam-sim-07-legacy-user-id',
          userId: 'uid-sim-07-adm',
          memberId: 'mbr-07-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'fam-sim-07-legacy-user-id_uid-sim-07-mem',
        data: {
          familyId: 'fam-sim-07-legacy-user-id',
          user_id: 'uid-sim-07-mem',
          memberId: 'mbr-07-mem',
          role: 'MEMBER',
          status: 'ACTIVE'
        }
      },
      // Cenário 8: docId fora do padrão
      {
        docId: 'fam-sim-08-bad-docid_uid-sim-08-adm',
        data: {
          familyId: 'fam-sim-08-bad-docid',
          userId: 'uid-sim-08-adm',
          memberId: 'mbr-08-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'legacy-random-docid-08',
        data: {
          familyId: 'fam-sim-08-bad-docid',
          userId: 'uid-sim-08-mem',
          memberId: 'mbr-08-mem',
          role: 'MEMBER',
          status: 'ACTIVE'
        }
      },
      // Cenário 9: Duplicidade para o mesmo usuário
      {
        docId: 'fam-sim-09-duplicate_uid-sim-09-adm',
        data: {
          familyId: 'fam-sim-09-duplicate',
          userId: 'uid-sim-09-adm',
          memberId: 'mbr-09-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'dup-legacy-09-uid-sim-09-adm',
        data: {
          familyId: 'fam-sim-09-duplicate',
          userId: 'uid-sim-09-adm',
          memberId: 'mbr-09-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      // Cenário 10: Órfã (família inexistente)
      {
        docId: 'fam-sim-10-nonexistent_uid-sim-10-orphan',
        data: {
          familyId: 'fam-sim-10-nonexistent',
          userId: 'uid-sim-10-orphan',
          memberId: 'mbr-10',
          role: 'MEMBER',
          status: 'ACTIVE'
        }
      },
      // Cenário 11: Divergência entre membership (ADMIN) e member (MEMBER) + member sem membership
      {
        docId: 'fam-sim-11-members-mismatch_uid-sim-11-adm',
        data: {
          familyId: 'fam-sim-11-members-mismatch',
          userId: 'uid-sim-11-adm',
          memberId: 'mbr-11-adm',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      {
        docId: 'fam-sim-11-members-mismatch_uid-sim-11-diff',
        data: {
          familyId: 'fam-sim-11-members-mismatch',
          userId: 'uid-sim-11-diff',
          memberId: 'mbr-11-role-diff',
          role: 'ADMIN',
          status: 'ACTIVE'
        }
      },
      // Cenário 12: Família sem nenhum ADMIN ativo válido (somente MEMBER ativo)
      {
        docId: 'fam-sim-12-no-valid-admin_uid-sim-12-mem',
        data: {
          familyId: 'fam-sim-12-no-valid-admin',
          userId: 'uid-sim-12-mem',
          memberId: 'mbr-12-mem',
          role: 'MEMBER',
          status: 'ACTIVE'
        }
      }
    ]
  };
}
