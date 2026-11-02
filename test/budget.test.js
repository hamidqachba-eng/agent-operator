import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Budget, BudgetExceeded, costUsd } from '../src/budget.js';
import { runLoop } from '../src/loop.js';
import { tmp, mockClient, toolUse, finalText } from './helpers.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

test('cost math matches the published price table', () => {
  near(costUsd('claude-sonnet-5-5', { input_tokens: 1e6, output_tokens: 1e6 }), 12);
  near(costUsd('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 1e6 }), 0.01 + 0.5);
  // cache write 1.25x, Sonnet cache read 0.05x
  near(costUsd('claude-sonnet-5-5', { cache_creation_input_tokens: 1e6 }), 2.5);
  near(costUsd('claude-sonnet-5-5', { cache_read_input_tokens: 1e6 }), 0.1);
  near(costUsd('claude-haiku-5-5', { cache_read_input_tokens: 100_000 }), 0.001);
});

test('Haiku long-context surcharge applies above 100K prompt tokens (cache counted)', () => {
  near(costUsd('claude-haiku-5-5', { input_tokens: 100_001, output_tokens: 1e6 }), 100_001 * 0.5 / 1e6 + 2.5);
  near(costUsd('claude-haiku-5-5', { input_tokens: 1000, cache_read_input_tokens: 100_000, output_tokens: 0 }), 1000 * 0.5 / 1e6 + 100_000 * 0.5 * 0.1 / 1e6);
});

test('unknown model fails closed', () => {
  assert.throws(() => costUsd('some-new-model', {}), BudgetExceeded);
});

test('hard stop at cap, records persist, month rollover resets', () => {
  const file = path.join(tmp(), 's.jsonl');
  let d = new Date('2026-10-15T00:00:00Z');
  const b = new Budget({ file, capGbp: 1, gbpUsd: 1, now: () => d }); // $1 cap
  b.assertRoom('claude-sonnet-5-5', 100); // fresh: ok
  b.record({ role: 'watcher', model: 'claude-sonnet-5-5', usage: { output_tokens: 95_000 } }); // $0.95
  assert.throws(() => b.assertRoom('claude-sonnet-5-5', 8000), BudgetExceeded); // 0.95 + 0.08 >= 1
  assert.equal(new Budget({ file, capGbp: 1, gbpUsd: 1, now: () => d }).summary().pctUsed, 95); // survives restart
  d = new Date('2026-11-01T00:00:00Z');
  b.assertRoom('claude-sonnet-5-5', 8000); // new month: ok
});

test('corrupt ledger fails closed', () => {
  const file = path.join(tmp(), 's.jsonl');
  fs.writeFileSync(file, 'garbage\n');
  assert.throws(() => new Budget({ file }).spentUsd(), /corrupt/);
});

test('conservative FX: £50 at 1.25 is a $62.50 allowance', () => {
  near(new Budget({ file: 'x', capGbp: 50, gbpUsd: 1.25 }).capUsd, 62.5);
});

test('loop records every call and stops with stopped=budget before overspending', async () => {
  const file = path.join(tmp(), 's.jsonl');
  const b = new Budget({ file, capGbp: 0.0001, gbpUsd: 1 }); // $0.0001 cap
  const client = mockClient([toolUse('echo', {}), finalText('x')]);
  const r = await runLoop({ client, model: 'claude-sonnet-5-5', system: 's', tools: [], handlers: {}, prompt: 'p', budget: b, role: 'watcher' });
  assert.equal(r.stopped, 'budget');
  assert.equal(client.calls.length, 0); // no API call was made
});

test('loop bills each call into the ledger', async () => {
  const file = path.join(tmp(), 's.jsonl');
  const b = new Budget({ file, capGbp: 50, gbpUsd: 1.25 });
  const client = mockClient([toolUse('echo', {}), finalText('done')]);
  await runLoop({ client, model: 'claude-haiku-5-5', system: 's', tools: [], handlers: { echo: async () => 'x' }, prompt: 'p', budget: b, role: 'watcher' });
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 2);
  assert.ok(b.spentUsd() > 0);
});
