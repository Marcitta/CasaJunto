# CasaJunto — Runbook Operacional B.5.5-PRE-PILOT-G3-B
## Auditoria Remota Administrativa Read-Only e Avaliação de Impacto das Security Rules

> **AVISO CRÍTICO DE GATE (B.5.5-PRE-PILOT-G3-A):**
> Todos os comandos reais de IAM, Service Account, credenciais e execução remota descritos neste documento estão marcados com:
> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**
> No gate G3-A, a execução remota permanece **100% desabilitada em código** (`REMOTE_EXECUTION_ENABLED = false`), falhando fechada com `REMOTE_EXECUTION_NOT_AUTHORIZED`.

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

## 3. Pré-requisitos e Critérios de Entrada para G3-B

Antes de autorizar o gate G3-B, confirmar obrigatoriamente:
1. Gate **B.5.5-PRE-PILOT-G3-A** aprovado com 100% dos testes locais (unitários, mocks, emulador real e regressão completa).
2. Aprovação explícita do responsável pelo projeto indicando `authorizationId`, `executionId`, janela temporal (`issuedAt`/`expiresAt <= 2h`), `expectedAdminIdentity` e versão exata do código (`codeVersion`).
3. Service Account dedicada criada com menor privilégio estrito (Seção 4).
4. Segredo HMAC dedicado de pseudonimização armazenado fora do repositório (Secret Manager ou cofre efêmero da sessão administrativa).
5. **Nenhuma** Cloud Function ou endpoint público habilitado para a auditoria; execução exclusivamente administrativa e efêmera em ambiente controlado.

---

## 4. Plano de IAM e Privilégio Mínimo (Bloco C)

### 4.1 Papel IAM e Escopo no Named Database
- **Observação sobre Admin SDK vs Security Rules:** o Firebase Admin SDK contorna as Firestore Security Rules. Portanto, toda a limitação de acesso remoto depende exclusivamente de **IAM do Google Cloud** e dos **guards do código auditado**.
- **Limitação do escopo por banco no GCP IAM:** no Cloud Firestore, papéis como `roles/datastore.viewer` aplicam-se normalmente ao nível de projeto (cobrindo os bancos do projeto), salvo uso de IAM Conditions sobre o recurso de banco quando suportado pelo tipo de permissão. Por esse motivo, além do IAM mínimo, o código **exige** explicitamente `databaseId === 'ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c'` e bloqueia `(default)`.
- **Papel mínimo recomendado:** `roles/datastore.viewer` **ou** custom role ainda mais restrita contendo exclusivamente `datastore.entities.get`, `datastore.entities.list` e `datastore.databases.get`.
- **Papéis explicitamente PROIBIDOS:** `roles/owner`, `roles/editor`, `roles/datastore.user`, `roles/datastore.owner`, `roles/firebase.admin`, `roles/firebaseauth.admin` ou qualquer permissão `.create`, `.update`, `.delete`, `setIamPolicy`.
- **Credenciais temporárias:** preferir **Service Account Impersonation** (`--impersonate-service-account`) com token OAuth de curta duração (ADC com escopo mínimo), evitando chaves JSON estáticas em disco.

### 4.2 Comandos de Provisionamento e Verificação IAM

> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**

```bash
# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 1. Criar Service Account dedicada exclusivamente para auditoria read-only
gcloud iam service-accounts create casajunto-ro-auditor \
  --project=trusty-coder-386311 \
  --display-name="CasaJunto Read-Only Security Rules Auditor"

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 2. (Opção A - Papel gerenciado mínimo) Conceder exclusivamente roles/datastore.viewer
gcloud projects add-iam-policy-binding trusty-coder-386311 \
  --member="serviceAccount:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --role="roles/datastore.viewer" \
  --condition="expression=resource.name.endsWith('/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c'),title=casajunto-named-db-only,description=Restringe leitura ao banco nomeado canônico"

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 3. Verificar política IAM efetiva do projeto e permissões herdadas da SA
gcloud projects get-iam-policy trusty-coder-386311 \
  --flatten="bindings[].members" \
  --filter="bindings.members:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com"

# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# 4. Verificar se não há permissões de escrita herdadas (policy-troubleshoot / test-iam)
gcloud iam service-accounts get-iam-policy \
  casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com \
  --project=trusty-coder-386311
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

1. Garantir que `FIRESTORE_EMULATOR_HOST` **não** está definido na sessão remota.
2. Garantir que variáveis de bypass simples (`ALLOW_REMOTE_READONLY`, `G3B_ALLOW_REMOTE`) **não** existem.
3. Gerar o contrato formal `RemoteAuthorizationContract` assinado com `HMAC-SHA256` contendo:
   - `authorizationId` único
   - `projectId`: `trusty-coder-386311`
   - `databaseId`: `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c`
   - `purpose`: `PRE_PILOT_G3B_READ_ONLY_MEMBERSHIP_AUDIT`
   - `collectionScope`: `['familyMemberships', 'families', 'families/*/members']`
   - `expectedAdminIdentity`: `casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com`
   - `issuedAt` e `expiresAt` (janela máxima de 2 horas)
   - `executionId` único (rejeitado em replay)
   - `codeVersion`: SHA do commit aprovado no G3-B
4. Confirmar localmente no emulador que `RemoteReadOnlyMembershipAuditAdapter` está em conformidade e `npm test` passou sem falhas.

---

## 7. Execução Read-Only Passo a Passo

> **`NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.`**
> No gate atual (G3-A), qualquer execução em modo remoto falha fechada com `REMOTE_EXECUTION_NOT_AUTHORIZED`.

No G3-B (após remoção explícita e revisada da trava de gate em branch/PR aprovado):
1. Configurar os limites conservadores de volume/custo:
   - `--page-size=200`
   - `--max-documents=5000`
   - `--max-families=1000`
   - `--max-duration-ms=60000`
2. Fornecer o segredo HMAC de pseudonimização via Secret Manager / stdin seguro (nunca em argumento CLI gravado no histórico de shell).
3. Redirecionar a saída JSON **exclusivamente** para arquivo criptografado fora do repositório Git (ex.: cofre administrativo temporário).

```bash
# NÃO EXECUTAR NO G3-A — AGUARDAR AUTORIZAÇÃO EXPLÍCITA.
# Exemplo ilustrativo para G3-B (no G3-A retorna REMOTE_EXECUTION_NOT_AUTHORIZED):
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
3. `executionMetrics.isPartialReport === false` e `executionMetrics.abortReason === "NONE"` (se `isPartialReport === true`, **PROIBIDO** aprovar deploy de Security Rules)
4. `privacyPolicy.rawIdentifiersRemoved === true`, `privacyPolicy.rawDocumentsLogged === false` e ausência absoluta de nomes, e-mails, telefones, tokens ou IDs brutos no relatório
5. `executiveSummary.familiesWithoutValidAdminCount` e `executiveSummary.severityCounts`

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

- **Pseudonimização:** `HMAC-SHA256` com chave dedicada de 256 bits (`mem_`, `fam_`, `mbr_`, `usr_`) — nunca usar SHA-256 simples sem segredo em ambientes reais devido a ataque de dicionário em formatos previsíveis.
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
- Identidade ativa diferente de `expectedAdminIdentity`.
- Indício de que o papel efetivo contém permissões de escrita (`owner`, `editor`, `datastore.user`, `datastore.owner`).
- Divergência de `projectId` ou `databaseId`, ou menção a `(default)`.
- Contagem de leituras aproximando-se de limites de orçamento ou latência anômala (`PAGE_TIMEOUT` / `MAX_DURATION_EXCEEDED`).
- Qualquer tentativa de reutilização de `executionId` (replay) ou expiração do contrato de autorização.

---

## 13. Procedimento em Caso de Achados Críticos (Remediação Não-Automatizada)

**PROIBIDO:** auto-migração cega, promoção automática de `MEMBER` a `ADMIN`, ou reativação automática de vínculos `REMOVED`/`REVOKED`.

Para cada categoria de recomendação no relatório:
1. **`Correção de metadados`:** corrigir `docId` fora do padrão `${familyId}_${userId}` ou campo `status` ausente apenas após confirmação da identidade legítima do vínculo.
2. **`Revisão de vínculo`:** verificar com o responsável da família antes de restaurar/reemitir vínculo `ADMIN` pendente ou alinhar `families/{id}/members` com `familyMemberships`.
3. **`Revisão de identidade`:** investigar chaves `familyId`/`family_id` ou `userId`/`user_id` divergentes comparando com o registro autenticado no Firebase Auth.
4. **`Investigação manual`:** inspecionar manualmente duplicidades ou registros órfãos antes de arquivamento controlado.
5. **`Nenhuma ação necessária`:** vínculos legitimamente inativos (`REVOKED`, `REMOVED`, `PENDING`, `INVITED`) cujo bloqueio pelas novas Security Rules é o comportamento esperado.
