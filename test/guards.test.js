import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside } from '../src/guards.js';
import { tmp } from './helpers.js';

test('blocks traversal, secrets, .git, and symlink escape', () => {
  const root = tmp(); const outside = tmp();
  fs.writeFileSync(path.join(root, 'ok.txt'), 'x');
  fs.symlinkSync(outside, path.join(root, 'link'));
  assert.ok(resolveInside(root, 'ok.txt'));
  assert.throws(() => resolveInside(root, '../etc/passwd'), /escapes/);
  assert.throws(() => resolveInside(root, '.env'), /denied/);
  assert.throws(() => resolveInside(root, '.git/config'), /denied/);
  assert.throws(() => resolveInside(root, 'link/newfile.txt'), /escapes/);
  assert.throws(() => resolveInside(root, 'config/service-account.json'), /denied/);
});
