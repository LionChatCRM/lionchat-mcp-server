// AIDEV-NOTE: [lista-grande 27/12/2026] Mesma regra do remoto (src/mcp/__tests__/lista-grande.test.ts), por um cliente MCP de verdade.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerTools } from '../src/tools.js';
import type { LionChatClient } from '../src/client.js';

const OFFERED = 'lionchat_captain_mcp_servers_offered';
const APPROVE = 'lionchat_captain_mcp_server_tools_approve';
const tool = (i: number) => ({
  name: `consulta_${i}`, title: `Consulta ${i}`, description: 'x'.repeat(900), digest: `d${i}`, read_only: true, problem: null, tool_id: null,
  review_state: null, approved_description: null, schema: { type: 'object', properties: { campo: { type: 'string', description: 'y'.repeat(3_000) } } },
});
const calls: Array<{ path: string; body?: unknown }> = [];
const client = new Client({ name: 'teste', version: '1' });

before(async () => {
  const server = new McpServer({ name: 'lionchat', version: 'teste' });
  const api = {
    request: async (options: { path: string; body?: unknown }) =>
      (calls.push(options), options.path.endsWith('/offered') ? { payload: Array.from({ length: 86 }, (_unused, i) => tool(i)) } : { id: 1 }),
  };
  const config = { apiToken: 't', accountId: '42', baseUrl: 'https://x.test', categories: null, includePublicApi: false, version: 'teste' };
  registerTools(server, config, api as unknown as LionChatClient);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
});
after(() => client.close());

const call = async (name: string, args: Record<string, unknown>) => {
  calls.length = 0;
  const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
  return { refused: res.isError === true, text: res.content[0].text };
};

test('sistema grande: vem o resumo de todas, e `names` traz as escolhidas inteiras sem ir ao LionChat', async () => {
  const summary = JSON.parse((await call(OFFERED, { id: 3 })).text);
  assert.equal(summary.payload.length, 86);
  assert.ok(summary.note.includes('names') && !('schema' in summary.payload[0]) && !('digest' in summary.payload[0]));

  const chosen = JSON.parse((await call(OFFERED, { id: 3, names: ['consulta_80'] })).text);
  assert.equal(chosen.payload.length, 1);
  assert.equal(chosen.payload[0].digest, 'd80');
  assert.equal(calls[0].path, '/api/v1/accounts/42/captain/mcp_servers/3/offered');

  const names = Array.from({ length: 86 }, (_unused, i) => `consulta_${i}`);
  const part = JSON.parse((await call(OFFERED, { id: 3, names })).text);
  assert.deepEqual([...part.payload.map((item: { name: string }) => item.name), ...part.left_out], names);
});

test('atributo do contato vale em system_fields; texto solto depois do prefixo, não', async () => {
  const approval = { mcp_server_id: 3, name: 'buscar', digest: 'abc', confirm: true };
  assert.equal((await call(APPROVE, { ...approval, system_fields: { codigo: 'contact_attribute:codigo_cliente' } })).refused, false);
  assert.deepEqual((calls[0].body as { system_fields: unknown }).system_fields, { codigo: 'contact_attribute:codigo_cliente' });
  assert.equal((await call(APPROVE, { ...approval, system_fields: { codigo: 'contact_attribute:minha chave sk-1' } })).refused, true);
  assert.equal(calls.length, 0);
});
