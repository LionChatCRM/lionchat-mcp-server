// AIDEV-SECURITY: [conector-configura 27/12/2026] A trava dos campos (`strict_params`) no NPM, SEMPRE por um cliente MCP de verdade:
// chamar a função direto passaria mesmo com a trava inerte, porque quem apaga o campo desconhecido é a biblioteca, antes dela.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools } from '../src/tools.js';
import type { LionChatClient } from '../src/client.js';

const SECRET = 'sk-SEGREDO-123';
const CREATE = 'lionchat_captain_mcp_servers_create';
const APPROVE = 'lionchat_captain_mcp_server_tools_approve';
const LINK = 'lionchat_captain_assistant_mcp_tools_update';
const OFFERED = 'lionchat_captain_mcp_servers_offered';
const DESTROY = 'lionchat_captain_mcp_servers_destroy';
const ok = { title: 'ERP', url: 'https://erp.exemplo.com/mcp', auth_type: 'none' };
const approval = { mcp_server_id: 3, name: 'buscar', digest: 'abc', system_fields: { cpf: 'contact_cpf' } };

const calls: Array<{ method: string; path: string; body?: unknown }> = [];
const client = new Client({ name: 'teste', version: '1' });

before(async () => {
  const server = new McpServer({ name: 'lionchat', version: 'teste' });
  const api = { request: async (options: { method: string; path: string; body?: unknown }) => (calls.push(options), { id: 1 }) };
  const config = { apiToken: 't', accountId: '42', baseUrl: 'https://x.test', categories: null, includePublicApi: false, version: 'teste' };
  registerTools(server, config, api as unknown as LionChatClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});
after(() => client.close());

async function call(name: string, args: Record<string, unknown>): Promise<{ refused: boolean; text: string }> {
  calls.length = 0;
  try {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { refused: res.isError === true, text: res.content[0].text };
  } catch (err) {
    return { refused: true, text: (err as Error).message };
  }
}

test('a chave é recusada com aviso, e nunca some calada nem segue adiante', async () => {
  for (const [field, extra] of [
    ['credential', { credential: { token: SECRET } }],
    ['credential.token', { 'credential.token': SECRET }],
    ['mcp_server', { mcp_server: { credential: { token: SECRET } } }],
    ['senha', { senha: SECRET }],
  ] as const) {
    const res = await call(CREATE, { ...ok, ...extra, confirm: true });
    assert.equal(res.refused, true, field);
    assert.ok(res.text.includes(`"${field}"`) && res.text.includes('Servidores MCP'), `${field}: ${res.text}`);
    assert.ok(!res.text.includes(SECRET), field);
    assert.equal(calls.length, 0, field);
  }
});

test('a recusa da chave vem antes do pedido de confirmação', async () => {
  const res = await call(CREATE, { ...ok, credential: { token: SECRET } });
  assert.ok(res.text.includes('"credential"') && !res.text.includes('confirm:true'), res.text);
});

test('obrigatório ausente e tipo errado não chegam ao LionChat', async () => {
  const { system_fields: _semFicha, ...semFicha } = approval;
  for (const [name, args] of [
    [APPROVE, semFicha],
    [APPROVE, { ...approval, system_fields: '{"cpf":"contact_cpf"}' }],
    [APPROVE, { ...approval, system_fields: [] }],
    [APPROVE, { ...approval, declared_read_only: 'true' }],
    [LINK, { assistant_id: 1, tool_ids: '1,2' }],
  ] as const) {
    const res = await call(name, { ...args, confirm: true });
    assert.equal(res.refused, true, JSON.stringify(args));
    assert.equal(calls.length, 0, JSON.stringify(args));
  }
});

test('valor estranho dentro de campo aceito, ou nas ferramentas de ver e excluir, também não sai do conector', async () => {
  for (const [name, args, field] of [
    [CREATE, { ...ok, auth_type: `bearer ${SECRET}` }, 'auth_type'],
    [CREATE, { ...ok, account_id: SECRET }, 'account_id'],
    [APPROVE, { ...approval, system_fields: { api_key: SECRET } }, 'system_fields'],
    [LINK, { assistant_id: 1, tool_ids: [{ credential: SECRET }] }, 'tool_ids'],
    [DESTROY, { id: 3, senha: SECRET }, 'senha'],
    [DESTROY, { id: SECRET }, 'id'],
    [OFFERED, { id: 3, token: SECRET }, 'token'],
  ] as const) {
    const res = await call(name, { ...args, confirm: true });
    assert.equal(res.refused, true, field);
    assert.ok(res.text.includes(field) && !res.text.includes(SECRET), `${field}: ${res.text}`);
    assert.equal(calls.length, 0, field);
  }
});

test('a leitura auxiliar da resposta pronta também protege o endereço', async () => {
  await call('lionchat_canned_responses_update', { id: 1, content: 'oi', account_id: '1/../9' });
  assert.ok(calls.length > 0);
  for (const { path } of calls) assert.ok(!path.includes('/../'), path);
});

test('pedido certo: sem confirm pede o OK; com confirm grava só o que é do LionChat', async () => {
  assert.ok((await call(CREATE, ok)).text.includes('confirm:true'));
  assert.equal(calls.length, 0);

  assert.equal((await call(CREATE, { ...ok, account_id: '42', confirm: true })).refused, false);
  assert.deepEqual(calls, [{ method: 'POST', path: '/api/v1/accounts/42/captain/mcp_servers', body: { mcp_server: ok } }]);

  assert.equal((await call(APPROVE, { ...approval, system_fields: {}, confirm: true })).refused, false);
  assert.deepEqual(calls[0].body, { name: 'buscar', digest: 'abc', system_fields: {} });
});

test('ferramenta comum segue igual: campo desconhecido não chega ao LionChat e não vira recusa', async () => {
  const res = await call('lionchat_labels_create', { title: 'vip', inventado: 1 });
  assert.equal(res.refused, false, res.text);
  assert.ok(!JSON.stringify(calls[0].body).includes('inventado'));
});

test('as 5 novas aparecem na lista, com os campos obrigatórios anunciados', async () => {
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  for (const name of [CREATE, APPROVE, LINK, OFFERED, DESTROY]) {
    assert.ok(byName.has(name), name);
  }
  assert.deepEqual([...(byName.get(APPROVE)!.inputSchema.required ?? [])].sort(), ['digest', 'mcp_server_id', 'name', 'system_fields']);
});
