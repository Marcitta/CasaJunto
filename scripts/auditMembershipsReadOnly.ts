/**
 * CLI administrativo estritamente READ-ONLY para avaliação de impacto das Security Rules (B.5.5-PRE-PILOT-G3-A).
 *
 * Uso seguro local (sintético, zero cliente/rede):
 *   npx tsx scripts/auditMembershipsReadOnly.ts --mode=synthetic
 *   npx tsx scripts/auditMembershipsReadOnly.ts --mode=synthetic --simulation=g3a-impact
 *
 * Uso contra Firebase Emulator local (exige FIRESTORE_EMULATOR_HOST local + --project-id + --database-id):
 *   FIRESTORE_EMULATOR_HOST=127.0.0.1:8088 npx tsx scripts/auditMembershipsReadOnly.ts \
 *     --mode=emulator \
 *     --project-id=demo-no-project \
 *     --database-id=ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c
 *
 * Execução remota (--mode=remote) está 100% BLOQUEADA no gate G3-A com REMOTE_EXECUTION_NOT_AUTHORIZED.
 */

import {
  CANONICAL_DATABASE_ID,
  MembershipAuditError,
  MembershipAuditTool,
  parseAndValidateLocalEmulatorHost,
  validateAuditTargetConfig
} from '../functions/src/services/membershipAuditTool';
import {
  EmulatorReadOnlyAuditReader,
  RemoteExecutionNotAuthorizedError,
  RemoteReadOnlyMembershipAuditAdapter,
  SyntheticReadOnlyAuditReader,
  buildG3A12ScenarioImpactFixture,
  runReadOnlySecurityImpactAudit
} from '../functions/src/services/membershipReadOnlyAuditArchitecture';

function parseArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.slice(2).find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}

function parseIntArg(name: string): number | undefined {
  const raw = parseArg(name);
  if (raw === undefined) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed)) {
    throw new MembershipAuditError('INVALID_TARGET_CONFIG', `Parâmetro --${name} deve ser inteiro.`);
  }
  return parsed;
}

function hasFlag(name: string): boolean {
  const exact = `--${name}`;
  const prefix = `--${name}=`;
  return process.argv.slice(2).some(a => a === exact || a.startsWith(prefix));
}

async function main() {
  // Bloqueio imediato de flags simples ou env vars isoladas
  if (
    hasFlag('allow-remote-readonly') ||
    hasFlag('allowRemoteReadOnly') ||
    hasFlag('authorized-readonly-ticket') ||
    hasFlag('authorizedReadOnlyTicket') ||
    hasFlag('ticket') ||
    process.env.ALLOW_REMOTE_READONLY !== undefined ||
    process.env.G3B_ALLOW_REMOTE !== undefined ||
    process.env.CASAJUNTO_ALLOW_REMOTE_AUDIT !== undefined
  ) {
    throw new RemoteExecutionNotAuthorizedError(
      'FORBIDDEN_SIMPLE_FLAG_OR_ENV',
      'Parâmetros/variáveis de acesso remoto arbitrário não são permitidos.'
    );
  }

  const mode = parseArg('mode') || 'synthetic';
  const simulation = parseArg('simulation') || 'g3a-impact';
  const expectedProjectId = parseArg('expected-project-id');
  const expectedDatabaseId = parseArg('expected-database-id');
  const limits = {
    ...(parseIntArg('page-size') !== undefined ? { pageSize: parseIntArg('page-size') } : {}),
    ...(parseIntArg('max-documents') !== undefined ? { maxDocuments: parseIntArg('max-documents') } : {}),
    ...(parseIntArg('max-families') !== undefined ? { maxFamilies: parseIntArg('max-families') } : {}),
    ...(parseIntArg('max-duration-ms') !== undefined ? { maxDurationMs: parseIntArg('max-duration-ms') } : {})
  };

  if (mode === 'remote') {
    await RemoteReadOnlyMembershipAuditAdapter.executeAuthorizedRemoteAudit({
      contract: null,
      verifier: null
    });
    return;
  }

  if (mode === 'synthetic') {
    const projectId = parseArg('project-id') || 'synthetic-local-fixture';
    const databaseId = parseArg('database-id') || CANONICAL_DATABASE_ID;
    validateAuditTargetConfig({
      projectId,
      databaseId,
      ...(expectedProjectId ? { expectedProjectId } : {}),
      ...(expectedDatabaseId ? { expectedDatabaseId } : {})
    });

    const dataset =
      simulation === 'g1-legacy'
        ? MembershipAuditTool.buildSyntheticDiagnosticFixture()
        : buildG3A12ScenarioImpactFixture();

    const reader = new SyntheticReadOnlyAuditReader({ projectId, databaseId, dataset });
    const report = await runReadOnlySecurityImpactAudit({ reader, limits });
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (mode === 'emulator') {
    const projectId = parseArg('project-id');
    const databaseId = parseArg('database-id') || CANONICAL_DATABASE_ID;
    const requiredDb = expectedDatabaseId || CANONICAL_DATABASE_ID;

    if (!projectId) {
      throw new MembershipAuditError(
        'INVALID_TARGET_CONFIG',
        '--mode=emulator exige --project-id explícito (sem fallback para projeto de produção).'
      );
    }

    parseAndValidateLocalEmulatorHost(process.env.FIRESTORE_EMULATOR_HOST);
    validateAuditTargetConfig({
      projectId,
      databaseId,
      expectedProjectId: expectedProjectId || projectId,
      expectedDatabaseId: requiredDb
    });

    const { initializeApp, deleteApp } = await import('firebase-admin/app');
    const { getFirestore } = await import('firebase-admin/firestore');
    const app = initializeApp({ projectId }, `cli-audit-${Date.now()}`);
    try {
      const db = getFirestore(app, databaseId);
      const reader = new EmulatorReadOnlyAuditReader({
        firestoreDb: db as any,
        projectId,
        databaseId,
        expectedProjectId: expectedProjectId || projectId,
        expectedDatabaseId: requiredDb
      });
      const report = await runReadOnlySecurityImpactAudit({ reader, limits });
      console.log(JSON.stringify(report, null, 2));
    } finally {
      await deleteApp(app);
    }
    return;
  }

  throw new RemoteExecutionNotAuthorizedError(
    'GATE_G3A_REMOTE_DISABLED',
    `Modo "${mode}" não autorizado neste gate local (somente --mode=synthetic ou --mode=emulator).`
  );
}

main().catch(err => {
  const code =
    err instanceof RemoteExecutionNotAuthorizedError || err instanceof MembershipAuditError
      ? `[${err.code}] `
      : '';
  console.error(`ERRO NA AUDITORIA READ-ONLY: ${code}${err?.message || String(err)}`);
  process.exit(1);
});
