import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildHandlers, toolDefsFor } from '../src/tools.js';
import { verifyFinding } from '../src/roles.js';

const project = { id: 'p', checks: { test: ['node', '-e', '1'] } };
const names = (defs) => defs.map((d) => d.name);

test('roles that face model-written code cannot execute anything', () => {
  const ctx = { project, root: os.tmpdir(), modelCode: true };
  assert.ok(!names(toolDefsFor('fixer')).includes('run_check'));
  assert.ok(!('run_check' in buildHandlers('fixer', ctx)));
  assert.ok(!names(toolDefsFor('verifier', true)).includes('run_check'));
  assert.ok(!('run_check' in buildHandlers('verifier', ctx)));
  assert.ok(names(toolDefsFor('watcher')).includes('run_check')); // reviewed code: still allowed
});

test('verifier loses run_check only when it is looking at a fixer worktree', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'op-'));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  const offered = [];
  const client = { messages: { create: async (req) => { offered.push(names(req.tools)); return { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }; } } };
  const finding = { id: 'f1', severity: 'low', check: 'bug', subject: 's', summary: 's', evidence: 'e' };
  const verify = () => verifyFinding({ client, model: 'claude-sonnet-5-5', project: { ...project, path: repo }, queue: {}, finding, base });
  await verify();
  fs.mkdirSync(path.join(base, '.operator-wt-f1'));
  await verify();
  assert.ok(offered[0].includes('run_check'));
  assert.ok(!offered[1].includes('run_check'));
});
