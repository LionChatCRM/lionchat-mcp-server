# Filtros e Relatórios — Guia Completo

Como filtrar conversas, contatos e cards do Kanban com precisão, e como montar relatórios por
período/atendente/etapa/valor sem tentativa e erro. Tabelas extraídas do código da plataforma
(2026-07-24) — operador fora da lista da chave retorna **422 "Operador inválido"**.

## Os DOIS padrões de transporte de filtro (não confundir)

| Padrão | Onde | Como enviar |
|---|---|---|
| **A — array no BODY** | `conversations_filter`, `contacts_filter`, `audience`/`exclusion` de campanhas | Array NATIVO de objetos no parâmetro (`payload`, `audience`, `exclusion`) |
| **B — JSON-string na QUERY** | `*_custom_attribute_filters` do Kanban, `conversation_filters`/`contact_filters`/`kanban_filters` das buscas | STRING com o JSON serializado (`"[{\"attribute_key\":...}]"`) |

Regra de bolso: ferramenta POST de filtro = array nativo; parâmetro de filtro em ferramenta GET =
JSON-string. NUNCA mande array-de-objetos em parâmetro de query. (Desde 03/12/2026 o conector converte em texto JSON
se você mandar objeto ou lista de objetos num parâmetro de query; mesmo assim, prefira mandar o texto.)

## Filtro "Filtros" dos relatórios padrão — `report_scope` (03/12/2026)

O mesmo filtro do botão "Filtros" das telas de relatório. Parâmetro `report_scope` (JSON-string, padrão B) aceito por:
`lionchat_reports_summary`, `lionchat_reports_list_5` (série), `lionchat_reports_drilldown`, os CSV
(`lionchat_reports_list_7/8/9/10/12`), `lionchat_reports_list` a `_4` (summary_reports por agente/time/caixa/etiqueta/
canal), `lionchat_reports_list_16`/`_17` (ao vivo), CSAT (`lionchat_csat_list/metrics/download`), SLA
(`lionchat_sla_list_1/metrics/download`), Kanban (`lionchat_kanban_items_list_3` e `_shared_sales`), Origem
(`lionchat_lead_origin_reports`), Agendamentos (`lionchat_booking_reports`), Jornada (`lionchat_journey_funnel_reports`)
`lionchat_reports_sent_messages`, `lionchat_reports_sent_messages_by_template` e `lionchat_reports_conversation_starters`.

Condição: `{attribute_key, filter_operator, values, custom_attribute_type, query_operator}`. "e" liga mais forte que
"ou" e o `query_operator` fica na condição ANTERIOR (formato do painel). Teto: 20 condições.

| Chave | Operadores | O que conta no período |
|---|---|---|
| `inbox_id`, `team_id` | equal_to, not_equal_to | caixa da conversa; time ATUAL da conversa (não há histórico de troca de time) |
| `labels` (título) | equal_to, not_equal_to | etiqueta COLOCADA dentro do período |
| `origin_platform`, `origin_paid` | equal_to, not_equal_to | origem gravada no nascimento da conversa |
| `phone_prefix` | starts_with | telefone do contato (ex.: `"+5515"`) |
| `card_funnel_stage` | equal_to, not_equal_to | `values`: `"funnel:<id>"` ou `"stage:<id>:<etapa>"`; card que ENTROU no funil/etapa no período |
| atributo personalizado | conforme o tipo (equal_to, not_equal_to, contains, is_present, is_greater_than...) | `custom_attribute_type` = `conversation_attribute` ou `contact_attribute`; conta quem MUDOU para o valor dentro do período (histórico desde 12/09/2026: período que começa antes disso não aceita atributo) |

Regras:
- Só vale para quem vê relatório. Para atendente sem acesso o filtro é IGNORADO (o número dele nunca sai recortado).
- Formato errado, chave desconhecida ou filtro pesado demais para o período = **422** com o motivo. Diminua o período.
- Kanban: recorta pela conversa principal do card (card sem conversa sai). O atributo do CARD vai à parte, em
  `card_custom_attribute_filters` (+ `custom_attribute_match`), pelo valor ATUAL do campo.
- Origem: lead órfão (contato sem conversa) sai. Agendamentos: compromisso sem conversa sai.
- Jornada: vale para a PESSOA. Telefone e atributo do contato contam no contato; os outros campos contam quando a pessoa
  tem uma conversa que bate (o negativo vira "nenhuma conversa bate").
- Relatórios personalizados (`custom_dashboards`) NÃO recebem este filtro.

Exemplo (conversas da caixa 3 de quem é do DDD 15):
`report_scope = "[{\"attribute_key\":\"inbox_id\",\"filter_operator\":\"equal_to\",\"values\":[3],\"query_operator\":\"and\"},{\"attribute_key\":\"phone_prefix\",\"filter_operator\":\"starts_with\",\"values\":[\"+5515\"]}]"`

## 1. Conversas — `lionchat_conversations_filter`

`payload` = array de condições `{attribute_key, filter_operator, values[], query_operator:'and'|'or',
custom_attribute_type?}`. Ordenação FIXA `last_activity_at DESC`, 25/página (param `page`).
E/OU é encadeado condição a condição (sem parênteses).

| attribute_key | Operadores |
|---|---|
| `status` (open/resolved/pending/snoozed, aceita 'all') | equal_to, not_equal_to |
| `chat_type` (individual/group/channel/broadcast/status) | equal_to, not_equal_to |
| `priority` | equal_to, not_equal_to |
| `assignee_id` (atendente), `inbox_id`, `team_id`, `campaign_id`, `captain_assistant_id` (IA), `labels` | equal_to, not_equal_to, is_present, is_not_present |
| `display_id` | equal_to, not_equal_to, contains, does_not_contain (o `contains`, busca por trecho do número, passou a funcionar de verdade em 2026-07-25 — antes dava erro de banco) |
| `referer`, `mail_subject` | equal_to, not_equal_to, contains, does_not_contain |
| `browser_language`, `conversation_language` | equal_to, not_equal_to |
| `created_at`, `last_activity_at` (valor = data) | is_greater_than, is_less_than, days_before + relativos `today`, `yesterday`, `last_days`, `days_ago` (novo 01/08 — ver abaixo) |
| `card_funnel_stage` (conversa POR CARD do Kanban — valor `funnel:<id>` ou `stage:<id>:<chave_etapa>`) | equal_to, not_equal_to |
| **qualquer outra chave** = atributo personalizado | conforme o tipo do atributo (ver tabela em api-conventions) |

Atributo personalizado: informe `custom_attribute_type` na condição — `'conversation_attribute'`
(atributo da conversa) ou `'contact_attribute'`. Sem ele o escopo pode sair errado.
`'company_attribute'` (atributo da empresa) NÃO vale em conversas: 422 (desde 16/10/2026; use o filtro de
CONTATOS).

**`contact_attribute` lê a FICHA DO CONTATO da conversa (funciona de verdade desde 24/09/2026).** Antes o
servidor ignorava o valor e lia o atributo da própria conversa — por isso lead de formulário da Meta
(formulário, anúncio, campanha e 1ª/última origem ficam SÓ no contato) não era achado. Agora a conversa entra
quando o contato dela casa. Chave precisa ter cadastro de atributo DE CONTATO na conta (senão 422). Exemplo:
`{attribute_key:'meta_lead_form_name', custom_attribute_type:'contact_attribute', filter_operator:'contains',
values:['vendas']}`. Negativos (`not_equal_to`, `does_not_contain`, `is_not_present`) incluem a conversa cujo
contato não tem o dado. Texto compara sem maiúscula/acento.

- `chat_type` em `conversations_filter` funciona desde 19/08/2026 (antes respondia 500). `group` =
  conversa de grupo de WhatsApp; `individual` cobre também canal, transmissão e status. Com
  `not_equal_to`, conversa sem contato vinculado NÃO some do resultado.

### Data relativa — "Hoje", "Ontem", "últimos X dias" (novo 2026-08-01)

Não calcule data no seu lado pra perguntar "quantas conversas entraram hoje". Existem operadores
próprios, e eles resolvem tudo em **dias INTEIROS no fuso da CONTA** (`Account#timezone`, padrão
`America/Sao_Paulo`). Valem em `created_at` e `last_activity_at`, tanto em
`lionchat_conversations_filter` quanto em `lionchat_contacts_filter`.

| Operador | Valor | Janela |
|---|---|---|
| `today` | **nenhum** | hoje, 00:00 → 23:59 |
| `yesterday` | **nenhum** | ontem, 00:00 → 23:59 |
| `last_days` | `values: [N]` | últimos N dias **incluindo hoje** (N=7 → de 6 dias atrás 00:00 até hoje 23:59) |
| `days_ago` | `values: [N]` | o dia EXATO de N dias atrás (um dia só, não um intervalo) |
| `days_before` | `values: [N]` | tudo **mais antigo** que N dias atrás (o comportamento que já existia) |

```json
{ "attribute_key": "created_at", "filter_operator": "today", "values": [], "query_operator": null }
{ "attribute_key": "created_at", "filter_operator": "last_days", "values": [7], "query_operator": null }
```

**Regras que derrubam a chamada se ignoradas:**
- `today` e `yesterday` NÃO levam valor — o servidor nem espera o campo.
- Nos outros três, N tem que ser inteiro entre **1 e 998**. Zero, negativo, texto ou vazio = HTTP 422
  (`InvalidValue`). Não existe `last_days: 0` pra dizer "hoje" — pra hoje use `today`.
- `is_greater_than` / `is_less_than` continuam sendo o caminho da data FIXA (`values: ["2026-08-01"]`).
  Use-os quando o cliente citou um dia específico; use os relativos quando ele disse "hoje", "ontem"
  ou "últimos X dias".

Por que mudou: até 01/08 a borda do dia era montada em UTC, o que errava **3 horas** no Brasil —
conversa criada às 22h aparecia no dia seguinte. Agora a borda é a do fuso da conta.

## 2. Contatos — `lionchat_contacts_filter`

Mesmo shape de condição. 15/página.

| attribute_key | Operadores |
|---|---|
| `id` (id interno do contato) | equal_to, not_equal_to |
| `name`, `email`, `identifier`, `city`, `company_name` (Empresa), `job_title` (Cargo), `profession` | equal_to, not_equal_to, contains, does_not_contain |
| `company` | **campo ANTIGO — nada grava nele, nunca casa. Use `company_name`** (2026-09-25). Continua aceito só para não quebrar regras antigas |
| `phone_number` | + starts_with (busca por DDD/prefixo) — **corrigido na atualização de 26/07/2026**; em instalação anterior devolve SEMPRE lista vazia (virava igualdade exata). Vazio com prefixo que existe = instalação antiga. **`equal_to`/`not_equal_to` casam as DUAS formas do celular BR (com e sem o 9º dígito) desde 05/09/2026** — mande `+5541999887766` ou `+554199887766`, os dois acham a mesma ficha; `not_equal_to` exclui as duas. Termo que não é celular BR completo (fixo, estrangeiro, trecho) segue exato |
| `cpf`, `cnpj`, `rg` (cadastral) | equal_to, not_equal_to, contains, does_not_contain, is_present, is_not_present |
| `country_code` | equal_to, not_equal_to |
| `labels` | equal_to, not_equal_to, is_present, is_not_present |
| `created_at`, `last_activity_at` | is_greater_than, is_less_than, days_before |
| `blocked` | equal_to, not_equal_to |
| **qualquer outra chave** = atributo personalizado do contato | conforme o tipo |

**Registros vinculados** (acha o contato pelo que aconteceu com ele):
- `conversation_status`, `conversation_inbox_id` (equal_to/not_equal_to), `conversation_labels`
  (+is_present/is_not_present) — conversa vinculada.
- `card_funnel_id`, `card_stage`, `card_priority`, `card_status` (equal_to/not_equal_to) — card
  do Kanban vinculado.
- Condição com `custom_attribute_type:'conversation_attribute'` — atributo da conversa vinculada.
- Condição com `custom_attribute_type:'company_attribute'` (16/10/2026) — campo PERSONALIZADO da empresa do
  contato, ex. `{attribute_key:'segmento', filter_operator:'equal_to', values:['Varejo'],
  custom_attribute_type:'company_attribute'}`. Operadores pelo tipo (texto: igual/diferente/contém/não contém/
  preenchido; número/data/hora: + maior/menor). Negativo inclui contato SEM empresa. Módulo Empresas desligado =
  ninguém. Chave que não existe como atributo de empresa = 422.

### Duas regras que enganam nos filtros

- **Vários valores na mesma condição** (ex.: cidade é "Sorocaba" OU "Campinas"): em CONTATOS isso só
  passou a valer na atualização de 26/07/2026 — em instalação anterior o filtro usa só o PRIMEIRO
  valor e descarta o resto em silêncio. Conversa sempre usou todos. Na dúvida, faça uma consulta por
  valor e some.
- **"Entre duas datas" não existe como operador** — são duas condições (`is_greater_than` +
  `is_less_than`), e as duas pontas ficam **de fora**. Pra incluir os dias 01 e 10, peça de 30/06 a
  11/07. O corte do dia é em UTC, então conversa do fim da noite conta no dia seguinte.

## 3. Kanban — `lionchat_kanban_items_filter` (lista rica de cards)

GET com parâmetros FLAT (não usa payload). Filtros REAIS (2026-07-24 — parâmetros fantasmas
stage_id/inbox_id/sort_by/sort_direction/page foram REMOVIDOS, eram ignorados pelo backend):

- `funnel_id` (obrigatório), `stages[]` (chaves internas das etapas), `priorities[]`,
  `statuses[]` (open/won/lost/snoozed — desde 11/10/2026 `open` = aberto e NÃO adiado e `snoozed` = adiado; ver
  "Card adiado" no kanban-deep-dive), `agent_id`, `value_min`/`value_max`
- `date_start`/`date_end` (criação do card, YYYY-MM-DD)
- `stage_date_start`/`stage_date_end` (2026-08-07) — **quando o card ENTROU na etapa em que ele está
  agora** (`stage_entered_at`, caindo em `created_at` para card que nunca se moveu). NÃO confundir com
  `date_start`/`date_end`: um card criado em janeiro e arrastado ontem casa AQUI e não casa lá. É o que
  responde "o que se mexeu essa semana". Pontas independentes, e os dois períodos podem ser combinados.
  Nuance ao explicar pro usuário: card criado ontem que nunca se moveu TAMBÉM entra (ele entrou na
  etapa ao nascer) — o que o filtro separa de verdade é o card VELHO que se moveu.
- `updated_date_start`/`updated_date_end` (2026-08-13) — **última alteração no card**
  (`updated_at`). Pega QUALQUER mexida: mover, trocar etapa, etiqueta, valor, nota, anexo, marcar
  ganho/perdido. É o "o que teve alguma ação no período", independentemente de qual ação foi.
  Medido em 13/08: 97,7% das escritas correspondem a uma atividade visível no histórico do card.
- `closed_date_start`/`closed_date_end` (2026-08-13) — **data do DESFECHO** (quando o card foi
  marcado como Ganho ou Perdido). É o que responde *"quantos ganhos eu dei no mês passado"*, e é
  a régua `closed` do `Kanban::DateBasis` — a MESMA da página Relatórios > Kanban, então os dois
  batem. Use junto de `statuses: ['won']` para ver só os ganhos.
  **NÃO confundir com as outras três datas:** um negócio pode ter nascido em janeiro
  (`date_*`), estar parado na mesma etapa desde março (`stage_date_*`), ter sido editado ontem
  (`updated_date_*`) e ter sido GANHO em julho (`closed_date_*`). Só este último responde à
  pergunta de fechamento. Pontas independentes; combinável com os demais períodos.
  Nuance: card cujo desfecho nunca foi carimbado cai na data da última alteração (é o 3º ramo da
  régua, e continua valendo para card importado por planilha, que nasce fechado sem data).
- `scheduled_date_start`/`scheduled_date_end` (agendamento: scheduled_at/deadline_at do card E
  tarefas da agenda vinculadas)
- `task_filter`: has_task | no_task | today | tomorrow | this_week | overdue
- `channel` (tipo de canal SEM prefixo: Waha, Whatsapp, Instagram...), `label` (etiqueta da
  conversa do card), `offer` (descrição exata de oferta no card)
- `card_custom_attribute_filters` / `contact_custom_attribute_filters` /
  `conversation_custom_attribute_filters` — **JSON-string** (padrão B) de condições
  `{attribute_key, filter_operator, values[]}`, operadores: equal_to, not_equal_to, contains,
  does_not_contain, is_present, is_not_present. `custom_attribute_match`: 'all' (E) | 'any' (OU).

**Paginação (31/12/2026):** ordem created_at DESC, shape `{items, total, page, per_page, has_more, filters}`; `total` é o número verdadeiro.
Sem `page`, vêm os 200 cards mais novos. Para percorrer tudo, mande `page=1`, `page=2`... (25 por página; `per_page` até 50) enquanto
`has_more` for true. Para CONTAR, leia `total`: não some páginas. Só os números dos cards, sem limite: `ids_only=true` devolve `{ids, total}`. `open` inclui o card sem
situação gravada. Em atributo de card do tipo opções, `equal_to` casa com qualquer opção marcada.
NÃO há filtro por time aqui (por time: use o relatório agregado abaixo, ou filtre por agent_id).

## 4. Relatório agregado do Kanban — `lionchat_kanban_items_list_3`

`GET /kanban_items/reports` — a resposta é um OBJETO de métricas (não lista): valores GANHOS,
contagem/valor por etapa, forecast ponderado, top negócios, cards parados, metas do funil.
Params: `funnel_id` (obrigatório), `from`, `to`, `user_ids[]` (agentes), `team_id`, `date_basis`,
`label_names[]` (só cards com essas etiquetas — nome da etiqueta, como aparece na conversa; desde 02/10/2026),
`win_reason_ids[]` (só ganhos com esses motivos — o código do motivo em `lionchat_kanban_config_list`; desde 02/10/2026)
e `include_shared_sales` (true = traz o quadro "sozinho x compartilhadas", ver abaixo; 13/10/2026).
É a ferramenta certa pra "relatório de vendas/ganhos do mês por agente ou time".

**Resposta `{status: "calculating", retry_after: 10}` (31/12/2026):** funil com mais de 3.000 cards é calculado em segundo plano. NÃO é erro:
espere os segundos indicados e repita o MESMO pedido, com os mesmos parâmetros. A conta segue rodando e o resultado fica guardado. Não troque o
período para "ficar mais leve" nem dispare vários pedidos juntos. Se vier erro com `code: report_failed`, a conta falhou de verdade: espere alguns
minutos antes de pedir outra vez. Vale também para o quadro do Kanban lido por `lionchat_custom_dashboards_widget_data`.

**Co-participante da venda (13/10/2026).** No ganho dá para marcar, além do vendedor, UM co-participante (ex.: o SDR
que trouxe a venda — ver `lionchat://docs/kanban-deep-dive`, seção "Co-participante da venda"). O relatório mostra isso
SEM mudar nenhum número antigo (Ganhos e Receita continuam do vendedor):
- `coParticipantRanking` (sempre vem): `[{id, name, sales, value}]`, uma linha por co-participante, contando cards
  GANHOS no período com os mesmos recortes de funil, régua, etiqueta e motivo. O filtro de pessoa/time vale sobre o
  co-participante. Co-participante igual ao vendedor não conta. Lista vazia = a conta não usa o recurso.
- Com `include_shared_sales=true`: `sharedSalesSummary` `{solo, shared, sharedSellerLeft}` (cada um `{count, value}`; sozinho + compartilhadas = ganhos do período; `sharedSellerLeft` = compartilhadas cujo vendedor saiu da conta)
  e `sharedSalesBySeller` `[{id, sales, value}]` (parte compartilhada de cada vendedor). Sem o parâmetro a resposta é
  a de sempre. Venda compartilhada = ganha no período com co-participante DIFERENTE do vendedor gravado no card; sair da
  conta NÃO transforma venda compartilhada em individual.
- **A lista das vendas compartilhadas** (data, negócio, valor, vendedor, co-participante) é a tool
  `lionchat_kanban_items_shared_sales` (`GET /kanban_items/shared_sales`): mesmos filtros (`funnel_id` opcional, `from`,
  `to`, `date_basis`, `user_ids[]`, `team_id`, `label_names[]`, `win_reason_ids[]`), a mais recente no topo, 50 por vez
  (`limit` até 500). Para a página seguinte, devolva o `nextCursor` recebido em `cursor_at` e `cursor_id`; `nextCursor`
  nulo = acabou. Com filtro de pessoa/time só entra venda em que alguém do filtro foi VENDEDOR ou CO-PARTICIPANTE, e vêm
  `asSellerCount`/`asCoCount` (sem filtro, nulos). `canOpen` por linha diz se quem pediu pode abrir o card; quem vê só
  parte do Kanban recebe as vendas que não vê como `hiddenCount` (nunca o título).

**`date_basis` (2026-08-07) — qual data o período considera.** A resposta devolve a régua aplicada em
`dateBasis`; valor inválido cai no padrão sem erro.

| Valor | O que o período recorta | Quando usar |
|---|---|---|
| `any` (PADRÃO) | criado no período **OU** fechado no período | É a régua histórica e a mais larga. **Omitir mantém exatamente os números de sempre.** É a certa pra RECEITA: com qualquer outra, venda fechada no período de um lead antigo some (medido 07/08: 17% dos ganhos da frota) |
| `created` | só quando o card nasceu | "quantos leads entraram" |
| `moved` | quando entrou numa etapa (período até hoje: a etapa atual, mesma expressão do `stage_date_*` da seção 3; período que já terminou: qualquer entrada registrada no período, mesmo que o card tenha andado de novo depois) | "o que se mexeu no período" |
| `closed` | só ganhos/perdidos no período | **a pergunta de receita** — é a régua certa pra "quanto vendemos em julho" |

**Ganho/perda pela DATA DO FECHAMENTO (23/09/2026).** Com a régua `any` o relatório traz também cards que
nasceram no período mas fecharam DEPOIS dele. Por isso, para "quanto ganhamos/perdemos em julho", leia
`wonInPeriod`/`wonValueInPeriod` e `lostInPeriod`/`lostValueInPeriod` (este último é campo NOVO). Desde 23/09 os
motivos de ganho/perda, os perdidos recentes, a receita por semana e o ranking de vendedores também contam só
o que FECHOU no período — antes somavam por status de hoje e divergiam do quadro de Ganhos na mesma tela.

**Situação no FIM do período (19/10/2026).** Num período que JÁ TERMINOU (pelo dia da conta), tudo que é
SITUAÇÃO sai como o card estava no último instante do período: `statusDistribution` (aberto/ganho/perdido/adiado),
`itemsByStage`/`itemsByStageSlug` (o "Funil — ocupação por etapa"), `stageMetrics.valueByStage`, `forecast`,
`topDeals`, `staleCards`, `agingAnalysis` e `stageVelocityData` (só abertos) e os "parados" por etapa. Período que
vai até HOJE = o estado de agora (números de sempre). Por isso `statusDistribution.won` passa a bater com
`wonInPeriod`. Campo NOVO `periodEndState` `{past, unknownStageCount, removedStageCount}`: se `unknownStageCount > 0`,
avise que esses cards aparecem como "Etapa desconhecida" (sem histórico daquela época — o histórico de etapas
começou em julho de 2026); as chaves cruas `:etapa_desconhecida`/`:etapa_removida` NUNCA devem ser mostradas ao
cliente — traduza para "Etapa desconhecida"/"Etapa removida". Card ganho/perdido conta no funil onde a venda
aconteceu (também quando foi transferido depois). `taskMetrics.overdue`/`upcoming7days` vêm `null` num período
passado — NÃO diga "nenhuma atrasada", diga que esse número só existe para períodos que vão até hoje. Ciclo de vendas
e "Tempo médio" só com ganhos do período; checklist e follow-up só com o que fechou no período (follow-up = ações
feitas por pessoa até ganhar/perder, não dias).

O relatório de UMA etapa — tool `lionchat_funnels_stage_report` (`GET /funnels/:id/stage_report`, o
painel que abre dentro do quadro) — tem as MESMAS 4 opções de régua, mesmo parâmetro `date_basis` e as
MESMAS expressões da seção 3, mas o **padrão dele é `moved`**, não `any`. Não é inconsistência: ele
responde uma pergunta só ("quantos cards entraram nesta etapa no período"), enquanto o
`/kanban_items/reports` é uma rede larga que alimenta várias métricas de uma vez. Se o usuário disser
que as duas telas não batem, a resposta é: escolha a MESMA régua nas duas.

Ela devolve números calculados no SERVIDOR (total de cards da etapa, faixa de valores, ganhos/perdidos,
distribuição por prioridade, ranking de vendedores da etapa) — antes a tela só somava os cards já
carregados na coluna. Num período que JÁ TERMINOU (19/10/2026) ela responde quantos cards ESTAVAM na etapa no fim do
período, e os botões `show_*`/`statuses`/`stages` valem pela situação naquele dia (um card aberto no fim do período e
ganho depois aparece com o padrão "só abertos").

**Parâmetros de `lionchat_funnels_stage_report`:**

| Param | Obrigatório | O que faz |
|---|---|---|
| `id` (path) | sim | id do funil |
| `stage` | sim | chave interna da etapa |
| `date_basis` | não | `any` / `created` / `moved` / `closed` — **PADRÃO `moved`** (entrada na etapa). ATENÇÃO: no relatório agregado do funil o padrão é `any`; aqui é `moved` de propósito |
| `report_from` / `report_to` | não | janela (YYYY-MM-DD) da régua de data do relatório |
| `priorities[]` | não | array de prioridades |
| `agent_id` | não | responsável; `-1` = sem responsável |
| `value_min` / `value_max` | não | faixa de valor do card (número) |
| `date_start` / `date_end` | não | filtro por data de CRIAÇÃO do card |
| `scheduled_date_start` / `scheduled_date_end` | não | filtro por agendamento |

Ao apresentar número pro usuário, DIGA qual régua usou. Duas réguas diferentes respondem a mesma
pergunta com números diferentes, e o usuário conclui que o relatório está errado.

## 5. Busca com filtro estruturado

`search_search` (tudo), `contacts_search`, `kanban_items_search` aceitam
`conversation_filters`/`contact_filters` (JSON-string no MESMO shape do payload dos /filter, mesmo
motor, cap 10 condições) e `kanban_filters` (JSON-string do subset flat da seção 3). Paginação por
categoria: 15/página (kanban: primeiros 15, sem paginação).

`conversations_search` (busca no texto das mensagens) NÃO lê nenhum desses três filtros, e nunca leu: quem
mandou filtro ali recebeu a lista sem filtro achando que estava filtrada. Cada conversa da resposta já traz a
caixa (`inbox`) e o contato; situação, responsável e time NÃO vêm (confira com `conversations_show`). Para
recortar, ela aceita `inbox_id` e `team_id` (lista e números) e `assignee_type` (só a lista); a situação é ignorada.

## 6. Respostas: enxutas por padrão + paginação

- **Slim (2026-07-24, default LIGADO):** listas voltam SEM campos pesados/decorativos
  (`message_templates`, `working_hours`, `meta_history_import`, avatares — viram marcador
  `[omitido...]`). Pra resposta completa: `full_response:true` (disponível nas tools de
  lista/show pesadas). Anexos de mensagem (data_url/download_url) NUNCA são podados.
- **Segredos:** chaves de credencial (api_key, tokens, senhas) saem SEMPRE como `[REDACTED]` —
  sem exceção, nem com full_response. Precisa de um token? Painel, não robô.
- **Paginação:** nas listas que paginam por página, os DOIS conectores informam
  `pagination.{current_page,total_pages,total_count,has_more}` — pagine até `has_more=false`. (No
  remoto o bloco é ADICIONADO ao lado do shape original.) Lista que NÃO pagina por página vem SEM
  `pagination` e com o `meta` do servidor intacto: mensagens de uma conversa (volte com `before_id` =
  id da mais antiga recebida) e agentes de ligação (lista inteira; `meta.dial_inboxes` = caixas que
  ligam). Ausência do bloco NÃO quer dizer "acabou" nas mensagens.
- **Corte:** resposta acima do teto é enxugada por ITENS INTEIROS (aviso `[LISTA ENXUGADA...]`
  com contagem exibida/total) — o JSON nunca vem quebrado no meio.

## 7. Receitas prontas

**R1 — Conversas de um período por atendente:**
```json
payload=[
  {"attribute_key":"assignee_id","filter_operator":"equal_to","values":[6],"query_operator":"and"},
  {"attribute_key":"created_at","filter_operator":"is_greater_than","values":["2026-07-01"],"query_operator":"and"},
  {"attribute_key":"created_at","filter_operator":"is_less_than","values":["2026-07-31"]}
]
```
(paginar até has_more=false; pra métricas agregadas prefira `reports_summary` type=agent)

**R2 — Cards por etapa + faixa de valor no mês:**
`kanban_items_filter funnel_id=37 stages=["negociacao"] value_min=5000 date_start=2026-07-01 date_end=2026-07-31`

**R3 — Ganhos do mês por agente/time:**
`kanban_items_list_3 funnel_id=37 from=2026-07-01 to=2026-07-31 user_ids=[6,12]` (ou `team_id=3`)

> ⚠️ **`from`/`to` deste relatório:** timestamp UNIX funciona em QUALQUER versão e é o mais seguro.
> Data por extenso (`2026-07-01`) só é aceita a partir da atualização de 26/07/2026; antes dela o
> relatório volta **inteiro zerado, sem erro nenhum** (vira 1970 por dentro). Desde 05/10/2026 a data
> pura cobre o **dia inteiro no fuso da CONTA** (00:00:00 até 23:59:59) e ISO 8601 também é aceito
> (sem offset vale a hora da conta). Se vier tudo zero e o funil tem cards, repita com timestamp.

**R4 — Conversas de uma campanha que FALHARAM/entregaram:** filtre por
`campaign_id equal_to <id>`; o status da MENSAGEM de template (sent/delivered/read/failed) está
nas mensagens da conversa (`conversations_messages_list`) — não é atributo da conversa.

**R5 — Contatos por atributo + etiqueta:**
```json
payload=[
  {"attribute_key":"faixa_investimento","filter_operator":"equal_to","values":["300k_1m"],"query_operator":"and"},
  {"attribute_key":"labels","filter_operator":"equal_to","values":["apoiador"]}
]
```

**R6 — Cards parados (sem tarefa) com atributo do contato:**
`kanban_items_filter funnel_id=37 task_filter=no_task contact_custom_attribute_filters="[{\"attribute_key\":\"ja_investe\",\"filter_operator\":\"equal_to\",\"values\":[\"ja_invisto\"]}]"`

**R7 — Pergunta de relatório que NENHUMA ferramenta responde pronta** (relatório personalizado
montado na hora, sem salvar nada). Ex.: *"quantos cards foram ganhos em cada etapa do funil 37 nos
últimos 30 dias?"*

```json
custom_dashboards_preview_widget
  widget_type=funnel_stages  chart_type=bar  funnel_id=37
  date_basis=closed  status=won  time_range=last_30_days  timezone_offset=-3
```
Resposta: `{shape:"categories", categories:[{label:"Negociação", value:12}, ...]}` — **na ordem das
etapas do funil**, não por valor. Trocar `date_basis` muda a pergunta: `created` = "entraram no
funil", `moved` = "entraram na etapa", `closed` = "foram fechados".

**R8 — Tabela de produtividade por operador, com etiqueta e taxa de conversão:**

```json
custom_dashboards_preview_widget
  widget_type=agent_report  chart_type=table  dimension=agent
  time_range=custom  from=2026-08-01  to=2026-08-15  timezone_offset=-3
  columns=[
    {"metric":"leads"},
    {"metric":"atendidos"},
    {"metric":"label_count","label_id":5,"as":"Agendados"},
    {"metric":"conversao","numerator":[5],"denominator":"leads","as":"% agendamento"}
  ]
```
> ⚠️ `numerator` é **lista de IDs de etiqueta** (`[5]`), nunca nome de métrica. Mandar
> `["label_count"]` faz a coluna de conversão **sumir em silêncio**.
> ⚠️ `time_range=custom` aceita no máximo **92 dias** e vale em qualquer tipo de bloco (desde
> 19/08/2026). Pedir "esse ano" volta 422 com a explicação. Para relatório diário use
> `today`/`yesterday` em vez de datas fixas, que envelhecem.
> ⚠️ O `total` da tabela **não é a soma das linhas** — cada métrica tem contagem própria.

**R8b — Tabela do time de atendimento com tempo de resposta e ligações (02/10/2026):**

```json
custom_dashboards_preview_widget
  widget_type=agent_report  chart_type=table  dimension=agent  scope_type=team  scope_id=142
  time_range=yesterday  timezone_offset=-3
  columns=[
    {"metric":"leads"}, {"metric":"atendidos"},
    {"metric":"primeira_resposta"}, {"metric":"tempo_resposta"},
    {"metric":"ligacoes_feitas"}, {"metric":"ligacoes_recebidas"},
    {"metric":"tempo_falado"}, {"metric":"taxa_ligacao"}
  ]
```
> ⚠️ `primeira_resposta`/`tempo_resposta` vêm em **segundos**, contados só no horário comercial da conta.
> `taxa_ligacao` = ligações feitas ÷ leads (ou `"denominator":"atendidos"`). Essas colunas só valem com
> `dimension: agent` — em tabela por equipe/caixa o salvamento volta 422 com o motivo.

**R9 — Salvar isso como relatório na tela do cliente:** teste com o R8, mostre o número, confirme
com o usuário e só então:
```json
custom_dashboards_create  confirm=true
  name="Produtividade da equipe"
  widgets=[{"id":"prod-1", ...mesmo desenho do R8...}]
```
Para **alterar** depois: leia com `custom_dashboards_list`, mexa no array e devolva-o **completo** —
`widgets` substitui a lista inteira, e preservar o `id` de cada bloco é o que mantém o vínculo.

**Erros clássicos a evitar:** `includes` em labels (não existe — use equal_to); operador de
número/data em texto; array-de-objetos em query (padrão B exige JSON-string); esquecer
`custom_attribute_type` quando contato e conversa têm atributo de mesmo nome; esperar paginação
no kanban_items_filter (não tem — estreite o filtro); montar um `custom_dashboards_update` em cima
de uma listagem que veio cortada (apaga os blocos que não chegaram).

## Filtro de DATA do Kanban (02/09/2026) — `kanban_items_filter` e `funnels_stage_report`

Quatro eixos de data, cada um com **janela fixa** (`_start`/`_end`, ISO) OU **atalho relativo**
(`_relative` + `_relative_days`). Formato FLAT (o Kanban não usa o shape `payload` dos outros filtros).

| Eixo | Chaves | O que recorta |
|---|---|---|
| Criação do card | `date_start`/`date_end` · `date_relative`/`date_relative_days` | quando o card foi criado |
| Entrada na etapa | `stage_date_start`/`_end` · `stage_date_relative`/`_days` | quando entrou na etapa ATUAL |
| Atualização | `updated_date_start`/`_end` · `updated_date_relative`/`_days` | última alteração do card |
| Ganho/perdido em | `closed_date_start`/`_end` · `closed_date_relative`/`_days` | data do desfecho |

**Operadores do atalho** (`*_relative`): `today`, `yesterday`, `last_days`, `days_ago`, `days_before`.
- `today` e `yesterday` **não levam número** — não mande `_relative_days` com eles.
- `last_days` = os últimos N dias **incluindo hoje** (N=7 → de 6 dias atrás até o fim de hoje).
- `days_ago` = o dia exato de N dias atrás. `days_before` = mais de N dias atrás (janela aberta à esquerda).
- **N inteiro de 1 a 998.** Texto, zero, negativo, decimal ou maior que 998 é recusado.
- A janela é calculada no **fuso da conta** (não em UTC).

Os quatro eixos são independentes e podem ser combinados. Janela fixa e atalho no mesmo eixo:
mande só um dos dois.

> **CUIDADO — operador inválido NÃO dá erro, ALARGA o resultado.** Se `*_relative` vier com um
> operador fora da lista, ou `last_days`/`days_ago`/`days_before` sem número válido, o atalho é
> **ignorado em silêncio**: a resposta volta com MAIS cards e a tela ainda mostra o selo
> de "filtrado". Como o quadro tem **ação em massa, inclusive excluir**, nunca use o retorno de um
> filtro de data para uma ação destrutiva sem conferir a contagem antes. (Em condição de ATRIBUTO o
> comportamento é o oposto e seguro: valor inválido fecha o filtro e devolve vazio.)

Exemplo — cards que entraram na etapa atual nos últimos 7 dias, no funil 12:
```json
{ "funnel_id": 12, "stage_date_relative": "last_days", "stage_date_relative_days": 7 }
```
Cards ganhos ou perdidos ontem:
```json
{ "closed_date_relative": "yesterday" }
```
