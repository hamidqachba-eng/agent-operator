// Tool definitions + handlers. Read tools are shared; write tools exist ONLY for the
// fixer and only operate inside an isolated git worktree on an operator/* branch.
// There is deliberately no merge tool and no push-to-default-branch path.
import fs from 'node:fs';
import path from 'node:path';
import { resolveInside, isDenied, isWriteDenied, MAX_READ_BYTES, MAX_WRITE_BYTES, MAX_DIFF_LINES } from './guards.js';
import { exec as realExec, scrubbedEnv } from './exec.js';

const schema = (name, description, properties, required = []) => ({
  name, description, input_schema: { type: 'object', properties, required },
});

export const TOOL_DEFS = {
  list_files: schema('list_files', 'List files under a directory of the project (relative path, default ".").', { path: { type: 'string' } }),
  read_file: schema('read_file', 'Read a text file from the project.', { path: { type: 'string' } }, ['path']),
  grep: schema('grep', 'Regex search over project files. Returns file:line:text, max 50 hits.', { pattern: { type: 'string' }, path: { type: 'string' } }, ['pattern']),
  git_log: schema('git_log', 'Recent commits (one line each).', { n: { type: 'integer' } }),
  http_check: schema('http_check', 'GET one of the project\'s registered health URLs. Returns status and latency.', { url: { type: 'string' } }, ['url']),
  run_check: schema('run_check', 'Run a named check from the project config (e.g. "test"). Names only, never raw commands.', { name: { type: 'string' } }, ['name']),
  record_finding: schema('record_finding', 'Record a concrete problem with evidence. Re-recording the same problem is safe.', {
    check: { type: 'string', description: 'short category, e.g. "health", "stale", "bug", "security"' },
    subject: { type: 'string', description: 'stable identifier of the thing affected (file, URL, workflow name)' },
    severity: { type: 'string', enum: ['low', 'medium', 'high'] },
    summary: { type: 'string' }, evidence: { type: 'string' },
  }, ['check', 'subject', 'summary', 'evidence']),
  write_file: schema('write_file', 'Create or overwrite a file in the fix worktree.', { path: { type: 'string' }, content: { type: 'string' } }, ['path', 'content']),
  open_pr: schema('open_pr', 'Commit the worktree changes, push the operator/* branch and open a DRAFT pull request. Human merges.', { title: { type: 'string' }, body: { type: 'string' } }, ['title', 'body']),
  set_verdict: schema('set_verdict', 'Verifier only: mark the finding verified (fix works) or reopen it.', { verdict: { type: 'string', enum: ['verified', 'reopen'] }, note: { type: 'string' } }, ['verdict', 'note']),
};

export const ROLE_TOOLS = {
  watcher: ['list_files', 'read_file', 'grep', 'git_log', 'http_check', 'run_check', 'record_finding'],
  // No run_check: the fixer writes code, and executing it here would expose keys and .env files.
  fixer: ['list_files', 'read_file', 'grep', 'git_log', 'write_file', 'open_pr'],
  verifier: ['list_files', 'read_file', 'grep', 'git_log', 'http_check', 'run_check', 'set_verdict'],
};

export function walk(root, rel = '.', out = [], limit = 2000) {
  const dir = path.join(root, rel);
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    // Symlinks are never listed or followed: they can point outside the project root.
    if (e.isSymbolicLink() || isDenied(r) || out.length >= limit) continue;
    if (e.isDirectory()) walk(root, r, out, limit);
    else out.push(r);
  }
  return out;
}

// ctx: { project, root (read root), queue, finding?, worktree?, branch?, exec?, modelCode? }
// modelCode: the files under `root` were written by a model, so nothing there may be executed.
const toolsFor = (role, modelCode) => ROLE_TOOLS[role].filter((n) => !(modelCode && n === 'run_check'));
export function buildHandlers(role, ctx) {
  const run = ctx.exec ?? realExec;
  const readRoot = ctx.root;
  const writeRoot = ctx.worktree; // fixer only
  const all = {
    list_files: async ({ path: p = '.' }) => {
      const abs = resolveInside(readRoot, p);
      return walk(readRoot, path.relative(fs.realpathSync(readRoot), abs) || '.').join('\n') || '(empty)';
    },
    read_file: async ({ path: p }) => {
      const abs = resolveInside(readRoot, p);
      const st = fs.statSync(abs);
      if (st.size > MAX_READ_BYTES) throw new Error(`file too large (${st.size} bytes)`);
      return fs.readFileSync(abs, 'utf8');
    },
    grep: async ({ pattern, path: p = '.' }) => {
      const re = new RegExp(pattern); // invalid regex throws -> returned to model as error
      const base = resolveInside(readRoot, p);
      const rel0 = path.relative(fs.realpathSync(readRoot), base) || '.';
      const files = fs.statSync(base).isDirectory() ? walk(readRoot, rel0) : [rel0];
      const hits = [];
      for (const f of files) {
        let abs;
        try { abs = resolveInside(readRoot, f); } catch { continue; } // symlink/denied file: skip silently
        if (fs.statSync(abs).size > MAX_READ_BYTES) continue;
        fs.readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
          if (hits.length < 50 && re.test(line)) hits.push(`${f}:${i + 1}:${line.slice(0, 200)}`);
        });
        if (hits.length >= 50) break;
      }
      return hits.join('\n') || 'no matches';
    },
    git_log: async ({ n = 10 }) => run('git', ['log', '--oneline', `-${Math.min(Math.max(n | 0, 1), 50)}`], { cwd: readRoot }),
    http_check: async ({ url }) => {
      // Only URLs the project registered; the model cannot make Operator fetch arbitrary hosts.
      if (!(ctx.project.healthUrls ?? []).includes(url)) throw new Error('url is not a registered health URL for this project');
      const t0 = Date.now();
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'manual' });
      return `status=${res.status} ms=${Date.now() - t0}`;
    },
    run_check: async ({ name }) => {
      const cmd = ctx.project.checks?.[name];
      if (!cmd) throw new Error(`unknown check "${name}". Available: ${Object.keys(ctx.project.checks ?? {}).join(', ') || 'none'}`);
      const [bin, ...args] = cmd;
      // Defence in depth only. A scrubbed env does not stop code from reading /proc or .env files,
      // so model-written code never gets this far (see toolsFor).
      return run(bin, args, { cwd: readRoot, timeoutMs: 180_000, env: scrubbedEnv() });
    },
    record_finding: async (f) => {
      const { created, finding } = ctx.queue.add({ ...f, project: ctx.project.id }) // the model cannot pick the project;
      return `${created ? 'created' : 'already known'}: ${finding.id} (${finding.status})`;
    },
    write_file: async ({ path: p, content }) => {
      if (!writeRoot) throw new Error('no fix worktree is active');
      if (Buffer.byteLength(content) > MAX_WRITE_BYTES) throw new Error('content too large');
      const abs = resolveInside(writeRoot, p, { write: true });
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content);
      return `wrote ${p}`;
    },
    open_pr: async ({ title, body }) => {
      if (!writeRoot || !ctx.branch?.startsWith('operator/')) throw new Error('no operator/* fix branch is active');
      await run('git', ['add', '-A'], { cwd: writeRoot });
      // Catch files changed by other means than write_file (e.g. a check run that touched CI files).
      const staged = (await run('git', ['diff', '--cached', '--name-only'], { cwd: writeRoot })).split('\n').filter(Boolean);
      const bad = staged.filter((f) => isWriteDenied(f) || isDenied(f));
      if (bad.length) {
        await run('git', ['reset', '-q'], { cwd: writeRoot });
        throw new Error(`refusing to commit protected files: ${bad.join(', ')}`);
      }
      const stat = await run('git', ['diff', '--cached', '--numstat'], { cwd: writeRoot });
      const lines = stat.split('\n').filter(Boolean).reduce((n, l) => n + (parseInt(l.split('\t')[0], 10) || 0) + (parseInt(l.split('\t')[1], 10) || 0), 0);
      if (lines === 0) throw new Error('nothing changed; nothing to open');
      if (lines > MAX_DIFF_LINES) throw new Error(`diff too large (${lines} lines > ${MAX_DIFF_LINES}); split the fix`);
      await run('git', ['commit', '-m', `${title}\n\nOperator finding ${ctx.finding.id}`], { cwd: writeRoot });
      await run('git', ['push', '-u', 'origin', ctx.branch], { cwd: writeRoot });
      const url = (await run('gh', ['pr', 'create', '--draft', '--title', title, '--body', `${body}\n\n---\nOperator finding \`${ctx.finding.id}\`. Draft: review and merge yourself.`, '--head', ctx.branch], { cwd: writeRoot })).trim();
      ctx.queue.transition(ctx.finding.id, 'pr_open', { note: 'draft PR opened', pr: url });
      return `draft PR: ${url}`;
    },
    set_verdict: async ({ verdict, note }) => {
      const to = verdict === 'verified' ? 'verified' : 'open';
      ctx.queue.transition(ctx.finding.id, to, { note });
      return `finding ${ctx.finding.id} -> ${to}`;
    },
  };
  return Object.fromEntries(toolsFor(role, ctx.modelCode).map((n) => [n, all[n]]));
}

export const toolDefsFor = (role, modelCode) => toolsFor(role, modelCode).map((n) => TOOL_DEFS[n]);
