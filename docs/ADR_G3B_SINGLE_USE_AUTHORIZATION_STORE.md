# ADR — Store Externo Persistente Anti-Replay (Single-Use CAS) para Auditoria G3-B

- **Status:** Aprovado para Implementação Local (`B.5.5-PRE-PILOT-G3-B.1A`); Provisionamento Real Pendente (`B.5.5-PRE-PILOT-G3-B.1B`)
- **Projeto GCP:** `trusty-coder-386311`
- **Banco Firestore Auditado:** `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c`

---

## 1. Contexto e Problema

A auditoria administrativa read-only do CasaJunto (`B.5.5-PRE-PILOT-G3-B`) exige garantia estrita de **execução única (`single-use`)** por `executionId` assinado no `RemoteAuthorizationContract`:

1. A Service Account executora (`casajunto-ro-auditor`) possui **zero permissões de escrita** no Firestore auditado — logo, não é possível gravar um documento de trava anti-replay dentro do mesmo banco `ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c`.
2. Stores em memória de processo (`Set`, `Map`) ou arquivos locais efêmeros são **terminantemente proibidos**, pois não sobrevivem a reinicializações nem bloqueiam execuções concorrentes em processos distintos.
3. O mecanismo selecionado deve oferecer **Compare-And-Swap (CAS) atômico persistente**, isolamento de identidade (a executora read-only não pode apagar/manipular travas), custo mínimo, baixa complexidade operacional e falha fechada em caso de ambiguidade.

---

## 2. Opções Avaliadas

| Critério | 1. Google Cloud Storage (`ifGenerationMatch=0`) | 2. Cloud SQL (PostgreSQL) | 3. Firestore em Projeto Separado de Controle | 4. Redis / Memorystore Persistente | 5. Cloud KMS / Ledger Externo Dedicado |
| --- | --- | --- | --- | --- | --- |
| **Atomicidade CAS** | Nativa na API GCS: upload condicional com `ifGenerationMatch=0` é atômico no servidor; primeiro vencedor recebe HTTP `200`, concorrentes/replays recebem HTTP `412 Precondition Failed`. | Nativa via `INSERT ... ON CONFLICT DO NOTHING` / `PRIMARY KEY (execution_id)` transacional. | Nativa via `docRef.create()` / `runTransaction()` falhando com `ALREADY_EXISTS`. | Parcial (`SET key val NX`), sujeita a nuance de replicação/failover sem Wait/Redlock completo. | Cloud KMS não oferece primitiva CAS nativamente (exige ledger/DB adicional). |
| **Persistência após reinicialização** | Alta (durabilidade multi-zonal GCS + Retention Policy bloqueando exclusão). | Alta (disco persistente / WAL). | Alta (armazenamento replicado). | Média/Alta com AOF/RDB, risco de janela de perda em crash se não síncrono. | Depende do backend de persistência subjacente do ledger. |
| **Proteção anti-replay** | Forte: objeto criado uma única vez; `roles/storage.objectCreator` não inclui `storage.objects.delete`, impedindo remoção da prova antes da retenção expirar. | Forte com restrição SQL `REVOKE DELETE/UPDATE`, porém requer gerenciamento de schema/usuários DB. | Forte se regras/IAM proibirem `delete`/`update`, mas exige manter segundo projeto GCP separado. | Moderada; chaves com TTL ou flush podem apagar histórico prematuramente. | Depende do componente de armazenamento escolhido. |
| **Concorrência multi-processo** | Totalmente serializada pelo plano de dados GCS por chave exata de objeto. | Totalmente serializada por lock único na chave primária. | Totalmente serializada por transação otimista por documento. | Serializada no shard único, mas sensível a split-brain/failover. | Alta se respaldado por banco transacional, complexo de operar. |
| **Isolamento da SA executora read-only** | Excelente: `casajunto-ro-auditor` recebe **zero** permissões no bucket CAS; somente `casajunto-g3b-cas-controller` possui `roles/storage.objectCreator` no bucket. | Bom se configurado IAM Auth + usuário SQL isolado, mas requer VPC/Proxy/Cloud SQL Auth Proxy. | Exige gestão cross-project IAM, billing vinculado e isolamento entre projetos. | Ruim para CLI/admin local: Memorystore exige acesso VPC privado (Serverless VPC Access/Bastion). | Alta carga de integração e gestão de acesso adicional. |
| **Custo fixo e operacional** | **Mínimo (~$0,00 fixo relevante):** apenas centavos/mês pelo bucket (alguns KB de metadados e pouquíssimas operações Classe A). | Alto para uso eventual (~$7–$50+/mês mesmo instância `db-f1-micro`/Enterprise ligada, além de disco/IP). | Baixo em operações, porém exige provisionamento e manutenção de 2º projeto/billing/alertas. | Muito alto para uso esporádico (~$35+/mês instância mínima contínua + VPC). | Alto (esforço de engenharia + banco + KMS ops). |
| **Complexidade operacional no GCP** | **Muito baixa:** 1 bucket dedicado + UBLA + Public Access Prevention + Retention Policy + 1 binding `roles/storage.objectCreator`. | Alta: instância SQL, rede, proxy, firewall, migrations, backups. | Média/Alta: segundo projeto GCP, banco adicional, credenciais cross-project. | Alta: rede VPC dedicada, peering, subnet, sem acesso HTTP direto sem túnel. | Muito alta: serviço customizado + auditoria do próprio ledger. |
| **Superfície de segurança** | Mínima: sem porta TCP/SQL aberta, sem endpoint Cloud Function público, sem VPC necessária; UBLA + PAP bloqueiam acesso público. | Maior: superfície de rede/SQL, credenciais de banco ou proxy. | Moderada: múltiplos projetos GCP e políticas organizacionais. | Maior: superfície VPC + ausência de proteção nativa contra `FLUSH`/`DEL` por role única simples. | Maior: código e infra extras precisam ser mantidos e auditados. |
| **Comportamento em falha (timeout / resposta perdida / rede)** | **Fail-closed determinístico:** se HTTP `200` com `generation` não for recebido positivamente, aborta sem retry automático. Como `ifGenerationMatch=0` não sobrescreve, eventual criação bem-sucedida no servidor bloqueia qualquer nova tentativa futura com `412`. | Requer `CAS_AMBIGUOUS` fail-closed igual; risco de locks de conexão pendentes. | Requer `CAS_AMBIGUOUS` fail-closed igual. | Risco de inconsistência em failover assíncrono. | Depende do backend. |

---

## 3. Decisão Arquitetural

**Opção Selecionada: Opção 1 — Google Cloud Storage (GCS) com criação condicional atômica `ifGenerationMatch=0`.**

### Fundamentação Técnica e Segurança
1. **Atomicidade comprovada na documentação oficial do Google Cloud Storage:**
   - Na API JSON do GCS (`objects.insert`), o parâmetro de pré-condição `ifGenerationMatch=0` (equivalente ao header `x-goog-if-generation-match: 0` na API XML) instrui o servidor a concluir a gravação **exclusivamente se não existir versão corrente (`live`) do objeto** no caminho especificado.
   - Se outro processo concorrente ou uma execução anterior já criou o objeto para aquele `executionId`, o GCS rejeita a requisição atomicamente com **HTTP `412 Precondition Failed`**.
2. **Menor Privilégio Nativo sem Permissão de Exclusão:**
   - Conforme documentação oficial de IAM do Cloud Storage, o papel pré-definido `roles/storage.objectCreator` contém **apenas `storage.objects.create`** (e permissões multipart relacionadas), **não** contendo `storage.objects.delete` nem `storage.objects.update`.
   - Embora a criação condicional `ifGenerationMatch=0` não sobrescreva objetos existentes, a própria documentação do GCS confirma que `storage.objects.create` basta para criar objetos novos sob `ifGenerationMatch=0`, sem necessidade de conceder `storage.objects.delete`.
3. **Imutabilidade Adicional via Bucket Hardening:**
   - **Uniform Bucket-Level Access (UBLA):** desabilita ACLs por objeto, garantindo governança 100% via IAM.
   - **Public Access Prevention (`enforced`):** impede qualquer exposição pública acidental.
   - **Retention Policy >= janela máxima do contrato (`>= 7200s`):** protege os registros de execução contra remoção prematura durante toda a validade do contrato de autorização.
4. **Custo Praticamente Zero e Simplicidade Máxima:**
   - Não exige instância contínua 24/7 (Cloud SQL / Memorystore), nem VPC privada, nem segundo projeto GCP, nem exposição de Cloud Function HTTP.
5. **Isolamento de Identidades:**
   - Apenas a identidade control-plane dedicada (`casajunto-g3b-cas-controller@trusty-coder-386311.iam.gserviceaccount.com`) recebe `roles/storage.objectCreator` sobre o bucket CAS.
   - A Service Account auditora read-only (`casajunto-ro-auditor@trusty-coder-386311.iam.gserviceaccount.com`) recebe **ZERO permissões** no bucket CAS e **ZERO chaves privadas do emissor**.

---

## 4. Contrato Operacional do Objeto CAS

- **Prefixo determinístico fixo:** `g3b-single-use-authorizations/v1/proj_trusty-coder-386311/db_ai-studio-casajunto-a7d5bf10-b348-4406-bdbf-36200cb3f48c/exec_<executionId>.json`
- **Sanitização anti-path-traversal:** `executionId` e `authorizationId` restritos à allowlist `/^[A-Za-z0-9._-]{1,128}$/` (sem `/`, `\`, `..`, ou URL encoding).
- **Conteúdo mínimo armazenado (zero segredos / zero PII):**
  - `schemaVersion`, `executionId`, `authorizationId`, `projectId`, `databaseId`, `issuerIdentity`, `expectedAdminIdentity`, `controlPlaneIdentity`, `expiresAt`, `retentionSeconds`.
  - **Terminantemente proibido gravar:** PII de famílias/usuários, documentos do Firestore, chaves privadas, tokens OAuth/JWT ou senhas.

---

## 5. Política de Tratamento de Falhas (Fail-Closed)

| Cenário de Retorno GCS | Interpretação no `CloudStorageSingleUseExecutionStore` | Comportamento |
| --- | --- | --- |
| HTTP `200` + `bucketName` esperado + `objectName` esperado + `generation` numérico | Reserva single-use confirmada (`reserved: true`). | Autoriza avanço para leitura read-only. |
| HTTP `412 Precondition Failed` | `executionId` já consumido anteriormente (`reserved: false`). | Aborto imediato com `REPLAY_EXECUTION_ID`. |
| Timeout / Resposta perdida (`AMBIGUOUS_LOST_RESPONSE`) | Estado indeterminado no servidor GCS. | Aborto imediato (`CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE`), **PROIBIDO retry automático** (exige nova autorização emitida com novo `executionId`). |
| HTTP `401` / `403` / Erro de rede | Credencial/IAM control-plane ou conectividade inválida. | Aborto imediato (`CAS_RESERVATION_AMBIGUOUS_OR_UNAVAILABLE`). |
| Divergência de bucket ou projeto | Erro de configuração de infraestrutura/parâmetro. | Aborto imediato (`CAS_BUCKET_MISMATCH` / `PROJECT_MISMATCH`). |

---

## 6. Itens Validados via Documentação Oficial vs. Pendentes de Teste Real no G3-B.1B

- **Validado na documentação oficial do Google Cloud Storage (durante G3-B.1A):**
  - Semântica atômica do parâmetro `ifGenerationMatch=0` retornando HTTP `200` na criação única e HTTP `412 Precondition Failed` em colisão/replay.
  - Suficiência de `roles/storage.objectCreator` (`storage.objects.create`) para criação condicional com `ifGenerationMatch=0` sem necessidade de `storage.objects.delete`.
  - Efeito combinado de Uniform Bucket-Level Access, Public Access Prevention e Retention Policy.
- **Pendente de validação prática no ambiente real GCP (somente no G3-B.1B autorizado):**
  - Criação real do bucket no projeto `trusty-coder-386311` e teste smoke controlado com objeto sintético de teste (`smoke-test-cas`, fora de qualquer coleção Firestore) comprovando HTTP `200` na 1ª criação e HTTP `412` na 2ª tentativa, além de tentativa de exclusão negada durante a janela de retenção.
