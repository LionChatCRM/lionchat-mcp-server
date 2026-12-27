// AIDEV-SECURITY: [conector-configura 27/12/2026] Conferência das ferramentas marcadas com `strict_params` no catálogo: só passa
// campo declarado, com os obrigatórios presentes e no tipo certo. Existe porque a chave do sistema do cliente NUNCA pode passar pelo
// conector (decisão do dono, 27/12) e porque cada conector erra para um lado: o remoto repassa ao LionChat o campo que não conhece
// e só anuncia `required`; no NPM a biblioteca apaga o campo calada, e a pessoa acharia que a chave foi salva.
// A recusa cita o NOME do campo, nunca o valor. Quem chama confere ANTES de pedir o `confirm`.
// PORTADO byte-idêntico: lionchat-mcp/src/strictParams.ts <-> lionchat-mcp-remote/src/mcp/tools/strictParams.ts.

export interface StrictParamDef {
  name: string;
  type: string;
  required: boolean;
  /** Únicos valores aceitos: do próprio campo ou, num objeto, de cada item de dentro. */
  allowed_values?: readonly string[];
  /** Além da lista, vale este começo seguido do nome de um atributo personalizado (`contact_attribute:codigo_cliente`). */
  allowed_prefix?: string;
  /** Tipo de cada item de uma lista. */
  item_type?: string;
}

// Só muda o TEXTO da recusa (ensina onde a chave vai): todo campo fora da lista já é recusado, com qualquer nome.
const CREDENTIAL_NAME = /credential|token|secret|pass|pwd|senha|chave|key|auth|bearer|jwt|login|header|value|client[-_]?id/i;

const WHERE_THE_KEY_GOES =
  'Chave, token e senha nunca passam por aqui: a pessoa cola na tela do LionChat (sistema que a IA consulta: AI Agente → ' +
  'Ferramentas → Servidores MCP → três pontinhos do cartão → Editar → "Como ele libera o acesso"). Se a chave já foi escrita ' +
  'nesta conversa, peça para a pessoa trocar essa chave no sistema de origem.';

const TYPE_LABEL: Record<string, string> = {
  integer: 'número inteiro',
  number: 'número',
  boolean: 'true ou false, sem aspas',
  object: 'objeto JSON, não texto',
  array: 'lista JSON, não texto',
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function mentionsCredential(name: string, value: unknown, depth = 0): boolean {
  if (CREDENTIAL_NAME.test(name)) return true;
  if (depth > 5 || !value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, inner]) => mentionsCredential(key, inner, depth + 1));
}

// O formato que o LionChat aceita em nome de atributo. Frase com chave dentro não passa (espaço); uma chave sozinha no lugar do nome ainda
// passa daqui, e o LionChat recusa, porque não existe atributo com esse nome.
const ATTRIBUTE_KEY = /^[\p{L}\p{N}_.-]{1,100}$/u;

// A chave também chega DENTRO de um campo aceito: `system_fields: {"api_key": "sk-..."}`, `auth_type: "bearer sk-..."`.
function hasOnlyAllowedValues(value: unknown, allowed: readonly string[], prefix?: string): boolean {
  const values = isPlainObject(value) ? Object.values(value) : [value];
  return values.every(
    (item) =>
      typeof item === 'string' &&
      (allowed.includes(item) || (!!prefix && item.startsWith(prefix) && ATTRIBUTE_KEY.test(item.slice(prefix.length))))
  );
}

function isMissing(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function hasRightType(value: unknown, type: string): boolean {
  switch (type) {
    case 'integer':
      // Alguns aplicativos mandam o número em texto ("12"): vale, porque só anda no caminho ou vira o mesmo número.
      return Number.isInteger(value) || (typeof value === 'string' && /^\d{1,18}$/.test(value));
    case 'number':
      return typeof value === 'number';
    case 'boolean':
      return typeof value === 'boolean';
    case 'object':
      return isPlainObject(value);
    case 'array':
      return Array.isArray(value);
    default:
      return typeof value === 'string';
  }
}

/** Texto da recusa, ou `null` se o pedido pode seguir. `ignored` = campos do próprio conector (account_id, confirm...). */
export function strictParamsRefusal(
  toolName: string,
  input: Record<string, unknown>,
  defs: readonly StrictParamDef[],
  ignored: readonly string[]
): string | null {
  const declared = defs.filter((def) => !ignored.includes(def.name));
  const names = declared.map((def) => def.name);
  const refuse = (reason: string): string => `Nada foi enviado ao LionChat. "${toolName}" ${reason}`;

  // O nome tem de ser EXATO: `system_fields.cpf` viraria um objeto no corpo sem passar pela conferência de tipo.
  const unknown = Object.keys(input).filter((key) => !ignored.includes(key) && !names.includes(key));
  if (unknown.length > 0) {
    const listed = unknown.map((key) => `"${key.slice(0, 60)}"`).join(', ');
    const aboutKey = unknown.some((key) => mentionsCredential(key, input[key])) ? ` ${WHERE_THE_KEY_GOES}` : '';
    return refuse(`não aceita: ${listed}. Campos aceitos: ${names.join(', ')}.${aboutKey}`);
  }

  const accountId = input['account_id'];
  if (!isMissing(accountId) && !hasRightType(accountId, 'integer')) {
    return refuse(`recebeu "account_id" no formato errado: precisa ser ${TYPE_LABEL['integer']}.`);
  }

  for (const def of declared) {
    const value = input[def.name];
    if (isMissing(value)) {
      if (def.required) return refuse(`precisa do campo "${def.name}", que não veio.`);
      continue;
    }
    if (!hasRightType(value, def.type)) {
      return refuse(`recebeu "${def.name}" no formato errado: precisa ser ${TYPE_LABEL[def.type] ?? 'texto'}.`);
    }
    if (def.allowed_values && !hasOnlyAllowedValues(value, def.allowed_values, def.allowed_prefix)) {
      const accepted = [...def.allowed_values, ...(def.allowed_prefix ? [`${def.allowed_prefix}NOME_DO_ATRIBUTO`] : [])];
      return refuse(`em "${def.name}" só aceita estes valores: ${accepted.join(', ')}. ${WHERE_THE_KEY_GOES}`);
    }
    const itemType = def.item_type;
    if (itemType && Array.isArray(value) && !value.every((item) => hasRightType(item, itemType))) {
      return refuse(`recebeu "${def.name}" no formato errado: cada item precisa ser ${TYPE_LABEL[itemType] ?? 'texto'}.`);
    }
  }
  return null;
}
