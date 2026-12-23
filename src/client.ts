// AIDEV-NOTE: HTTP client for LionChat API
// Uses native fetch (Node 18+), zero external dependencies
// Handles auth, retry (429/5xx/network), timeout, and response normalization

import { Config } from './config.js';

// AIDEV-NOTE: Request options passed to client.request()
export interface RequestOptions {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}

// AIDEV-NOTE: Normalized pagination format returned by the client
export interface PaginatedResponse {
  data: unknown[];
  // AIDEV-NOTE: [ligar-com-ia-agente-errado 30/10] o meta do servidor viaja junto — antes era descartado e sumiam
  // dados que nao sao paginacao (meta.dial_inboxes dos agentes de ligacao; etiquetas/contato das mensagens).
  meta?: Record<string, unknown>;
  pagination?: {
    current_page: number;
    total_pages: number;
    total_count: number;
    has_more: boolean;
  };
}

// AIDEV-NOTE: Custom error class with HTTP status for callers to inspect
export class LionChatApiError extends Error {
  public readonly status: number;
  public readonly responseBody: unknown;

  constructor(message: string, status: number, responseBody?: unknown) {
    super(message);
    this.name = 'LionChatApiError';
    this.status = status;
    this.responseBody = responseBody;
  }
}

const TIMEOUT_MS = 30_000;
const MAX_RETRIES_429 = 3;
const MAX_RETRIES_5XX = 1;
const MAX_RETRIES_NETWORK = 1;

// AIDEV-NOTE: [limite-de-peso 26/11] Segundos de espera quando o 429 e a recusa por PESO; null nos outros 429.
function apiWeightRefusal(body: unknown): number | null {
  if (!body || typeof body !== 'object') return null;
  const data = body as Record<string, unknown>;
  if (data.reason !== 'api_weight') return null;
  const seconds = Number(data.retry_after);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(Math.ceil(seconds), 600) : 60;
}

// AIDEV-NOTE: Actionable error messages per HTTP status
function getErrorMessage(status: number, body: unknown): string {
  switch (status) {
    case 401:
      // AIDEV-NOTE: [cargo-acessar-menus 02/10] O LionChat responde 401 com este texto quando o TOKEN e valido mas a
      // pessoa nao pode fazer a acao (Pundit) — inclusive menu escondido pelo cargo ("Acessar menu X" desmarcado).
      // Traduzir isso como "token invalido" fazia a IA mandar renovar credenciais que estavam certas.
      if (isPermissionRefusal(body)) {
        return 'Permission denied: your role does not allow this action (an administrator may have hidden this menu ' +
          'in the custom role). The token is valid — do not ask the user to renew it.';
      }
      if (isInvalidMemberIds(body)) {
        return 'Invalid user id: at least one id in user_ids or supervisor_ids does not belong to this account, and ' +
          'nothing was changed. The token is valid — fix the list and do not ask the user to renew it.';
      }
      return 'Authentication failed. Check your token at Login > Profile Settings';
    case 403:
      return 'Permission denied. Your token may not have access to this resource';
    case 404:
      return 'Resource not found. Check the ID and account_id';
    case 422: {
      const details = extractValidationDetails(body);
      return `Validation error: ${details}`;
    }
    case 429: {
      // AIDEV-NOTE: [limite-de-peso 26/11] 429 com reason api_weight = a pessoa (chave + login somados) leu dados
      // demais em leituras pesadas. A IA precisa do MOTIVO e do PRAZO; "Rate limited" sozinho fazia ela insistir.
      const weight = apiWeightRefusal(body);
      if (weight) {
        const minutes = Math.max(1, Math.ceil(weight / 60));
        return `Read limit reached (reason: api_weight): this person read too much data in heavy reads (lists, ` +
          `searches, filters, reports). Wait about ${minutes} min (retry_after: ${weight}s) before any list/search ` +
          `call and do NOT retry sooner. Sending messages and writes still work. To read many conversations use ` +
          `the file export (lionchat_conversation_exports_create) instead of paging the list.`;
      }
      return 'Rate limited. Wait and retry';
    }
    default:
      if (status >= 500) {
        const refusal = extractProviderRefusal(body);
        if (refusal) return refusal;
        return 'LionChat server error. Try again later';
      }
      return `HTTP error ${status}`;
  }
}

// AIDEV-NOTE: [cargo-acessar-menus 02/10] Recusa de PERMISSAO (Pundit) chega como 401 com este texto exato; o 401
// de token invalido/expirado vem com outro corpo. Comparacao pelo texto do servidor, sem adivinhar.
const PERMISSION_REFUSAL_TEXT = 'You are not authorized to do this action';

function isPermissionRefusal(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const obj = body as Record<string, unknown>;
  return obj.error === PERMISSION_REFUSAL_TEXT || obj.message === PERMISSION_REFUSAL_TEXT;
}

// AIDEV-NOTE: [protecao-contra-excesso 04/11] as 4 rotas que gravam membro de time respondem 401 com este texto quando a
// lista traz id de fora da conta. O token esta certo: como "token invalido", a IA pedia credencial nova sem precisar.
const INVALID_MEMBER_IDS_TEXT = 'IDs de usuario invalidos';

function isInvalidMemberIds(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  return (body as Record<string, unknown>).error === INVALID_MEMBER_IDS_TEXT;
}

// AIDEV-NOTE: [meta-integracao-por-caixa 23/12] Os testes de pixel respondem 502 com {ok: false, response: {error}} quando a
// META recusa. Como "server error, try again later" a IA repetia o teste sem saber o motivo (token de outro pixel, vencido).
function extractProviderRefusal(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const obj = body as Record<string, unknown>;
  if (obj.ok !== false || !obj.response) return null;
  return `The external provider (Meta) refused the request. This is not a LionChat outage; fix the cause before retrying. ` +
    `Details: ${JSON.stringify(obj).slice(0, 1500)}`;
}

// AIDEV-NOTE: Extract validation details from 422 response body
function extractValidationDetails(body: unknown): string {
  if (body && typeof body === 'object') {
    const obj = body as Record<string, unknown>;
    // Chatwoot returns errors in various formats
    if (obj.message && typeof obj.message === 'string') {
      return obj.message;
    }
    if (obj.error && typeof obj.error === 'string') {
      return obj.error;
    }
    if (obj.errors && Array.isArray(obj.errors)) {
      return obj.errors.join(', ');
    }
    if (obj.errors && typeof obj.errors === 'object') {
      return JSON.stringify(obj.errors);
    }
  }
  return JSON.stringify(body);
}

// AIDEV-NOTE: Check if an error is a network/timeout error worth retrying
function isNetworkError(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    return (
      msg.includes('econnrefused') ||
      msg.includes('econnreset') ||
      msg.includes('etimedout') ||
      msg.includes('fetch failed') ||
      msg.includes('abort') ||
      err.name === 'AbortError'
    );
  }
  return false;
}

// AIDEV-NOTE: Sleep utility for retry backoff
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// AIDEV-NOTE: Normalize LionChat API responses to a consistent format
// - Array with meta/payload pagination -> PaginatedResponse
// - Plain array -> { data: [...] }
// - Single object -> returned as-is
// AIDEV-NOTE: [ligar-com-ia-agente-errado 30/10] so e paginacao se o meta trouxer ALGUM dado de paginacao. Sem
// nenhum (agentes de ligacao: so dial_inboxes; mensagens: etiquetas/contato, paginam por before_id), dizer
// "tem mais pagina" manda a IA atras de uma pagina 2 que nao existe. Lista sem total MAS com pagina continua
// "ate esvaziar" (fix 18/07). Mesma lista no remoto (runner.ts#attachPagination).
const PAGINATION_KEYS = ['all_count', 'count', 'total_count', 'total', 'current_page', 'page', 'per', 'total_pages'];
// Numero OU texto so de digitos: artigos mandam current_page como texto ("2") quando a pagina vem na URL.
function hasPaginationKey(meta: Record<string, unknown>): boolean {
  return PAGINATION_KEYS.some((key) => {
    const value = meta[key];
    return typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value));
  });
}

function normalizeResponse(body: unknown): unknown {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const obj = body as Record<string, unknown>;

    // AIDEV-NOTE: Chatwoot pagination format: { payload: [...], meta: { count|all_count, current_page } }
    if (Array.isArray(obj.payload) && obj.meta && typeof obj.meta === 'object') {
      const meta = obj.meta as Record<string, unknown>;
      if (!hasPaginationKey(meta)) {
        return { data: obj.payload, meta } satisfies PaginatedResponse;
      }
      // AIDEV-NOTE: [fix paginacao 18/07] Chave do total VARIA por endpoint no Chatwoot:
      // conversas=all_count, contatos=count, busca de mensagens/kanban items/anexos=total_count.
      // Ler so all_count zerava total_count/has_more nos demais (a IA parava cedo e entregava
      // relatorio INCOMPLETO). Aceitar os tres, na ordem.
      const allCount =
        typeof meta.all_count === 'number'
          ? meta.all_count
          : typeof meta.count === 'number'
            ? meta.count
            : typeof meta.total_count === 'number'
              ? meta.total_count
              : 0;
      const currentPage =
        typeof meta.current_page === 'number' ? meta.current_page : 1;

      // AIDEV-NOTE: [fix paginacao 18/07] page-size VARIA por endpoint (contatos=15, conversas=25),
      // entao perPage fixo=25 calculava total_pages errado pra contatos (parava cedo). has_more vem
      // do CUMULATIVO (currentPage * itens desta pagina): numa pagina cheia isso e exato e NUNCA
      // sub-reporta (se ha proxima, a atual veio cheia); numa ultima pagina parcial pode super-reportar
      // (1 fetch vazio extra, inofensivo — NUNCA perde dado). allCount ausente = pagina ate esvaziar.
      const payloadLength = (obj.payload as unknown[]).length;
      const hasMore =
        payloadLength > 0 &&
        (allCount === 0 || currentPage * payloadLength < allCount);
      const totalPages =
        allCount > 0 && payloadLength > 0
          ? Math.ceil(allCount / payloadLength)
          : hasMore
            ? currentPage + 1
            : currentPage;

      return {
        data: obj.payload,
        meta,
        pagination: {
          current_page: currentPage,
          total_pages: totalPages,
          total_count: allCount,
          has_more: hasMore,
        },
      } satisfies PaginatedResponse;
    }

    // AIDEV-NOTE: Some endpoints return { data: [...], meta: {...} } format
    if (Array.isArray(obj.data) && obj.meta && typeof obj.meta === 'object') {
      const meta = obj.meta as Record<string, unknown>;
      if (!hasPaginationKey(meta)) {
        return { data: obj.data, meta } satisfies PaginatedResponse;
      }
      // AIDEV-NOTE: [fix paginacao 18/07] Chamadas VoIP/LionCalls, WhatsApp calls e logs de evento
      // (ga4/google_ads/meta_capi) usam meta.total e meta.page (nao total_count/current_page) —
      // sem estes fallbacks o has_more vinha SEMPRE false e o relatorio parava na 1a pagina.
      const totalCount =
        typeof meta.total_count === 'number'
          ? meta.total_count
          : typeof meta.all_count === 'number'
            ? meta.all_count
            : typeof meta.total === 'number'
              ? meta.total
              : (obj.data as unknown[]).length;
      const currentPage =
        typeof meta.current_page === 'number'
          ? meta.current_page
          : typeof meta.page === 'number'
            ? meta.page
            : 1;
      // AIDEV-NOTE: [fix paginacao 18/07] usa meta.per (voip/whatsapp calls trazem) como page-size
      // exato; sem ele cai no tamanho da pagina atual (super-reporta 1-2 fetch vazios na ultima —
      // seguro, nunca sub-reporta).
      const pageSize =
        typeof meta.per === 'number' && meta.per > 0
          ? meta.per
          : Math.max((obj.data as unknown[]).length, 1);
      const totalPages =
        typeof meta.total_pages === 'number'
          ? meta.total_pages
          : Math.ceil(totalCount / pageSize);

      return {
        data: obj.data,
        meta,
        pagination: {
          current_page: currentPage,
          total_pages: totalPages,
          total_count: totalCount,
          has_more: currentPage < totalPages,
        },
      } satisfies PaginatedResponse;
    }

    // AIDEV-NOTE: [fix paginacao 18/07] Endpoints que aninham em data: { data: { meta, payload:[] } }
    // (conversas list, notificacoes, comunicados) — nenhum ramo acima casa (payload nao e top-level;
    // obj.data e OBJETO, nao array). Normaliza com o mesmo fallback de count (all_count/count/total_count).
    if (obj.data && typeof obj.data === 'object' && !Array.isArray(obj.data)) {
      const inner = obj.data as Record<string, unknown>;
      if (
        Array.isArray(inner.payload) &&
        inner.meta &&
        typeof inner.meta === 'object'
      ) {
        const meta = inner.meta as Record<string, unknown>;
        if (!hasPaginationKey(meta)) {
          return { data: inner.payload, meta } satisfies PaginatedResponse;
        }
        const allCount =
          typeof meta.all_count === 'number'
            ? meta.all_count
            : typeof meta.count === 'number'
              ? meta.count
              : typeof meta.total_count === 'number'
                ? meta.total_count
                : 0;
        const currentPage =
          typeof meta.current_page === 'number' ? meta.current_page : 1;
        const payloadLength = (inner.payload as unknown[]).length;
        const hasMore =
          payloadLength > 0 &&
          (allCount === 0 || currentPage * payloadLength < allCount);
        const totalPages =
          allCount > 0 && payloadLength > 0
            ? Math.ceil(allCount / payloadLength)
            : hasMore
              ? currentPage + 1
              : currentPage;
        return {
          data: inner.payload,
          meta,
          pagination: {
            current_page: currentPage,
            total_pages: totalPages,
            total_count: allCount,
            has_more: hasMore,
          },
        } satisfies PaginatedResponse;
      }
    }

    // AIDEV-NOTE: Single object response — return as-is
    return body;
  }

  // AIDEV-NOTE: Flat array response — wrap in { data: [...] }
  if (Array.isArray(body)) {
    return { data: body };
  }

  return body;
}

export class LionChatClient {
  private config: Config;

  constructor(config: Config) {
    this.config = config;
  }

  // AIDEV-NOTE: Main request method with auth, timeout, retry, and normalization
  async request(options: RequestOptions): Promise<unknown> {
    const { method, path, body } = options;

    // AIDEV-NOTE: Build full URL (query params already embedded in path by tools.ts)
    const url = this.buildUrl(path);

    // AIDEV-NOTE: Build headers — api_access_token + User-Agent on all requests.
    // User-Agent permite o Rails detectar a origem em AccessTokenAuthHelper#detect_mcp_audit_source
    // e anotar o audit log via Current.audit_source.
    const headers: Record<string, string> = {
      api_access_token: this.config.apiToken,
      'User-Agent': `@lionchat/mcp-server/${this.config.version}`,
    };

    const hasBody = body && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(method.toUpperCase());
    if (hasBody) {
      headers['Content-Type'] = 'application/json';
    }

    const fetchOptions: RequestInit = {
      method: method.toUpperCase(),
      headers,
    };

    if (hasBody) {
      fetchOptions.body = JSON.stringify(body);
    }

    // AIDEV-NOTE: Execute with retry logic
    return this.executeWithRetry(url, fetchOptions);
  }

  // AIDEV-NOTE: Build URL from base + path (query params already in path string)
  private buildUrl(path: string): string {
    const base = this.config.baseUrl.replace(/\/+$/, '');
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    return `${base}${cleanPath}`;
  }

  // AIDEV-NOTE: Retry logic: 429 (exponential backoff, 3x), 5xx (once, 2s), network (once, 2s)
  private async executeWithRetry(
    url: string,
    fetchOptions: RequestInit
  ): Promise<unknown> {
    let lastError: unknown;
    let retries429 = 0;
    let retries5xx = 0;
    let retriesNetwork = 0;

    // AIDEV-NOTE: B1 — só retentamos 5xx/rede em métodos idempotentes. POST não é
    // idempotente: reenviar após timeout/502 (quando o Rails JÁ processou) duplicaria
    // mensagem/contato/conversa. 429 segue retentando p/ todos (é pré-processamento).
    const httpMethod = (fetchOptions.method || 'GET').toUpperCase();
    const isIdempotent = ['GET', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(httpMethod);

    // AIDEV-NOTE: Max possible attempts = 1 initial + 3 (429) + 1 (5xx) + 1 (network)
    // In practice, only one retry category applies per request
    const maxAttempts = 1 + MAX_RETRIES_429 + MAX_RETRIES_5XX + MAX_RETRIES_NETWORK;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        // AIDEV-NOTE: AbortController for 30s timeout
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS);

        let response: Response;
        try {
          response = await fetch(url, {
            ...fetchOptions,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeoutId);
        }

        // AIDEV-NOTE: 204 No Content / empty body (e.g. DELETE endpoints) — read text
        // once and short-circuit BEFORE parsing so an empty body never throws
        // "Unexpected end of JSON input". The operation succeeded; return clean success.
        const rawText = await response.text();
        const isEmptyBody = response.status === 204 || rawText.trim() === '';
        if (isEmptyBody && response.ok) {
          return { success: true, status: response.status };
        }

        // AIDEV-NOTE: Parse response body.
        // B9 — corpo vazio com status de erro: não tenta parsear (JSON.parse('') jogaria
        // "Unexpected end of JSON input"); deixa responseBody undefined p/ getErrorMessage.
        // B4 — sempre parseia em try/catch (mesmo com content-type application/json): um
        // corpo malformado (proxy/CDN/502 parcial) cai no fallback de texto em vez de
        // jogar SyntaxError cru no LLM.
        let responseBody: unknown;
        if (isEmptyBody) {
          responseBody = undefined;
        } else {
          try {
            responseBody = JSON.parse(rawText);
          } catch {
            responseBody = rawText;
          }
        }

        // AIDEV-NOTE: Success — normalize and return
        if (response.ok) {
          return normalizeResponse(responseBody);
        }

        // AIDEV-NOTE: 429 — exponential backoff with Retry-After header support
        // AIDEV-NOTE: [limite-de-peso 26/11] A recusa por peso NUNCA e repetida aqui: o prazo chega a 600 s e dormir
        // o Retry-After inteiro 3 vezes prendia a ferramenta por ate ~30 min sem dizer o motivo a IA.
        if (response.status === 429 && apiWeightRefusal(responseBody) === null && retries429 < MAX_RETRIES_429) {
          retries429++;
          const retryAfter = response.headers.get('Retry-After');
          let delayMs: number;
          if (retryAfter) {
            const seconds = parseInt(retryAfter, 10);
            // AIDEV-NOTE: Retry-After can be seconds (integer) or HTTP-date. parseInt on
            // a date string returns NaN, so fall back to exponential backoff.
            delayMs = Number.isNaN(seconds) ? 1000 * Math.pow(2, retries429 - 1) : seconds * 1000;
          } else {
            delayMs = 1000 * Math.pow(2, retries429 - 1); // 1s, 2s, 4s
          }
          await sleep(delayMs);
          continue;
        }

        // AIDEV-NOTE: 5xx — retry once after 2s (apenas métodos idempotentes; ver B1)
        if (response.status >= 500 && isIdempotent && retries5xx < MAX_RETRIES_5XX) {
          retries5xx++;
          await sleep(2000);
          continue;
        }

        // AIDEV-NOTE: Non-retryable error — throw with actionable message
        const message = getErrorMessage(response.status, responseBody);
        throw new LionChatApiError(message, response.status, responseBody);
      } catch (err) {
        // AIDEV-NOTE: Re-throw our own errors (already handled above)
        if (err instanceof LionChatApiError) {
          throw err;
        }

        // AIDEV-NOTE: Network/timeout errors — retry once after 2s (apenas idempotentes; ver B1)
        if (isNetworkError(err) && isIdempotent && retriesNetwork < MAX_RETRIES_NETWORK) {
          retriesNetwork++;
          lastError = err;
          await sleep(2000);
          continue;
        }

        // AIDEV-NOTE: Unrecoverable network error
        if (isNetworkError(err)) {
          throw new LionChatApiError(
            `Network error: Could not connect to ${this.config.baseUrl}. Check your base URL and network connection.`,
            0,
            undefined
          );
        }

        // AIDEV-NOTE: Unexpected error — rethrow
        throw err;
      }
    }

    // AIDEV-NOTE: Should not reach here, but safety fallback
    throw lastError ?? new Error('Request failed after all retries');
  }
}
