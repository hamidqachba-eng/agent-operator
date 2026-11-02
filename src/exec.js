// Single choke point for running external commands. Arg arrays only (no shell),
// so model-supplied strings can never be interpreted by a shell.
import { execFile } from 'node:child_process';

export function exec(cmd, args, { cwd, timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { cwd, timeout: timeoutMs, maxBuffer: 5_000_000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${cmd} ${args[0] ?? ''} failed: ${(stderr || err.message).slice(0, 2000)}`));
      resolve(stdout);
    });
  });
}
