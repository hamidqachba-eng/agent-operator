import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildHandlers } from '../src/tools.js';
import { tmp, gitRepo } from './helpers.js';

const ctx = (root, extra = {}) => ({ project: { id: 'p', checks: {} }, root, queue: {}, ...extra });

test('grep and list_files do not follow symlinks out of the project', async () => {
  const root = tmp(); const outside = tmp();
  fs.writeFileSync(path.join(outside, 'data.txt'), 'TOP-SECRET-OUTSIDE\n');
  fs.symlinkSync(path.join(outside, 'data.txt'), path.join(root, 'notes.txt'));
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello\n');
  const h = buildHandlers('watcher', ctx(root));
  assert.equal(await h.grep({ pattern: 'SECRET' }), 'no matches');
  await assert.rejects(() => h.grep({ pattern: 'SECRET', path: 'notes.txt' }), /escapes/); // direct target is refused
  assert.ok(!(await h.list_files({})).includes('notes.txt'));
  assert.match(await h.grep({ pattern: 'hello' }), /a\.txt:1:hello/); // normal files still work
});

test('fixer cannot write CI, build or dependency files', async () => {
  const wt = tmp();
  const h = buildHandlers('fixer', ctx(wt, { worktree: wt }));
  for (const p of ['.github/workflows/ci.yml', 'package.json', 'sub/package-lock.json', '.npmrc', 'Makefile', '.husky/pre-commit']) {
    await assert.rejects(() => h.write_file({ path: p, content: 'x' }), /read-only for the fixer/, p);
  }
  assert.match(await h.write_file({ path: 'src/fix.js', content: 'ok' }), /wrote/); // normal fix still works
});

test('run_check runs with a scrubbed environment (no API keys or tokens)', async () => {
  const root = tmp();
  process.env.ANTHROPIC_API_KEY = 'sk-test-leak'; process.env.GH_TOKEN = 'gh-test-leak';
  try {
    const check = ['node', '-e', 'console.log([process.env.ANTHROPIC_API_KEY, process.env.GH_TOKEN, process.env.HOME].join("|"))'];
    const h = buildHandlers('watcher', ctx(root, { project: { id: 'p', checks: { env: check } } }));
    const out = (await h.run_check({ name: 'env' })).trim();
    assert.ok(!out.includes('leak'), out);
    assert.ok(out.startsWith('||'), out); // both vars empty; HOME is the throwaway dir
  } finally { delete process.env.ANTHROPIC_API_KEY; delete process.env.GH_TOKEN; }
});

test('open_pr refuses to commit protected files changed outside write_file', async () => {
  const wt = gitRepo();
  fs.mkdirSync(path.join(wt, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(wt, '.github/workflows/x.yml'), 'on: push\n');
  const finding = { id: 'f1' };
  const h = buildHandlers('fixer', ctx(wt, { worktree: wt, branch: 'operator/f1', finding, queue: { transition() { throw new Error('must not transition'); } } }));
  await assert.rejects(() => h.open_pr({ title: 't', body: 'b' }), /protected files/);
});
