import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { FindingsQueue } from '../src/findings.js';
import { tmp } from './helpers.js';

const f = { project: 'p', check: 'health', subject: 'https://x', summary: 'down', evidence: '503' };

test('same problem found twice is one finding', () => {
  const q = new FindingsQueue(path.join(tmp(), 'f.jsonl'));
  assert.equal(q.add(f).created, true);
  assert.equal(q.add(f).created, false);
  assert.equal(q.list().length, 1);
});

test('persists across instances and survives a corrupt line', async () => {
  const file = path.join(tmp(), 'f.jsonl');
  new FindingsQueue(file).add(f);
  (await import('node:fs')).appendFileSync(file, 'not json\n');
  assert.equal(new FindingsQueue(file).list().length, 1);
});

test('illegal transitions are rejected; legal flow works', () => {
  const q = new FindingsQueue(path.join(tmp(), 'f.jsonl'));
  const { finding } = q.add(f);
  assert.throws(() => q.transition(finding.id, 'verified'), /illegal/);
  q.transition(finding.id, 'fixing'); q.transition(finding.id, 'pr_open', { pr: 'url' }); q.transition(finding.id, 'verified');
  assert.equal(q.get(finding.id).pr, 'url');
});

test('re-finding a verified problem reopens it (regression)', () => {
  const q = new FindingsQueue(path.join(tmp(), 'f.jsonl'));
  const { finding } = q.add(f);
  q.transition(finding.id, 'fixing'); q.transition(finding.id, 'pr_open'); q.transition(finding.id, 'verified');
  q.add(f);
  assert.equal(q.get(finding.id).status, 'open');
});
