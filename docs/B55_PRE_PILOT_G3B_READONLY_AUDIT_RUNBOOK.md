# CasaJunto — Runbook Operacional B.5.5-PRE-PILOT-G3-B
## Auditoria Remota Administrativa Read-Only, Store CAS em GCS e Controle Operacional

> **AVISO CRÍTICO DE GATE (`B.5.5-PRE-PILOT-G3-B.1A`):**
> No gate atual (`G3-B.1A`), o escopo é **100% local** (código, ADR, testes locais/mocks/emulador e documentação).
> Ambas as travas compiladas permanecem desabilitadas (`REMOTE_EXECUTION_ENABLED = false` e `G3B_OPERATIONAL_REMOTE_GATE_ENABLED = false`), bloqueando qualquer leitura remota ANTES de chamar verificadores, preflight, store CAS, credenciais, SDK ou rede.
> Todos os comandos reais de provisionamento GCP (`G3-B.1B`) e execução remota (`G3-B.2`) estão marcados como **`NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO FORMAL.`**

---

## 1. Visão de Gates: G3-B.1A / G3-B.1A-HF1 -> G3-B.1B -> G3-B.2

1. **G3-B.1A / G3-B.1A-HF1 (Atual — Local):** Implementação e hardening final de `CloudStorageSingleUseExecutionStore` (`ifGenerationMatch=0` vinculado à política confiável), `verifyOperationalCasInfrastructure`, `verifyOperationalCodeProvenance`, `validateOperationalIamPreflight`, `revalidateTemporalStateBeforeRead` (com relógio autoritativo), `RemoteFirestoreReadOnlyAuditReader` (com sanitização de erros), ADR em `/docs/ADR_G3B_SINGLE_USE_AUTHORIZATION_STORE.md` e guia `/docs/B55_PRE_PILOT_G3B1B_GOOGLE_CLOUD_SETUP.md`. Harness de testes locais isolado exclusivamente em `functions/src/tests/operationalAuditLocalHarnessG3B1A.ts` (excluído do build `functions/lib/`).
2. **G3-B.1B (Próximo Gate — Somente Infraestrutura):** Provisionamento manual no Google Cloud (`casajunto-ro-auditor`, `casajunto-g3b-cas-controller`, bucket CAS, UBLA/PAP/Retention Policy, custom role + IAM Condition exata sem `startsWith`, verificação real da região e Edition `Standard` vs. `Enterprise`, confirmação de billing/Free Tier, checagens combinadas Cloud Asset + Policy Troubleshooter + smoke test CAS sintético). **Zero leitura no Firestore real.**
3. **G3-B.2 (Gate Futuro — Execução Única Read-Only):** Leitura paginada estritamente READ-ONLY no banco canônico com contrato ED25519 single-use e emissão de relatório pseudonimizado.

---

## 2. Alvo Canônico, Escopo Mínimo, Billing e Famílias Protegidas

| Parâmetro | Valor Canônico Obrigatório | Observação |
| --- | --- | --- |
| Repositório | `Marcitta/CasaJunto` (`main`) | Exige commit SHA completo (40/64 hex) + digest SHA-256 do artefato + working tree limpo (nunca confundir hash de arquivo isolado com commit SHA!) |
| Firebase Project ID | `trusty-coder-386311` | Qualquer divergência aborta |
| Firestore Database ID | `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c` | `(default)` e `default` são terminantemente proibidos |
| Região e Edition Firestore | **Pendente de verificação real no G3-B.1B** | Confirmar `locationId` e `Standard` vs. `Enterprise` via `gcloud firestore databases describe` |
| Elegibilidade ao Free Tier | **Assumir NÃO elegível** (custo pay-as-you-go desde a 1ª leitura) | Doc oficial GCP concede Free Tier para **apenas 1 banco por projeto**; named DB adicional ou Enterprise não possui cota gratuita |

- **Custos estimados (doc oficial GCP):** Firestore Standard cobra por leitura de documento (~US$ 0,03–0,06 / 100k leituras conforme região; mínimo 1 read em query vazia); Enterprise cobra por *Read Units* (4 KiB). Bucket GCS CAS cobra armazenamento *Standard* + operações **Classe A** (~US$ 0,005 / 1.000 ops em região única) + retenção ativa; Secret Manager cobra por versão ativa/acessos após eventual cota gratuita.
- **Coleções e projeção mínima permitidas:** `familyMemberships`, `families`, `families/*/members` (somente campos estruturais e de vínculo; zero PII como `name`, `email`, `phone`, `fcmToken`).
- **Famílias protegidas (proibida qualquer alteração ou leitura no G3-B.1A / G3-B.1B):** Rua Juriti (`fam-mtm1580s` / `fam-juriti-prod`), `fam-test-b55-multiroom`, `fam-pilot-alpha`.

---

## 3. Modelo Operacional de Separação das 3 Identidades (+ Inspetor IAM)

| Papel | Identidade Canônica de Referência | Responsabilidades | Proibições Estritas |
| --- | --- | --- | --- |
| **1. Emissor (`Issuer`)** | `casajunto-g3b-auth-issuer@casajunto.internal` | Aprova a auditoria, fixa commit SHA, escopo, limites e TTL (`<= 2h`) e assina com chave privada **ED25519**. | Não executa leitura; não compartilha chave privada; nunca pode ser igual à executora ou control-plane. |
| **2. Control-Plane CAS (`Control-Plane`)** | `casajunto-g3b-cas-controller@trusty-coder-386311.iam.gserviceaccount.com` | Verifica contrato contra política confiável e consome `executionId` no GCS com `ifGenerationMatch=0` (`roles/storage.objectCreator`). | Zero permissões no Firestore; zero `storage.objects.delete`; não possui chave privada do emissor. |
| **3. Executor Read-Only (`Executor`)** | `casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com` | Executa leituras paginadas read-only via credencial temporária de impersonation (`gcloud auth ... --impersonate-service-account`). | Zero escrita Firestore; zero acesso ao bucket CAS; zero acesso à chave privada do emissor; sem compartilhamento com Functions SA; **proibida chave JSON estática**. |
| **4. Inspetor IAM** | Operador / `casajunto-g3b-iam-inspector@trusty-coder-386311.iam.gserviceaccount.com` | Emite evidência combinada (Cloud Asset + Policy Troubleshooter + custom roles + Org/Folder + Deny) vinculada a `{ identity, projectId, databaseId, commitSha, executionId }`. | Não pode ser a própria SA `casajunto-ro-auditor` auditada. |

---

## 4. Store Persistente Externo Anti-Replay (CAS GCS `ifGenerationMatch=0`) e Binding Confiável

Conforme justificado em `/docs/ADR_G3B_SINGLE_USE_AUTHORIZATION_STORE.md`:
- O fluxo operacional aceita **exclusivamente** instância autêntica `CloudStorageSingleUseExecutionStore` (`storeKind === 'EXTERNAL_PERSISTENT_CAS_STORE'`, `persistenceVerified === true`) vinculada estritamente na política confiável a `expectedCasBucketName`, `projectId`, `databaseId`, `controlPlaneIdentity`, `expectedAdminIdentity` e evidência verificada de infraestrutura (`GCS_BUCKET_METADATA_AND_IAM_POLICY_INSPECTOR`).
- `LOCAL_TEST_PERSISTENT_MOCK_STORE`, `EPHEMERAL_IN_MEMORY_ONLY`, objetos falsos autodeclarando `storeKind`/`persistenceVerified`, configuração de UBLA/PAP/retenção autodeclarada ou buckets divergentes são **rejeitados automaticamente** (`REPLAY_STORE_REQUIRED` / `CAS_BUCKET_MISMATCH`).
- **Bucket dedicado:** verificado operacionalmente quanto a **Uniform Bucket-Level Access**, **Public Access Prevention (`enforced`)**, **Retention Policy cobrindo toda a janela da autorização (`>= 7200s`, recomendado `86400s`)**, permissão exclusiva `roles/storage.objectCreator` para `casajunto-g3b-cas-controller` e bloqueio total para `casajunto-ro-auditor`.
- **Chave determinística:** `g3b-single-use-authorizations/v1/proj_trusty-coder-386311/db_ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c/exec_<executionId>.json`.
- **Fail-closed absoluto:** apenas HTTP `200` + `bucketName` + `objectName` + `controlPlaneIdentity` + `generation` numérico libera o avanço; HTTP `412` -> `REPLAY_EXECUTION_ID`; timeout, resposta perdida, `401`/`403` ou erro de rede -> `CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE` **sem retry automático**.

---

## 5. Controles Obrigatórios Antes de Qualquer Leitura (Etapas 1–11) e Revalidação Temporal

1. **Bloqueio de Gate:** `REMOTE_EXECUTION_ENABLED === false || G3B_OPERATIONAL_REMOTE_GATE_ENABLED === false` aborta imediatamente na 1ª linha; detecção estrutural rejeita SDK/credencial/URL reais antes de chamar verificadores, preflight ou CAS.
2. **Rejeição de Bypass / Emulador:** flags simples (`allowRemoteReadOnly`, `ticket`), env vars isoladas (`ALLOW_REMOTE_READONLY`, `G3B_ALLOW_REMOTE`) e `FIRESTORE_EMULATOR_HOST` abortam antes de prosseguir.
3. **Separação e Validade do Contrato:** assinatura **ED25519** validada exclusivamente contra chave pública externamente configurada na política confiável por emissor (nunca chave enviada pelo executor).
4. **Commit SHA & Proveniência (Bloco B.1):** `expectedCodeVersion` obrigatório (SHA completo de 40/64 hex; rejeita hashes de arquivo isolado e working tree suja) + digest SHA-256 do artefato validado contra manifesto externo.
5. **Preflight IAM Combinado Obrigatório (Bloco B.2 & F):** exige `hasUnknownOrInconclusivePermissions === false`, `testIamPermissionsUsedAsSoleProof === false`, Cloud Asset + Policy Troubleshooter + Deny + herança Org/Pasta + custom roles expandidas + IAM Condition exata sem `startsWith` (`resource.service == "firestore.googleapis.com" && resource.type == "firestore.googleapis.com/Database" && resource.name == ...`).
6. **Consumo Single-Use CAS GCS (`ifGenerationMatch=0`) + Verificação Operacional do Bucket/Control-Plane** concluídos antes da barreira pré-leitura.
7. **Revalidação Temporal Pós-CAS com Relógio Confiável (`revalidateTemporalStateBeforeRead`):** executada após consumo CAS e imediatamente antes da 1ª leitura de negócio, revalidando expiração do contrato (`expiresAt`) e da evidência IAM (`validUntil`), limitando `maxDurationMs` à janela restante (`AUTH_WINDOW_EXPIRED` interrompe imediatamente sem novas queries nem retries; contrato consumido no CAS permanece invalidado contra reuso).
8. **Sanitização Estrita de Erros e Logs (Bloco D):** mensagens de erro e relatórios nunca ecoam `familyId`, `userId`, `executionId`, emails, telefones, tokens, credenciais, documentos brutos ou mensagens brutas do SDK/transporte externo.

---

## 6. Limites Conservadores e Contabilidade para a Primeira Auditoria Real (Bloco H)

Os limites abaixo devem estar vinculados ao contrato assinado ou política confiável externa (o executor **não pode** elevá-los):

| Parâmetro | Valor Inicial Obrigatório | Função de Segurança |
| --- | --- | --- |
| `pageSize` | `100` | Paginação leve e previsível por consulta `__name__` |
| `maxDocuments` | `5000` | Reserva síncrona atômica de slots antes de cada consulta |
| `maxFamilies` | `1000` | Limite duro de famílias varridas |
| `maxConcurrency` | `1` | Execução estritamente sequencial para zero pressão de cota |
| `maxDurationMs` | `60000` | Orçamento máximo de janela temporal da auditoria |
| `requestTimeoutMs` | `10000` | Timeout por página/consulta |
| `maxRetries` | `1` | Retentativa limitada em erro transitório respeitando orçamento global |
| `maxQueries` | `250` | Limite duro do total de consultas lógicas emitidas (`MAX_QUERIES_REACHED`) |
| `maxAttempts` | `350` | Limite duro do total de tentativas incluindo retries (`MAX_ATTEMPTS_REACHED`) |

- **Caveat obrigatório de custo:** `estimatedBillableReads` contabiliza páginas, `emptyQueriesCount`, `retriesExecuted`, `attemptsExecuted` e `timedOutPendingQueriesCount`, porém **não cancela trabalho já disparado no servidor em caso de timeout** e **não substitui o Billing/Cloud Monitoring oficial do GCP**.
- Qualquer aborto por cota/timeout marca `isPartialReport = true` e bloqueia recomendação de deploy (`BLOCKED_PARTIAL_OR_TIMEOUT`).

---

## 7. Privacidade, Integridade do Relatório e Decisão GO/NO-GO

- **Projeção mínima** antes da análise + **HMAC-SHA256** com chave dedicada no Secret Manager + allowlist estrita de `roleSnapshot` e `statusSnapshot`.
- **Zero auto-remediação:** qualquer anomalia detectada exige revisão manual administrativa após o G3-B.2.
- **Critérios GO/NO-GO para Deploy futuro de Rules:**
  - `isPartialReport === true` -> **NO-GO (`BLOCKED_PARTIAL_OR_TIMEOUT`)**
  - `familiesWithoutValidAdminCount > 0` ou `severityCounts.CRITICAL > 0` -> **NO-GO (`BLOCKED_CRITICAL_OR_ADMIN_LOCKOUT`)**
  - `severityCounts.HIGH > 0` ou `severityCounts.MEDIUM > 0` -> **NO-GO (`REQUIRES_REMEDIATION_BEFORE_DEPLOY`)**
  - Apenas `INFORMATIONAL` e `nonCompliantCount === 0` -> **ELEGÍVEL PARA GO (`CLEAN_NO_BLOCKERS`)**
