# Modelo de Dados LionChat (Detalhado)

Mapa completo de entidades, relacionamentos e foreign keys. Use quando precisar entender como dados conectam ou como navegar entre recursos.

## Multi-tenancy: Account

`Account` é a raiz. **TODA** entidade tem `account_id` direta ou indiretamente. Nunca há "vazamento" entre contas.

```
Account
├── id (PK)
├── name
├── plan_id (FK → Plan)
├── feature_flags (bigint bitfield)
├── feature_flags_2 (bigint bitfield, features 64+)
├── usage_limits (jsonb)
├── custom_attributes (jsonb)
├── domain
├── support_email
└── locale (string, ex: 'pt_BR')
```

## Usuários e Permissões

```
User                           AccountUser (junction)
├── id (PK)                    ├── id (PK)
├── name                       ├── user_id (FK → User)
├── email                      ├── account_id (FK → Account)
├── pubsub_token               ├── role (enum: 'agent' | 'administrator')
├── ui_settings (jsonb)        ├── custom_role_id (FK opcional)
├── access_token (has_one)     ├── auto_offline (bool)
└── account_users (has_many)   ├── availability (enum)
                               ├── active_at
                               └── permissions (string[])
```

**Importante:** o `role` no `AccountUser` é por conta. Mesmo `User` pode ser admin numa conta e agent em outra.

## Canal de Comunicação

```
Inbox
├── id (PK)
├── account_id (FK)
├── name
├── channel_type (string, ex: 'Channel::Waha')
├── channel_id (FK polimórfico)
├── enable_auto_assignment (bool)
├── working_hours_enabled (bool)
├── greeting_enabled (bool)
├── deactivated_at / deactivated_by_id / deactivation_finished_at (caixa DESATIVADA, 17/11/2026)
└── reactivation_requested_at / reactivated_at (reativacao em andamento / ultima reativacao)

Channel::Waha / Channel::Whatsapp / Channel::WebWidget / ...
├── id (PK, table específica)
├── account_id (FK)
├── (campos específicos por canal)
└── has_one :inbox (via Channelable concern)

InboxMember (junction Inbox ↔ User)
├── inbox_id
├── user_id
└── auto_assignable (bool) — true = membro comum (entra na distribuição automática);
                              false = supervisor (vê TUDO da caixa, fora do rodízio)
```

> **Supervisor de caixa:** o flag `inbox_members.auto_assignable = false` marca o membro como
> supervisor. Ele enxerga todas as conversas/cards da caixa, mas o round-robin nunca atribui
> conversas a ele. As tools `lionchat_inbox_members_create/update` separam `user_ids[]` (membros
> comuns) de `supervisor_ids[]` (supervisores); a resposta expõe `is_supervisor` por agente.

## Conversação e Mensagens

```
Conversation
├── id (PK, global)
├── account_id (FK)
├── display_id (visível pra humanos, único por conta)
├── inbox_id (FK, optional: pode ser NULL se inbox deletada)
├── contact_id (FK → Contact)
├── contact_inbox_id (FK → ContactInbox)
├── assignee_id (FK → User, optional)
├── team_id (FK → Team, optional)
├── captain_assistant_id (FK → Captain::Assistant, optional)
├── status (int: 0/1/2/3)
├── priority (string)
├── snoozed_until (datetime, se status=3)
├── waiting_since (datetime)
├── first_reply_created_at (datetime)
├── last_activity_at (datetime)
├── custom_attributes (jsonb)
├── additional_attributes (jsonb)
└── labels (via taggings)

Message
├── id (PK)
├── account_id (FK)
├── conversation_id (FK)
├── inbox_id (FK)
├── content (text, nullable)
├── message_type (int: 0/1/2/3)
├── content_type (string)
├── content_attributes (jsonb)
├── status (enum: sent/delivered/read/failed/progress)
├── source_id (string, ID externo do canal)
├── sender_type / sender_id (polimórfico)
├── private (bool: nota privada)
├── sentiment (jsonb)
├── attachments (has_many)
└── created_at

Attachment
├── id (PK)
├── message_id (FK)
├── account_id (FK)
├── file_type (string ou int)
├── extension
├── file (ActiveStorage attached)
├── transcribed_text (string, SÓ áudio na resposta da API)
├── meta (jsonb, ex: image_description; a leitura de documento (PDF, Word, planilha) mora aqui por página e NÃO
│   vem na API — o que a IA leu aparece na pílula de atividade da conversa)
├── width / height (pixels)
└── file_size (bytes)
```

## Contatos

```
Contact
├── id (PK)
├── account_id (FK)
├── name
├── email
├── phone_number (E.164, ex: +5511999999999)
├── identifier (ID externo opcional)
├── additional_attributes (jsonb)
├── custom_attributes (jsonb)
├── pubsub_token
├── blocked (bool)
├── last_activity_at
└── company_id (FK → Company, optional)

ContactInbox (junction Contact ↔ Inbox)
├── id (PK)
├── contact_id (FK)
├── inbox_id (FK)
├── source_id (string, ID do contato no canal)
└── additional_attributes (jsonb, ex: not_on_whatsapp)

Company
├── id (PK)
├── account_id (FK)
├── name
├── domain
├── description
├── contacts_count
├── avatar (foto)
├── additional_attributes (jsonb: legal_name, cnpj, phone, email, address{...}, social_profiles{...}; 2026-09-25)
├── custom_attributes (jsonb: atributos personalizados de EMPRESA, definicoes attribute_model=company_attribute;
│   2026-10-15. Gravar: lionchat_companies_update com custom_attributes {chave: valor}; MESCLA; null limpa a chave;
│   so chave definida como atributo de empresa da conta; criar a definicao exige o modulo Empresas)
└── last_activity_at (ultima vez que um contato da empresa teve atividade; 2026-09-25)

AttributeChange (histórico de alterações de atributo — 2026-09-11)
├── id (PK)
├── account_id (FK)
├── contact_id (FK, opcional) / conversation_id (FK, opcional)
├── target_type + target_id ('Contact' | 'Conversation')
├── field (name | email | phone_number | date_of_birth | gender | cadastral.* | address.* | custom.<chave>)
├── old_value / new_value (jsonb)
├── actor_type + actor_id + actor_label (User | Captain::Assistant | Flow | AutomationRule | LeadForm | Integration | System)
├── source (panel | api | mcp:npm | mcp:remote | flow | automation | ai | form | integration:<nome> | merge | system)
├── merged_from_contact_id (linha que veio de ficha mesclada)
└── created_at
```

**Histórico de alterações (`attribute_changes`, 2026-09-11):** uma linha por campo que mudou (contato ou
conversa), com valor antes/depois, quem mudou e por onde. Mudança feita pelo MCP sai com `source`
`mcp:npm`/`mcp:remote` e o usuário do token como ator. Criação não gera linha; importação de planilha
não gera; chaves protegidas (rastreio `utm_*`/`gclid`, `waha_*`, `eclinica_*`, e toda definição
`system: true`) ficam fora. Leitura: `GET contacts/{id}/attribute_changes` e
`GET conversations/{id}/attribute_changes` (50/página; filtros `field`, `source`); telefone, e-mail,
nascimento e documentos vêm mascarados (`masked: true`) para quem não é administrador. Retenção 180 dias.

**`additional_attributes` vs `custom_attributes` no Contato:**
- `additional_attributes` (jsonb): campos do sistema porém **EDITÁVEIS via API** (`permitted_params` permite `additional_attributes: {}`). Guarda chaves padrão como `city`, `company_name` (o campo "Empresa" da ficha), `job_title` (o "Cargo", 2026-09-25) e `country_code`. NÃO é não-editável.
- `custom_attributes` (jsonb): dado de negócio livre, definido pelo cliente via Atributos Customizados.

**Empresas (2026-09-25):** o contato pode estar ligado a UMA empresa (`company_id`). Ligar/tirar:
`lionchat_contacts_update` com `company_id` (empresa da mesma conta; vazio/null tira; se a chave nao for
enviada nada muda) ou `lionchat_companies_contacts_create` / `_destroy`. Regra do texto
`additional_attributes.company_name`: escolher a empresa faz ele virar o nome da empresa; tirar so apaga se
ele ainda era o nome dela; renomear a empresa so troca nos contatos que ainda tinham o nome antigo. **Empresa e
vinculo sao SEMPRE manuais** (25/09): o sistema NAO cria empresa nem vincula contato pelo dominio do e-mail.
**Teto: 100 contatos por empresa** — o 101o e recusado (422, "Esta empresa ja tem 100 contatos...") por qualquer
caminho (ficha, `lionchat_companies_contacts_create`, `lionchat_contacts_update`/`_create` com `company_id`);
tire alguem antes de colocar outro. O cargo da
pessoa na empresa e `additional_attributes.job_title`. A pagina da empresa junta os contatos
(`lionchat_companies_contacts_list`), as anotacoes (`lionchat_companies_notes_list`: as da PROPRIA empresa,
`kind: company`, + as dos contatos, `kind: contact`), as conversas (`lionchat_companies_conversations_list`,
filtradas pelo que o usuario pode ver), os documentos de todos os contatos (`lionchat_companies_documents_list`,
so leitura, cada item com `contacts[]` — o mesmo arquivo mandado a varios contatos vem UMA vez) e os compromissos
(`lionchat_companies_tasks_list`) e os cards do Kanban dos contatos (`lionchat_companies_kanban_items_list`, cada
card com `contacts[{id,name}]`, so os que o usuario ve no quadro). No card do quadro,
`conversation.contact.company_id`/`company_name` dizem a empresa do contato do card. Contratos dos contatos: `lionchat_signature_envelopes_list` com `company_id`.
Anotacao da empresa: `lionchat_companies_notes_create` / `_update` / `_destroy` (`{note:{content}}`; qualquer
atendente). Cadastro da empresa (25/09): `lionchat_companies_create`/`_update` aceitam
`additional_attributes` com `legal_name`, `cnpj` (validado; grava sem pontuacao, com letras em maiuscula — aceita o CNPJ com letras da Receita, ex. `12.ABC.345/01DE-35` vira `12ABC34501DE35`; CNPJ so de numeros continua so numeros), `phone`, `email`,
`address{cep,street,number,complement,neighborhood,city,state,country}` e
`social_profiles{linkedin,facebook,instagram,telegram,tiktok,twitter,github}`. MESCLA: mande so o que muda;
valor vazio apaga aquela chave. CNPJ UNICO por empresa na conta (11/11/2026): CNPJ que ja e de outra empresa = 422
"Ja existe a empresa X com este CNPJ." e NADA do pedido grava — atualize a empresa X (ache pelo nome com
`lionchat_companies_search`; a busca nao acha por CNPJ). Na importacao em lote, a linha com CNPJ de empresa existente
ATUALIZA essa empresa. CPF/CNPJ na ficha do CONTATO podem repetir. Excluir empresa: so administrador; os contatos ficam, so deixam de estar na empresa (as anotacoes da
empresa vao junto).

**Atributos personalizados da EMPRESA (2026-10-15):** campos proprios da empresa que o cliente cria ("Segmento",
"Data de fundacao", "Faturamento anual"...), na aba Empresa de Configuracoes > Atributos personalizados. Sao um
quarto tipo de definicao, separado de conversa, contato e variavel de conta:
- **Criar a definicao:** `lionchat_custom_attributes_create` com `attribute_model: "company_attribute"` (SEMPRE com o
  sufixo). So na conta com o modulo Empresas ligado (sem ele: 422 "O modulo Empresas nao esta ligado nesta conta").
  Tipo `secret` e recusado. Chaves reservadas (os campos proprios da empresa) sao recusadas: `name`, `domain`,
  `description`, `legal_name`, `cnpj`, `phone`, `email`, `address`, `social_profiles`, `contacts_count`,
  `created_at`, `last_activity_at`. As mesmas regras valem ao TROCAR o `attribute_model` de uma definicao existente.
- **Listar:** `lionchat_custom_attributes_list` com `attribute_model=company_attribute`.
- **Preencher:** `lionchat_companies_update` (ou `_create`) com `custom_attributes: {"segmento": "Varejo"}` dentro do
  wrapper `company`. MESCLA: mande so o que muda; `null` ou texto vazio LIMPA a chave; chave nao mandada fica.
  Valores SIMPLES (texto, numero, verdadeiro/falso ou null) — lista ou objeto dentro = 422. Teto de 1.500 caracteres
  por valor. Data pode ir como `15/10/2020` (grava `2020-10-15`).
- **So aceita chave que JA existe** como atributo de empresa da conta: chave desconhecida = 422 com a lista das
  validas, e NADA do pedido e gravado (nem o nome nem o cadastro que vieram junto). Crie a definicao antes de
  preencher — a lista e lida na hora, entao criar e preencher logo em seguida funciona.
- **Ler:** `lionchat_companies_show`/`_list` trazem `custom_attributes` em cada empresa (`{}` quando vazio).
- **Onde mais ele aparece (2026-10-16), igual aos atributos de contato.** A empresa e a do CONTATO: um contato
  tem no maximo UMA empresa (`contacts.company_id`); a conversa nao tem empresa propria. Com o modulo Empresas ligado:
  - **Variavel** em mensagem, resposta pronta, automacao, fluxo, campanha e mensagem agendada:
    `{{contact.company.custom_attribute.<chave>}}` (data sai DD/MM/AAAA) e o cadastro `{{contact.company.name}}`,
    `{{contact.company.legal_name}}`, `{{contact.company.cnpj}}` (sem pontuacao), `{{contact.company.phone}}`,
    `{{contact.company.email}}`, `{{contact.company.address.city}}`, `{{contact.company.address.state}}`.
    `{{contact.company}}` sozinho imprime o nome. Contato sem empresa = vazio, sem erro.
  - **Modelo oficial do WhatsApp** (`variable_mapping`): campo personalizado com
    `{"source": "company", "field": "custom_attribute.<chave>"}`; cadastro com
    `{"source": "variable", "field": "contact.company.cnpj"}` (tambem `legal_name`, `phone`, `email`,
    `address.city`, `address.state`). O nome da empresa ja e `contact.company_name`.
  - **Condicao do bloco Condicao do fluxo:** regra `{"valueType": "attr_config", "attrSource": "company",
    "attr_key": "<chave>", "operator": "...", "value": "", "values": [...]}`. `attr_key` = chave personalizada OU
    cadastro com prefixo: `company.name`, `company.legal_name`, `company.cnpj` (comparado por letras e numeros, sem pontuacao),
    `company.phone`, `company.email`, `company.address.city`, `company.address.state`. Contato sem empresa = valor
    vazio (os negativos casam).
  - **Condicao de automacao e filtro da lista de contatos** (`lionchat_contacts_filter`, segmento salvo, acao em
    massa): `{"attribute_key": "<chave>", "filter_operator": "...", "values": [...],
    "custom_attribute_type": "company_attribute"}`. So atributo PERSONALIZADO (o cadastro da empresa fica fora).
    Operadores pelo tipo do atributo: todos aceitam `equal_to`/`not_equal_to`/`is_present`/`is_not_present`;
    texto tambem `contains`/`does_not_contain`; numero, data e hora tambem `is_greater_than`/`is_less_than`.
    Negativo inclui o contato SEM empresa. `attribute_changed` e recusado (a empresa nao dispara evento).
    Chave igual a de um atributo de contato e permitida: quem decide e o `custom_attribute_type`.
  - **Filtro de CONVERSAS** (`lionchat_conversations_filter`) com `company_attribute` = 422 ("Atributo de empresa
    so filtra a lista de contatos").
  - **IA:** o Agente de IA e o Copiloto veem o nome, o cadastro e os campos personalizados preenchidos da empresa do
    contato. Somente leitura: a IA nao grava na empresa.
  - **Modulo Empresas DESLIGADO = para tudo:** variavel sai vazia, condicao nunca casa (nem "diferente de" nem
    "esta vazio"), filtro nao acha ninguem, a IA nao ve a empresa. O que foi preenchido fica guardado.
  - **Ainda NAO:** condicao de SAIDA do fluxo, gatilho do fluxo, parametro de ferramenta de IA, acao "Alterar
    atributo" do fluxo/automacao (nao grava na empresa), exportacao/relatorio, historico de alteracoes e gatilho
    de data.

**Dados cadastrais (`additional_attributes.cadastral`):** CPF, CNPJ, RG, passaporte, nascimento,
gênero, estado civil, profissão e endereço completo moram em `additional_attributes->cadastral`.
São **IMUTÁVEIS por padrão** (primeira escrita vale) — alterar exige `force_update: true`, que SÓ
o painel humano usa. IA e integrações NUNCA passam force_update. Endpoint dedicado:
`PATCH /contacts/{id}/cadastral` (tool `contacts_update_cadastral`). NÃO grave cadastral como
custom_attribute. Regra absoluta relacionada: NUNCA sobrescrever `phone_number` já preenchido.

**Lead só com CPF (2026-06):** um lead só com CPF (sem telefone/email) agora vira contato real
pesquisável — o CPF fica em `identifier` (único) com fallback em `additional_attributes.cadastral.cpf`.
A identificação por CPF acontece na ingestão de webhooks (pagamento, Meta Lead Ads, webhook
universal); a superfície REST de contatos não mudou.

**Padrões de `source_id` por canal:**
- Waha: `5511999999999@c.us` (1-on-1) ou `120363xxx@g.us` (grupo) ou `XXXX@lid` (LID)
- WhatsApp Cloud: `5511999999999` (E.164 sem prefixo)
  - ou o ID do WhatsApp da Meta (`CO.1046754121506176`) quando o cliente chegou SEM telefone (so nome de usuario). Nesse caso o contato nao tem `phone_number` e guarda `additional_attributes.social_whatsapp_user_id` / `social_whatsapp_user_name` (2026-09-25)
- Email: o email mesmo
- WebWidget: UUID gerado

## Kanban / CRM

```
KanbanConfig (1:1 com Account — config global do Kanban)
├── id (PK)
├── account_id (FK, unique)
├── enabled (bool, default true)
├── webhook_url / webhook_secret / webhook_events (jsonb array)
├── win_reasons (jsonb array de {id, title})        ← Motivos de Ganho — NATIVO
├── loss_reasons (jsonb array de {id, title})       ← Motivos de Perda — NATIVO
├── global_custom_attributes (jsonb array de {name, type, is_list, list_values})
├── checklist_templates (jsonb array de {id, name, items: [{id, text}]})
├── config (jsonb: title, default_view, auto_assignment, support_email, dragbar_enabled, ...)
└── created_at

Funnel
├── id (PK)
├── account_id (FK)
├── name
├── stages (jsonb: hash com slug_etapa => { name, color, position, description, checklist_templates })
├── settings (jsonb: { agents: [], goals: [], automations: [{trigger_type, action, action_config, enabled}] };
│     `automations[].action` inclui `create_task` (20/10/2026). `settings.removed_stages` = etapas já excluídas,
│     mantida só pelo servidor — enviada pela API é ignorada)
├── global_custom_attributes (jsonb array — NENHUMA tela lê este campo do funil; os campos da aba do card
│     são os do KanbanConfig acima)
├── meta_events_config (jsonb: won/lost/stages → Meta Pixel/CAPI events; cada bloco: enabled, name,
│     is_standard, value_strategy, value_fixed, currency, messaging_name — este último é o evento de
│     ANÚNCIO DE WHATSAPP, tri-estado: ausente = automático, '' = não enviar, um dos 14 nomes da Meta;
│     só em stages e won, nunca em lost)
├── archived (bool)
├── active (bool)
├── position (int, ordem entre funis)
└── created_at

MetaCapiEvent (meta_capi_events — cada envio de conversão pro Meta)
├── event_name (nome INTERNO, o que o cliente escolheu), event_id (idempotência), status (pending/sent/failed/duplicate)
├── trigger_type, kanban_item_id, contact_id, conversation_id, funnel_id, meta_pixel_integration_id
├── inbox_id (2026-09-10: a caixa oficial de onde saiu a WABA — o envio de anúncio de WhatsApp usa o dataset e a chave DESSA caixa)
├── fallback_reason (2026-09-10: preenchido quando um evento de anúncio de WhatsApp saiu como SITE — plano B; NULL = não degradou)
├── payload_sent (jsonb: data[0].action_source = website | business_messaging; data[0].event_name = o nome que FOI pra Meta)
└── response_body (jsonb: resposta da Meta; `fallback_from` = a recusa original quando houve plano B)

KanbanItem
├── id (PK)
├── account_id (FK)
├── funnel_id (FK)
├── funnel_stage (string, nome da etapa atual)
├── stage_entered_at (datetime)
├── position (int, ordem dentro da etapa)
├── conversation_display_id (FK opcional → Conversation.display_id)
├── item_details (jsonb — os campos da aba Campos ficam em item_details.custom_attributes, LISTA de
│     {name, type, value}; nunca objeto {chave: valor})
├── custom_attributes (nas respostas e no webhook: {nome do campo: valor}, lido da lista acima; ao gravar, objeto {nome do campo: valor} que muda so os campos enviados)
├── assigned_agents (jsonb array — para gravar: lista de NUMEROS [5, 12])
├── linked_conversations (jsonb array de { display_id })
├── checklist (jsonb array de itens — NAO e tabela separada; ver abaixo)
├── activities (jsonb)
├── timer_started_at / timer_duration
└── created_at
    (item_details.status guarda open/won/lost; ADIADO = open + linha em kanban_item_snoozes — a resposta da API
     traz effective_status open|snoozed|won|lost e snoozed_until, calculados; nao sao colunas)
    (13/10/2026: item_details.attributed_to = vendedor do ganho; item_details.co_attributed_to = CO-PARTICIPANTE da
     venda, ex. o SDR — so em card ganho, id de agente; co_attributed_name o card preenche. Ver kanban-deep-dive)

KanbanItemSnooze (kanban_item_snoozes — 11/10/2026: ate quando o card esta ADIADO; uma linha por card)
├── account_id, kanban_item_id (unico)
├── snoozed_until (datetime)
├── snoozed_by_id (quem adiou; nulo = automacao, macro ou fluxo)
└── created_at / updated_at

KanbanStageRemoval (kanban_stage_removals — 20/10/2026: a exclusão de etapa EM ANDAMENTO; sem chave estrangeira)
├── account_id, funnel_id (funil de ORIGEM), stage_key (a etapa excluída)
├── to_funnel_id, to_stage (destino dos cards; nulos quando a etapa estava vazia e saiu pelo Salvar do funil)
├── user_id (quem pediu), status (running | done), moved_count
├── started_at / last_seen_at / finished_at
└── Um só `running` por etapa: é ele que dá o 409 STAGE_REMOVAL_IN_PROGRESS a quem tenta excluir a mesma etapa
    ao mesmo tempo. A IA NÃO lê nem grava esta tabela; ela só chama `lionchat_funnels_remove_stage` e repete

Item do checklist (elemento do array jsonb `checklist`)
├── id (uuid string)
├── text
├── completed (bool)
├── position
├── group_id (opcional — itens com o mesmo group_id formam um grupo; ausente = avulso)
└── group_name (opcional — nome do grupo, snapshot do modelo aplicado)

KanbanNote
├── kanban_item_id (FK)
├── content (text)
└── created_at
```

## IA / Captain

```
Captain::Assistant
├── id (PK)
├── account_id (FK)
├── name
├── description
├── paused (boolean, default false) — botao de panico (2026-05-22). true = pausa respostas, follow-up e callbacks. Auditado. Top-level, NAO mora em config.
├── config (jsonb) — chaves principais:
│     model, temperature, instructions (max 25.000 chars), feature_memory, feature_faq,
│     feature_follow_up (bool), follow_up_steps (array de {after_minutes, prompt} — ATE 3 etapas,
│       cada uma >= 5 min, soma <= 1380 min = 23h (2026-07-29 — NAO 1440: a janela de 24h do WhatsApp
│       conta da MENSAGEM DO CLIENTE, nao do 1o follow-up, entao 1440 disparava com a janela ja fechada.
│       Somar 1440 = 422. GOTCHA: no campo legado follow_up_time a mensagem de erro do servidor ainda
│       diz "must be between 5 and 1440 minutes" por engano — o teto que ele aplica e 1380);
│       legado follow_up_time+follow_up_prompt = 1 etapa),
│     follow_up_skip_conditions (array — condicoes pra NAO fazer follow-up, logica OU, ate 3; tipos:
│       label {operator present|absent, labels[]}; contact_attr/conversation_attr {attribute, operator
│       equal|not_equal|contains|present|blank|gt|lt, value}; time_window {start, end — horas inteiras
│       0-23; NAO envia follow-up nesse periodo, janela circular ex 22->7; a IA SEGUE respondendo o
│       cliente normal — o silencio e so do follow-up}),
│     feature_pause_on_human_reply (bool, nasce DESLIGADO — quando ligado, a IA se DESLIGA sozinha na
│       conversa quando um HUMANO assume: atendente responde pelo painel (ao vivo) OU mensagem enviada
│       do celular. NAO conta: nota privada, msg da propria IA, automacao, campanha, confirmacao de
│       agendamento. MENSAGEM AGENDADA DEPENDE DE QUEM AGENDOU (2026-07-29): agendada pela IA (a tool
│       carimba source_type='Captain::Assistant' e o disparo assina como o assistente) NAO desliga;
│       agendada por ATENDENTE assina como User com Current.user setado no disparo = conta como
│       atendente ao vivo e DESLIGA a IA da conversa),
│     activation_label (etiqueta que ativa o agente — unica por conta),
│     min_response_time / max_response_time (delay humanizado, 1-60s),
│     disabled_tools (array de IDs de tools desativadas pro assistente),
│     (faq_lookup/search_articles/read_document NÃO são desligáveis — auto-gerenciadas e escondidas do
│       endpoint captain_assistants_tools: faq_lookup/search_articles carregam só quando há FAQ/documento ou
│       artigo publicado; read_document ("Ler Documento Recebido", 06/11/2026) fica sempre ligada e lê páginas
│       ou busca uma palavra do documento que o cliente mandou NA conversa)
│     offer_ids / media_asset_ids / booking_event_type_ids (arrays de IDs vinculados),
│     products (array legado de produtos)
├── guardrails (jsonb array de strings — limites duros injetados no prompt, ex: anti-pitch)
├── response_guidelines (jsonb array de strings — diretrizes de estilo de resposta)
└── active_conversations_count

⚠️ UPDATE de assistant: `config` faz MERGE PARCIAL (chaves não enviadas são preservadas);
`guardrails`/`response_guidelines` SUBSTITUEM o array inteiro.

Captain::Scenario (cenários do assistente — instruções inline, sem handoff)
├── assistant_id (FK)
├── title / description
├── instruction (text — tools referenciadas como links markdown [Titulo](tool://id))
├── tools (jsonb — auto-extraído da instruction)
├── enabled (bool)
├── trigger_type (llm_interpreted [default] | on_assistant_activation | on_first_customer_message)
│     ⚠️ trigger_type NAO é editável via API hoje — todo cenário criado por API fica em
│     llm_interpreted (a IA decide aplicar lendo a conversa). Os modos programáticos só
│     via banco/console por enquanto.
├── tool_bindings (jsonb — parâmetro FIXADO pelo admin por tool; "IA decide" = ausente/vazio)
│     send_media_asset → { asset_ids: [Int] } | create_kanban_item / move_kanban_item →
│       { funnel_id: Int, stage: "<key>" } | create_booking → { event_type_ids: [Int] }
│     Obs: via API/MCP, scenarios_update SÓ persiste send_media_asset/create_kanban_item/
│       move_kanban_item. O binding create_booking é só de UI/runtime — NÃO round-trippa pela API.
│       Use config.booking_event_type_ids no assistente pra restringir agendas via MCP.
└── document_ids (jsonb, default [] — DERIVADO das menções [@Nome](document://ID) escritas na
      instruction; NUNCA aceito como param na API/MCP (é ignorado se enviado); re-escopado por
      assistente+conta; teto de 3 documentos. Serve pra IA PRIORIZAR a busca RAG naquelas páginas —
      NÃO é exclusividade: o resto da base continua pesquisável)

Captain::AssistantResponse (FAQ)
├── assistant_id (FK)
├── question
├── answer
├── status (pending/approved/rejected)
├── occurrences_count (int, default 1 — em quantas conversas DIFERENTES a mesma pergunta pendente
│     apareceu; soma so enquanto pendente. Lista: sort=occurrences = mais perguntadas primeiro, 2026-09-25)
├── embedding (vector, pgvector)
└── documentable (polymorphic: Conversation que gerou)

Captain::Document (Base de conhecimento)
├── assistant_id (FK)
├── content (text)
└── name

Captain::CopilotPrompt (Prompts salvos)
├── account_id (FK)
├── title
└── prompt (text)
```

## Automações

```
AutomationRule
├── id (PK)
├── account_id (FK)
├── name
├── event_name (conversation_created, conversation_resolved, message_created, conversation_opened, conversation_updated)
├── action_types (jsonb array) — subtipos de conversation_updated:
│     label_added, label_removed, status_changed, priority_changed,
│     agent_assigned, team_assigned, custom_attribute_changed,
│     language_changed, ai_agent_assigned. Vazio/nulo = retrocompat (dispara em qualquer)
├── conditions (jsonb array)
├── actions (jsonb array)
├── inbox_id (FK, opcional — usado em event_name=webhook)
└── active (bool)

Macro
├── id (PK)
├── account_id (FK)
├── name
├── actions (jsonb array)
└── visibility (personal/global)
```

**Macro — ações e freios (10/09/2026).** `actions` aceita 40 nomes: todos os das automações (mesmos
`action_params`, ver a tabela em conversation-flows.md) mais os que só a macro tem — `mark_unread` (`[]`),
`add_contact_label`/`remove_contact_label` (`[titulos]`, etiqueta do CONTATO), `distribute_agents`
(`[agent_ids]`, rodízio de verdade), `update_card_attribute` (`[{funnel_id, attribute_key, value}]`),
`add_card_checklist` (`[{funnel_id, checklist_template_ids}]`), `add_card_offer` (`[{funnel_id, offer_ids}]`)
e `send_conversion` (`[{destinations, event_names, value}]` — só administrador ou cargo com
`marketing_integrations_manage` consegue SALVAR a macro; executar segue livre; teto de 50 conversões por
execução). Atributo protegido em `update_*_attribute` é recusado na execução (só no log). Executar
(`lionchat_macros_execute`): até 100 conversas por chamada, a mesma conversa em 5 s é pulada em silêncio,
conversa que a pessoa não consegue abrir também é pulada em silêncio, com resposta 200,
30 execuções por minuto por usuário (429). A mensagem de `send_canned_response` sai assinada por quem executou.
Cada execução deixa na conversa a pílula "Macro: X executada por Fulano" (uma por conversa, 26/09) — vale
também pelo MCP, então quem executa aparece no histórico da conversa.

## Agenda / Tarefas / Booking

```
AccountTask (agenda interna)
├── id (PK)
├── account_id (FK)
├── user_id (FK → User, optional)
├── created_by (FK → User)
├── title
├── description
├── task_type (string: task/follow_up/call/meeting/video_call/deadline/custom)
├── priority (string: none/low/medium/high/urgent)
├── status (enum: pending=0 (default) / completed=1 / cancelled=2 / snoozed=3)
├── scheduled_at (datetime) — data/hora da tarefa
├── duration_minutes (int, default por task_type: task/follow_up=15, call=30, meeting/video_call=60)
├── snoozed_until (datetime, se status=snoozed)
├── recurrence_type (string nullable: daily/weekly/biweekly/monthly/yearly; nil = tarefa única)
├── recurrence_count (int nullable, 1-365)
├── meeting_url (string, sala de reunião call/meeting)
├── guest_emails (jsonb array, convidados extras — máx 20)
├── conversation_id / contact_id / linked_kanban_item_id (FK opcionais)
├── kanban_item_id (FK opcional → KanbanItem, 20/10/2026) — a tarefa PRESA ao card (aparece na aba Tarefas do card).
│   NÃO confunda com `linked_kanban_item_id` (card apenas relacionado, não dono da tarefa). A API devolve também
│   `kanban_item_title` (só leitura). Agendamento (Booking), sessão de programa e evento do Google NÃO podem ser
│   presos a card (422). Apagar o card apaga só a tarefa SIMPLES presa a ele (sem conversa, contato, agendamento, sessão de programa,
│   anexo, que não veio do Google e não é somente leitura); as outras se soltam e ficam. A tarefa automática de card
│   COM conversa grava a conversa e por isso sobrevive à exclusão do card (fica na conversa)
├── occupies_agenda (boolean, padrão true, 20/10/2026) — se a tarefa bloqueia o horário na Agenda; false = lembrete
│   que não bloqueia (o padrão da regra "Criar tarefa" é false)
├── automation_event_key (string, só leitura, 20/10/2026) — chave de "uma tarefa por acontecimento" da tarefa
│   automática (`card:<id>:rule:...` no funil, `flow:<sessão>:<bloco>:<item>:<passagem>` no fluxo); índice único por
│   conta. Tarefa criada por gente fica com ela nula
├── booked_by (polimórfico User/Contact/Captain::Assistant) / booked_by_name / booking_source
│   (painel|link|ia|sistema|fluxo) — QUEM agendou e por onde (14/09)
│   Tarefa AUTOMÁTICA (20/10): pela automação do funil, `booked_by` = o Funil e `booking_source` = `sistema`;
│   pelo bloco "Criar tarefa" de um fluxo, `booked_by` = o Fluxo e `booking_source` = `fluxo`
├── attendance (enum attended=0 / no_show=1, NULO = nada registrado — CARIMBO, não muda status)
│   / attendance_by (polimórfico) / attendance_source — quem marcou Compareceu/Faltou (14/09)
├── selo (SÓ LEITURA, calculado — 17/09): o rótulo ÚNICO que a tela mostra ao lado da tarefa, juntando
│   `status` + `attendance` + remarcação: cancelled > no_show / attended > completed > snoozed >
│   rescheduled > pending. `rescheduled` = data trocada pelo painel/fluxo/IA (`reschedule_source`) OU pelo
│   cliente no link do agendamento. Para dizer "o que aconteceu com este compromisso", LEIA `selo` —
│   `status: pending` sozinho NÃO significa "nada aconteceu" (a pessoa pode ter faltado)
├── agenda_treatment_id (FK → AgendaTreatment, nullify) / treatment_session_number (1..N) — a sessão
│   que este compromisso é; índice único parcial por tratamento+número entre os NÃO cancelados (15/09)
└── assignees (has_many → User, via account_task_assignments). Compromisso NASCIDO DE BOOKING
    (`booking_id` presente) tem responsável FIXO = o agente configurado no tipo de evento:
    `assignee_ids` enviado no update é IGNORADO (200, o resto da edição vale — 17/09), exceto
    número de pessoa de outra conta, que é recusado com 422 (04/11)

AgendaTreatment (tratamento em sessões — tools `agenda_treatments_*`; tabela agenda_treatments; 15/09)
├── id (PK) / account_id (FK) / contact_id (FK) / booking_event_type_id (FK, nullify)
├── event_type_title (cópia do nome do tipo — sobrevive à exclusão do tipo)
├── planned_sessions (2..60) / interval_value (1..365) / interval_unit (days|weeks|months)
├── status (active|completed|closed) / close_reason (manual|mesclagem) / closed_at
├── source (painel|link|ia|sistema|fluxo) / created_by_id (FK → User, só quando foi gente)
├── índice único parcial (account_id, contact_id, booking_event_type_id) WHERE status='active'
│   — UM tratamento ativo por contato + tipo
└── account_tasks (has_many, nullify) — sessão k = tarefa VIVA de número k; usadas/percentual/atrasado/
    concluído são DERIVADOS na leitura (nenhuma coluna de cache)

BookingEventType (template de agendamento — tools `booking_event_types_*`; colunas de
db/schema.rb, tabela booking_event_types)
├── id (PK) / account_id (FK) / user_id (FK → agente padrão)
├── title (ex: "Demo 30min") / description / slug (endereço público próprio)
├── duration_minutes / slot_granularity_minutes / buffer_minutes
├── min_notice_hours / max_advance_days / max_per_day / available_from / available_until
├── task_type (meeting/video_call — `video_call` gera Meet)
├── timezone (IANA — o fuso dos horários é SEMPRE o do tipo, nunca o do navegador)
├── color (hex `#RRGGBB`, opcional — cor dos compromissos desse tipo no calendário; vazio = cor do
│   agente; 2026-08-19)
├── active / ask_email / ask_description
├── sessions_enabled (bool) / sessions_default_count (2..60) / sessions_interval_value (1..365) /
│   sessions_interval_unit (days|weeks|months) — tratamento em sessões: padrão do tipo (15/09)
├── confirmation_* (mensagem de confirmação própria: enabled, inbox_id, channel_type,
│   template_name, blocks). Variáveis nos textos de confirmação E de lembrete (interpolador único):
│   {{nome}} {{email}} {{telefone}} {{data}} {{horario}} {{dia_semana}} (NOVO 24/08 — dia por
│   extenso em pt: "terça-feira"; irmã do {{booking.weekday}} do FlowBuilder, mesma grafia)
│   {{tipo_evento}} {{titulo}} {{duracao}} {{agente}} {{descricao}} {{meet_link}}
│   {{link_cancelar}} {{link_remarcar}} {{link_confirmar}} {{link_salvar_na_agenda}} (16/10: abre a
│   página onde o cliente salva no Google Agenda ou na agenda do iPhone/Outlook)
│   {{horas_ate_evento}} {{horas_desde_evento}}. Data, hora e duração saem do COMPROMISSO da Agenda (16/10)
└── booking_availabilities (has_many — dias/horários; `booking_availabilities_attributes` no create)

Booking (agendamento confirmado — tabela bookings)
├── id (PK)
├── account_id (FK) / booking_event_type_id (FK) / account_task_id (FK 1:1 → AccountTask)
├── contact_id (FK) / guest_name / guest_email / guest_phone / guest_description
├── scheduled_at / duration_minutes
├── status (confirmed/cancelled/completed) — **NÃO acompanha a Agenda**: concluir ou cancelar pela
│   tela da Agenda (o caminho normal da equipe) deixa o booking em `confirmed`. A situação real é
│   `account_tasks.status` (pending/completed/cancelled/snoozed) da tarefa vinculada — é ela que o
│   relatório de Agendamentos e os gatilhos `booking_*` do FlowBuilder leem
├── cancelled_at / cancellation_reason / confirmation_sent_at / utm_params
└── (o agente responsável e o `meeting_url` moram na TAREFA: `account_tasks.user_id` e
    `account_tasks.meeting_url`)
```

**Duração sob medida (2026-08-19):** ao marcar pelo painel/API (`lionchat_tasks_create` com
`booking_event_type_id`) pode-se mandar `duration_minutes` diferente do tipo (5 a 1440; fora da
faixa o sistema usa a do tipo). A lista de horários livres aceita o mesmo parâmetro
(`lionchat_booking_event_types_slots?date=AAAA-MM-DD&duration_minutes=60`) e **os horários mudam**
— 60 min num tipo de 30 some com os encaixes que não cabem. Sempre peça os slots com a MESMA duração
que vai gravar. A página pública e a IA não têm essa opção (duração do tipo, sempre).

**Cor por tipo (2026-08-19):** `booking_event_types.color` (hex `#RRGGBB`) pinta os compromissos
daquele tipo no calendário; vazio = cor do agente. A tarefa devolve `booking_color` já resolvido.

**Atributos de sistema do Booking no CONTATO (novo 2026-07-06):** ao confirmar um agendamento,
8 custom attributes protegidos são gravados no contato — usáveis como variável
(`{{contact.custom_attribute.booking_date}}` etc.) em mensagem/flow/automação:

| Chave | Tipo | Conteúdo |
|---|---|---|
| `booking_title` | text | Título do tipo de evento (ex: "Consultoria 45min") |
| `booking_date` | date | Data do agendamento, ISO `YYYY-MM-DD` |
| `booking_time` | **time** | Hora 24h `"HH:MM"` (tipo novo — encaixa direto no campo Horário do node `wait`) |
| `booking_datetime` | text | ISO 8601 completo com fuso (referência; prefira date/time como variável) |
| `booking_duration` | text | Ex: "45 min" |
| `booking_type` | text | "Call / Meet" ou "Agendamento" |
| `booking_agent` | text | Nome do agente responsável |
| `booking_description` | text | Observação do cliente ao agendar |

## e-Clínicas (Efficient) — integração de clínicas

19 eventos de webhook, cada um mapeável a automação OU flow na tela Integrações > e-Clínica
(o mapeamento e os lembretes passaram a ser editáveis por MCP em 31/08/2026, com
`lionchat_eclinica_integrations_update` — ele **SUBSTITUI** o objeto inteiro, então leia com
`_show` e devolva completo, senão apaga o resto):
`cliente_novo`, `agendamento_novo`, `falta`, `pagamento` (os 4 da doc oficial) +
`agendamento_atendido`, `agendamento_alterado`, `agendamento_desmarcado`,
`agendamento_transferido`, `cliente_baixa_pagamento`, `cliente_alteracao`,
`cliente_inclusao_pagamento`, `controle_laboratorio_novo`, `controle_laboratorio_alterado`,
`agendamento_aguardando`, `odontograma_aprovado`, `procedimento_finalizado`,
`cliente_alteracao_pagamento`, `odontograma_finalizado`, `inclusao_procedimento`
(capturados ao vivo, não documentados pelo e-Clínica) +
`agendamento_confirmado_link` e `agendamento_cancelado_link` (18/09/2026 — o PACIENTE confirmando/
cancelando pelo link do portal, ecli.co; confirmado processa como `agendamento_alterado`, mantendo o
lembrete; cancelado processa EXATAMENTE como `agendamento_desmarcado`, cancelando o lembrete).

O recurso `eclinica_integration` da conta passou a ser ligado e desligado pelo PRÓPRIO cadastro da
integração (10/09/2026, `auto_managed`): sumiu do Super Admin e não há passo manual — os blocos de
relatório e as tools da e-Clínica valem assim que a integração existe. Contas que já tinham integração
receberam o recurso no deploy (migração).

Os 3 últimos são do perfil ODONTOLÓGICO: `agendamento_aguardando` = a recepção marcou a
chegada do paciente na clínica (grava a hora da chegada e `eclinica_status_agendamento = aguardando`);
`odontograma_aprovado` = plano de tratamento aprovado (grava o cabeçalho do odontograma);
`procedimento_finalizado` (2026-08-31) = UM procedimento do plano foi concluído (implante, lente,
cirurgia, instalação/remoção de aparelho).

Dois tipos novos em 2026-09-01 (perfil odontológico, capturados ao vivo — antes caíam em "desconhecido"):
`odontograma_finalizado` = **o plano de tratamento INTEIRO foi concluído** (não confundir com
`procedimento_finalizado`, que é UM item do plano; payload igual ao do `odontograma_aprovado`, momento
diferente — grava `eclinica_odontograma_finalizado_em` e NÃO mexe em `eclinica_odontograma_aprovado_em`);
`inclusao_procedimento` = **um procedimento foi ACRESCENTADO ao plano, ainda não executado** (serve para
aviso de orçamento; NÃO é gatilho de orientação pós-procedimento — grava em campos próprios
`eclinica_procedimento_incluido_*`, nunca nos do finalizado, que são os que roteiam os flows de
pós-procedimento).

**`procedimento_finalizado` dispara UMA VEZ POR PROCEDIMENTO.** Medido na Goya em 31/08: 24 avisos
com 23 procedimentos distintos, 4 deles em 15 segundos no mesmo paciente. A plataforma **não roda o
mesmo flow duas vezes na mesma conversa ao mesmo tempo**, então ligar UM flow direto neste evento faz
o paciente perder orientação em silêncio quando termina mais de um procedimento no mesmo atendimento.
O flow PRECISA decidir pelo `eclinica_procedimento_id` (uma clínica manda orientações diferentes por
tipo de procedimento — na Goya são 5 flows saindo deste mesmo evento).

Atributos de sistema no CONTATO (prefixo `eclinica_`, protegidos, usáveis como variável):

| Chave | Tipo | Conteúdo |
|---|---|---|
| `eclinica_cliente_id` | text | ID do paciente no e-Clínica (chave de matching) |
| `eclinica_unit_id` / `eclinica_unit_name` | text | Unidade/filial que originou o evento |
| `eclinica_idagenda` | text | ID do último agendamento (tela: "e-Clinica - ID do Ultimo Agendamento (ficha)") |
| `eclinica_data_consulta` | date | Data da consulta do ÚLTIMO aviso recebido, ISO (tela: "e-Clinica - Data da Ultima Consulta (ficha)"). **Nunca use na mensagem de LEMBRETE** — ver "Variáveis do lembrete" abaixo |
| `eclinica_hora_consulta` | **time** | Hora da consulta 24h `"HH:MM"` (novo 2026-07-06) |
| `eclinica_hora_final` | **time** | Hora final da consulta (novo 2026-07-27) |
| `eclinica_link_confirmacao` | **link** | Link ecli.co para o paciente confirmar/cancelar a ÚLTIMA consulta (novo 2026-09-08; só existe quando a unidade aprendeu o padrão na aba Unidades). No LEMBRETE use a variável `{{link_confirmacao}}` do fluxo (ou `{{eclinica_lembrete.link_confirmacao}}` na automação): é da consulta certa — a ficha aponta para a última, e quem tem duas marcadas receberia o link errado |
| `eclinica_paciente_nome` | text | Nome do PACIENTE como está no cadastro da e-Clínica (novo 2026-09-09). O nome do contato pode ser o do WhatsApp (mãe que agenda o filho pelo celular dela) — por isso NUNCA use `{{contact.name}}` nas mensagens da clínica. Nos fluxos por evento: `{{ contact.custom_attribute.eclinica_paciente_nome \| default: contact.name \| primeiro_nome }}`; no LEMBRETE use a variável `{{ paciente_nome \| default: contact.name \| primeiro_nome }}` (por consulta) ou `{{eclinica_lembrete.paciente_nome}}` na automação. `primeiro_nome` = primeira palavra com inicial maiúscula. |
| `eclinica_status_agendamento` | text | `agendado` / `aguardando` (paciente chegou) / `no_show` / `atendido` / `desmarcado`. Vem do TIPO do evento, nunca da letra da situação. **Estado terminal do MESMO agendamento não volta pra `agendado`** (2026-08-20): a e-Clínica manda `agendamento_alterado` a cada edição da consulta, inclusive depois da chegada/atendimento, e isso NÃO reabre o status. Consulta com `eclinica_idagenda` DIFERENTE nasce `agendado` |
| `eclinica_situacao` | text | Situação do agendamento no painel, **POR EXTENSO** (2026-08-21, legenda oficial da e-Clínica): AGUARDANDO, NA CADEIRA, PASSAR FINANCEIRO, AGENDAR RETORNO, ATENDIDO, CONFIRMADO, CONFIRMADO PELO LINK, CONFIRMADO PELA API, FALTA, DESMARCADO, CANCELADO PELO LINK, CANCELADO PELA API. Antes guardava a letra crua (`A`, `C`…). Código nunca visto aparece como veio |
| `eclinica_compromisso` | text | Tipo da consulta — TEXTO LIVRE da recepção (ex: Consulta, Retorno) |
| `eclinica_agendatipo` | text | Tipo de Agendamento — NOME da lista fixa do painel, resolvido por unidade (novo 2026-07-28). **Filtrar sempre pelo NOME, nunca pelo número: os números colidem entre filiais** |
| `eclinica_agendatipo_id` | text | Tipo de Agendamento — número cru (não comparável entre filiais) |
| `eclinica_cor` | text | Cor do agendamento na agenda (hex, ex `#556B2F`) — novo 2026-08-18. Campo ESPARSO: evento sem cor APAGA a chave (nunca herda a da consulta anterior). No filtro, escrever com o `#`. Nos lembretes, a variável de sessão `{{cor}}` traz a cor da consulta daquele lembrete |
| `eclinica_profissional` | text | NOME do profissional, resolvido por unidade (novo 2026-07-10) |
| `eclinica_profissional_id` | text | Número do profissional (não comparável entre filiais) |
| `eclinica_convenio_id` | text | Convênio (número) |
| `eclinica_ultimo_evento` | text | Tipo do último webhook recebido (ex: falta, agendamento_novo) |
| `eclinica_ultimo_pagamento` | text | Valor do último pagamento |
| `eclinica_ultimo_pagamento_data` | date | Data do último pagamento/baixa (novo 2026-07-06) |
| `eclinica_ultimo_pagamento_descricao` | text | Descrição da baixa (ex: CONSULTA INICIAL) |
| `eclinica_ultima_chegada_idagenda` | text | Agendamento em que o paciente chegou pela última vez (2026-08-20) |
| `eclinica_ultima_chegada_data` | date | Data da última chegada do paciente na clínica |
| `eclinica_ultima_chegada_hora` | **time** | Hora em que a recepção marcou a chegada (`age_horaguardando`, ex `15:06`) |
| `eclinica_odontograma_id` | text | ID do último odontograma/plano de tratamento aprovado (2026-08-20) |
| `eclinica_odontograma_aprovado_em` | date | Dia da aprovação, já no fuso da conta (o webhook manda em UTC) |
| `eclinica_odontograma_inicio` | date | Data de início do tratamento (`odo_datainicio`) |
| `eclinica_odontograma_situacao` | text | Código de situação como vem da e-Clínica (ex: `T`) |
| `eclinica_odontograma_valor` | text | Valor do plano — **pode vir `0.00`** quando a clínica não preenche |
| `eclinica_odontograma_profissional` | text | NOME do profissional do odontograma |
| `eclinica_odontograma_convenio_id` | text | Convênio do odontograma (número) |
| `eclinica_procedimento_id` | text | Número do último procedimento CONCLUÍDO no plano de tratamento (2026-08-31). **É o campo que roteia o flow.** Número da lista da PRÓPRIA clínica — não comparável entre unidades (mesma armadilha de `eclinica_agendatipo_id`) |
| `eclinica_procedimento_dente` | text | Dente ou região do procedimento (`opr_dente`) — ex `21`, `36`, ou `GE` para geral (não é dente) |
| `eclinica_procedimento_valor` | text | Valor do procedimento concluído (`opr_valor`) |
| `eclinica_procedimento_finalizado_em` | date | Dia em que o procedimento foi concluído (`opr_datafinalizado`) |
| `eclinica_procedimento_profissional` | text | NOME do profissional que executou — pode DIVERGIR do profissional do odontograma (o plano é de um dentista, a cirurgia pode ser de outro) |
| `eclinica_odontograma_finalizado_em` | date | Dia em que o plano de tratamento INTEIRO foi concluído (evento `odontograma_finalizado`, 2026-09-01). Não confundir com a data do último procedimento |
| `eclinica_procedimento_incluido_id` | text | Número do último procedimento ACRESCENTADO ao plano (evento `inclusao_procedimento`, 2026-09-01) — planejado, ainda não executado |
| `eclinica_procedimento_incluido_dente` | text | Dente/região do procedimento acrescentado (`opr_dente`; `GE` = geral) |
| `eclinica_procedimento_incluido_valor` | text | Valor do procedimento acrescentado (`opr_valor`) |
| `eclinica_marcador_nome` | text | Marca que a clínica digita no fim do nome do paciente no e-Clínica (ex: `*`, `***`) — retirada do nome e guardada aqui (2026-08-20). Significado é da clínica |
| `eclinica_laboratorio_data_prevista` | date | Previsão de entrega da medicação (novo 2026-07-23) |
| `eclinica_laboratorio_data_moldagem` | date | Data do pedido da medicação |
| `eclinica_laboratorio_data_entrega` | date | Data em que a medicação CHEGOU na unidade — é a data que dispara o aviso de retirada do flow |
| `eclinica_laboratorio_data_retirada` | date | Data em que o paciente RETIROU a medicação (coa_datainstalacao; novo 2026-08-03). NÃO confundir com a entrega. Vazia = peça atual não retirada |
| `eclinica_laboratorio_trabalho_id` | text | Trabalho/tipo da medicação — número cru (aparelho_id; novo 2026-08-03). Lista própria de cada unidade (COMPRIMIDO/POMADA/SPRAY...); número não comparável entre filiais |
| `eclinica_laboratorio_trabalho` | text | Trabalho/tipo da medicação — NOME resolvido na lista da própria unidade ("SPRAY", "POMADA"...; novo 2026-08-03). Best-effort: pode ficar vazio se a API da unidade estiver fora do ar. Para filtrar/personalizar flows, use SEMPRE este NOME, nunca o número |
| `eclinica_laboratorio_situacao` | text | Situação do pedido no laboratório |
| `eclinica_ultima_cobranca_valor` | text | Valor da última cobrança/carnê gerado |
| `eclinica_ultima_cobranca_vencimento` | date | Vencimento da última cobrança |
| `eclinica_ultima_cobranca_descricao` | text | Descrição da última cobrança |

**O cadastro do paciente pode mudar de contato (07/10/2026).** Todos os atributos `eclinica_*` desta
tabela (e `endereco_unidade` / `unidade_de_atendimento`) acompanham o paciente: quando a clínica troca o
celular para um número que já é de OUTRO contato da conta, eles saem do contato antigo e passam para o
contato do número novo, junto com os lembretes pendentes. O contato antigo fica com
`additional_attributes.eclinica_vinculo_cedido` (para onde foi) e o novo pode ter
`additional_attributes.eclinica_vinculo_recebido` (de onde veio) — chaves do sistema, só leitura. Ver o
`troubleshooting` ("A clínica trocou o celular do paciente...").

**Regras de atualização que enganam na leitura (2026-08-20/21):**

- `eclinica_situacao` e `eclinica_cor` são **esparsas**: evento de agenda que vem SEM o campo
  **apaga a chave** (vazio = "a recepção ainda não marcou", não "sem dado"). `agendamento_novo`
  nunca traz situação — logo depois de marcar, a situação fica vazia de propósito.
  `agendamento_atendido` e `agendamento_desmarcado` **atualizam** a situação (ATENDIDO, DESMARCADO);
  antes de 21/08 a ficha ficava "NA CADEIRA" depois do atendimento (conserto de 21/08/2026 — entra
  com o próximo deploy do app depois de 21/08/2026).
- Códigos com mais de uma letra pro mesmo estado: `O`/`OK` = CONFIRMADO, `D`/`W` = DESMARCADO.
  Código fora da legenda fica gravado como veio (nunca vazio, nunca palpite).
- `agendamento_aguardando` (paciente chegou) grava a chegada por cima do agendamento, mas **não
  agenda nem cancela lembrete** (chegada não é consulta nova) e **não apaga** cor/situação quando
  vem sem elas.
- `eclinica_ultima_chegada_*`, `eclinica_ultimo_pagamento*` e `eclinica_odontograma_*` guardam o
  ÚLTIMO evento; paciente com 3 consultas tem sempre a última na ficha (não há histórico no contato —
  use `lionchat_eclinica_reminder_history_list` e o log de eventos da tela).

**Lembretes automáticos (Integrações > e-Clínica > Lembretes).** Cada linha tem um **tipo de
evento** que decide de qual data a contagem parte: `agendamento` (data da consulta, padrão),
`controle_laboratorio_novo` (previsão de entrega da medicação) e `cliente_inclusao_pagamento`
(vencimento da cobrança). Desde 2026-07-25 cada linha exige também uma **hora do disparo** —
`HH:MM` fixo ou fórmula com variável de conta/contato (ex.: horário por unidade, ou a própria hora
da consulta) — em vez de herdar sempre o horário da consulta. Há ainda um filtro opcional
("Só quando") por atributo `eclinica_*` do contato. Nada disso é editável pelo MCP: só pelo painel.
Pra auditar o que foi/será disparado, use `lionchat_eclinica_reminder_history_list`.

**Um aviso por CONSULTA (desde 2026-09-17).** A regra antiga "um lembrete por dia" saiu: paciente com duas
consultas no mesmo dia — ou duas pessoas no mesmo celular (mãe e filho) — recebe um lembrete para CADA
consulta, cada um com o seu nome, horário, profissional e link. Eles não saem juntos: sai o da consulta
mais cedo e, ~2 minutos depois (desde 26/10/2026 a rotina roda de minuto em minuto; o irmão espera a janela de 120 s), o da próxima. No histórico
(`lionchat_eclinica_reminder_history_list`) isso aparece assim: o que espera a vez fica `pending` com
`fire_at` no passado por alguns minutos (normal); `skip_reason = outra_consulta_no_mesmo_dia` só existe em
linhas ANTIGAS (até 17/09); e `fail_reason = fluxo_ainda_em_andamento_com_este_contato` significa que o
fluxo do aviso anterior ainda estava em andamento com aquele contato (típico de fluxo que aguarda o
paciente clicar num botão) — pode ser reenviado com `lionchat_eclinica_reminder_history_reprocess`.
O fluxo do lembrete recebe também `{{cliente_id}}` (código do paciente DAQUELA consulta na e-Clínica) e
`{{agendatipo}}`; na automação, `{{eclinica_lembrete.cliente_id}}` e `{{eclinica_lembrete.agendatipo}}`. Ao consultar a
agenda do paciente dentro do fluxo, use `{{cliente_id}}` do lembrete — a ficha do contato é uma por
TELEFONE e guarda só o último paciente. Quem quiser "só um lembrete por dia" monta no próprio fluxo
(condição num atributo da conversa com `{{data_consulta}}` + ação que grava o dia depois de enviar).

**Variáveis do lembrete — o nome certo (desde 2026-09-28).** Cada lembrete guarda a FOTOGRAFIA da consulta
dele. A FICHA do contato (`eclinica_data_consulta`, `eclinica_hora_consulta`, `eclinica_profissional`...) guarda
só a consulta do ÚLTIMO aviso que a e-Clínica mandou — quem marca o retorno no mesmo dia em que é atendido tem
a ficha sobrescrita e o lembrete sai com a data de OUTRA consulta (caso real: Big Odonto, 28/09). Na tela, os 9
campos de agendamento da ficha aparecem como "e-Clinica - ... Ultima Consulta (ficha)" (a chave não mudou).
- **Na AUTOMAÇÃO alvo de lembrete** (`reminder_config[].automation_id`), use SEMPRE
  `{{eclinica_lembrete.<campo>}}`: `data_consulta`, `hora_consulta`, `profissional`, `compromisso`,
  `paciente_nome`, `unidade`, `link_confirmacao`, `idagenda`, `cliente_id`, `agendatipo`, `cor`; no lembrete de
  laboratório `data_prevista`, `data_entrega`, `data_referencia`; no de cobrança `vencimento`, `valor`,
  `descricao`. Vale na mensagem, na nota interna, nos parâmetros do modelo de WhatsApp
  (`processed_params.body`) e em título/descrição de tarefa. A data sai **DD/MM/AAAA** onde vira texto para a
  pessoa; gravada em campo (atualizar atributo/campo do card) fica no formato interno `AAAA-MM-DD`. Filtro
  Liquid (`{{ x | f }}`) NÃO funciona nesse nome. O nome antigo `{{agendamento.<campo>}}` continua funcionando
  (automações antigas), mas não ensine mais.
- **No FLUXO nada muda**: continue com as variáveis soltas `{{data_consulta}}`, `{{hora_consulta}}`,
  `{{link_confirmacao}}`, `{{paciente_nome}}`, `{{cliente_id}}`... Não use `eclinica_lembrete` em fluxo. Nos
  fluxos de lembrete que conferem a consulta na e-Clínica antes de enviar, essas variáveis soltas são
  CORRIGIDAS pelo próprio fluxo quando a consulta foi remarcada.
- Automação/fluxo disparado por EVENTO da e-Clínica (não lembrete) continua lendo a ficha — ali ela acabou de
  ser gravada pelo próprio evento e está certa.

## Relatórios e Métricas

```
ReportingEvent
├── account_id (FK)
├── name (conversation_created, conversation_resolved, csat_score, ...)
├── value (numeric)
├── value_in_business_hours (numeric)
├── conversation_id (FK opcional)
├── user_id (FK opcional)
├── inbox_id (FK opcional)
└── created_at

CsatSurveyResponse
├── conversation_id (FK)
├── contact_id (FK)
├── score (1-5)
├── feedback_message
└── created_at

SLA::Policy (políticas de SLA)
├── account_id (FK)
├── first_response_time_threshold (int, seconds)
├── next_response_time_threshold
├── resolution_time_threshold
├── frt_from_assignment (bool; false = resposta da IA ou da equipe cumpre a 1ª resposta, contando da criação; true = só a de uma pessoa, contando da atribuição)
└── conditions (jsonb)
```

## Webhooks / Integrações

```
Webhook (saída)
├── account_id (FK)
├── url
├── subscriptions (string[]: eventos a notificar)
└── inbox_id (FK opcional, scope)

Integrations::Hook (integrações: OpenAI, Groq, Slack, etc)
├── account_id (FK)
├── app_id (string: 'openai', 'groq', 'slack', 'dialogflow', ...)
├── settings (jsonb: api_key, model, ...)
├── status (boolean: ligado/desligado)
└── reference_id (string opcional)

MetaLeadIntegration (Facebook Lead Ads)
├── account_id (FK)
├── page_id
├── page_name
├── business_id / business_name (BM dona da página — rótulo, desde 2026-06 a conexão é POR PÁGINA)
├── facebook_page_id (FK polimórfico)
├── status (active/token_expired/paused)
└── meta_lead_forms (has_many)
    → cada lead vira CONTATO com os atributos meta_lead_* (form_id/form_name, campaign_id/name,
      adset_id/name, ad_id/name, creative_id/name, platform, account_id/name; definidos por conta como
      atributo de contato). Filtráveis em contacts_filter como atributo personalizado; desde 10/09/2026
      também no filtro da tela de contatos e no painel "Atributos de Campanha" da conversa
      (meta_lead_form_name aparece como "Origem - Formulário")

LeadForm (Formulário público de captação — feature flag lead_forms, por conta)
├── account_id (FK)
├── name / slug (8 chars, gerado na criação e imutável) / display_mode (cards|chat) / active
├── form_data (jsonb: o desenho do construtor) — published_data (a FOTO publicada, que a página usa)
├── settings (jsonb: primary_color, theme, abandon_minutes, button_label, resume, chat_avatar,
│   public_title — título que o LEAD vê, 2026-08-21) / published_at
└── counts: views / responses / completed (contadores) + lead_form_responses (has_many)

LeadFormResponse (um preenchimento do formulário)
├── lead_form_id (FK) / account_id (FK)
├── contact_id (FK opcional — o contato nasce assim que nome+telefone entram, mesmo sem concluir)
├── status (in_progress / completed / abandoned)
└── answers (respostas) / milestones (marcos atingidos) / utm_params / started_at / completed_at /
    abandoned_at

WhatsappForm (Formulário do WhatsApp — formulário nativo da Meta, 17/10/2026; mesma liberação dos Formulários)
├── account_id (FK) / inbox_id (caixa oficial usada para a credencial) / waba_id (conta do WhatsApp)
├── name (único na conta do WhatsApp) / status (draft/publishing/published/deprecated) / meta_flow_id (número na
│   Meta — vai no botão FLOW do modelo) / meta_status / last_error / published_at
├── editor_data (jsonb: telas e campos, códigos f_<n> e o_<n>) / save_targets (jsonb: "Salvar em" por código)
├── images (arquivos anexados; o campo de imagem guarda o blob_id)
└── publications (has_many: uma por publicação — number, token, editor_data e flow_json da época)
    → a resposta do cliente vira MENSAGEM entrante content_type form (items + submitted_values +
      whatsapp_form), com foto/arquivo como anexos

CustomWebhookIntegration (Webhook Universal — entrada)
├── account_id (FK)
├── name / token (URL única) / active
├── site (só leitura; preenchido = site WordPress ligado pelo plugin, com `token` e `webhook_url` vazios de propósito, 30/12/2026)
├── field_mapping (jsonb — caminho do payload → destino: campo nativo, `contact_attr_<k>`,
│   `conversation_attr_<k>` (2026-08-21 — entra com o próximo deploy do app depois de 21/08/2026),
│   `cadastral_<k>`, `social_<k>`; aceita índice de array: messages.0.content)
├── event_automation_mapping (jsonb)
└── flow_id (FK opcional → Flow; presente = webhook EMBUTIDO de flow, oculto da listagem standalone)

Gateways de pagamento (GuruWebhook, HotmartWebhook, KiwifyWebhook, EduzzWebhook, TictoWebhook,
MonetizzeWebhook, GreennWebhook, ContaAzulIntegration, OmieIntegration — tools
`lionchat_ecommerce_webhooks_*`, `conta_azul_integrations_*`, `omie_integrations_*`)
├── event_automation_mapping (jsonb) — uma entrada por evento do gateway:
│   { "<evento>": { automation_id, flow_id, first_purchase_only } }
│   (Conta Azul/Omie usam `event_mapping`, por categoria).
│   ATENÇÃO (26/08/2026): `conversation_attribute_keys` foi REMOVIDA dos gateways de pagamento
│   (existiu de 21 a 26/08) — o backend IGNORA a chave se gravada. Atributo de conversa mapeado
│   continua existindo SÓ no Meta Lead e no Webhook Universal.
└── Leia o mapeamento atual antes de gravar: o `update` SUBSTITUI o jsonb INTEIRO (não mescla) —
    mande todos os eventos de volta, senão os outros somem.

LiontrackJourneyStage (regras de fase da Jornada do Lead — feature flag liontrack)
├── account_id (FK)
├── stage (nome da fase, ex: Topo/Meio/Fundo/Compra)
├── url_pattern (match literal de substring, <= 255 chars — SEM regex)
└── position (int, ordem)

WhatsappCall (Ligação WhatsApp — enterprise, voz via Cloud API)
├── account_id / conversation_id / contact_id (FKs)
├── status (ringing/accepted/completed/failed) / direction
├── duration_seconds / accepted_by_agent_id
├── custom_name (observação) / favorited (bool)
└── transcript / transcript_status (pending/processing/completed/failed — IA da conta)

WavoipSetting — TABELA REMOVIDA em 13/08/2026 (integração Wavoip encerrada; último uso 30/07)
└── Não existe mais modelo, tabela, tela nem rota. Ligações ANTIGAS do Wavoip continuam no
    histórico (CallLog com provider "wavoip"), com quem ligou, quando e quanto durou; as gravações
    ficavam no servidor da Wavoip e vão sumir. Para voz em caixa QR Code hoje: LionCalls.

ContactDocument (aba Documentos do contato, 2026-06-11)
├── 3 fontes agregadas: upload direto + espelho dos cards Kanban + espelho das conversas (só image/file)
├── dedup por checksum (arquivo repetido conta 1x no storage)
└── ações: preview, download, renomear, favoritar, excluir (conversas são só-leitura)
```

**Paginação opcional da aba Documentos (2026-10-06):** `lionchat_contacts_documents_list` e
`lionchat_companies_documents_list` aceitam `page` (50 por página, `per_page` até 100) e, junto com ele, os filtros
`source` (contact/kanban/conversation/agenda/lead_form/esignature), `type` (images/pdf/sheets/docs/other), `favorite`
e `q` (nome); a empresa aceita também `owner_id` (dono do arquivo). Com `page` a resposta é `{payload, meta: {total,
page, per_page, total_pages, contacts, truncated}}`, o `total` já vem filtrado e uma página que não existe mais vira
a última. **Sem `page` nada mudou: a lista inteira, como sempre.** Para quem tem muitos arquivos prefira paginar —
só os itens da página trazem os links assinados (`open_url`/`download_url`/`preview_url`), então a resposta é bem
menor (medido: 255 arquivos, 304 KB -> 59 KB por página).

**Histórico de preenchimentos por CONTATO (2026-08-21 — entra com o próximo deploy do app depois
de 21/08/2026):** `GET /contacts/{id}/form_entries` (aba "Preenchimentos" da ficha; tools
`lionchat_contacts_form_entries_list` / `_show`) junta, em ordem de data, o que a pessoa preencheu
em nosso formulário, no formulário nativo do Meta, no Webhook Universal e no webhook de flow (origem
`flow`, com o nome do fluxo) — cada item `{source, id, title, status, at, count, conversation}` e
`/form_entries/{source}/{id}` abre o detalhe. Como cada preenchimento SOBRESCREVE os atributos do
contato, a ficha só mostra o último — esta lista guarda todos. Origens de fora exibem SÓ os campos
vinculados a atributos daqui e realmente gravados (nada do payload cru). Ao mesclar contatos, as
origens vão pro contato vencedor. Os eventos do Meta Lead **não são mais expurgados após 90 dias**
(decisão do dono, 21/08).

### Google Contatos (integração nativa)

Salva contatos do LionChat no **Google Contatos** da conta Google conectada pelo admin (etiqueta "LionChat"), fazendo o celular/WhatsApp exibirem o nome do cliente. Conexão é **uma por conta**, feita **somente pela interface** (Configurações → Integrações → Google Contatos → "Conectar conta Google" — é OAuth no navegador, **não há tool MCP** para conectar). Comportamento: contato novo com telefone sobe automático (~1 min); botão "Enviar contatos existentes" manda a base antiga (vira "Ressincronizar contatos" depois — idempotente, nunca duplica); rename aqui propaga pro Google só em contatos criados pelo sistema; nunca apaga nem altera a agenda pessoal do cliente. Quando o usuário perguntar "dá pra salvar os contatos no celular/Google?", oriente esse caminho de tela.

## Cardinalidades importantes

- `Account` 1—N `User` (via AccountUser)
- `Account` 1—N `Inbox`
- `Account` 1—N `Contact`
- `Account` 1—N `Conversation`
- `Conversation` 1—N `Message`
- `Message` 1—N `Attachment`
- `Contact` 1—N `ContactInbox` (um por canal)
- `Funnel` 1—N `KanbanItem`
- `Conversation` 0..1—1 `KanbanItem` (opcional)
- `Conversation` 0..1—1 `Captain::Assistant` (opcional, via captain_assistant_id)

## Como navegar (queries comuns)

### Conversa → Cliente
```
Conversation → contact_id → Contact
```

### Cliente → Todas as conversas
```
Contact → has_many :conversations
```

### Mensagem → Conta
```
Message → account_id (direto) OU Message → conversation → account_id
```

### Card Kanban → Conversa vinculada
```
KanbanItem → conversation_display_id → Conversation (where display_id = X)
```

### Conta → Plano e features
```
Account → plan_id → Plan
Account.feature_enabled?('captain_v2')  # checa bitfield
```

## Soft-delete e statuses

- Conversation NUNCA é deletada — só muda `status` (snoozed, resolved)
- Inbox quando deletada → conversations ficam com `inbox_id = NULL` (dependent: :nullify)
- Inbox DESATIVADA (17/11/2026, botao Desativar da tela com a chave ligada) → sai da lista de caixas, para de
  receber e enviar e nao conta na vaga do plano; as conversas ficam com `inbox_id = NULL` e o carimbo
  `original_inbox_deactivated_at`. Reativar devolve as conversas no mesmo status. A API (`DELETE`) continua apagando
  de vez; desativar e reativar sao `POST .../inboxes/:id/deactivate` e `.../reactivate` (so administrador)
- Contact pode ser deletado (raro) — destroi conversations em cascata (cuidado)
- KanbanItem pode ser deletado livremente
- Funnel `archived = true` → não aparece na UI mas dados permanecem


## Limites da conta (18/08)

Os limites que a API devolve (`resource_limits.*` da conta, `email_usage.limit`,
`ai_agent_usage.limit`) são a SOMA de: limite do plano + ajustes manuais do Super Admin +
**adicionais contratados na tela de Cobrança** (recurso liberado na hora da contratação). Ou seja:
duas contas no MESMO plano podem ter limites diferentes — não é defeito. Limite `0` significa
ILIMITADO em toda a plataforma. A contratação/remoção de adicionais é feita SÓ pela tela de
Cobrança do painel (não há ferramenta MCP para isso, por decisão do dono).

## Assinatura eletrônica de contratos (04/09)

```
SignatureDocument (modelo)  1 ──── N  SignatureEnvelope (contrato de UMA pessoa)  1 ──── N  SignatureParticipant
   name, kind (text|file|word)            title, status, sent_at, expires_at,                name, role (signer|witness|sender),
   body ({{variáveis}}), tags,             contact_id, conversation_id,                       status, phone/email, delivery_channel,
   roles_layout {signers, witnesses,       original_sha256, sealed_sha256,                    conversation_id (a conversa DELE),
   sender_signs, require_id_photo,         created_by (quem mandou)                           public_url, signed_at, viewed_at
   validity_days}                               │
   progress (contagem por balde)                └── N  SignatureEvent (append-only: kind, occurred_at, ip, user_agent, detail)
```
- Contrato aponta pro contato (`contact_id`, nulifica se a ficha for apagada — a prova sobrevive) e pra conversa
  do titular; cada participante tem a PRÓPRIA conversa (testemunha na dela).
- `roles_layout` é jsonb aberto e MESCLADO no update; `progress` é calculado (aguardando/visualizado/assinado/encerrado).
- Feature por conta: `document_signing`. Limite mensal em `usage_limits.signature_requests_per_month` (0 = ilimitado).
- Detalhe completo: resource `lionchat://docs/assinatura-eletronica`.

## Categorias dos atributos personalizados (17/10/2026)

Pastas que abrem e fecham para organizar os atributos de cada aba de Configuracoes > Atributos personalizados (estilo
"Data fields" do Pipedrive). Aparecem tambem onde a equipe preenche: painel lateral da conversa (atributos da conversa
e do contato, grupos que abrem e fecham por pessoa), ficha do contato, pagina da empresa e bloco "Dados Adicionais"
do card.

- **Opcional:** conta sem categoria ve tudo como antes. Atributo que nao esta em nenhuma categoria aparece em "Sem
  categoria" (primeiro grupo da tela).
- **Uma aba por categoria** (`attribute_model`): `conversation_attribute`, `contact_attribute`, `company_attribute`
  (so com o modulo Empresas) ou `kanban_item_attribute` (aba Card). Variavel de conta nao tem categoria. O mesmo nome
  pode existir em abas diferentes.
- **Um atributo em UMA categoria so.** Colocar numa nova tira da anterior; ele entra no fim da categoria.
- **Chave do Card:** os campos do Card vivem em `global_custom_attributes` da configuracao do Kanban
  (`lionchat_kanban_config_list`) e sao identificados pelo `name` EXATO (maiusculas e espacos). Nunca use uma chave
  "em minuscula com sublinhado" derivada do nome: o servidor recusa (`unknown_attribute`).
- **Regras do nome:** 1 a 60 caracteres, sem repetir na aba (sem diferenciar maiuscula), "Sem categoria" reservado,
  ate 50 categorias por aba.
- **Excluir categoria nunca apaga atributo nem valor:** os atributos voltam para "Sem categoria".
- **Atributo apagado:** o vinculo fica guardado sem efeito. Se o atributo for recriado PELA API com a mesma chave, ele
  volta para a categoria; pela tela, vale a categoria escolhida no formulario.
- Escrita so de administrador (401 para os demais); leitura para todos.

Ferramentas:

| Tool | Para que |
|---|---|
| `lionchat_custom_attribute_categories_list` | Todas as categorias da conta (`id, attribute_model, name, position, attribute_keys`) |
| `lionchat_custom_attribute_categories_create` | Cria na aba (`name`, `attribute_model`); entra no fim |
| `lionchat_custom_attribute_categories_update` | Renomeia (`name`); a aba nao muda |
| `lionchat_custom_attribute_categories_destroy` | Exclui (atributos voltam para "Sem categoria") |
| `lionchat_custom_attribute_categories_reorder` | Nova ordem da aba: `ids` com TODOS os ids da aba (faltou/sobrou = 422; releia e mande de novo) |
| `lionchat_custom_attribute_categories_assign` | Coloca (`category_id`) ou tira (`category_id` nulo) um atributo |

Receita "organizar os atributos de contato do cliente": `lionchat_custom_attributes_list` (`attribute_model:
contact_attribute`) para ver as chaves -> `lionchat_custom_attribute_categories_create` para cada grupo -> um
`lionchat_custom_attribute_categories_assign` por atributo. Para criar um atributo ja dentro de uma categoria:
`lionchat_custom_attributes_create` e depois `assign` com a `attribute_key` DEVOLVIDA pelo create (o servidor
normaliza a chave: sem acento, minuscula).

FUTURO (ainda nao existe): usar a categoria como filtro (ex.: um funil mostrar so certas categorias). Nao prometa isso
ao cliente.
