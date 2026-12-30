# Convenções da API LionChat

Padrões de autenticação, paginação, filtros, formatos e tratamento de erros. Use sempre que precisar entender COMO chamar a API ou interpretar respostas genéricas.

## Autenticação

### Tipos de auth

| Tipo | Header / Param | Quando usar |
|---|---|---|
| `api_access_token` | Header `api_access_token: <token>` | API principal (você usa isto via MCP) |
| Chave de API como Bearer | `Authorization: Bearer <token>` (mesma chave de 24 caracteres do perfil) | Desde 26/09/2026, pra n8n, Make e ferramentas que só sabem mandar Bearer. Se os dois vierem, vale o `api_access_token` |
| Devise Token Auth | `access-token` + `client` + `uid` | Dashboard web/mobile (não você) |
| HMAC | `X-Webhook-Signature` | Webhooks de entrada |
| OAuth Bearer | `Authorization: Bearer <token>` | MCP Remote (você usa isto) |

Pra você via MCP: tudo já tá resolvido. O servidor MCP injeta o token correto em cada chamada.

### Token escopos

Tokens são **por usuário**, não por conta. O mesmo token funciona em qualquer conta que o usuário tem acesso. O scoping por conta acontece via `account_id` no path.

## Wrapper de body — como o Rails interpreta

O projeto roda com `wrap_parameters format: [:json]` no Rails (config global). Na prática:

- Bodies JSON raiz são **auto-wrapped** pelo Rails no nome do recurso (derivado do controller).
- Mandar `{"enabled": true}` em `PUT /kanban_config` é equivalente a mandar `{"kanban_config": {"enabled": true}}`.
- Ambas as formas funcionam na maioria dos endpoints. Não existe "HTTP 500 silencioso por falta de wrapper" — esse claim era impreciso.

### Padrão recomendado

Use **body raiz** (sem wrapper). É mais curto, funciona em todos os endpoints listados abaixo, e evita a pegadinha do `/contacts`.

```http
PUT /api/v1/accounts/43/kanban_config
Content-Type: application/json

{ "win_reasons": [{"id": "wr-1", "title": "Preço competitivo"}] }
```

### Comportamento por endpoint (validado empiricamente)

| Endpoint | Raiz | Com wrapper | Observação |
|---|---|---|---|
| `POST/PUT /kanban_config` | ✅ | ✅ | qualquer um |
| `POST/PATCH /funnels` | ✅ | ✅ | qualquer um |
| `POST/PUT /kanban_items` | ✅ | ✅ | controller usa `require(:kanban_item)` mas auto-wrap resolve |
| `POST/PATCH /labels` | ✅ | ✅ | qualquer um |
| `POST/PATCH /custom_attribute_definitions` | ✅ | ✅ | qualquer um |
| `POST/PATCH /contacts` | ✅ | ⚠️ **drop silencioso** | Controller usa `params.permit(...)` na raiz sem `require(:contact)`. Com wrapper, o auto-wrap não duplica e os campos do body raiz ficam ausentes — o contato é criado com `name` vazio. **USE RAIZ.** |
| `POST/PATCH /conversations` | ✅ | varia | conversa aceita raiz |
| `POST /captain/copilot_threads` | ✅ | n/a | só raiz (`message`, `assistant_id`, `conversation_id`) |
| `POST /voip/settings/create_child_account` | ✅ | n/a | só raiz (`nome`, `login`, `senha`) |

### Quando WRAPPER é obrigatório

Praticamente nunca — exceto se você está testando legacy/curl e quer ser explícito. As tools do MCP geram params com nome `recurso.campo` (ex: `kanban_config.win_reasons`) só pra organizar a UI; no body final qualquer formato roda.

### Listas substituem, não fazem merge

`win_reasons`, `loss_reasons`, `stages`, `linked_conversations`, etc. — quando você manda a lista, ela **substitui** a anterior por inteiro. Pra preservar, leia com GET primeiro e mande a lista completa.

### Estrutura interna das listas

`win_reasons` / `loss_reasons` aceitam array de **objetos** `{id, title}`, NÃO strings:

```json
{
  "win_reasons": [
    {"id": "wr-1", "title": "Preço competitivo"},
    {"id": "wr-2", "title": "Indicação forte"}
  ]
}
```

Regras (conferidas no servidor desde 21/09):

- O `id` é **texto estável** (`"wr-1"`, `"perda-preco"`) — **nunca número**. Número é convertido para texto
  (`7` vira `"7"`), mas o certo é já mandar texto. Motivo cadastrado com `id` numérico derrubava o relatório do
  funil (conta 137, 21/09).
- Como a lista **substitui** a atual, **reenvie os mesmos `id`** dos motivos que já existem. Trocar o `id` de um
  motivo faz os cards já marcados com ele perderem o nome no relatório.
- Recusado com **422** (mensagem diz o formato): lista de textos soltos (`["motivo"]` — antes APAGAVA os motivos da
  conta em silêncio), motivo sem `id`, motivo sem `title`, `id` repetido. O servidor **não inventa** `id`.
- Lista vazia (`[]`) limpa os motivos.

**Marcar o card com o motivo** (`PATCH /kanban_items/{id}`, `item_details` mescla no 1º nível):

```json
{ "item_details": { "status": "lost", "loss_reason": "perda-preco", "reason": "Preço alto" } }
```

`loss_reason`/`win_reason` = o `id` (texto) de um motivo cadastrado; `reason` = o título. Motivo livre (fora da
lista): `loss_reason` nulo e o texto em `reason`.

### Outras listas de OBJETOS — formato conferido no servidor (desde 21/09)

Estes campos são **listas de objetos**. Mandar lista de textos/números soltos, lista misturada (alguns objetos e
alguns textos) ou um objeto solto no lugar da lista é recusado com **422**, e a mensagem mostra o formato certo.
Antes o servidor aceitava, gravava **lista vazia** e respondia 200 — ou seja, apagava a configuração do cliente.

| Ferramenta | Campo | Formato |
|---|---|---|
| `custom_dashboards_create/update` | `widgets` | `[{"widget_type": "conversations_timeseries", "metric": "conversations", ...}]`; dentro de cada bloco, `columns` também é lista de objetos |
| `kanban_config_update` | `global_custom_attributes` | `[{"name": "Origem", "type": "text"}]` (`list_values` é lista de textos) |
| `kanban_config_update` | `checklist_templates` | `[{"name": "Onboarding", "items": [{"text": "Ligar"}]}]` — `items` é lista de objetos |
| `funnels_create/update` | `global_custom_attributes` | igual ao do Kanban |
| `booking_event_types_create/update` | `confirmation_blocks` e `follow_up_schedules_attributes[].blocks` | `[{"type": "text", "content": "Olá"}]` |
| `inboxes_update` | `csat_config.survey_rules` | **objeto** `{"operator": "contains", "values": ["vip"]}` — `values` é lista de textos |

Continua valendo: a lista **substitui** a anterior (leia com GET e reenvie inteira) e `[]` limpa.
Recebeu 422 de formato? **Não repita a mesma chamada**: leia a mensagem, corrija o formato e mande de novo.

### Recusa por PERMISSÃO (401) — o que mudou em 21/09

O servidor responde **401** (não 403) quando o usuário do token não tem a permissão. Não retente; explique ao usuário.

- **Fluxos** (`flows_create/update/destroy/toggle`, duplicar, fixar teste, testar nó): só **administrador** ou cargo com
  **Gerenciar FlowBuilder**. Desde 01/12/2026 o **desenho** do fluxo (`flows_show`) e o histórico (`flow_versions_list/show`)
  também são só de quem gerencia fluxo; `flows_list` (sem o desenho) segue aberto. "Gerenciar Regras de Automação" **não** libera fluxo.
- **Regra geral (01/12/2026): pela API a pessoa só faz o que o cargo dela permite no painel.** Toda ferramenta que recebe o
  número de OUTRO registro confere se quem pede alcança esse registro:
  - **Encaminhar** (`conversations_messages_forward`): vai só para as conversas que a pessoa abre. Resposta
    `{ forwarded, skipped }`; nenhuma permitida = 422.
  - **Reordenar cards** (`kanban_items_reorder`): move só os cards que a pessoa pode editar (até 500 por pedido). Resposta
    `{ reordered, skipped }`; nenhum permitido = 422. Etapa que não é do funil do card é pulada.
  - **Trocar responsável dos cards do funil** (`funnels reassign_agent`): administrador ou **Gerenciar funis**. Resposta
    `{ reassigned, skipped }`.
  - **Ligar conversa a card** (criar card com `item_details.conversation_id`, `link_conversation`): só conversa que a pessoa
    abre; senão 422 `conversation_not_reachable` (mesma resposta para conversa que não existe).
  - **Resposta pronta em blocos** (`send_blocks`): só em conversa que a pessoa abre (401).
  - **Mensagem agendada** (edição pela conversa): não troca de conversa (422) e ignora `inbox_id`; para outra conversa, crie
    uma nova agendada nela.
  - **Criar conversa** (`conversations_create`): se o contato já tem conversa em andamento que o cargo não abre, 422
    `conversation_out_of_reach` com a frase de quem está atendendo; nada é enviado. Não tente de novo: avise o usuário.
  - **Caixa, funil e conversa de destino sempre conferidos:** ação em lote (`inbox_id`), campanha (`inbox_id`), tipo de
    agendamento (`confirmation_inbox_id`), contato criado já com `inbox_id`, contrato (`conversation_id`/`inbox_id`),
    importação e conciliação de vendas do Kanban (`funnel_id`/`inbox_id`) e mover card de funil (`funnel_id`) só aceitam
    caixa de que a pessoa participa, funil que ela enxerga e conversa que ela abre. Fora disso: 404 ou 422, com a mesma
    resposta de "não existe".
  - **Ligações:** `whatsapp_calls_list` devolve só ligações de conversas que a pessoa abre; `voip_calls_list` sem contato
    devolve só as ligações do próprio agente (administrador vê todas); desligar é de quem ligou ou do administrador.
  - **Só administrador ou a caixinha da área:** relatórios de agendamentos, formulários e origem de leads ("Gerenciar
    relatórios"); lista e detalhe da TopSend ("Gerenciar campanhas"); desconectar Linear, Notion e Shopify (administrador);
    criar modelo de pesquisa de satisfação na Meta (administrador).
  - Em pedido com vários itens, `skipped` maior que zero NÃO é erro: diga ao usuário quantos ficaram de fora por falta de acesso.
- **Respostas de formulário** (`lead_forms_responses_list/show`, `lead_forms_stats`, `lead_forms_test_run`): administrador ou
  **Gerenciar Formulários**. As respostas de UM contato continuam em `contacts_form_entries_list`.
- **Mesclar contatos** (`contacts_create_4` — "Mesclar Contatos", `POST actions/contact_merge`): administrador ou **Gerenciar contatos**
  (mesclar apaga uma das fichas). Visitante do chat do site que digitou o e-mail de um cliente fica em ficha separada até a equipe
  vincular: mesclar é vincular. Quem fica (`base_contact_id`) tem de ser o CLIENTE, e confirme com o usuário que a identidade foi
  conferida. Não tem desfazer.
- **Configuração do Kanban** (`kanban_config_update`): motivos de ganho/perda = qualquer usuário; campos do card, checklists e
  `config` = administrador ou **Gerenciar Funis**; webhook e liga/desliga = só administrador. A recusa lista as chaves barradas.
- **Card do Kanban**: `kanban_items_show/update` e os arquivos do card devolvem **404** para card que o usuário não enxerga no
  quadro. Cargo sem opção de Kanban só edita o card dele ou o sem responsável.
- **Tipo de agendamento** (`booking_event_types_update/destroy`): só o dono do link ou administrador.
- **Relatório do Kanban** (`kanban_items` reports): traz `metrics.visibilityScope` — `partial` significa "só os cards que ESTE
  usuário vê". Diga isso ao usuário antes de apresentar o número como total da conta.

## Restrições de formato em campos comuns

Antes de criar/atualizar recurso, lembre dessas regras silenciosas:

### `Label.title` — kebab-case, SEM espaço

Validação: regex `\A[\p{L}\p{N}\-_]+\z` (letras Unicode, números, hífen, underscore). **Espaço quebra**.

```
✅ "lead-emive"
✅ "cliente_premium"
✅ "vip"
❌ "Lead Emive"        → 422 "Title nao e valido"
❌ "Lead/Indicação"    → 422
```

Recomendação: usar kebab-case (`lead-emive`). Na UI o usuário vê o título como digitado.

### `CustomAttributeDefinition.attribute_key` — snake_case (slug)

Aceita: letras, números, underscore, hífen e ponto. Sem espaço. Convenção: snake_case (`motivo_de_ganho`, `data_de_nascimento`).

### Phone numbers — formato E.164

`+<código país><DDD><número>`. Brasil: `+5511999999999` (13 dígitos com 9). Sem espaços, sem parênteses, sem hífen.

WAHA tem endpoint `/integrations/waha/check_phone?phone=+55...` que retorna o número CORRIGIDO (especialmente útil pra fixar o 9º dígito BR). O valor de `phone` é sempre E.164 (`+55...`) — nunca um id interno `@lid` (o servidor WAHA 2026.8+ responde com `@lid`, e o sistema traduz pelo campo `pn`).

### `funnel.stages` — keys snake_case

```json
{
  "novo_lead": {"name": "Novo Lead", "color": "#3b82f6", "position": 1}
}
```

A KEY é o slug interno (`novo_lead`). O `name` é o que aparece na UI ("Novo Lead"). Slug não pode ter espaço — use underscore.

### `KanbanItem.linked_conversations` — array de objetos

```
✅ [{"display_id": 123}, {"display_id": 456}]
❌ [123, 456]   → TypeError no as_json (já causou bug em produção)
```

## Paginação

### Query params padrão

- `page` (int, 1-indexado, default 1) — **sempre respeitado**
- `per_page` (int, máximo 100 clamp server-side) — **page-size é por-endpoint e às vezes FIXO**

> **Atenção: vários endpoints IGNORAM `per_page` e usam um tamanho fixo.** Exemplos confirmados:
> - **Conversas** (`conversations_list`): 25 — pelo conector, `per_page` é ignorado.
> - **Contatos** (`contacts_list`): 15 — pelo conector, `per_page` é ignorado.
> - **Cards do Kanban** (`kanban_items_list`): 50 — pelo conector, `per_page` é ignorado.
> - **Busca de mensagens** (`messages_search`): 20 fixo.
>
> Nesses casos, NÃO confie em `per_page` pra trazer 100 de uma vez — pagine via `page`
> (`page=1`, `page=2`, ...) e use `meta.total_count` pra saber quando parar.
>
> **Programa que usa a chave de API direto** (sem o conector) é diferente: nessas listas `per_page` vale até 100 (só aumenta a
> página; abaixo do padrão é ignorado) e `messages?before=` traz 100 por vez. Quem escreve um programa assim deve parar só
> quando a página vier vazia, nunca porque veio menos do que pediu.

### Resposta típica

```json
{
  "data": [ ... ],
  "meta": {
    "current_page": 1,
    "total_pages": 5,
    "total_count": 142,
    "has_more": true
  }
}
```

Ou para listas grandes (cursors):

```json
{
  "data": [ ... ],
  "meta": {
    "before": "...",
    "after": "...",
    "has_more": true
  }
}
```

### Estratégia recomendada

- Para listar tudo: **NÃO** itere infinitamente. Quando o endpoint respeita `per_page`, `per_page=100` + 1 página é geralmente suficiente. Quando o page-size é FIXO pelo conector (conversas=25, contatos=15, cards=50, busca de msg=20), pagine por `page` e pare ao bater `meta.total_count`.
- Para "quantos X tem": prefira endpoints `meta` ou `count`.
- Para encontrar X específico: prefira `search` ou `filter` (server-side).

## Filtros

### Por query string (simples)

```
?status=open&priority=high&assignee_type=me
```

### Por POST body (complexo, multiplos campos)

`POST /api/v1/accounts/X/conversations/filter`
```json
{
  "payload": [
    { "attribute_key": "status", "filter_operator": "equal_to", "values": ["open"] },
    { "attribute_key": "labels", "filter_operator": "equal_to", "values": ["urgente"] }
  ]
}
```

`status` e `priority` vao pelo NOME (`open`, `resolved`, `pending`, `snoozed`, `muted`, `all`; `low`, `medium`, `high`,
`urgent`). O numero do banco tambem e aceito (status 0-4, priority 0-3), mas prefira o nome. Valor que nao existe responde
422 dizendo o campo (14/12/2026).

### Operadores aceitos

- `equal_to` / `not_equal_to`
- `contains` / `does_not_contain`
- `is_present` / `is_not_present`
- `is_greater_than` / `is_less_than`
- `is_in` / `is_not_in` (arrays)
- `includes` / `excludes` (relacionamentos)
- `before` / `after` (datas)

### Atributos personalizados — operadores por TIPO (2026-08-07)

Vale pra automações, filtro avançado de conversas/contatos e busca "+ Filtro" (motor compartilhado):

| Tipo do atributo | Operadores aceitos |
|---|---|
| texto / link | equal_to, not_equal_to, contains, does_not_contain, is_present, is_not_present |
| lista | equal_to, not_equal_to, is_present, is_not_present |
| número / data | equal_to, not_equal_to, is_present, is_not_present, is_greater_than, is_less_than |
| moeda / porcentagem / hora / data+hora | equal_to, not_equal_to, is_present, is_not_present, is_greater_than, is_less_than |
| sim/não (checkbox) | equal_to, not_equal_to, is_present, is_not_present |

- Em atributo de LISTA, `equal_to` com vários `values[]` casa QUALQUER um deles (multi-seleção).
- NUNCA use `contains` em número/data/checkbox — o backend rejeita (cast inválido).
- Moeda e porcentagem são castados como número, hora como hora e data+hora como data —
  por isso desde 30/07 (filtros) e 07/08 (automações) esses quatro tipos também aceitam
  `is_greater_than` / `is_less_than`. Base técnica: `FilterService::ATTRIBUTE_TYPES` casta
  currency/percent como `numeric`, time como `time` e datetime como `date`; `coerce_lt_gt_value`
  aceita numeric/date/time. Tipo NOVO de atributo sem entrada em `ATTRIBUTE_TYPES` quebra o
  filtro com erro de sintaxe SQL (não "não acha nada") — a entrada é obrigatória no mesmo commit.

> **Contatos — busca parcial por nome/ID externo:** no `POST /contacts/filter`, os campos `name` e
> `identifier` aceitam `contains` / `does_not_contain` (match parcial, case-insensitive). Use isso
> pra "contatos cujo nome contém X" sem precisar do valor exato.

## Formatos de Data

### Quando enviar (input)

- **Preferir ISO 8601 com timezone:** `"2026-05-18T14:32:00-03:00"`
- **Unix timestamp em segundos** funciona em endpoints de reports
- Datas sem timezone → assumido `America/Sao_Paulo`

### Quando receber (output)

- Campos `*_at` (created_at, updated_at): ISO 8601 com timezone
- Campos `last_activity_at`, `waiting_since`: **Unix timestamp em SEGUNDOS** (não milissegundos)
- Sempre confira: se número, é Unix; se string, é ISO

### Timezone

- Default: `America/Sao_Paulo` (UTC-3, sem DST atualmente)
- A CONTA tem fuso próprio (2026-07-21): Configurações > Conta, gravado em
  `custom_attributes.timezone` (IANA, ex. `America/Manaus`) via atualização da conta —
  vem no topo do payload da conta (`timezone`). Caixas novas e o FlowBuilder herdam.
  Valor inválido é DESCARTADO em silêncio — confirme com um GET depois de gravar.
- Pra evitar bugs, sempre passe timezone explícito

### Custom attributes de data/hora — formato canônico (2026-07-06)

- Atributo tipo `date`: valor canônico é **data pura ISO** `"YYYY-MM-DD"` (sem hora/fuso).
  Os atributos de integrações (`lt_first_visit_at`/`lt_last_visit_at`, `ca_invoice_created_at`/
  `ca_invoice_updated_at`, os 6 `omie_*` de data, `booking_date`, `eclinica_*_data`) passaram a
  gravar nesse formato — comparações `greater_than`/`less_than` em filtro/condição funcionam.
  Registros gravados ANTES de 06/07/2026 podem estar no formato antigo (timestamp completo ou
  `DD/MM/AAAA`) até os rakes de backfill rodarem.
- Atributo tipo `time` (**Hora, novo**): valor canônico é `"HH:MM"` **24h** (ex: `"14:30"`),
  SEM data e SEM fuso embutido — o fuso mora na definição do atributo (`attribute_timezone`,
  escolhido na criação, default `America/Sao_Paulo`).
- Atributo tipo `datetime` (**Data e Hora, novo 2026-07-18**): valor canônico é **ISO 8601 com
  offset do fuso do atributo**, ex. `"2026-07-18T14:55:00-03:00"`. O fuso mora na definição
  (`attribute_timezone`, default `America/Sao_Paulo`) e define o offset gravado. Um "porteiro" no
  backend NORMALIZA qualquer entrada na escrita (UTC `Z`, outro offset, `DD/MM/AAAA HH:MM` BR,
  AM/PM, unix timestamp) pro fuso do atributo — você pode gravar em vários formatos que ele
  converte. Exibição humana (mensagens, painel): `"DD/MM/AAAA - HH:MM"`. Em condições/filtros o
  valor comparado é o ISO cru (não formatado). Diferença dos 3: `date`(5)=`"YYYY-MM-DD"` dia
  literal sem fuso; `time`(9)=`"HH:MM"` só hora; `datetime`(10)=data+hora ISO com offset.

## Códigos HTTP

### Sucesso

| Código | Significado |
|---|---|
| `200` OK | Sucesso, body com dados |
| `201` Created | Recurso criado, body com o novo recurso |
| `202` Accepted | Aceito pra processamento async (Sidekiq) |
| `204` No Content | Sucesso sem body (ex: DELETE) |

### Erros do cliente

| Código | Significado | O que fazer |
|---|---|---|
| `400` Bad Request | Parâmetros mal formados | Confira sintaxe |
| `401` Unauthorized | Token inválido/expirado **ou usuário sem a permissão** (o LionChat recusa permissão com 401, não 403) | Reporte ao usuário (não retente) |
| `403` Forbidden | Sem permissão (papel insuficiente) | Reporte (não retente) |
| `404` Not Found | Recurso não existe (ou de outra conta) | Confira ID |
| `422` Unprocessable Entity | Validação falhou | Leia mensagem, corrija |
| `429` Too Many Requests | Rate limit | Espere 60s antes de retentar |

### Erros do servidor

| Código | Significado | O que fazer |
|---|---|---|
| `500` Internal Server Error | Erro inesperado | Retente 1x com backoff |
| `502/503/504` | Servidor indisponível | Retente com backoff exponencial |

## Tratamento de erros padrão

Body de erro típico:

```json
{
  "error": "Validation failed",
  "errors": {
    "name": ["can't be blank"]
  }
}
```

Ou simples:

```json
{
  "error": "Conversation not found"
}
```

Ou com código:

```json
{
  "error_code": "agent_no_funnel_access",
  "message": "Agente sem acesso ao funil"
}
```

## Idempotência

| Método | Idempotente? | Significado |
|---|---|---|
| `GET` | ✅ Sim | Pode retentar livremente |
| `HEAD` | ✅ Sim | Idem |
| `PUT`, `PATCH` | ✅ Sim | Atualizar 2x dá mesmo resultado |
| `DELETE` | ✅ Sim | Apagar 2x → primeiro OK, segundo 404 (ainda idempotente em efeito final) |
| `POST` | ❌ Geralmente NÃO | Criar 2x cria 2 registros |

**Estratégia:** GET pode retentar. POST que falha → confirmar via GET se foi criado antes de retentar.

## Rate Limiting

| Limite | Padrão | Janela |
|---|---|---|
| Por IP global | 3000 reqs | 1 min |
| Por token API (writes) | 600 reqs | 1 min |
| Por token API (reads) | 1200 reqs | 1 min |
| Loop detection | 10 reqs idênticas | 10 seg |

**Limites por rota contam por quem pede (desde 09/11/2026).** Busca de contatos (100/min), subir arquivo (60/h),
disponibilidade de atendentes (30/min), contadores das conversas (30/min) e relatórios por pessoa (100/min) contam por
CHAVE de API em cada conta, não pela conta inteira: outra integração ou um estranho não esgota a sua cota. Os totais da
conta (relatórios 1000/min, enviar conversa por e-mail 1000/h, `check_phone` 1000/dia, disparo de conversão 100/h, evento
de teste do pixel 10/min) somam todos os pedidos AUTENTICADOS da própria conta. A resposta continua 429 com `Retry-After`.

Quando rate-limited:
- Status `429 Too Many Requests`
- Header `Retry-After` indica em quantos segundos voltar

**NÃO entre em loop de retry.** Espere o tempo, retente 1x. Se falhar de novo, reporte.

## Endpoints especiais

### Bulk actions

`POST /bulk_actions` aceita arrays de IDs. **Máximo 300 IDs por chamada** (`MAX_BULK_IDS`, desde
2026-05-15). Acima disso o servidor recusa com `422` + `code: "bulk_ids_limit_exceeded"` — quebre em
chamadas de 300.

`fields.assignee_id`, `fields.team_id` e `fields.inbox_id` têm de ser da conta. Fora disso a resposta é
`422` `Invalid <campo>` e nada é aplicado. Para tirar o responsável ou o time, mande `null` ou `0`. A caixa
não aceita vazio: sem caixa, a conversa não envia nem recebe.

**Exceção:** contato com `select_all: true` (agir sobre TODOS os contatos do filtro) **não tem teto** —
o servidor resolve pelo próprio filtro (`query` / `labels_filter`), em lotes no fundo, e não usa `ids`.

```json
{
  "type": "Conversation",
  "ids": [1, 2, 3, ...],          // max 300
  "fields": { "assignee_id": 6 }  // conversa: status, assignee_id, team_id, inbox_id, captain_assistant_id
}
```

**⚠️ `action_attributes` NÃO EXISTE.** O servidor não lê esse campo em lugar nenhum (só aparece em
comentário de TODO no código). Mandar a mudança por ali devolve **200 OK e não faz absolutamente nada** —
falha silenciosa, sem erro na tela. Conversa se altera por `fields` (+ `labels: {add:[], remove:[]}` e
`snoozed_until`). Em conversa o `action_name` é **ignorado**; ele só tem efeito em **contato**, onde
`"delete"` apaga os contatos (sem ele, o que vale é `labels: {add: []}`).

### Search (overhaul 2026-06-10)

`GET /search?q=texto` — busca cross-entidade (conversations, contacts, messages, articles, kanban_items)

`GET /search/contacts?q=texto` — só contatos (idem `/search/conversations`, `/search/messages`, `/search/articles`, `/search/kanban_items`)

**FRASE ÚNICA (desde 2026-11-15) — `q` em texto NÃO é mais partido por espaço.** O texto é procurado
inteiro, como está e na ordem: `q=maria silva` acha "Maria Silva Santos"; NÃO acha "Maria Aparecida
da Silva" (nome no meio) nem "Silva Maria" (ordem trocada). Não monte `q` com palavras soltas
esperando E. Mande o trecho que você espera ver escrito, ou só o primeiro nome / só o sobrenome.
Telefone com espaço, traço ou parênteses é um número só (`62 99999-1234`). Frase com letra E número
(`maria 2026`, `ana446@empresa.com`, `LC-2026`) procura só o texto, inteiro. A comparação "só pelos dígitos" vale
apenas quando não há nenhuma letra (telefone, CPF, CNPJ). A busca lê o conteúdo dos campos, nunca o nome deles.

**Vários trechos com E:** só pela lista `q[]` da API direta (`q[]=maria&q[]=silva`), cap de 5 itens —
cada item é uma frase e todos precisam bater (cada um mantém seu OU entre campos). As ferramentas
`lionchat_search_*` do conector mandam `q` como TEXTO (uma frase): para achar "Maria Aparecida da
Silva" por elas, busque só `maria` ou só `silva` e confira o nome completo nos resultados.

Artigos (`/search/articles`) também: o trecho digitado, junto e na ordem, no título, na descrição ou no texto.

**PISO E NÚMERO CURTO — leia antes de concluir "não existe".**

| Busca | O que acontece |
|---|---|
| `q=Bo` | **Vazio** (palavra com menos de 3 caracteres). Não é erro: vem a lista vazia e `<seção>_min_term: true` |
| `q=Bor` | Busca normal |
| `q=jo s`, `q=a b`, `q=62 99` | **Vazio**: frase com espaço precisa de 3 letras ou números SEGUIDOS em algum ponto |
| `q=424` | Busca normal em tudo (3+ dígitos) |
| `q=42` | Acha **só a conversa nº 42 e o card nº 42**. Contatos, mensagens e artigos voltam vazios com `contacts_min_term` / `messages_min_term` / `articles_min_term` = `true` |
| `q=zq` + `contact_filters=[...]` | Vazio. O texto abaixo do piso **invalida a busca inteira**, mesmo com filtro junto |

**Sinal por seção (novo 2026-11-15):** cada resposta traz `contacts_min_term`, `messages_min_term`,
`articles_min_term`, `conversations_min_term` e/ou `kanban_min_term`. `true` = AQUELA seção **não
procurou**. `/search` (tudo) traz os cinco.

**Consequência prática:** resultado vazio com `<seção>_min_term: true` **não significa que o registro
não existe** — significa que a busca não rodou. Nunca responda "não encontrei esse contato" nessa
situação. Ou complete o termo, ou pergunte o nome inteiro, ou use `/contacts/filter` com
`filter_operator: "contains"`, que não tem esse piso.

Sem `q` e só com filtros estruturados continua funcionando normalmente (contrato antigo, busca só
por condições) — o piso só descarta termo de texto curto, não o pedido inteiro.

**Busca cadastral:** CPF/CNPJ/RG/endereço/profissão entram na busca de contatos e conversas, com
match por dígitos que ignora pontuação (`31.104.475/0001-51` == `31104475000151`; mín 3 dígitos).
Telefone idem. Cards do Kanban são achados pelo contato/conversa vinculados.

**Filtros estruturados:** params `conversation_filters`, `contact_filters`, `kanban_filters`
(JSON-string na query) aplicam condições no mesmo formato dos endpoints `/filter` — mesma
validação (allowlist de chaves, operadores por tipo, cap 10 condições). Payload inválido = 422.

```
GET /search/conversations?q=pix&conversation_filters=[{"attribute_key":"status","filter_operator":"equal_to","values":["open"]}]
```

### Filtro de contatos por registros vinculados (2026-06-10)

`POST /contacts/filter` ganhou 3 chaves novas que acham o CONTATO pelo que aconteceu com ele:
- `conversation_search` — por conversa vinculada (status/etiquetas/caixa)
- atributos da conversa — condição com `custom_attribute_type: "conversation_attribute"`
- `kanban_card` — por card vinculado (funil/etapa/prioridade/status)
Combináveis com E/OU e salváveis como segmento (custom_filters).

### Segmento de contatos é da CONTA (2026-10-22)

`custom_filters` com `filter_type: contact` (segmento) passou a ser da conta inteira: todos veem e usam (quem tem o
menu Contatos no cargo). Criar, editar e apagar segmento = administrador ou cargo com `contact_manage`,
`campaign_manage` ou `automation_manage` — sem isso, 401. Quem criou não ganha direito extra; a resposta traz
`user_id`/`user_name` ("criado por", pode vir nulo) e `can_manage`. Relatórios (`report`) continuam pessoais; pastas de
conversa (`conversation`) são pessoais até um administrador compartilhar (seção seguinte). `filter_type` é IGNORADO no update (não dá para trocar o tipo). Regra vazia ou
incompleta = 422. Segmento usado por campanha programada não pode ser apagado (422 citando a campanha). Segmento serve
de público de campanha (`{type: 'Segment', id}`) — ver a receita de campanha nas instruções.

### Segmento de EMPRESAS e lista filtrada (2026-11-11)

Ferramentas: `lionchat_companies_filter` (lista filtrada) e `lionchat_custom_filters_*` com `filter_type: company`
(segmento). Para ver as empresas de um segmento salvo, mande o `query.payload` dele para `lionchat_companies_filter`.

`custom_filters` com `filter_type: company` = segmento da aba Empresas, da conta inteira (como o de contatos). Qualquer
administrador ou atendente com o menu Empresas visível cria, edita e apaga; módulo Empresas desligado = 403. NÃO serve de
público de campanha. A lista filtrada é `POST companies/filter` com o mesmo `payload` do filtro de contatos; campos:
`name`, `domain`, `legal_name`, `cnpj`, `phone`, `email`, `city`, `state`, `contacts_count`, `created_at`,
`last_activity_at` e atributos de empresa com `custom_attribute_type: company_attribute`. Texto é comparado sem maiúscula
e sem acento; telefone só pelos números; CNPJ por letras e números, sem pontuação e sem diferença de maiúscula (aceita o CNPJ com letras da Receita); "diferente de" traz a empresa sem o campo. Campo/operador desconhecido = 422.

### Pasta de conversa compartilhada (2026-10-27)

Pasta de conversa (`filter_type: conversation`) com `shared: true` aparece para TODA a conta, com o ícone de
compartilhar. Só administrador cria, edita, compartilha, descompartilha ou apaga (sem isso, 401); o atendente vê e
usa, mas não edita. Cada pessoa vê dentro dela SÓ as conversas que já pode ver — a pasta não abre acesso. Regras:

- Só mande `shared` para MUDAR o compartilhamento. `shared: false` numa compartilhada a transforma em pasta pessoal de
  quem mandou (some para os outros). `shared` nulo = 422. Segmento e relatório não podem ser compartilhados (422).
- Compartilhada precisa de pelo menos uma condição (422 sem nenhuma).
- `query.sort_by` de uma compartilhada é a ordem PADRÃO de todos. A troca de ordem feita dentro da pasta pela tela vale
  só para quem trocou e não é gravada.
- Em compartilhada criada por outra pessoa, `user_id`/`user_name` vêm nulos.
- "Quem está vendo": condição `{"attribute_key": "assignee_id", "filter_operator": "equal_to", "values": ["current_user"]}`
  mostra a cada pessoa as conversas DELA. Vale também em `lionchat_conversations_filter` e nos `conversation_filters` das
  buscas. Texto em `assignee_id` que não seja número nem `current_user` = 422. Automação NÃO aceita `current_user` (422).
- Apagar uma compartilhada tira a pasta de todos. Pessoa removida da conta não leva a compartilhada que criou.

### Exportação de contatos (2026-06-10)

`POST /contacts/export` (chega por e-mail) agora sai COMPLETO: cadastral achatado (16 colunas),
etiquetas, empresa/cidade/país, atributos do contato e da conversa (prefixos contato_/conversa_),
última conversa (nº/status/caixa/responsável/etiquetas/data) e card Kanban (funil/etapa/prioridade/
status/valor). Filtros/segmento aplicados valem na exportação. Passar `column_names` explícito
mantém o comportamento antigo (só as colunas pedidas).

### Limites de upload

`GET /upload_limits` retorna o teto em MB por tipo (`image`, `video`, `audio`, `document`,
`fallback`). Consulte 1x antes de subir anexo grande — evita 422 no meio do fluxo.

**Desde 15/08/2026 o TIPO não rejeita mais anexo de mensagem** — a validação passou a ser só de
tamanho. Tipo sem balde próprio (nem imagem, nem vídeo, nem áudio) cai no balde de **documento**,
que é o maior. Ou seja: `upload_limits` continua sendo a única fonte dos tetos, mas a resposta
"esse formato não é aceito" deixou de existir nesse caminho. Os caminhos que **continuam** com
lista fechada de tipos são o upload por URL (`/upload` com `#validate`, usado no teste de mídia do
FlowBuilder) e o chat interno da equipe.

### Webhooks de saída — evento novo (2026-06)

`inbox_updated` entrou na lista de eventos assináveis (`webhooks_create/update`): dispara quando
uma caixa de entrada é autorizada/reautorizada. Entrega só pra quem assinou o evento.

### Webhooks de saída — avisos de erro (2026-11-18)

Três eventos novos assináveis em `webhooks_create/update`:

| Evento | Quando sai |
|---|---|
| `tool_execution_failed` | ferramenta da IA terminou com erro, tempo esgotado ou dado obrigatório faltando (também no Testar do editor, com `test: true`) |
| `flow_execution_failed` | fluxo parou com erro |
| `automation_execution_failed` | a regra falhou, uma ação falhou ou a mensagem da automação não foi entregue de vez |

- O aviso sai **só para o webhook**: não existe gatilho de fluxo ou automação para erro (de propósito: um erro não
  pode gerar outro erro dentro do LionChat). Para mandar a um grupo de WhatsApp, use um sistema de fora (n8n) ou uma
  caixa sem IA, fluxo e automação ligados.
- Pacote: `event`, `event_id` (estável; descarte repetido por ele), `test`, `account`, `source` (ferramenta, fluxo ou
  automação), `execution` (com o bloco ou a ação que falhou), `error.message`, `input`, `variables`, `steps`,
  `conversation` (`id` = número da tela), `contact`, `truncated`, `redacted`, `dashboard_url`.
- Dados do cliente vão inteiros (CPF, telefone, endereço). Chaves secretas da conta nunca vão (viram
  `[segredo da conta]`). Campo acima de 16 KB chega cortado e listado em `truncated`.
- Mensagem da automação que o sistema ainda vai tentar de novo só gera aviso se continuar sem entrega depois das novas
  tentativas (cerca de 70 min).

### Webhook Universal (entrada) — arrays no mapeamento (2026-06)

O `field_mapping` do webhook personalizado aceita caminhos com índice de array:
`messages.0.content`, `itens.1.sku`. Limites do achatamento: profundidade 5, 10 itens por array,
500 chaves no total. O mapeamento é POSICIONAL — se a ordem do array variar entre eventos, o
mesmo caminho captura valores diferentes. Campo `flow_id` na criação liga o webhook a um flow
(webhook embutido — ver resource de fluxos).

**Destino "atributo da CONVERSA" no `field_mapping` (2026-08-21 — entra com o próximo deploy do
app depois de 21/08/2026):** além de `contact_attr_<chave>`, o valor de um campo pode ser
`conversation_attr_<chave>` — vale no Webhook Universal, no webhook embutido de flow E no formulário
do Meta Lead Ads (mesmo mapeador). O atributo é gravado na conversa que a automação/fluxo mapeado
ABRIR para aquele lead (sem automação/fluxo não nasce conversa e o valor é descartado). Serve pro
que muda a cada atendimento (produto comprado agora, valor, formulário de hoje); no contato a 2ª
compra apaga a 1ª.

Regras do gravador (valem pra Webhook Universal, Meta Lead e os 9 gateways de pagamento):
- **Chave reservada é recusada**: as `captain_*` (caderno da IA) e as de sistema `imported_from`,
  `import_digits`, `mail_subject`, `type`, `in_reply_to`, `initiated_by`, `auto_reply`,
  `original_channel_type`, `conversation_language`, `agent_reply_time_window`, `conference_sid`,
  `call_status`, `tiktok_capabilities`, `captain_media_asset_id`. Nunca mapeie pra elas —
  `imported_from` sobrescrita fazia a conversa SUMIR das telas.
- **Converte pelo TIPO do atributo** (data em formato brasileiro, decimal com vírgula ou ponto,
  sim/não) e **descarta** o que não entende — texto num atributo de Número não é gravado (e não dá
  erro: aparece só no log do servidor). Confira o tipo em `custom_attributes_list` antes de mapear.
- **Silencioso**: atributo gravado por integração NÃO dispara automação, flow nem webhook de saída.
- **Origem do lead (30/12/2026)**: quando os dados mapeados para a conversa trazem campanha (`utm_*`, código de clique de anúncio), a conversa
  já nasce com a plataforma de origem, sem esperar o cliente responder. Sem dado de campanha, nada é preenchido. Origem que já existe, ou escolhida à mão,
  não muda.

**Telefone (30/12/2026):** número de fora do Brasil escrito com `+` e o código do país (`+1 305 555 0100`) entra como veio. Sem o `+`, ou em países cujo
número tem a mesma forma de um brasileiro (Chile, Peru, Dinamarca, Noruega, Singapura e fixo da Espanha), continua sendo lido como brasileiro.

**Envio repetido (30/12/2026):** se o sistema que manda o lead incluir no pacote um `lionchat_submission_id` próprio de cada envio (16 a 64 letras,
números ou hífen), mandar o mesmo de novo em até 30 dias responde `{"status": "duplicate", "event_id": <o primeiro>}` e não cria outro lead.

**Site WordPress ligado pelo plugin (30/12/2026):** aparece na mesma lista (`lionchat_ecommerce_webhooks_list`) com `site` preenchido e com `token` e
`webhook_url` **vazios. Isso é o esperado, não é defeito**: o plugin se liga por um botão e não usa endereço para colar. Não dá para criar essa ligação pela
API: a pessoa clica em conectar dentro do plugin, no WordPress. Depois, cada formulário do site é um valor de `known_event_values`, e o que ele dispara
fica em `event_automation_mapping`. Quem não é administrador, mas pode gerenciar automações ou fluxos, vê e edita só essas linhas; nelas, escolher automação
exige a permissão de automações, e campo do sistema não pode ser mapeado (422 com o motivo).

### Import de histórico do WhatsApp Cloud (2026-06)

Caixas WhatsApp Cloud API podem importar o histórico de conversas via QR Code. Tools sob
`/inboxes/:inbox_id/whatsapp_history`:

- `lionchat_inboxes_whatsapp_history_start` — `POST` com param `days` (quantos dias de histórico
  puxar). Inicia o processo.
- `lionchat_inboxes_whatsapp_history_status` — `GET`, retorna `{state, qr, days, progress, stats,
  error}`. Estados na ordem: `idle` → `scan_qr` → `importing` → `migrating` → `cleaning` →
  `done` (ou `failed`). Quando `state = scan_qr`, o campo `qr` traz o código pra escanear.
- `lionchat_inboxes_whatsapp_history_cancel` — `POST`, aborta o import em andamento.

**Gates:** admin-only + feature flag `qr_history_import`. SÓ funciona em caixa WhatsApp Cloud API
(`Channel::Whatsapp`) — não confundir com a importação de histórico do WAHA (QR Code não-oficial),
que é outro mecanismo.

### Ver histórico anterior do contato (2026-06)

Dentro de uma conversa há um botão que mostra as CONVERSAS ANTERIORES do mesmo contato NA MESMA
caixa. Não há endpoint novo pra isso — pra reproduzir via API, liste as conversas do contato
filtrando pelo `inbox_id` (`conversations_list` / `conversations_filter` por contato + caixa).

## Headers úteis pra mandar

- `Accept: application/json` (sempre)
- `Content-Type: application/json` (ao mandar body)
- `User-Agent: nome-da-IA` (ajuda no debug do nosso lado)

## Headers úteis pra ler na resposta

- `X-Total-Count`: total de itens (em listagens)
- `Link`: paginação cursors (RFC 5988)
- `X-RateLimit-Remaining`: quantas chamadas restam no minuto
- `X-RateLimit-Reset`: timestamp Unix de reset

## Endpoints públicos vs autenticados

### Públicos (sem token)
- `/api/v1/widget/*` — widget de chat ao vivo (auth via `website_token` query)
- `/api/v1/inboxes/:inbox_identifier/contacts/*` — API pública pra criar contatos (Client API)
- `/api/v1/booking/:public_id` — agendamentos públicos

### Privados (token obrigatório)
- Todo o resto em `/api/v1/accounts/:account_id/*`

Pra você via MCP: você sempre tem token. Os endpoints públicos raramente são úteis no seu fluxo.

## Versionamento

- `/api/v1/*` — estável, breaking changes em V2 hipotético
- `/api/v2/*` — funcionalidades novas / breaking changes (poucas hoje: reports principalmente)

## Lições importantes

1. **Sempre escopa por account_id** — esse é o filtro mais importante. Não pule.
2. **Use endpoints específicos sobre genéricos** — `lionchat_conversations_search` é melhor que listar tudo e filtrar.
3. **Trate erros gracefully** — não retente 401/403/422 (são erros permanentes). Retente só 5xx e 429 com backoff.
4. **Cache não existe na API** — toda chamada hit no banco. Se chamar 100x a mesma coisa, pesa.
5. **`per_page` MAX é 100** — independente do que você pedir. Server-side clamp.
