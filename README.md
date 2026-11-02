# agent-operator

A small, budget-capped operating agent built on the Claude API. One agent, three roles
(watcher, fixer, verifier) sharing a findings queue. It can read the projects you register;
it can only change code through an isolated git worktree and a **draft pull request**.
There is no merge tool and no push-to-default path: a human merges.

Built to show the parts of an agent that matter in production: hard limits, guarded tools,
cost control and tests that run with no network.

## Design

- **Bounded loop** (`src/loop.js`): hard caps on turns and total tokens per run. Tool errors go back
  to the model as data instead of crashing the loop. The system prompt is cached across turns.
- **Path and size guards** (`src/guards.js`): every file access resolves inside the project root
  (symlink-safe). Secrets, `.git`, `node_modules`, keys and service-account files are always denied.
- **Role-scoped tools** (`src/roles.js`, `src/tools.js`): watcher and verifier are read-only; only the
  fixer can write, and only inside its worktree. Health checks are limited to registered URLs;
  checks are argv arrays, never shell strings.
- **Monthly budget guard** (`src/budget.js`): each call is priced from the real `usage` fields (including
  cache reads/writes). Before every call the worst-case output cost is reserved; if spend plus reserve
  would hit the cap the run stops with `stopped: budget` and makes no API call. Fails closed on an
  unknown model, a corrupt ledger or a non-positive config.
- **Findings queue** (`src/findings.js`): claims are released when a fixer opens no PR.

## Run

```
npm install
export OPERATOR_WORKSPACE=/path/to/clones ANTHROPIC_API_KEY=...
node src/cli.js scan all        # watcher
node src/cli.js status
node src/cli.js fix <id>        # fixer -> draft PR
node src/cli.js verify <id>     # independent verifier
node src/cli.js budget          # month, spent, remaining, % used
npm test
```

Needs `git` and an authenticated `gh` for the fix step. Register projects in `config/projects.json`.
Environment: `OPERATOR_MODEL`, `OPERATOR_BUDGET_GBP` (default 50), `OPERATOR_GBP_USD`
(default 1.25, deliberately low so the cap stays conservative).

## Status

- **Implemented and tested** (25 tests, mock model, real git, no network): budget guard (pricing, hard
  stop, month rollover, fail-closed), findings queue, path guards, loop caps, role/tool scoping,
  worktree isolation, PR path with push and `gh` stubbed, notifications.
- **Implemented but untested:** the CLI, live Claude calls, real `git push` and `gh pr create`,
  `http_check` and `run_check` against real projects.
- **Not done:** chat interface, scheduled scans, per-run cost log, automatic worktree cleanup after merge.

## Limits

The budget caps what this tool spends as measured from API responses. It is not provider-side
enforcement: also set a spend limit in your Anthropic Console. The ledger is single-process, so don't
run two scans in parallel.

## Licence

MIT
