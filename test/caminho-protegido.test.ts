// AIDEV-SECURITY: [conector-configura 27/12/2026] O valor que vai no endereco fica preso no lugar dele, inclusive o `account_id`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { substitutePath } from '../src/utils.js';

const PATH = '/accounts/{account_id}/items/{item_id}/notes';

test('caractere de endereco no valor vai codificado', () => {
  assert.equal(substitutePath(PATH, '42', { item_id: 'a/b?c#d' }), '/accounts/42/items/a%2Fb%3Fc%23d/notes');
});

test('o numero da conta tambem fica preso no lugar dele', () => {
  assert.equal(substitutePath(PATH, '1/b?c', { item_id: 3 }), '/accounts/1%2Fb%3Fc/items/3/notes');
  assert.throws(() => substitutePath(PATH, '..', { item_id: 3 }), /Invalid path parameter: \{account_id\}/);
});

test('recusa ponto, ponto-ponto e vazio', () => {
  for (const value of ['.', '..', ' .. ']) {
    assert.throws(() => substitutePath(PATH, '42', { item_id: value }), /Invalid path parameter: \{item_id\}/);
  }
  for (const value of ['', '  ', null]) {
    assert.throws(() => substitutePath(PATH, '42', { item_id: value }), /Missing required path parameter: \{item_id\}/);
  }
});

test('numero e grupo de WhatsApp continuam funcionando', () => {
  assert.equal(substitutePath(PATH, '42', { item_id: 12 }), '/accounts/42/items/12/notes');
  assert.equal(substitutePath('/a/{account_id}/g/{group_id}', '42', { group_id: '1203@g.us' }), '/a/42/g/1203%40g.us');
});
