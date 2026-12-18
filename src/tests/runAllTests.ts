import { runTaskCatalogTestSuite } from './taskCatalogBatch.test';
import { runAdminDashboardTestSuite } from './adminDashboard.test';
import { runAllScenariosRegression } from './distributionRegression.test';
import { runConcurrencyTestSuite } from './concurrency.test';
import { runAdminManagementTestSuite } from './adminManagement.test';
import { runAdminInvariantTestSuite } from './adminInvariant.test';
import { runBootstrapRulesTestSuite } from './bootstrapRules.test';
import { runAuthAndFamilyEntryTests } from './authAndFamilyEntry.test';
import { runMemberProfileTestSuite } from './memberProfile.test';
import { runAvailabilityTestSuite } from './availability.test';
import { runDistributionIntegrationTestSuite } from './distributionIntegration.test';
import { runRoomManagementTestSuite } from './roomManagement.test';
import { runCoreJourneyTestSuite } from './coreJourney.test';
import { runCompletionAuthTestSuite } from './completionAuth.test';
import { runRoutineContinuityTestSuite } from './routineContinuity.test';
import { runTodayViewScopeTestSuite } from './todayViewScope.test';
import { runTaskCatalogBatchTests } from './taskCatalogBatchUI.test';
import { runResponsiveShellTestSuite } from './responsiveShell.test';
import { runTodayMobileHardeningTestSuite } from './todayMobileHardening.test';
import { runHotfixFunc1TestSuite } from './hotfixFunc1.test';
import { runHotfixFunc1aTestSuite } from './hotfixFunc1a.test';
import { runStabilization1aTests } from './stabilization1a.test';
import { runStabilization1bTests } from './stabilization1b.test';
import { runTaskCatalogRedesignUXTests } from './taskCatalogRedesignUX.test';
import { runStabilization1cTests } from './stabilization1c.test';
import { runEditTaskModalUXTests } from './editTaskModalUX.test';
import { runHotfixDup1Tests } from './hotfixDup1.test';
import { runDataRepairDup1TestSuite } from './dataRepairDup1.test';
import { runTodayProgressMetricTestSuite } from './todayProgressMetric.test';
import { runFamilyJoinTestSuite } from './familyJoin.test';
import { runMemberRbac1TestSuite } from './memberRbac1.test';
import { runInviteLifecycleUXTestSuite } from './inviteLifecycleUX.test';
import { runChaosSession1aTestSuite } from './chaosSession1a.test';
import { runChaosSession1bTestSuite } from './chaosSession1b.test';
import { runChaosSession1cTestSuite } from './chaosSession1c.test';
import { runChaosSession1dTestSuite } from './chaosSession1d.test';
import { runChaosSession1dHf1TestSuite } from './chaosSession1dHf1.test';
import { runChaosSession1dHf2TestSuite } from './chaosSession1dHf2.test';
import { runChaosSession1dHf3TestSuite } from './chaosSession1dHf3.test';
import { runCanonicalCustomTaskTests } from './canonicalCustomTask.test';
import { runFamilyLoadErrorTestSuite } from './familyLoadError.test';
import { runSecurityRecoveryRulesTestSuite } from './securityRecoveryRules.test';
import { runRoutineDecouplingR2DTestSuite } from './routineDecouplingR2D.test';
import { runChaosSession1dHf4TestSuite } from './chaosSession1dHf4.test';
import { runChaosSession1dHf4R3TestSuite } from './chaosSession1dHf4R3.test';
import { runChaosSession1dHf5TestSuite } from './chaosSession1dHf5.test';
import { runStabilizationCloseout1aTestSuite } from './stabilizationCloseout1a.test';
import { runDomesticSupport1aTestSuite } from './domesticSupport1a.test';
import { runDomesticSupport1bTestSuite } from './domesticSupport1b.test';
import { runDomesticSupport1bHf1TestSuite } from './domesticSupport1bHf1.test';
import { runDomesticSupport1cTestSuite } from './domesticSupport1c.test';
import { runDomesticSupport1cHf1Tests } from './domesticSupport1cHf1.test';
import { runDomesticSupport1cHf2Tests } from './domesticSupport1cHf2.test';
import { runDomesticSupport1cHf3Tests } from './domesticSupport1cHf3.test';
import { runDomesticSupport1cHf4Tests } from './domesticSupport1cHf4.test';
import { runDomesticSupport1cHf5Tests } from './domesticSupport1cHf5.test';
import { runRoutineContinuityHf1Tests } from './routineContinuityHf1.test';
import { runRoutineContinuityHf2Tests } from './routineContinuityHf2.test';
import { runRoutineContinuityHf3Tests } from './routineContinuityHf3.test';
import { runExecutionTargetMotorTests } from './executionTargetMotor.test';
import { runNotifications1a1Tests } from './notifications1a1.test';
import { runNotifications1a2Tests } from './notifications1a2.test';
import { runNotifications1a2Hf1Tests } from './notifications1a2Hf1.test';
import { runNotifications1a3Tests } from './notifications1a3.test';
import { runNotifications1b1Tests } from './notifications1b1.test';
import { runNotifications1b1Hf1Tests } from './notifications1b1Hf1.test';
import { runNotifications1b2Tests } from './notifications1b2.test';
import { runNotifications1b2Hf1Tests } from './notifications1b2Hf1.test';
import { runNotifications1cHf21Tests } from './notifications1cHf21.test';
import { runAssignmentVisualIdentityHf2Tests } from './assignmentVisualIdentityHf2.test';
import { runFrequencyPhaseATestSuite } from './frequencyHydrationPhaseA.test';
import { runRoomPresetPhaseBTestSuite } from './roomPresetPhaseB.test';
import { runUnifiedAddRoomFlowTestSuite } from './unifiedAddRoomFlow.test';
import { runMultiRoomPhaseB51TestSuite } from './routineMultiRoomPhaseB51.test';
import { runTaskCatalogMultiRoomPhaseB52TestSuite } from './taskCatalogMultiRoomPhaseB52.test';
import { runTaskCatalogMultiRoomPhaseB53TestSuite } from './taskCatalogMultiRoomPhaseB53.test';
import { runTaskCatalogMultiRoomInteractiveTests } from './taskCatalogMultiRoomInteractiveB53Hf1.test';
import { runTaskCatalogMultiRoomLayoutHF2Tests } from './taskCatalogMultiRoomLayoutB53Hf2.test';
import { runTaskMultiRoomDedicatedViewB54TestSuite } from './taskMultiRoomDedicatedViewB54.test';
import { runTaskMultiRoomInheritanceB54Hf1TestSuite } from './taskMultiRoomInheritanceB54Hf1.test';
import { runTaskMultiRoomReapplyB54Hf2TestSuite } from './taskMultiRoomReapplyB54Hf2.test';
import { runTaskMultiRoomBlocksABHf1TestSuite } from './taskMultiRoomBlocksABHf1.test';
import { runTaskMultiRoomReactivationBlocoCHf1Tests } from './taskMultiRoomReactivationBlocoCHf1.test';
import { runTaskMultiRoomContractsBlocoDATests } from './taskMultiRoomContractsBlocoDA.test';
import { runTaskMultiRoomTransactionalBlocoDB1Tests } from './taskMultiRoomTransactionalBlocoDB1.test';
import { runTaskMultiRoomEmulatorBlocoDB2Tests } from './taskMultiRoomEmulatorBlocoDB2.test';
import { runTaskMultiRoomControlledIntegrationB2BTests } from './taskMultiRoomControlledIntegrationB2B.test';
import { runTaskMultiRoomGateSecurityCoexistenceB2CTests } from './taskMultiRoomGateSecurityCoexistenceB2C.test';
import { runPrePilotProductionRulesParityG1Tests } from './prePilotProductionRulesParityG1.test';
import { runPrePilotAuthenticatedFunctionsG2Tests } from './prePilotAuthenticatedFunctionsG2.test';
import { runPrePilotConcurrencyRevocationG2Hf1Tests } from './prePilotConcurrencyRevocationG2Hf1.test';
import { runPrePilotRemoteAuditG3AEmulatorTests } from './prePilotRemoteAuditG3A.test';
import { runMvpPilotAdjustmentsTests } from './mvpPilotAdjustments.test';
import { runTaskReminderProtectedTimesTests } from '../../functions/src/tests/taskReminderProtectedTimes.test';

console.log('================================================================');
console.log('CASA JUNTO — SUÍTE INTEGRADA COMPLETA DE REGRESSÃO');
console.log('================================================================\n');

let totalTests = 0;
let totalPassed = 0;
let totalFailed = 0;
let totalBlocked = 0;

// 1. Task Catalog
console.log('--- GRUPO 1: TASK CATALOG (10 TESTES) ---');
const catalogResults = runTaskCatalogTestSuite();
for (const r of catalogResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Catálogo T${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Catálogo T${r.id}: ${r.name}`);
  }
}

// 2. Admin Dashboard
console.log('\n--- GRUPO 2: ADMIN DASHBOARD (12 TESTES) ---');
const dashboardResults = runAdminDashboardTestSuite();
for (const r of dashboardResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Dashboard T${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Dashboard T${r.id}: ${r.name}`);
  }
}

// 3. Motor 2.0 Regression
console.log('\n--- GRUPO 3: MOTOR 2.0 REGRESSION (3 CENÁRIOS) ---');
const motorResults = runAllScenariosRegression();
for (const r of motorResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Motor 2.0 ${r.scenarioId}: ${r.scenarioName} (Fairness: ${r.fairnessIndex}%)`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Motor 2.0 ${r.scenarioId}: ${r.scenarioName}`);
  }
}

// 4. Concurrency / Idempotency
console.log('\n--- GRUPO 4: CONCURRENCY & IDEMPOTENCY (4 TESTES) ---');
const concurrencyResults = runConcurrencyTestSuite();
for (const r of concurrencyResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Concurrency T${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Concurrency T${r.id}: ${r.name}`);
  }
}

// 5. Admin Management
console.log('\n--- GRUPO 5: ADMIN MANAGEMENT (11 TESTES) ---');
const adminMgmtResults = runAdminManagementTestSuite();
for (const r of adminMgmtResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Admin Mgmt ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Admin Mgmt ${r.id}: ${r.name}`);
  }
}

// 6. Admin Invariant
console.log('\n--- GRUPO 6: ADMIN INVARIANT (17 TESTES) ---');
const adminInvariantResults = runAdminInvariantTestSuite();
for (const r of adminInvariantResults.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Invariant ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Invariant ${r.id}: ${r.name}`);
  }
}

// 7. Bootstrap Rules
console.log('\n--- GRUPO 7: BOOTSTRAP RULES (6 TESTES) ---');
const bootstrapResults = runBootstrapRulesTestSuite();
for (const r of bootstrapResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Bootstrap ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Bootstrap ${r.id}: ${r.name}`);
  }
}

// 8. Authentication, Family Entry & Real Family Onboarding
console.log('\n--- GRUPO 8: AUTHENTICATION, FAMILY ENTRY & ONBOARDING (21 TESTES) ---');
const authPassed = runAuthAndFamilyEntryTests();
// AF01 to AF21
const afTestCount = 21;
totalTests += afTestCount;
if (authPassed) {
  totalPassed += afTestCount;
} else {
  totalFailed += afTestCount;
}

// 9. Member Profile 1.0A
console.log('\n--- GRUPO 9: MEMBER PROFILE 1.0A (8 TESTES) ---');
const profileResults = runMemberProfileTestSuite();
for (const r of profileResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Perfil ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Perfil ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 10. Availability & Protected Times 1.0A
console.log('\n--- GRUPO 10: AVAILABILITY & PROTECTED TIMES 1.0A (10 TESTES) ---');
const availabilityResults = runAvailabilityTestSuite();
for (const r of availabilityResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Agenda ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Agenda ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 11. Distribution Engine Integration 1.0B
console.log('\n--- GRUPO 11: DISTRIBUTION ENGINE INTEGRATION 1.0B (12 TESTES) ---');
const distributionResults = runDistributionIntegrationTestSuite();
for (const r of distributionResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Distribuição ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Distribuição ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 12. Room / Environment Management 1.0
console.log('\n--- GRUPO 12: ROOM / ENVIRONMENT MANAGEMENT 1.0 (18 TESTES) ---');
const roomResults = runRoomManagementTestSuite();
for (const r of roomResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Ambientes ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Ambientes ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 13. Core Journey 1.0A (6 TESTES: CJ21 - CJ26)
console.log('\n--- GRUPO 13: CORE JOURNEY 1.0A (6 TESTES: CJ21 - CJ26) ---');
const coreJourneyResults = runCoreJourneyTestSuite();
for (const r of coreJourneyResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Core Journey ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Core Journey ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 14. PH-1 Completion Authorization & Proactivity (22 TESTES: AUTH01 - AUTH22)
console.log('\n--- GRUPO 14: PH-1 COMPLETION AUTHORIZATION & PROACTIVITY (22 TESTES: AUTH01 - AUTH22) ---');
const authResults = runCompletionAuthTestSuite();
for (const r of authResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Autorização ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Autorização ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 15. Routine Continuity 1.0 (42 TESTES: RC01 - RC42)
console.log('\n--- GRUPO 15: ROUTINE CONTINUITY 1.0 (42 TESTES: RC01 - RC42) ---');
const routineResults = runRoutineContinuityTestSuite();
for (const r of routineResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Rotina Contínua ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Rotina Contínua ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 16. TodayView Date Scope Hotfix PV2-HF1 (17 TESTES: TV01 - TV17)
console.log('\n--- GRUPO 16: TODAYVIEW DATE SCOPE HOTFIX (17 TESTES: TV01 - TV17) ---');
const todayViewResults = runTodayViewScopeTestSuite();
for (const r of todayViewResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] TodayView ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] TodayView ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 17. Task Catalog Batch UI (16 TESTES: TC-B01 - TC-B16)
console.log('\n--- GRUPO 17: TASK CATALOG BATCH UI (16 TESTES: TC-B01 - TC-B16) ---');
const batchUIResults = await runTaskCatalogBatchTests();
totalTests += batchUIResults.passed + batchUIResults.failed;
totalPassed += batchUIResults.passed;
totalFailed += batchUIResults.failed;

// 18. Mobile-1B: Core Navigation & Responsive Shell (18 TESTES: MB01 - MB18)
console.log('\n--- GRUPO 18: MOBILE-1B RESPONSIVE SHELL (18 TESTES: MB01 - MB18) ---');
const shellResults = runResponsiveShellTestSuite();
for (const r of shellResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Responsive Shell ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Responsive Shell ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 19. Mobile-1C: Today Mobile Hardening (24 TESTES: MC01 - MC24)
console.log('\n--- GRUPO 19: MOBILE-1C TODAY MOBILE HARDENING (24 TESTES: MC01 - MC24) ---');
const mobileResults = runTodayMobileHardeningTestSuite();
for (const r of mobileResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Mobile-1C ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Mobile-1C ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 20. HOTFIX-FUNC-1: Manual Assignment + Rebalance Save (14 TESTES: HF01 - HF14)
console.log('\n--- GRUPO 20: HOTFIX-FUNC-1 MANUAL ASSIGNMENT & REBALANCE SAVE (14 TESTES: HF01 - HF14) ---');
const hotfixResults = await runHotfixFunc1TestSuite();
for (const r of hotfixResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Hotfix-1 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Hotfix-1 ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 21. HOTFIX-FUNC-1A: Firestore Undefined Payload (10 TESTES: HR01 - HR10)
console.log('\n--- GRUPO 21: HOTFIX-FUNC-1A FIRESTORE UNDEFINED PAYLOAD (10 TESTES: HR01 - HR10) ---');
const hotfix1aResults = await runHotfixFunc1aTestSuite();
for (const r of hotfix1aResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Hotfix-1A ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Hotfix-1A ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 22. STABILIZATION-1A: Task Editing & Deactivation Persistence (10 TESTES: S1A-01 - S1A-10)
const stab1aResults = await runStabilization1aTests();
totalTests += (stab1aResults.passed + stab1aResults.failed);
totalPassed += stab1aResults.passed;
totalFailed += stab1aResults.failed;

// 23. STABILIZATION-1B: Member Deactivation Consistency (12 TESTES: MD01 - MD12)
const stab1bResults = await runStabilization1bTests();
totalTests += (stab1bResults.passed + stab1bResults.failed);
totalPassed += stab1bResults.passed;
totalFailed += stab1bResults.failed;

// 24. UX-CATALOG-1: Task Catalog Redesign UX (14 TESTES: UXC01 - UXC14)
console.log('\n--- GRUPO 24: UX-CATALOG-1 TASK CATALOG REDESIGN (14 TESTES: UXC01 - UXC14) ---');
const uxcResults = await runTaskCatalogRedesignUXTests();
for (const r of uxcResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] UX-Catalog ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] UX-Catalog ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 25. STABILIZATION-1C: Disabled Routine Leakage into Today (13 TESTES: DL01 - DL12)
const stab1cResults = await runStabilization1cTests();
totalTests += (stab1cResults.passed + stab1cResults.failed);
totalPassed += stab1cResults.passed;
totalFailed += stab1cResults.failed;

// 26. UX-TASK-EDIT-1: Remove Internal Technical Language From Edit Task Modal (8 TESTES: ET01 - ET08)
console.log('\n--- GRUPO 26: UX-TASK-EDIT-1 (EDIT TASK MODAL COPY REFINEMENT - ET01-ET08) ---');
const editModalResults = await runEditTaskModalUXTests();
for (const r of editModalResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] EditModal ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] EditModal ${r.id}: ${r.name} - Esperado: ${r.expected} | Obtido: ${r.actual}`);
  }
}

// 27. HOTFIX-DUP-1: Canonical Occurrence Duplication Prevention (15 TESTES: DU01 - DU15)
const hotfixDupResults = await runHotfixDup1Tests();
totalTests += (hotfixDupResults.passed + hotfixDupResults.failed);
totalPassed += hotfixDupResults.passed;
totalFailed += hotfixDupResults.failed;

// 28. DATA-REPAIR-DUP-1: Existing Duplicate FamilyTask Consolidation & PO Decision (15 TESTES: DR01 - DR15)
console.log('\n--- GRUPO 28: DATA-REPAIR-DUP-1 (DATA REPAIR CONSOLIDATION - DR01-DR15) ---');
const dataRepairResults = await runDataRepairDup1TestSuite();
for (const r of dataRepairResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] DataRepair ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] DataRepair ${r.id}: ${r.name} - ${r.message}`);
  }
}

// 29. HOTFIX-METRIC-1: Today Progress - Date Scope & Operational Data Integrity (15 TESTES: HM01 - HM15)
console.log('\n--- GRUPO 29: HOTFIX-METRIC-1 (TODAY PROGRESS - HM01-HM15) ---');
const metricResults = runTodayProgressMetricTestSuite();
for (const r of metricResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Metric ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Metric ${r.id}: ${r.name} - ${r.actual}`);
  }
}

// 30. FAMILY-JOIN-1 / 1B / 1D / 1F / 1G / 1I: Existing Family Join, Reuse Hotfix & Optional Member Fields (80 TESTES: FJ01 - FJ80)
console.log('\n--- GRUPO 30: FAMILY-JOIN-1 / 1D / 1F / 1G / 1I (CANONICAL INVITE, ATOMIC ACCEPT & RULES HOTFIX - FJ01-FJ80) ---');
const joinResults = runFamilyJoinTestSuite();
for (const r of joinResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] FamilyJoin ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] FamilyJoin ${r.id}: ${r.name} - ${r.message || ''}`);
  }
}

// 31. MEMBER-RBAC-1: Member Role-Based Access Control & Defense in Depth (RB01 - RB36)
console.log('\n--- GRUPO 31: MEMBER-RBAC-1 (AUTHORIZATION & DEFENSE IN DEPTH - RB01-RB36) ---');
const rbacResults = runMemberRbac1TestSuite();
for (const r of rbacResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] MemberRBAC ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] MemberRBAC ${r.id}: ${r.name} - ${r.actual}`);
  }
}

// 32. UX-INVITE-1: Invite Code Lifecycle — Regenerate Invite Code (15 TESTES: UXI01 - UXI15)
console.log('\n--- GRUPO 32: UX-INVITE-1 (INVITE CODE LIFECYCLE & REGENERATION - UXI01-UXI15) ---');
const uxiResults = runInviteLifecycleUXTestSuite();
for (const r of uxiResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] InviteLifecycle ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] InviteLifecycle ${r.id}: ${r.name} - ${r.message || ''}`);
  }
}

// 33. CHAOS-1A: Modo Caos — Domain, Persistence & Security Foundation (30 TESTES: CHA01 - CHA30)
console.log('\n--- GRUPO 33: CHAOS-1A (MODO CAOS DOMAIN, CONCURRENCY LOCK & SECURITY - CHA01-CHA30) ---');
const chaosResults = runChaosSession1aTestSuite();
for (const r of chaosResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1A ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1A ${r.id}: ${r.name} - ${r.actual || r.message || ''}`);
  }
}

// 34. CHAOS-1B: Modo Caos — Task Integration + Motor 2.0 + PH-1 (43 TESTES: CHB01 - CHB43)
console.log('\n--- GRUPO 34: CHAOS-1B (MODO CAOS TASK INTEGRATION, MOTOR 2.0 & PH-1 - CHB01-CHB43) ---');
const chaos1bResults = await runChaosSession1bTestSuite();
for (const r of chaos1bResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1B ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1B ${r.id}: ${r.name} - ${r.actual || r.message || ''}`);
  }
}

// 35. CHAOS-1C: Modo Caos — Bonus + Closure + Time Extension + Historical Snapshot (50 TESTES: CHC01 - CHC50)
console.log('\n--- GRUPO 35: CHAOS-1C (MODO CAOS BONUS, CLOSURE, EXTENSION & SNAPSHOT - CHC01-CHC50) ---');
const chaos1cResults = await runChaosSession1cTestSuite();
for (const r of chaos1cResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1C ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1C ${r.id}: ${r.name} - ${r.actual || r.message || ''}`);
  }
}

// 36. CHAOS-1D: Modo Caos — UX + End-to-End Product Integration (56 TESTES: CHD01 - CHD56)
console.log('\n--- GRUPO 36: CHAOS-1D (MODO CAOS UX + END-TO-END PRODUCT INTEGRATION - CHD01-CHD56) ---');
const chaos1dResults = runChaosSession1dTestSuite();
for (const r of chaos1dResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1D ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1D ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 37. CHAOS-1D-HF1: Manual QA Hotfix — Start Failure + Batch Task Selection + Strategy Clarity (15 TESTES: HF1-01 - HF1-15)
console.log('\n--- GRUPO 37: CHAOS-1D-HF1 (MANUAL QA HOTFIX — HF1-01-HF1-15) ---');
const chaos1dHf1Results = await runChaosSession1dHf1TestSuite();
for (const r of chaos1dHf1Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1D-HF1 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1D-HF1 ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 38. CHAOS-1D-HF2: Manual QA Hotfix — Member Open_Pool Self-Claim + Realtime Propagation (16 TESTES: HF2-01 - HF2-16)
console.log('\n--- GRUPO 38: CHAOS-1D-HF2 (MEMBER OPEN_POOL SELF-CLAIM + REALTIME PROPAGATION - HF2-01-HF2-16) ---');
const chaos1dHf2Results = await runChaosSession1dHf2TestSuite();
for (const r of chaos1dHf2Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1D-HF2 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1D-HF2 ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 39. CHAOS-1D-HF3: Manual QA Hotfix — Completed Task Eligibility + Assisted 100% Closure (28 TESTES: HF3-01 - HF3-28)
console.log('\n--- GRUPO 39: CHAOS-1D-HF3 (COMPLETED TASK ELIGIBILITY + ASSISTED 100% CLOSURE - HF3-01-HF3-28) ---');
const chaos1dHf3Results = await runChaosSession1dHf3TestSuite();
for (const r of chaos1dHf3Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1D-HF3 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1D-HF3 ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 40. HOTFIX-TASK-CREATE-1: Canonical Custom Family Task Creation & Data Repair (30 TESTES: TC01 - TC30)
console.log('\n--- GRUPO 40: HOTFIX-TASK-CREATE-1 (CANONICAL CUSTOM FAMILY TASK CREATION & DATA REPAIR - TC01-TC30) ---');
const taskCreateResults = await runCanonicalCustomTaskTests();
for (const r of taskCreateResults.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] TaskCreate: ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] TaskCreate: ${r.testName} - ${r.message || ''}`);
  }
}

// 41. FAMILY-LOAD-ERROR: Quota Limit Exceeded & Technical Error Resilience (7 TESTES: FLE-01 - FLE-07)
console.log('\n--- GRUPO 41: FAMILY-LOAD-ERROR & QUOTA RESILIENCE (7 TESTES: FLE-01 - FLE-07) ---');
const familyLoadErrorResults = runFamilyLoadErrorTestSuite();
for (const r of familyLoadErrorResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] FamilyLoadError ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] FamilyLoadError ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 42. SECURITY-RECOVERY-RULES: Tenant Isolation & Strict RBAC Restoration (12 TESTES: SEC-REC-01 - SEC-REC-12)
console.log('\n--- GRUPO 42: SECURITY RECOVERY RULES (12 TESTES: SEC-REC-01 - SEC-REC-12) ---');
const secRecResults = runSecurityRecoveryRulesTestSuite();
for (const r of secRecResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] SecurityRecovery ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] SecurityRecovery ${r.id}: ${r.name} - ${r.reason || ''}`);
  }
}

// 43. HOTFIX-TASK-CREATE-1-R2D: Routine Generation & Distribution Decoupling (20 TESTES: TC-R2D-01 - TC-R2D-20)
console.log('\n--- GRUPO 43: HOTFIX-TASK-CREATE-1-R2D (ROUTINE DECOUPLING - TC-R2D-01 - TC-R2D-20) ---');
const r2dResults = await runRoutineDecouplingR2DTestSuite();
for (const r of r2dResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] RoutineDecouplingR2D ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] RoutineDecouplingR2D ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 44. CHAOS-1D-HF4: Participant Scoping & 100% Prompt (36 TESTES: CHF4-01 - CHF4-22, CHF4R1-01 - CHF4R1-14)
console.log('\n--- GRUPO 44: CHAOS-1D-HF4 (PARTICIPANT SCOPING & 100% PROMPT - CHF4-01 - CHF4-22) ---');
const hf4Results = await runChaosSession1dHf4TestSuite();
for (const r of hf4Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1D-HF4 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1D-HF4 ${r.id}: ${r.name} - ${r.error || ''} [Expected: ${r.expected || ''}, Actual: ${r.actual || ''}]`);
  }
}

// 45. CHAOS-1D-HF4-R3: Runtime Firestore Serialization Boundary (15 TESTES: R3-01 - R3-15)
console.log('\n--- GRUPO 45: CHAOS-1D-HF4-R3 (RUNTIME FIRESTORE SERIALIZATION BOUNDARY - R3-01 - R3-15) ---');
const hf4r3Results = await runChaosSession1dHf4R3TestSuite();
for (const r of hf4r3Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1D-HF4-R3 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1D-HF4-R3 ${r.id}: ${r.name} - ${r.error || ''} [Expected: ${r.expected || ''}, Actual: ${r.actual || ''}]`);
  }
}

// 46. CHAOS-1D-HF5: Session-Scoped Completion & ONE_TIME Eligibility (24 TESTES: HF5-01 - HF5-24)
console.log('\n--- GRUPO 46: CHAOS-1D-HF5 (SESSION-SCOPED COMPLETION & ONE_TIME ELIGIBILITY - HF5-01 - HF5-24) ---');
const hf5Results = await runChaosSession1dHf5TestSuite();
for (const r of hf5Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Chaos1D-HF5 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Chaos1D-HF5 ${r.id}: ${r.name} - ${r.error || ''} [Expected: ${JSON.stringify(r.expected)}, Actual: ${JSON.stringify(r.actual)}]`);
  }
}

// 47. STABILIZATION-CLOSEOUT-1A: Canonical Assignment Reload & Scoped Completion (18 TESTES: SC1A-01 - SC1A-18)
console.log('\n--- GRUPO 47: STABILIZATION-CLOSEOUT-1A (CANONICAL ASSIGNMENT RELOAD & SCOPED COMPLETION - SC1A-01 - SC1A-18) ---');
const sc1aResults = await runStabilizationCloseout1aTestSuite();
for (const r of sc1aResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] Stabilization1A ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] Stabilization1A ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 48. DOMESTIC-SUPPORT-1A: Domain + Persistence Foundation for Ajuda Externa / Diarista (25 TESTES: DS1A-01 - DS1A-25)
console.log('\n--- GRUPO 48: DOMESTIC-SUPPORT-1A (DOMAIN & PERSISTENCE FOUNDATION - DS1A-01 - DS1A-25) ---');
const ds1aResults = await runDomesticSupport1aTestSuite();
for (const r of ds1aResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] DomesticSupport1A ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] DomesticSupport1A ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 49. DOMESTIC-SUPPORT-1B: Gestão da Ajuda Externa — ADMIN UX (25 TESTES: DS1B-01 - DS1B-25)
console.log('\n--- GRUPO 49: DOMESTIC-SUPPORT-1B (GESTÃO DA AJUDA EXTERNA - ADMIN UX - DS1B-01 - DS1B-25) ---');
const ds1bResults = await runDomesticSupport1bTestSuite();
for (const r of ds1bResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] DomesticSupport1B ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] DomesticSupport1B ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 50. DOMESTIC-SUPPORT-1B-HF1: Mensagens amigáveis de validação de horário (10 TESTES: DS1B-HF1-01 - DS1B-HF1-10)
console.log('\n--- GRUPO 50: DOMESTIC-SUPPORT-1B-HF1 (MENSAGENS AMIGÁVEIS DE VALIDAÇÃO DE HORÁRIO - DS1B-HF1-01 - DS1B-HF1-10) ---');
const ds1bHf1Results = await runDomesticSupport1bHf1TestSuite();
for (const r of ds1bHf1Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] DomesticSupport1B-HF1 ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] DomesticSupport1B-HF1 ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 51. DOMESTIC-SUPPORT-1C: Classificação das Rotinas — Quem normalmente executa? (25 TESTES: DS1C-01 - DS1C-25)
console.log('\n--- GRUPO 51: DOMESTIC-SUPPORT-1C (CLASSIFICAÇÃO DAS ROTINAS - ADMIN UX - DS1C-01 - DS1C-25) ---');
const ds1cResults = await runDomesticSupport1cTestSuite();
for (const r of ds1cResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] DomesticSupport1C ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] DomesticSupport1C ${r.id}: ${r.name} - ${r.error || ''}`);
  }
}

// 52. DOMESTIC-SUPPORT-1C-HF1: Routine Visibility Regression + Execution Target Visibility (18 TESTES: DS1C-HF1-01 - DS1C-HF1-18)
console.log('\n--- GRUPO 52: DOMESTIC-SUPPORT-1C-HF1 (ROUTINE VISIBILITY REGRESSION + EXECUTION TARGET VISIBILITY - DS1C-HF1-01 - DS1C-HF1-18) ---');
const ds1cHf1Results = await runDomesticSupport1cHf1Tests();
for (const r of ds1cHf1Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 53. DOMESTIC-SUPPORT-1C-HF2: Visibilidade Catálogo x Rotina + Badge de ExecutionTarget (10 TESTES: DS1C-HF2-01 - DS1C-HF2-10)
console.log('\n--- GRUPO 53: DOMESTIC-SUPPORT-1C-HF2 (VISIBILIDADE CATÁLOGO X ROTINA + EXECUTION TARGET NO CATÁLOGO - DS1C-HF2-01 - DS1C-HF2-10) ---');
const ds1cHf2Results = await runDomesticSupport1cHf2Tests();
for (const r of ds1cHf2Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 54. DOMESTIC-SUPPORT-1C-HF3: RoutineView Atualização Real + Correção Visual do CTA (10 TESTES: DS1C-HF3-01 - DS1C-HF3-10)
console.log('\n--- GRUPO 54: DOMESTIC-SUPPORT-1C-HF3 (ROUTINEVIEW ATUALIZAÇÃO REAL + CORREÇÃO VISUAL CTA - DS1C-HF3-01 - DS1C-HF3-10) ---');
const ds1cHf3Results = await runDomesticSupport1cHf3Tests();
for (const r of ds1cHf3Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 55. DOMESTIC-SUPPORT-1C-HF4: RoutineView Encontrabilidade, Busca Acentuada, Ordenação e Persistência (14 TESTES: DS1C-HF4-01 - DS1C-HF4-14)
console.log('\n--- GRUPO 55: DOMESTIC-SUPPORT-1C-HF4 (ROUTINEVIEW ENCONTRABILIDADE, BUSCA, ORDENAÇÃO E PERSISTÊNCIA - DS1C-HF4-01 - DS1C-HF4-14) ---');
const ds1cHf4Results = await runDomesticSupport1cHf4Tests();
for (const r of ds1cHf4Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 56. ROUTINE-CONTINUITY-HF1: Gerar ocorrências faltantes após criação/alteração de rotina (10 TESTES: RC-HF1-01 - RC-HF1-10)
console.log('\n--- GRUPO 56: ROUTINE-CONTINUITY-HF1 (GERAR OCORRÊNCIAS FALTANTES APÓS CRIAÇÃO/ALTERAÇÃO DE ROTINA - RC-HF1-01 - RC-HF1-10) ---');
const rcHf1Results = await runRoutineContinuityHf1Tests();
for (const r of rcHf1Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 57. DOMESTIC-SUPPORT-1C-HF5: Corrigir identidade canônica das ocorrências + classificação no fluxo em lote (17 TESTES: DS1C-HF5-01 - DS1C-HF5-17)
console.log('\n--- GRUPO 57: DOMESTIC-SUPPORT-1C-HF5 (CANONICAL OCCURRENCE IDENTITY & BATCH CLASSIFICATION - DS1C-HF5-01 - DS1C-HF5-17) ---');
const ds1cHf5Results = await runDomesticSupport1cHf5Tests();
for (const r of ds1cHf5Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 58. ROUTINE-CONTINUITY-HF2: Unificar identidade canônica de ocorrência e eliminar pipeline paralelo de batchAddRoutines (15 TESTES: RC-HF2-01 - RC-HF2-15)
console.log('\n--- GRUPO 58: ROUTINE-CONTINUITY-HF2 (UNIFICAR IDENTIDADE CANÔNICA DE OCORRÊNCIA E ELIMINAR PIPELINE PARALELO - RC-HF2-01 - RC-HF2-15) ---');
const rcHf2Results = await runRoutineContinuityHf2Tests();
for (const r of rcHf2Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 59. ROUTINE-CONTINUITY-HF3: Reconciliação canônica e restauração de ocorrências CANCELLED válidas (12 TESTES: RC-HF3-01 - RC-HF3-12)
console.log('\n--- GRUPO 59: ROUTINE-CONTINUITY-HF3 (RECONCILIAÇÃO CANÔNICA E RESTAURAÇÃO DE CANCELLED VÁLIDAS - RC-HF3-01 - RC-HF3-12) ---');
const rcHf3Results = await runRoutineContinuityHf3Tests();
for (const r of rcHf3Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 60. EXECUTION-TARGET-MOTOR: Regras canônicas de HOUSEHOLD, EXTERNAL_SUPPORT e FLEXIBLE perante Motor 2.0 (6 TESTES: ETM-01 - ETM-06)
console.log('\n--- GRUPO 60: EXECUTION-TARGET-MOTOR (DISTRIBUIÇÃO POR EXECUTION TARGET - ETM-01 - ETM-06) ---');
const etmResults = await runExecutionTargetMotorTests();
for (const r of etmResults.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 61. NOTIFICATIONS-1A.1: FCM Foundation / Device Registration Infrastructure (8 TESTES: N1A1-01 - N1A1-08)
console.log('\n--- GRUPO 61: NOTIFICATIONS-1A.1 (FCM FOUNDATION / DEVICE REGISTRATION - N1A1-01 - N1A1-08) ---');
const n1a1Results = await runNotifications1a1Tests();
for (const r of n1a1Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 62. NOTIFICATIONS-1A.2: Push Permission + Device Activation UX (12 TESTES: N1A2-01 - N1A2-12)
console.log('\n--- GRUPO 62: NOTIFICATIONS-1A.2 (PUSH PERMISSION + DEVICE ACTIVATION UX - N1A2-01 - N1A2-12) ---');
const n1a2Results = await runNotifications1a2Tests();
for (const r of n1a2Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 63. NOTIFICATIONS-1A.2-HF1: Safe Push Logout (8 TESTES: HF1-01 - HF1-08)
console.log('\n--- GRUPO 63: NOTIFICATIONS-1A.2-HF1 (SAFE PUSH LOGOUT - HF1-01 - HF1-08) ---');
const hf1Results = await runNotifications1a2Hf1Tests();
for (const r of hf1Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 64. NOTIFICATIONS-1A.3: Minimal PWA / iOS Home Screen Readiness (12 TESTES: N1A3-01 - N1A3-12)
console.log('\n--- GRUPO 64: NOTIFICATIONS-1A.3 (MINIMAL PWA / IOS HOME SCREEN READINESS - N1A3-01 - N1A3-12) ---');
const n1a3Results = await runNotifications1a3Tests();
for (const r of n1a3Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 65. NOTIFICATIONS-1B.1: Backend FCM Foundation (12 TESTES: N1B1-01 - N1B1-12)
console.log('\n--- GRUPO 65: NOTIFICATIONS-1B.1 (BACKEND FCM FOUNDATION - N1B1-01 - N1B1-12) ---');
const n1b1Results = await runNotifications1b1Tests();
for (const r of n1b1Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 66. NOTIFICATIONS-1B.1-HF1: Safe Invalid Token Classification (10 TESTES: HF1-01 - HF1-10)
console.log('\n--- GRUPO 66: NOTIFICATIONS-1B.1-HF1 (SAFE INVALID TOKEN CLASSIFICATION - HF1-01 - HF1-10) ---');
const n1b1Hf1Results = await runNotifications1b1Hf1Tests();
for (const r of n1b1Hf1Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 67. NOTIFICATIONS-1B.2: Reminder Candidate Resolution + Scheduler + Idempotency (25 TESTES: N1B2-01 - N1B2-25)
console.log('\n--- GRUPO 67: NOTIFICATIONS-1B.2 (REMINDER CANDIDATE RESOLUTION + SCHEDULER + IDEMPOTENCY - N1B2-01 - N1B2-25) ---');
const n1b2Results = await runNotifications1b2Tests();
for (const r of n1b2Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 68. NOTIFICATIONS-1B.2-HF1: Delivery Finalization Safety + Clock Consistency (17 TESTES: HF1-01 - HF1-17)
console.log('\n--- GRUPO 68: NOTIFICATIONS-1B.2-HF1 (DELIVERY FINALIZATION SAFETY + CLOCK CONSISTENCY - HF1-01 - HF1-17) ---');
const n1b2Hf1Results = await runNotifications1b2Hf1Tests();
for (const r of n1b2Hf1Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 69. NOTIFICATIONS-1C-HF2.1: Safe Notification Click Navigation (15 TESTES: HF21-01 - HF21-15)
console.log('\n--- GRUPO 69: NOTIFICATIONS-1C-HF2.1 (SAFE NOTIFICATION CLICK NAVIGATION - HF21-01 - HF21-15) ---');
const n1cHf21Results = await runNotifications1cHf21Tests();
for (const r of n1cHf21Results.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

// 70. CASA JUNTO — HF2: IDENTIFICAÇÃO VISUAL DE ATRIBUIÇÃO (15 TESTES: AVI-01 - AVI-15)
console.log('\n--- GRUPO 70: HF2: IDENTIFICAÇÃO VISUAL DE ATRIBUIÇÃO (AVI-01 - AVI-15) ---');
const aviResults = runAssignmentVisualIdentityHf2Tests();
for (const r of aviResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.actual}`);
  }
}

// 71. CASA JUNTO — FASE A: CORREÇÃO DE FREQUÊNCIAS (9 TESTES: FREQ-01 - FREQ-09)
console.log('\n--- GRUPO 71: FASE A: CORREÇÃO DE FREQUÊNCIAS (FREQ-01 - FREQ-09) ---');
const freqResults = await runFrequencyPhaseATestSuite();
for (const r of freqResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 72. CASA JUNTO — FASE B: PRESET 15 AMBIENTES E ASSOCIAÇÃO SEGURA (16 TESTES: PRST-01 - PRST-16)
console.log('\n--- GRUPO 72: FASE B: PRESET 15 AMBIENTES E ASSOCIAÇÃO SEGURA (PRST-01 - PRST-16) ---');
const presetResults = runRoomPresetPhaseBTestSuite();
for (const r of presetResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 73. CASA JUNTO — FASE B: UNIFICAÇÃO DO FLUXO DE ADICIONAR AMBIENTE (15 TESTES: UFA-01 - UFA-15)
console.log('\n--- GRUPO 73: FASE B: UNIFICAÇÃO DO FLUXO DE ADICIONAR AMBIENTE (UFA-01 - UFA-15) ---');
const ufaResults = runUnifiedAddRoomFlowTestSuite();
for (const r of ufaResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 74. CASA JUNTO — FASE B.5.1: UNICIDADE POR AMBIENTE E INTEGRIDADE DAS ROTINAS (15 TESTES: MR01 - MR15)
console.log('\n--- GRUPO 74: FASE B.5.1: UNICIDADE POR AMBIENTE E INTEGRIDADE DAS ROTINAS (MR01 - MR15) ---');
const mrResults = await runMultiRoomPhaseB51TestSuite();
for (const r of mrResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 75. CASA JUNTO — FASE B.5.2 & HOTFIXES HF1/HF2: CATÁLOGO MULTIAMBIENTE E SÍMBOLO + LIMPO (23 TESTES: CMR-01 - CMR-23)
console.log('\n--- GRUPO 75: FASE B.5.2 & HOTFIXES HF1/HF2: CATÁLOGO MULTIAMBIENTE E SÍMBOLO + LIMPO (CMR-01 - CMR-23) ---');
const cmrResults = runTaskCatalogMultiRoomPhaseB52TestSuite();
for (const r of cmrResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 76. CASA JUNTO — FASE B.5.3: SELEÇÃO MULTIAMBIENTE EM LOTE (20 TESTES: B53-01 - B53-20)
console.log('\n--- GRUPO 76: FASE B.5.3: SELEÇÃO MULTIAMBIENTE EM LOTE (B53-01 - B53-20) ---');
const b53Results = runTaskCatalogMultiRoomPhaseB53TestSuite();
for (const r of b53Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 77. CASA JUNTO — FASE B.5.3-HF1: TESTES DE INTERAÇÃO REAL MULTIAMBIENTE (10 TESTES: HF1-01 - HF1-10)
console.log('\n--- GRUPO 77: FASE B.5.3-HF1: TESTES DE INTERAÇÃO REAL MULTIAMBIENTE (HF1-01 - HF1-10) ---');
const hf1InteractiveResults = runTaskCatalogMultiRoomInteractiveTests();
for (const r of hf1InteractiveResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 78. CASA JUNTO — FASE B.5.3-HF2: TESTES DE LAYOUT DE COLUNA ÚNICA MULTIAMBIENTE (10 TESTES: HF2-01 - HF2-10)
console.log('\n--- GRUPO 78: FASE B.5.3-HF2: TESTES DE LAYOUT DE COLUNA ÚNICA MULTIAMBIENTE (HF2-01 - HF2-10) ---');
const hf2LayoutResults = runTaskCatalogMultiRoomLayoutHF2Tests();
for (const r of hf2LayoutResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 79. CASA JUNTO — FASE B.5.4: TELA DEDICADA DE CONFIGURAÇÃO MULTIAMBIENTE (12 TESTES: B54-01 - B54-12)
console.log('\n--- GRUPO 79: FASE B.5.4: TELA DEDICADA DE CONFIGURAÇÃO MULTIAMBIENTE (B54-01 - B54-12) ---');
const b54Results = runTaskMultiRoomDedicatedViewB54TestSuite();
for (const r of b54Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 80. CASA JUNTO — FASE B.5.4-HF1: CONFIGURAÇÃO PADRÃO COM PERSONALIZAÇÃO POR AMBIENTE (12 TESTES: HF1B-01 - HF1B-12)
console.log('\n--- GRUPO 80: FASE B.5.4-HF1: CONFIGURAÇÃO PADRÃO COM PERSONALIZAÇÃO POR AMBIENTE (HF1B-01 - HF1B-12) ---');
const b54Hf1Results = runTaskMultiRoomInheritanceB54Hf1TestSuite();
for (const r of b54Hf1Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 81. CASA JUNTO — FASE B.5.4-HF2: CORRIGIR REAPLICAÇÃO DA CONFIGURAÇÃO COMUM (10 TESTES: HF2B-01 - HF2B-10)
console.log('\n--- GRUPO 81: FASE B.5.4-HF2: CORRIGIR REAPLICAÇÃO DA CONFIGURAÇÃO COMUM (HF2B-01 - HF2B-10) ---');
const b54Hf2Results = runTaskMultiRoomReapplyB54Hf2TestSuite();
for (const r of b54Hf2Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 82. CASA JUNTO — FASE B.5.5-HF1: BLOCOS A (AUD-01, AUD-02) & B (AUD-08) (9 TESTES: B55HF1-AB-01 - B55HF1-AB-09)
console.log('\n--- GRUPO 82: FASE B.5.5-HF1: BLOCOS A & B — REVISÃO FINAL & DURAÇÃO ESTIMADA (B55HF1-AB-01 - B55HF1-AB-09) ---');
const b55Hf1AbResults = await runTaskMultiRoomBlocksABHf1TestSuite();
for (const r of b55Hf1AbResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 83. CASA JUNTO — FASE B.5.5-HF1: BLOCO C (AUD-06) — INTEGRIDADE NA REATIVAÇÃO DE ROTINAS (11 TESTES: B55HF1-C-01 - B55HF1-C-11)
console.log('\n--- GRUPO 83: FASE B.5.5-HF1: BLOCO C — INTEGRIDADE NA REATIVAÇÃO DE ROTINAS (B55HF1-C-01 - B55HF1-C-11) ---');
const b55Hf1CResults = await runTaskMultiRoomReactivationBlocoCHf1Tests();
for (const r of b55Hf1CResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 84. CASA JUNTO — FASE B.5.5-HF1: ETAPA D-A — CONTRATOS E PREPARAÇÃO SEGURA (10 TESTES: B55HF1-DA-01 - B55HF1-DA-10)
console.log('\n--- GRUPO 84: FASE B.5.5-HF1: ETAPA D-A — CONTRATOS E PREPARAÇÃO SEGURA (B55HF1-DA-01 - B55HF1-DA-10) ---');
const b55Hf1DaResults = runTaskMultiRoomContractsBlocoDATests();
for (const r of b55Hf1DaResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 85. CASA JUNTO — FASE B.5.5-HF1: ETAPA D-B1 — INFRAESTRUTURA TRANSACIONAL ISOLADA (14 TESTES: B55HF1-DB1-01 - B55HF1-DB1-14)
console.log('\n--- GRUPO 85: FASE B.5.5-HF1: ETAPA D-B1 — INFRAESTRUTURA TRANSACIONAL ISOLADA (B55HF1-DB1-01 - B55HF1-DB1-14) ---');
const b55Hf1Db1Results = await runTaskMultiRoomTransactionalBlocoDB1Tests();
for (const r of b55Hf1Db1Results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 86. CASA JUNTO — FASE B.5.5-HF1: ETAPA D-B2A — FIREBASE EMULATOR SUITE (16 CENÁRIOS: EMU-01 - EMU-16)
console.log('\n--- GRUPO 86: FASE B.5.5-HF1: ETAPA D-B2A — FIREBASE EMULATOR TEST SUITE (EMU-01 - EMU-16) ---');
const emuSuite = await runTaskMultiRoomEmulatorBlocoDB2Tests();
console.log(`EMULATOR STATUS: ${emuSuite.status}`);
console.log(`EMULATOR DIAGNOSTIC: ${emuSuite.summary}`);
let emuBlockedCount = 0;
for (const s of emuSuite.scenarios) {
  if (s.status === 'PASS') {
    totalTests++;
    totalPassed++;
    console.log(`[✓ PASS] ${s.id}: ${s.name}`);
  } else if (s.status === 'BLOCKED') {
    totalBlocked++;
    console.log(`[⚠ BLOCKED] ${s.id}: ${s.name} - ${s.reason || s.details || ''}`);
  } else {
    totalTests++;
    totalFailed++;
    console.log(`[✗ FAIL] ${s.id}: ${s.name}`);
  }
}
if (emuSuite.status === 'BLOCKED') {
  console.log(`[INFO] 16 testes do emulador registrados como BLOCKED devido à ausência de Java no ambiente local.`);
}

// 87. CASA JUNTO — FASE B.5.5-HF1: ETAPA D-B2B — INTEGRAÇÃO CONTROLADA NO EMULADOR (12 CENÁRIOS: B2B-01 - B2B-12)
console.log('\n--- GRUPO 87: FASE B.5.5-HF1: ETAPA D-B2B — INTEGRAÇÃO CONTROLADA (B2B-01 - B2B-12) ---');
const b2bSuite = await runTaskMultiRoomControlledIntegrationB2BTests();
console.log(`B2B INTEGRATION STATUS: ${b2bSuite.status}`);
console.log(`B2B INTEGRATION DIAGNOSTIC: ${b2bSuite.summary}`);
for (const s of b2bSuite.scenarios) {
  if (s.status === 'PASS') {
    totalTests++;
    totalPassed++;
    console.log(`[✓ PASS] ${s.id}: ${s.name}`);
  } else if (s.status === 'BLOCKED') {
    totalBlocked++;
    console.log(`[⚠ BLOCKED] ${s.id}: ${s.name} - ${s.details || ''}`);
  } else {
    totalTests++;
    totalFailed++;
    console.log(`[✗ FAIL] ${s.id}: ${s.name} - ${s.details || ''}`);
  }
}

// 88. CASA JUNTO — FASE B.5.5-HF1: ETAPA D-B2C — GATE DE SEGURANÇA, COEXISTÊNCIA E RECUPERAÇÃO (52 CENÁRIOS: B2C-01 - B2C-52)
console.log('\n--- GRUPO 88: FASE B.5.5-HF1: ETAPA D-B2C — GATE DE SEGURANÇA, COEXISTÊNCIA E RECUPERAÇÃO (B2C-01 - B2C-52) ---');
const b2cSuite = await runTaskMultiRoomGateSecurityCoexistenceB2CTests();
console.log(`B2C GATE STATUS: ${b2cSuite.status}`);
console.log(`B2C GATE DIAGNOSTIC: ${b2cSuite.summary}`);
for (const s of b2cSuite.scenarios) {
  if (s.status === 'PASS') {
    totalTests++;
    totalPassed++;
    console.log(`[✓ PASS] ${s.id}: ${s.name}`);
  } else if (s.status === 'BLOCKED') {
    totalBlocked++;
    console.log(`[⚠ BLOCKED] ${s.id}: ${s.name} - ${s.details || ''}`);
  } else {
    totalTests++;
    totalFailed++;
    console.log(`[✗ FAIL] ${s.id}: ${s.name} - ${s.details || ''}`);
  }
}

// 89. CASA JUNTO — B.5.5-PRE-PILOT-G1 + G1-HF1: PARIDADE DE SECURITY RULES DE PRODUÇÃO & HARDENING (24 CENÁRIOS: G1-01..G1-16 + G1-HF1-01..G1-HF1-08)
console.log('\n--- GRUPO 89: PRE-PILOT-G1 + G1-HF1 — PARIDADE FIRESTORE.RULES & HARDENING (24 CENÁRIOS) ---');
const g1Suite = await runPrePilotProductionRulesParityG1Tests({ rulesProfile: 'production' });
console.log(`PRE-PILOT G1 STATUS: ${g1Suite.status}`);
console.log(`PRE-PILOT G1 DIAGNOSTIC: ${g1Suite.summary}`);
if (g1Suite.status === 'BLOCKED') {
  totalBlocked += 24;
  console.log('[⚠ BLOCKED] 24 cenários Pre-Pilot G1 + G1-HF1 bloqueados por indisponibilidade do Firebase Emulator.');
}
for (const s of g1Suite.scenarios) {
  if (s.status === 'PASS') {
    totalTests++;
    totalPassed++;
    console.log(`[✓ PASS] ${s.id}: ${s.name}`);
  } else if (s.status === 'BLOCKED') {
    totalBlocked++;
    console.log(`[⚠ BLOCKED] ${s.id}: ${s.name} - ${s.details || ''}`);
  } else {
    totalTests++;
    totalFailed++;
    console.log(`[✗ FAIL] ${s.id}: ${s.name} - ${s.details || ''}`);
  }
}

// 90. CASA JUNTO — B.5.5-PRE-PILOT-G2: INTEGRAÇÃO AUTENTICADA DAS CLOUD FUNCTIONS (22 CENÁRIOS: G2-01..G2-22)
console.log('\n--- GRUPO 90: PRE-PILOT-G2 — INTEGRAÇÃO AUTENTICADA CLOUD FUNCTIONS CALLABLE (22 CENÁRIOS: G2-01..G2-22) ---');
const g2Suite = await runPrePilotAuthenticatedFunctionsG2Tests();
console.log(`PRE-PILOT G2 STATUS: ${g2Suite.status}`);
console.log(`PRE-PILOT G2 DIAGNOSTIC: ${g2Suite.summary}`);
if (g2Suite.status === 'BLOCKED') {
  totalBlocked += 22;
  console.log('[⚠ BLOCKED] 22 cenários Pre-Pilot G2 bloqueados por indisponibilidade dos emuladores Auth/Firestore/Functions.');
}
for (const s of g2Suite.scenarios) {
  if (s.status === 'PASS') {
    totalTests++;
    totalPassed++;
    console.log(`[✓ PASS] ${s.id}: ${s.name}`);
  } else if (s.status === 'BLOCKED') {
    totalBlocked++;
    console.log(`[⚠ BLOCKED] ${s.id}: ${s.name} - ${s.details || ''}`);
  } else {
    totalTests++;
    totalFailed++;
    console.log(`[✗ FAIL] ${s.id}: ${s.name} - ${s.details || ''}`);
  }
}

// 91. CASA JUNTO — B.5.5-PRE-PILOT-G2-HF1: CONCORRÊNCIA NA RECONCILIAÇÃO, REPLAY E REVOGAÇÃO DE TOKENS (13 CENÁRIOS: G2-HF1-01..G2-HF1-13)
console.log('\n--- GRUPO 91: PRE-PILOT-G2-HF1 — CONCORRÊNCIA, REPLAY E REVOGAÇÃO DE TOKENS (13 CENÁRIOS: G2-HF1-01..G2-HF1-13) ---');
const g2Hf1Suite = await runPrePilotConcurrencyRevocationG2Hf1Tests();
console.log(`PRE-PILOT G2-HF1 STATUS: ${g2Hf1Suite.status}`);
console.log(`PRE-PILOT G2-HF1 DIAGNOSTIC: ${g2Hf1Suite.summary}`);
if (g2Hf1Suite.status === 'BLOCKED') {
  totalBlocked += 13;
  console.log('[⚠ BLOCKED] 13 cenários Pre-Pilot G2-HF1 bloqueados por indisponibilidade dos emuladores Auth/Firestore/Functions.');
}
for (const s of g2Hf1Suite.scenarios) {
  if (s.status === 'PASS') {
    totalTests++;
    totalPassed++;
    console.log(`[✓ PASS] ${s.id}: ${s.name}`);
  } else if (s.status === 'BLOCKED') {
    totalBlocked++;
    console.log(`[⚠ BLOCKED] ${s.id}: ${s.name} - ${s.details || ''}`);
  } else {
    totalTests++;
    totalFailed++;
    console.log(`[✗ FAIL] ${s.id}: ${s.name} - ${s.details || ''}`);
  }
}

// 92. CASA JUNTO — B.5.5-PRE-PILOT-G3-A + HF1: AUDITORIA READ-ONLY PAGINADA, LIMITES DE CUSTO & PARIDADE RULES NO EMULATOR (6 CENÁRIOS: G3A-EMU-01..G3A-EMU-06)
console.log('\n--- GRUPO 92: PRE-PILOT-G3-A + HF1 — AUDITORIA READ-ONLY PAGINADA & PARIDADE RULES NO EMULATOR (6 CENÁRIOS) ---');
const g3aSuite = await runPrePilotRemoteAuditG3AEmulatorTests();
console.log(`PRE-PILOT G3-A STATUS: ${g3aSuite.status}`);
console.log(`PRE-PILOT G3-A DIAGNOSTIC: ${g3aSuite.summary}`);
if (g3aSuite.status === 'BLOCKED') {
  totalBlocked += 6;
  console.log('[⚠ BLOCKED] 6 cenários Pre-Pilot G3-A bloqueados por indisponibilidade dos emuladores Auth/Firestore.');
}
for (const s of g3aSuite.scenarios) {
  if (s.status === 'PASS') {
    totalTests++;
    totalPassed++;
    console.log(`[✓ PASS] ${s.id}: ${s.name}`);
  } else if (s.status === 'BLOCKED') {
    totalBlocked++;
    console.log(`[⚠ BLOCKED] ${s.id}: ${s.name} - ${s.details || ''}`);
  } else {
    totalTests++;
    totalFailed++;
    console.log(`[✗ FAIL] ${s.id}: ${s.name} - ${s.details || ''}`);
  }
}

// 93. CASA JUNTO — MVP AJUSTES FINAIS PARA O PILOTO RUA JURITI (9 TESTES: MVP-01..MVP-09)
console.log('\n--- GRUPO 93: MVP AJUSTES FINAIS PARA O PILOTO (9 TESTES: MVP-01..MVP-09) ---');
const mvpPilotResults = await runMvpPilotAdjustmentsTests();
for (const r of mvpPilotResults) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] MVP Pilot ${r.id}: ${r.name}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] MVP Pilot ${r.id}: ${r.name} - ${r.details || ''}`);
  }
}

// 94. CASA JUNTO — TASK REMINDER x HORÁRIOS PROTEGIDOS (10 TESTES: PT-REM-01..PT-REM-10)
console.log('\n--- GRUPO 94: TASK REMINDER SERVICE x HORÁRIOS PROTEGIDOS (10 TESTES: PT-REM-01..PT-REM-10) ---');
const ptRemResults = await runTaskReminderProtectedTimesTests();
for (const r of ptRemResults.results) {
  totalTests++;
  if (r.passed) {
    totalPassed++;
    console.log(`[✓ PASS] ${r.testName}`);
  } else {
    totalFailed++;
    console.log(`[✗ FAIL] ${r.testName} - ${r.message || ''}`);
  }
}

console.log('\n================================================================');
console.log('RESUMO DA SUÍTE INTEGRADA:');
console.log(`TOTAL TESTS:   ${totalTests}`);
console.log(`TOTAL PASS:    ${totalPassed}`);
console.log(`TOTAL FAIL:    ${totalFailed}`);
console.log(`TOTAL BLOCKED: ${totalBlocked}`);
const isSuccess = totalFailed === 0 && totalBlocked === 0;
console.log('STATUS: ' + (isSuccess ? 'TODOS OS TESTES PASSARAM COM SUCESSO!' : 'FALHA / GATE BLOQUEADO'));
console.log('================================================================');

if (!isSuccess) {
  process.exit(1);
} else {
  process.exit(0);
}
