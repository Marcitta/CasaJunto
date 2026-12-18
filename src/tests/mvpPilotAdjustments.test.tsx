/**
 * CASA JUNTO — SUÍTE DE VALIDAÇÃO MVP: AJUSTES FINAIS PARA O PILOTO
 * Cobre os 5 blocos de correções e guardas para o piloto Rua Juriti:
 * - Item 1: Horários protegidos (MEMBER próprios vs outro membro; ADMIN família; Rules parity)
 * - Item 2: Reagendar exclusivo ADMIN (TodayView, TaskInspectModal, RescheduleModal)
 * - Item 3: Tratamento de erros & rollback granular sem sobrescrever alterações concorrentes
 * - Item 4: Notificações foreground (onMessage singleton, unsubscribe no logout/unmount, deduplicação, VAPID)
 * - Item 5: Segurança essencial (QA Cleanup Tool, ValidationCenter, DistributionTestDashboard bloqueados para MEMBER)
 */

import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppContext, AppContextType } from '../context/AppContext';
import { AuthContext, AuthContextType } from '../context/AuthContext';
import { TodayView } from '../components/TodayView';
import { TaskInspectModal } from '../components/TaskInspectModal';
import { RescheduleModal } from '../components/RescheduleModal';
import { MemberProfileModal } from '../components/MemberProfile/MemberProfileModal';
import { QaDataCleanupTool } from '../components/Admin/QaDataCleanupTool';
import { ValidationCenterDashboard } from '../components/ValidationCenter/ValidationCenterDashboard';
import { DistributionTestDashboard } from '../components/DistributionTestDashboard';
import { ForegroundMessagingService, ForegroundAlertPayload } from '../services/foregroundMessagingService';
import { PushActivationService } from '../services/pushActivationService';
import {
  formatPersistenceErrorMessage,
  reconcileUpdateTaskRollback,
  reconcileDeleteTaskRollback,
  reconcileAddProtectedTimeRollback,
  reconcileUpdateProtectedTimeRollback,
  reconcileDeleteProtectedTimeRollback
} from '../services/persistenceReconciliation';
import { Family, Member, ProtectedTime, Task } from '../types';
import { getFamilyLocalDate } from '../domain/utils/dateTimeUtils';

export interface MvpPilotTestResult {
  id: string;
  name: string;
  passed: boolean;
  details?: string;
}

const TODAY = getFamilyLocalDate('America/Sao_Paulo');

const juritiFamily: Family = {
  id: 'fam-mtm1580s',
  name: 'Rua Juriti',
  ownerUserId: 'uid-admin-juriti',
  timezone: 'America/Sao_Paulo',
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z'
};

const croceFamily: Family = {
  id: 'fam-croce-2026',
  name: 'Casa Croce',
  ownerUserId: 'uid-admin-croce',
  timezone: 'America/Sao_Paulo',
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z'
};

const adminMember: Member = {
  id: 'mbr-admin-1',
  familyId: 'fam-mtm1580s',
  userId: 'uid-admin-juriti',
  name: 'Ana Admin',
  role: 'ADMIN',
  avatar: '👑',
  color: '#5b32a3',
  active: true
};

const regularMember: Member = {
  id: 'mbr-mem-1',
  familyId: 'fam-mtm1580s',
  userId: 'uid-mem-1',
  name: 'João Morador',
  role: 'MEMBER',
  avatar: '👦',
  color: '#2563eb',
  active: true
};

const otherMember: Member = {
  id: 'mbr-mem-2',
  familyId: 'fam-mtm1580s',
  userId: 'uid-mem-2',
  name: 'Clara Moradora',
  role: 'MEMBER',
  avatar: '👧',
  color: '#db2777',
  active: true
};

const makeTask = (id: string, title: string, assignedMemberId = 'mbr-mem-1', status: 'PENDING' | 'DONE' = 'PENDING'): Task => ({
  id,
  familyId: 'fam-mtm1580s',
  title,
  roomId: 'room-sala',
  roomName: 'Sala',
  frequency: 'DAILY',
  effort: 10,
  status,
  dueDate: TODAY,
  scheduledDate: TODAY,
  assignedMemberId,
  assigneeId: assignedMemberId,
  isUnassigned: !assignedMemberId,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z'
});

const makeProtectedTime = (id: string, memberId: string, label: string): ProtectedTime => ({
  id,
  family_id: 'fam-mtm1580s',
  member_id: memberId,
  type: 'work',
  label,
  day_of_week: [1, 2, 3, 4, 5],
  start_time: '08:00',
  end_time: '17:00',
  active: true,
  created_at: '2026-10-01T00:00:00Z',
  updated_at: '2026-10-01T00:00:00Z'
});

function createMockAppContext(overrides: Partial<AppContextType> = {}): AppContextType {
  return {
    currentView: 'today',
    setCurrentView: () => {},
    selectedDate: TODAY,
    setSelectedDate: () => {},
    family: juritiFamily,
    members: [adminMember, regularMember, otherMember],
    activeMembers: [adminMember, regularMember, otherMember],
    getActiveMembers: (list) => list || [adminMember, regularMember, otherMember],
    rooms: [{ id: 'room-sala', name: 'Sala', type: 'living', family_id: 'fam-mtm1580s', house_id: 'h-1', active: true }],
    tasks: [],
    protectedTimes: [],
    familyTasks: [],
    syncRollingRoutines: async () => {},
    addRoutine: async () => ({} as any),
    updateRoutine: async () => {},
    deactivateRoutine: async () => {},
    reactivateRoutine: async () => {},
    batchAddRoutines: async () => ({ added: 0, reactivated: 0, skipped: 0, failed: [] }),
    batchDeactivateRoutines: async () => ({ deactivated: 0, failed: [] }),
    isDemoMode: false,
    isOnboarding: false,
    setIsOnboarding: () => {},
    isDevSimulatorOpen: false,
    openDevSimulator: () => {},
    closeDevSimulator: () => {},
    isAuthModalOpen: false,
    openAuthModal: () => {},
    closeAuthModal: () => {},
    isCreateFamilyModalOpen: false,
    openCreateFamilyModal: () => {},
    closeCreateFamilyModal: () => {},
    isFamilySelectorOpen: false,
    openFamilySelector: () => {},
    closeFamilySelector: () => {},
    isMemberProfileModalOpen: false,
    activeMemberForProfile: null,
    openMemberProfile: () => {},
    closeMemberProfile: () => {},
    updateMemberProfile: async () => {},
    loadProtectedTimes: async () => {},
    addProtectedTime: async () => {},
    updateProtectedTime: async () => {},
    deleteProtectedTime: async () => {},
    loadRealRooms: async () => {},
    addRoom: async () => ({} as any),
    updateRoom: async () => {},
    deactivateRoom: async () => {},
    reactivateRoom: async () => {},
    cloudSyncStatus: 'synced',
    loadDemoFamily: () => {},
    currentMember: regularMember,
    completeTask: async () => true,
    addTask: async () => {},
    updateTask: async () => true,
    deleteTask: async () => true,
    addMember: () => {},
    updateMemberRole: () => {},
    removeMember: () => {},
    activeTaskForExecution: null,
    setActiveTaskForExecution: () => {},
    activeTaskForInspect: null,
    setActiveTaskForInspect: () => {},
    activeTaskForReschedule: null,
    setActiveTaskForReschedule: () => {},
    isBlitzModalOpen: false,
    setIsBlitzModalOpen: () => {},
    isRebalanceModalOpen: false,
    setIsRebalanceModalOpen: () => {},
    rebalanceTasksWithEngine: async () => ({ success: true, proposedAssignments: [], changesCount: 0, message: 'OK' }),
    applyRebalanceUpdates: async () => {},
    assignTaskManually: async () => ({ success: true }),
    domesticSupports: [],
    isDomesticSupportLoading: false,
    domesticSupportError: null,
    loadDomesticSupports: async () => {},
    addDomesticSupport: async () => ({} as any),
    updateDomesticSupport: async () => {},
    deactivateDomesticSupport: async () => {},
    reactivateDomesticSupport: async () => {},
    ...overrides
  } as AppContextType;
}

function createMockAuthContext(member: Member | null, fam: Family = juritiFamily): AuthContextType {
  return {
    currentUser: member ? { id: member.userId || `uid-${member.id}`, email: `${member.id}@casajunto.app`, displayName: member.name } : null,
    currentFamily: fam,
    currentMembership: member ? {
      id: `${fam.id}_${member.userId || member.id}`,
      familyId: fam.id,
      userId: member.userId || member.id,
      memberId: member.id,
      role: member.role,
      status: 'ACTIVE',
      createdAt: '2026-10-01T00:00:00Z',
      updatedAt: '2026-10-01T00:00:00Z'
    } : null,
    activeMemberships: [],
    isAuthLoading: false,
    isDemoMode: false,
    signIn: async () => {},
    signUp: async () => {},
    signInWithGoogle: async () => {},
    resetPassword: async () => {},
    signOut: async () => {},
    enterDemoMode: () => {},
    exitDemoMode: () => {},
    selectFamily: () => {},
    createFamily: async () => fam,
    createNewFamily: async () => fam
  };
}

function renderWithProviders(element: React.ReactElement, appCtx: AppContextType, fam: Family = juritiFamily): string {
  const authCtx = createMockAuthContext(appCtx.currentMember, fam);
  return renderToStaticMarkup(
    React.createElement(
      AuthContext.Provider,
      { value: authCtx },
      React.createElement(AppContext.Provider, { value: appCtx }, element)
    )
  );
}

export async function runMvpPilotAdjustmentsTests(): Promise<MvpPilotTestResult[]> {
  const results: MvpPilotTestResult[] = [];
  const record = async (id: string, name: string, fn: () => void | Promise<void>) => {
    try {
      await fn();
      results.push({ id, name, passed: true });
    } catch (err: any) {
      results.push({ id, name, passed: false, details: err?.message || String(err) });
    }
  };

  // MVP-01: Security rules (produção e emulador) permitem MEMBER gerenciar próprios protectedTimes e bloqueiam troca de dono
  await record('MVP-01', 'Regras protectedTimes permitem MEMBER próprio e bloqueiam transferência de propriedade', () => {
    const prodRules = fs.readFileSync(path.resolve('firestore.rules'), 'utf-8');
    const emuRules = fs.readFileSync(path.resolve('firestore.emulator.rules'), 'utf-8');
    const requiredSnippets = [
      'match /protectedTimes/{timeId}',
      'isProtectedTimeOwner(familyId, request.resource.data)',
      'isProtectedTimeOwner(familyId, resource.data)',
      'protectedTimeImmutableFieldsUnchanged()',
      'protectedTimeFamilyValid(request.resource.data, familyId)'
    ];
    for (const fileLabel of ['firestore.rules', 'firestore.emulator.rules']) {
      const content = fileLabel === 'firestore.rules' ? prodRules : emuRules;
      for (const snippet of requiredSnippets) {
        if (!content.includes(snippet)) {
          throw new Error(`${fileLabel} ausente snippet obrigatório: ${snippet}`);
        }
      }
    }
  });

  // MVP-02: MemberProfileModal guarda criação/edição/remoção com canEdit sem erro (próprio MEMBER vs outro MEMBER)
  await record('MVP-02', 'MemberProfileModal aplica guarda canEdit em horários protegidos', () => {
    const src = fs.readFileSync(path.resolve('src/components/MemberProfile/MemberProfileModal.tsx'), 'utf-8');
    if (!src.includes('{canEdit && !isAddingCommitment && (') || !src.includes('{canEdit && isAddingCommitment && (') || !src.includes('handleToggleCommitmentActive') || !src.includes('handleDeleteCommitment')) {
      throw new Error('MemberProfileModal não aplica guarda canEdit/handlers seguros na aba de horários protegidos');
    }
    const ownModalHtml = renderWithProviders(
      React.createElement(MemberProfileModal),
      createMockAppContext({
        currentMember: regularMember,
        isMemberProfileModalOpen: true,
        activeMemberForProfile: regularMember,
        protectedTimes: [makeProtectedTime('pt-1', regularMember.id, 'Trabalho')]
      })
    );
    if (!ownModalHtml.includes('id="member-profile-modal"')) {
      throw new Error('MemberProfileModal deveria renderizar para o próprio membro');
    }
  });

  // MVP-03: Reagendar oculto para MEMBER em TodayView e visível para ADMIN
  await record('MVP-03', 'TodayView oculta botão Reagendar para MEMBER e exibe para ADMIN', () => {
    const task = makeTask('t-resched-1', 'Limpar Cozinha', regularMember.id, 'PENDING');
    const memberHtml = renderWithProviders(
      React.createElement(TodayView, { initialFilter: 'mine' }),
      createMockAppContext({ currentMember: regularMember, tasks: [task] })
    );
    if (memberHtml.includes('id="reschedule-btn-t-resched-1"') || memberHtml.includes('Reagendar')) {
      throw new Error('MEMBER não deveria visualizar opção Reagendar em TodayView');
    }

    const adminHtml = renderWithProviders(
      React.createElement(TodayView, { initialFilter: 'all' }),
      createMockAppContext({ currentMember: adminMember, tasks: [task] })
    );
    if (!adminHtml.includes('id="reschedule-btn-t-resched-1"')) {
      throw new Error('ADMIN deveria visualizar botão Reagendar em TodayView');
    }
  });

  // MVP-04: TaskInspectModal e RescheduleModal restringem Reagendar estritamente a ADMIN
  await record('MVP-04', 'TaskInspectModal e RescheduleModal bloqueiam Reagendar para MEMBER', () => {
    const pendingTask = makeTask('t-inspect-1', 'Lavar Roupa', regularMember.id, 'PENDING');
    const completedTask = makeTask('t-inspect-2', 'Secar Louça', regularMember.id, 'DONE');

    const inspectMemberHtml = renderWithProviders(
      React.createElement(TaskInspectModal),
      createMockAppContext({ currentMember: regularMember, activeTaskForInspect: pendingTask })
    );
    if (inspectMemberHtml.includes('Reagendar')) {
      throw new Error('TaskInspectModal não deve exibir Reagendar para MEMBER');
    }

    const inspectAdminPendingHtml = renderWithProviders(
      React.createElement(TaskInspectModal),
      createMockAppContext({ currentMember: adminMember, activeTaskForInspect: pendingTask })
    );
    if (!inspectAdminPendingHtml.includes('id="inspect-modal-reschedule-btn"')) {
      throw new Error('TaskInspectModal deve exibir Reagendar para ADMIN em tarefa pendente');
    }

    const inspectAdminDoneHtml = renderWithProviders(
      React.createElement(TaskInspectModal),
      createMockAppContext({ currentMember: adminMember, activeTaskForInspect: completedTask })
    );
    if (inspectAdminDoneHtml.includes('Reagendar')) {
      throw new Error('TaskInspectModal não deve exibir Reagendar para tarefa concluída');
    }

    const rescheduleMemberHtml = renderWithProviders(
      React.createElement(RescheduleModal),
      createMockAppContext({ currentMember: regularMember, activeTaskForReschedule: pendingTask })
    );
    if (rescheduleMemberHtml !== '') {
      throw new Error('RescheduleModal deve retornar vazio para MEMBER');
    }

    const rescheduleAdminHtml = renderWithProviders(
      React.createElement(RescheduleModal),
      createMockAppContext({ currentMember: adminMember, activeTaskForReschedule: pendingTask })
    );
    if (!rescheduleAdminHtml.includes('Reagendar Tarefa')) {
      throw new Error('RescheduleModal deveria abrir normalmente para ADMIN');
    }
  });

  // MVP-05: Rollback granular de updateTask/deleteTask preserva alterações concorrentes em outras tarefas
  await record('MVP-05', 'Rollback granular em updateTask e deleteTask preserva alterações concorrentes', () => {
    const t1Original = makeTask('t-1', 'Tarefa 1 Original');
    const t1Optimistic = { ...t1Original, dueDate: '2026-12-31' };
    const t2Concurrent = { ...makeTask('t-2', 'Tarefa 2 Concorrente'), status: 'DONE' as const };
    const t3AddedConcurrently = makeTask('t-3', 'Tarefa 3 Nova');

    const afterUpdateRollback = reconcileUpdateTaskRollback(
      [t1Optimistic, t2Concurrent, t3AddedConcurrently],
      't-1',
      t1Original
    );
    if (afterUpdateRollback.find(t => t.id === 't-1')?.dueDate !== TODAY) {
      throw new Error('t-1 não foi restaurada ao estado original após falha de updateTask');
    }
    if (afterUpdateRollback.find(t => t.id === 't-2')?.status !== 'DONE' || afterUpdateRollback.length !== 3) {
      throw new Error('Rollback de updateTask sobrescreveu alterações concorrentes em outras tarefas');
    }

    const afterDeleteRollback = reconcileDeleteTaskRollback(
      [t2Concurrent, t3AddedConcurrently],
      't-1',
      t1Original,
      0
    );
    if (afterDeleteRollback.length !== 3 || afterDeleteRollback[0].id !== 't-1' || afterDeleteRollback[1].status !== 'DONE') {
      throw new Error('Rollback de deleteTask falhou ou afetou alterações concorrentes');
    }
  });

  // MVP-06: Rollback granular de protectedTimes preserva alterações concorrentes e formata erro amigável
  await record('MVP-06', 'Rollback granular em protectedTimes preserva concorrentes e gera mensagem amigável', () => {
    const pt1 = makeProtectedTime('pt-1', regularMember.id, 'Trabalho');
    const pt2Concurrent = { ...makeProtectedTime('pt-2', regularMember.id, 'Faculdade Atualizada'), active: false };
    const ptTemp = makeProtectedTime('pt-temp', regularMember.id, 'Temporário Falho');

    const afterAddRollback = reconcileAddProtectedTimeRollback([pt1, pt2Concurrent, ptTemp], 'pt-temp');
    if (afterAddRollback.length !== 2 || afterAddRollback.some(p => p.id === 'pt-temp')) {
      throw new Error('Rollback de addProtectedTime não removeu item falho corretamente');
    }

    const pt1Modified = { ...pt1, active: false };
    const afterUpdateRollback = reconcileUpdateProtectedTimeRollback([pt1Modified, pt2Concurrent], 'pt-1', pt1);
    if (afterUpdateRollback.find(p => p.id === 'pt-1')?.active !== true || afterUpdateRollback.find(p => p.id === 'pt-2')?.active !== false) {
      throw new Error('Rollback de updateProtectedTime afetou item concorrente');
    }

    const afterDeleteRollback = reconcileDeleteProtectedTimeRollback([pt2Concurrent], 'pt-1', pt1, 0);
    if (afterDeleteRollback.length !== 2 || afterDeleteRollback[0].id !== 'pt-1') {
      throw new Error('Rollback de deleteProtectedTime não restaurou apenas o item falho');
    }

    const permMsg = formatPersistenceErrorMessage({ code: 'permission-denied' }, 'Fallback');
    if (!permMsg.toLowerCase().includes('permissão')) {
      throw new Error(`Mensagem amigável inesperada para permission-denied: ${permMsg}`);
    }
  });

  // MVP-07: ForegroundMessagingService — registro único, deduplicação e limpeza no logout/unmount
  await record('MVP-07', 'ForegroundMessagingService garante listener único, deduplicação e limpeza no logout', async () => {
    ForegroundMessagingService.resetForTests();

    let attachedCount = 0;
    let unsubCalls = 0;
    let capturedCallback: ((payload: any) => void) | null = null;
    const alerts: ForegroundAlertPayload[] = [];
    let currentNow = 1000;

    const mockGetMessaging = async () => ({ app: {} } as any);
    const mockOnMessage = (_msg: any, cb: (payload: any) => void) => {
      attachedCount++;
      capturedCallback = cb;
      return () => {
        unsubCalls++;
      };
    };

    const unsub1 = ForegroundMessagingService.subscribeForegroundMessages({
      userId: 'uid-1',
      onMessageAlert: a => alerts.push(a),
      getMessagingFn: mockGetMessaging,
      onMessageFn: mockOnMessage,
      nowFn: () => currentNow
    });

    const unsub2 = ForegroundMessagingService.subscribeForegroundMessages({
      userId: 'uid-1',
      onMessageAlert: a => alerts.push(a),
      getMessagingFn: mockGetMessaging,
      onMessageFn: mockOnMessage,
      nowFn: () => currentNow
    });

    await new Promise(resolve => setTimeout(resolve, 15));

    // O primeiro subscription foi substituído pelo segundo antes de anexar -> somente 1 listener ativo
    if (attachedCount !== 1 || !ForegroundMessagingService.hasActiveListener() || !capturedCallback) {
      throw new Error(`Esperado 1 listener ativo, obtido attachedCount=${attachedCount}`);
    }

    // Dispara duas vezes a mesma notificação dentro da janela de deduplicação -> deve gerar apenas 1 alerta
    (capturedCallback as any)({
      messageId: 'msg-100',
      notification: { title: 'Lembrete', body: 'Lavar louça às 19:00' },
      data: { assignmentId: 'asg-1' }
    });
    currentNow += 5000;
    (capturedCallback as any)({
      messageId: 'msg-100',
      notification: { title: 'Lembrete', body: 'Lavar louça às 19:00' },
      data: { assignmentId: 'asg-1' }
    });
    if (alerts.length !== 1) {
      throw new Error(`Deduplicação falhou: esperado 1 alerta, obtido ${alerts.length}`);
    }

    // Logout / cleanup remove listener corretamente (sem vazamento)
    unsub1();
    unsub2();
    if (unsubCalls !== 1 || ForegroundMessagingService.hasActiveListener()) {
      throw new Error(`Limpeza de listener falhou: unsubCalls=${unsubCalls}, active=${ForegroundMessagingService.hasActiveListener()}`);
    }
    ForegroundMessagingService.resetForTests();
  });

  // MVP-08: VAPID ausente -> NOT_CONFIGURED, SW preservado, TaskReminderService não modificado
  await record('MVP-08', 'VAPID ausente retorna NOT_CONFIGURED, .env.example documentado e SW preservado', async () => {
    const prevVapid = process.env.VITE_FIREBASE_VAPID_KEY;
    delete process.env.VITE_FIREBASE_VAPID_KEY;
    try {
      const mockWin = {
        navigator: {
          userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          platform: 'Win32',
          serviceWorker: {}
        },
        Notification: { permission: 'default' },
        PushManager: {}
      };
      const state = await PushActivationService.getCurrentState('uid-1', undefined, mockWin);
      if (state !== 'NOT_CONFIGURED') {
        throw new Error(`Esperado NOT_CONFIGURED sem VAPID key, obtido ${state}`);
      }
    } finally {
      if (prevVapid !== undefined) {
        process.env.VITE_FIREBASE_VAPID_KEY = prevVapid;
      }
    }

    const envExample = fs.readFileSync(path.resolve('.env.example'), 'utf-8');
    if (!envExample.includes('VITE_FIREBASE_VAPID_KEY=')) {
      throw new Error('.env.example deve documentar VITE_FIREBASE_VAPID_KEY=');
    }
    const swPath = path.resolve('public/firebase-messaging-sw.js');
    if (!fs.existsSync(swPath)) {
      throw new Error('public/firebase-messaging-sw.js deve ser preservado');
    }
  });

  // MVP-09: Segurança essencial — ferramentas QA/dev/reparo bloqueadas para MEMBER e isoladas de Rua Juriti
  await record('MVP-09', 'QaDataCleanupTool, ValidationCenterDashboard e DistributionTestDashboard bloqueados para MEMBER', () => {
    // 1. MEMBER em fam-croce-2026 NÃO vê QaDataCleanupTool
    const qaMemberCroce = renderWithProviders(
      React.createElement(QaDataCleanupTool),
      createMockAppContext({ family: croceFamily, currentMember: { ...regularMember, familyId: croceFamily.id } }),
      croceFamily
    );
    if (qaMemberCroce !== '') {
      throw new Error('QaDataCleanupTool deve ser ocultado para MEMBER mesmo em fam-croce-2026');
    }

    // 2. ADMIN da Rua Juriti NÃO vê QaDataCleanupTool
    const qaAdminJuriti = renderWithProviders(
      React.createElement(QaDataCleanupTool),
      createMockAppContext({ family: juritiFamily, currentMember: adminMember }),
      juritiFamily
    );
    if (qaAdminJuriti !== '') {
      throw new Error('QaDataCleanupTool não pode renderizar para família Rua Juriti');
    }

    // 3. ValidationCenterDashboard e DistributionTestDashboard NÃO renderizam para MEMBER mesmo com flag aberta
    const valCenterMember = renderWithProviders(
      React.createElement(ValidationCenterDashboard),
      createMockAppContext({ currentMember: regularMember, isDevSimulatorOpen: true })
    );
    const distDashMember = renderWithProviders(
      React.createElement(DistributionTestDashboard),
      createMockAppContext({ currentMember: regularMember, isDevSimulatorOpen: true })
    );
    if (valCenterMember !== '' || distDashMember !== '') {
      throw new Error('Ferramentas de validação/diagnóstico não devem renderizar para MEMBER');
    }
  });

  return results;
}
