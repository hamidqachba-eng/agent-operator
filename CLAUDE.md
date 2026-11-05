# agent-operator

Budget-capped operating agent on the Claude API: watcher / fixer / verifier roles over a shared findings queue. Reads registered projects; writes only via an isolated git worktree and a **draft PR**. No merge tool, no push-to-default path. A human merges.

## Commands

```bash
npm install            # one dependency: @anthropic-ai/sdk
npm test               # node --test "test/*.test.js"; 25 tests, mock model, real git, no network
node src/cli.js scan all | status | fix <id> | verify <id> | budget
```

Node >= 22, ESM (`"type": "module"`). Env: `ANTHROPIC_API_KEY`, `OPERATOR_WORKSPACE`, `OPERATOR_MODEL`, `OPERATOR_BUDGET_GBP` (default 50), `OPERATOR_GBP_USD` (default 1.25).

## Layout

- `src/loop.js` bounded agent loop (turn + token caps; tool errors returned to the model as data)
- `src/budget.js` monthly spend guard, fails closed
- `src/guards.js` path/size guards (symlink-safe; denies secrets, `.git`, `node_modules`, keys)
- `src/roles.js`, `src/tools.js` role-scoped tools; only the fixer writes
- `src/findings.js` findings queue and claims; `src/exec.js` argv-only process exec; `src/notify.js`
- `config/projects.json` registry of readable projects (checks are argv arrays)
- `test/helpers.js` shared mock model and temp-repo helpers

## Rules

- **Security-relevant files: `src/guards.js`, `src/tools.js`, `src/roles.js`.** Any change that widens read or write scope must be flagged explicitly in the PR description, never made silently.
- Never add a merge, force-push or push-to-default capability.
- Shell strings are forbidden: checks and git/gh calls are argv arrays (see `src/exec.js`).
- Budget code fails closed: unknown model, corrupt ledger or non-positive config means stop, not continue. Keep that property and keep its tests.
- Tests must stay offline. Mock the model; stub `git push` and `gh`.
- No secrets, keys or client names in the repo.

## Known gaps

Untested against live services: the CLI, real Claude calls, real `git push` / `gh pr create`, `http_check` / `run_check`. Ledger is single-process; never run two scans in parallel.

## Duplication warning

`src/` is currently byte-identical to `agent-platform/operator/src/`. A fix in one must be mirrored in the other until one is made the source of truth.
