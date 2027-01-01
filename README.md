# agent-operator

[![CI](https://github.com/hamidqachba-eng/agent-operator/actions/workflows/ci.yml/badge.svg)](https://github.com/hamidqachba-eng/agent-operator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen)
![Tests](https://img.shields.io/badge/tests-29%20passing-brightgreen)

A small, budget-capped operating agent built on the Claude API. One agent, three roles
(watcher, fixer, verifier) sharing a findings queue. It can read the projects you register;
it can only change code through an isolated git worktree and a **draft pull request**.
There is no merge tool and no push-to-default path: a human merges.

Built to show the parts of an agent that matter in production: hard limits, guarded tools,
cost control and tests that run with no network.

```mermaid
flowchart LR
    subgraph Roles["Role-scoped tools"]
        W["Watcher\n(read-only)"]
        F["Fixer\n(write, worktree-only)"]
        V["Verifier\n(read-only)"]
    end

    PJ[("Registered\nprojects")] -->|scan| W
    W -->|push finding| Q[("Findings\nqueue")]
    Q -->|claim| F
    F -->|isolated git worktree| WT[("operator/* branch")]
    WT -->|draft PR, no push to default| PR["Draft Pull Request"]
    PR -->|independent check| V
    V -->|pass/fail| Q

    BG["Budget guard\n(hard cap, fails closed)"] -.gates every call.-> W
    BG -.-> F
    BG -.-> V
    G["Path &amp; size guards\n(symlink-safe, secrets denied)"] -.gates every tool call.-> Roles
```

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

## Limits

- `run_check` is **not a sandbox**. The fixer can edit source and test files, and `npm test` then runs that code
  as your user. The environment is scrubbed, but the code can still read keys from the parent process
  (`/proc/<pid>/environ` on Linux) or from files, and it has network access. Run the fixer in a disposable
  container or VM with no secrets worth stealing and restricted network access.
- CI, build and dependency files are read-only for the fixer, so it cannot bump dependencies.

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
