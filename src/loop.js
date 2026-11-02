// Bounded tool-use loop. Hard caps on turns and tokens so a confused model
// cannot run up a bill. The client is injected so tests run with no network.
import { BudgetExceeded } from './budget.js';

export async function runLoop({
  client, model, system, tools, handlers, prompt, budget, role = '',
  maxTurns = 12, maxTotalTokens = 150_000, maxOutputTokens = 4096,
}) {
  const messages = [{ role: 'user', content: prompt }];
  const usage = { input: 0, output: 0 };
  const toolCalls = [];
  let text = '';

  for (let turn = 1; turn <= maxTurns; turn++) {
    try { budget?.assertRoom(model, maxOutputTokens); } catch (e) {
      if (e instanceof BudgetExceeded) return { text: `STOPPED: ${e.message}`, turns: turn - 1, usage, toolCalls, stopped: 'budget' };
      throw e;
    }
    const res = await client.messages.create({
      model,
      max_tokens: maxOutputTokens,
      // Cache the (large, stable) system prompt across turns and runs.
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      tools,
      messages,
    });
    // Record spend immediately, before anything else can throw, so no call goes unbilled in the ledger.
    budget?.record({ role, model, usage: res.usage });
    usage.input += res.usage?.input_tokens ?? 0;
    usage.output += res.usage?.output_tokens ?? 0;
    messages.push({ role: 'assistant', content: res.content });
    text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');

    if (res.stop_reason !== 'tool_use') return { text, turns: turn, usage, toolCalls, stopped: 'done' };
    if (usage.input + usage.output > maxTotalTokens) return { text, turns: turn, usage, toolCalls, stopped: 'token_budget' };

    const results = [];
    for (const block of res.content.filter((b) => b.type === 'tool_use')) {
      toolCalls.push({ name: block.name, input: block.input });
      const handler = handlers[block.name];
      try {
        if (!handler) throw new Error(`tool not available to this role: ${block.name}`);
        const out = await handler(block.input);
        results.push({ type: 'tool_result', tool_use_id: block.id, content: String(out).slice(0, 20_000) });
      } catch (err) {
        // Errors go back to the model as data so it can adapt; never crash the loop.
        results.push({ type: 'tool_result', tool_use_id: block.id, content: `ERROR: ${err.message}`, is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  return { text, turns: maxTurns, usage, toolCalls, stopped: 'max_turns' };
}
