// Shared findings queue: the single place watcher, fixer and verifier coordinate.
// JSONL on disk, one record per finding. Idempotent: the same problem found twice
// is ONE finding (id = hash of project|check|subject), so scheduled re-scans don't pile up.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const STATUSES = ['open', 'fixing', 'pr_open', 'verified', 'wontfix'];

// Allowed moves. 'verified' -> 'open' is a regression (problem came back).
const TRANSITIONS = {
  open: ['fixing', 'wontfix'],
  fixing: ['pr_open', 'open'],
  pr_open: ['verified', 'open', 'wontfix'],
  verified: ['open'],
  wontfix: ['open'],
};

export function findingId(project, check, subject) {
  return crypto.createHash('sha256').update(`${project}|${check}|${subject}`).digest('hex').slice(0, 12);
}

export class FindingsQueue {
  constructor(file) {
    this.file = file;
    this.items = new Map();
    this.#load();
  }

  #load() {
    if (!fs.existsSync(this.file)) return;
    for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const rec = JSON.parse(line);
        this.items.set(rec.id, rec);
      } catch {
        // A corrupt line must not take the whole queue down; skip it.
        console.error('findings: skipped unparseable line');
      }
    }
  }

  // Atomic write (tmp + rename) so a crash mid-write can't truncate the queue.
  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, [...this.items.values()].map((r) => JSON.stringify(r)).join('\n') + '\n');
    fs.renameSync(tmp, this.file);
  }

  add({ project, check, subject, severity = 'medium', summary, evidence = '' }) {
    if (!project || !check || !subject || !summary) throw new Error('finding needs project, check, subject, summary');
    const id = findingId(project, check, subject);
    const now = new Date().toISOString();
    const existing = this.items.get(id);
    if (existing) {
      existing.lastSeen = now;
      existing.evidence = evidence || existing.evidence;
      // Re-found after being verified fixed => regression, reopen.
      if (existing.status === 'verified') {
        existing.status = 'open';
        existing.history.push({ at: now, to: 'open', note: 'regression: seen again after verified' });
      }
      this.#save();
      return { created: false, finding: existing };
    }
    const finding = {
      id, project, check, subject, severity, summary, evidence,
      status: 'open', firstSeen: now, lastSeen: now, pr: null,
      history: [{ at: now, to: 'open', note: 'created' }],
    };
    this.items.set(id, finding);
    this.#save();
    return { created: true, finding };
  }

  get(id) {
    return this.items.get(id) ?? null;
  }

  list({ status, project } = {}) {
    return [...this.items.values()].filter((f) => (!status || f.status === status) && (!project || f.project === project));
  }

  transition(id, to, { note = '', pr } = {}) {
    const f = this.items.get(id);
    if (!f) throw new Error(`unknown finding ${id}`);
    if (!TRANSITIONS[f.status]?.includes(to)) throw new Error(`illegal transition ${f.status} -> ${to}`);
    f.status = to;
    if (pr) f.pr = pr;
    f.history.push({ at: new Date().toISOString(), to, note });
    this.#save();
    return f;
  }
}
