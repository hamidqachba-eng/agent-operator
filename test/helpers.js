import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'op-'));

// Scripted fake Anthropic client: returns the given responses in order.
export function mockClient(responses) {
  let i = 0;
  const calls = [];
  return {
    calls,
    messages: { create: async (req) => { calls.push(req); const r = responses[Math.min(i++, responses.length - 1)]; return r; } },
  };
}
export const toolUse = (name, input, id = 't1') => ({
  stop_reason: 'tool_use', usage: { input_tokens: 10, output_tokens: 5 },
  content: [{ type: 'tool_use', id, name, input }],
});
export const finalText = (text) => ({ stop_reason: 'end_turn', usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: 'text', text }] });

export function gitRepo() {
  const dir = tmp();
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'hello\n');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
  g('add', 'a.txt'); g('commit', '-qm', 'init');
  return dir;
}
