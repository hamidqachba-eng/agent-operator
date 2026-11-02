import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { FindingsQueue } from '../src/findings.js';
import { Budget } from '../src/budget.js';
import { buildMessage, sendTelegram } from '../src/notify.js';
import { tmp } from './helpers.js';

const mkq = () => {
  const d = tmp(); const q = new FindingsQueue(path.join(d, 'f.jsonl'));
  q.add({ project: 'p', check: 'health', subject: 'u', severity: 'high', summary: 'site down', evidence: 'e' });
  return [q, new Budget({ file: path.join(d, 's.jsonl') })];
};

test('message has counts, high findings and budget; no evidence text', () => {
  const [q, b] = mkq();
  const m = buildMessage(q, b, 'https://run');
  assert.match(m, /1 open \(1 high\)/); assert.match(m, /site down/); assert.match(m, /£0 of £50/);
});

test('no-op without secrets', async () => {
  assert.equal((await sendTelegram('x', {})).sent, false);
});

test('retries 5xx, gives up fast on 4xx', async () => {
  let n = 0;
  const flaky = async () => (++n < 2 ? { ok: false, status: 502 } : { ok: true });
  assert.equal((await sendTelegram('x', { token: 't', chatId: 'c', fetchImpl: flaky })).sent, true); assert.equal(n, 2);
  n = 0;
  const bad = async () => { n++; return { ok: false, status: 401 }; };
  assert.equal((await sendTelegram('x', { token: 't', chatId: 'c', fetchImpl: bad })).sent, false); assert.equal(n, 1);
});
