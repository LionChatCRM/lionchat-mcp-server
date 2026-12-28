// AIDEV-NOTE: Tool registration module for LionChat MCP server
// Reads endpoints.json and registers each endpoint as an MCP tool with Zod schemas

import { z, ZodTypeAny } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Config } from './config.js';
import { LionChatClient } from './client.js';
import {
  substitutePath,
  buildQueryString,
  formatResponse,
  separateParams,
  MAX_RESPONSE_LENGTH,
} from './utils.js';
import { readFileSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import {
  FULL_RESPONSE_PARAM,
  FULL_RESPONSE_DESCRIPTION,
  CONFIRM_PARAM,
  CONFIRM_DESCRIPTION,
  supportsFullResponse,
} from './sanitize.js';
import { blocksGuardRefusal } from './blocksGuard.js';
import { strictParamsRefusal } from './strictParams.js';
import { OFFERED_TOOL, shapeOffered } from './offeredList.js';

// AIDEV-NOTE: Shape of each endpoint entry in endpoints.json
interface EndpointParam {
  name: string;
  type: string;
  location: string;
  required: boolean;
  description: string;
  // AIDEV-NOTE: Wire key for Rails array query params (e.g. "priorities[]"). When set,
  // the schema exposes the clean `name` but the query string uses `query_name`.
  query_name?: string;
  // AIDEV-NOTE: [conector-configura 27/12] so lidos com `strict_params` (strictParams.ts): valores aceitos (num objeto, de cada item)
  // e tipo de cada item da lista.
  allowed_values?: string[];
  allowed_prefix?: string;
  item_type?: string;
}

interface EndpointDef {
  id: string;
  method: string;
  path: string;
  title: string;
  description: string;
  category: string;
  params: EndpointParam[];
  // AIDEV-NOTE: Optional Rails strong_params wrapper (e.g. "variable", "assistant")
  // When set, all body params are wrapped under this key before sending the request.
  body_wrapper?: string;
  // AIDEV-NOTE: [mcp-relatorios-personalizados, auditoria adversus A3] marca a ferramenta como
  // "so roda com o OK do usuario". O handler RECUSA a chamada sem `confirm: true`. Espelhado no
  // conector remoto (src/mcp/types.ts) — os dois leem o MESMO endpoints.json.
  confirm_required?: boolean;
  // AIDEV-SECURITY: [conector-configura 27/12/2026] so passa campo declarado (strictParams.ts). Nasceu para a chave do sistema
  // do cliente nunca passar pelo conector.
  strict_params?: boolean;
}

// AIDEV-NOTE: Tool annotations based on HTTP method — informs MCP client about tool behavior
interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
}

// AIDEV-NOTE: Map HTTP method to tool annotations for MCP client hinting
function getToolAnnotations(method: string): ToolAnnotations {
  switch (method.toUpperCase()) {
    case 'GET':
      return { readOnlyHint: true, destructiveHint: false, idempotentHint: true };
    case 'POST':
      return { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
    case 'PATCH':
    case 'PUT':
      return { readOnlyHint: false, destructiveHint: false, idempotentHint: true };
    case 'DELETE':
      return { readOnlyHint: false, destructiveHint: true, idempotentHint: true };
    default:
      return { readOnlyHint: false, destructiveHint: false, idempotentHint: false };
  }
}

// AIDEV-NOTE: Normalize category names to URL-safe slugs (lowercase, underscores, no accents)
// AIDEV-NOTE: Category slug map — Portuguese category names to English slugs.
// Used for --categories filter matching. Slugs match the tool ID prefix pattern.
const CATEGORY_SLUG_MAP: Record<string, string> = {
  'conta': 'account',
  'respostas rapidas': 'canned_responses',
  'contatos': 'contacts',
  'conversas': 'conversations',
  'caixas de entrada': 'inboxes',
  'mensagens': 'messages',
  'times': 'teams',
  'labels': 'labels',
  'filtros personalizados': 'custom_filters',
  'macros': 'macros',
  'busca': 'search',
  'notificacoes': 'notifications',
  'anuncios': 'announcements',
  'empresas': 'companies',
  'ofertas': 'offers',
  'upload': 'upload',
  'agenda / tarefas': 'tasks',
  'variaveis da conta': 'account_variables',
  'mensagens agendadas': 'scheduled_messages',
  'funis': 'funnels',
  'itens': 'kanban_items',
  'operacoes em massa': 'kanban_bulk',
  'agentes (kanban)': 'kanban_agents',
  'checklist': 'kanban_checklist',
  'notas': 'kanban_notes',
  'contatos (cliente)': 'public_contacts',
  'conversas (cliente)': 'public_conversations',
  'mensagens (cliente)': 'public_messages',
  'pesquisa csat': 'public_csat',
  'sessoes': 'flow_sessions',
  'tipos de evento': 'booking_event_types',
  'publica': 'public_booking',
  'chamadas': 'voip_calls',
  'flows': 'flows',
  'assistentes': 'captain_assistants',
  'base de conhecimento': 'captain_documents',
  'regras de automacao': 'automation_rules',
  'roles personalizados': 'custom_roles',
  'politicas de capacidade': 'capacity_policies',
  'sla': 'sla',
  'acesso de suporte': 'support_access',
  'dashboard apps': 'dashboard_apps',
  'grupos whatsapp': 'waha_groups',
  'templates whatsapp': 'whatsapp_templates',
  'csat template': 'csat_template',
  'migracao de inbox': 'inbox_migration',
  'google calendar': 'google_calendar',
  'politicas de atribuicao': 'assignment_policies',
  'webhooks': 'webhooks',
  'integracoes e-commerce': 'ecommerce_webhooks',
  'meta lead ads': 'meta_lead',
  'config kanban': 'kanban_config',
  'kanban v2': 'kanban_v2',
  'portais': 'portals',
  'config de notificacao': 'notification_settings',
  'relatorios': 'reports',
  'prompts salvos': 'copilot_prompts',
  'membros de inbox': 'inbox_members',
  'disponibilidade': 'agent_availability',
  'csat': 'csat',
  'atributos personalizados': 'custom_attributes',
  'agentes': 'agents',
};

function slugify(text: string): string {
  const normalized = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
  return CATEGORY_SLUG_MAP[normalized] || normalized.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

// AIDEV-NOTE: Map endpoint param type strings to Zod schema types
function paramTypeToZod(param: EndpointParam): ZodTypeAny {
  let schema: ZodTypeAny;

  switch (param.type) {
    case 'integer':
      schema = z.number().int();
      break;
    case 'number':
      schema = z.number();
      break;
    case 'boolean':
      schema = z.boolean();
      break;
    case 'object':
      schema = z.record(z.unknown());
      break;
    case 'array':
      schema = z.array(z.unknown());
      break;
    case 'file':
      schema = z
        .string()
        .describe(
          'File path or URL — file upload not supported in MCP v1'
        );
      break;
    case 'string':
    default:
      schema = z.string();
      break;
  }

  // AIDEV-NOTE: Add param description unless already set (file type sets its own)
  if (param.type !== 'file' && param.description) {
    schema = schema.describe(param.description);
  }

  if (!param.required) {
    schema = schema.optional();
  }

  return schema;
}

// AIDEV-NOTE: Build Zod object schema from endpoint params.
// account_id is exposed as OPTIONAL — when omitted we fall back to LIONCHAT_ACCOUNT_ID.
// This enables multi-tenant usage (single MCP instance can hit several accounts).
// AIDEV-NOTE: [2026-07-24] toolId opcional — tools curadas (sanitize.FULL_RESPONSE_TOOLS)
// ganham o param full_response no schema (escape do slim). NAO injetar nas 682 (inflaria
// o tools/list em ~20-30k tokens).
function buildZodSchema(
  params: EndpointParam[],
  toolId?: string,
  confirmRequired = false
): z.ZodObject<Record<string, ZodTypeAny>> {
  const shape: Record<string, ZodTypeAny> = {};
  let hasAccountIdInPath = false;

  for (const param of params) {
    if (param.name === 'account_id') {
      hasAccountIdInPath = true;
      // AIDEV-NOTE: Force account_id optional regardless of how it was declared upstream.
      // Tool handler resolves the effective value (input || config.accountId).
      shape[param.name] = z
        .string()
        .optional()
        .describe(
          'ID da conta. Opcional — se ausente, usa LIONCHAT_ACCOUNT_ID. Informe para chamar uma conta diferente sem reiniciar o MCP.'
        );
      continue;
    }
    // AIDEV-NOTE: B3 (2026-06-02) — file upload não é suportado no MCP v1. Se o param file
    // for `required`, ele entraria no required[] do schema mas o handler rejeita assim que
    // for fornecido → tool impossível de chamar. Não expomos file no schema: a tool roda com
    // os demais params (o aviso fica na descrição; o guard abaixo permanece como defesa).
    if (param.type === 'file') {
      continue;
    }
    shape[param.name] = paramTypeToZod(param);
  }

  // AIDEV-NOTE: Some endpoints embed {account_id} in the path but do NOT declare it as a param.
  // Expose it as optional so callers can override the env even on those tools.
  if (!hasAccountIdInPath) {
    shape['account_id'] = z
      .string()
      .optional()
      .describe(
        'ID da conta. Opcional — se ausente, usa LIONCHAT_ACCOUNT_ID. Informe para chamar uma conta diferente sem reiniciar o MCP.'
      );
  }

  // AIDEV-NOTE: [2026-07-24] Escape do slim so nas tools curadas — ver sanitize.ts.
  if (toolId && supportsFullResponse(toolId)) {
    shape[FULL_RESPONSE_PARAM] = z
      .boolean()
      .optional()
      .describe(FULL_RESPONSE_DESCRIPTION);
  }

  // AIDEV-NOTE: [auditoria adversus A3] ferramenta marcada no catalogo ganha o campo `confirm` —
  // OPCIONAL no schema de proposito: quem cobra e o handler, com mensagem que explica o que fazer.
  // Marcar required aqui devolveria erro seco de validacao, sem ensinar nada ao modelo.
  if (confirmRequired) {
    shape[CONFIRM_PARAM] = z.boolean().optional().describe(CONFIRM_DESCRIPTION);
  }

  return z.object(shape);
}

// AIDEV-NOTE: Check if endpoint REQUIRES a file-type param (unsupported in MCP v1).
// AIDEV-NOTE: [arquivo-opcional 03/10] A pergunta e "EXIGE arquivo?", nunca "tem campo de arquivo?".
//   O executor ja acertava (so recusa quando um VALOR de arquivo e enviado); quem errava era este
//   aviso, que e a PRIMEIRA linha que o modelo le na descricao. Com `.some(type === 'file')` quatro
//   ferramentas que funcionam hoje se anunciavam quebradas e a IA desistia antes de tentar:
//   contacts_update (a foto e opcional), account_update (o logotipo), upload_create (aceita
//   external_url) e captain_documents_create (a base de conhecimento da IA, aceita external_link —
//   e a nossa propria best-practices.md ensina a usar o link enquanto esta linha dizia que nao da).
//   Achado nas auditorias de 03/10. NUNCA voltar a ignorar `required`.
function hasFileParam(params: EndpointParam[]): boolean {
  return params.some((p) => p.type === 'file' && p.required);
}

// AIDEV-NOTE: Register a single API endpoint as an MCP tool
function registerSingleTool(
  server: McpServer,
  config: Config,
  client: LionChatClient,
  endpoint: EndpointDef
): void {
  const schema = buildZodSchema(endpoint.params, endpoint.id, endpoint.confirm_required);
  const annotations = getToolAnnotations(endpoint.method);
  const hasFile = hasFileParam(endpoint.params);

  // AIDEV-NOTE: Prepend file upload warning to description when endpoint needs file params
  let description = `[${endpoint.method.toUpperCase()}] ${endpoint.description}`;
  if (hasFile) {
    description =
      '⚠️ This endpoint requires file upload which is not yet supported via MCP.\n\n' +
      description;
  }

  // AIDEV-SECURITY: [conector-configura 27/12/2026] com `server.tool(shape)` a biblioteca APAGA o campo desconhecido antes do handler:
  // a chave sumia calada e a pessoa achava que tinha sido salva. `passthrough` entrega tudo, e o handler recusa com explicacao.
  const register = (handler: (params: Record<string, unknown>) => Promise<CallToolResult>) =>
    endpoint.strict_params
      ? server.registerTool(endpoint.id, { description, inputSchema: schema.passthrough(), annotations }, handler)
      : server.tool(endpoint.id, description, schema.shape, annotations, handler);

  register(
    async (params: Record<string, unknown>) => {
      try {
        // AIDEV-NOTE: Block execution if file param was actually provided
        // AIDEV-NOTE: [arquivo-opcional 03/10] A recusa roda SEMPRE, nunca mais dentro de
        //   `if (hasFile)`. Desde que `hasFileParam` passou a exigir `required`, o antigo `if`
        //   deixava as 4 ferramentas de arquivo OPCIONAL (contacts_update, account_update,
        //   upload_create, captain_documents_create) sem defesa nenhuma — e o conector REMOTO
        //   sempre recusou incondicionalmente (`runner.ts`), entao os dois tinham passado a
        //   divergir. Hoje o param `type: file` nem entra no schema (`continue` acima), logo isto
        //   e defesa em profundidade; e e exatamente por ser defesa que nao pode depender do aviso.
        const fileParams = endpoint.params.filter((p) => p.type === 'file');
        for (const fp of fileParams) {
          // AIDEV-NOTE: B10 (2026-06-02) — trata "" como "não fornecido" (igual ao remoto
          // runner.ts), pra os dois conectores terem o mesmo guard de file vazio.
          if (params[fp.name] !== undefined && params[fp.name] !== null && params[fp.name] !== '') {
            return {
              content: [
                {
                  type: 'text' as const,
                  text: 'File upload is not supported via MCP. Use the LionChat web interface or direct API calls.',
                },
              ],
              isError: true,
            };
          }
        }

        // AIDEV-SECURITY: [conector-configura 27/12] ANTES do `confirm`: pedir o OK de um pedido com chave dentro faria a IA
        // reenviar a propria chave. Espelha o runner.ts do remoto.
        if (endpoint.strict_params) {
          const refusal = strictParamsRefusal(endpoint.id, params, endpoint.params, [
            'account_id',
            FULL_RESPONSE_PARAM,
            CONFIRM_PARAM,
          ]);
          if (refusal) {
            return { content: [{ type: 'text' as const, text: refusal }], isError: true };
          }
        }

        // AIDEV-NOTE: [auditoria adversus A3] trava de confirmacao, ANTES de qualquer trabalho —
        // ferramenta que altera o que o cliente ve na tela nao roda sem o OK explicito. Espelha a
        // trava do conector remoto (runner.ts). A anotacao de destrutivo derivada do metodo HTTP
        // nunca cobriu criar (POST) nem alterar (PATCH).
        if (endpoint.confirm_required && params[CONFIRM_PARAM] !== true) {
          return {
            content: [
              {
                type: 'text' as const,
                text:
                  `"${endpoint.id}" altera o que o usuario ve na tela (${endpoint.title}). ` +
                  'Confirme com ele exatamente o que sera criado/alterado/apagado e reenvie com confirm:true.',
              },
            ],
            isError: true,
          };
        }

        // AIDEV-NOTE: Multi-tenant — input account_id (if provided) overrides env LIONCHAT_ACCOUNT_ID.
        // Resolve and strip account_id BEFORE bucketing so it never lands in body/query for
        // endpoints that don't declare it as an explicit param.
        const rawAccountId = params['account_id'];
        const effectiveAccountId =
          rawAccountId !== undefined && rawAccountId !== null && String(rawAccountId).length > 0
            ? String(rawAccountId)
            : config.accountId;
        const paramsWithoutAccount: Record<string, unknown> = { ...params };
        delete paramsWithoutAccount['account_id'];

        // AIDEV-NOTE: [2026-07-24] full_response e flag do CONECTOR (escape do slim) — stripar
        // SEMPRE antes do bucketing (mesmo tratamento do account_id), senao o catch-all
        // default->body do separateParams vazaria o campo pro corpo enviado ao Rails.
        const fullResponse = params[FULL_RESPONSE_PARAM] === true;
        delete paramsWithoutAccount[FULL_RESPONSE_PARAM];

        // AIDEV-NOTE: `confirm` tambem e flag do CONECTOR — stripar antes do bucketing, senao o
        // catch-all default->body do separateParams mandaria o campo pro Rails.
        delete paramsWithoutAccount[CONFIRM_PARAM];

        // AIDEV-NOTE: [lista-grande 27/12] `names` filtra a resposta AQUI (offeredList.ts); o LionChat nao conhece o campo.
        if (endpoint.id === OFFERED_TOOL) delete paramsWithoutAccount['names'];

        const { pathParams, queryParams, bodyParams } = separateParams(
          paramsWithoutAccount,
          endpoint.params,
          endpoint.body_wrapper
        );

        const path = substitutePath(
          endpoint.path,
          effectiveAccountId,
          pathParams
        );
        const queryStr = buildQueryString(queryParams);
        const fullPath = queryStr ? `${path}${queryStr}` : path;

        // AIDEV-NOTE: [resposta-pronta-blocos 01/09/2026] recusa a gravacao que o Rails
        // descartaria em silencio (so `content` numa resposta feita de blocos). Ver blocksGuard.ts.
        // Fail-open: se a lista nao puder ser lida, segue como antes.
        const blocksRefusal = await blocksGuardRefusal(
          endpoint.id,
          bodyParams,
          pathParams['id'],
          () =>
            client.request({
              method: 'GET',
              path: substitutePath('/api/v1/accounts/{account_id}/canned_responses', effectiveAccountId, {}),
            })
        );
        if (blocksRefusal) {
          return {
            content: [{ type: 'text' as const, text: blocksRefusal }],
            isError: true,
          };
        }

        const result = await client.request({
          method: endpoint.method,
          path: fullPath,
          body: Object.keys(bodyParams).length > 0 ? bodyParams : undefined,
        });

        return {
          content: [
            {
              type: 'text' as const,
              text: formatResponse(endpoint.id === OFFERED_TOOL ? shapeOffered(result, params['names'], MAX_RESPONSE_LENGTH) : result, {
                slim: !fullResponse,
                toolId: endpoint.id,
              }),
            },
          ],
        };
      } catch (err) {
        // AIDEV-NOTE: Return actionable error messages from LionChatApiError to the LLM
        // instead of letting MCP SDK swallow them into generic protocol errors
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: message }],
          isError: true,
        };
      }
    }
  );
}

// AIDEV-NOTE: Meta tool — tests connectivity by calling GET /api/v1/profile
function registerPingTool(
  server: McpServer,
  config: Config,
  client: LionChatClient
): void {
  server.tool(
    'lionchat_ping',
    'Test connectivity to the LionChat API. Returns your user profile if the token is valid, plus the panel address and the account in use, needed to build card and conversation links.',
    {},
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async () => {
      try {
        const result = await client.request({
          method: 'GET',
          path: '/api/v1/profile',
        });

        // AIDEV-NOTE: [link-do-card 03/11/2026] A IA monta link de card e de conversa com estes dois
        // valores (docs/resources/kanban-deep-dive.md, "Link do card"). Cada instalacao tem o seu endereco.
        const panelAddress = config.baseUrl.replace(/\/+$/, '');
        const linkFacts = `Endereco do painel (para montar links): ${panelAddress}\nConta em uso: ${config.accountId}`;

        return {
          content: [{ type: 'text' as const, text: `${formatResponse(result)}\n\n${linkFacts}` }],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          content: [{ type: 'text' as const, text: message }],
          isError: true,
        };
      }
    }
  );
}

// AIDEV-NOTE: Meta tool — lists all available categories with tool counts (no API call)
function registerListCategoriesTool(
  server: McpServer,
  allEndpoints: EndpointDef[]
): void {
  // AIDEV-NOTE: Pre-compute category counts at registration time (static data)
  const categoryCounts = new Map<string, number>();
  for (const ep of allEndpoints) {
    const slug = slugify(ep.category);
    categoryCounts.set(slug, (categoryCounts.get(slug) ?? 0) + 1);
  }

  const categoryList = Array.from(categoryCounts.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([slug, count]) => `${slug}: ${count} tools`)
    .join('\n');

  server.tool(
    'lionchat_list_categories',
    'List all available API categories and how many tools each has. Use category slugs with the --categories config flag to filter tools.',
    {},
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async () => {
      return {
        content: [{ type: 'text' as const, text: categoryList }],
      };
    }
  );
}

// AIDEV-NOTE: Meta tool — returns full Flow Builder schema reference (no API call).
// Helps LLMs build correct flow_data without hitting trial-and-error on
// node types, action keys, source handles, etc.
function registerFlowsSchemaReferenceTool(server: McpServer): void {
  const reference = `LIONCHAT FLOW BUILDER — SCHEMA REFERENCE (atualizado 2026-12-01)

flow_data tem o formato Vue Flow: { nodes: [...], edges: [...] }.

═══ TRES TIPOS DE FLOW (e o modo do conversation) ═══
- conversation (default): dispara por evento de inbox. Criar via lionchat_flows_create.
  conversation_mode: 'individual' (1-a-1, default) ou 'group' (grupo WhatsApp). IMUTAVEL apos criar.
  O node update_group (Gestao de Grupos, 17 operacoes) roda em fluxo de QUALQUER modo/canal desde que a
  conta tenha caixa WhatsApp QR Code (Channel::Waha) — em fluxo nao-grupo informe data.groupInboxId
  (ver o node update_group). 'group' NAO tem gatilhos/condicoes de LionTrack (pagetrack). Na UI aparecem
  como 3 opcoes: Mensagem / Grupo / IA Agente.
- ai_tool: ferramenta que o AI Agente invoca. Criar via lionchat_flow_tools_create (NAO flows_create!),
  com tool_name (snake_case, max 50) + tool_description (max 500). SEM inbox_ids. No 'end' OBRIGATORIO.
  Nodes permitidos em ai_tool: start, end, api, condition, set_variable, ai, randomizer, action,
  send_message, note (SEM wait, wait_response, update_group, ai_call). No action de ai_tool NAO use keys da
  aba Sistema (send_webhook/start_flow/send_conversion) nem create_account_task. Vincular ao assistente: POST /flow_tools/{id}/assistants.
  Testar: POST /flow_tools/{id}/run.
- action (Fluxo de Acoes, 17/09/2026): NAO pertence a caixa nenhuma e roda em QUALQUER conversa de
  QUALQUER caixa — inclusive grupo. So executa acoes: NAO pode ter send_message, wait_response,
  update_group, ai_call nem end (a validacao recusa o save inteiro com "contains node types not allowed in
  action flow"). Nodes permitidos: start, action, condition, wait, randomizer, api, ai,
  set_variable, note. Criar via lionchat_flows_create com flow_type:'action', SEM inbox_ids e SEM
  conversation_mode (o backend fixa 'individual'). Aceita os MESMOS gatilhos do conversation e roda
  LADO A LADO com ele (nao entra no aviso de conflito de gatilho). Use quando a regra vale pra
  empresa toda e nao depende da caixa (ex.: etiqueta 'urgente' -> atribui equipe de suporte).
  Se precisa FALAR com a pessoa, o tipo e conversation.
  AINDA NAO FUNCIONA: disparar flow 'action' por webhook de integracao (gateways de pagamento,
  Webhook Universal, Meta Lead, e-Clinica) nem por gatilho de FORMULARIO — esses caminhos criam a
  conversa usando a CAIXA do flow, que este tipo nao tem, e ele e descartado (no_inbox_linked).
  Nao prometa isso ao cliente.
  Aviso de espera (10/09/2026): enquanto a ferramenta roda, o cliente recebe "So um momento, estou
  verificando isso pra voce...". Cada ferramenta escolhe o SEU no node start: data.toolWaitMessageEnabled
  (false desliga; AUSENTE = ligado — so um false de verdade desliga, "" ou lixo mantem ligado) e
  data.toolWaitMessageText (texto proprio, ate 1000 caracteres; vazio = frase padrao). Vive no flow_data
  e viaja no snapshot de versao; ferramenta que ja existe nao muda de comportamento.

═══ NODE GERAL ═══
{ "id": "string-unico", "type": "start|send_message|wait_response|condition|action|api|set_variable|wait|randomizer|update_group|ai_call|ai|end|note", "position": {"x":0,"y":0}, "data": { ... } }
(activate_flow existe como node LEGADO — nao crie novos; use action start_flow)

═══ NODE TYPES + source handles ═══

▸ start
  data: { label, items: [ {key:'<gatilho>', config:{...filtros...}} ] }
  ATENCAO — a chave e "items" e o item usa "key"+"config" (corrigido 19/08/2026). NAO use
    "triggers" com "type" e filtros soltos no topo: o motor ainda aceita esse formato antigo, mas o
    EDITOR do FlowBuilder le SO "items" — fluxo salvo assim dispara normalmente e abre com o bloco
    Inicio EM BRANCO no painel do cliente (53 fluxos de 9 contas ficaram assim ate 19/08), e um
    clique em "Concluir" naquele modal apagava o gatilho em silencio. Alem do editor, o disparo por
    webhook, o filtro de Campanha de Fluxo, o gatilho LionTrack e o historico de execucao tambem so
    entendem "items". O app normaliza o formato antigo na gravacao, mas nao conte com isso.
  Triggers: message_received (keywords[] min 3 chars + match_type — dispara em QUALQUER msg do cliente
    que case. match_type aceita 'contains'/'exact' (ANTIGOS, intocados byte a byte) E o conjunto RICO novo
    2026-11-17: 'not_contains_any' | 'not_equal_any' | 'starts_with_any' | 'ends_with_any' | 'is_empty' |
    'is_not_empty' (os 2 ultimos ignoram keywords). Mesma familia da condicao "Resposta do cliente"; so
    acrescenta, formato antigo segue funcionando sem migracao),
    instagram_comment_received (NOVO 2026-11-17: COMENTARIO do Instagram, SEPARADO de message_received —
    comentario deixou de disparar message_received. SO aparece na tela em fluxo de caixa Instagram. config
    {operator (conjunto RICO, igual a condicao "Resposta do cliente": contains_any | not_contains_any |
    equal_any | not_equal_any | starts_with_any | ends_with_any | is_empty | is_not_empty) + values:[]
    palavras OPCIONAIS sobre o texto do comentario (vazio = qualquer comentario); post_ids:[] STRINGS, vazio
    = qualquer post; aceita tambem o formato antigo keywords:[] + match_type 'contains'|'exact'}.
    POSTS (2026-11-17): o id do post NAO e o codigo do link do Instagram. Descubra com
    lionchat_inboxes_instagram_posts (lista os posts da caixa: id, legenda, link, data) e grave o id em
    post_ids (pode ser mais de um). Opcional: post_meta {"<id>": {caption, permalink}} so para a TELA mostrar
    o post escolhido ao reabrir; o motor ignora.
    A resposta do flow sai como DM PRIVADO automatico: a 1a mensagem do no de mensagem vira Private Reply da
    Meta (so Channel::Instagram; one-shot por comentario; janela de 7 dias do comentario). A 2a+ mensagem so
    sai se a pessoa responder no Direct (ou tocar num BOTAO da 1a mensagem, que abre a janela de 24h) — senao
    o no trava com aviso. Acao irma: reply_comment (resposta PUBLICA no post)),
    conversation_created/conversation_reopened (match_mode +
    keywords opcionais), conversation_resolved, label_added/label_removed (label_names[] — NAO
    'label' singular), card_created/card_moved (funnel_ids[] de STRINGS ex ["37"] — numero puro [37]
    NAO casa; + funnel_stages[] no formato 'funnel_id:chave_interna_da_etapa' ex '37:agendamento_pendente'
    — a chave e o SLUG/UUID INTERNO da etapa no funil, NAO o nome exibido; card precisa estar num funil
    de funnel_ids pro filtro de etapa valer),
    conversation_attribute_changed/card_attribute_changed (novo 2026-07-08: disparam na VIRADA de um
    atributo pro valor que casa, RE-ENTRAM a cada mudanca; config {logic:'and'|'or', rules:[{attr_key,
    operator, value | values:[...]}]}; attrSource IMPLICITO pela chave do gatilho (conversa vs card),
    NAO informe; operadores da condition EXCETO is_empty/is_not_empty (removidos do contexto reativo
    09/07 — use so no node condition) + became_filled|became_empty|value_replaced (12/11: 'Foi
    preenchido' = estava vazio e recebeu valor, dispara de novo se apagado e preenchido, conversa que NASCE
    com o campo conta; 'Foi apagado'; 'Trocou de valor' = de um valor pra outro, nunca saindo/indo pro vazio
    — olham o ANTES e o DEPOIS, SEM value; vazio = nulo, texto em branco, campo ausente, lista vazia; ex. 1o
    agendamento so: {attr_key:'meet_link', operator:'became_filled'}); card_attribute_changed aceita
    funnel_id/card_source opcionais na rule),
    contact_attribute_changed (NOVO 2026-07-22 — 'Atributo do contato muda': dispara quando um
    custom_attribute do CONTATO muda e a condicao casa, mesmo com o contato fora de flow. Item:
    {key:'contact_attribute_changed', config:{logic:'and'|'or', rules:[{attrSource:'contact',
    attr_key, operator, value | values:[...]}]}} — 1 a 10 regras; DIFERENTE dos irmaos de 08/07,
    aqui o attrSource VAI na rule e e SEMPRE 'contact'; operadores iguais aos do node condition
    + os 3 de mudanca (became_filled/became_empty/value_replaced, sem value).
    VERSAO SEGURA por decisao de produto: dispara SO na conversa mais recente que JA EXISTE numa
    caixa do flow (reabre se resolvida); contato sem conversa NAO dispara e NUNCA cria conversa.
    Dedup 30s por contato, anti-loop por profundidade de cadeia; so flows de conversa),
    sla_missed (NOVO 24/07 — 'SLA estourado': dispara no momento EXATO do estouro de um prazo de
    SLA na conversa. Item: {key:'sla_missed', config:{sla_policy_id:''|'any'|'<id>',
    sla_type:'any'|'frt'|'nrt'|'rt'}} — vazio/'any' = qualquer politica / qualquer prazo; frt =
    1a resposta, nrt = resposta ao cliente, rt = resolucao. NAO re-dispara se o flow ja tem sessao
    ativa na conversa; flow antigo sem config = todos os SLAs/qualquer prazo),
    date_trigger (NOVO 2026-07-10 — Gatilho de Data: dispara quando uma DATA chega,
    aniversario/exame/entrega; modelo agenda, sem varredura). Vale em flow individual E DE GRUPO
    (liberado 2026-09-29): no de grupo a data e do contato-grupo, ou da conversa do grupo com
    attr_source 'conversation'. O motor barra o cruzamento — data de PESSOA nunca acorda flow de
    grupo e data de GRUPO nunca acorda flow de mensagem (skip 'modo_da_conversa'). Item usa config
    ANINHADO: {key:'date_trigger', config:{ attr_source 'contact' (padrao) | 'conversation',
    attr_key ('_date_of_birth'=aniversario nativo, OU chave de atributo tipo Data ex 'data_exame';
    com attr_source 'conversation' e a chave do atributo DA CONVERSA — OBRIGATORIO),
    offset_direction 'before'|'on'|'after', offset_days 0-365, repeat_yearly bool (true=ignora
    ano/aniversario), send_time_source 'fixed'|'attribute'|'variable' (+ send_time 'HH:MM' |
    send_time_attr_key | send_time_template Liquid so-contato), inbox_mode 'contact_recent'|'fixed'
    (+ inbox_id obrigatorio se fixed), filters {logic,rules[...]} opcional (attrSource sempre
    'contact') }}. trigger_uuid e preenchido
    pelo backend (NAO envie). 29/02 vira 28/02 em ano nao-bissexto; tolerancia 24h; ativar o flow
    agenda quem ja tem a data; pulos aparecem em flows_executions_list.
    campaign_trigger (NOVO 2026-07-28 — Gatilho 'Campanha'): AUTORIZACAO, nao evento. Sozinho
    NUNCA dispara — libera o flow pra ser disparado por uma CAMPANHA DE FLUXO (Campanhas >
    Fluxo), pessoa por pessoa, no ritmo da campanha. Item SEM config: {key:'campaign_trigger'}.
    SEM ele o flow nao aparece na lista da campanha e campaigns_create com flow_id da 422 —
    e o passo que todo mundo esquece. Convive com outros gatilhos no mesmo flow e e ISENTO da
    trava de gatilho duplicado. Caixa WhatsApp OFICIAL: o 1o bloco de mensagem do flow tem que
    ser template aprovado (senao a campanha e recusada na criacao); QR Code nao tem essa regra.
    Escreva o 1o bloco assumindo CONTATO FRIO (a pessoa nao mandou nada — a campanha e que
    iniciou). Receita: flows_update com o item -> flows_list com with_campaign_trigger=true e
    inbox_id pra confirmar -> campaigns_create com flow_id.
    lead_form_completed / lead_form_milestone / lead_form_abandoned (NOVOS 2026-08-15 — gatilhos
    de FORMULARIO PUBLICO, feature Formularios): disparados pelo formulario de captacao, NAO por
    evento de conversa (inertes no matcher). Item: {key:'lead_form_completed', config:{lead_form_id:<id>}}
    — mande SEMPRE em config: o app so desce filtro solto pra "config" quando converte o formato legado
    "data.triggers" em "data.items"; item ja gravado em "data.items" fica COMO ESTA (o motor tolera filtro
    no topo, a tela nao — exceto lead_form_*/booking_*, que promovem ao abrir);
    lead_form_milestone aceita milestone_node_id (vazio = qualquer marco); lead_form_abandoned
    dispara pelo tempo de abandono configurado no formulario. SO flow individual (nunca grupo).
    O flow nasce com variaveis form_* + respostas planas (form_<slug_da_pergunta>). Ver tools
    lionchat_lead_forms_* e o resource formularios-publicos.
    booking_created / booking_cancelled / booking_rescheduled / booking_completed (NOVOS 2026-08-20 —
    gatilhos de AGENDAMENTO do Booking NATIVO do LionChat: link publico, IA e Agenda do painel. NAO e
    e-Clinica). created = alguem marcou (link, IA ou painel); cancelled = paciente cancelou pelo link, IA
    cancelou ou a equipe cancelou na Agenda; rescheduled = a data/hora mudou (link, IA, editar/adiar na
    Agenda — ADIAR conta como remarcado); completed = equipe concluiu na Agenda (exige a Agenda unificada
    ligada na conta). Excluir a tarefa, reabrir cancelada e desfazer conclusao NAO disparam; cancelamento
    vence remarcacao quando os dois mudam no mesmo save.
    booking_treatment_completed / booking_treatment_late (NOVOS 2026-09-15 — os DOIS gatilhos do PROGRAMA de
    sessoes; na tela o nome e "programa", na API o campo segue treatment). treatment_completed = a ULTIMA sessao
    do pacote recebeu Compareceu ou Faltou, ou seja o programa fechou (nasce da PRESENCA, nao do status: concluir a
    tarefa NAO conta; trocar a presenca depois NAO dispara de novo). treatment_late = varredura DIARIA (09:00 de
    Brasilia) que cobra quando a proxima sessao ja passou da data prevista e nada esta marcado pra frente — UMA vez
    por semana por sessao, e so em conta que tem um flow com esse gatilho. Os dois usam o MESMO painel de filtros do
    booking_* (tipos + agente + criar conversa) e exigem a Agenda unificada. O assunto e a ULTIMA sessao existente:
    programa sem nenhuma sessao marcada nao dispara o atraso (nao ha conversa a que se referir).
    Alem de {{booking.*}}, os dois recebem {{programa.*}}: titulo, sessoes, usadas, restantes, percentual,
    compareceu, faltou, proxima_sessao, proxima_prevista, dias_de_atraso, intervalo. {{programa.*}} NAO existe nos
    outros booking_* (la o compromisso pode nem ser sessao de programa).
    Item: {key:'booking_created', config:{booking_event_type_ids:['44'], agent_ids:[], create_conversation:false}}
    — tudo opcional, vazio = todos: booking_event_type_ids = ids de tipo de agendamento (STRINGS — e o que
    a tela grava; o disparo compara por texto, entao numero ate funciona, mas escreva string), agent_ids =
    ids de usuario RESPONSAVEL pela tarefa (STRINGS),
    create_conversation (bool, nasce false): false = dispara SO pra quem JA tem conversa numa caixa do flow
    (a mais recente, reaberta se resolvida; sem conversa = pulo visivel no log); true = cria (ou reabre) a
    conversa na 1a caixa do flow (ordem por id) — em caixa WhatsApp exige telefone no contato; criar
    conversa acorda os ouvintes de conversation_created (automacao, outros flows, webhook, Kanban, SLA).
    INERTES a evento de conversa (quem dispara e o Booking::FlowTriggerDispatcher, por CONTA — a caixa do
    flow so define onde a conversa e reusada/criada). SO flow individual (a tela nem oferece em flow de
    grupo). Nunca dispara flow ai_tool.
    Variaveis {{booking.*}} (data/hora vem da TAREFA da Agenda, sempre atuais, no fuso do tipo):
    booking.date (DD/MM/AAAA), booking.time (HH:MM), booking.weekday (domingo..sabado), booking.datetime
    (ISO), booking.type (nome do tipo), booking.type_format (presencial|videochamada), booking.duration
    (minutos), booking.agent (nome do responsavel), booking.status (confirmado|cancelado|remarcado|
    concluido), booking.event (created|cancelled|rescheduled|completed — bom pra condicao; nao aparece no
    seletor da tela, mas resolve), booking.description (observacao do paciente), booking.cancel_url,
    booking.reschedule_url, booking.color, booking.id, booking.meeting_url (VAZIO no created — o link do
    Google nasce segundos depois; vem nos outros 3). So no rescheduled: booking.previous_date,
    booking.previous_time, booking.previous_datetime. trigger.type = a chave do gatilho (ex.
    'booking_created'); trigger.kind = created|cancelled|rescheduled|completed; trigger.booking_id.
    REGRAS: o evento de agendamento mais novo SUBSTITUI a rodada ativa do MESMO flow na MESMA conversa
    (2a consulta do mesmo paciente, ou "cancelado" chegando com o "criado" ainda esperando resposta) — a
    antiga e encerrada com um passo visivel no historico. Idempotente por 24h (reenfileiro nao duplica).
    Tipo de agendamento com confirmacao/lembrete proprios ligados + booking_created = o paciente pode
    receber duas mensagens (a tela avisa). Caixa WhatsApp OFICIAL: conversa criada nova (ou parada ha
    mais de 24h) esta FORA da janela — texto livre no 1o bloco cai em "window_closed"/erro; comece por
    template.
    signature_sent / signature_viewed / signature_signed_signer / signature_signed_witness /
    signature_signed_other / signature_all_signed / signature_refused / signature_expired (NOVOS
    2026-09-04 — gatilhos de ASSINATURA ELETRONICA de contratos; aba "Assinatura" do Inicio, so com a
    feature document_signing ligada na conta): documento enviado pra alguem assinar / a pessoa abriu o
    link (1a vez) / o titular assinou / uma testemunha assinou / o remetente ou outro papel assinou /
    todos assinaram (documento final gerado) / alguem recusou / o prazo terminou sem todas as
    assinaturas. INERTES a evento de conversa (quem dispara e o SignatureEnvelopes::FlowTriggerDispatcher,
    a partir do proprio registro da prova). Item: {key:'signature_signed_signer', config:{document_ids:[]}}
    signature_delivered (NOVO 2026-09-14 — o UNICO gatilho de contrato POR PESSOA): dispara uma vez
    para CADA participante que recebeu o link, na conversa DELE. O signature_sent nasce de evento com
    participante NULO e cai na conversa do CONTRATO — contrato mandado pra cinco pessoas rende UM fluxo
    e quatro nunca recebem lembrete; e ESTE o gatilho de lembrete de assinatura. Sai TAMBEM no botao
    Reenviar (o link saiu pra pessoa outra vez). Participante que recebe por E-MAIL nao tem conversa e
    NAO dispara — de proposito nao cai pra conversa do contrato, senao o lembrete da testemunha iria
    pro WhatsApp do titular com as variaveis da outra pessoa.
    Item: {key:'signature_delivered', config:{document_ids:[]}}
    signature_awaiting_approval / signature_proofs_approved / signature_proofs_rejected (NOVOS
    2026-10-29 — DOCUMENTOS PEDIDOS na assinatura): os documentos esperam a conferencia da equipe (no
    fechamento, com participante nulo, roda na conversa do CONTRATO; e de novo A CADA reenvio de
    documento, na conversa de quem reenviou) / a equipe aprovou os documentos de uma pessoa / a equipe
    reprovou (por pessoa, na conversa dela; a mensagem de "mande de novo" ja sai sozinha pela secao
    Comunicacao do modelo — se o flow tambem escrever, a pessoa recebe as duas; a menos que o modelo
    tenha communication.proofs_again_enabled=false, ver MENSAGENS DESLIGADAS abaixo). Por pessoa sem conversa
    (so e-mail) NAO dispara. Item: {key:'signature_proofs_rejected', config:{document_ids:[]}}
    — document_ids = ids de MODELO de contrato (STRINGS; vazio = qualquer modelo). A sessao nasce na
    conversa da PESSOA do acontecimento (a testemunha tem a dela); contrato so por e-mail (sem conversa)
    nao dispara; o flow precisa estar ligado a caixa da conversa (ou a nenhuma). Sessao ativa do MESMO
    flow na conversa NAO e atropelada (pulo visivel 'session_already_active'). Idempotente por 24h.
    SO flow individual. Variaveis {{contrato.*}}: contrato.id, contrato.evento (sent|delivered|opened|signed|
    sealed|refused|expired|awaiting_approval|proofs_approved|proofs_rejected), contrato.titulo, contrato.modelo, contrato.modelo_id, contrato.status,
    contrato.criado_em, contrato.enviado_em, contrato.prazo, contrato.validade_dias, contrato.assinado_por_todos (sim|nao),
    contrato.conversa_id, contrato.documentos_situacao (sem_documentos|pendentes|esperando_aprovacao|
    aprovados|reprovados), contrato.pessoas_com_documento_reprovado, contrato.link (NOVO 2026-11-03:
    endereco de assinatura de quem esta na conversa em que o fluxo roda — na conversa da testemunha, o dela; na conversa
    do contrato, o do titular. Pra quem causou o evento, contrato.assinante.link), contrato.arquivo_assinado (NOVO
    2026-12-01: endereco do PDF assinado — o arquivo unico com todos os documentos quando o contrato tem varios; vazio
    ate todos assinarem; segue quem esta na conversa do fluxo. Para MANDAR o PDF: gatilho signature_all_signed + bloco
    de mensagem com item { type:"url_media", url:"{{contrato.arquivo_assinado}}" }; em caixa oficial fora das 24h a
    midia nao sai — mande o endereco dentro de um template aprovado); quem agiu: contrato.assinante.nome / .papel (Assinante|Testemunha|Remetente) /
    .papel_chave (signer|witness|sender) / .email / .telefone / .cpf / .status / .assinou_em /
    .abriu_em / .link (endereco de assinatura; vazio pra quem assina no painel) / .ip / .dispositivo /
    .localizacao / .foto_documento (sim|nao) / .pelo_painel (sim|nao) / .documentos_pedidos /
    .documentos_enviados (nomes) / .documentos_situacao (sem_documentos|faltando|enviados|
    esperando_aprovacao|aprovados|reprovados) / .motivo_da_reprovacao / .documento_reenviado /
    .aviso_da_ia (sim|nao); valores FIXOS de proposito (para comparar no bloco Condicao). Lista: contrato.participantes
    (array de {nome, papel, status, assinou_em}). trigger.type = a chave do gatilho.
    MENSAGENS DESLIGADAS NO MODELO (NOVO 2026-12-01 — roles_layout.communication do modelo de contrato, ver
    lionchat_signature_documents_update): invite_enabled=false => o sistema NAO manda o link ao titular pelo WhatsApp
    e ESTE flow manda (gatilho signature_sent + {{contrato.link}}); nesse caso signature_delivered NAO dispara para o
    titular (testemunhas e quem recebe por e-mail continuam recebendo do sistema). copy_enabled=false => o sistema NAO
    manda a copia assinada a ninguem e o flow manda (signature_all_signed + {{contrato.arquivo_assinado}}).
    proofs_again_enabled=false => o sistema NAO avisa pelo WhatsApp quem teve documento reprovado e o flow avisa
    (signature_proofs_rejected). Com a mensagem LIGADA (padrao), flow que tambem manda = a pessoa recebe as duas.
    CONFLITO (flow_trigger_conflict): e por CONTA, nao por caixa — dois flows ATIVOS com o mesmo
    booking_* colidem quando os tipos se cruzam E os agentes se cruzam (lista vazia = todos, entao dois
    flows "vazio + vazio" colidem). Resolva com filtros disjuntos ou um flow so com condition.
    manual_trigger (ativacao manual pelo atendente na sidebar), webhook_received (ver WEBHOOK
    EMBUTIDO abaixo), page_track (LionTrack). NAO EXISTEM os gatilhos "cron" nem "webhook" — esta
    referencia listava os dois por engano ate 19/08/2026 e um flow com "webhook" ficou ATIVO 26 dias
    sem disparar UMA vez, em silencio; o nome certo e "webhook_received". Para disparo por data use
    date_trigger; para disparo em lote, campaign_trigger + Campanha de Fluxo.
    team_changed ({team_ids:[] de STRINGS, vazio = qualquer equipe}), assignee_changed ({agent_ids:[]
    STRINGS, vazio = qualquer atendente}), card_won/card_lost ({funnel_ids:[] STRINGS} — disparam SO quando
    o STATUS do card vira ganho/perdido, nunca por etapa com esse nome).
    card_opened/card_snoozed (NOVOS 11/10/2026, mesma config {funnel_ids:[] STRINGS}): card_snoozed = o card
    foi ADIADO; card_opened = um card adiado ABRIU (pela data, por alguem ou por automacao) ou um card
    ganho/perdido foi REABERTO — card NOVO nao dispara (isso e card_created). Pela data o fluxo sai pela fila
    de disparos agendados (depois dos lembretes; em caixa QR Code no ritmo da caixa), uma vez por card;
    {{trigger.kanban.previous_status}} (snoozed/won/lost) separa os casos.
    card_open_in_stage/card_open_in_funnel (NOVOS 28/10/2026, gatilhos de PRAZO — 'lead parado'): disparam o
    fluxo UMA vez quando o card cruza o prazo. card_open_in_stage = {funnel_ids:[] STRINGS, funnel_stages:
    ['<funil>:<chave_etapa>'], duration_value:Integer, duration_unit:'minutes'|'hours'|'days'}; card_open_in_funnel
    = o mesmo SEM funnel_stages. funnel_ids vazio = qualquer funil; funnel_stages vazio = qualquer etapa. Prazo de
    15 minutos a 365 dias (servidor recusa fora disso, 422); duration_value aceita inteiro ou texto de inteiro.
    Relogio: in_stage = tempo desde que o card ENTROU na etapa atual (o 2o numero '1d' do card; trocar de funil
    tambem recomeca); in_funnel = idade do card desde a criacao (o 1o numero '2d'; trocar de funil NAO recomeca).
    Conta card ABERTO ou ADIADO, nunca ganho/perdido. UMA vez por entrada na etapa (in_stage) / uma vez por card
    (in_funnel). So dispara quem CRUZA o prazo com o fluxo ligado: card que ja passou do prazo ao ligar o fluxo
    nunca dispara; mudar prazo/etapa/funil do gatilho = gatilho novo (so cruzamentos depois disparam). Relogio
    corrido; conferencia de 5 em 5 minutos (pode chegar ~5 min depois do prazo). Inicia SO o fluxo dono do
    gatilho, em cada conversa do card (card sem conversa nao dispara); o card que disparou e o card do gatilho
    (card_source 'trigger'; condicoes Card na etapa/Card adiado olham para ele). Dois fluxos com o mesmo gatilho
    na mesma caixa sao permitidos (sem checagem de conflito): os dois disparam. Exemplo: avisar grupo de WhatsApp
    quando o lead passa mais de 1 hora na etapa do vendedor = Inicio card_open_in_stage 1 hour -> (condicao
    opcional) -> bloco update_group (operacao enviar mensagem) com {{agent.name}} e o link
    https://<host>/app/accounts/<id_conta>/conversations/{{conversation.id}}.
    page_track (LionTrack, so flow
    individual): {track_type:'visited_page'|'event_fired', urls:[...], operator:'contains'|'exact'|
    'starts_with', event_names:[...], event_operator:'equals'|'contains', cooldown_hours (default 24,
    minimo 1 — nao re-dispara pro mesmo contato dentro da janela)}.
    whatsapp_form_answered (NOVO 17/10/2026): o cliente RESPONDEU um Formulario do WhatsApp (formulario nativo
    da Meta, ferramenta whatsapp_forms_list). Config {whatsapp_form_id: '<id do NOSSO formulario, STRING>'} —
    vazio/ausente = qualquer formulario. Dispara na conversa da resposta, DEPOIS do "Salvar em" do formulario
    (o fluxo ja le o dado gravado); repetir o processamento nao abre o fluxo duas vezes.
    NOVO message_sent (2026-06-11): par do message_received pra mensagens de
    SAIDA (atendente, celular/eco, IA — nota privada NAO) com keywords+match_type (mesmo conjunto RICO do
    message_received desde 2026-11-17); cuidado: acao
    'desativar IA' com esse trigger sem keywords = a propria resposta da IA dispara o flow.
    group_participant_joined / group_participant_left (NOVO 07/08 — 'Entrou no grupo' / 'Saiu do
    grupo', evento de grupo WhatsApp QR Code). Item {key:'group_participant_joined'|
    'group_participant_left', config:{group_match:'any'|'contains'|'does_not_contain'|'equal_to'|
    'not_equal_to'|'starts_with'|'ends_with', group_names:['<termo>',...], group_name:'<termo>',
    group_ids:['<id ou 1203..@g.us>']}}
    group_names (NOVO 09/11/2026) = VARIOS nomes: em contains/equal_to/starts_with/ends_with basta UM casar;
    em does_not_contain/not_equal_to NENHUM pode casar. group_name (texto, antigo) segue valendo e e SOMADO a
    lista (a tela grava a lista e repete o 1o nome em group_name).
    — os dois filtros se SOMAM (E logico), cada um vazio deixa passar: group_match/group_name filtra
    pelo NOME do grupo; group_ids (so via API/MCP, compara por digitos) mira grupos exatos. Vale nos 2
    tipos de flow: em flow de grupo roda na conversa do grupo; em flow individual roda na conversa da
    PESSOA que entrou/saiu — SO se ela JA tem conversa naquela caixa (o gatilho nunca cria conversa;
    quem entra pela 1a vez, ex. por link de convite, e PULADO). Para falar com quem nunca conversou:
    flow de GRUPO + update_group groupOperation 'send_private_message' (16/09).
  WEBHOOK EMBUTIDO (Webhook Universal): 1) criar flow; 2) POST /custom_webhook_integrations com
    {custom_webhook_integration:{flow_id}} (idempotente, retorna URL unica); 3) flows_update com
    item {key:'webhook_received', config:{integration_id}} no data.items do start. Remover o item
    desativa o webhook. Excluir flow destroi o webhook. Duplicar flow NAO copia o gatilho.
  VALIDACAO flow_trigger_conflict: criar/atualizar/ativar retorna HTTP 422
    {error_code:'flow_trigger_conflict', conflicts:[{flow_id, flow_name, trigger_type, inbox_id,
    inbox_name}]} se outro flow ATIVO na MESMA inbox tiver gatilho do mesmo tipo que colide
    (card_created/card_moved por funil/etapa sobreposto; message_received/sent por keyword;
    label por label; conversation_resolved sempre). Flow INATIVO nao conta. Estrategia: 1 flow com
    gatilho amplo + node condition/exit_conditions, em vez de 2 flows concorrentes.
  Handle: "success".

▸ send_message
  data: { label, messageItems: [
    { id, type:"text", content },
    { id, type:"delay", duration_seconds },   // 0-30 s. A TELA le/grava duration_seconds — item com
                                               // "seconds" roda (o motor aceita os dois) mas abre como
                                               // "undefineds" no editor e o cliente nao consegue ajustar
    { id, type:"whatsapp_template", templateId, params },
    { id, type:"canned_response", canned_response_id },
    { id, type:"url_media", url, caption },    // midia por URL (aceita {{var}} na url; o motor baixa
                                               // SSRF-safe e detecta o tipo) — tambem aceitos:
                                               // attachment|image|video|audio|file|document com
                                               // attachment_url (+ blob_signed_id quando veio de upload)
    // LEGENDA NA MIDIA (2026-08-29): image, video, file, document, url_media e attachment aceitam
    // "caption" — foto com texto vira UM bloco so (antes exigia bloco de midia + bloco de texto).
    // A legenda resolve {{variavel}} como o item de texto. audio NAO tem legenda (nenhum canal
    // mostra em nota de voz) — mandar caption ali e ignorado.
    // POR CANAL: WhatsApp oficial e QR COLAM a legenda na midia; TELEGRAM manda o texto SEPARADO,
    // ANTES da midia (2 envios). Instagram/Facebook/SMS/Line: nao medido.
    // NAO existe item que junte midia e texto num campo so — a legenda e campo do item de midia.
    { id, type:"user_input", variable }        // legado: espera resposta dentro do proprio bloco
  ]}
  ATENCAO: messageItems (NAO items).
  Botoes: item text com buttons_enabled=true + buttons:[{title,value}] gera handle "button_{value}"
  por botao + "no_response" (texto livre em vez de clique) + "no_reply_timeout" (se timeout).
  Timeout (opcional, mesmo item): buttons_timeout + buttons_timeout_unit (minutes|hours|days).
  buttons_timeout_action: "advance" (padrao, segue no_reply_timeout ao esgotar) | "remind" (manda 1
  lembrete buttons_reminder_text e CONTINUA esperando; depois segue no_reply_timeout). No modo remind
  a unidade NAO pode ser days e horas <= 23 (janela 24h do WhatsApp).
  Botoes em TEMPLATE (NOVO 2026-07-22): item de template com botoes quick-reply tambem PAUSA e
  roteia pelo clique. Item DEVE ter type:"template" (NAO whatsapp_template — o canvas so expoe os
  handles com "template") + template_id + template_buttons:[{title,value}] (title = texto EXATO do
  botao aprovado na Meta — o WhatsApp devolve o TITULO no clique e o match e por ele; value = slug
  do titulo, deduplicado). Handles: "button_{value}" por botao + "no_response" (sempre — texto livre)
  + "no_reply_timeout" (so com buttons_timeout > 0; buttons_timeout_unit minutes|hours|days, 0 = sem
  timeout). Modo sincrono (ai_tool) e dry_run NAO pausam — o template so e enviado. So faz sentido
  em caixa WhatsApp com template de botoes quick-reply aprovado.
  Handles sem botoes: "success", "error" e, SO em caixa WhatsApp OFICIAL com item sujeito a janela de
  24h (text/canned_response/attachment/audio/url_media), "window_closed": o motor segue por ele quando
  a janela esta fechada (ligue ali um bloco com template); sem esse fio cai no caminho de erro. Fora de
  caixa oficial o handle NAO existe (edge nele = aresta fantasma). Botoes: a janela fechada tambem vale.

▸ wait_response
  data: {
    label, waitTime, waitUnit: "minutes"|"seconds"|"hours",
    groupInputsSeconds: 0|10|15|20|25|30|40,   // 0=off (padrao). Agrupa baloes picados do cliente antes de validar (debounce)
    validation: "any"|"number"|"email"|"phone"|"options"|"varied_options"|"regex"|"cpf"|"cnpj"|"cpf_cnpj"|"date"|"rg"|"profession",
    acceptedOptions: ["1","2"],     // se validation='options'
    optionGroups: [{ id, terms:["sim","claro"], matchType:"contains"|"equals" }], // se validation='varied_options'
    regexPattern,                    // se validation='regex'
    invalidMessage, maxRetries,
    saveTo: "variable"|"contact_name"|"contact_email"|"contact_phone"|"contact_cpf"|"contact_cnpj"|"contact_document"|"contact_birthdate"|"contact_rg"|"contact_profession"|"contact_attr"|"conversation_attr"|"",
    saveVariable, saveAttrKey        // saveAttrKey obrigatorio p/ contact_attr e conversation_attr
  }
  CPF/CNPJ validam digito verificador (documento falso -> invalidMessage; aceita o CNPJ com letras da Receita). Alvos cadastrais so com a validation
    correspondente: cpf=>contact_cpf, cnpj=>contact_cnpj, cpf_cnpj=>contact_document (CPF valido vai pro CPF, senao CNPJ),
    date=>contact_birthdate (dd/mm/aaaa->ISO), rg=>contact_rg, profession=>contact_profession. Campo cadastral
    ja preenchido NAO e sobrescrito (imutavel). saveTo contact_attr/conversation_attr: se o atributo tiver tipo
    (number/currency/percent/date/list ou text+regex), a resposta tambem e validada/formatada por esse tipo.
  saveTo "attribute"/"contact_attribute" NAO EXISTEM — nao salvam nada.
  TIMEOUT DISPARA DE VERDADE (corrigido 2026-06-09): waitTime estourou -> handle "timeout" (tambem
  no modo options; nao existe handle por opcao). Sempre ligue um edge no timeout.
  FALLBACK DE SAIDA (regra de 20/08/2026, substitui a de 15/08): fio COM rotulo so e seguido por quem
    CASA o rotulo. O "ultimo recurso" do avanco segue EXCLUSIVAMENTE a ligacao SEM sourceHandle (fluxo
    legado de bloco simples) — nunca mais "pega o primeiro fio que existir": resposta A num menu com so a
    saida B ligada NAO entrega no caminho do B, quem nao respondeu nao cai no botao ligado, envio
    bem-sucedido nao desce pelo fio "window_closed". Sem fio elegivel o fluxo TERMINA. Duas pontes
    explicitas que continuam valendo: (a) na RESPOSTA do cliente (wait_response/botoes), "option_X"/
    "button_X"/"no_response" sem fio proprio cai no fio "success" SE ele existir (o bloco de botoes nao
    expoe "success" na tela, entao na pratica isso so vale no wait_response); (b) a saida "partial" do
    update_group sem fio cai no "success". Conclusao pratica: ligue TODA saida que pode acontecer.
  TIMEOUT SEM FIO ENCERRA (20/08/2026): estourou waitTime (ou buttons_timeout) e o handle "timeout"/
    "no_reply_timeout" nao tem fio -> a sessao e ENCERRADA (antes ficava esperando pra sempre e segurava
    o re-disparo do flow naquela conversa). waitTime AUSENTE = sem timeout (espera indefinida); waitTime
    vazio ('') = 60 (o que a tela exibe).
  Respostas invalidas alem de maxRetries -> handle "retries_exhausted" (distinto do timeout de silencio;
    se nao houver edge nele, cai no "timeout"; sem nenhum dos dois, encerra). maxRetries vazio/0 = 3.
  maxRetries = QUANTAS VEZES o invalidMessage e enviado (desde 16/09/2026): com 1, a 1a resposta errada
    recebe a mensagem e a 2a segue "retries_exhausted"; com 3, recebe 3 vezes e a 4a esgota.
  Handles validation='options': "option_{val}" por opcao + "timeout"
  Handles validation='varied_options': "option_{group_id}" por grupo (optionGroups) + "timeout"
  Handles outros: "success" + "timeout"
  options/varied_options normalizam a resposta (sem acento/maiuscula); varied_options usa matchType por
    grupo ('contains' padrao ou 'equals'). saveTo contact_email/contact_phone exige validation 'email'/'phone'
    (valor invalido NAO grava; telefone vira E.164) — pra texto livre use saveTo "variable".
  IMPORTANTE: validation='options'/'varied_options' ja roteia por opcao/grupo — NAO precisa condition depois.

▸ condition
  data: { label, conditions: [
    { id, label, field, operator, value, valueType }
  ]}
  CRITICO (2026-07-10, aprendido em flow real de producao):
    1. field SEMPRE com chaves: "{{contact.custom_attribute.plano}}", "{{minha_var}}", "{{last_response}}".
       Sem chaves o motor compara o TEXTO LITERAL do caminho — a saida NUNCA casa (tudo cai no default).
    2. Inclua "valueType": "variable" em CADA regra de expressao. O motor NAO le valueType; o EDITOR VISUAL
       usa esse campo para escolher o seletor da regra. (Excecoes que nao usam field/valueType "variable":
       regras por attr_key/attrSource -> valueType "attr_config" (NUNCA o tipo do dado, como "text");
       business_hours -> "time_range"; kanban_exists/kanban_in_stage -> "funnel_stage"; kanban_won/lost/
       snoozed -> "funnel_only"; conversation_has_label -> "labels_multi"; conversation_has_agent -> "agent";
       conversation_no_agent / conversation_no_ai_agent / can_reply / instagram_* -> null (nunca "");
       seguidores do Instagram -> "instagram_followers"; pagetrack_* -> "pagetrack".) Desde 2026-11-14 a tela tambem reconhece a regra gravada com valueType vazio ou errado
       (descobre pelo operador, pelo field e pelo attrSource) e salvar pela tela NAO apaga a regra — mas
       mande o valueType certo: e ele que a tela usa primeiro.
  EMPRESA DO CONTATO (NOVO 16/10 — card "Atributo da empresa", so com o modulo Empresas): regra
    { id, valueType:'attr_config', attrSource:'company', attr_key, operator, value:'', values:[...] }.
    attr_key = chave do campo PERSONALIZADO da empresa OU cadastro com prefixo: company.name,
    company.legal_name, company.cnpj (letras e numeros, sem pontuacao), company.phone, company.email,
    company.address.city, company.address.state. Empresa = a do contato da conversa (no maximo UMA).
    Contato sem empresa = valor vazio (not_equal/is_empty casam). Modulo desligado = NUNCA casa, nem a
    negativa. attrSource fora de contact/conversation/card/company NAO casa. Variaveis da empresa em
    mensagem: {{contact.company.name}} ... {{contact.company.custom_attribute.<chave>}}.
  ORIGEM / CAMPANHA (NOVO 01/09 — preset "Atributo de campanha" da tela): regra de atributo da CONVERSA:
    { id, valueType:'attr_config', attrSource:'conversation', attrScope:'campaign', attr_key:'origin_kind',
      operator:'equal', value:'', values:['paid_ad'] }
    ONDE O VALOR VAI (defeito real 02/09, conta 137): com operator equal/not_equal/contains/not_contains o valor
    vai em values:[...] (LISTA) e value fica ''. A TELA le SO a lista — regra gravada com value:'paid_ad' e sem
    values roda certa no motor mas abre com a caixa de valor VAZIA e o cliente acha que nao foi configurada.
    So greater_than/less_than/starts_with/ends_with usam value (campo unico); number_range usa value:'min-max';
    is_empty/is_not_empty nao tem valor. Grave o shape completo da regra: { id, field:'{{last_response}}',
    operator, value:'', values:[...], valueType:'attr_config', attrSource:'conversation', attrScope, attr_key,
    funnel_id:'', stage:'' } dentro de rules[], e repita value/values/valueType no nivel da saida (branch).
  ORIGEM DO LEAD (NOVO 02/09 — preset "Origem do lead", aba Conversas da tela): mesmo shape, com
    attrScope:'lead_origin' e attr_key:'origin_platform' — na tela o valor e um SELETOR com as origens de
    Configuracoes > Origens de Lead (facebook, instagram, google, tiktok, linkedin, email, messenger, direct e
    as cadastradas como 'custom:<slug>'). Ex: { ..., attrScope:'lead_origin', attr_key:'origin_platform',
    operator:'equal', value:'', values:['custom:indicacao','google'] }. attrScope e marcador de tela: sem ele
    reabre como "Atributo de campanha"; o motor ignora.
    O motor le attrSource+attr_key (conversation.custom_attributes[attr_key]); valueType e attrScope sao
    marcadores de TELA (sem attrScope reabre no card generico "Atributo da conversa" — roda igual).
    Chaves de campanha: origin_kind, origin_platform, origin_first_kind/_platform, origin_last_kind/_platform,
    ctwa_* (anuncio click-to-WhatsApp: ctwa_ad_id, ctwa_ad_title, ctwa_campaign_name, ctwa_adset_name...),
    meta_lead_* (formulario Meta Lead Ads), lt_* (LionTrack: UTMs, pagina, dispositivo). Lista real:
    lionchat_custom_attributes_list {attribute_model:'conversation_attribute', include_system:true} (com o sufixo: so 'conversation' devolve lista VAZIA).
    VALORES FECHADOS de origin_kind (e first/last): paid_ad (Anuncio), lead_form (Formulario), organic
    (Organico), direct (Direto), referral (Indicacao), manual (Origem cadastrada) — compara pelo VALOR, nunca
    pelo rotulo ("Anuncio" nunca casa). origin_platform: facebook, instagram, google, tiktok, linkedin, youtube,
    whatsapp, email, messenger, audience_network (Rede de parceiros da Meta), direct, e origem cadastrada pelo cliente = 'custom:<slug>' (ex 'custom:indicacao-de-amigo';
    lionchat_lead_origins_list) — filtre com contains + palavra do slug ou equal + 'custom:<slug>'.
    Caso real (Cast 01/09): "Ativar IA so para lead de anuncio" = cond_0 {origin_kind equal values:['paid_ad']}
    -> assign_captain; default sem nada.
  Agrupar E/OU: cada saida pode trocar a regra plana por rules[]+logic:
    { id, label, logic: "and"|"or", rules: [ {field,operator,value,values,valueType}, ... ] }
    logic ausente = "and"; ate 10 regras por saida; sem rules = grupo de 1 (retrocompat).
    label = nome OPCIONAL da saida (cosmetico, aparece no canvas; NAO muda roteamento).
    As regras de um grupo podem ser de tipos diferentes (atributo + status + etiqueta + SLA...).
  Handles: "cond_0", "cond_1", ... (POSICAO no array, NAO o id da condicao!) + "default".
  First-match-wins: avalia em ordem e PARA na primeira que bate.
  Operadores: equal/not_equal, contains/not_contains, starts_with/ends_with,
    is_empty/is_not_empty (NAO existe is_present/is_blank), greater_than/less_than,
    number_range ("min-max"; aceita sinal desde 20/08: "-5-10" = -5..10, "-10--5" = -10..-5 — exatamente
      dois numeros separados por "-", nada mais), regex,
    equal_any/not_equal_any/contains_any/not_contains_any/starts_with_any/ends_with_any (multi-valor
      via values[], case-insensitive; starts_with_any/ends_with_any NOVOS 07/08 — o texto COMECA/TERMINA
      com alguma das palavras da lista),
    business_hours/outside_business_hours (campos opcionais days[0=dom..6=sab]/start_hour/end_hour/timezone
      IANA ex. America/Sao_Paulo; outside_business_hours HERDA days/start_hour/end_hour/timezone da
      business_hours ANTERIOR no array — pode deixar ausentes que o backend preenche),
    can_reply/can_reply_closed, conversation_has_agent/no_agent,
    CAIXA DA CONVERSA [17/09/2026]: field '{{inbox.id}}' com operator equal/not_equal e values
      [id da caixa] — a condicao "Caixa da conversa" da tela. TIPO DE CAIXA: field
      '{{inbox.channel_type}}' com values ['Channel::Waha'|'Channel::Whatsapp'|'Channel::Api'|
      'Channel::Telegram'|'Channel::Email'|'Channel::WebWidget'|...] (valor TECNICO; a tela mostra
      o rotulo). As duas nasceram pro Fluxo de Acoes, que roda em todas as caixas e precisa
      perguntar onde esta antes de agir — mas valem em qualquer tipo de flow. valueType e
      OBRIGATORIO: 'inbox' na primeira e 'channel_type' na segunda — e ele que faz a tela abrir o
      seletor certo; sem ele a regra roda no motor e a tela nao desenha campo nenhum pra ela.
    conversation_no_team (NOVO 2026-08-15: conversa SEM equipe atribuida — e o preset "Sem equipe"
      da tela; operador dedicado, sem value),
    conversation_has_team/conversation_not_team (NOVO 09/11/2026 — o que a tela grava em "Em equipe";
      field '{{conversation.team_id}}', valueType 'team', values:[ids]. values VAZIO: has_team = TEM
      qualquer equipe, not_team = SEM equipe; com ids: esta / nao esta em uma delas), conversation_has_ai_agent/conversation_no_ai_agent
      (IA ativa/inativa na conversa; not_ai_agent = sinonimo de no_ai_agent),
    instagram_follows_us/instagram_not_follows_us,
      instagram_verified/instagram_not_verified (NOVO 2026-11-30 — conferem NA HORA no Instagram: a pessoa
      segue a conta? perfil verificado? field '_instagram_profile', sem value,
      valueType null). Seguidores: field '_instagram_followers', valueType 'instagram_followers', operator
      greater_than/less_than/number_range (value "100-500"). Consulta que FALHA (conversa que nao e do
      Instagram, pessoa que so comentou e nunca mandou Direct, bloqueio, Meta fora) NAO casa nenhuma,
      nem as negativas: cai no default — use o default como "nao foi possivel consultar".
    contact_has_label/contact_no_label/conversation_has_label/conversation_no_label
      (values = array de titulos ou string com virgula. ATENCAO 2026-08-18: escreva operator E
      field JUNTOS — conversa usa field '{{conversation.label}}', contato usa '{{contact.label}}';
      a tela reabre a regra casando o par, e condicao escrita so com operator roda certa mas
      APARECE errada pro cliente. Mesma regra vale pros pares kanban_exists/kanban_in_stage
      (fields '_kanban_check'/'_kanban_stage'), kanban_won/kanban_lost/kanban_snoozed (field '_kanban_status') e
      resposta do cliente/do atendente (fields '{{last_response}}'/'{{last_agent_response}}')),
    kanban_exists/kanban_in_stage/kanban_won/kanban_lost/kanban_snoozed (funnel_id e CHAVE SEPARADA da condicao,
      numero ex funnel_id:37; a etapa vai em value=slug puro ex value:"avaliacao_aceita" ou em stage,
      NAO no formato "37:etapa"), pagetrack_visited/pagetrack_event,
      kanban_in_stage aceita VARIAS etapas (NOVO 09/11/2026): stages:['qualificado','contrato_enviado'] —
      casa se o card estiver em QUALQUER uma; stage antigo e somado (a tela repete a 1a em stage).
      Sem nenhuma etapa a regra NUNCA casa (pra 'tem card' use kanban_exists).
      Desde 20/08 as 4 condicoes kanban_* enxergam o card da conversa ATUAL ou o card cuja conversa de
      ORIGEM e a atual (card religado pra conversa mais nova) — antes "nao tem card" na conversa velha.
      kanban_snoozed (NOVO 11/10/2026) = o card esta ADIADO naquele funil; nao existe condicao "card aberto".
    sla_check (SO value, codigo fixo: frt_breached/frt_ok/nrt_breached/nrt_ok/rt_breached/rt_ok/has_sla/no_sla;
      frt=primeira resp, nrt=proxima, rt=resolucao; _ok exige politica de SLA aplicada),
    signature_status (NOVO 2026-09-14 — aba "Contrato" da tela; SO value, codigo fixo:
      person_signed/person_not_signed/all_signed/pending/refused/expired/cancelled; escreva tambem
      field:'_signature_status' e valueType:'signature_status'): RELE o contrato no BANCO na hora de
      avaliar — as variaveis {{contrato.*}} sao RETRATO do disparo, e um fluxo que espera dias
      responderia "nao assinou" pra quem JA assinou. Recorta o contrato que COMECOU o fluxo
      (_trigger_context); sem contrato-gatilho responde FALSO, nunca verdadeiro por omissao. Regra sem
      value cai no padrao person_signed em vez de ser pulada.
      RECEITA DO LEMBRETE: UMA saida com logic:'and' e DUAS regras — person_not_signed + pending — e a
      mensagem na saida cond_0. Sem a segunda regra, contrato cancelado, vencido ou recusado durante a
      espera ainda cobra assinatura (a pessoa segue sem ter assinado, e a pergunta sobre a PESSOA
      sozinha nao sabe que o contrato morreu).
  greater_than/less_than: atributo numero (valor numerico) OU temporais (novo 2026-07-21) —
    date (value ISO YYYY-MM-DD, compara por DIA), time (value "HH:MM", compara minutos-do-dia),
    datetime (value "YYYY-MM-DDTHH:MM", compara HORARIO DE PAREDE — ignora fuso/offset).
    Backend detecta o FORMATO do value: instante > dia > minutos > numero.
    number_range SO em numero. NUNCA maior/menor em texto/lista.
  RESPOSTA DO CLIENTE (valueType 'response_multi', tipicamente field '{{last_response}}'): campo
    especial cuja "resposta" e uma LISTA de palavras — oferece EXATAMENTE 8 operadores: equal_any,
    contains_any, not_equal_any, not_contains_any, starts_with_any, ends_with_any (todos multi-valor
    via values[]) + is_empty / is_not_empty (SEM values[]).
  EQUIPE (condicao "Esta na equipe", field '{{conversation.team_id}}'): aceita VARIAS equipes de uma
    vez — passe values:['24','25'] (array de ids) em vez de value unico; casa se bater qualquer uma.
    Array de values vazio cai no value unico legado. Desde 09/11/2026 a tela grava os operadores proprios
    conversation_has_team/conversation_not_team (lista vazia = qualquer equipe / sem equipe); equal/not_equal
    seguem funcionando.

▸ action
  data: { label, items: [ { key, config: {...} } ] }
  ATENCAO: items[].config NAO items[].params.
  Keys validas:
    Conversa: assign_agent({agent_id}), assign_team({team_id})
      — agent_id aceita tambem a string 'nil' (NOVO 2026-07-28), que REMOVE o responsavel da
      conversa (opcao 'Nenhum' da tela) — deixa a conversa sem atendente em vez de trocar,
      — agent_id/team_id aceitam id fixo OU variavel Liquid (ex: team_id: '{{target_team}}');
      variavel mal escrita e RECUSADA no save; em runtime, se nao resolver pra um numero,
      o erro fica visivel no historico do node (equipe/agente precisa pertencer a conta),
      distribute_agents({agents:[{agent_id}], dist_id}) — RODIZIO (round-robin): cada lead vai pro
        PROXIMO agente da lista na vez (1,2,3,1,2,3). dist_id = id fixo da acao (chave do cursor no
        Redis; gere um unico por acao, ex 'd_ab12cd'). Ordem da lista = ordem do rodizio, sem porcentagem.
        DIFERENTE do randomizer mode distribute_agents (sorteio ponderado),
      change_status({status: open|resolved|pending|snoozed}), change_priority({priority}),
      // change_status com 'snoozed' aceita snooze_option: an_hour_from_now|until_tomorrow|until_next_week|
      //   until_next_month|until_next_reply (ausente = adiada ate a proxima mensagem do cliente)
      mute_conversation({}), mark_unread({}), add_private_note({text}), send_email_transcript({email}),
      reply_comment({text}),  // NOVO 2026-11-17: resposta PUBLICA no post do Instagram. Usa o comentario que
      //   disparou o flow (gatilho instagram_comment_received); fora de flow-de-comentario, pula. text aceita {{var}}.
      //   MARCAR QUEM COMENTOU (2026-11-17): escreva a palavra @nome no text — na publicacao ela vira o @ da
      //   pessoa (ex.: "Oi @nome, te chamei no direct"). NAO use @{{contact.name}}: o nome do contato nao e o @.
      add_conversation_label({labels:[...]}), remove_conversation_label({labels:[...]}),  // etiqueta NA CONVERSA
      // remove_*_label com labels:['__all__'] = tira TODAS as etiquetas (NOVO 09/11/2026; vale tambem
      //   em automacao/macro: action_params ['__all__']). Nome de etiqueta nunca comeca com '_'.
      assign_captain({assistant_id}), deactivate_captain({}),
      // mark_unread({}) — NOVO 07/08: deixa a conversa NAO LIDA pro time (badge acende). Tipico logo
      //   apos assign_agent/assign_team numa transferencia. Conversa ja nao-lida nao e mexida.
      add_sla({sla_policy_id}) — NOVO 24/07: aplica politica de SLA na conversa (id de sla_list;
        aceita variavel Liquid). NO-OP se a conversa JA tem SLA (nunca troca/reinicia); politica
        inexistente nao quebra o fluxo
      send_signature_document({document_id, inbox_id?, collection?, message?, send_link?}) — NOVO 04/09:
        manda um MODELO de contrato (assinatura eletronica; id de lionchat_signature_documents_list) pra
        pessoa desta conversa; o link sai NESTA conversa (ou por e-mail se a ficha nao tem telefone). O
        PDF e gerado com os dados da ficha: variavel do modelo sem valor na ficha = o bloco fica com ERRO
        e o motivo ('variaveis_sem_valor: contact.cpf'), nunca verde por engano. (28/10) Chaves NOVAS e
        opcionais: collection 'ready' (padrao, contrato pronto com a ficha) | 'form' (a pessoa preenche os
        dados dela pelo link antes do contrato nascer); message = texto que vai junto do link (aceita
        {{variaveis}} do fluxo); send_link:false = so GERA o contrato, nao manda nada — o link vira
        variavel pro cliente mandar no proprio bloco de mensagem ou modelo do WhatsApp. Depois do bloco
        ficam {{contrato.*}} (as mesmas dos gatilhos signature_*), com {{contrato.link}} fixo no endereco
        de assinatura do titular, e a condicao signature_status passa a falar DESTE contrato. Bloco salvo
        sem as chaves novas manda o link como sempre. (01/12) Se o MODELO tem
        communication.invite_enabled=false, o bloco cria o contrato e NAO manda o link ao titular (o passo
        avisa isso no historico): mande {{contrato.link}} no bloco seguinte. A mesma acao existe em macro e automacao
        (send_signature_document, action_params [document_id]). Exige document_signing.
    Contato: add_label({labels:[...]}), remove_label({labels:[...]}),  // etiqueta NO CONTATO
      update_attribute({attr_source:'contact'|'conversation'|'card', attr_key, attr_value})
        — campos EXATOS (NAO entity/key/value). Somar/subtrair via Liquid no attr_value:
        "{{ contact.custom_attribute.pontos | plus: 1 }}"
    Kanban: create_kanban_item({funnel_id, funnel_stage, title?, description?})
        — funnel_id e funnel_stage OBRIGATORIOS; title/description aceitam {{ }},
      move_kanban_stage({funnel_id,funnel_stage}), set_kanban_item_status({status:won|lost|active}),
      set_won({}), set_lost({reason?}), add_card_note({text}),
      set_open({}) — reabre card ganho/perdido (status open; nao mexe nos responsaveis); num card ADIADO
        abre o card na hora e dispara "Card aberto" (desde 11/10/2026),
      snooze_kanban_item({funnel_id, amount, unit:'hours'|'days', card_source?}) — NOVO 11/10/2026: ADIA o card
        por N horas ou dias a partir da execucao (amount inteiro >= 1; minimo 1 hora); so card aberto; adiar de
        novo troca a data. Card ganho/perdido, sem card no funil ou card_source 'trigger' em fluxo que nao veio
        de card = ERRO visivel no passo (nunca pulado, ao contrario das irmas de card),
      // title/description de create_kanban_item e text de add_card_note resolvem pelo resolvedor do
      //   FLUXO desde 20/08: {{conversation.id}} = numero da tela e variaveis da sessao valem ali
      assign_agent_card({agent_id, mode?}) — RESPONSAVEL DO CARD. mode (NOVO 2026-07-28):
        'add' (default, SOMA na lista — comportamento historico), 'replace' (so o escolhido
        fica; atribui ANTES de remover os outros, entao falha de atribuicao nunca deixa o card
        sem responsavel) ou 'remove_all' (tira TODOS; agent_id dispensado). Automacoes/macros
        e flows antigos nao mandam mode e seguem no 'add'. Cada remocao grava atividade na
        linha do tempo do card, igual a remocao manual,
      add_card_checklist({template_id}) — aplica um modelo de checklist ao card (vira grupo),
      add_card_offer({offer_id, use_custom_value?, custom_value?, funnel_id?, card_source?}) — adiciona
        oferta (produto/servico) ao card; offer_id de offers_list; use_custom_value:true + custom_value
        grava valor personalizado, senao usa o valor cadastrado; total do card recalcula sozinho
    Agenda (SO flow conversation, e SO em fluxo disparado por AGENDAMENTO):
      set_booking_situation({situation: cancelled|completed|attended|no_show|confirmed}) — NOVO 14/09:
        muda a situacao do agendamento QUE DISPAROU o fluxo (gatilho de agendamento do bloco Inicio ou fluxo
        ligado na configuracao do tipo de agendamento). Disparado por outra coisa: NAO faz efeito e o passo fica
        com ERRO visivel (nao ha como adivinhar o agendamento). Ja no estado pedido = PULADO sem escrita (sem
        evento, sem laco). 'cancelled' cancela o AGENDAMENTO (desarma lembrete, mata o link de gerenciar).
        Origem gravada = 'fluxo', ator = o proprio flow. Sem 'remarcado'/'adiado'/'nao confirmado': o bloco NAO
        mexe em data.
    Tarefa (aba Agenda; exige a Agenda unificada ligada na conta; NAO roda em fluxo ai_tool nem em fluxo de grupo —
      o save aceita, o motor recusa com ERRO visivel no passo e a tela esconde o item):
      create_account_task({title, description?, task_type, agenda_id?, priority?, occupies_agenda?, duration_minutes?,
        due:{amount, unit:'hours'|'days', at?:'HH:MM', business_days?:true},
        responsible:{mode:'card_owner'|'fixed'|'funnel_rotation'|'team_rotation', user_id?, team_id?, fallback_user_id?},
        card_source:'funnel'|'trigger', funnel_id?}) — NOVO 20/10/2026 ("Criar tarefa"): cria uma tarefa COMUM da
        Agenda presa ao card do fluxo (ou so a conversa, se nao houver card). Os campos de title a duration_minutes
        sao os MESMOS da acao create_task do funil (settings.automations): title obrigatorio; duration_minutes (22/10/2026) = minutos que a tarefa ocupa, 1 a 1440, ausente = o tempo do tipo (Tarefa 15,
        Ligacao 30, Reuniao 60); due em horas (1 a 720)
        ou dias (0 a 365; at e business_days SO em dias; dia util = segunda a sexta sem feriado de DIA INTEIRO da
        agenda da tarefa); responsible.mode exige a chave do modo (card_owner -> fallback_user_id; fixed -> user_id;
        team_rotation -> team_id; funnel_rotation nenhuma no save, mas SEM card cai em fallback_user_id,
        e sem ele a tarefa nao nasce). card_source 'trigger' = o card que INICIOU o fluxo (fluxo
        que nao veio de card = ERRO); 'funnel' (padrao da tela) = o card DESTA conversa no funil funnel_id
        (OBRIGATORIO neste modo; funil ausente ou inexistente = erro; conversa sem card naquele funil = tarefa so na
        conversa, passo verde "sem card"). Regra torta = passo VERMELHO com o campo a consertar. Uma tarefa por
        PASSAGEM do bloco (repeticao do mesmo passo nao duplica). Freio de 1 tarefa por segundo por conta (passo com
        vaga futura fica verde "nasce as HH:MM:SS"). Quem agendou = o Fluxo (booking_source 'fluxo'); o historico do
        card diz "Fluxo X criou uma tarefa ..." / "Fluxo X nao criou a tarefa: motivo".
      complete_account_task({}), cancel_account_task({}),
      set_account_task_attendance({attendance:'attended'|'no_show'}) — NOVO 13/11/2026: operacoes sobre a
        tarefa que o fluxo CRIOU (num passo create_account_task anterior do mesmo flow) ou sobre o
        AGENDAMENTO que o disparou (trigger_booking_id) — NAO "qualquer tarefa da conversa". Mesma aba
        Agenda e mesmo gate do create_account_task (exige a Agenda unificada; nao roda em ai_tool nem em
        grupo). Reusam o motor do set_booking_situation: idempotente (ja no estado pedido = PULADO sem
        escrita, sem laco); CANCELAR numa tarefa COM agendamento desarma o agendamento (lembrete + link),
        igual ao 'cancelled' do set_booking_situation; marcar presenca grava Compareceu/Faltou. Sem tarefa
        alvo = PULADO nomeando a operacao ("nenhuma tarefa deste fluxo para concluir"), nao erro. Marcar
        presenca numa sessao de um PROGRAMA DE TRATAMENTO consome aquela sessao (igual ao painel; a ultima
        sessao fecha o programa). Adiar + recorrencia/varios responsaveis/retorno do ID = fase 2 (ainda nao).
    Sistema (SO flow conversation e flow action): send_webhook({url,headers?,body?}), start_flow({flow_id}
      — flow_id tem que ser de OUTRO flow: apontar pro proprio flow e aceito no save, mas na execucao
      o passo fica com ERRO visivel no historico (self_reference) e o fluxo para ali.
      CAIXA TEM QUE BATER [17/09/2026]: se o flow-alvo e do tipo conversation e NAO esta ligado a
      caixa da conversa, a execucao e RECUSADA e o passo fica com ERRO no historico
      (inbox_mismatch) — antes rodava no lugar errado em silencio. Flow-alvo do tipo 'action' e
      SEMPRE aceito, de qualquer origem, porque nao pertence a caixa nenhuma.
      Flow de IA (ai_tool) nunca pode ser alvo), stop_flow({flow_id}) — NOVO 13/11: encerra a execucao
      VIVA (ativa, esperando resposta ou pausada) do flow escolhido NESTA conversa, inclusive a parada numa
      espera (o despertador nao a acorda mais); deixa pilula na conversa. Nada rodando = passo verde com
      aviso; flow_id do PROPRIO flow ou de flow fora da conta = passo com ERRO. deactivate_flow({}),
      send_conversion({destinations:['meta'|'ga4'|'google_ads'], event_names:{meta?,google_ads?,ga4?},
        messaging_event_names:{meta?}, event_name, value?}) — NOVO 01/09, evento POR DESTINO desde 02/09,
        evento de ANUNCIO DE WHATSAPP desde 10/09: manda o evento de conversao pro
        Meta (CAPI), Google Ads e/ou GA4 pelos MESMOS servicos do Funil.
        messaging_event_names.meta (10/09): o evento de ANUNCIO DE WHATSAPP. Quem chegou por anuncio de
        WhatsApp (conversa com ctwa_clid numa caixa oficial vinculada a Meta) sai como business_messaging e
        a Meta so aceita 14 nomes: LeadSubmitted, QualifiedLead, ViewContent, AddToCart, InitiateCheckout,
        Purchase, OrderCreated, OrderShipped, OrderDelivered, OrderCanceled, OrderReturned, CartAbandoned,
        RatingProvided, ReviewProvided. Tri-estado: chave AUSENTE = automatico (Lead/Contact -> LeadSubmitted,
        Purchase -> Purchase, InitiateCheckout -> InitiateCheckout; sem sugestao o lead de anuncio sai como
        site com fallback_reason); '' = nao enviar como WhatsApp (sai como site); um dos 14 = escolha. Nome
        fora dos 14 e ignorado (vira automatico). NAO afeta GA4/Google Ads. O nome interno (event_names.meta)
        vai em custom_data.internal_event. A caixa precisa estar vinculada (inboxes_capi_dataset_link).
        destinations OBRIGATORIO e nao vazio; so destino com integracao conectada na conta (senao o servico
        PULA em silencio — confira meta_pixel_integrations_list / google_ads_integrations_list /
        ga4_integrations_list antes).
        event_names (02/09): UM evento por destino marcado — { meta:'Lead', google_ads:'Contact',
        ga4:'generate_lead' }. Letras/numeros/sublinhado ate 40, aceita variavel. Chave presente e em branco =
        aquele destino e PULADO ("sem nome de evento"); chave AUSENTE cai em event_name (reserva, fluxo salvo
        antes de 02/09). Grave SEMPRE event_names E event_name (= o primeiro nome). Meta aceita padrao (Lead,
        Contact, CompleteRegistration, Schedule, InitiateCheckout, Subscribe, Purchase) e os personalizados da
        conta (account.custom_attributes.meta_capi_custom_events); Google Ads SO nome que esteja no
        conversion_action_map da integracao (outro nome e pulado); GA4 qualquer nome.
        value opcional (virgula BR ok, variavel ok); VAZIO = valor do CARD; sem card = sem valor.
        CARD do evento: o que iniciou o fluxo (gatilho de card) ou, sem ele, o card mais recente da conversa
        (mesma busca das acoes de card). Com card aparece na aba Atividades do card e nas telas de eventos do
        Funil (funnels_meta_capi_events_list e irmas); SEM card so existe no historico do fluxo.
        DEDUP: 1 conversao por (sessao do fluxo, bloco) — event_id lc_flow_<sessao>_<bloco>_evt_<evento>;
        o mesmo lead passando 2x pelo mesmo bloco NAO duplica, leads diferentes sim. Historico do passo mostra
        uma linha por destino: "Meta: enfileirado (registro #N) [Lead]" / "GA4: pulado (sem nome de evento)
        [x]" / "Meta: erro (...)" — o [evento] no fim diz qual nome foi pra cada destino.
        Falha de um destino nunca derruba o fluxo. Dry-run nao dispara.
  card_source (acoes de card): 'funnel' (default, acha o card pelo funnel_id) | 'trigger' (usa o card
    que DISPAROU o flow em card_created/card_moved/card_won/card_lost/card_opened/card_snoozed/card_open_in_stage/card_open_in_funnel). Com 'trigger' o funnel_id e
    ignorado — EXCETO create_kanban_item/move_kanban_stage (funil = DESTINO). Vale pra move_kanban_stage,
    set_won/set_lost/set_open, snooze_kanban_item (sem card-gatilho = ERRO, nao pula), create_account_task (idem: ERRO), assign_agent_card, add_card_note, add_card_checklist, add_card_offer e
    update_attribute (attr_source:'card').
  Handles: "success" (sem handle error — falha vira warning e o flow continua).

▸ api
  data: { label, apiMethod (default GET), apiUrl (obrigatorio), apiHeaders:[{key,value}], apiBody
    (string; ou apiBodyMode:'fields' + apiBodyFields:[{key,value}]), apiQueryParams, apiAuthType,
    apiAuthToken, apiTimeout, apiResponseVar }
  CAMPOS PREFIXADOS COM api — NAO use method/url/headers/body crus (o motor ignora -> GET vazio, ou
    erro "URL not configured" sem apiUrl).
  Variaveis de conta/segredo: {{account.custom_attribute.NOME}} — NAO existe {{env.X}} (resolve vazio
    -> 401). Secret so resolve dentro do node api (apiUrl/apiHeaders/apiBody).
  Ler a resposta adiante: {{apiResponseVar.campo}} navega por ponto (default var api_response, ex
    {{api_response.user.name}}); NAO existe .payload/.response; status em {{api_response_status}}.
  LISTA na resposta: item pelo indice com PONTO ({{api_response.data.0.id}}) e tamanho com FILTRO
    ({{api_response.data | size}}) — funcionam em qualquer versao. Colchete ({{x.data[0].id}}) e .size sem
    filtro so funcionam depois da correcao de 30/10/2026 estar no ar; antes saem VAZIOS sem erro (a previa
    da tela mostra o valor e a execucao nao). Prefira ponto e | size.
  Handles: "success", "error"

▸ ai
  data: { label, aiMode: "generate"|"custom"|"intent"|"sentiment"|"extract", aiPrompt,
    aiAssistantId,                   // OBRIGATORIO so em generate — sem ele o node sai pela saida "error"
                                     // desde 20/08 ('AI Assistant not configured'). Desde 10/11 intent/
                                     // sentiment/extract NAO usam assistente (IA direto com a chave da conta
                                     // + aiModel; assistente gravado e ignorado). Tambem roda sem: aiMode
                                     // 'custom' (motor cru) e flow ai_tool em generate/custom
    aiModel,                         // opcional: modelo LLM SO deste node (ex "gpt-4.1-mini");
                                     // vazio/ausente = modelo padrao da conta; vale em TODOS os
                                     // modos e tambem com assistente (sobrepoe o modelo dele)
                                     // gpt-5.6-luna/terra/sol aceitos desde 08/09, gpt-6-luna/sol desde
                                     // 23/09 e gpt-6.1-terra / gpt-6.2-sol desde 17/11 (os sete sem
                                     // temperatura, pela porta /v1/responses); gpt-6.2-astra, gpt-6-astra
                                     // e gpt-6.1-sol NAO sao aceitos; modelo fora da lista de 24 = 422
                                     // na hora de salvar o assistente
    aiModelExplicit: true,           // OBRIGATORIO junto do aiModel — sem esta flag o backend
                                     // IGNORA o aiModel (protecao de nodes antigos)
    aiIntents: [{name}],            // se intent — ARRAY DE OBJETOS (NAO array de strings)
    aiResponseVar,                   // saida (default ai_response); extract usa esta var
                                     // nome iniciado por "_" e IGNORADO e cai no padrao (prefixo reservado
                                     // das chaves internas da sessao) — vale pro apiResponseVar tambem
    aiContextMessages: 5 }           // quantas msgs da conversa a IA enxerga: 0|1|3|5|10|25|50|75|100
                                     // (default 5; acima de 100 e cortado; ignorado em 'custom').
                                     // A chave e aiContextMessages — "contextMessages" e DESCARTADA
                                     // em silencio (fica 5)
  Handles intent: "intent_{name}" por intencao + "no_intent" + "error" (var {{ai_intent}} disponivel)
  Handles sentiment: "positive", "negative", "neutral" + "error"
  Handles generate/custom/extract: "success", "error"

▸ set_variable
  data: { label, variables: [{name,value}] }   // name vazio ou iniciado por "_" e IGNORADO (prefixo
                                                // reservado das chaves internas da sessao); value aceita {{ }}
  Handle: "success"

▸ wait
  data.waitMode: "duration" (default) | "date" | "weekday"
  duration: waitDuration + waitUnit (seconds|minutes|hours|days)
  date: waitDate ("YYYY-MM-DD") + waitTime ("HH:MM" 24h) + waitTimezone (IANA, default America/Sao_Paulo)
        + waitDateMode/waitTimeMode ("fixed"|"variable"). Em "variable" o campo contem {{contact.custom_attribute.X}}
        (Data SO aceita atributo tipo date; Horario SO tipo time). Resolve UMA vez na entrada do node.
        Variavel invalida -> saida "error" (invalid_variable_datetime). Data no passado -> segue por "success".
  weekday: waitWeekday (0=dom..6=sab) + waitWeekdayTime ("HH:MM" 24h) + waitWeekdayTimeMode
        ("fixed" default | "variable") + waitTimezone. O Horario ACEITA VARIAVEL desde 29/07
        (antes era sempre fixo por decisao de produto — o dono reverteu). Mesmo contrato do modo
        date: em "variable" o waitWeekdayTime contem {{...}} (atributo tipo time), resolve UMA vez
        na entrada do node, aceita "14:30"/"9:30"/"14h30", variavel invalida -> saida "error".
        waitWeekdayTimeMode e OBRIGATORIO ao usar variavel: sem ele (ou em "fixed") o motor trata o
        campo como TEXTO FIXO e o calculo recebe a chave literal {{...}} — como o MCP grava o JSON
        do flow direto, sem passar pela tela, nada preenche esse campo por voce.
  (NAO existem waitUnit:"weekday", targetWeekday nem targetHour — erro de doc antiga)
  Handles: "success" (+ "error" quando a variavel de data/hora nao resolve — vale nos DOIS modos
    com variavel, date e weekday, erro invalid_variable_datetime; no modo fixo nunca ha "error")

▸ randomizer
  data: { label, mode:"branches", branches:[{id,label,percent}] }
    O campo e "percent", NAO "weight" (30/07): a tela sempre gravou percent e o motor lia so weight —
    todo node configurado pela tela quebrava. Hoje o motor le percent e aceita weight so como dado
    antigo. Escreva SEMPRE percent: com weight o node roda, mas abre com as porcentagens EM BRANCO
    na tela do cliente.
  NOME DA VARIANTE (17/11/2026): "label" e o nome que a pessoa ve — na janela do bloco (campo editavel),
    na saida do bloco no desenho e em "Caminho sorteado" no historico. "id" e so o identificador da
    saida: e ele que vai no sourceHandle da aresta e no contador da divisao. Escreva SEMPRE os dois.
    id curto, unico no bloco e ESTAVEL (A, B, C... como a tela faz, ou um slug sem espaco nem acento);
    o nome legivel vai SO em label (a tela aceita ate 24 caracteres). Para RENOMEAR uma variante mude
    so o label: trocar o id solta a aresta ja ligada (teria de trocar o sourceHandle junto) e zera a
    contagem da divisao. Sem label a tela mostra o id.
  DIVISAO EXATA, NAO SORTEIO (desde 20/08/2026, nos 2 modos): o bloco divide o que passa por ele na
    proporcao configurada — 50/50 alterna A,B,A,B; 70/30 da 7 de cada 10 intercalados. Contador por
    fluxo+bloco+impressao digital da configuracao (ids + percentuais): mexer em ramo/agente/porcentagem
    zera a contagem. Percentual <= 0 tira o item da fila; o total e a SOMA (30/20 funciona como 3:2, mas
    escreva somando 100, que e a convencao da tela). Dry run so espia o contador. Ate 20/08 era rand():
    5 leads seguidos pra mesma pessoa num "50/50" era normal.
  mode "distribute_agents": data.agents:[{agent_id, percent}] — escolhe o agente da vez na proporcao e
    atribui (assign_agent); handle unico "success". Agentes sem agent_id ou percent <= 0 sao ignorados;
    lista toda invalida = segue por "success" SEM atribuir. Diferenca pra ACAO distribute_agents do node
    action: a acao e rodizio SIMPLES (1,2,3 sem porcentagem); este modo aceita pesos diferentes (70/30).
    Com pesos iguais os dois dao o mesmo resultado.
  Handles: o id de cada branch (mode branches); "success" (mode distribute_agents).

▸ ai_call ("Ligar com IA", 17/10/2026 — so em conta com ai_calling + lioncalls_calling)
  A IA liga para o TELEFONE DO CONTATO da conversa do fluxo pela linha de ligacao do WhatsApp (LionCalls) OU,
  desde 07/12/2026, pelo RAMAL da VTCall do agente de ligacao (agente com has_ramal: true na lista).
  data: { aiCallAgentId: <id de lionchat_captain_call_agents_list>, aiCallInboxId: <id de meta.dial_inboxes> }
  Agente com has_ramal: true liga pelo ramal: NAO mande aiCallInboxId (e ignorado) e a conta nao precisa de caixa
  com ligacao. aiCallVia ("ramal"/"whatsapp") e CALCULADO PELO SERVIDOR ao salvar, pelo agente: o que voce mandar
  e trocado. Agente que perder o ramal depois sai por "error" ("abra o bloco e salve de novo") ate o fluxo ser salvo.
  Pelo ramal: so numero do Brasil; fila por ramal (espera ate 2 h); numero inexistente, atendeu sem audio ou a IA
  nao entrou = "error"; ligacao sem audio nao se repete para o mesmo numero no mesmo dia; o card vai para a conversa
  do fluxo.
  aiCallAgentId e de um AGENTE DE LIGACAO. NUNCA use o id de um agente de TEXTO (lionchat_captain_assistants_*): o
  agente de ligacao so aponta para um de texto em captain_assistant_id. Se captain_call_agents_list nao estiver
  entre as suas ferramentas, PESQUISE pelo nome antes de dizer que nao existe; agente que ja existe nao se recria.
  (aiCallAgentName/aiCallInboxName sao opcionais, so pro resumo do card). O que a IA fala, a voz e o TEMPO
  MAXIMO da ligacao vem do agente de ligacao (max_duration_seconds, 30-600 s): no tempo o motor desliga sozinho.
  Handles: "answered" (a pessoa atendeu), "no_answer" (nao atendeu ou recusou), "error" (nao deu pra ligar:
  sem telefone, linha desconectada, agente apagado, linha ocupada por mais de 2 h — o motivo vai no historico).
  answered/no_answer SEM fio = o fluxo termina ali; error SEM fio = execucao "Falhou".
  Liga UMA vez (para insistir: outro ai_call depois de "no_answer", com um wait no meio). NUNCA ligue "error"
  direto em outro ai_call (em alguns erros nao da pra saber se a ligacao saiu). Nao confere horario: use um
  condition antes. A IA so liga se sobrar uma vaga na linha para uma pessoa; senao espera a vez (fila por
  ordem de chegada, ate 2 h). O card da ligacao vai para a conversa do lead na caixa da linha.
  PROIBIDO em flow 'action', em flow de GRUPO e em ai_tool (o save recusa); id de agente/caixa de OUTRA conta
  tambem e recusado, e agente ou caixa ESCOLHIDOS/TROCADOS que nao existem nesta conta tambem ("ai_call block
  uses a call agent that does not exist in this account"). Agente apagado ou caixa excluida DEPOIS NAO travam o
  save — falham na execucao.
  Receita "a IA de atendimento pede a ligacao" (sem ferramenta nova): cenario manda por a etiqueta 'ligar';
  flow conversation com gatilho label_added 'ligar' -> action remove_conversation_label 'ligar' (LOGO depois
  do start) -> ai_call.

▸ update_group (Gestao de Grupos WhatsApp — UMA operacao por bloco, 18 operacoes)
  Roda em fluxo de QUALQUER canal desde que a conta tenha caixa WhatsApp QR Code (Channel::Waha).
  Em flow de GRUPO o campo de caixa e opcional (vazio = caixa da conversa); em flow NAO-grupo
  data.groupInboxId e OBRIGATORIO (id de inbox Channel::Waha da conta — o save recusa caixa de outro tipo).
  data comum:
    groupOperation: <uma das 18 abaixo>   // ausente/vazio = 'legacy' (comportamento antigo — NAO usar em node novo)
    groupTargetId: "<id do grupo>"        // vazio = grupo da conversa; aceita '1203..@g.us', so digitos ou {{var}}. Ignorado nas TARGETLESS (create, find_by_name, send_private_message)
    groupInboxId: <id inbox QR Code>      // OBRIGATORIO em flow nao-grupo
    groupResponseVar: "grupo"             // nome da variavel de resposta (default 'grupo'); leia depois {{grupo.CAMPO}}
    groupInviteOnFailure: false           // NOVO 21/08, so create/add_participants — ver CONVITE AUTOMATICO
    groupInviteMessage: "<texto>"         // usado por send_invite E pelo convite automatico
  Teto de 20 participantes por execucao (create/add/remove/promote/demote) — trava ANTI-BANIMENTO.
  Operacoes -> chaves de data (+ campos que a resposta devolve em {{grupo.*}}):
    create            -> groupName(obrig), groupDescription, groupPicture(link direto da imagem OU {{variavel}} com o link — ver FOTO DO GRUPO abaixo), groupInitialAdmins, groupParticipants, groupAttributes (opcional, NOVO 2026-08-08: linhas {attr_source,attr_key,attr_value} — grava atributos personalizados no contato-grupo recem-criado; {{grupo.id}}/{{grupo.conversation_id}} ja valem em attr_value; campos nativos name/email/card sao recusados) -> id,name,description,picture,participants,participants_count,conversation_id (numero da conversa do grupo aberta no painel, 08/08),added,added_count,not_added,not_added_count,no_whatsapp,invited,invite_status,extras_failed (so quando descricao/foto/admin/conversa falharam — o grupo JA existe e isso NUNCA vira erro)  [risco de banimento]
                         DESDE 21/08 o create CONFERE quem foi colocado de verdade (duas leituras concordantes): faltou alguem -> handle "partial" com not_added preenchido. Numero BR ambiguo (com/sem o 9) e corrigido pelo WhatsApp ANTES de colocar (check-exists na sessao do canal, orcamento 8 s); numero que o WhatsApp diz nao existir segue no pedido e aparece em no_whatsapp (e aviso, nao erro)
    find_by_id        -> (groupTargetId) -> id,name,description,picture,participants,participants_count
    find_by_name      -> groupSearchName(obrig), groupSearchMode(contains[padrao]|does_not_contain|equal_to|not_equal_to|starts_with|ends_with) -> results,results_count  [TARGETLESS]
    update_subject    -> updateSubject(obrig) -> id,name
    update_description -> updateDescription -> id,description
    update_picture    -> updatePicture(obrig; link direto da imagem OU {{variavel}} com o link) -> id
                         FOTO DO GRUPO (groupPicture no create / updatePicture no update_picture, NOVO 2026-11-19): o campo aceita link direto de imagem (https://site.com/foto.jpg) ou variavel que guarde o link ({{conversation.custom_attribute.foto_do_bangalo}}, {{api_fotos.url}}). A plataforma preenche a variavel e baixa a imagem antes de entregar ao WhatsApp (so imagem: pagina web, video, PDF e endereco interno sao recusados; JPEG/PNG/WebP funcionam).
                         No create a foto e um EXTRA: link que falhou NAO impede o grupo de nascer (aparece em extras_failed contendo "picture"); variavel vazia cria o grupo sem foto. No update_picture a falha sai pelo handle "error" com o motivo em {{grupo.error.message}}. A tela grava imagem enviada como data:image/...;base64 no mesmo campo; pela API prefira o link.
    leave             -> (groupTargetId) -> id  [IRREVERSIVEL]
    list_participants -> (groupTargetId) -> id,participants(ate 100; participants_truncated=true se cortou),participants_count
    add_participants  -> groupParticipants(obrig; array de telefones/JIDs ex ['5511999999999@c.us'] ou lista por virgula; aceita {{var}}) -> id,added,not_added,added_count,not_added_count,no_whatsapp,invited,invite_status  [risco de banimento]
                         mesma correcao do 9o digito do create (21/08). added = quem esta no grupo agora (inclui quem ja estava); ninguem entrou = saida "error" (nobody_changed); parte entrou = "partial"
                         DESDE 09/10/2026 reconhece quem o WhatsApp devolve SO com o codigo interno (@lid, sem telefone — o normal para quem ACABOU de ser colocado): antes acusava nobody_changed/not_added com a pessoa DENTRO do grupo (e o create dava "partial" falso). Sem resposta do motor = conta como NAO colocado
    remove_participants -> groupParticipants(obrig) -> id,removed,not_removed,removed_count,not_removed_count (ninguem saiu = "error"; parte = "partial"; desde 09/10/2026 tambem reconhece quem esta so com o codigo interno — antes dava SUCESSO falso)
    promote_admin     -> groupParticipants(obrig) -> id,participants
    demote_admin      -> groupParticipants(obrig) -> id,participants
    get_invite        -> (groupTargetId) -> id,invite_link
    revoke_invite     -> (groupTargetId) -> id,invite_link  [IRREVERSIVEL — invalida o link antigo]
    send_invite       -> groupInviteTo(obrig, telefone), groupInviteMessage(opcional; {{link}} marca onde o link entra, sem o marcador vai no fim) -> id,invite_link,invite_sent_to
    settings          -> pelo menos UMA de: infoAdminOnly(bool), messagesAdminOnly(bool), membersCanAddNewMember(bool) -> id,settings_updated,settings_failed,settings_unsupported
                         DESDE 20/08 cada permissao e aplicada SOZINHA: settings_updated[] sempre vem; settings_failed[{setting,reason}] = falhou de verdade; settings_unsupported[] = o servidor WAHA nao tem o recurso (ex.: quem-pode-adicionar em servidor antigo). Sucesso SO se aplicou ao menos uma E nenhuma falhou; senao sai por "error" (codigo settings_failed ou settings_unsupported) com o que aplicou visivel na variavel
    send_message      -> messageItems (MESMO contrato do node send_message: text/delay/attachment/audio/url_media...; botoes/template nao fazem sentido em grupo) + groupTargetId opcional -> manda os baloes NA CONVERSA DO GRUPO (vazio = grupo da conversa atual; grupo inexistente = "error"). NAO grava {{grupo.*}} (com send_private_message, as unicas sem variavel de resposta). E a 17a operacao (08/08): serve pra "dei ganho no lead -> aviso o grupo da equipe" em fluxo de qualquer canal. Em flow de GRUPO a tela NAO oferece esta (o node send_message comum ja escreve no grupo)
    send_private_message -> groupPrivateTo(obrig, telefone com codigo do pais; aceita {{var}}, ex. {{trigger.participant.phone}}; o motor tira nao-digitos e exige 10 a 15) + messageItems (mesmo contrato do send_message) -> manda os baloes no PRIVADO desse telefone pela caixa do bloco. Pessoa que nunca conversou: CRIA contato (nome provisorio = telefone, trocado pelo nome do WhatsApp quando ela responder) + conversa (initiated_by 'agent') — dispara os ouvintes de conversation_created. NAO grava {{grupo.*}}; sem groupTargetId [TARGETLESS]; sem teto diario (decisao do dono 16/09)  [risco de banimento: 1a mensagem de numero QR a desconhecido]. NOVO 16/09, pensado pra flow de GRUPO com gatilho group_participant_joined. LIMITE: o flow de grupo tem UMA sessao ativa por vez na conversa do grupo — quem entrar enquanto os baloes da pessoa anterior saem nao dispara; prefira mensagem de 1 balao
  ATENCAO settings: membersCanAddNewMember tem semantica INVERTIDA (true = TODOS podem adicionar);
    infoAdminOnly/messagesAdminOnly seguem o padrao (true = SO admin).
  CONVITE AUTOMATICO (NOVO 21/08, so create/add_participants): groupInviteOnFailure:true manda
    groupInviteMessage no PRIVADO de quem o WhatsApp NAO colocou (privacidade "quem pode me adicionar").
    groupInviteMessage e OBRIGATORIA nesse modo (sem texto = invite_status 'sem_mensagem' e nada sai —
    link nu de numero desconhecido e o formato que mais gera denuncia e derruba numero); {{link}} marca a
    posicao do link (sem ele vai no fim). Tetos: 5 convites por execucao, 1 por telefone por caixa por
    dia, 50 por caixa por dia, 20 s entre convites; quem esta em no_whatsapp nao recebe; antes de mandar o
    job reconfere se a pessoa ja entrou. invite_status = 'convite_enviado' (invited = lista) ou
    'sem_mensagem'. EFEITO COLATERAL: cada convite entregue vira contato + conversa NOVOS no painel e
    dispara os ouvintes de conversation_created (automacao, outros flows, webhook do cliente, Kanban).
  Toda operacao (menos send_message e send_private_message) tambem devolve {{grupo.ok}} (bool) e {{grupo.error.message}}.
  HISTORICO (09/10/2026): nas operacoes com groupParticipants o passo do historico (NAO a variavel {{grupo.*}})
    traz participant_sources: [{number, source (a LINHA do campo de onde o numero saiu), typed (true = digitado,
    sem variavel), informed? (o numero como foi escrito, quando o WhatsApp usa outra forma), filled_by?/filled_at?
    (linha que e UM atributo personalizado sozinho: quem gravou e quando)}]. So anotacao: nunca muda o pedido;
    origem e autor podem faltar, nunca saem errados.
  Handles: "success", "error" + "partial" em create/add_participants/remove_participants (a operacao
    rodou mas nem todo mundo entrou/saiu — listas not_added/not_removed dizem quem). "partial" sem fio
    segue pelo fio "success" (unica saida com esse fallback no motor).

▸ end
  EXCLUSIVO de flow ai_tool — NUNCA use em flow conversation (a paleta do editor nem oferece;
  o backend rejeita na gravacao: "contains node types not allowed in conversation flow"). Em
  conversation o ramo termina sozinho no ultimo node, sem node de fim. Em ai_tool: OBRIGATORIO —
  data define o retorno estruturado pro LLM (suporta saida Liquid com {{ }}).

▸ note
  Sticky note visual (bloco colorido de anotacao). Sem handles, nunca executa, nao ligue edges.
  data: title (cabecalho), body (corpo), color (yellow|teal|blue|violet|pink|orange|slate, default yellow),
  width (px, default 320, min 200), height (px, default 200, min 80). ATENCAO: texto vai em title+body,
  NUNCA em 'content' (usar content grava nota vazia). Disponivel nos 2 tipos de flow.

═══ EXIT CONDITIONS (saida automatica do flow) ═══
flow_data.exit_conditions: array no NIVEL DO FLOW (irmao de nodes/edges, NAO e node). Se QUALQUER
condicao bater, o lead sai do flow NA HORA. Cada item tem "type":
- Evento: label_added/label_removed ({type,value:'<slug>'}), conversation_resolved ({type}),
  agent_assigned/team_assigned ({type,value:'<id opcional>'} — vazio=qualquer),
  kanban_won/kanban_lost ({type,value:'<funnel_id opcional>'}).
- Rico por atributo (novo 2026-07-08; REATIVO desde 2026-07-09):
  {type:'attribute_condition', logic:'and'|'or', rules:[{attr_key, attrSource:'contact'|'conversation'
   |'card', operator, value | values:[...], funnel_id?, card_source?}]}.
  attrSource 'company' NAO vale aqui (so no node condition): a regra de saida nao le a empresa.
  AQUI o attrSource VAI na rule (ao contrario do gatilho de entrada por atributo, onde e implicito).
  Operadores da condition EXCETO is_empty/is_not_empty (removidos do contexto reativo 09/07 — use so
  no node condition); reativa: so reavalia quando o atributo VIGIADO muda; cada rule exige value|values;
  card aceita funnel_id/card_source na rule; rule sem attr_key (ou sem value/values) e ignorada.

═══ VARIAVEIS {{ }} ═══
contact.name, contact.email, contact.phone, contact.custom_attribute.X (SINGULAR — plural resolve vazio)
CADASTRAL forma curta (canonica): contact.cpf, contact.cnpj, contact.rg, contact.address.street,
  contact.address.number, ... (NAO e custom_attribute!)
conversation.id — JA E o numero que aparece no app (o motor devolve o display_id). Use ESTE pra
  montar link de conversa. NAO existe um "id interno do banco" separado nas variaveis.
  conversation.display_id e so um APELIDO, aceito desde 29/07, que devolve o mesmo numero — antes
  disso resolvia VAZIO, e todo link de conversa montado por flow saiu quebrado.
conversation.status, conversation.team_id, conversation.custom_attribute.X
conversation.created_at (NOVO 2026-11-19) = data e hora em que a conversa foi criada, ISO 8601 com o
  fuso da conta (ex.: 2026-11-18T14:30:00-03:00). Vale em qualquer gatilho, com e sem filtro. A
  plataforma entrega so o dado; conta de tempo se faz com Liquid. Tempo decorrido em MINUTOS (use num
  set_variable no ponto do fluxo que quer medir): {% assign criada = conversation.created_at | date: "%s" %}
  {% assign agora = "now" | date: "%s" %}{{ agora | minus: criada | divided_by: 60 }} — troque 60 por
  3600 (horas) ou 86400 (dias). Legivel na hora da conta: {{ conversation.created_at | date: "%d/%m/%Y %H:%M" }}.
  NAO use trigger.conversation.created_at pra isso: sai VAZIA em varios gatilhos (a conta devolve um
  numero absurdo, sem erro) e vem em UTC.
inbox.id, inbox.name, inbox.channel_type (o TIPO do canal: Channel::Waha, Channel::Whatsapp,
  Channel::Api...; NOVO 17/09/2026 — usado pela condicao "Tipo de caixa")
conversation.label (SINGULAR — etiquetas da conversa em texto separado por virgula).
  {{conversation.labels}} NAO EXISTE: some do texto sem erro nenhum.
agent.* = o RESPONSAVEL da conversa: agent.name, agent.first_name, agent.last_name,
  agent.id (USE ESTE pro id do responsavel — conversation.agent_id resolvia VAZIO ate 29/07, quando
  virou apelido de agent.id; escreva a forma canonica), agent.email (email NOVO 23/07)
ai_agent.name, ai_agent.id = o AGENTE DE IA atribuido a conversa (reflete ATRIBUICAO, nao "vai responder
  agora"; vazio sem IA). Prefixo proprio de proposito: agent.* e o atendente HUMANO.
contact.id, contact.identifier, contact.first_name, contact.last_name, contact.label (etiquetas do
  contato, virgula), conversation.team.name (nome da equipe; conversation.team e apelido).
last_response = ultima resposta do cliente; last_agent_response = ultima mensagem PUBLICA nossa (nota
  interna NAO conta desde 20/08).
Filtro Liquid: {{conversation.id}}, .status e .team_id respondem o MESMO com e sem filtro (|) desde
  20/08 — antes um filtro em qualquer variavel do texto trocava o protocolo pelo id interno do banco.
inbox.id, inbox.name (antes resolviam vazio fora do Enviar Mensagem — corrigido 23/07)
account.name, account.id (id NOVO 23/07), account.custom_attribute.X (inclui variaveis de conta e
  segredos — NAO existe env.X), {{var_criada_no_set_variable}}, {{ai_intent}}, {{api_response_var}}
trigger.* (variaveis do GATILHO que iniciou o flow — no autocomplete de TODO bloco):
  trigger.type = codigo do EVENTO que disparou, NAO a chave do item do Inicio. Valores reais:
    message_created (gatilho message_received), message_sent, conversation_created, conversation_opened
    (gatilho conversation_reopened), conversation_resolved, label_added, label_removed, team_changed,
    assignee_changed, sla_missed, kanban_item_created/card_created, kanban_item_stage_changed/card_moved,
    card_status_changed (card_won/card_lost/card_opened/card_snoozed — olhe trigger.kanban.status:
    won/lost/open/snoozed; rotulo "Situacao do card mudou" desde 11/10/2026), conversation_
    attributes_changed, card_attributes_changed, contact_attribute_changed, group_participant_joined/left,
    webhook_received, date_trigger, manual (sidebar), kanban_manual (botao do card), campaign (Campanha de
    Fluxo), page_track, card_open_in_stage/card_open_in_funnel (type = a propria chave do gatilho de prazo), activated_by_flow (fluxo chamou fluxo), lead_form (os 3 gatilhos de formulario —
    trigger.kind diz completed/milestone/abandoned), booking_created/booking_cancelled/booking_rescheduled/
    booking_completed, whatsapp_form_answered. Compare SEMPRE com esses codigos numa condicao.
  trigger.name (rotulo legivel, pra escrever pro cliente), trigger.activated_at (ISO) — desde 20/08
    preenchidas em TODOS os caminhos de disparo (antes so no de evento de conversa).
  trigger.data = o contexto inteiro em JSON (menos type/name/activated_at) — util em node api/ai.
  trigger.message.id/content/type/created_at (msg que iniciou), trigger.conversation.id/status/channel/
    inbox_id/inbox_name/created_at, trigger.contact.id/name/phone, trigger.kanban_item_id, trigger.funnel_id,
    trigger.attribute.name/previous_value/current_value/changed_at (gatilhos de atributo),
    trigger.ad.id/name/creative_id/creative_name/adset_id/adset_name/campaign_id/campaign_name/source/
    headline/description/cta/url (anuncio CTWA que abriu a conversa; so quando ha anuncio),
    trigger.user_name (quem acionou manual/botao do card), trigger.campaign_id/campaign_title (campanha),
    trigger.event_name/page_url (site), trigger.source_flow_id/source_flow_name (fluxo que chamou),
    trigger.lead_form_id/response_id/kind (formulario), trigger.kind/booking_id/event_type_id (agendamento).
  Cada uma so tem valor quando o gatilho fornece — fora disso resolve vazio.
  FATOS do gatilho viraram variaveis (08/09/2026, no ar desde 10/09): {{trigger.<bloco>.<campo>}}, so
    quando o Inicio tem o gatilho que os preenche — card_created/card_moved/card_won/card_lost/
    card_opened/card_snoozed/card_open_in_stage/card_open_in_funnel/card_attribute_changed: trigger.kanban.title, trigger.kanban.funnel_name, trigger.kanban.stage_name,
    trigger.kanban.stage (codigo da etapa); card_moved: trigger.kanban.previous_stage_name/previous_stage;
    card_won/card_lost/card_opened/card_snoozed: trigger.kanban.status (won/lost/open/snoozed);
    card_opened: trigger.kanban.previous_status (snoozed = voltou do adiamento; won/lost = reabriram); label_added/label_removed: trigger.label.name;
    assignee_changed: trigger.assignee.name (vazio = responsavel removido); team_changed: trigger.team.name;
    sla_missed: trigger.sla.policy_name/type (frt/nrt/rt); group_participant_joined/left:
    trigger.group.name/id, trigger.participant.phone/name (16/09 — QUEM entrou/saiu, telefone com +;
    nome so se a pessoa ja e contato; evento com varias pessoas = a 1a); whatsapp_form_answered (17/10):
    trigger.form.name, trigger.form.id e trigger.form.f_<n> = a resposta de cada pergunta ja em texto (opcao pelo
    nome, data DD/MM/AAAA, Sim/Nao, "N arquivos: nomes"; codigos em whatsapp_forms_list com with_questions=true). Resolvem mas ficam FORA do seletor (produtor unico): trigger.attribute.name/
    current_value, trigger.form.name/milestone, trigger.payment.gateway/event/product/offer/method/status/
    amount, trigger.eclinica.event/unit/date/time/compromisso/idagenda, trigger.lead.form/page/ad/adset/
    campaign/platform, trigger.dtmf.key/campaign, trigger.reminder.date/time/compromisso/unit/days_before.
    O bloco do card chama-se kanban, NUNCA card. Ficam FORA de trigger.data; sessoes anteriores a 22/08
    nao tem fatos gravados (saem vazias). As respostas do lead do Meta NAO viram variavel.
DESDE 23/07 essas variaveis padrao funcionam em TODOS os nodes (Chamada API, Condicoes, IA, Definir
  Variavel) — antes so no Enviar Mensagem. Campo vazio resolve pra string vazia (nunca trava o flow).
REGRA-MAE: variavel FORA da lista acima SOME do texto, sem erro em lugar nenhum — nao quebra o save,
  nao quebra a execucao, nao aparece no historico do node. So o buraco no texto denuncia. Por isso
  escreva exatamente as chaves desta lista e nunca invente plural/sinonimo. Em caixa WhatsApp
  OFICIAL o preco e maior: parametro de template que chega vazio faz a META RECUSAR o envio
  (#132000) e o cliente NAO RECEBE NADA — foi assim que um aviso de medicacao deixou de ser
  entregue (conta 56, 29/07, {{conversation.assignee.name}} resolvendo vazio).

═══ ANTI-LOOP ═══
Cadeias automacao<->flow tem profundidade maxima 5 hand-offs (MAX_CHAIN_DEPTH). No 5o a cadeia e
cortada em silencio. "Flow nao disparou" no fim de cadeia longa = essa protecao.

═══ EDGES ═══
[{ "id", "source", "target", "sourceHandle", "type":"deletable", "animated":true }]
sourceHandle OBRIGATORIO casar com handle exposto pelo node source.

═══ ERROS COMUNS ═══
1. action items[].config (nao params)
2. send_message messageItems (nao items)
3. wait_response validation='options' roteia por handle 'option_X' — NAO use condition depois
4. condition usa 'cond_0'/'cond_1' (INDICE) + 'default' — NUNCA o id da condicao ('c1' QUEBRA)
5. inbox_ids no MCP vai no nivel raiz; no PUT bruto vai em {flow:{inbox_ids:[]}}
6. send_message com buttons gera 'button_{value}' (value do botao, nao titulo)
7. condition.field/mensagens aceitam liquid: '{{conversation.team_id}}', '{{contact.custom_attribute.plano}}',
   '{{contact.cpf}}' (cadastral curto), '{{var_nome}}' — NUNCA '{{contact.attributes.X}}'
8. saveTo 'attribute'/'contact_attribute' nao existem — use 'contact_attr'/'conversation_attr'
9. ai_tool via flow_tools_create (flows_create rejeita/cria do tipo errado); no end obrigatorio
10. node sem position empilha tudo em (0,0) — sempre informe e nunca repita (x,y)
11. condition: field SEM '{{}}' compara texto literal (nunca casa) E regra sem valueType:'variable'
12. NOTA (type:'note'): o texto vai em data.title + data.body — 'content'/'label'/'text' NAO
    renderizam (nota aparece EM BRANCO na tela). Nunca crie nota sem body preenchido.
13. ESPACAMENTO: colunas de nodes a >=320px no eixo x (ex.: 50, 370, 690, 1010...) e irmaos/ramos a
    >=180px no eixo y — nodes colados escondem as linhas de conexao. Sticky notes ficam AO LADO ou
    ACIMA do trecho comentado (ex.: y do node - 240), NUNCA sobre nodes ou sobre as linhas.
    fica INVISIVEL no editor (salvar pela tela perde a regra) — ver secao condition acima
12. Atribuir equipe/agente DINAMICO: NAO use node api chamando a propria plataforma
    (/conversations/{id}/assignments com token). Use a acao nativa: action item
    { key:'assign_team', config:{ team_id:'{{minha_var}}', team_id_mode:'variable' } }
    (idem assign_agent/agent_id). O servidor valida o template na gravacao; id que nao
    resolve numa equipe/agente real da conta gera erro VISIVEL no historico do node.
    Recomendado: node condition antes ({{minha_var}} is_number) roteando falha pro fallback.
13. Assistente de Formulas no editor (2026-07-10): quem edita pela tela tem preview ao vivo
    (inclusive com contato real), avisos ao digitar e 'Gerar com IA' nos campos de formula —
    ao entregar um flow com Liquid, sugira ao usuario validar as formulas la.
14. ai: a chave de contexto e aiContextMessages (nao contextMessages); em generate, sem aiAssistantId o bloco
    sai por "error" (nao fica verde); intent/sentiment/extract dispensam assistente desde 10/11. Nome de variavel iniciado por "_" e ignorado em set_variable/saveVariable e
    cai no padrao em apiResponseVar/aiResponseVar.
15. send_message: item delay usa duration_seconds (a tela nao le "seconds"). Em caixa oficial ligue
    "window_closed" num bloco com template — sem o fio, janela fechada vira erro.
16. Fio com rotulo so e seguido por quem casa o rotulo (20/08): ligue TODA saida possivel (button_X,
    option_X, cond_N, timeout, partial). Espera com timeout sem fio ENCERRA o fluxo ao estourar.
17. update_group: create/add_participants tem saida "partial" — ligue-a (ou aceite que cai no "success")
    e leia {{grupo.not_added}}; convite automatico exige groupInviteMessage.
18. Gatilhos de agendamento (booking_*): booking_event_type_ids e agent_ids sao arrays de STRING, vazio =
    todos; create_conversation nasce false (so dispara pra quem JA tem conversa numa caixa do flow). Nao
    e e-Clinica. Compare trigger.type com "booking_created" etc.

═══ EXEMPLO MINIMO — Menu 3 opcoes ═══
{
  "nodes": [
    {"id":"s1","type":"start","position":{"x":50,"y":200},"data":{"label":"Inicio"}},
    {"id":"m1","type":"send_message","position":{"x":300,"y":200},"data":{
      "label":"Menu",
      "messageItems":[{"id":"t1","type":"text","content":"Digite:\\n1 - Vendas\\n2 - Suporte\\n3 - Financeiro"}]
    }},
    {"id":"w1","type":"wait_response","position":{"x":600,"y":200},"data":{
      "label":"Aguarda","waitTime":60,"waitUnit":"minutes",
      "validation":"options","acceptedOptions":["1","2","3"],
      "invalidMessage":"Digite 1, 2 ou 3.","maxRetries":3,
      "saveTo":"variable","saveVariable":"menu"
    }},
    {"id":"a1","type":"action","position":{"x":900,"y":50},"data":{
      "label":"Vendas","items":[{"key":"assign_team","config":{"team_id":24}}]
    }},
    {"id":"a2","type":"action","position":{"x":900,"y":200},"data":{
      "label":"Suporte","items":[{"key":"assign_team","config":{"team_id":23}}]
    }},
    {"id":"a3","type":"action","position":{"x":900,"y":350},"data":{
      "label":"Financeiro","items":[{"key":"assign_team","config":{"team_id":25}}]
    }}
  ],
  "edges":[
    {"id":"e1","source":"s1","target":"m1","sourceHandle":"success","type":"deletable","animated":true},
    {"id":"e2","source":"m1","target":"w1","sourceHandle":"success","type":"deletable","animated":true},
    {"id":"e3","source":"w1","sourceHandle":"option_1","target":"a1","type":"deletable","animated":true},
    {"id":"e4","source":"w1","sourceHandle":"option_2","target":"a2","type":"deletable","animated":true},
    {"id":"e5","source":"w1","sourceHandle":"option_3","target":"a3","type":"deletable","animated":true}
  ]
}`;

  server.tool(
    'lionchat_flows_schema_reference',
    'Returns the full Flow Builder schema reference: node types, action keys, source handles, edge format, common pitfalls and a minimal working example. CALL THIS BEFORE building or editing a flow_data via lionchat_flows_create or lionchat_flows_update.',
    {},
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    async () => {
      return {
        content: [{ type: 'text' as const, text: reference }],
      };
    }
  );
}

// AIDEV-NOTE: Main entry point — reads endpoints.json, filters, and registers all tools + meta tools
export function registerTools(
  server: McpServer,
  config: Config,
  client: LionChatClient
): number {
  // AIDEV-NOTE: Resolve endpoints.json relative to compiled dist/ directory (one level up)
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const endpointsPath = resolve(__dirname, '..', 'endpoints.json');
  let endpoints: EndpointDef[];
  try {
    endpoints = JSON.parse(readFileSync(endpointsPath, 'utf-8'));
  } catch (err) {
    throw new Error(
      `Failed to load endpoints.json from ${endpointsPath}. ` +
      `Reinstall with: npm install @lionchat/mcp-server\n` +
      `Original error: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  let filtered = endpoints;

  // AIDEV-NOTE: Filter by category slugs if configured via --categories or env var
  if (config.categories) {
    const allowedSlugs = new Set(config.categories.map(slugify));
    filtered = endpoints.filter((e) => allowedSlugs.has(slugify(e.category)));
  }

  // AIDEV-NOTE: Exclude public API endpoints unless explicitly opted in
  if (!config.includePublicApi) {
    filtered = filtered.filter((e) => !e.id.startsWith('lionchat_public_'));
  }

  // AIDEV-NOTE: Register each filtered endpoint as an MCP tool
  for (const endpoint of filtered) {
    registerSingleTool(server, config, client, endpoint);
  }

  // AIDEV-NOTE: Always register meta tools regardless of category filters
  registerPingTool(server, config, client);
  registerListCategoriesTool(server, endpoints);
  registerFlowsSchemaReferenceTool(server);

  return filtered.length + 3; // +3 for ping, list_categories, flows_schema_reference
}
