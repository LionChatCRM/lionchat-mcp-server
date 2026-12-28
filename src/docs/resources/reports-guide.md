# Guia de Relatórios e Métricas

Como interpretar cada um dos endpoints de relatório (`lionchat_reports_*`) e métricas correlatas. Use sempre que o usuário pedir métricas, KPIs, dashboards ou comparativos.

## ⚠️ Unidades de tempo

**TODOS os tempos médios são retornados em SEGUNDOS.** Sempre converta antes de exibir:

```
245 segundos → "4 min 5 seg" ou "4:05"
3600 segundos → "1 hora"
86400 segundos → "24 horas" ou "1 dia"
```

## Por que o número "não bate" — leia ANTES de responder ao usuário (2026-07-24)

Quando o usuário disser "o relatório está errado / não bate", quase sempre é UMA destas semânticas
(verificadas no código e com prova empírica em conta real):

1. **"Conversas" e "Resolvidas" têm âncoras de tempo DIFERENTES.** conversations_count = conversas
   CRIADAS no período; resolutions_count = eventos de resolução OCORRIDOS no período (a conversa pode
   ter sido criada antes). Um atendente pode "resolver mais do que recebeu" — correto, não é bug.
2. **"Resolvidas" conta EVENTOS, não conversas.** Resolver → reabrir → resolver = 2. Pode passar do
   total de conversas. **NUNCA divida `resolutions_count` por `conversations_count` para apresentar
   "taxa de resolução".** São universos diferentes (evento ocorrido na janela ÷ conversa nascida na
   janela) e o resultado passa de 100%: medido em 7 dias, 678%, 325%, 207%, 140% em quatro contas
   reais. Esse cartão foi REMOVIDO do produto em 29/07/2026 justamente por isso — o painel hoje
   mostra "Resoluções no período" em contagem. Se o usuário pedir taxa, explique que não existe e
   entregue os dois números separados.
3. **Recorte por ATENDENTE só enxerga conversas ATRIBUÍDAS.** Conversa sem responsável (auto-atribuição
   desligada, disparo em massa) não aparece em NENHUM atendente — a soma dos atendentes pode ser uma
   fração minúscula do total da conta (caso real: 202 de 4001). Sempre diga quantas estão sem atendente.
   **Desde 29/07/2026 esse balde é visível:** o resumo por agente (`lionchat_reports_list`) devolve
   também uma linha com `id: null` = "Sem atendente", e a planilha de agentes (`lionchat_reports_list_7`,
   CSV) traz a linha **"Sem atendente"** no FIM da lista. Ela **não é um atendente** — nunca inclua no
   ranking nem cruze o `id: null` com `lionchat_agents_list`. Antes disso o balde era descartado do CSV:
   na conta 19 ficavam de fora 4.222 conversas e 580 resoluções. **Desde 19/10/2026** "Sem atendente" = conversas
   que chegaram no período e NÃO foram atribuídas a ninguém até o FIM do período (a mesma regra para o período de
   hoje e para um mês fechado); quem foi atendido dentro do período não entra mais. O resumo por agente aceita
   `team_id` e cada linha traz `csat_satisfaction_score` (% de notas 4 e 5 no período, ou `null`) e
   `csat_response_count`.
4. **A contagem de conversas por atendente usa o responsável ATUAL** — reatribuir conversa antiga move
   o histórico de um atendente pro outro. Já resoluções/tempos usam quem era o dono NA HORA do evento.
   Os dois cards podem divergir legitimamente em conta que reatribui.
5. **timezone_offset NÃO altera totais** de summary — só o agrupamento dos pontos da série temporal.
   Diferenças de ~1% entre relatório e lista filtrada são borda de janela/fuso, não defeito.
6. **since/until: prefira unix SEGUNDOS** (desde 05/10/2026 a API também aceita `aaaa-mm-dd` = dia inteiro no fuso da conta, ISO 8601 com fuso e milissegundos; formato ilegível dá 400) na família `reports_*`, no CSAT e no SLA. Data por extenso
   (`"2026-07-01"`) é lida como epoch: o `"2026"` vira 01/01/1970 e a janela some. Na conta 19 havia
   4.396 conversas no período e a resposta veio ZERO, com HTTP 200.
   **Desde 29/07/2026 a maioria dos relatórios RECUSA o formato errado** com HTTP **400** e a mensagem
   "since e until devem ser timestamp Unix em segundos (ex.: 1751328000), não data por extenso".
   Se receber esse 400, converta a data e repita — não é permissão, não é instabilidade, não é plano.
   - **Recusa com 400 (erro visível):** `reports_summary`, `reports_list` (agente), `_1` (time),
     `_2` (caixa), `_3` (etiqueta), `_4` (canal), `_5` (série temporal), `_6` (bot), `_7`–`_10`
     (CSVs), `_11` (lista de conversas), `_12`, `_13` (tráfego), `_14` (bot detalhado) — mais as
     rotas de matriz caixa×etiqueta, distribuição de primeira resposta e contagem de mensagens
     enviadas. A guarda é um `before_action` sem restrição de ação nos dois controladores, então
     vale para toda a família. Nos CSVs (`_7`–`_10` e `_12`) as DUAS pontas são obrigatórias, em
     segundos — faltando uma, também é 400.
   - **AINDA quebra em SILÊNCIO (HTTP 200 com número errado):** `csat_metrics`, `csat_list`,
     `csat_download`, `sla_metrics`, `sla_list`, `sla_download`. Nesses seis, confira você mesmo
     que está mandando segundos — não existe erro para te avisar.
   - **Funil de jornada e Origem dos Leads usam OUTRO formato:** ali o período é **ISO 8601**
     (`2026-07-01T00:00:00-03:00`), não Unix. Também não têm guarda: mandar segundos ali é o erro
     equivalente, e volta o padrão (30 dias) rotulado como o período pedido.
   - Tempo real (`_16`/`_17`) fica de fora da conversa: não aceita período nenhum.
7. **Mande SEMPRE as DUAS pontas do período.** Mandar só `since` (ou só `until`) fazia o filtro de
   data ser ignorado por inteiro, em silêncio: vinham os números da vida toda rotulados como do
   período pedido. Corrigido em 2026-07-25 (meia janela virou período aberto de um lado), mas a
   recomendação continua: mande as duas.
8. **"Não atendidas" NÃO é "nunca foi respondida".** A regra real é: **o cliente falou por último e
   ninguém respondeu ainda**. A definição antiga ("sem primeira resposta") foi abandonada de
   propósito, porque marcava como não atendida a conversa em que o robô/atendente falou primeiro e o
   cliente nunca respondeu. Numa conta real as duas leituras dão 32 contra 17 — nunca explique esse
   número como "N pessoas nunca foram respondidas".
9. **Relatório ao vivo e `conversations_meta` NÃO contam o mesmo universo.** O ao vivo conta tudo da
   conta, inclusive conversa de caixa apagada, e não checa permissão; o `meta` exclui caixa apagada,
   exige contato vivo e respeita as caixas que o usuário enxerga. Podem divergir com razão.

### Números que estavam ERRADOS — corrigidos nas atualizações de 26/07 e 29/07/2026

Achados numa validação de cada resposta contra o banco de produção. **A correção é do sistema, não
do conector: se a instalação do cliente ainda não recebeu essa atualização, o comportamento ANTIGO
continua valendo.** A coluna "antes" serve pra você reconhecer e avisar o usuário em vez de repetir
um número errado com confiança.

| Relatório | Antes (errado) | Depois |
|---|---|---|
| Por CANAL | Conversa **silenciada** não era contada: sumia do canal e do total, e a soma dos canais nunca fechava com o total do resumo (numa conta: Instagram 46 tendo 58) | Silenciada entra; a soma fecha |
| Tempo médio por ETIQUETA | Calculado **sem janela de data**: a mesma linha dizia "37 resolvidas" e mostrava a média de 6; pedir mês fechado do passado trazia resolução ocorrida DEPOIS. Sempre pra baixo — 1,7 dia no lugar de 43,6 (**25x**) | Usa a janela do evento, como agente/caixa/time |
| Etiqueta sem dado | Mostrava "0s" (lia como resolução instantânea) | Vem vazio |
| Receita/ganhos do KANBAN | Venda fechada no período de card criado ANTES dele não contava (numa conta: metade dos ganhos e R$ 3.750 fora) | Conta tudo |
| "Pendentes" do relatório ao vivo | **Sempre 0**, por condição impossível | Número real |
| Cumprimento de prazo (SLA) | "100%" para conta com ZERO prazo aplicado — escondia "o SLA não está rodando" | Vazio = sem dados |
| Por CANAL — conversa de caixa EXCLUÍDA (29/07) | Sumia do relatório: excluir a caixa deixa a conversa sem caixa, e o join descartava essas linhas em silêncio. 512 conversas órfãs de 10 contas em 30 dias; a **conta 60 perdia 76%** do total, a 40 perdia 38%, a 38 perdia 24% | Entram sob a chave **`Channel::None`** ("Caixa excluída"). Some essa chave também — se ignorar, você subconta de novo |
| Horário de PICO do mapa de calor (29/07) | Dias e horas saíam em **UTC** mesmo mandando `timezone_offset`: no Brasil, o pico aparecia **3 horas adiantado** (o movimento das 11:00 de Brasília era rotulado como 14:00). O cabeçalho do CSV escrevia "(GMT-03:00) Brasília", o que dava aparência de certo | Balde de dia/hora sai do fuso pedido |
| "Nº de Conversas" por ETIQUETA (07/08) | Contava conversas **CRIADAS** no período que têm a etiqueta — etiquetar hoje uma conversa antiga não mexia no relatório de hoje (caso real: dono etiquetou 2 e o número ficou em 1) | Conta conversas que **RECEBERAM a etiqueta** no período (`taggings.created_at`), no resumo E no detalhe (cartão + gráfico). Renomear etiqueta preserva as datas. Consequência: mês fechado passa a MUDAR se etiquetas forem adicionadas/removidas retroativamente |

**Como reconhecer instalação antiga:** soma dos canais menor que o total do resumo; tempo médio por
etiqueta absurdamente baixo perto do tempo por atendente; "pendentes" zerado no ao vivo tendo
conversa pendente na lista; "100%" de prazo com nenhum prazo aplicado; etiqueta aplicada hoje em
conversa antiga que NÃO aparece no relatório de hoje (régua antiga por criação da conversa).

## Mapeamento dos endpoints `lionchat_reports_*`

> ⚠️ **A numeração `_N` é gerada automaticamente e NÃO segue uma ordem lógica.** Use SEMPRE a tabela
> abaixo pra saber qual ferramenta chamar. Nunca chute pelo número.

| Ferramenta MCP | O que faz |
|---|---|
| `lionchat_reports_summary` | Resumo geral da conta (conversations, mensagens, tempos médios) com `previous` |
| `lionchat_reports_list` | Resumo POR AGENTE (summary/agent) |
| `lionchat_reports_list_1` | Resumo POR TIME (team) |
| `lionchat_reports_list_2` | Resumo POR INBOX |
| `lionchat_reports_list_3` | Resumo POR LABEL |
| `lionchat_reports_list_4` | Resumo POR CANAL (channel) |
| `lionchat_reports_list_5` | Série temporal / evolução (timeseries de um `metric`) |
| `lionchat_reports_drilldown` | As CONVERSAS por trás de UM ponto da série temporal (clique na barra do gráfico) |
| `lionchat_reports_list_6` | Resumo do BOT (bot_summary) |
| `lionchat_reports_list_7` | Exportação de AGENTES em CSV |
| `lionchat_reports_list_8` | Exportação de INBOXES em CSV |
| `lionchat_reports_list_9` | Exportação de LABELS em CSV |
| `lionchat_reports_list_10` | Exportação de TIMES em CSV |
| `lionchat_reports_list_11` | Lista de conversas do relatório (conversations) |
| `lionchat_reports_list_12` | Resumo de conversas em CSV (conversations_summary) |
| `lionchat_reports_list_13` | Conversation Traffic / tráfego por hora (heatmap, CSV) |
| `lionchat_reports_list_14` | Métricas do BOT detalhadas (bot_metrics) |
| `lionchat_reports_list_15` | Retrospectiva do ano (year_in_review) |
| `lionchat_reports_list_16` / `_17` | Relatórios em TEMPO REAL (live_reports: conversation_metrics / grouped) |

**Métricas correlatas (fora da família `reports_*`):**

| Ferramenta MCP | O que faz |
|---|---|
| `lionchat_csat_metrics` | Agregado de CSAT (contagem total + distribuição por nota) |
| `lionchat_csat_list` | Respostas CSAT individuais (paginadas) |
| `lionchat_csat_download` | CSV de CSAT |
| `lionchat_sla_metrics` | Agregado de SLA — **ENTERPRISE-ONLY** (total, falhas, hit_rate) |
| `lionchat_sla_list` | Conversas que estouraram SLA — **ENTERPRISE-ONLY** |
| `lionchat_sla_download` | CSV de SLA — **ENTERPRISE-ONLY** |

---

### `lionchat_reports_sent_messages` — Mensagens enviadas por mês e custo da Meta (2026-12-03)

Por MÊS (fuso da conta): mensagens normais (`regular`), modelos do WhatsApp oficial (`template`, com
`template_categories`: `utility`, `marketing`, `authentication`, `""` = sem categoria) e o que a Meta registrou como
COBRADO (`charged`, `charged_categories`; conversa de atendimento é grátis e não entra). `since`/`until` obrigatórios,
máximo 400 dias. Todo mês do período aparece, zerado se for o caso.
- "Modelo" = caixa do WhatsApp oficial E (envio com `template_params` OU campanha de mensagem). Falhadas, notas e
  recebidas não contam. É a nossa conta (estimado); `charged` é a da Meta. Diferença é normal (modelo enviado e não
  entregue não é cobrado) — mostre as duas e explique.
- Com `report_scope` a coluna da Meta não vem (`meta_available: false`): a cobrança da Meta não guarda a conversa.
- Para custo em reais, multiplique `charged` por categoria pela tabela de preços da Meta do país do cliente (a
  plataforma não guarda preço).

### `lionchat_reports_sent_messages_by_template` — Mensagens por modelo do WhatsApp oficial (2026-12-14)

Uma linha por NOME + IDIOMA do modelo: `sent` (saiu; falhadas fora), `delivered` (entregue ou lida), `read` (lida) e
`failed` (falhou), com a `category` mais recente. Mesma regra de "modelo" de `lionchat_reports_sent_messages` (a soma de
`sent` bate com a coluna de modelos dela no mesmo período). `since`/`until` obrigatórios, **máximo 93 dias** (acima:
422 com o motivo; para um ano, peça trimestre a trimestre e some). Lista ordenada por enviados.
- Modelo APROVADO na Meta que não saiu no período aparece zerado (só sem `report_scope`).
- `read` depende do contato: quem desligou a confirmação de leitura nunca aparece como lido. Diga isso ao mostrar.
- Para "quantas vezes o modelo X foi disparado", procure a linha pelo `name` (pode ter uma linha por idioma).

### `lionchat_reports_conversation_starters` — Conversas criadas: quem começou (2026-12-14)

Separa as conversas CRIADAS no período pela primeira mensagem ESCRITA e pública (nota interna e ligação não contam):
`contact` (o cliente começou), `campaign`, `ai`, `agent` (inclui a mensagem digitada no celular da empresa) e
`automatic` (fluxo, automação, integração, resposta automática a formulário) — essas quatro são "nós começamos" —,
`import` (importação de planilha ou de histórico) e `no_message` (sem mensagem escrita, ex.: só ligação).
- Mesma base e mesmo agrupamento do número "Conversas" (`lionchat_reports_list_5` com `conversations_count`): o
  `total` bate com ele. Passe o mesmo `group_by` e `timezone_offset` se for comparar ponto a ponto.
- Resposta: `series` por período (`timestamp` em segundos, `counts` com as 7 categorias, `total`), `totals` e `total`.
  Toda categoria vem, zerada se for o caso. Máximo 400 dias.
- "Nós começamos" = `campaign + ai + agent + automatic`; mostre também a porcentagem de cada uma sobre o `total`.

## Tabela "qual usar pra cada pergunta"

| Usuário pede... | Ferramenta |
|---|---|
| "resumo da semana", "como tá o desempenho?", "visão geral" | `lionchat_reports_summary` |
| "produtividade por atendente", "ranking de agentes" | `lionchat_reports_list` |
| "comparar times", "time A vs time B" | `lionchat_reports_list_1` |
| "qual canal tem mais demanda", "comparar WhatsApp vs Email" | `lionchat_reports_list_2` (inbox) ou `lionchat_reports_list_4` (tipo de canal) |
| "quantas conversas urgentes", "por etiqueta" | `lionchat_reports_list_3` |
| "evolução dia a dia", "mês a mês", "gráfico de linha" | `lionchat_reports_list_5` |
| "quais conversas deram aquele pico de terça?", "quem são as 40 conversas do dia 12?" | `lionchat_reports_list_5` pra achar o ponto, depois `lionchat_reports_drilldown` |
| "como tá o bot resolvendo", "% de handoff pra humano" | `lionchat_reports_list_6` ou `lionchat_reports_list_14` |
| "exportar planilha de agentes/inboxes/labels/times" | `_7` / `_8` / `_9` / `_10` (CSV) |
| "horário de pico", "quando tem mais demanda" | `lionchat_reports_list_13` |
| "quem tá online agora", "carga atual" | `lionchat_reports_list_16` / `_17` (live) |
| "retrospectiva do ano" | `lionchat_reports_list_15` |
| "satisfação", "CSAT", "nota dos clientes" | `lionchat_csat_metrics` |
| "SLA", "cumprimento de prazo" (se a conta tiver Enterprise) | `lionchat_sla_metrics` |
| "quantas vezes o modelo X foi disparado", "entregues e lidos por modelo" | `lionchat_reports_sent_messages_by_template` (até 3 meses) |
| "quantas conversas o cliente começou e quantas nós começamos" | `lionchat_reports_conversation_starters` |
| "quantos agendamentos", "taxa de comparecimento", "agendamentos por tipo/atendente" | `lionchat_booking_reports` (ver "Agendamentos" no fim deste guia). Conta sem Booking (relatório zerado, compromissos marcados à mão na Agenda): `source=agenda` |
| "vendas com SDR", "comissão dividida", "quanto cada SDR trouxe", "vendas sozinho x compartilhadas" | `lionchat_kanban_items_list_3` (`coParticipantRanking`; `include_shared_sales=true` para o quadro) e a lista `lionchat_kanban_items_shared_sales` — ver `lionchat://docs/filtros-e-relatorios` §4 |

---

## Filtro avançado em qualquer relatório (2026-12-03)

Todos os relatórios padrão aceitam `report_scope` (texto JSON com a lista de condições do botão "Filtros": caixa, time,
etiqueta, origem, DDD, funil/etapa e atributo personalizado). Formato, chaves e o que cada uma conta no período:
`lionchat://docs/filtros-e-relatorios`, seção "Filtro Filtros dos relatórios padrão". Para atendente sem acesso a
relatórios ele é ignorado; formato errado ou filtro pesado devolve 422 com o motivo.

## Detalhe dos principais endpoints

### `lionchat_reports_summary` — Resumo geral
**Use quando:** "como tá o desempenho?", "resumo da semana", "visão geral"

**Retorna (campos confirmados no código):**
```json
{
  "conversations_count": 142,
  "incoming_messages_count": 1250,
  "outgoing_messages_count": 980,
  "avg_first_response_time": 245,       // segundos — MÉDIA
  "avg_resolution_time": 7200,          // segundos — MÉDIA
  "median_first_response_time": 180,    // segundos — MEDIANA (novo em 29/07/2026)
  "median_resolution_time": 5400,       // segundos — MEDIANA (novo em 29/07/2026)
  "resolutions_count": 98,
  "reply_time": 320,                    // segundos
  "previous": { ...mesma estrutura para comparativo... }
}
```

> ⚠️ **Use a MEDIANA para os dois tempos — é o que o painel mostra.** A média é distorcida pela IDADE
> da conversa: responder hoje uma conversa de 40 dias entra no cálculo com 40 dias. Medido na conta 38
> em 28-29/07: 78 eventos de primeira resposta deram média de **164,6 horas** contra mediana de
> **1,1 hora**. Se você reportar a média, o usuário compara com a tela e diz que o relatório está errado.
> As duas vêm no mesmo payload; a média continua publicada e não foi removida.
> **Quem conta como resposta (22/12/2026).** `avg_first_response_time` e `reply_time` contam a resposta do agente de IA e a de uma
> pessoa do mesmo jeito em conta, caixa, time e etiqueta: vale quem respondeu primeiro. **Por atendente** aparece só o tempo da
> pessoa. Fluxo, automação, campanha e o recado de espera da IA não contam. Os meses até dezembro de 2026 contam só a resposta
> da equipe: em conta com IA o tempo cai muito a partir dali. Diga isso ao comparar períodos; não é melhora da equipe.
> **Só o resumo geral tem mediana.** Os resumos por agente/time/caixa/etiqueta/canal e a série temporal
> (`_5`) devolvem SOMENTE média — ali, reporte com a ressalva de outlier.

**Parâmetros principais:**
- `type`: `account` (padrão), `agent`, `inbox`, `label`, `team`
- `since` / `until`: Unix timestamp (segundos) — período
- `business_hours`: `true` exclui horários fora do expediente
- `timezone_offset`: deslocamento de fuso (horas) usado no agrupamento

### `lionchat_reports_list` — Por agente
**Use quando:** "produtividade por atendente", "ranking de agentes"

Retorna array de métricas, **uma por usuário da conta** — mais, desde 29/07/2026, **uma linha extra
com `id: null`** quando existem conversas sem responsável no período. Campos confirmados (e SÓ esses):
```json
{
  "id": 6,
  "conversations_count": 23,
  "resolved_conversations_count": 18,
  "avg_resolution_time": 5400,          // segundos (pode vir null)
  "avg_first_response_time": 180,       // segundos (pode vir null)
  "avg_reply_time": 320                 // segundos (pode vir null)
}
```

> ⚠️ **Não existe `name`, `csat_score_average` nem `online_at_total` neste retorno.**
> - O campo é só `id` (id do agente). Para o nome, cruze com `lionchat_agents_list`.
> - **`id: null` NÃO é um agente** — é o balde "Sem atendente". Não cruze com `agents_list` (não vai
>   achar), não coloque no ranking, e cite o número dele separado ao apresentar o total.
> - **CSAT por agente:** use `lionchat_csat_list` com filtro `user_ids=<id>` e calcule a média.
> - **Tempo online / status:** use `lionchat_agent_availability` ou os live_reports (`_16`/`_17`).

**Filtro por caixa (novo em 2026-07-24):** aceita `inbox_id` — o desempenho dos agentes DENTRO de
uma caixa específica. É exclusivo deste relatório; os resumos de time/caixa/etiqueta/canal
(`_1` a `_4`) NÃO aceitam `inbox_id`.

`_1` (time), `_2` (inbox), `_3` (label), `_4` (canal) seguem a mesma ideia de resumo agrupado,
trocando a chave de agrupamento.

### `lionchat_reports_list_5` — Série temporal (timeseries)
**Use quando:** "dia a dia da última semana", "evolução temporal", "gráfico de linha"

Retorna pontos (data + valor) para UM `metric` por vez:
- `metric` (médias, em segundos): `avg_first_response_time`, `avg_resolution_time`, `reply_time`
- `metric` (contagens): `conversations_count`, `incoming_messages_count`, `outgoing_messages_count`, `resolutions_count`, `bot_resolutions_count`, `bot_handoffs_count`
- `group_by`: `hour`, `day`, `week`, `month`, `year`
- `since` / `until`: período (Unix timestamp em segundos)
- `business_hours`: `true` faz médias contarem só o horário de atendimento
- `timezone_offset`: deslocamento de fuso (horas) — afeta como os pontos são agrupados por dia/hora

### `lionchat_reports_drilldown` — As conversas por trás de um ponto do gráfico (2026-09-25)
**Use quando:** "quais conversas são essas 40 do dia 12?", "por que a terça teve pico?", "quem demorou
naquela semana?"

É o mesmo que clicar numa barra do gráfico nos Relatórios do painel. Conta com a **mesma régua** que
desenhou a barra — então a lista bate com o número do ponto (ex.: por etiqueta conta pela data em que a
etiqueta foi APLICADA, não pela criação da conversa).

Fluxo: chame `lionchat_reports_list_5` → pegue o `timestamp` do ponto → chame esta ferramenta com:
- `metric`: a MESMA da série. Aceita só `conversations_count`, `incoming_messages_count`,
  `outgoing_messages_count`, `resolutions_count`, `avg_first_response_time`, `avg_resolution_time`,
  `reply_time`. Métrica de bot ou fora da lista = 422 `invalid metric`.
- `bucket_timestamp`: o `timestamp` do ponto (Unix em segundos).
- `group_by`, `type`, `id`, `timezone_offset`, `business_hours`: os MESMOS usados na série — é isso
  que define o começo e o fim do ponto. `group_by` diferente = outro recorte e a lista não bate.
- `since` / `until`: o período do relatório (recorta o primeiro e o último ponto quando o período começa
  ou termina no meio de uma semana/mês).
- `page`: 25 conversas por página, mais recentes primeiro.

Resposta: `{ meta: { metric, since, until, page, per_page, total_count, visible_count, hidden_count },
payload: [{ id, display_id, status, created_at, contact_name, inbox_name, assignee_name, detail }] }`.
`detail` explica o porquê de cada conversa: `{count}` (quantas mensagens/eventos dela caíram no ponto) nas
contagens de mensagens e de resoluções, `{seconds}` nas médias de tempo, ou `null`. `display_id` é o número que aparece na
tela da conversa.

> A lista mostra **só as conversas que a pessoa do token pode abrir**. `hidden_count` diz quantas ficaram
> de fora por permissão — diga isso ao usuário em vez de concluir que "faltam conversas". Teto de 5.000
> conversas por ponto. Exige permissão de ver relatórios.

### `lionchat_reports_list_6` — Resumo do Bot
**Use quando:** "como tá o bot resolvendo", "quantos handoffs pra humano"

Retorna SOMENTE estes dois campos (não existe taxa pronta):
```json
{
  "bot_resolutions_count": 45,
  "bot_handoffs_count": 12
}
```
> A "taxa de resolução do bot" NÃO vem pronta. Se o usuário pedir, calcule:
> `bot_resolutions_count / (bot_resolutions_count + bot_handoffs_count)`.

### `lionchat_reports_list_13` — Conversation Traffic (tráfego)
**Use quando:** "horário de pico", "quando tem mais demanda"

Heatmap de volume por hora. Aceita SÓ `timezone_offset` (desde 05/10/2026, sem ele o pico sai no FUSO DA CONTA; antes saía em UTC). ATENÇÃO: janela FIXA a partir de hoje — NÃO aceita `since`/`until`.

> ⚠️ **Instalação anterior a 29/07/2026: o pico sai em UTC MESMO mandando `timezone_offset`.** O fuso
> era resolvido por nome (`"-3"` não é nome de zona), caía em UTC e o horário vinha **3 horas adiantado**
> no Brasil — o movimento das 11:00 aparecia como 14:00. O cabeçalho do CSV mostrava "(GMT-03:00)
> Brasília" mesmo assim, então o erro não se anunciava. Como reconhecer: pico deslocado exatamente 3h
> para frente do que o cliente sabe da operação dele. Corrigido — hoje o balde de dia/hora usa o fuso
> pedido.

### `lionchat_reports_list_16` / `_17` — Tempo real (live)
**Use quando:** "quem tá online agora", "carga atual", "conversas abertas no momento"

São os live_reports (`conversation_metrics` e a versão agrupada). Use estes — e não os resumos
históricos — quando o usuário quiser o agora.

`_16` retorna (campo `snoozed` novo em 29/07/2026):
```json
{ "open": 105, "unattended": 12, "unassigned": 4, "pending": 3777, "snoozed": 1 }
```

> ⚠️ **A FILA REAL é `open + pending + snoozed`.** Só `open` esconde quem está esperando: na conta 19
> davam 105 abertas havendo **3.883 conversas sem resolução** (3.777 pendentes + 1 adiada) — o gestor
> lê que está tranquilo com a fila cheia. Ao responder "quantas estão esperando agora?", some os três
> e diga a quebra. `unattended` e `unassigned` são recortes de `open`, **não some com os outros**.
>
> `_17` (agrupado por time/atendente) NÃO tem `snoozed` nem `pending` — só `open`, `unattended` e
> `unassigned`. Para a fila real por atendente não há campo pronto; avise em vez de somar o que não veio.

**Filtros aceitos (expostos na tool desde 2026-07-24):** `inbox_id`, `assignee_id` e `team_id`,
todos opcionais e combináveis — é o mesmo recorte da tela Visão Geral. Em `_17` o `group_by`
(`team_id` ou `assignee_id`) continua obrigatório e os filtros recortam a base ANTES de agrupar.

### `lionchat_csat_metrics` — CSAT agregado
**Use quando:** "satisfação", "nota média dos clientes", "CSAT"

Retorna SOMENTE estes campos (nem satisfação, nem média, nem taxa de resposta vêm prontas):
```json
{
  "total_count": 80,                    // total de respostas respondidas
  "ratings_count": { "5": 50, "4": 18, "3": 8, "2": 2, "1": 2 },
  "total_sent_messages_count": 210      // pesquisas CSAT enviadas no período
}
```
> ⚠️ **"Satisfação (CSAT)" no LionChat é o PERCENTUAL de notas 4 e 5 — não é a nota média.**
> Sempre foi assim (`store/modules/csat.js`, cartão da tela e cálculo do painel).
>
> **Satisfação** = `(ratings_count[4] + ratings_count[5]) / total_count`.
> No exemplo: (18 + 50) / 80 = **85%**.
>
> **Nota média** = `Σ(nota × ratings_count[nota]) / total_count`.
> No exemplo: (5×50 + 4×18 + 3×8 + 2×2 + 1×2) / 80 = 352/80 = **4,4**.
>
> Os dois números são legítimos, mas **têm nomes diferentes e não podem ser trocados**: 85% e 4,4
> descrevem a mesma conta. Se o usuário pediu "satisfação"/"CSAT", entregue o percentual e diga
> "percentual de notas 4 e 5". Se você apresentar a média, rotule **"nota média"** — nunca
> "satisfação", nunca "CSAT de 4,4". Apresentar a média como satisfação faz o número não bater com o
> painel e o usuário conclui que o relatório está quebrado.
>
> **Taxa de resposta** = `total_count / total_sent_messages_count`.
> No exemplo: 80/210 = **38%**.
>
> **Desde 19/10/2026:** a pesquisa enviada e NÃO respondida deixou de ser apagada (antes a taxa ficava perto de
> 100%). `total_sent_messages_count` respeita `inbox_id`/`team_id`/`user_ids` e o recorte do não-administrador.
> Campo NOVO `response_rate_answered_count` = respostas às pesquisas enviadas no período SEM o filtro de nota — é o
> numerador que a TELA usa para a taxa; prefira `response_rate_answered_count / total_sent_messages_count` quando o
> campo vier.

**Filtros aceitos (expostos na tool desde 2026-07-24):** `user_ids[]`, `inbox_id`, `team_id`, `rating`, `since`/`until` (unix segundos). Agora dá pra recortar CSAT por caixa/atendente direto.

### `lionchat_sla_metrics` — SLA agregado (ENTERPRISE-ONLY)
**Use quando:** "cumprimento de SLA", "quantos prazos estouraram"

> ⚠️ **Pode não existir na conta.** SLA é recurso Enterprise. Se a chamada falhar/retornar vazio,
> informe ao usuário que o relatório de SLA não está disponível no plano dele.

Retorna:
```json
{
  "total_applied_slas": 200,
  "number_of_sla_misses": 9,
  "hit_rate": "95.5%"                   // STRING com "%", NÃO uma fração
}
```
> O `hit_rate` já vem calculado como string (ex.: `"95.5%"`, ou `"100%"` quando não há falhas).
> Não divida nada — apenas exiba o valor.
>
> **Desde 19/10/2026:** `hit_rate` = cumpridos / (cumpridos + estourados) dos SLAs aplicados no período que JÁ
> tiveram desfecho; vem **`null`** quando nenhum teve desfecho (diga "sem desfecho ainda", nunca "100%"). Os que
> ainda estão correndo vêm no campo NOVO `number_of_sla_in_progress`. `number_of_sla_misses` (e a lista/CSV) =
> conversas cujo ESTOURO aconteceu no período, mesmo com o SLA aplicado antes — por isso taxa e violações não fecham
> entre si.

**Filtros aceitos (expostos na tool desde 2026-07-24):** `inbox_id`, `team_id`, `sla_policy_id`, `label_list[]`, `assigned_agent_id`, `since`/`until` (unix segundos).

Latência de detecção: o prazo é conferido a cada 5 min, e desde 21/08/2026 (entra com o próximo
deploy do app depois de 21/08/2026) as conferências saem espalhadas em até 2 min dentro do ciclo —
um estouro pode aparecer em `sla_list`/`sla_metrics` até ~7 min depois do horário-limite. Não é
defeito; não conclua "o SLA não está rodando" por isso.

## Padrões de interpretação

### Comparando períodos
O `previous` (período anterior de mesmo tamanho) é retornado pelo `lionchat_reports_summary` e pelo
resumo do bot (`_6`). Os resumos agrupados (agente/time/inbox/label/canal) e a timeseries NÃO trazem
`previous` — pra comparar, chame o endpoint duas vezes (período atual e período anterior):

```
Esta semana: 142 conversas
Semana anterior: 120 conversas
→ Crescimento de 18%
```

**Dica:** sempre apresente comparativos pra dar contexto.

### Business hours
- Sem `business_hours: true`: tempos médios incluem madrugada/feriado (puxa pra cima)
- Com `business_hours: true`: conta SÓ o tempo dentro do expediente **das caixas que têm expediente
  configurado** (`working_hours_enabled`)

> ⚠️ **NÃO ligue `business_hours: true` por padrão.** O tempo em horário comercial só é gravado para
> caixa com expediente configurado — e a maioria das contas não configura nenhuma (medido em produção:
> **nenhuma das 105 caixas** tinha expediente ligado). Três estados possíveis, e você precisa saber
> reconhecer qual está vendo:
> 1. **Registros antigos (anteriores a 29/07/2026):** foram gravados com **0** quando não havia
>    expediente. Ligar o filtro devolve "tempo médio de primeira resposta: 0 segundos" — número
>    FABRICADO, lido como atendimento instantâneo. Esse histórico não foi migrado, então continua
>    puxando a média para baixo mesmo hoje.
> 2. **Registros novos, sem expediente configurado:** vêm vazios/nulos e o cálculo os ignora. O
>    relatório volta **sem dado** (traço), que é honesto — não é bug, não é falta de conversa.
> 3. **Janela que atravessa 29/07/2026:** mistura os dois. Número não confiável — não use.
>
> **Regra prática:** só use `business_hours: true` se o usuário confirmar que as caixas dele têm
> horário de atendimento configurado. Recebeu 0 ou vazio com o filtro ligado? Refaça SEM o filtro e
> explique o motivo, em vez de reportar "0 segundos" ou "sem atendimento no período".

### CSAT
- Score: 1-5 estrelas
- **"Satisfação"/"CSAT" da plataforma = percentual de notas 4 e 5** (`(4+5) / total`), NÃO a média.
  Não há faixa de referência oficial no produto para esse percentual — para dar contexto, compare com
  o período anterior da própria conta
- A **nota média** é outro número: 4.0+ é bom, 3.5-4.0 é OK, abaixo de 3.5 é alerta. Se apresentar,
  rotule "nota média" — nunca "satisfação"
- Satisfação, média e taxa de resposta NÃO vêm prontas — calcule a partir de `ratings_count`,
  `total_count` e `total_sent_messages_count` (fórmulas na seção do `lionchat_csat_metrics`)
- Taxa de resposta = `total_count / total_sent_messages_count` (baixa = pouco feedback)

### SLA (Enterprise-only)
- `number_of_sla_misses` alto = problema sério, agentes não cumprindo prazos
- `hit_rate` já vem pronto como STRING com `%` (ex.: `"95.5%"`) — só exibir, meta 95%+
- Se a conta não tem Enterprise, o relatório de SLA simplesmente não existe

## Workflows comuns

### "Relatório semanal completo"
```
1. reports_summary com since=7d, type=account → visão geral
2. reports_list (por agente) → ranking
3. reports_list_3 (por label) → tipos de demanda
4. csat_metrics → satisfação
5. sla_metrics → cumprimento
6. Compilar resumo em markdown
```

### "Quem tá com gargalo"
```
1. reports_list_16/_17 (live) → quem tá com muita conversa aberta agora
2. reports_list (por agente, últimos 7d) → quem tá com avg_first_response_time alto
3. Cruzar: agente sobrecarregado E com tempo médio alto
```

### "Mês a mês evolução"
```
reports_list_5 com group_by=month, metric=conversations_count, since=12 meses atrás
```

### "Tempo por etapa do funil" / "conversão de funil"
> ⚠️ NÃO existe endpoint nativo de relatório de funil/Kanban. Componha no client-side:
```
1. kanban_items_list (do funnel desejado) → traz cada card com funnel_stage e stage_entered_at
2. Agrupe por funnel_stage e calcule:
   - tempo por etapa: diferença entre stage_entered_at de etapas consecutivas do mesmo card
   - conversão: nº de cards que chegaram em cada etapa / nº de cards que entraram na anterior
3. Apresente como tabela/etapas — avisando que é um cálculo composto, não um relatório oficial
```

## Pegadinhas comuns

### ⚠️ O relatório por agente NÃO traz CSAT nem tempo online
`lionchat_reports_list` (por agente) retorna só `id`, contagens e tempos médios.
- Para **CSAT por agente**: `lionchat_csat_list` com `user_ids=<id>` e calcule a média.
- Para **status/tempo online**: `lionchat_agent_availability` ou live_reports (`_16`/`_17`).
- Para o **nome** do agente: cruze o `id` com `lionchat_agents_list`.

### ⚠️ Avg time pode ser enganador — e há mediana no resumo geral
Mediana é mais representativa que média (1 conversa que durou 5 dias puxa tudo).

**Desde 29/07/2026 o `lionchat_reports_summary` devolve `median_first_response_time` e
`median_resolution_time`** (segundos), ao lado das médias. **É a mediana que o painel mostra nos dois
cartões de tempo** — use ela. Conta 38, 28-29/07: média de 164,6 horas contra mediana de 1,1 hora,
porque 6 conversas antigas respondidas no dia entram com a idade inteira.

Nos demais (por agente/time/caixa/etiqueta/canal e série temporal `_5`) **só há média** — aí sim
reporte com ressalva: "Tempo MÉDIO de X — pode ter outliers."

### ⚠️ Reports não pegam conversas em tempo real
A maioria dos endpoints é eventually consistent (cache 5min). Pra info real-time use `conversations_meta`.

### ⚠️ Comparativos de período
No `lionchat_reports_summary` (e no resumo do bot), o `previous` já vem com o MESMO tamanho do período
atual. Se since-until = 7d, previous = 7d antes. Pra esses dois, passe `since/until` com o período
inteiro e use o `previous` retornado em vez de comparar na mão.
Nos demais (agente/time/inbox/label/canal e timeseries) NÃO há `previous` — chame duas vezes.

## Jornada do Lead (LionTrack) — relatório novo (2026-06)

`GET /api/v2/accounts/{id}/journey_funnel_reports` — mapa agregado de navegação dos
leads no site ANTES de virarem conversa (nós = páginas, arestas = transições página A → página B,
agrupado por fases configuradas em `liontrack/journey_stages`).

**Filtros (query):** `since`/`until` (janela MÁX 30 dias — acima disso o servidor corta sozinho),
`utm_source`, `utm_campaign`, `device_name`, `country`, `contact_id` (trilha de 1 lead),
`with_conversation=true` (só quem virou conversa).

**Retorno:** `nodes` (página, fase, visitas, visitantes únicos), `edges` (transições com contagem),
totais. URLs vêm SEM querystring (proteção LGPD — e-mail/CPF em URL nunca aparecem).

**Gates:** feature flag `liontrack` (404 se desligada) + permissão de relatórios (admin ou
report_manage). As fases são geridas pelas tools `liontrack_journey_stages_*` (padrão de URL →
fase, match literal de substring, sem regex).

**Perguntas que esse relatório responde:** "por onde os leads entram?", "qual página perde mais
gente?", "quem veio da campanha X navegou por onde antes de chamar?".

## Origem dos Leads — relatório novo (2026-06)

`GET /api/v2/accounts/{id}/lead_origin_reports` (tool `lionchat_lead_origin_reports`) — agrega de
ONDE vieram os leads, cruzando os campos `origin_*` das conversas com os leads órfãos (que ainda não
viraram conversa). É um relatório de LEITURA puro — não cria nem altera nada.

**Por onde chegou x o que converteu (27/12/2026):** `attribution=first` conta pela primeira origem do contato; `attribution=first_and_sale`
soma `sales` e `sales_value`, os cards ganhos no período pela origem que valia na hora da venda. Sem o parâmetro vale a origem atual da
conversa, como sempre. Leads e vendas são grupos diferentes: não calcule taxa entre os dois. Vale também nas ferramentas de lista,
contagem, UTM e planilha.

**Contato importado por planilha (13/11):** ganha origem `import` / tipo `importacao` ("Importação de planilha"), mas
fica FORA dos leads órfãos — só entra no relatório quando tiver conversa (decisão do dono). Uma planilha importada não
aparece como leads no dia da importação.

**Filtros (query, todos opcionais):** `since` / `until` (ISO 8601; default = 30 dias atrás → agora),
`funnel_id`, `platform`, `kind`, `paid`, `campaign`, `adset`, `inbox_id`, `assignee_id`, `group_by`.
`campaign`/`adset` aceitam `__none__` para filtrar so os leads SEM aquele nome (campanha/conjunto vazio).

**`paid` e `by_paid` (25/10/2026) — "veio de anúncio pago?":** junta o clique no anúncio (`paid_ad`) e o formulário
do anúncio (`lead_form`), que `kind` separa. Valores: `paid`, `not_paid` (orgânico, direto, indicação, página de
agendamento, formulário do site), `unknown` (origem cadastrada a mão ou tipo desconhecido) e `unclassified` (sem
origem). Valor fora da lista é ignorado (como se o filtro não viesse). Para "quantos leads vieram de anúncio?",
use `by_paid` ou `paid=paid` — somar só `kind=paid_ad` esquece os de formulário.

**`inbox_id` e `assignee_id` (06/10/2026)** — recortam por caixa de entrada e por responsável da conversa.
**Em conta com mais de uma loja/unidade, SEM `inbox_id` o relatório soma TODAS as caixas** — foi o que fez a
mesma conta misturar duas lojas e não bater com o relatório da Meta. Com qualquer um dos dois ligado, os
**leads órfãos saem da contagem** (contato sem conversa nenhuma não pertence a caixa nem a responsável), então
`orphan_leads` vai a zero e `unique_leads` cai — é esperado, não é perda de dado.

**Retorno:**
- `period` — janela efetiva considerada.
- `totals` — `conversations`, `classified` (com origem identificada), `unclassified` (sem origem),
  `orphan_leads` (leads sem conversa ainda), `unique_leads` (deduplicados por TELEFONE),
  `won_leads` (leads em cards de estágio de Ganho) e `conversion_rate`.
- `unclassified` — `{conversations, won, conversion_rate}` das conversas SEM origem (entram em `totals` mas nao em `by_platform`;
  a venda de uma conversa iniciada pela propria empresa mora aqui). Desde 16/10/2026 a conversa criada pelo nosso
  lado (automação, fluxo, formulário) nasce com a origem que a ficha do contato já tinha; antes ela caía aqui
  até o cliente responder. Vale só de hoje pra frente: as conversas antigas nesse caso continuam sem origem.
- Arrays de quebra: `by_platform`, `by_kind`, `by_campaign`, `by_adset`, `by_creative` e `by_paid` (25/10/2026,
  sempre as quatro linhas `paid`/`not_paid`/`unknown`/`unclassified`, somando o mesmo total do topo). Cada linha
  tem `{value, conversations, won, conversion_rate}`.
- Rótulos de `kind` no painel (25/10/2026): `paid_ad` = "Anúncio (clique)", `lead_form` = "Anúncio (formulário)".

**Conceitos importantes:**
- `won` = cards parados em etapas de GANHO do funil (fechados como sucesso).
- `unique_leads` deduplica por telefone (mesmo lead que falou várias vezes conta 1).
- "orphan lead" = lead capturado (ex: Meta Lead) que ainda não tem conversa associada.

**Gates:** permissão de relatórios (admin ou report_manage).

**Perguntas que esse relatório responde:** "qual plataforma trouxe mais leads?", "qual campanha/
conjunto converteu melhor?", "quantos leads únicos vieram esse mês e quantos fecharam?".

**Valores de `platform`:** `facebook`, `instagram`, `google`, `tiktok`, `linkedin`, `email`, `messenger`,
`audience_network` (Rede de parceiros da Meta), `twitter`, `youtube`, `whatsapp`, `direct`, `custom:<slug>`
(origem cadastrada pela conta) e `other:<palavra>` (quando o `utm_source` do link não é uma plataforma conhecida).

### Lead por lead e por UTM (2026-12-22)

| Pergunta | Ferramenta |
|---|---|
| "Quais são os leads da campanha X? Quem respondeu e em quanto tempo?" | `lionchat_lead_origin_reports_leads` |
| "Quantos são? Algum ficou oculto para mim?" | `lionchat_lead_origin_reports_leads_count` |
| "Quais UTMs esta empresa usa?" | `lionchat_lead_origin_reports_utm_keys` |
| "Quantos leads e vendas por valor da UTM Y?" | `lionchat_lead_origin_reports_by_utm` |
| "Me dá a planilha" | `lionchat_lead_origin_reports_leads_export` (202; siga com `lionchat_data_exports_show`) |

- Os filtros são os do relatório, mais `creative`, `won`, `utm_key` e `utm_value`. `__none__` = "sem esse dado".
- **Páginas de 25 por `cursor`:** o fim é `cursor: null`, nunca uma página curta ou vazia. Para contar ou comparar não pagine:
  use o agregado ou `by_utm`.
- **UTM inventada pela empresa** (ex.: `utm_parceiro`) aparece no relatório sozinha, sem cadastro. Ela só vira campo da
  conversa quando alguém pede para acompanhar (`lionchat_lead_origins_track_custom_utm`).
- A UTM depende de o site ter o código do LionTrack, ou de vir pelo formulário público ou pela página de agendamento.
- **1ª resposta nesta lista:** agente de IA e pessoa contam igual, a mesma regra dos outros relatórios (ver "Quem conta como
  resposta").
- Quem não é administrador vê só os leads que pode abrir (`hidden_count` diz quantos faltam).

### Lead de anúncio da Meta aparece como `other:...` ou Orgânico (2026-09-29)

Em anúncio da Meta que leva ao SITE, a plataforma e o tipo saem dos parâmetros do link (`utm_*`). Se o
gestor de tráfego montou o link de outro jeito (ex.: nome da campanha no `utm_source`), o lead cai como
`other:<primeira palavra>` e `organic`, mesmo tendo vindo de anúncio pago. Caso real: conta 174, 27 leads
como `other:[fh]` em setembro. O conserto é do lado do anúncio: no Gerenciador de Anúncios da Meta, no
nível do ANÚNCIO, campo "Parâmetros de URL", colar

`utm_source={{site_source_name}}&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{adset.name}}&utm_term={{ad.name}}`

A Meta preenche `{{site_source_name}}` com `ig`, `fb`, `msg` ou `an`, que viram `instagram`, `facebook`,
`messenger` e `audience_network`. O LionChat lê `utm_content` como Conjunto e `utm_term` como Criativo (o
modelo comum da internet inverte os dois). O mesmo texto, com botão de copiar, está na tela
Configurações > Integrações > Meta Conversions API, bloco "Configurar o rastreio dos anúncios da Meta".
Leads que já entraram não mudam sozinhos; para corrigir um a um use `lionchat_conversations_set_origin`.
Anúncio que abre direto o WhatsApp não precisa disso (os dados chegam pelo `ctwa_*`).

### Google Ads: o mesmo campo passou a dizer a mesma coisa que na Meta (2026-09-29)

Até 29/09 o campo **Criativo** mostrava o nome do anúncio na Meta e a **palavra pesquisada** no Google —
quem somasse os dois num relatório somava coisas diferentes. Hoje as duas plataformas alimentam os mesmos
campos, e a palavra-chave ganhou lugar próprio.

| No link | Vira no LionChat | Meta | Google Ads | TikTok Ads |
|---|---|---|---|---|
| `utm_source` | Plataforma | `{{site_source_name}}` | `google` | `tiktok` |
| `utm_medium` | Tipo (pago/orgânico) | `paid` | `cpc` | `paid` |
| `utm_campaign` | Campanha | `{{campaign.name}}` | `{campaignid}` | `__CAMPAIGN_NAME__` |
| `utm_content` | Conjunto | `{{adset.name}}` | `{adgroupid}` | `__AID_NAME__` |
| `utm_term` | Criativo | `{{ad.name}}` | `{creative}` | `__CID_NAME__` |

A tabela viva está em Configurações > Origens de Lead e sai de uma fonte única no servidor. **TikTok é só
referência de como montar o link — não há integração com ele.** O Google entrega apenas CÓDIGO: o
ValueTrack não tem `{campaignname}`, então ali aparece número onde a Meta mostra nome.

**O modelo do Google começa com `{lpurl}`, nunca com o endereço do site.** `{lpurl}` é o marcador que o
próprio Google troca pela página do anúncio no clique — serve para a campanha inteira e não há nada para
editar. Colar o endereço no lugar dele faz o link chegar duplicado, e a doc do Google diz que a página
quebra. Aconteceu em produção com quem seguiu a versão anterior da tela.

**Os 9 dados do Google viraram atributos de conversa** e por isso agora dão para filtrar, segmentar e usar
como público de campanha (antes apareciam no painel e eram invisíveis para tudo isso): `google_keyword`
(Palavra-chave), `google_match_type`, `google_device`, `google_network`, `google_placement`,
`google_ad_position`, `google_campaign_id`, `google_adgroup_id`, `google_creative_id`.
Desde 06/10/2026 são 12: entraram `google_feed_item_id` (a extensão do anúncio que foi clicada),
`google_loc_physical` (o lugar onde a pessoa estava ao clicar) e `google_loc_interest` (o lugar que ela
pesquisou). **Os três são CÓDIGOS numéricos do Google, não nomes** (ex.: `1001773`) — servem para filtrar por
igualdade ou por "preenchido", não para ler o nome da cidade.

**A palavra-chave só existe em campanha de BUSCA.** Medido na produção em 29/09: 39% dos cliques são
Performance Max, onde o Google não informa palavra-chave, conjunto nem anúncio — nesses a linha vem vazia,
e isso é do Google, não do LionChat. Em busca ela chega normalmente.

Para isso funcionar o **LionTrack precisa estar instalado no site**: é ele que captura esses parâmetros do
endereço e entrega ao LionChat quando a pessoa chama no WhatsApp. Sem ele chega só o identificador do
clique (`gclid`).

### Atributos de anúncio (`ctwa_*`) — dois novos e nomes alinhados (2026-08-01)

Conversa que veio de anúncio "Clique para WhatsApp" carrega atributos `ctwa_*` (`ctwa_campaign_name`,
`ctwa_adset_name`, `ctwa_ad_name`, `ctwa_creative_name`, `ctwa_source_url`…). Eles são atributos de
conversa normais: dá pra filtrar (`lionchat_conversations_filter`), usar em público de campanha e ler
em flow (`{{trigger.ad.*}}`).

Dois deles apareciam no painel **sem cadastro nenhum** e por isso não dava pra filtrar por eles em
lugar algum. Foram criados em 01/08 e agora funcionam como os demais:

| Chave | Rótulo | Tipo |
|---|---|---|
| `ctwa_conversion_source` | Plataforma de Origem do Anúncio | texto |
| `ctwa_conversion_delay_seconds` | Tempo até a Conversão (s) | número |

Na mesma data os rótulos de exibição dos `ctwa_*` foram alinhados com os do painel. **As CHAVES não
mudaram** — flow, automação, campanha e filtro guardam a chave, nunca o rótulo, então nada que já
existia quebrou. Se o cliente disser que "o nome do campo mudou", é só o rótulo na tela.

## Quando o usuário pede algo MUITO específico que não existe num endpoint

Se a pergunta requer cálculos custom (ex: "conversas por agente que duraram mais de X minutos"):
1. Liste as conversations com filtros
2. Filtre no client-side
3. Agrege e apresente

Mas avise: "essa métrica não existe pronta — vou compor a partir de dados crus"

## Custos de chamadas (importante!)

Endpoints de relatório podem retornar **MUITOS** dados:
- `reports_list_5` com `group_by=day, since=1 ano` → 365 datapoints
- `csat_list` sem filtro → milhares

**Sempre limite período** quando o usuário não foi específico. Se pediu "esta semana", use 7d. Se pediu "vamos ver tudo", confirme antes (ano inteiro pode ser muito).

---

## Relatórios personalizados — ler, calcular e montar (2026-08)

É a aba **Personalizados** dentro de Relatórios: o cliente monta blocos (gráficos e tabelas) e salva
num painel. Tudo aqui é de **administrador ou de quem tem "Gerenciar relatórios"** — quem não for recebe **401** (não é problema de
conexão do conector; não mande reconectar).

| Ferramenta | Para quê |
|---|---|
| `lionchat_custom_dashboards_list` | Quais relatórios existem, já com os blocos dentro |
| `lionchat_custom_dashboards_widget_data` | O número de um bloco **já salvo** |
| `lionchat_custom_dashboards_preview_widget` | Monta um bloco **na hora** e calcula, sem salvar |
| `lionchat_custom_dashboards_create` | Cria um relatório que **aparece na tela do cliente** |
| `lionchat_custom_dashboards_update` | Altera (substitui a lista de blocos) |
| `lionchat_custom_dashboards_destroy` | Apaga, **sem desfazer** |

As três últimas **alteram o que o cliente vê** e só rodam com `confirm: true` — confirme com ele o
que exatamente vai mudar antes de reenviar.

### `preview_widget` é a ferramenta mais poderosa deste guia

Ela responde pergunta de relatório que **nenhuma outra ferramenta cobre**, porque monta o recorte na
hora. Exemplo real: *"quantos cards foram ganhos em cada etapa do funil 12 nos últimos 30 dias"* —
nenhum `reports_*` responde; aqui é `funnel_stages` + `date_basis: closed` + `status: won`.

Não é consulta livre: escolha um `widget_type` e preencha **só os campos daquele tipo**.

### Os 9 tipos de bloco

| Tipo | Campos | Recurso exigido |
|---|---|---|
| `conversations_timeseries` | `metric` (conversations, incoming_messages, outgoing_messages, resolutions, reopens, avg_first_response_time, avg_resolution_time) · `bucket` (day/week/month) · `scope_type`+`scope_id` · `time_range` | — |
| `entity_ranking` | `dimension` (agent/inbox/team/label) · `metric` (conversations, resolutions, avg_first_response_time, avg_resolution_time) · `time_range` | — |
| `csat_summary` | `time_range` | — |
| `sla_summary` | `time_range` | `sla` (Enterprise) |
| `funnel_stages` | `funnel_id` · `date_basis` (created/moved/closed/any) · `status` (all/open/won/lost) · `measure` (count padrão / value = soma do valor dos cards) · `time_range` | `kanban_board` |
| `stage_entries` | `funnel_id` · `measure` (count/value) · `time_range` — quantos cards DISTINTOS ENTRARAM em cada etapa no período (histórico desde 12/07/2026) | `kanban_board` |
| `calls_report` | `dimension` (agent/inbox) · `scope_type` (`inbox` desde 27/08/2026; `team` desde 02/10/2026, só com `dimension: agent`, opcional) + `scope_id` · `time_range` — ligações / atendidas / não atendidas / não concluídas / tempo total / tempo médio | — |
| `lead_origin` | `time_range` | `liontrack` |
| `agent_report` | `dimension` (agent/team/inbox) · `scope_type`+`scope_id` · `columns[]` · `time_range` | — |
| `eclinica_no_show` | `dimension` (unit / operator / date) · `time_range` · `no_show_over_scheduled` (true/false, nasce desligada) · `only_first_visit` (true/false, nasce desligada) — faltas na agenda da e-Clínica: agendados / compareceram / faltaram / desmarcados / sem desfecho / % de falta (o rótulo da coluna declara a base) | `eclinica_integration` |
| `eclinica_conversion` | `dimension` (unit / operator) · `time_range` · `count_retorno_as_consulta` (true/false, nasce LIGADA) — consultas que viraram procedimento: consultas / viraram procedimento (até 60 dias) / % / procedimentos / não classificado | `eclinica_integration` |

**Os dois blocos da e-Clínica (09/09/2026)** leem os eventos da agenda (`eclinica_webhook_events`) e
só existem em conta com a integração ligada. Três regras que mudam o número e por isso estão na tela:

- a régua é a **data da consulta**, não a data em que o evento chegou, e só conta data já passada;
- `operator` é sempre **(unidade, operador)** — o número do operador é por filial e se repete entre
  elas, então uma linha "Operador 2" sem unidade não corresponde a ninguém;
- a **% de falta** é calculada sobre os desfechos conhecidos (compareceram + faltaram), e a coluna
  **"Sem desfecho"** mostra quanto da agenda não teve desfecho anotado. Medido em agosto/2026: isso
  vai de 6,9% a 33,1% conforme a unidade, e a filial que menos anota apareceria como a melhor da
  rede se a conta fosse sobre "agendados". Leia sempre as duas colunas juntas.
- **bloqueio de agenda fica FORA dos dois blocos** (10/09/2026): a e-Clínica guarda na mesma tabela as
  linhas que só reservam horário ("BLOQUEIO", "DAY OFF", "FERIADO", "SEM ATENDIMENTO"). O corte é por
  **ausência de paciente E ausência de qualquer desfecho** — nunca por nome (essa lista não fecha). Na
  conta 56 eram 267 linhas em 30 dias entrando como "Sem desfecho".
- **`no_show_over_scheduled`** (true/false, nasce desligada — 10/09/2026): ligada, a % de falta passa a
  ser `faltaram / agendados`, e a unidade que não anota desfecho aparece como a melhor da rede; o rótulo
  da coluna declara qual base está valendo. Aceita `"true"`/`"false"` em texto; outro valor = 422.
- **`only_first_visit`** (true/false, nasce desligada — 28/09/2026, só no `eclinica_no_show`): ligada, a
  tabela conta **só a consulta inicial** — retorno, sessão de tratamento e procedimento ficam de fora — e
  o rótulo da primeira coluna troca de "Agendados" para "Consultas iniciais". A regra lê o TEXTO do
  compromisso, porque a clínica escreve o tipo por extenso: começa com `CONSULTA` **e** não contém
  `RETORNO`. Medido na conta 56 (01 a 24/09/2026): "CONSULTA INICIAL" 1.445 vezes e "CONSULTA DE RETORNO"
  192; Sorocaba tem 1.023 compromissos para 99 consultas iniciais. Use quando o pedido falar em primeira
  consulta, consulta inicial, paciente novo ou primeiro atendimento. Aceita `"true"`/`"false"` em texto;
  outro valor = 422.
- no bloco de conversão, **a lista de nomes de procedimento foi abolida** (10/09/2026): começa com
  `CONSULTA` ou contém `RETORNO` (em qualquer posição) é consulta; **todo o resto que tem paciente é
  procedimento**. Desde 28/09/2026 o `RETORNO` é testado ANTES do prefixo `CONSULTA`: até ali
  "CONSULTA DE RETORNO" era lido como consulta NOVA (192 agendamentos em 24 dias, 9,8% do que o bloco
  contava como consulta). Com `count_retorno_as_consulta` ligada o número não muda; só muda para quem a
  desligou — e ali é o conserto do que a chavinha sempre prometeu. Antes, 1.961 agendamentos em 30 dias (13,8% da agenda) caíam em "Não classificado" só
  por escrita diferente do nome ("ONDAS 1/3" x "ONDAS DE CHOQUE").
- **`count_retorno_as_consulta`** (true/false, nasce LIGADA — 10/09/2026): ligada, o bloco responde "de
  toda consulta atendida, quantas viraram tratamento"; desligada, "do paciente NOVO, quantos fecham" — o
  retorno sai da base para "Não classificado", nunca para procedimento. Medido (jun-ago/2026): 48,4%
  ligada contra 35,1% desligada. Aceita `"true"`/`"false"` em texto; outro valor = 422.

`stage_entries`, `calls_report`, `measure`, `today`/`yesterday` e os metadados `title`/`width`/`height`
são commits de 21/08/2026 (entram com o próximo deploy do app depois de 21/08/2026); `custom` em
todos os tipos está no ar desde 19/08/2026.

**`time_range`:** `today`, `yesterday` (desde 21/08 — o menor período era 7 dias), `last_7_days`,
`last_30_days`, `this_month`, `last_month` e `custom` (com `from`/`to`, **em qualquer tipo** desde
19/08/2026). **A janela `custom` não pode passar de 92 dias** — o teto é da janela, não do tipo;
"esse ano" é recusado com a explicação. `today`/`yesterday` resolvem no fuso do `timezone_offset`
enviado — mande o da conta.

**Metadados do bloco (irmãos de `widget_type`, fora dos params):** `title` (nome que a pessoa dá ao
bloco, até 80 caracteres; vazio = o painel mostra o rótulo do tipo), `width` (1 a 4 colunas; padrão
2) e `height` (`normal` | `tall`). Preencha `title` em todo bloco que você criar — quatro blocos de
funil sem nome chegam indistinguíveis pra quem lê depois.

**Colunas do `agent_report`:** `leads`, `atendidos`, `resolvidas`, `abertas`, `pendentes`, `adiadas`,
`label_count` (exige `label_id`) e `conversao` (exige `denominator` e `numerator`, que é **lista de
IDs de etiqueta**, nunca nome de métrica).

**Seis colunas por PESSOA (novas, 02/10 e 03/10/2026 — só com `dimension: agent`; em tabela por equipe ou
caixa o salvamento é RECUSADO com o motivo):**

| `metric` | O que mostra | Cuidado |
|---|---|---|
| `primeira_resposta` | Tempo **médio** da 1ª resposta do atendente | Conta **só o horário comercial da conta** (o do SLA). Sem horário ligado na conta, cai no relógio corrido. O início é quando a IA passou a conversa (ou a reabertura/criação), não o instante da atribuição — pode divergir do SLA por alguns minutos. Vem em segundos; quem não respondeu nada no período vem vazio (travessão), nunca "0s" |
| `tempo_resposta` | Tempo médio entre respostas, depois da 1ª | Mesma regra de horário. Registro de `reply_time` |
| `ligacoes_feitas` | Ligações que a pessoa **fez** (`outbound`), atendidas ou não | Recebidas não entram. Acompanha o recorte por caixa; VTCall e Zenvia quase não gravam caixa |
| `ligacoes_recebidas` | Ligações **recebidas** ligadas à pessoa (`inbound`) | No VTCall o atendente só é gravado quando atende: na prática são as que ela **atendeu**. A que ninguém atendeu não tem dono — fica na linha "Sem responsável" do `calls_report` |
| `tempo_falado` | Tempo total em ligação da pessoa (feitas + recebidas), em segundos | Mesma definição do "Tempo falado" do `calls_report`. Sem ligação = 0 (a tela e o aviso mostram travessão) |
| `taxa_ligacao` | Ligações feitas ÷ leads, em % | `denominator` opcional: `leads` (padrão, a definição do Wesley — "100 leads, 10 ligações = 10%") ou `atendidos`; outro valor é recusado. Pessoa sem lead dá 0,0%, nunca erro |

O `as` dessas colunas é honrado (diferente das métricas núcleo). Exemplo de bloco do Instituto Homem:
`{"widget_type":"agent_report","chart_type":"table","dimension":"agent","scope_type":"team","scope_id":142,
"columns":[{"metric":"leads"},{"metric":"atendidos"},{"metric":"primeira_resposta"},
{"metric":"tempo_resposta"},{"metric":"ligacoes_feitas"},{"metric":"ligacoes_recebidas"},
{"metric":"tempo_falado"},{"metric":"taxa_ligacao"}]}`.

### Como ler a resposta (campo `shape`)

| `shape` | Estrutura | Cuidado |
|---|---|---|
| `series` | `{series: [{timestamp, value}]}` | `timestamp` é unix em segundos. As duas métricas de tempo vêm em **segundos** e trazem também `count` por ponto |
| `categories` | `{categories: [{label, value}]}` | `funnel_stages` vem **na ordem das etapas do funil**, nunca por valor — não reordene |
| `scalar` | `{value, total, secondary}` | Use o `total` para separar "ninguém respondeu" de "zero legítimo". **SLA sem nenhum prazo aplicado devolve 100.0** — não anuncie "100% de cumprimento" sem olhar o total |
| `table` | `{dimension, columns, rows, total}` | O `total` **não é a soma das linhas** (contagem própria por métrica) e pode ser MENOR que ela — a mesma conversa atribuída a duas pessoas no período aparece nas duas linhas e conta uma vez no total. **Desde 28/09/2026 quem saiu da conta TEM linha**, marcada com `former: true` (antes sumia e ficava só no total). Cada linha leva `entity_id` (o código do atendente/equipe/caixa) — **use ele para identificar**, nunca o `label`: dois cadastros podem ter o mesmo nome visível. O total ainda pode ser MAIOR que a soma: ele inclui quem não tem linha (acesso de suporte, e quem saiu sem nome guardado) |

### Armadilhas que fazem o bloco sair errado

1. **`scope_type`/`scope_id` têm sentido DIFERENTE por tipo — e, no `agent_report`, por VALOR
   (desde 27/08/2026).** No `conversations_timeseries` = "o gráfico é só daquela entidade". No
   `agent_report`: `team`/`agent` = "mostre só as linhas de quem é dessa equipe/agente" (contando o
   trabalho da pessoa na conta INTEIRA); `inbox` = recorte de CAIXA (membros da caixa, contando SÓ
   o que fizeram naquela caixa — é o desenho de "relatório por médico/unidade"). `inbox` +
   `dimension: team` é RECUSADO com motivo. No `calls_report`, `scope_type: inbox` conta só as
   ligações daquela caixa — **ligação sem caixa fica de fora** (VTCall ~90% e Zenvia 100% das
   ligações não têm caixa; LionCalls e Wavoip têm em 100%). **Desde 02/10/2026 o `calls_report`
   também aceita `scope_type: team`** (recorta as LINHAS: só quem é da equipe, inclusive quem saiu
   dela; só com `dimension: agent`, com `inbox` é recusado). A linha "Sem responsável" (ligação que
   ninguém atendeu) **continua aparecendo** de propósito. Confundir troca a conta inteira.
2. **Campo fora da lista é descartado em silêncio.** Se um valor "não fez efeito", provavelmente o
   nome do campo está errado.
3. **Sempre envie `timezone_offset` em HORAS, derivado do fuso DA CONTA** (`account_show.timezone`;
   Brasília = `-3`, Cuiabá/Campo Grande/Manaus = `-4`). Sem ele o cálculo é em UTC e o número não
   bate com o que o cliente vê na tela.
4. **`update` substitui a lista de blocos inteira.** Leia com `list`, altere o array, devolva
   completo — e preserve o `id` de cada bloco que já existia.
5. **`list` não pagina.** Se a resposta vier com aviso de corte, **não** use aquela lista para montar
   um `update`: você apagaria os blocos que não chegaram.
6. **Recurso não liberado devolve 422 com `code: "feature_unavailable"`** — a resposta certa é "sua
   conta não tem esse recurso", nunca "não há dados".

### Fluxo recomendado para "me monta um relatório de X"

1. `preview_widget` para **testar o desenho** e conferir que o número faz sentido.
2. Mostre o número ao usuário e confirme que é o que ele quer.
3. `create` com `confirm: true`, usando o mesmo desenho.

---

## Relatório personalizado como FONTE de um resumo escrito (2026-08-21)

O caso de uso: o cliente deixa um relatório montado na tela e pede *"me traz o relatório XPTO todo
dia"*. Em vez de garimpar dado em dez ferramentas, **leia o relatório salvo e escreva o texto**.

### O passo a passo

1. `lionchat_custom_dashboards_list` — ache o relatório pelo nome.
2. `lionchat_custom_dashboards_list` (ou `_show`) devolve `widgets[]`, cada um com `id`, `title`,
   `widget_type` e os params. **É o `title` que diz o que aquele bloco é** — sem ele, quatro blocos
   do mesmo tipo chegam indistinguíveis.
3. Para cada bloco: `lionchat_custom_dashboards_widget_data` com o `widget_id`.
   **Mande sempre `timezone_offset`, lido do fuso DA CONTA** — `lionchat_account_show` devolve o
   campo `timezone` (ex.: `America/Sao_Paulo`); converta para horas. **Não assuma -3.** O padrão da
   plataforma é São Paulo, mas a conta pode ter outro: Mato Grosso do Sul é -4, e há cliente fora do
   Brasil. Sem o fuso certo, o número não bate com a tela — e numa janela de UM DIA uma hora de
   diferença joga o que aconteceu de madrugada para o dia errado.
4. Para um resumo DIÁRIO, mande também **`time_range: 'yesterday'`**. Isso recalcula o bloco naquela
   janela **sem alterar o relatório salvo** — o cliente continua vendo os 30 dias dele na tela.
5. Escreva o texto a partir dos números. Não invente linha que o relatório não tem.

### Regras que evitam relatório mentiroso

- **Bloco sem `title`**: diga o tipo e o período em vez de adivinhar ("Etapas do funil, últimos 30
  dias"). Nunca chute de qual médico/equipe é.
- **Zero é resposta, não erro.** Etapa sem card, atendente sem ligação: escreva zero. Só diga "sem
  dado" quando a chamada falhar de verdade.
- **Não some blocos de janelas diferentes.** Um bloco em 7 dias e outro em 30 no mesmo relatório é
  comum; somar os dois inventa número.
- **`total` do shape `table` NÃO é a soma das linhas** em toda métrica — é contagem própria. Leia o
  que vem, não recalcule.
- **Recorte e métrica não são negociáveis pelo agente**: `widget_data` só aceita mudar a JANELA
  (`time_range`/`from`/`to`/`bucket`). Se o cliente pedir "o mesmo relatório só que por caixa", isso
  é editar o relatório (com confirmação), não um override.

### Escolher entre os dois blocos de funil (erro fácil)

| Pergunta | Bloco |
|---|---|
| "Quantos agendamentos aconteceram no período?" | `stage_entries` |
| "Como está (ou estava) o funil / quantos estão em cada etapa?" | `funnel_stages` |

`funnel_stages` conta quem **estava** na etapa no FIM do período (período até hoje = agora; 19/10/2026); card que
entrou e depois saiu antes do fim some dele. Medido em produção: **25% de diferença**. Num período passado ele pode
trazer as linhas extras "Etapa desconhecida"/"Etapa removida" (cards sem histórico daquela época / etapa apagada
depois) — mostre-as com esse nome. `stage_entries` lê o histórico de movimentação e conta **card distinto** (quem
volta pra etapa conta uma vez só); no modo `measure: value` também é um valor por card (o da última entrada no
período).

**Limite do `stage_entries`**: o histórico só existe a partir de **12/07/2026** e tem retenção de
365 dias. Período que alcance antes disso devolve MENOS do que aconteceu — avise em vez de
apresentar o número como completo.

### Ligações (`calls_report`)

Colunas: Ligações · Atendidas · Não atendidas · **Não concluídas** · Tempo total · Tempo médio.

- "Não concluídas" são as que ficaram presas (tocando, em andamento, falhou, cancelada). **Não as
  chame de "não atendidas"** — são coisas diferentes e a soma das três tem que fechar com o total.
- **LionCalls, desde 23/10/2026:** ligação RECEBIDA que alguém atendeu no CELULAR do número (fora do painel) conta como
  **Atendida**, com duração zero e sem gravação. Antes dessa data ela entrava em "Não atendidas" — ao comparar períodos
  que atravessam 23/10, avise que a regra mudou.
- Tempo médio já vem calculado sobre as ATENDIDAS. Não recalcule dividindo pelo total.
- **Ligação sem atendente tem linha própria** e pode ser boa parte do volume (23% numa conta real).
  Não a esconda ao resumir por pessoa.
- A tabela lista só quem teve ligação no período — atendente ausente da tabela fez zero.
- **VTCall (11/09/2026):** "Feitas" conta também a ligação discada direto no aparelho de ramal cadastrado. No botão a
  central marca "atendida" sempre; no aparelho, só quando o cliente atende — não compare a taxa de atendidas de quem
  liga pelo botão com a de quem liga pelo aparelho.

### Agendamentos (`lionchat_booking_reports`) — 2026-08-19

`GET /api/v2/accounts/{id}/booking_reports` — a aba Relatórios > Agendamentos. Unidade = o
AGENDAMENTO (Booking). Params: `since`/`until` (datas; padrão 30 dias pra trás E 30 pra frente,
porque agenda tem futuro), `event_type_id`, `user_id` (responsável da tarefa), `status`
(`pending` | `completed` | `cancelled` | `snoozed`), `group_by` (`day` | `week` | `month`).
Resposta: `totals` (`total`, `pending`, `completed`, `cancelled`, `snoozed`, `attended`, `no_show`,
`attendance_rate`, `attendance_basis`), `timeline`, `by_event_type`, `by_agent`, `by_origin` e
`treatments`.

- **`source=agenda`** (14/10): troca a fonte para os compromissos marcados À MÃO na Agenda, sem
  Booking — ligação, reunião, videochamada e tipos da conta (tarefa comum e evento do Google ficam
  fora). Use quando a conta não usa Booking e o relatório normal vem zerado. Nessa opção o tipo vai em
  `task_type` (não `event_type_id`; a lista vem em `appointment_types`), `by_agent` conta pelos
  responsáveis (quem tem dois aparece nas duas linhas, os totais contam uma vez), `by_origin` vem vazio
  e `treatments` vem nulo.
- **`attended` / `no_show`** (15/09) são as marcas Compareceu/Faltou do compromisso
  (`account_tasks.attendance`), um eixo próprio: **não mudam a situação** — compromisso "faltou"
  continua `pending` até alguém concluir ou cancelar, igual a Agenda mostra.
- **`attendance_rate` (regra de 15/09) = compareceram / (compareceram + faltaram)**, em %. Período em
  que NINGUÉM marcou presença (dado anterior a 14/09, equipe que só conclui/cancela) cai na regra
  antiga — concluídos / (concluídos + cancelados), pendentes FORA — e `attendance_basis` diz qual
  valeu: `attendance` ou `status`. Não recalcule com o total; diga qual base valeu.
- **`treatments`** (refeito em 15/09 à noite) é o bloco "Programas" da tela. **O período
  (`since`/`until`) VALE** — decisão do dono; `event_type_id` recorta; `user_id` e `status` NÃO recortam
  (são da tarefa, não do programa). Três andares:
  1. **Programas**: `em_andamento` (não tinha terminado no FIM do período), `atrasados` (medido no fim do
     período, nunca em "hoje"), `comecaram`, `concluidos` e `encerrados` — esses três só contam se a data
     cair DENTRO do período ("concluído" não tem data no banco: vale a data da última sessão usada).
     `sessoes_planejadas`, `sessoes_usadas` e `percentual` são **só dos em andamento** (somar os concluídos
     puxaria para 100).
  2. **Sessões do período**: `previstas` = `marcadas` + `nao_marcadas`; `aconteceram`, `faltaram` e `taxa`
     = aconteceram / (aconteceram + faltaram), em %. `nao_marcadas` é a sessão que o plano previa e
     ninguém agendou — é PREVISÃO, não existe no banco.
  3. **`parados`** `{programas, sessoes_restantes}`: em andamento sem nenhuma sessão futura marcada.
  Vêm também `duracao` `{programas, dias_reais, dias_previstos}` (médias dos que concluíram no período;
  `null` sem dado), `linha[]` e `por_tipo[]` (mesmos campos por `tipo`, ordenado pelos em andamento).
  Cada ponto de `linha[]` traz `period`, `previstas`, `aconteceram`, `faltaram`, `aguardando` (marcada e
  ainda sem Compareceu/Faltou — campo de 16/09) e `nao_marcadas`; as quatro últimas somam `previstas`. O
  período inteiro vira ponto, com zero nos dias vazios; lista vazia = nenhum programa no período.
  "Usada" = compareceu OU faltou (a falta consome). **Não há valor em reais** (o programa não guarda
  preço). Ver `lionchat://docs/agenda-multiplas-unidades` §7.
- A SITUAÇÃO vem da tarefa da Agenda (`account_tasks.status`), não de `bookings.status` — quem
  conclui/cancela pela Agenda deixa o booking parado em "confirmado". Ler `bookings_*` direto pra
  contar "concluídos" dá zero.
- `snoozed` (adiado) aparece separado de `pending` de propósito.

### Faturamento (`measure`)

`measure: 'value'` faz `funnel_stages`/`stage_entries` somarem o VALOR dos cards em vez de contar.
Combinado com `status: 'won'` + `date_basis: 'closed'`, dá o faturamento ganho da etapa no período.

**Cuidado ao escrever**: se os cards do cliente têm valor padrão (todos com o mesmo número), a soma
não é faturamento — é o padrão multiplicado. Se todos os valores forem idênticos, desconfie e diga.

## Avisos — o resumo diário nativo no WhatsApp (2026-08-27)

O caso da seção anterior ("me traz o relatório todo dia") virou **funcionalidade nativa**: a aba
**Relatórios > Avisos** manda, todo dia no horário escolhido, o resumo em texto de um relatório
personalizado num grupo/conversa de **WhatsApp QR**, com o texto escrito pela IA da conta. Ferramentas
`lionchat_report_alerts_*` (criar, editar, listar, excluir, enviar agora, histórico, prévia). Só
administrador; teto de 10 por conta.

### O fluxo seguro (aprendido em produção, 27/08)

1. **Crie DESLIGADO** (`enabled: false`) — aviso criado ligado DENTRO da janela do dia
   (`send_hour` até +3h, fuso da conta) dispara no próximo tick de hora, e o grupo do cliente
   recebe sem ninguém ter validado.
2. **Rode a prévia** (`report_alerts_preview` → token → `report_alerts_preview_status`): mesmo
   motor do envio, sem mandar nada. Mande a mesma `frequency` do aviso (`daily` ou `weekdays`). Mostre o texto pra pessoa aprovar.
3. **Só então ligue** (`report_alerts_update` com `enabled: true`).

### Regras do texto (a IA do Aviso NÃO é a IA do chat)

- A conferência de números **reprova qualquer número que não exista no relatório** — a IA nunca
  calcula, soma nem inventa percentual. Reprovou = sai o texto padrão do sistema (fiel, bloco a
  bloco). **Percentual confiável = bloco `stage_conversion` no relatório** (o motor calcula).
- Prompt que pede pra **renomear/reorganizar seções já fez a IA trocar rótulos de números** (caso
  real: "Novos leads: 9" com o número do bloco de atendentes). O prompt que funciona: *"mantenha os
  títulos e TODOS os números exatamente como estão, não renomeie seções, não calcule nada, inclua
  TODOS os blocos"*.
- Teto do texto: 60.000 caracteres (o do WhatsApp) — relatório inteiro cabe.
- A mensagem entra na conversa como **mensagem de sistema**: automações e fluxos ativos naquela
  conversa reagem a ela; não conta como resposta de atendente, não mexe em SLA nem apaga o
  "cliente aguardando".

### Diagnóstico ("o grupo não recebeu")

`report_alerts_deliveries` é o histórico (90 dias, texto congelado de cada envio):
`sent` = saiu, aguardando recibo · `confirmed` = **entregue com recibo do canal** (o selo verde só
existe com evidência) · `send_failed` = recusado (motivo em `error_message`; caixa desconectada é o
clássico) · `skipped_late` = não saiu no horário (janela de 3h estourada; tenta amanhã) · `error` =
falhou antes do envio. `test_mode: true` = disparo manual. Na lista, `next_send_on` diz o próximo
envio previsto e `last_delivery_status`/`last_error` resumem o último.

### Bloco `stage_conversion` — percentual entre etapas (entra com o próximo deploy pós-27/08)

`widget_type: 'stage_conversion'`: conversão calculada PELO MOTOR — cards **distintos** que entraram
nas etapas de `numerator_stage_ids` ÷ os que entraram nas de `denominator_stage_ids`, na janela
(mesma fonte histórica do `stage_entries`). Ex. real: Consulta Agendada ÷ (Novos Leads + Agendamento
Pendente). Card que passou por duas etapas do denominador conta UMA vez (somar deflaria a taxa).
`chart_type: 'number'`; shape scalar (value = %, total = base; total 0 = "sem dados"). Os ids de
etapa são as CHAVES do hash `stages` do `lionchat_funnels_show`. Janela curta pode passar de 100%
(agendou hoje um lead que entrou ontem) — é verdade do dado, explique em vez de esconder.

### Recorte por caixa nos blocos de tabela (2026-08-26, já no ar)

Em `agent_report` e `calls_report`, `scope_type: 'inbox'` + `scope_id` recorta **de verdade** pela
caixa: membros da caixa contando SÓ o que fizeram nela (era o defeito dos relatórios por médico
saírem iguais). `'agent'`/`'team'` seguem sendo recorte de PESSOAS (trabalho na conta inteira);
`'inbox'` + `dimension: 'team'` é recusado. E `lead_origin` passou a respeitar `time_range`.

## Juiz do Supervisor

`lionchat_captain_judge_runs_results` traz, por IA, o que o juiz respondeu nas conversas já analisadas: nota, disse e não fez, não soube responder, o que travou, objeções e a média de quanto a IA seguiu cada cenário. `lionchat_captain_judge_runs_conversations` abre as conversas por trás de um número, e `lionchat_captain_judge_runs_current` mostra o andamento. São só leitura. A análise é iniciada pelo botão do Supervisor no painel, por um administrador: não há ferramenta para iniciar. Sempre traga os avisos de `warnings`, e não trate a resposta do juiz como fato: ela é uma avaliação e pode errar.

## Quadros das telas dentro do relatório personalizado (23/12/2026)

Um bloco com `widget_type: "native_card"` é um quadro pronto de uma tela de relatório: Visão geral, Conversas, Agentes, Etiquetas,
Caixas, Times, CSAT, SLA, Kanban, Agendamentos, Formulários, Origem dos Leads, Jornada do Lead, Bot e Campanhas.

- **Leia pelo `lionchat_custom_dashboards_widget_data`**, como qualquer bloco (`widget_id` = o `id` do item). A resposta já vem escrita como
  na tela: use `display` (e `note`), e diga de onde é com `origin`. `period` e `report_scope` mostram o período e o filtro usados.
- **Período e filtro:** sem mandar nada, vale o padrão salvo do relatório, ou 30 dias. Para outro período mande `time_range`
  (`last_7_days`, `last_30_days`, `this_month`, `last_month`, `yesterday`, `today`) ou `time_range: custom` com `from` e `to` (até 366 dias).
- **`saved_filter_dropped: true`:** o filtro guardado aponta para algo apagado e o número é da empresa inteira. Avise a pessoa.
- **422 com `code: native_card`:** mapa ou lista com nome de cliente, que só aparece no painel. Diga isso e siga com os outros.
- **`limited_to_days` em `period`:** a Jornada do Lead olha no máximo 30 dias; use as datas que vieram, não as que você pediu.
- **Quadro que cita algo apagado (422):** o time, funil ou campanha não existe mais. Diga para editar o relatório no painel.
- **Período pesado demais (422):** peça um período menor. Não some pedaços: média, taxa e contagem de pessoas sairiam erradas.
- **Antes de editar, leia o relatório de novo** (`lionchat_custom_dashboards_show`) e devolva TODOS os itens, com o `settings` de cada quadro
  igual ao lido. Quadro reenviado sem `settings` passa a mostrar a empresa inteira. Não mande `unavailable_reason`.
- **Limites:** 24 itens, dos quais até 12 blocos montados à mão. Tamanho fora do limite do quadro é corrigido sozinho.
- **Resumo diário no WhatsApp:** os quadros vão no texto, com os números até ontem (em aviso de dias úteis, na segunda-feira, de sexta a domingo) e o filtro do padrão salvo. Só não serve o relatório que
  tem apenas mapas e listas de clientes.
- **Campanhas:** o quadro conta mensagens enviadas no período; o cartão da campanha conta desde o começo.
- CSAT e SLA da empresa inteira: administrador e quem tem "Gerenciar relatórios". Atendente comum recebe só os próprios números.
