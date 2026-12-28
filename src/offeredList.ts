// AIDEV-NOTE: [lista-grande 27/12/2026] Sistema de verdade oferece muita coisa: o Sentry, 86 ferramentas (271 mil letras). O corte comum
// deixava 17, e as outras não existiam para a IA. Lista que não cabe vira resumo de TODAS, sem os campos nem o `digest` (sem ele não se
// aprova às cegas); com `names` vêm as escolhidas inteiras, e o que não couber volta em `left_out` (o corte comum mandaria "paginar", que
// aqui não existe). O filtro é só do conector: o LionChat não recebe `names`.
// PORTADO byte-idêntico: lionchat-mcp/src/offeredList.ts <-> lionchat-mcp-remote/src/mcp/tools/offeredList.ts.

export const OFFERED_TOOL = 'lionchat_captain_mcp_servers_offered';
const SUMMARY_LENGTH = 200;
/** Espaço guardado para o aviso e os nomes que ficaram de fora. */
const LEFT_OUT_ROOM = 8_000;

type OfferedItem = Record<string, unknown>;

function summarize(item: OfferedItem): OfferedItem {
  const { schema: _schema, digest: _digest, approved_description: _approved, ...rest } = item;
  const description = String(rest['description'] ?? '');
  const short = description.length > SUMMARY_LENGTH ? `${description.slice(0, SUMMARY_LENGTH)}…` : description;
  return { ...rest, description: short };
}

/** As que cabem inteiras, na ordem em que vieram. A primeira vai sempre. */
function fitting(items: OfferedItem[], room: number): OfferedItem[] {
  let used = 0;
  const end = items.findIndex((item, index) => {
    used += JSON.stringify({ payload: [item] }, null, 2).length;
    return index > 0 && used > room;
  });
  return end < 0 ? items : items.slice(0, end);
}

export function shapeOffered(data: unknown, names: unknown, limit: number): unknown {
  const payload = (data as { payload?: unknown } | null)?.payload;
  if (!Array.isArray(payload)) return data;

  const items = payload as OfferedItem[];
  if (Array.isArray(names) && names.length > 0) {
    const found = items.filter((item) => names.includes(item['name']));
    const missing = names.filter((name) => !found.some((item) => item['name'] === name));
    const chosen = fitting(found, limit - LEFT_OUT_ROOM);
    const leftOut = found.slice(chosen.length).map((item) => item['name']);
    return {
      ...(leftOut.length > 0 && {
        note: `Couberam ${chosen.length} de ${found.length}. Para as outras, chame de novo com os nomes de left_out em names.`,
        left_out: leftOut,
      }),
      payload: chosen,
      ...(missing.length > 0 && { not_found: missing }),
    };
  }
  if (JSON.stringify(data, null, 2).length <= limit) return data;

  return {
    note:
      `Resumo das ${items.length}: inteiras não cabem na resposta. Escolha as que interessam e chame de novo com ` +
      'names: ["nome1", "nome2"] para ver os campos e o digest, que a aprovação pede.',
    payload: items.map(summarize),
  };
}
