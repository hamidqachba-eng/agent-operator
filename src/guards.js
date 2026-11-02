// Path and size guards. Everything an agent can touch passes through here.
import fs from 'node:fs';
import path from 'node:path';

export const MAX_READ_BYTES = 200_000;
export const MAX_WRITE_BYTES = 100_000;
export const MAX_DIFF_LINES = 400;

// Never readable or writable by the agent: secrets, VCS internals, deps, keys.
const DENY = [
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)\.git(\/|$)/,
  /(^|\/)node_modules(\/|$)/,
  /\.(pem|key|p12|pfx)$/i,
  /(^|\/)(id_rsa|id_ed25519)(\.pub)?$/,
  /(^|\/)(secrets?|credentials?)(\.|\/|$)/i,
  /service[-_]?account.*\.json$/i,
];

export function isDenied(rel) {
  const norm = rel.split(path.sep).join('/');
  return DENY.some((re) => re.test(norm));
}

// Resolve `rel` inside `root`; throw if it escapes (.. or symlink) or is denied.
export function resolveInside(root, rel) {
  if (typeof rel !== 'string' || rel.includes('\0')) throw new Error('bad path');
  const realRoot = fs.realpathSync(root);
  const abs = path.resolve(realRoot, rel);
  // Walk up to the deepest existing ancestor so symlinks are resolved even for new files.
  let probe = abs;
  while (!fs.existsSync(probe)) probe = path.dirname(probe);
  const realProbe = fs.realpathSync(probe);
  if (realProbe !== realRoot && !realProbe.startsWith(realRoot + path.sep)) throw new Error(`path escapes project root: ${rel}`);
  const relOut = path.relative(realRoot, abs);
  if (relOut.startsWith('..')) throw new Error(`path escapes project root: ${rel}`);
  if (isDenied(relOut)) throw new Error(`path is denied by policy: ${rel}`);
  return abs;
}
