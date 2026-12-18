/**
 * CASA JUNTO — SUÍTE TASK REMINDER SERVICE x HORÁRIOS PROTEGIDOS (MVP PILOTO)
 * Cobre os 10 cenários obrigatórios de integração segura entre lembretes e protectedTimes:
 * 1. Lembrete fora do horário protegido
 * 2. Disparo dentro do horário protegido
 * 3. Tarefa agendada dentro do horário protegido
 * 4. Horário protegido inativo
 * 5. Horário protegido de outro membro
 * 6. Intervalo cruzando meia-noite
 * 7. Timezone e limites de início/fim
 * 8. Falha na leitura dos horários protegidos (fail-closed + zero PII)
 * 9. Preservação da deduplicação e máximo 1 leitura por família com candidatos
 * 10. Ausência de candidatos sem leitura adicional
 */

import { TaskReminderService } from '../services/taskReminderService';

export interface ProtectedTimesReminderTestResult {
  testName: string;
  passed: boolean;
  message?: string;
}

interface MockFixture {
  families?: Record<string, any>;
  members?: Record<string, Record<string, any>>;
  familyTasks?: Record<string, Record<string, any>>;
  assignments?: Record<string, Record<string, any>>;
  protectedTimes?: Record<string, Record<string, any>>;
  pushDevices?: Record<string, Record<string, any>>;
  notificationReminders?: Record<string, any>;
  protectedTimesError?: Error;
}

function createProtectedTimesMockDb(fixture: MockFixture) {
  const families = fixture.families || {};
  const members = fixture.members || {};
  const familyTasks = fixture.familyTasks || {};
  const assignments = fixture.assignments || {};
  const protectedTimes = fixture.protectedTimes || {};
  const pushDevices = fixture.pushDevices || {};
  const notificationReminders = fixture.notificationReminders || {};

  let protectedTimesQueryCount = 0;
  let transactionLock: Promise<void> = Promise.resolve();

  const db: any = {
    getProtectedTimesQueryCount: () => protectedTimesQueryCount,
    getNotificationReminders: () => notificationReminders,
    collection: (colName: string) => {
      if (colName === 'families') {
        return {
          get: async () => ({
            size: Object.keys(families).length,
            docs: Object.entries(families).map(([id, data]) => ({
              id,
              exists: true,
              data: () => data
            }))
          }),
          doc: (familyId: string) => ({
            get: async () => ({
              id: familyId,
              exists: Boolean(families[familyId]),
              data: () => families[familyId] || {}
            }),
            collection: (subCol: string) => {
              if (subCol === 'assignments') {
                const famAsgs = assignments[familyId] || {};
                const filterList = (field: string, op: string, val: any) => {
                  let list = Object.entries(famAsgs).map(([id, data]) => ({ id, ...data }));
                  if (op === 'in' && Array.isArray(val)) {
                    list = list.filter(d => val.includes((d as any)[field]));
                  } else if (op === '==') {
                    list = list.filter(d => (d as any)[field] === val);
                  }
                  return {
                    size: list.length,
                    docs: list.map(d => ({
                      id: d.id,
                      exists: true,
                      data: () => d
                    }))
                  };
                };
                return {
                  where: (field: string, op: string, val: any) => ({
                    get: async () => filterList(field, op, val)
                  })
                };
              }
              if (subCol === 'familyTasks') {
                return {
                  doc: (ftId: string) => ({
                    get: async () => {
                      const famFts = familyTasks[familyId] || {};
                      return {
                        id: ftId,
                        exists: Boolean(famFts[ftId]),
                        data: () => famFts[ftId] || {}
                      };
                    }
                  })
                };
              }
              if (subCol === 'members') {
                return {
                  doc: (mId: string) => ({
                    get: async () => {
                      const famMembers = members[familyId] || {};
                      return {
                        id: mId,
                        exists: Boolean(famMembers[mId]),
                        data: () => famMembers[mId] || {}
                      };
                    }
                  })
                };
              }
              if (subCol === 'protectedTimes') {
                return {
                  get: async () => {
                    protectedTimesQueryCount++;
                    if (fixture.protectedTimesError) {
                      throw fixture.protectedTimesError;
                    }
                    const famPts = protectedTimes[familyId] || {};
                    const list = Object.entries(famPts).map(([id, data]) => ({ id, ...data }));
                    return {
                      size: list.length,
                      docs: list.map(d => ({
                        id: d.id,
                        exists: true,
                        data: () => d
                      }))
                    };
                  }
                };
              }
              throw new Error(`Unexpected subcollection ${subCol}`);
            }
          })
        };
      }

      if (colName === 'users') {
        return {
          doc: (userId: string) => ({
            collection: (subCol: string) => {
              if (subCol === 'pushDevices') {
                const userDevs = pushDevices[userId] || {};
                return {
                  where: (field: string, op: string, val: any) => ({
                    get: async () => {
                      let list = Object.entries(userDevs).map(([id, data]) => ({ id, ...data }));
                      if (field === 'active' && op === '==') {
                        list = list.filter(d => d.active === val);
                      }
                      return {
                        size: list.length,
                        docs: list.map(d => ({
                          id: d.id,
                          exists: true,
                          data: () => d,
                          ref: {
                            update: async (patch: any) => {
                              Object.assign(userDevs[d.id], patch);
                            }
                          }
                        }))
                      };
                    }
                  })
                };
              }
              throw new Error(`Unexpected subcollection ${subCol} under users`);
            }
          })
        };
      }

      if (colName === 'notificationReminders') {
        return {
          doc: (docId: string) => ({
            get: async () => ({
              id: docId,
              exists: Boolean(notificationReminders[docId]),
              data: () => notificationReminders[docId] || null
            }),
            set: async (data: any) => {
              notificationReminders[docId] = { ...data };
            },
            update: async (patch: any) => {
              if (!notificationReminders[docId]) throw new Error('Doc not found');
              notificationReminders[docId] = { ...notificationReminders[docId], ...patch };
            }
          })
        };
      }

      throw new Error(`Unexpected collection ${colName}`);
    },
    runTransaction: async (fn: (tx: any) => Promise<any>) => {
      const prev = transactionLock;
      let release!: () => void;
      transactionLock = new Promise<void>(resolve => {
        release = resolve;
      });
      await prev;
      try {
        const tx = {
          get: async (docRef: any) => docRef.get(),
          set: (docRef: any, data: any) => {
            docRef.set(data);
          },
          update: (docRef: any, patch: any) => {
            docRef.update(patch);
          }
        };
        return await fn(tx);
      } finally {
        release();
      }
    }
  };

  return db;
}

function createMessagingSpy() {
  const sentMessages: any[] = [];
  return {
    sentMessages,
    send: async (msg: any) => {
      sentMessages.push(msg);
      return `projects/trusty-coder-386311/messages/mock_${sentMessages.length}`;
    }
  };
}

export async function runTaskReminderProtectedTimesTests(): Promise<{
  passed: number;
  failed: number;
  results: ProtectedTimesReminderTestResult[];
}> {
  const results: ProtectedTimesReminderTestResult[] = [];
  let passed = 0;
  let failed = 0;

  async function record(id: string, name: string, fn: () => void | Promise<void>) {
    try {
      await fn();
      passed++;
      results.push({ testName: `TaskReminder-ProtectedTimes ${id}: ${name}`, passed: true });
    } catch (err: any) {
      failed++;
      results.push({
        testName: `TaskReminder-ProtectedTimes ${id}: ${name}`,
        passed: false,
        message: err?.message || String(err)
      });
    }
  }

  // 2026-10-08 é Quinta-feira (weekday = 4)
  const baseMember = { id: 'mem-1', family_id: 'fam-pt', userId: 'uid-1', role: 'MEMBER', name: 'Carlos Privado' };
  const baseDevice = { 'dev-1': { id: 'dev-1', active: true, token: 'fcm-secret-token-123' } };

  // 1. Lembrete fora do horário protegido
  await record('PT-REM-01', 'lembrete fora do horário protegido é enviado normalmente', async () => {
    const db = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Recolher lixo', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-1': {
            id: 'asg-1',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: {
        'fam-pt': {
          'pt-1': {
            id: 'pt-1',
            family_id: 'fam-pt',
            member_id: 'mem-1',
            label: 'Escola',
            day_of_week: [4],
            start_time: '08:00',
            end_time: '12:00',
            active: true
          }
        }
      },
      pushDevices: { 'uid-1': baseDevice }
    });
    const messaging = createMessagingSpy();
    // 14:15 SP -> 17:15 UTC
    const res = await TaskReminderService.processAllTaskReminders({
      firestoreDb: db,
      messaging,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (res.remindersSent !== 1 || messaging.sentMessages.length !== 1) {
      throw new Error(`Esperado envio normal fora do horário protegido, obtido sent=${res.remindersSent}`);
    }
  });

  // 2. Disparo dentro do horário protegido (horário agendado está fora, mas momento do disparo está dentro)
  await record('PT-REM-02', 'disparo dentro do horário protegido é bloqueado com SKIPPED_PROTECTED_TIME', async () => {
    const db = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Lavar louça', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-1': {
            id: 'asg-1',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: {
        'fam-pt': {
          'pt-1': {
            id: 'pt-1',
            family_id: 'fam-pt',
            member_id: 'mem-1',
            label: 'Reunião Sigilosa',
            day_of_week: [4],
            start_time: '13:00',
            end_time: '14:20',
            active: true
          }
        }
      },
      pushDevices: { 'uid-1': baseDevice }
    });
    const messaging = createMessagingSpy();
    // 14:15 SP está dentro de 13:00-14:20, mesmo scheduled_start 14:30 estando fora
    const res = await TaskReminderService.processAllTaskReminders({
      firestoreDb: db,
      messaging,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (res.remindersSent !== 0 || res.remindersClaimed !== 0 || messaging.sentMessages.length !== 0) {
      throw new Error(`Esperado bloqueio de disparo em horário protegido, obtido sent=${res.remindersSent}`);
    }
    if (res.details[0]?.status !== 'SKIPPED_PROTECTED_TIME') {
      throw new Error(`Esperado SKIPPED_PROTECTED_TIME, obtido ${res.details[0]?.status}`);
    }
    if (Object.keys(db.getNotificationReminders()).length !== 0) {
      throw new Error('Não deve persistir documento em notificationReminders quando bloqueado por horário protegido');
    }
  });

  // 3. Tarefa agendada dentro do horário protegido (momento do disparo está fora, mas tarefa está dentro)
  await record('PT-REM-03', 'tarefa agendada dentro do horário protegido é bloqueada com SKIPPED_PROTECTED_TIME', async () => {
    const db = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Guardar roupas', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-1': {
            id: 'asg-1',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: {
        'fam-pt': {
          'pt-1': {
            id: 'pt-1',
            family_id: 'fam-pt',
            member_id: 'mem-1',
            label: 'Aula de Inglês',
            day_of_week: [4],
            start_time: '14:25',
            end_time: '16:00',
            active: true
          }
        }
      },
      pushDevices: { 'uid-1': baseDevice }
    });
    const messaging = createMessagingSpy();
    // 14:15 SP está fora de 14:25-16:00, mas scheduled_start 14:30 está dentro
    const res = await TaskReminderService.processAllTaskReminders({
      firestoreDb: db,
      messaging,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (res.remindersSent !== 0 || messaging.sentMessages.length !== 0 || res.details[0]?.status !== 'SKIPPED_PROTECTED_TIME') {
      throw new Error(`Esperado SKIPPED_PROTECTED_TIME para tarefa agendada em horário protegido`);
    }
  });

  // 4. Horário protegido inativo
  await record('PT-REM-04', 'horário protegido inativo (active=false) não bloqueia lembrete', async () => {
    const db = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Varrer sala', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-1': {
            id: 'asg-1',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: {
        'fam-pt': {
          'pt-inactive': {
            id: 'pt-inactive',
            family_id: 'fam-pt',
            member_id: 'mem-1',
            label: 'Pausado',
            day_of_week: [4],
            start_time: '14:00',
            end_time: '15:00',
            active: false
          }
        }
      },
      pushDevices: { 'uid-1': baseDevice }
    });
    const messaging = createMessagingSpy();
    const res = await TaskReminderService.processAllTaskReminders({
      firestoreDb: db,
      messaging,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (res.remindersSent !== 1 || messaging.sentMessages.length !== 1) {
      throw new Error(`Esperado envio quando horário protegido está inativo, obtido sent=${res.remindersSent}`);
    }
  });

  // 5. Horário protegido de outro membro
  await record('PT-REM-05', 'horário protegido de outro membro não bloqueia o morador atribuído', async () => {
    const db = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: {
        'fam-pt': {
          'mem-1': baseMember,
          'mem-other': { id: 'mem-other', family_id: 'fam-pt', userId: 'uid-2', role: 'MEMBER' }
        }
      },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Regar plantas', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-1': {
            id: 'asg-1',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: {
        'fam-pt': {
          'pt-other': {
            id: 'pt-other',
            family_id: 'fam-pt',
            member_id: 'mem-other',
            label: 'Trabalho Outro Morador',
            day_of_week: [4],
            start_time: '14:00',
            end_time: '15:00',
            active: true
          }
        }
      },
      pushDevices: { 'uid-1': baseDevice }
    });
    const messaging = createMessagingSpy();
    const res = await TaskReminderService.processAllTaskReminders({
      firestoreDb: db,
      messaging,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (res.remindersSent !== 1 || messaging.sentMessages.length !== 1) {
      throw new Error(`Esperado envio ao membro sem conflito, obtido sent=${res.remindersSent}`);
    }
  });

  // 6. Intervalo cruzando meia-noite (ex.: Sono 22:00 - 07:00 apenas na Quarta [3])
  await record('PT-REM-06', 'intervalo cruzando meia-noite bloqueia madrugada seguinte e respeita dia da semana', async () => {
    const overnightPt = {
      id: 'pt-sleep-wed',
      family_id: 'fam-pt',
      member_id: 'mem-1',
      label: 'Sono',
      day_of_week: [3], // Quarta-feira à noite -> cobre até 07:00 de Quinta-feira (4)
      start_time: '22:00',
      end_time: '07:00',
      active: true
    };

    // 6a: Quinta-feira 2026-10-08 02:00 SP (trigger 01:45 SP -> 04:45Z): deve bloquear!
    const dbThuCarryover = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Silenciar alerta', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-thu': {
            id: 'asg-thu',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '02:00',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: { 'fam-pt': { 'pt-sleep-wed': overnightPt } },
      pushDevices: { 'uid-1': baseDevice }
    });
    const spyThu = createMessagingSpy();
    const resThu = await TaskReminderService.processAllTaskReminders({
      firestoreDb: dbThuCarryover,
      messaging: spyThu,
      referenceTime: new Date('2026-10-08T04:45:00.000Z') // 01:45 SP Quinta
    });
    if (resThu.remindersSent !== 0 || resThu.details[0]?.status !== 'SKIPPED_PROTECTED_TIME') {
      throw new Error(`Esperado bloqueio na madrugada de quinta herdada de quarta 22:00-07:00`);
    }

    // 6b: Quarta-feira 2026-10-07 23:30 SP (trigger 23:15 SP -> 2026-10-08T02:15Z): deve bloquear!
    const dbWedNight = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Tarefa noturna', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-wed': {
            id: 'asg-wed',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-07',
            scheduled_start: '23:30',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: { 'fam-pt': { 'pt-sleep-wed': overnightPt } },
      pushDevices: { 'uid-1': baseDevice }
    });
    const spyWed = createMessagingSpy();
    const resWed = await TaskReminderService.processAllTaskReminders({
      firestoreDb: dbWedNight,
      messaging: spyWed,
      referenceTime: new Date('2026-10-08T02:15:00.000Z') // 23:15 SP Quarta
    });
    if (resWed.remindersSent !== 0 || resWed.details[0]?.status !== 'SKIPPED_PROTECTED_TIME') {
      throw new Error(`Esperado bloqueio na quarta 23:30 dentro de 22:00-07:00`);
    }

    // 6c: Sexta-feira 2026-10-09 02:00 SP (Quinta [4] não está configurada): deve enviar!
    const dbFri = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Turno madrugada', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-fri': {
            id: 'asg-fri',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-09',
            scheduled_start: '02:00',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: { 'fam-pt': { 'pt-sleep-wed': overnightPt } },
      pushDevices: { 'uid-1': baseDevice }
    });
    const spyFri = createMessagingSpy();
    const resFri = await TaskReminderService.processAllTaskReminders({
      firestoreDb: dbFri,
      messaging: spyFri,
      referenceTime: new Date('2026-10-09T04:45:00.000Z') // 01:45 SP Sexta
    });
    if (resFri.remindersSent !== 1 || spyFri.sentMessages.length !== 1) {
      throw new Error(`Esperado envio na madrugada de sexta quando apenas quarta estava protegida`);
    }
  });

  // 7. Timezone e limites exatos de início e fim ([start, end))
  await record('PT-REM-07', 'respeita timezone da família e limites exatos de início [start] inclusivo e fim [end) exclusivo', async () => {
    const tokyoPt = {
      id: 'pt-tokyo',
      family_id: 'fam-tz',
      member_id: 'mem-1',
      label: 'Bloco Tóquio',
      day_of_week: [4], // Quinta-feira em Asia/Tokyo
      start_time: '09:00',
      end_time: '10:00',
      active: true
    };

    // 7a: Tarefa exatamente em start_time 09:00 JST (2026-10-08T00:00:00.000Z) -> bloqueada
    const dbStart = createProtectedTimesMockDb({
      families: { 'fam-tz': { id: 'fam-tz', timezone: 'Asia/Tokyo', active: true } },
      members: { 'fam-tz': { 'mem-1': { ...baseMember, family_id: 'fam-tz' } } },
      familyTasks: { 'fam-tz': { 'ft-1': { familyId: 'fam-tz', name: 'Limite início', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-tz': {
          'asg-start': {
            id: 'asg-start',
            family_id: 'fam-tz',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '09:00',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: { 'fam-tz': { 'pt-tokyo': tokyoPt } },
      pushDevices: { 'uid-1': baseDevice }
    });
    const spyStart = createMessagingSpy();
    const resStart = await TaskReminderService.processAllTaskReminders({
      firestoreDb: dbStart,
      messaging: spyStart,
      referenceTime: new Date('2026-10-07T23:45:00.000Z') // 08:45 JST de 2026-10-08
    });
    if (resStart.remindersSent !== 0 || resStart.details[0]?.status !== 'SKIPPED_PROTECTED_TIME') {
      throw new Error(`Esperado bloqueio no limite exato start_time (09:00 JST)`);
    }

    // 7b: Tarefa às 10:15 JST com disparo exatamente em end_time 10:00 JST (2026-10-08T01:00:00.000Z) -> liberada
    const dbEnd = createProtectedTimesMockDb({
      families: { 'fam-tz': { id: 'fam-tz', timezone: 'Asia/Tokyo', active: true } },
      members: { 'fam-tz': { 'mem-1': { ...baseMember, family_id: 'fam-tz' } } },
      familyTasks: { 'fam-tz': { 'ft-1': { familyId: 'fam-tz', name: 'Limite fim', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-tz': {
          'asg-end': {
            id: 'asg-end',
            family_id: 'fam-tz',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '10:15',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: { 'fam-tz': { 'pt-tokyo': tokyoPt } },
      pushDevices: { 'uid-1': baseDevice }
    });
    const spyEnd = createMessagingSpy();
    const resEnd = await TaskReminderService.processAllTaskReminders({
      firestoreDb: dbEnd,
      messaging: spyEnd,
      referenceTime: new Date('2026-10-08T01:00:00.000Z') // 10:00 JST
    });
    if (resEnd.remindersSent !== 1 || spyEnd.sentMessages.length !== 1) {
      throw new Error(`Esperado envio quando disparo ocorre exatamente no término end_time (10:00 JST)`);
    }
  });

  // 8. Falha na leitura dos horários protegidos (fail-closed + zero PII)
  await record('PT-REM-08', 'falha na leitura de protectedTimes bloqueia lembretes da família sem vazar PII', async () => {
    const db = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': { ...baseMember, name: 'Maria Secreta', email: 'maria@secreta.com' } } },
      familyTasks: { 'fam-pt': { 'ft-1': { familyId: 'fam-pt', name: 'Lavar varanda', executionTarget: 'HOUSEHOLD' } } },
      assignments: {
        'fam-pt': {
          'asg-1': {
            id: 'asg-1',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimesError: new Error('Firestore permission or network failure for Maria Secreta'),
      pushDevices: { 'uid-1': baseDevice }
    });
    const messaging = createMessagingSpy();
    const res = await TaskReminderService.processAllTaskReminders({
      firestoreDb: db,
      messaging,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (res.remindersSent !== 0 || res.remindersClaimed !== 0 || messaging.sentMessages.length !== 0) {
      throw new Error('Falha em protectedTimes deve abortar envio preventivamente (fail-closed)');
    }
    if (res.details[0]?.status !== 'SKIPPED_PROTECTED_TIME') {
      throw new Error(`Esperado SKIPPED_PROTECTED_TIME, obtido ${res.details[0]?.status}`);
    }
    const serialized = JSON.stringify(res);
    if (serialized.includes('Maria') || serialized.includes('maria@') || serialized.includes('fcm-secret')) {
      throw new Error(`Detectado vazamento de PII no resultado: ${serialized}`);
    }
  });

  // 9. Preservação da deduplicação e máximo 1 leitura de protectedTimes por família
  await record('PT-REM-09', 'preserva deduplicação/idempotência e lê protectedTimes no máximo 1x por família', async () => {
    const db = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: {
        'fam-pt': {
          'ft-1': { familyId: 'fam-pt', name: 'Tarefa 1', executionTarget: 'HOUSEHOLD' },
          'ft-2': { familyId: 'fam-pt', name: 'Tarefa 2', executionTarget: 'HOUSEHOLD' }
        }
      },
      assignments: {
        'fam-pt': {
          'asg-1': {
            id: 'asg-1',
            family_id: 'fam-pt',
            family_task_id: 'ft-1',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            dueDate: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          },
          'asg-2': {
            id: 'asg-2',
            family_id: 'fam-pt',
            family_task_id: 'ft-2',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:32',
            status: 'SCHEDULED'
          }
        }
      },
      protectedTimes: {
        'fam-pt': {
          'pt-1': {
            id: 'pt-1',
            family_id: 'fam-pt',
            member_id: 'mem-1',
            label: 'Manhã',
            day_of_week: [4],
            start_time: '08:00',
            end_time: '12:00',
            active: true
          }
        }
      },
      pushDevices: { 'uid-1': baseDevice }
    });
    const messaging = createMessagingSpy();
    const refTime = new Date('2026-10-08T17:15:00.000Z');

    // Duas execuções simultâneas na mesma família com 2 candidatos
    const [r1, r2] = await Promise.all([
      TaskReminderService.processAllTaskReminders({ firestoreDb: db, messaging, referenceTime: refTime }),
      TaskReminderService.processAllTaskReminders({ firestoreDb: db, messaging, referenceTime: refTime })
    ]);

    // 1 leitura por execução = 2 no total (nunca 4 leituras para 2 candidatos x 2 execuções)
    if (db.getProtectedTimesQueryCount() !== 2) {
      throw new Error(`Esperado no máximo 1 leitura por família por execução (2 total), obtido ${db.getProtectedTimesQueryCount()}`);
    }
    if (r1.remindersSent + r2.remindersSent !== 2 || messaging.sentMessages.length !== 2) {
      throw new Error(`Esperado exatamente 2 lembretes únicos (asg-1 e asg-2), obtido ${messaging.sentMessages.length}`);
    }
  });

  // 10. Ausência de candidatos sem leitura adicional de protectedTimes
  await record('PT-REM-10', 'ausência de candidatos elegíveis realiza zero leituras em protectedTimes', async () => {
    const dbNoAssignments = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      assignments: { 'fam-pt': {} }
    });
    const spyEmpty = createMessagingSpy();
    await TaskReminderService.processAllTaskReminders({
      firestoreDb: dbNoAssignments,
      messaging: spyEmpty,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (dbNoAssignments.getProtectedTimesQueryCount() !== 0) {
      throw new Error(`Esperado 0 leituras em protectedTimes sem assignments, obtido ${dbNoAssignments.getProtectedTimesQueryCount()}`);
    }

    const dbIneligibleOnly = createProtectedTimesMockDb({
      families: { 'fam-pt': { id: 'fam-pt', timezone: 'America/Sao_Paulo', active: true } },
      members: { 'fam-pt': { 'mem-1': baseMember } },
      familyTasks: { 'fam-pt': { 'ft-ext': { familyId: 'fam-pt', name: 'Diarista', executionTarget: 'EXTERNAL_SUPPORT' } } },
      assignments: {
        'fam-pt': {
          'asg-done': {
            id: 'asg-done',
            family_id: 'fam-pt',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'COMPLETED'
          },
          'asg-ext': {
            id: 'asg-ext',
            family_id: 'fam-pt',
            family_task_id: 'ft-ext',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '14:30',
            status: 'SCHEDULED'
          },
          'asg-window': {
            id: 'asg-window',
            family_id: 'fam-pt',
            member_id: 'mem-1',
            scheduled_date: '2026-10-08',
            scheduled_start: '18:00',
            status: 'SCHEDULED'
          }
        }
      }
    });
    await TaskReminderService.processAllTaskReminders({
      firestoreDb: dbIneligibleOnly,
      messaging: spyEmpty,
      referenceTime: new Date('2026-10-08T17:15:00.000Z')
    });
    if (dbIneligibleOnly.getProtectedTimesQueryCount() !== 0) {
      throw new Error(`Esperado 0 leituras em protectedTimes quando todos candidatos são inelegíveis, obtido ${dbIneligibleOnly.getProtectedTimesQueryCount()}`);
    }
  });

  return { passed, failed, results };
}
