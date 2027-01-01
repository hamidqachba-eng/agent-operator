// Single choke point for running external commands. Arg arrays only (no shell),
// so model-supplied strings can never be interpreted by a shell.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Minimal environment for running project checks (model-edited code runs here).
// No API keys, no GH/GitHub tokens, and a throwaway HOME so ~/.config/gh, ~/.npmrc etc.
// are not found by default. NOT a sandbox: absolute paths to the real home still work,
// so run checks in a container with no network for hard isolation.
export function scrubbedEnv() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'op-check-home-'));
  return { PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CI: '1', NO_UPDATE_NOTIFIER: '1' };
}

export function exec(cmd, args, { cwd, timeoutMs = 60_000, env } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, env, timeout: timeoutMs, maxBuffer: 5_000_000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${cmd} ${args[0] ?? ''} failed: ${(stderr || err.message).slice(0, 2000)}`));
      resolve(stdout);
    });
  });
}
