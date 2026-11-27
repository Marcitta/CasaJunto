# CasaJunto — Runbook Operacional B.5.5-PRE-PILOT-G3-B
## Auditoria Remota Administrativa Read-Only e Avaliação de Impacto das Security Rules

> **AVISO CRÍTICO DE GATE (B.5.5-PRE-PILOT-G3-A / G3-A-HF1):**
> Todos os comandos reais de IAM, Service Account, credenciais, verificação de políticas e execução remota descritos neste documento estão marcados com:
> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**
> No gate atual (`G3-A` / `G3-A-HF1`), a execução remota permanece **100% desabilitada na primeira linha de `executeAuthorizedRemoteAudit`** (`REMOTE_EXECUTION_ENABLED = false`), falhando fechada com `REMOTE_EXECUTION_NOT_AUTHORIZED` **antes** de acionar verificador de assinatura, preflight de identidade/IAM, store anti-replay, credenciais, SDK ou rede.
> Comandos `gcloud` e `npx tsx ... --mode=remote` abaixo são **especificações operacionais ilustrativas para futuro G3-B** e **não foram executados nem validados contra o ambiente GCP real neste gate**.

---

## 1. Objetivo e Escopo

Este runbook define o procedimento operacional seguro para, **somente em um gate futuro formalmente autorizado (G3-B)**, executar uma única varredura administrativa **estritamente READ-ONLY** sobre o banco Firestore canônico do CasaJunto, avaliar o impacto das novas Security Rules (`PRE-PILOT-G1` + `G1-HF1`) e gerar um relatório pseudonimizado sem PII.

- **Escopo estrito de leitura:**
  - `familyMemberships` (campos projetados: `familyId`, `family_id`, `userId`, `user_id`, `memberId`, `member_id`, `role`, `status`, `active`)
  - `families` (campos projetados: `id`, `ownerUserId`, `routineSuspended`, `routinesSuspended`)
  - `families/{familyId}/members` (campos projetados: `id`, `userId`, `user_id`, `role`, `active`)
- **Fora de escopo (leitura e escrita proibidas):** `assignments`, `familyTasks`, `routineIndex`, `routineReleaseAudits`, `users`, `pushDevices`, `invites`, `familyInvitations`, `auditLogs`, `chaosSessions`, e qualquer mutação em banco ou regras.

---

## 2. Alvo Canônico e Famílias Protegidas

| Parâmetro | Valor Canônico Obrigatório | Observação |
| --- | --- | --- |
| Repositório | `Marcitta/CasaJunto` (`main`) | Código-fonte de referência |
| Firebase Project ID | `trusty-coder-386311` | Qualquer divergência aborta |
| Firestore Database ID | `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c` | `(default)` e `default` são terminantemente proibidos |

**Famílias protegidas (intocáveis no G3-A; apenas leitura passiva autorizável no G3-B):**
- Rua Juriti: `fam-mtm1580s` / `fam-juriti-prod`
- Família de testes: `fam-test-b55-multiroom`
- Família piloto: `fam-pilot-alpha` (inativa)

---

## 3. Critérios Objetivos de Entrada e Bloqueios Obrigatórios para G3-B

Antes de autorizar a abertura do gate G3-B, confirmar obrigatoriamente **todos** os critérios abaixo:

1. **Gate G3-A + Hardening G3-A-HF1 aprovados localmente:**
   - 100% dos testes unitários, mocks, estáticos, emulador real e regressão completa aprovados, sem falhas ou regressões.
2. **Autorização formal single-use com separação estrita emissor vs executor:**
   - Contrato `RemoteAuthorizationContract` emitido por autoridade distinta (`issuerIdentity !== expectedAdminIdentity`; proibida autoautorização).
   - Assinatura preferencial **assimétrica (`ED25519`)** com chave privada sob guarda exclusiva do emissor e apenas chave pública no verificador (ou HMAC-SHA256 com segredo mantido exclusivamente em cofre/verificador externo inacessível à SA executora).
   - Vínculo criptográfico obrigatório a `authorizationId`, `executionId` (single-use), `codeVersion` (SHA exato do commit aprovado), `projectId`, `databaseId`, `collectionScope`, `issuerIdentity`, `expectedAdminIdentity`, `issuedAt` e `expiresAt` (`<= 2h`).
3. **BLOQUEIO MANDATÓRIO PARA G3-B — Store Persistente Externo de Anti-Replay (`SingleUseExecutionStore`):**
   - Proteção apenas em memória de processo (`Set`) é **insuficiente e proibida** no G3-B, pois reinicializações ou múltiplas execuções contornariam o bloqueio.
   - A Service Account executora (`casajunto-ro-auditor`) **não pode** possuir permissão de escrita no Firestore, portanto o estado anti-replay **não pode** depender de gravação pela SA executora no Firestore auditado.
   - **Requisito bloqueador antes do G3-B:** provisionar ou integrar um **store persistente atômico (CAS) externo** inacessível para alteração pela SA executora (por exemplo: tabela dedicada em banco de controle/Cloud SQL, Cloud KMS/Vault/Secret-backed control plane ou ledger de execução administrado pelo emissor), implementando `SingleUseExecutionStore.reserveSingleUseExecution(...)` com `storeKind: 'EXTERNAL_PERSISTENT_CAS_STORE'`.
4. **Service Account dedicada verificada por permissões efetivas no GCP real (Seção 4).**
5. **Segredo HMAC dedicado de pseudonimização** armazenado fora do repositório e fora do histórico CLI (Secret Manager ou stdin seguro).
6. **Zero endpoints HTTP/Callable de auditoria:** nenhuma Cloud Function pública ou privada expõe o adaptador de auditoria.

---

## 4. Plano de IAM, Permissões Efetivas e Limites de GCP (Bloco C / G3-A-HF1)

### 4.1 Política de Permissões Efetivas (Fail-Closed)
- **Admin SDK vs Security Rules:** o Firebase Admin SDK contorna Security Rules; portanto, o bloqueio contra leitura excessiva ou mutação depende exclusivamente do **IAM do Google Cloud** e das travas do código auditado.
- **Prefixo de nome não basta:** papéis customizados (ex.: `projects/trusty-coder-386311/roles/customAuditor`) **nunca** podem ser aceitos pelo nome/prefixo. É obrigatório inspecionar `includedPermissions` e as **permissões efetivas resolvidas** (incluindo herança de Organização/Pasta/Projeto e IAM Conditions).
- **Allowlist estrita de permissões efetivas permitidas:**
  - `datastore.entities.get`
  - `datastore.entities.list`
  - `datastore.databases.get`
- **Permissões proibidas:** qualquer permissão `.create`, `.update`, `.delete`, `.write`, `setIamPolicy`, `datastore.indexes.*`, `datastore.operations.*`, `firebase.*`, `iam.*`, ou wildcard (`*`).
- **Estados inconclusivos falham fechados:** se Policy Troubleshooter / Cloud Asset retornar resultado `UNKNOWN`, `INCONCLUSIVE`, evidência não autoritativa ou condição IAM `UNBOUNDED` sem restrição ao banco canônico, a execução **deve ser abortada** (`IAM_PREFLIGHT_REJECTED`).
- **Escopo por banco no GCP IAM:** validar na prática durante o G3-B se a plataforma aceita a IAM Condition por recurso `/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c` nas permissões `datastore.*`; caso alguma permissão ignore condição no nível de banco, registrar explicitamente essa limitação do plano de controle GCP antes da execução.
- **Credenciais temporárias:** utilizar **Service Account Impersonation** (`--impersonate-service-account`) com token OAuth de curta duração, sem chaves JSON estáticas em disco.

### 4.2 O que NÃO pôde ser verificado no G3-A (somente no G3-B real)
No G3-A (exclusivamente local), a lógica de validação foi testada apenas contra mocks e emulador. Somente no G3-B real será possível comprovar no GCP:
1. Permissões efetivas reais da SA `casajunto-ro-auditor` considerando bindings herdados de Organização/Pasta.
2. Comportamento real da IAM Condition sobre `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c`.
3. Troca real de credenciais temporárias via Service Account Impersonation e operação do store CAS externo em ambiente real.

### 4.3 Comandos de Provisionamento e Inspeção de Permissões Efetivas (Ilustrativos para G3-B)

> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**

```bash
# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 1. Criar Service Account dedicada exclusivamente para auditoria read-only
gcloud iam service-accounts create casajunto-ro-auditor \
  --project=trusty-coder-386311 \
  --display-name="CasaJunto Read-Only Security Rules Auditor"

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 2. Conceder papel mínimo (ou custom role com apenas datastore.entities.get/list + datastore.databases.get)
#    com IAM Condition restrita ao banco nomeado canônico
gcloud projects add-iam-policy-binding trusty-coder-386311 \
  --member="serviceAccount:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --role="roles/datastore.viewer" \
  --condition="expression=resource.name.endsWith('/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c'),title=casajunto-named-db-only,description=Restringe leitura ao banco nomeado canônico"

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 3. Se utilizar custom role, inspecionar definição exata de includedPermissions antes do uso
gcloud iam roles describe <CUSTOM_ROLE_ID> --project=trusty-coder-386311

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 4. Inspecionar todos os bindings efetivos e herdados (projeto, pastas, organização)
gcloud asset analyze-iam-policy \
  --project=trusty-coder-386311 \
  --identity="serviceAccount:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com"

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 5. Validar via Policy Troubleshooter ausência de permissões de escrita e presença apenas das de leitura no banco canônico
gcloud policy-analyzer query-activity \
  --project=trusty-coder-386311 || true
# E checagem pontual por permissão (datastore.entities.get, datastore.entities.list, datastore.entities.update, datastore.entities.delete):
gcloud beta policy-troubleshoot iam \
  "//firestore.googleapis.com/projects/trusty-coder-386311/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c" \
  --principal-email="casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --permission="datastore.entities.update"
```

---

## 5. Emissão de Credenciais Temporárias

> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**

```bash
# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# Obter sessão temporária via Service Account Impersonation (sem gerar arquivo de chave JSON)
gcloud auth application-default login \
  --impersonate-service-account=casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com \
  --scopes=https://www.googleapis.com/auth/datastore

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# Confirmar identidade ativa antes da execução
gcloud auth list
```

---

## 6. Validações Prévias à Execução (Pré-voo G3-B)

1. Garantir que `FIRESTORE_EMULATOR_HOST` **não** está definido na sessão remota (`unset FIRESTORE_EMULATOR_HOST`).
2. Garantir que variáveis de bypass simples (`ALLOW_REMOTE_READONLY`, `G3B_ALLOW_REMOTE`, `CASAJUNTO_ALLOW_REMOTE_AUDIT`) **não** existem.
3. Confirmar disponibilidade e conectividade do **store externo persistente CAS (`SingleUseExecutionStore`)** para consumo atômico de `executionId`.
4. Obter o contrato formal `RemoteAuthorizationContract` emitido por `issuerIdentity` distinta de `expectedAdminIdentity`, assinado com **Ed25519** (preferencial) ou **HMAC-SHA256** com chave mantida fora da executora:
   - `authorizationId` único
   - `projectId`: `trusty-coder-386311`
   - `databaseId`: `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c`
   - `purpose`: `PRE_PILOT_G3B_READ_ONLY_MEMBERSHIP_AUDIT`
   - `collectionScope`: `['familyMemberships', 'families', 'families/*/members']`
   - `issuerIdentity`: identidade do aprovador (nunca igual à SA auditora)
   - `expectedAdminIdentity`: `casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com`
   - `issuedAt` e `expiresAt` (janela máxima de 2 horas)
   - `executionId` único (uso único atômico com persistência entre reinicializações)
   - `codeVersion`: SHA do commit aprovado no G3-B
5. Confirmar localmente no emulador que toda a suíte de regressão e paridade passou sem falhas antes da execução.

---

## 7. Execução Read-Only Passo a Passo, Limites e Custos

> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**
> No gate atual (`G3-A` / `G3-A-HF1`), qualquer execução em modo remoto falha fechada imediatamente com `REMOTE_EXECUTION_NOT_AUTHORIZED`.

### 7.1 Parâmetros Conservadores Obrigatórios para a Primeira Execução Real
- **Concorrência recomendada e padrão em código (`DEFAULT_AUDIT_MAX_CONCURRENCY = 1`):** executar a primeira auditoria real com `maxConcurrency = 1` para previsibilidade absoluta de orçamento, baixa pressão de rede/cota e auditoria determinística.
- **Limites recomendados iniciais:**
  - `--page-size=200`
  - `--max-documents=5000` (garantido via reserva síncrona atômica de slots antes de cada consulta)
  - `--max-families=1000`
  - `--max-duration-ms=60000`
- **Contabilidade de leituras, queries vazias, retries e timeouts:**
  - `documentsReadCount`: total de documentos efetivamente retornados e coletados (estritamente `<= maxDocuments`).
  - `emptyQueriesCount`: consultas paginadas que retornaram 0 documentos (no Firestore cada query vazia ainda consome no mínimo 1 leitura faturável).
  - `retriesExecuted` e `timedOutPendingQueriesCount`: retentativas e consultas expiradas por timeout cujo estado remoto pode ter gerado leituras adicionais.
  - **`estimatedBillableReads` é apenas uma estimativa local aproximada** (não representa faturamento exato oficial do GCP); consultar o Cloud Monitoring / Billing após a execução se for necessária reconciliação financeira.
  - Em caso de timeout, consultas pendentes são isoladas para que liquidações tardias **não** gerem *UnhandledPromiseRejection* nem alterem o snapshot imutável de `executionMetrics` após a emissão do relatório, e o relatório é marcado como `isPartialReport = true` (`BLOCKED_PARTIAL_OR_TIMEOUT`).

### 7.2 Comando Ilustrativo para Futuro G3-B

```bash
# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# Exemplo ilustrativo para G3-B (no G3-A/G3-A-HF1 retorna REMOTE_EXECUTION_NOT_AUTHORIZED):
unset FIRESTORE_EMULATOR_HOST
npx tsx scripts/auditMembershipsReadOnly.ts \
  --mode=remote \
  --project-id=trusty-coder-386311 \
  --database-id=ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c \
  --page-size=200 \
  --max-documents=5000 \
  --max-families=1000 \
  --max-duration-ms=60000
```

---

## 8. Verificação de Integridade do Relatório

Ao término da coleta no G3-B, validar obrigatoriamente no JSON gerado:
1. `readOnlyVerified === true`
2. `projectId === "trusty-coder-386311"` e `databaseId === "ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c"`
3. `executionMetrics.isPartialReport === false`, `executionMetrics.abortReason === "NONE"` e `executionMetrics.timedOutPendingQueriesCount === 0` (se `isPartialReport === true`, **PROIBIDO** aprovar deploy de Security Rules)
4. `executionMetrics.documentsReadCount <= executionMetrics.limitsApplied.maxDocuments`
5. `privacyPolicy.rawIdentifiersRemoved === true`, `privacyPolicy.rawDocumentsLogged === false` e ausência absoluta de nomes, e-mails, telefones, tokens ou IDs brutos no relatório
6. `executiveSummary.familiesWithoutValidAdminCount` e `executiveSummary.severityCounts`

---

## 9. Critérios de Decisão GO / NO-GO para Implantação das Security Rules

| Condição observada no relatório G3-B | Decisão para Deploy das Rules | Ação requerida |
| --- | --- | --- |
| `isPartialReport === true` ou erro/timeout | **NO-GO (`BLOCKED_PARTIAL_OR_TIMEOUT`)** | Aumentar janela/limites ou investigar falha e reexecutar auditoria completa |
| `familiesWithoutValidAdminCount > 0` ou `severityCounts.CRITICAL > 0` | **NO-GO (`BLOCKED_CRITICAL_OR_ADMIN_LOCKOUT`)** | Plano de remediação administrativa manual aprovado antes de publicar Rules |
| `severityCounts.HIGH > 0` ou `severityCounts.MEDIUM > 0` | **NO-GO (`REQUIRES_REMEDIATION_BEFORE_DEPLOY`)** | Avaliar e corrigir vínculos ativos impactados com consentimento e validação |
| Apenas `INFORMATIONAL` (`REVOKED`/`REMOVED`/`PENDING`/`INVITED` válidos) e `nonCompliantCount === 0` | **ELEGÍVEL PARA GO (`CLEAN_NO_BLOCKERS`)** | Prosseguir para gate formal de implantação controlada |

---

## 10. Proteção contra Vazamento de Dados e Retenção do Relatório

- **Pseudonimização:** `HMAC-SHA256` com chave dedicada de 256 bits (`mem_`, `fam_`, `mbr_`, `usr_`) — nunca usar SHA-256 simples sem segredo devido a ataque de dicionário em formatos previsíveis.
- **Projeção mínima no Firestore:** `select(...)` exclui explicitamente `name`, `email`, `phone`, `fcmToken`, `displayName`.
- **Normalização por allowlist:** `roleSnapshot` e `statusSnapshot` aceitam apenas valores enumerados conhecidos (`ADMIN`, `MEMBER`, `MISSING`, `INVALID` / `ACTIVE`, `PENDING`, `INVITED`, `REVOKED`, `REMOVED`, `MISSING`, `INVALID`, `MISSING_CANONICAL_MEMBERSHIP`).
- **Armazenamento e retenção:** guardar o artefato exclusivamente em armazenamento administrativo criptografado, acesso restrito ao operador e revisores, **nunca** comitar no Git, e eliminar após no máximo **30 dias** ou logo após conclusão do gate de implantação.

---

## 11. Limpeza e Revogação de Credenciais Após a Execução

> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**

Imediatamente após a execução e validação do relatório no G3-B:
```bash
# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 1. Revogar ADC local de impersonation
gcloud auth application-default revoke

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 2. Remover binding IAM temporário da Service Account auditora
gcloud projects remove-iam-policy-binding trusty-coder-386311 \
  --member="serviceAccount:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --role="roles/datastore.viewer" \
  --all

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 3. Desabilitar ou excluir a SA temporária caso não seja reutilizada no próximo ciclo
gcloud iam service-accounts disable \
  casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com \
  --project=trusty-coder-386311
```

---

## 12. Critérios de Aborto Imediato

Abortar imediatamente a execução G3-B se qualquer uma das condições abaixo ocorrer:
- Identidade ativa diferente de `expectedAdminIdentity` ou igual a `issuerIdentity`.
- Qualquer permissão efetiva fora da allowlist (`datastore.entities.get`, `datastore.entities.list`, `datastore.databases.get`), papel herdado amplo, custom role sem `includedPermissions` estrito ou condição IAM sem escopo no banco canônico.
- Divergência de `projectId`, `databaseId`, `codeVersion`, ou menção a `(default)`.
- Contagem de leituras aproximando-se de limites de orçamento, excesso de `emptyQueriesCount`/`retriesExecuted`, ou latência anômala (`PAGE_TIMEOUT` / `MAX_DURATION_EXCEEDED`).
- Indisponibilidade do store CAS persistente ou qualquer tentativa de reutilização de `executionId` (replay) ou expiração do contrato.

---

## 13. Procedimento em Caso de Achados Críticos (Remediação Não-Automatizada)

**PROIBIDO:** auto-migração cega, promoção automática de `MEMBER` a `ADMIN`, ou reativação automática de vínculos `REMOVED`/`REVOKED`.

Para cada categoria de recomendação no relatório:
1. **`Correção de metadados`:** corrigir `docId` fora do padrão `${familyId}_${userId}` ou campo `status` ausente apenas após confirmação da identidade legítima do vínculo.
2. **`Revisão de vínculo`:** verificar com o responsável da família antes de restaurar/reemitir vínculo `ADMIN` pendente ou alinhar `families/{id}/members` com `familyMemberships`.
3. **`Revisão de identidade`:** investigar chaves `familyId`/`family_id` ou `userId`/`user_id` divergentes comparando com o registro autenticado no Firebase Auth.
4. **`Investigação manual`:** inspecionar manualmente duplicidades ou registros órfãos antes de arquivamento controlado.
5. **`Nenhuma ação necessária`:** vínculos legitimamente inativos (`REVOKED`, `REMOVED`, `PENDING`, `INVITED`) cujo bloqueio pelas novas Security Rules é o comportamento esperado.
