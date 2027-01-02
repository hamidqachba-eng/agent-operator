import test from 'node:test';
import assert from 'node:assert';
import os from 'node:os';
import { buildHandlers } from '../src/tools.js';

test('a scan can only file findings against the project it is scanning', async () => {
  let saved;
  const queue = { add: (f) => { saved = f; return { created: true, finding: { id: '1', status: 'open' } }; } };
  await buildHandlers('watcher', { project: { id: 'a' }, root: os.tmpdir(), queue }).record_finding({ project: 'b', check: 'bug', subject: 's', summary: 'x', evidence: 'x' });
  assert.strictEqual(saved.project, 'a');
});
