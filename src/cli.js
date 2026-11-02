#!/usr/bin/env node
// Usage: node src/cli.js <scan [project|all] | fix <id> | verify <id> | status | budget>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { FindingsQueue } from './findings.js';
import { Budget } from './budget.js';
import { runRole, fixFinding, verifyFinding } from './roles.js';

const base = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspace = process.env.OPERATOR_WORKSPACE;

function loadProjects() {
  const cfg = JSON.parse(fs.readFileSync(path.join(base, 'config', 'projects.json'), 'utf8'));
  // ${OPERATOR_WORKSPACE} in paths lets the same config work on the VPS, a laptop or a cloud session.
  return cfg.projects.map((p) => ({ ...p, path: p.path.replace('${OPERATOR_WORKSPACE}', workspace ?? '') }));
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const queue = new FindingsQueue(process.env.OPERATOR_FINDINGS ?? path.join(base, 'data', 'findings.jsonl'));
  const budget = new Budget({
    file: process.env.OPERATOR_SPEND ?? path.join(base, 'data', 'spend.jsonl'),
    capGbp: Number(process.env.OPERATOR_BUDGET_GBP ?? 50),
    gbpUsd: Number(process.env.OPERATOR_GBP_USD ?? 1.25), // conservative; set the real rate
  });
  if (cmd === 'budget') { console.log(JSON.stringify(budget.summary(), null, 2)); return; }
  if (cmd === 'status') {
    for (const f of queue.list()) console.log(`${f.id}  ${f.status.padEnd(8)} ${f.severity.padEnd(6)} ${f.project}/${f.check}  ${f.summary}${f.pr ? `  ${f.pr}` : ''}`);
    return;
  }
  if (!workspace) throw new Error('set OPERATOR_WORKSPACE to the folder holding your project clones');
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('set ANTHROPIC_API_KEY');
  const client = new Anthropic({ maxRetries: 3 }); // SDK retries 429/5xx with backoff
  const model = process.env.OPERATOR_MODEL ?? 'claude-sonnet-5-5';
  const projects = loadProjects();

  if (cmd === 'scan') {
    const targets = !arg || arg === 'all' ? projects : projects.filter((p) => p.id === arg);
    if (!targets.length) throw new Error(`no project "${arg}"`);
    for (const project of targets) {
      if (!fs.existsSync(project.path)) { console.error(`skip ${project.id}: ${project.path} not cloned`); continue; }
      const r = await runRole('watcher', { client, model, project, queue, base, budget });
      console.log(`[${project.id}] ${r.stopped}, ${r.turns} turns, tokens in/out ${r.usage.input}/${r.usage.output}\n${r.text}\n`);
    }
    return;
  }
  if (cmd === 'fix' || cmd === 'verify') {
    const finding = queue.get(arg);
    if (!finding) throw new Error(`unknown finding ${arg}`);
    const project = projects.find((p) => p.id === finding.project);
    const fn = cmd === 'fix' ? fixFinding : verifyFinding;
    const r = await fn({ client, model, project, queue, finding, base, budget });
    console.log(`${r.stopped}, ${r.turns} turns\n${r.text}`);
    return;
  }
  console.log('usage: scan [project|all] | fix <id> | verify <id> | status | budget');
}

main().catch((e) => { console.error(`operator: ${e.message}`); process.exit(1); });
