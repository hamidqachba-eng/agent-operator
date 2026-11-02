// Spend ledger + hard cap. Fails CLOSED: unknown model, unreadable ledger or
// exhausted budget all stop the run rather than spend blind.
// Prices: USD per million tokens, from platform.claude.com/docs/en/about-claude/pricing
// (checked 2026-10-21). Re-check when Anthropic reprices.
import fs from 'node:fs';
import path from 'node:path';

const PRICES = [
  // prefix,           in,   out,  cacheReadMult, longCtx (Haiku 5.5 only: >100K prompt)
  ['claude-haiku-5-5', 0.10, 0.50, 0.1, { over: 100_000, in: 0.50, out: 2.50 }],
  ['claude-sonnet-5-5', 2, 10, 0.05, null],
  ['claude-opus-5-5', 4, 20, 0.05, null],
  ['claude-fable-5-1', 10, 50, 0.025, null],
];
const CACHE_WRITE_MULT = 1.25; // 5-minute cache write

export class BudgetExceeded extends Error {}

function priceFor(model) {
  const p = PRICES.find(([prefix]) => model.startsWith(prefix));
  if (!p) throw new BudgetExceeded(`no known price for model "${model}"; refusing to run unpriced`);
  return { in: p[1], out: p[2], readMult: p[3], long: p[4] };
}

// Cost in USD of one API response. API `input_tokens` EXCLUDES cached tokens,
// so total prompt = input + cache_creation + cache_read.
export function costUsd(model, usage = {}) {
  const pr = priceFor(model);
  const inTok = usage.input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  const read = usage.cache_read_input_tokens ?? 0;
  const outTok = usage.output_tokens ?? 0;
  const promptTotal = inTok + write + read;
  const inP = pr.long && promptTotal > pr.long.over ? pr.long.in : pr.in;
  const outP = pr.long && promptTotal > pr.long.over ? pr.long.out : pr.out;
  return (inTok * inP + write * inP * CACHE_WRITE_MULT + read * inP * pr.readMult + outTok * outP) / 1e6;
}

export class Budget {
  // capGbp: monthly cap. gbpUsd: conservative (low) rate => smaller USD allowance.
  constructor({ file, capGbp = 50, gbpUsd = 1.25, warnAt = 0.8, now = () => new Date() }) {
    if (!(gbpUsd > 0) || !(capGbp > 0)) throw new Error('capGbp and gbpUsd must be positive');
    Object.assign(this, { file, capGbp, gbpUsd, warnAt, now });
    this.capUsd = capGbp * gbpUsd;
    this.warned = false;
  }

  #month = () => this.now().toISOString().slice(0, 7); // UTC calendar month

  spentUsd() {
    if (!fs.existsSync(this.file)) return 0;
    let total = 0;
    for (const line of fs.readFileSync(this.file, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      let rec;
      try { rec = JSON.parse(line); } catch { throw new BudgetExceeded('spend ledger is corrupt; fix or move it before running'); }
      if (rec.month === this.#month()) total += rec.usd;
    }
    return total;
  }

  // Call BEFORE each API request. Reserves worst-case output cost of this call.
  assertRoom(model, maxOutputTokens) {
    const worst = (maxOutputTokens * priceFor(model).out) / 1e6;
    const spent = this.spentUsd();
    if (spent + worst >= this.capUsd) {
      throw new BudgetExceeded(`monthly budget £${this.capGbp} reached (spent ≈£${(spent / this.gbpUsd).toFixed(2)})`);
    }
    if (!this.warned && spent >= this.capUsd * this.warnAt) {
      this.warned = true;
      console.error(`operator: WARNING ${Math.round((spent / this.capUsd) * 100)}% of £${this.capGbp} budget used`);
    }
  }

  // Call AFTER each API response. Append-only; one short line per call.
  record({ role, model, usage, tag = '' }) {
    const usd = costUsd(model, usage);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.appendFileSync(this.file, JSON.stringify({ at: this.now().toISOString(), month: this.#month(), role, model, tag, usd }) + '\n');
    return usd;
  }

  summary() {
    const spent = this.spentUsd();
    return {
      month: this.#month(), capGbp: this.capGbp, spentGbp: +(spent / this.gbpUsd).toFixed(4),
      remainingGbp: +((this.capUsd - spent) / this.gbpUsd).toFixed(4), pctUsed: +((spent / this.capUsd) * 100).toFixed(1),
    };
  }
}
