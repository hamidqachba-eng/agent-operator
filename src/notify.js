// Telegram summary after a run. Best-effort: never fails the pipeline, and is a
// no-op when the secrets aren't set. Message holds counts + ids only, no file contents.
import { FindingsQueue } from './findings.js';
import { Budget } from './budget.js';

export function buildMessage(queue, budget, runUrl = '') {
  const open = queue.list({ status: 'open' });
  const prs = queue.list({ status: 'pr_open' });
  const b = budget.summary();
  const high = open.filter((f) => f.severity === 'high');
  const lines = [
    `Operator: ${open.length} open (${high.length} high), ${prs.length} PR awaiting you`,
    `Budget: £${b.spentGbp} of £${b.capGbp} used (${b.pctUsed}%)`,
    ...high.slice(0, 5).map((f) => `! ${f.project}/${f.check}: ${f.summary.slice(0, 100)} [${f.id}]`),
    ...prs.slice(0, 5).map((f) => `PR ${f.pr}`),
  ];
  if (runUrl) lines.push(runUrl);
  return lines.join('\n');
}

export async function sendTelegram(text, { token, chatId, fetchImpl = fetch }) {
  if (!token || !chatId) return { sent: false, reason: 'telegram not configured' };
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return { sent: true };
      if (res.status < 500 && res.status !== 429) return { sent: false, reason: `telegram HTTP ${res.status}` }; // 4xx won't improve on retry
    } catch { /* network error: retry */ }
    await new Promise((r) => setTimeout(r, attempt * 500));
  }
  return { sent: false, reason: 'telegram unreachable after 3 tries' };
}

// CLI entry: node src/notify.js  (env: OPERATOR_FINDINGS, OPERATOR_SPEND, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, RUN_URL)
if (import.meta.url === `file://${process.argv[1]}`) {
  const queue = new FindingsQueue(process.env.OPERATOR_FINDINGS);
  const budget = new Budget({ file: process.env.OPERATOR_SPEND, capGbp: Number(process.env.OPERATOR_BUDGET_GBP ?? 50), gbpUsd: Number(process.env.OPERATOR_GBP_USD ?? 1.25) });
  // `--text "msg"` sends a fixed message (used for failure alerts) instead of the findings summary.
  const i = process.argv.indexOf('--text');
  const text = i > -1 ? process.argv[i + 1] : buildMessage(queue, budget, process.env.RUN_URL);
  console.log(text);
  const r = await sendTelegram(text, { token: process.env.TELEGRAM_BOT_TOKEN, chatId: process.env.TELEGRAM_CHAT_ID });
  if (!r.sent) console.error(`notify: not sent (${r.reason})`);
}
