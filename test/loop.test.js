import test from 'node:test';
import assert from 'node:assert/strict';
import { runLoop } from '../src/loop.js';
import { mockClient, toolUse, finalText } from './helpers.js';

const base = { model: 'm', system: 's', tools: [], prompt: 'go' };

test('executes a tool then finishes', async () => {
  const client = mockClient([toolUse('echo', { v: 1 }), finalText('done')]);
  const r = await runLoop({ ...base, client, handlers: { echo: async ({ v }) => `got ${v}` } });
  assert.equal(r.stopped, 'done'); assert.equal(r.text, 'done'); assert.equal(r.toolCalls.length, 1);
  // tool result was fed back to the model
  assert.match(JSON.stringify(client.calls[1].messages), /got 1/);
});

test('tool errors go back to the model, loop continues', async () => {
  const client = mockClient([toolUse('boom', {}), finalText('recovered')]);
  const r = await runLoop({ ...base, client, handlers: { boom: async () => { throw new Error('bad'); } } });
  assert.equal(r.text, 'recovered');
  assert.match(JSON.stringify(client.calls[1].messages), /ERROR: bad/);
});

test('unknown tool for the role is refused', async () => {
  const client = mockClient([toolUse('write_file', {}), finalText('ok')]);
  await runLoop({ ...base, client, handlers: {} });
  assert.match(JSON.stringify(client.calls[1].messages), /not available to this role/);
});

test('max turns and token budget stop a runaway loop', async () => {
  const forever = mockClient([toolUse('echo', {})]);
  assert.equal((await runLoop({ ...base, client: forever, handlers: { echo: async () => 'x' }, maxTurns: 3 })).stopped, 'max_turns');
  const costly = mockClient([toolUse('echo', {})]);
  assert.equal((await runLoop({ ...base, client: costly, handlers: { echo: async () => 'x' }, maxTotalTokens: 5 })).stopped, 'token_budget');
});
