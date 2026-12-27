# agent-sdk-harness

[![ci](https://github.com/hairglasses-oss/agent-sdk-harness/actions/workflows/ci.yml/badge.svg)](https://github.com/hairglasses-oss/agent-sdk-harness/actions/workflows/ci.yml)

An agent team must never report done when it cannot show the work is done, so every run ends
`done`, `failed` or `unknown`.

In four live runs of one small task, the first two ended `unknown` and the third `failed`; none of
the three was reported as done, and each led to a fix. The fourth ended `done` in 9 turns at a
reported cost of about $0.06. This is a smoke test, not an evaluation: it gives no success rate
(see "Live runs").

The harness uses the Claude Agent SDK for TypeScript: a planner splits a task, two workers run the
items in separate directories, and a reviewer judges each diff. Tests run offline against a
scripted fake model. See "Limits".

Try it without an API key (Node 22 or newer):

    git clone https://github.com/hairglasses-oss/agent-sdk-harness
    cd agent-sdk-harness
    npm ci
    npm test            # offline, scripted fake model
    npm run demo:gate   # offline, prints each tool call the gate decided

The output of `npm run demo:gate` (the lines the demo prints, after the npm and build notices):

    DENIED  worker Bash {"command":"id"} -> tool Bash is not in the worker list
    DENIED  worker Write {"file_path":"../escape.txt","content":"x"} -> file_path is outside the item directory
    ALLOWED worker Write {"file_path":"hello.txt","content":"hello"} -> inside item directory
    run outcome: done (all items accepted)

Related: [agent-eval-bench](https://github.com/hairglasses-oss/agent-eval-bench) scores harness
changes with paired statistics. It is a separate repository; the tests here do not use it
(it is not a dependency in `package.json` and is not named anywhere in `src/` or `test/`).

## Live runs

Four runs of `npm run demo -- "write a hello world script and a test for it"` on 2026-12-26, one
machine, SDK `0.3.358`, Claude Code `2.1.358`, default configuration (planner `opus`, worker and
reviewer `sonnet`, allowlist `node --check`). The first three failed and each led to a fix; the
harness reported every failure as `unknown` or `failed`, never as `done`.

| Run | Outcome | Turns | Reported cost | What it showed |
|---|---|---|---|---|
| 1 | unknown (`planner_error`) | 0 | $0.00 | The run log did not record why the model client failed. Fixed: a `role_error` event carries the detail. |
| 2 | unknown (`planner_error`) | 0 | $0.00 | Claude Code rejected the output schema because it named the 2020-12 meta-schema. Fixed: the schema is sent as draft-07 without a `$schema` key. |
| 3 | failed | 11 | $0.10 | Two items ran side by side. One reviewer answer could not be parsed (item `unknown`): the verdict schema was a union, and an output schema must be one object. The planner had split the task into a script item and a test item, and the test item could not see the script (item `failed` on its acceptance check). Fixed: the reviewer is asked for one object, and the planner is told items are isolated. |
| 4 | done | 9 | $0.06 | One item: planner 2 turns, worker 5, reviewer 2. The worker wrote two files, the acceptance check passed and the reviewer accepted. |

Also seen in run 3: a `run_allowed` call for a command outside the allowlist was denied, and a
`Glob` aimed outside the item directory was denied. Both appear in the run log with the reason.

What four runs of one task do not show: how often a run succeeds, how the harness behaves on a
larger task, and anything in the list under "Not exercised".

## Quickstart

Requires Node 22 or newer. Run it from a clone of this repository: the package is marked
`private` and is not installed from npm.

    npm ci
    npm run typecheck
    npm run lint
    npm test          # offline, no API key, no network

    npm run demo:gate # offline: a scripted model, two denied tool calls and one allowed

    npm run demo -- "write a hello world script and a test for it"

`npm run demo:gate` (`examples/gate-denial-demo.ts`) runs the same harness against the scripted
fake model and prints each tool call the gate decided, from the run log. `npm run demo` is the
only command that calls the API. The SDK reads credentials from the
environment in its standard way; this repository never reads or stores them. Runs are written
under `runs/` (ignored by git); each run has `run.jsonl` and an `items/<id>/` directory per item.

## Design

    task
      |
      v
    planner (no tools, structured output) --> plan: at most N items, each with an acceptance check
      |
      v
    queue --> worker 1 --\                       each worker: own directory items/<id>/
         \--> worker 2 --+--> tool call --> gate (policy.ts) --> allow / deny --> run log
                         |
                         v
             snapshot diff of the item directory
                         |
          no change?  acceptance check fails?  ---> failed (no review)
                         |
                         v
             reviewer: item + acceptance + diff only
               accept --> done
               reject --> back to the worker once, with reasons; second reject --> failed
               cannot-tell / unparseable --> unknown

    every step appends one JSON line to run.jsonl; budgets are checked before and after each call

The same flow as a diagram. A denial happens at the tool gate (`decide` in `src/policy.ts`) or at
the budget guard (`src/budget.ts`); every other early end comes from a check in `src/run.ts`.

```mermaid
flowchart TD
  task(["task"]) --> planner["Planner<br/>no tools, structured plan"]
  planner --> planok{"plan valid?"}
  planok -- "no" --> rununknown["run ends unknown"]
  planok -- "yes" --> queue["Item queue<br/>at most N items"]
  queue --> worker["Worker, one per item<br/>own directory items/id"]
  worker --> budget{"Budget guard<br/>before and after each call"}
  budget -- "cap reached or usage unreadable" --> itemunknown["item ends unknown"]
  budget -- "ok" --> toolcall["Tool call"]
  toolcall --> gate{"Tool gate<br/>role list, path scope, allowlist"}
  gate -- "deny" --> denied["DENIED<br/>reason back to the model<br/>and one line in run.jsonl"]
  denied --> worker
  gate -- "allow" --> effect["Tool runs in the item directory"]
  effect --> worker
  worker --> diff["Snapshot diff of the item directory"]
  diff --> checks{"changed files and<br/>acceptance check pass?"}
  checks -- "no" --> itemfailed["item ends failed"]
  checks -- "yes" --> reviewer["Reviewer<br/>item, acceptance, diff only<br/>read-only tools"]
  reviewer -- "accept" --> itemdone["item ends done"]
  reviewer -- "reject, first time" --> worker
  reviewer -- "reject again" --> itemfailed
  reviewer -- "cannot tell or unparseable" --> itemunknown
```

The pieces, each in `src/`:

- `types.ts`: zod schemas for the plan and the verdict, and the model seam (`ModelClient`).
- `policy.ts`: the permission policy, one pure function, `decide(tool, input, options)`.
  Closed tool list per role. Default deny. File tools are scoped to the item directory
  (symlinks resolved; a link that cannot be resolved is refused). Shell commands only through one tool that takes an argv array and checks
  it against an allowlist (default: `node --check`).
- `run.ts`: the orchestrator: planning, a two-worker pool, review, retry, outcomes, resume.
- `runlog.ts`: append-only JSONL log, flushed to disk per event, torn lines skipped on read.
- `budget.ts`: per-run and per-item caps on turns and on reported cost.
- `diff.ts`: directory snapshots and a plain line diff for the reviewer.
- `fake-model.ts`: the scripted model used by tests. It sends tool calls through the same gate.
- `sdk-client.ts`: the live implementation of the seam on `query()`. The same policy is wired in
  twice: a `PreToolUse` hook that only denies (it never returns allow, because the documented
  evaluation order would let a hook allow skip the callback) and the `canUseTool` callback that
  decides calls which need approval. Reads inside the working directory need no approval, so for
  those the hook is the only check.
- `config.ts`: model per role, caps, allowlist, worker count, and the guard switches.

API notes and the SDK version are in `docs/sdk-notes.md`. The threat model for the gate and the
budget guard is `docs/threat-model.md`. A guide for trying the harness in a team is
`docs/adopting.md`. How to add a role or a tool to the gate is `docs/extending.md`.

### Outcomes

Every item and every run ends as exactly one of `done`, `failed` or `unknown`, plus a reason
string. `done` needs an accepted review and a passed acceptance check. `unknown` is used when the
harness cannot tell: a crashed worker, an unparseable reviewer answer, a reviewer that says
cannot-tell, unreadable usage numbers, or a hit budget cap (reason `budget_exhausted`). A run is
`failed` if any item failed, else `unknown` if any item is unknown, else `done`.

## Guarantees and how each is tested

Each guard can be switched off through `guards` in the run options (`withoutGuard(name)` in
`src/config.ts`). Switching a guard off exists only so a test can show the bad case getting
through; the default is all guards on. Test files are in `test/`; "run" means `run.test.ts`.

| Guard | Guarantee | Test that it catches the bad case | Red control (guard off, bad case passes) |
|---|---|---|---|
| `pathScope` | A write outside the item directory is refused, including `..`, absolute paths, a sibling with the same prefix, a symlink out, and a dangling symlink or link loop (a link that cannot be resolved is refused even if it points inside). A `Grep` glob that is absolute or contains `..` is refused. A tool on a role list with no path rule is refused | policy: "refuses a write outside", "through a symlink", "through a dangling symlink", "link loop", "below an existing file", "wrong-typed and empty path", "refuses a Grep glob that names a place outside", "refuses a listed tool that has no path rule", "every tool on a role list has a path rule"; run: "writes outside its directory is refused and logged" | policy table row; run: "red-control:pathScope" (the file appears outside) |
| `defaultDeny` | Any tool not in the role list is refused (shell, web, sub-agents, unknown names). A role that `toolsFor` does not name gets no tools | policy: "refuses tools outside the role list", "a role that is not in the union no tools"; run: "tries a shell is refused" | policy table row |
| `reviewerReadOnly` | The reviewer can read but never write or run | policy: "reviewer read but never write or run" | policy table row |
| `shellAllowlist` | A command runs only if its argv starts with an allowlisted prefix and the other arguments are plain relative paths that stay inside the item directory (a symlink argument that leaves it is refused) | policy: "admits only allowlisted argv", "refuses an argument that is a symlink out of the directory"; sdk-client: "run_allowed refuses without running anything" | policy table row |
| `planValidate` | A malformed plan (not an object, no items, missing acceptance, duplicate ids, too many items, traversal id, absolute path) ends the run unknown with no work started | run: eleven "planner that returns ..." rows | run: "red-control:planValidate" (a directory appears outside `items/`) |
| `noChangeCheck` | A worker that claims done without changing the directory fails | run: "claims done without changing anything fails" | run: "red-control:noChangeCheck" (both change checks off) |
| `acceptanceCheck` | An accepting reviewer cannot pass work that lacks the required files or text | run: "reviewer that accepts everything cannot pass wrong work" | run: "red-control:acceptanceCheck" |
| `verdictParse` | An unparseable reviewer answer is unknown, never done | run: six "reviewer answer of ..." rows | run: "red-control:verdictParse" |
| `crashIsUnknown` | A thrown worker or reviewer is unknown, never done | run: "crashed worker or reviewer is unknown" | run: "red-control:crashIsUnknown" |
| `budget` | Over a turn or cost cap, or at a cap before a call, the item ends `budget_exhausted` (unknown), and a reply with unreadable usage is unknown | run: three budget rows and seven unreadable-usage rows | run: "red-control:budget" |

Other behaviour and its tests:

- A rejected item returns to the worker at most once, with the reasons (run: "goes back once",
  "second rejection is final").
- The reviewer sees only the item, acceptance check and diff (run: happy path checks the packet
  keys and that the worker claim text is absent).
- Resume: a run killed with SIGKILL in the middle of an item keeps accepted items, discards the
  partial directory of the open item and redoes only that item (resume: "run killed mid-item").
  The child process runs in its own process group; the test checks it is gone. A finished run
  returns its recorded result without a model call. A plan in the log that no longer validates
  ends unknown instead of re-planning. A torn last line in the log is skipped and counted.
- `test/sdk-client.test.ts` has a meta test that every guard name has a red-control test.

The red controls are in the suite, not a manual step. They switch a guard off through the run
options. Separately, these one-line source edits (made by hand, then reverted) each turn tests red:

- In `insideDir` (`src/policy.ts`), skipping the `isSymbolicLink()` branch (treating every
  component as a plain name) makes "guard:pathScope refuses a write through a symlink that leaves
  the directory" and "...through a dangling symlink that points outside" fail.
- In `Budget.exhausted` (`src/budget.ts`), dropping the `costUsd` term makes "a call may not start
  once the run cost cap is exactly reached" and "a call may not start once the item cost cap is
  exactly reached, other items unaffected" fail.
The other guards are checked through their switches only, not by source edits.

## Design choices

The SDK already provides the agent loop, tool plumbing, permission hooks, subagent definitions,
structured output, session storage and resume, and per-call turn and cost caps. This repository
is mostly about using those well: a policy function in one place, a seam so the model can be
faked, a log you can resume from, and outcomes that never round up to done.

## What this does not do

A larger system that runs many agents across many machines needs more on top, none of which is
here:

- Placement: choosing which machine runs which work item.
- Spend limits shared across many runs.
- Landing: moving finished work into a shared repository through pull requests, with gates.
- Cross-session claims: stopping two sessions from editing the same file or repository.
- Shared state: one place that knows every running session and its budget.

Here, items run on one machine in one process, budgets are per run, and the only shared state is
the run directory.

## Limits

- Scripted tests are not model behaviour. They prove the harness handles the cases they script;
  they say nothing about how a real model plans, edits or reviews.
- The reviewer is a model from the same family as the workers by default, so it can share their
  blind spots. The deterministic acceptance check is there so an agreeable reviewer is not the
  only gate, but a check of required files and text is much weaker than a real test.
- Isolation is directory scoping through the permission policy, not a sandbox. A worker with the
  allowlisted command runner executes a process with the same user rights as the harness. The
  default allowlist is only a syntax check, and the policy cannot see what a process does. There
  is no network control beyond not offering network tools.
- The live path (`src/sdk-client.ts`, `npm run demo`) compiles against SDK `0.3.358`, was compared
  with the published documentation (`docs/sdk-notes.md`) and has had four live runs of one task.
  See "Live runs" for what they showed and "Not exercised" for what they did not.
- The line diff is simple (common prefix and suffix trimmed); large diffs are truncated for the
  reviewer.
- Cost figures are what the SDK reports and are an estimate.

## Not exercised

The live runs above did not cover the following. Offline tests use an injected `query` function
and prove what the client sends and how it handles a scripted stream, not what the SDK does with it.

- Whether the `PreToolUse` hook and `canUseTool` fire for the `StructuredOutput` call (not
  documented). The gate lets that call through when a schema was requested; if the SDK never routes
  it through the gate, nothing changes, and if it does, the planner can still answer.
- Which layer stops a denied call. In the live runs allowed `Write` calls created files and denied
  calls were refused, but the run log does not record whether the hook or `canUseTool` answered
  (the order is documented, not observed).
- Whether `AgentDefinition.tools` binds for the main-thread agent, and what an empty list means for
  the planner. The `Options.tools` list is the restriction the harness relies on.
- Whether subagents would inherit the permission callback and hooks. None can run: `Agent` and
  `Task` are removed.
- Whether `num_turns` restarts on a resumed call, and whether a resumed session keeps its session
  id. The cost baseline assumes the same id; with a different id the full total is charged, which
  over-counts.
- That `settingSources: []`, `strictMcpConfig` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY` leave no user
  or project configuration in a real run. Managed policy settings and server-managed settings are
  read regardless and cannot be turned off from the SDK.
- A reviewer rejection followed by a second attempt, a budget cap being hit, a resumed session and
  recovery after a crash: none happened in a live run.
- Which models `opus` and `sonnet` resolved to. Both are unpinned SDK aliases that can resolve to
  newer models over time. The defaults are examples: the caller sets the model per role.
- Cost figures are client-side estimates, and a cap can be passed by about one response.

## How this was built

AI coding agents wrote most of the code, tests and documents in this repository, under the
direction of the owner, who is accountable for every change, as the organization AI policy (in its
`.github` repository) requires. The repository has no agent instruction file; the written rules for
changes are in `CONTRIBUTING.md`. Changes are checked by the offline suite (`npm test`), where each
guard has a red control (a test showing the bad case passing when the guard is off), and by
`npm run typecheck` and `npm run lint`. The CI workflow (`.github/workflows/ci.yml`) runs
`npm audit --audit-level=high` and those three commands on pull requests and on pushes to main.

## License

MIT. See `LICENSE`.
