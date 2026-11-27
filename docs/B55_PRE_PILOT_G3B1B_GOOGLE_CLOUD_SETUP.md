# CasaJunto — Roteiro Manual de Provisionamento Google Cloud (`B.5.5-PRE-PILOT-G3-B.1B`)

> **AVISO CRÍTICO DE GATE (`B.5.5-PRE-PILOT-G3-B.1A`):**
> Este documento é exclusivamente um **guia preparatório** produzido no gate local **G3-B.1A**.
> **NENHUM** recurso abaixo foi criado no Google Cloud Platform, **NENHUMA** permissão IAM foi alterada e **NENHUM** comando abaixo foi executado durante o G3-B.1A.
> Todos os comandos reais estão marcados com **`NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.`**
> Mesmo após conclusão do G3-B.1B (provisionamento e smoke test de controle), a leitura dos dados reais do Firestore **permanecerá proibida até autorização formal separada do gate G3-B.2**.

---

## 1. Objetivo do Provisionamento no G3-B.1B e Separação entre G3-B.1A, G3-B.1B e G3-B.2

| Gate | Escopo Estrito | Leitura Firestore Real | Infraestrutura GCP Real |
| --- | --- | --- | --- |
| **G3-B.1A (Atual)** | Código operacional, ADR, testes locais/mocks/emulador, guias operacionais | **PROIBIDA** | **PROIBIDA** |
| **G3-B.1B (Futuro)** | Provisionamento manual de SAs, IAM mínimo, bucket CAS GCS, segredos, inspeção combinada IAM e smoke test CAS sintético | **PROIBIDA** | **AUTORIZADA APENAS COM APROVAÇÃO G3-B.1B** |
| **G3-B.2 (Futuro)** | Execução única autorizada da auditoria read-only no banco canônico e análise do relatório | **AUTORIZADA APENAS APÓS G3-B.1B + CONTRATO ASSINADO** | Já provisionada e verificada |

---

## 2. Pré-requisitos e Verificação Inicial do Projeto `trusty-coder-386311`

- **Caminho no Cloud Console:** `Console GCP -> Seletor de Projeto (topo esquerdo) -> Selecionar "trusty-coder-386311"` -> `IAM & Admin -> Settings` e `Firestore -> Databases`.
- **Recursos alvo canônicos:**
  - Project ID: `trusty-coder-386311`
  - Firestore Named Database ID: `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c` (nunca `(default)`).
- **Finalidade:** confirmar projeto correto, ausência de emuladores no shell de administração e permissões do operador responsável pelo setup.
- **Resultado esperado:** confirmação de `project = trusty-coder-386311` e existência da named database canônica em `us-central1`/região configurada.
- **Evidência a coletar:** print ou saída JSON com Project ID, Project Number e listagem do banco nomeado canônico (sem leitura de coleções/documentos).

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
unset FIRESTORE_EMULATOR_HOST
gcloud config set project trusty-coder-386311
gcloud firestore databases describe \
  --database="ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c" \
  --project=trusty-coder-386311
```

---

## 3. Habilitação das APIs Necessárias

- **Caminho no Cloud Console:** `APIs & Services -> Enabled APIs & services -> + ENABLE APIS AND SERVICES`.
- **APIs requeridas:**
  1. `firestore.googleapis.com` (leitura do banco nomeado no futuro G3-B.2)
  2. `storage.googleapis.com` (store CAS persistente em GCS)
  3. `iam.googleapis.com` (Service Accounts e custom role inspection)
  4. `iamcredentials.googleapis.com` (Service Account Impersonation sem chaves JSON)
  5. `cloudasset.googleapis.com` (`gcloud asset analyze-iam-policy`)
  6. `policytroubleshooter.googleapis.com` (`Policy Troubleshooter`)
  7. `secretmanager.googleapis.com` (guarda do segredo HMAC de pseudonimização)
  8. `logging.googleapis.com` (trilha de auditoria administrativa)
- **Finalidade:** disponibilizar somente os planos de controle e dados mínimos necessários para IAM verificável, impersonation, CAS GCS e Secret Manager.
- **Resultado esperado:** todas as 8 APIs listadas como `ENABLED`.
- **Evidência a coletar:** saída de `gcloud services list --enabled` filtrada para as 8 APIs.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud services enable \
  firestore.googleapis.com \
  storage.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  cloudasset.googleapis.com \
  policytroubleshooter.googleapis.com \
  secretmanager.googleapis.com \
  logging.googleapis.com \
  --project=trusty-coder-386311
```

---

## 4. Criação da Service Account Executora Exclusivamente Read-Only

- **Caminho no Cloud Console:** `IAM & Admin -> Service Accounts -> + CREATE SERVICE ACCOUNT`.
- **Nome / E-mail proposto:** `casajunto-ro-auditor` -> `casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com`.
- **Finalidade:** identidade exclusiva para executar leituras paginadas read-only em `familyMemberships`, `families` e `families/*/members` no futuro G3-B.2.
- **Permissões no próprio recurso SA:** nenhuma permissão de administrador amplo; habilitar impersonation apenas para o operador autorizado durante a janela de auditoria.
- **Proibições explícitas:** NÃO reutilizar a SA padrão do App Engine/Compute/Cloud Functions; NÃO gerar chave JSON estática; NÃO conceder acesso ao bucket CAS nem às chaves do emissor.
- **Resultado esperado:** SA criada sem nenhuma key em `Keys` (`USER_MANAGED` vazio).
- **Evidência a coletar:** saída de `gcloud iam service-accounts describe` e `gcloud iam service-accounts keys list` (comprovando ausência de user-managed keys).

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud iam service-accounts create casajunto-ro-auditor \
  --project=trusty-coder-386311 \
  --display-name="CasaJunto G3B Read-Only Security Auditor" \
  --description="Identidade estritamente read-only para auditoria de memberships no G3-B.2"
```

---

## 5. Criação da Service Account Exclusiva de Controle CAS (`casajunto-g3b-cas-controller`) e Separação das 3 Identidades

- **Caminho no Cloud Console:** `IAM & Admin -> Service Accounts -> + CREATE SERVICE ACCOUNT`.
- **Modelo de Separação de 3 Identidades (+ Inspetor IAM):**
  1. **Emissor de Autorização (`Authorization Issuer`):** operador/autoridade aprovadora distinta (`casajunto-g3b-auth-issuer@casajunto.internal` ou identidade administrativa humana/CI assinante). Guarda a chave privada **ED25519** fora da execução.
  2. **Control-Plane CAS (`casajunto-g3b-cas-controller@trusty-coder-386311.iam.gserviceaccount.com`):** consome `executionId` atomicamente no bucket GCS via `ifGenerationMatch=0`. Possui **zero** permissões de leitura/escrita no Firestore.
  3. **Executor Read-Only (`casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com`):** realiza exclusivamente as leituras paginadas no banco canônico no G3-B.2. Possui **zero** permissões no bucket CAS e **zero** acesso à chave privada do emissor.
  4. **Inspetor IAM (Operador/CI verificador):** executa `cloudasset analyze-iam-policy` e `policy-troubleshoot`, distinto de `casajunto-ro-auditor`.
- **Resultado esperado:** `casajunto-g3b-cas-controller` criada sem chaves JSON estáticas e completamente segregada do Firestore.
- **Evidência a coletar:** listagem das Service Accounts com seus papéis separados e zero compartilhamento com a SA de Cloud Functions.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud iam service-accounts create casajunto-g3b-cas-controller \
  --project=trusty-coder-386311 \
  --display-name="CasaJunto G3B CAS Control-Plane" \
  --description="Control-plane isolado para consumo single-use ifGenerationMatch=0 no bucket CAS"
```

---

## 6. Custom Role / Papel Mínimo no Firestore com Escopo no Banco Canônico

- **Caminho no Cloud Console:** `IAM & Admin -> Roles -> + CREATE ROLE` e `IAM & Admin -> IAM -> + GRANT ACCESS`.
- **Base validada na documentação oficial GCP vs. Pendente no G3-B.1B:**
  - *Validado na doc oficial:* permissões do modo Datastore/Firestore usadas por leitura de entidades são `datastore.entities.get`, `datastore.entities.list` e `datastore.databases.get`. O papel pré-definido `roles/datastore.viewer` também inclui permissões adicionais de índices/namespaces/estatísticas e `datastore.databases.getMetadata`.
  - *Recomendação mais restritiva:* criar custom role dedicada `projects/trusty-coder-386311/roles/casajuntoReadOnlyAuditMin` contendo inicialmente **apenas** `datastore.entities.get`, `datastore.entities.list` e `datastore.databases.get`. Caso durante a verificação do G3-B.1B o cliente oficial Admin SDK/REST exija `datastore.databases.getMetadata`, avaliar formalmente e documentar antes de incluir na allowlist.
- **IAM Condition obrigatória:** restringir o binding exclusivamente ao banco nomeado canônico (nunca `(default)`):
  `resource.name.startsWith("projects/trusty-coder-386311/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c") || resource.name == "projects/trusty-coder-386311/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c"` *(validar sintaxe exata aceita pelo CEL do Firestore IAM no G3-B.1B real via Policy Troubleshooter)*.
- **Evidência a coletar:** definição YAML/JSON da custom role (`gcloud iam roles describe`) e captura da IAM Condition aplicada no binding.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud iam roles create casajuntoReadOnlyAuditMin \
  --project=trusty-coder-386311 \
  --title="CasaJunto Read-Only Membership Audit Minimal" \
  --description="Permissões mínimas estritas de leitura para auditoria G3-B" \
  --permissions="datastore.entities.get,datastore.entities.list,datastore.databases.get" \
  --stage="GA"

# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud projects add-iam-policy-binding trusty-coder-386311 \
  --member="serviceAccount:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --role="projects/trusty-coder-386311/roles/casajuntoReadOnlyAuditMin" \
  --condition='expression=resource.name.startsWith("projects/trusty-coder-386311/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c"),title=casajunto-canonical-db-only,description=Restringe auditoria exclusivamente ao banco nomeado canonico'
```

---

## 7. Criação do Bucket Dedicado no Cloud Storage para o Store CAS (`ifGenerationMatch=0`)

- **Caminho no Cloud Console:** `Cloud Storage -> Buckets -> + CREATE`.
- **Nome proposto:** `casajunto-g3b-cas-control-trusty-coder-386311` (único globalmente no GCP; localização `us-central1`, classe `Standard`).
- **Finalidade:** armazenar exclusivamente os objetos marcadores `exec_<executionId>.json` gravados via `ifGenerationMatch=0` pela SA de controle CAS.
- **Resultado esperado:** bucket criado em `us-central1`, criptografado em repouso por padrão Google-managed (ou CMEK caso política exigir).
- **Evidência a coletar:** saída de `gcloud storage buckets describe gs://casajunto-g3b-cas-control-trusty-coder-386311`.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud storage buckets create gs://casajunto-g3b-cas-control-trusty-coder-386311 \
  --project=trusty-coder-386311 \
  --location=us-central1 \
  --default-storage-class=STANDARD \
  --uniform-bucket-level-access \
  --public-access-prevention
```

---

## 8. Configuração de Uniform Bucket-Level Access, Public Access Prevention e Retention Policy

- **Caminho no Cloud Console:** `Cloud Storage -> Buckets -> casajunto-g3b-cas-control-trusty-coder-386311 -> Configuration / Protection`.
- **Configuração obrigatória:**
  - `Uniform bucket-level access`: **Enabled**
  - `Public access prevention`: **Enforced**
  - `Retention policy`: **>= 7200 segundos** (janela máxima de 2h do contrato; no GCS recomenda-se **86400s / 1 dia** ou **2592000s / 30 dias** para preservar histórico de auditoria anti-replay sem risco de remoção prematura). *Nota:* manter **unlocked** durante o smoke test inicial do G3-B.1B e avaliar lock formal apenas após confirmação de nome/política, pois retention lock no GCS é irreversível!
- **Finalidade:** impedir ACLs ad-hoc, exposição pública ou apagamento de objetos CAS antes do término da validade dos contratos.
- **Evidência a coletar:** metadados JSON do bucket comprovando `iamConfiguration.uniformBucketLevelAccess.enabled = true`, `iamConfiguration.publicAccessPrevention = "enforced"` e `retentionPolicy.retentionPeriod >= 7200`.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud storage buckets update gs://casajunto-g3b-cas-control-trusty-coder-386311 \
  --uniform-bucket-level-access \
  --public-access-prevention \
  --retention-period=86400s
```

---

## 9. Concessão de Permissões Mínimas no Bucket Apenas para a Identidade Control-Plane CAS

- **Caminho no Cloud Console:** `Cloud Storage -> Buckets -> casajunto-g3b-cas-control-trusty-coder-386311 -> Permissions -> + GRANT ACCESS`.
- **Principal:** `serviceAccount:casajunto-g3b-cas-controller@trusty-coder-386311.iam.gserviceaccount.com`.
- **Papel exato:** `roles/storage.objectCreator` (concede **apenas `storage.objects.create`**, sem `storage.objects.delete`, sem `storage.objects.update`, sem `storage.buckets.setIamPolicy`).
- **Validado na documentação oficial GCP:** `storage.objects.create` permite upload condicional com `ifGenerationMatch=0` e rejeita sobrescrita com `412`.
- **Evidência a coletar:** `gcloud storage buckets get-iam-policy gs://casajunto-g3b-cas-control-trusty-coder-386311`.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud storage buckets add-iam-policy-binding gs://casajunto-g3b-cas-control-trusty-coder-386311 \
  --member="serviceAccount:casajunto-g3b-cas-controller@trusty-coder-386311.iam.gserviceaccount.com" \
  --role="roles/storage.objectCreator"
```

---

## 10. Bloqueio Explícito de Acesso ao Bucket CAS pela SA Executora Read-Only

- **Caminho no Cloud Console:** `Cloud Storage -> Buckets -> casajunto-g3b-cas-control-trusty-coder-386311 -> Permissions` e `Policy Troubleshooter`.
- **Regra estrita:** `casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com` **NÃO** pode receber nenhum binding no bucket CAS e também não pode possuir papel amplo de projeto (`roles/storage.*`, `roles/editor`, `roles/owner`).
- **Verificação negativa obrigatória:** executar Policy Troubleshooter comprovando `ACCESS_DENIED` para `casajunto-ro-auditor` nas permissões `storage.objects.create` e `storage.objects.delete` sobre o bucket CAS.
- **Evidência a coletar:** resposta do Policy Troubleshooter mostrando negação explícita.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud beta policy-troubleshoot iam \
  "//storage.googleapis.com/projects/_/buckets/casajunto-g3b-cas-control-trusty-coder-386311" \
  --principal-email="casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --permission="storage.objects.create"
```

---

## 11. Proteção de Segredos e Chaves

- **Caminho no Cloud Console:** `Security -> Secret Manager -> + CREATE SECRET`.
- **Segredos / Chaves:**
  1. `casajunto-g3b-audit-hmac-key`: chave aleatória de 256 bits para pseudonimização HMAC-SHA256 dos relatórios. Nunca gravar no repositório ou histórico CLI. Acesso de leitura restrito exclusivamente ao operador/processo que gera o relatório no G3-B.2.
  2. **Par de chaves ED25519 do Emissor:**
     - **Chave Privada ED25519:** mantida **fora** do ambiente da SA executora e fora do repositório (cofre local criptografado / hardware key do emissor).
     - **Chave Pública ED25519:** armazenada em configuração confiável externa (ex.: Secret Manager `casajunto-g3b-issuer-ed25519-pub`) inacessível para alteração pela executora.
- **Evidência a coletar:** listagem de versões ativas no Secret Manager e política IAM do segredo comprovando que `casajunto-ro-auditor` não possui `secretmanager.versions.access` na chave privada do emissor (que sequer entra no GCP).

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
# Criar segredo vazio e adicionar valor gerado via stdin seguro (nunca inline no histórico):
gcloud secrets create casajunto-g3b-audit-hmac-key \
  --replication-policy="automatic" \
  --project=trusty-coder-386311
```

---

## 12. Execução das Checagens Combinadas de IAM

- **Regra crítica (Bloco B.2 & F):** **PROIBIDO** usar `testIamPermissions` isoladamente ou aceitar estados `UNKNOWN` / `INCONCLUSIVE`. Executar **todos** os passos abaixo com identidade distinta da executora:
  1. `gcloud asset analyze-iam-policy` no projeto (e pasta/organização caso o projeto esteja vinculado a uma Organização) listando todos os bindings herdados e diretos para `casajunto-ro-auditor` e `casajunto-g3b-cas-controller`.
  2. `gcloud iam roles describe` sobre a custom role usada, confirmando lista fechada de `includedPermissions`.
  3. `gcloud beta policy-troubleshoot iam` sobre `//firestore.googleapis.com/projects/trusty-coder-386311/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c` e também sobre `(default)` testando:
     - Leitura permitida no banco canônico: `datastore.entities.get`, `datastore.entities.list`, `datastore.databases.get`.
     - Escrita/admin NEGADAS no banco canônico: `datastore.entities.create`, `datastore.entities.update`, `datastore.entities.delete`, `datastore.indexes.create`.
     - Acesso NEGADO em `(default)`: `datastore.entities.list` sobre `//firestore.googleapis.com/projects/trusty-coder-386311/databases/(default)` (confirma funcionamento real da IAM Condition por banco no GCP!).
  4. Inspeção de **Deny Policies** em nível de Organização/Pasta/Projeto (`gcloud iam policies list`).
- **Evidência a coletar:** artefato JSON consolidado vinculando `inspectorPrincipal`, `projectId`, `databaseId`, `commitSha`, `verifiedAt`, `validUntil` e `hasUnknownOrInconclusivePermissions: false`.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud asset analyze-iam-policy \
  --project=trusty-coder-386311 \
  --identity="serviceAccount:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --expand-roles \
  --expand-resources

# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud beta policy-troubleshoot iam \
  "//firestore.googleapis.com/projects/trusty-coder-386311/databases/ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c" \
  --principal-email="casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --permission="datastore.entities.update"

# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud beta policy-troubleshoot iam \
  "//firestore.googleapis.com/projects/trusty-coder-386311/databases/(default)" \
  --principal-email="casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --permission="datastore.entities.list"
```

---

## 13. Proibição de Chaves JSON Estáticas e Uso Exclusivo de Service Account Impersonation

- **Caminho no Cloud Console:** `IAM & Admin -> Organization Policies` / `Service Accounts -> Permissions`.
- **Configuração:**
  - Nenhuma chave JSON (`gcloud iam service-accounts keys create`) pode ser criada para `casajunto-ro-auditor` ou `casajunto-g3b-cas-controller`.
  - Conceder `roles/iam.serviceAccountTokenCreator` exclusivamente ao operador autorizado sobre a SA específica durante a janela operacional (e revogar imediatamente após).
- **Evidência a coletar:** `gcloud iam service-accounts keys list --managed-by=user-managed` retornando **0 chaves** para ambas as SAs.

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR AUTORIZAÇÃO DO G3-B.1B.
gcloud iam service-accounts keys list \
  --iam-account="casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --managed-by=user-managed
```

---

## 14. Execução de Smoke Test Controlado do CAS no G3-B.1B (Fora de Dados de Negócio)

- **Escopo estrito:** testar apenas o bucket GCS de controle (`gs://casajunto-g3b-cas-control-trusty-coder-386311`) gravando um marcador sintético `smoke-test-cas/g3b1b-smoke-<timestamp>.json` sob impersonation de `casajunto-g3b-cas-controller` — **ZERO chamadas ao Firestore**.
- **Validações obrigatórias no G3-B.1B real:**
  1. 1ª requisição `POST/PUT` com `ifGenerationMatch=0` retorna **HTTP `200`** e `generation` numérico.
  2. 2ª requisição com mesmo objeto e `ifGenerationMatch=0` retorna **HTTP `412 Precondition Failed`**.
  3. Tentativa de `DELETE` do objeto dentro da janela de retenção falha (por ausência de `storage.objects.delete` e pela Retention Policy).
  4. Tentativa de gravação no bucket usando impersonation de `casajunto-ro-auditor` retorna **HTTP `403 Forbidden`**.
- **Evidência a coletar:** registros HTTP `200`, `412`, `403` e captura do Audit Log do Cloud Storage.

---

## 15. Checklist Obrigatório de Evidências a Coletar Antes de Autorizar o G3-B.2

- [ ] Project ID confirmado `trusty-coder-386311` e banco `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c` verificado.
- [ ] Todas as 8 APIs habilitadas e registradas.
- [ ] SAs `casajunto-ro-auditor` e `casajunto-g3b-cas-controller` criadas, distintas e com **0 chaves JSON gerenciadas pelo usuário**.
- [ ] Custom role `casajuntoReadOnlyAuditMin` inspecionada (`includedPermissions` apenas leitura) e IAM Condition aplicada ao banco canônico validada na prática.
- [ ] `cloudasset analyze-iam-policy` + `policy-troubleshoot` + Deny policies comprovam ausência de escrita/admin e negação em `(default)`, sem resultados `UNKNOWN` ou `INCONCLUSIVE`.
- [ ] Bucket CAS criado com UBLA = enabled, Public Access Prevention = enforced e Retention Policy >= 86400s.
- [ ] Somente `casajunto-g3b-cas-controller` possui `roles/storage.objectCreator` no bucket CAS; `casajunto-ro-auditor` recebe `403` comprovado.
- [ ] Smoke test CAS real aprovado (`200` no primeiro uso, `412` no replay, `DELETE` bloqueado, `403` para auditora).
- [ ] Segredo HMAC criado no Secret Manager e par ED25519 do emissor preparado fora da execução.

---

## 16. Tabela Objetiva de Critérios de Entrada para o G3-B.2

| Critério | Obrigatório | Evidência Exigida |
| --- | --- | --- |
| G3-B.1A aprovado localmente | Sim | 100% dos testes locais, paridade, build e static checks sem falhas |
| G3-B.1B provisionamento e smoke test concluídos | Sim | Checklist da Seção 15 100% assinado e evidenciado |
| Commit SHA exato aprovado no `main` | Sim | SHA completo de 40/64 hex + digest SHA-256 do artefato + working tree limpo |
| Contrato formal ED25519 emitido por `issuerIdentity` distinta | Sim | Contrato assinado com janela <= 2h e limites iniciais conservadores |
| Nenhuma escrita ou abertura pública de Function | Sim | `functions/src/index.ts` sem exportação e análise estática aprovada |

---

## 17. Procedimento Detalhado de Revogação e Limpeza Pós-Auditoria

```bash
# NÃO EXECUTAR NO G3-B.1A — AGUARDAR CONCLUSÃO DO G3-B.2.
# 1. Revogar tokens ADC locais de impersonation
gcloud auth application-default revoke

# NÃO EXECUTAR NO G3-B.1A — AGUARDAR CONCLUSÃO DO G3-B.2.
# 2. Remover binding de tokenCreator e binding read-only temporário da auditora
gcloud projects remove-iam-policy-binding trusty-coder-386311 \
  --member="serviceAccount:casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com" \
  --role="projects/trusty-coder-386311/roles/casajuntoReadOnlyAuditMin" \
  --all

# NÃO EXECUTAR NO G3-B.1A — AGUARDAR CONCLUSÃO DO G3-B.2.
# 3. Desabilitar a SA executora após conclusão do relatório G3-B.2
gcloud iam service-accounts disable \
  casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com \
  --project=trusty-coder-386311
```

---

## 18. Alertas Explícitos do Que NÃO Pode Ser Feito Antes de Autorização Formal

1. **PROIBIDO** executar qualquer um dos comandos `gcloud` acima durante o gate `G3-B.1A`.
2. **PROIBIDO** ler qualquer documento ou coleção real de `trusty-coder-386311` / `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c` (especialmente famílias protegidas `fam-mtm1580s`, `fam-juriti-prod`, `fam-test-b55-multiroom`, `fam-pilot-alpha`) antes da autorização formal do gate `G3-B.2`.
3. **PROIBIDO** publicar `firestore.rules`, Cloud Functions ou realizar qualquer escrita/migração no banco.
4. **PROIBIDO** alterar `REMOTE_EXECUTION_ENABLED = false` ou `G3B_OPERATIONAL_REMOTE_GATE_ENABLED = false` antes do gate `G3-B.2`.
