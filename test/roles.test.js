import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { FindingsQueue } from '../src/findings.js';
import { runRole, fixFinding } from '../src/roles.js';
import { exec } from '../src/exec.js';
import { tmp, gitRepo, mockClient, toolUse, finalText } from './helpers.js';

const mk = (root) => ({ id: 'p', path: root, healthUrls: ['https://ok.test'], checks: {} });

test('watcher records a finding; has no write tools', async () => {
  const root = gitRepo();
  const queue = new FindingsQueue(path.join(tmp(), 'f.jsonl'));
  const client = mockClient([
    toolUse('record_finding', { check: 'bug', subject: 'a.txt', summary: 's', evidence: 'e', severity: 'low' }),
    toolUse('write_file', { path: 'a.txt', content: 'x' }, 't2'),
    finalText('done'),
  ]);
  await runRole('watcher', { client, model: 'm', project: mk(root), queue, base: root });
  assert.equal(queue.list().length, 1);
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'hello\n'); // untouched
  assert.match(JSON.stringify(client.calls[2].messages), /not available to this role/);
});

test('read tools cannot read secrets or escape the root', async () => {
  const root = gitRepo();
  const queue = new FindingsQueue(path.join(tmp(), 'f.jsonl'));
  const client = mockClient([toolUse('read_file', { path: '.env' }), toolUse('read_file', { path: '../x' }, 't2'), finalText('ok')]);
  await runRole('watcher', { client, model: 'm', project: mk(root), queue, base: root });
  const out = JSON.stringify(client.calls[2].messages);
  assert.match(out, /denied by policy/); assert.match(out, /escapes project root/);
  assert.doesNotMatch(out, /SECRET=1/);
});

test('http_check refuses unregistered URLs', async () => {
  const root = gitRepo();
  const client = mockClient([toolUse('http_check', { url: 'https://evil.test' }), finalText('ok')]);
  await runRole('watcher', { client, model: 'm', project: mk(root), queue: new FindingsQueue(path.join(tmp(), 'f.jsonl')), base: root });
  assert.match(JSON.stringify(client.calls[1].messages), /not a registered health URL/);
});

test('fixer writes only in an operator/* worktree; main is untouched; PR path stubbed', async () => {
  const root = gitRepo();
  const queue = new FindingsQueue(path.join(tmp(), 'f.jsonl'));
  const { finding } = queue.add({ project: 'p', check: 'bug', subject: 'a.txt', summary: 'typo', evidence: 'x' });
  const pushed = [];
  // Real git for local ops; push and gh are stubbed (no network in tests).
  const fakeExec = (cmd, args, o) => {
    if (args[0] === 'push') { pushed.push(args); return Promise.resolve(''); }
    if (cmd === 'gh') return Promise.resolve('https://github.com/x/y/pull/1\n');
    if (cmd === 'git' && args[0] === 'commit') return exec('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], o);
    return exec(cmd, args, o);
  };
  const client = mockClient([
    toolUse('write_file', { path: 'a.txt', content: 'fixed\n' }),
    toolUse('write_file', { path: '.env', content: 'pwn' }, 't2'),
    toolUse('open_pr', { title: 'Fix typo', body: 'b' }, 't3'),
    finalText('done'),
  ]);
  await fixFinding({ client, model: 'm', project: mk(root), queue, finding, base: root, exec: fakeExec });
  assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'hello\n'); // user's tree untouched
  assert.equal(queue.get(finding.id).status, 'pr_open');
  assert.equal(queue.get(finding.id).pr, 'https://github.com/x/y/pull/1');
  assert.deepEqual(pushed[0].slice(0, 3), ['push', '-u', 'origin']);
  assert.equal(pushed[0][3], `operator/${finding.id}`); // never the default branch
  assert.match(JSON.stringify(client.calls[2].messages), /denied by policy/);
});

test('fixer that opens no PR releases the claim', async () => {
  const root = gitRepo();
  const queue = new FindingsQueue(path.join(tmp(), 'f.jsonl'));
  const { finding } = queue.add({ project: 'p', check: 'bug', subject: 's', summary: 's', evidence: 'e' });
  await fixFinding({ client: mockClient([finalText('cannot fix safely')]), model: 'm', project: mk(root), queue, finding, base: root });
  assert.equal(queue.get(finding.id).status, 'open');
});
