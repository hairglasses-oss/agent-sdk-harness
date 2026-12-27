# Adopting the harness in a team

This is a guide for a team that wants to try the harness on its own tasks. It uses only commands
and files that exist in this repository. Read the README sections "Limits" and "Not exercised" and
`docs/threat-model.md` first: the harness has had four live runs of one small task, and its isolation
is directory scoping, not a sandbox.

## Prerequisites

- Node 22 or newer (`engines` in `package.json`).
- A clone of this repository. The package is `private` and is not published to npm.
- For live runs only: Claude Code credentials available to the SDK in its standard way. The harness
  never reads or stores them. The offline suite needs none.
- A machine you are willing to run model-written files on. Workers write files, and an allowed
  command runs with your user rights.

## Smallest working configuration

1. Install and check offline. Nothing here calls the API.

       npm ci
       npm run typecheck
       npm run lint
       npm test

2. Run one live task (this is the only command that calls the API and spends money):

       npm run demo -- "write a hello world script and a test for it"

   It uses `DEFAULT_CONFIG` from `src/config.ts`: planner `opus`, worker and reviewer `sonnet`
   (SDK aliases, not pinned model ids), at most 4 items, 2 workers at once, one retry after a
   rejection, run caps of 120 turns and 5 USD, item caps of 30 turns and 1 USD, and the allowlist
   `node --check`.

3. Read the result. The demo prints the outcome (`done`, `failed` or `unknown`) with a reason, and
   the path of `runs/run-<time>/run.jsonl`. Each item has a directory under `items/<id>/`.

There are no command line flags for configuration. To change a setting, edit `src/config.ts` or
write a small entry point like `src/demo.ts` that calls `runTask(task, runDir, { model, config })`
with your own `HarnessConfig`.

## Setting budgets

Caps are in `HarnessConfig` (`src/config.ts`): `runCaps` and `itemCaps`, each with `turns` and
`costUsd`. `Budget` (`src/budget.ts`) charges every model call, passes the remaining headroom to the
next call, and ends an item `budget_exhausted` (an `unknown` outcome) over a cap. Start low. For a
first pilot, set `itemCaps` well under `runCaps` so one stuck item cannot use the whole run.

Cost numbers are what the SDK reports and a cap can be passed by about one response. Keep a spend
limit on the account as well. Budgets are per run: nothing here limits spend across runs.

## Tightening the gate

The gate is `decide` in `src/policy.ts`.

- Shell: the allowlist is `shellAllowlist` in the config, a list of argv prefixes. The default only
  runs `node --check`. Add a prefix only for a program that cannot change files outside its
  arguments. Arguments must be plain relative paths inside the item directory. Use an absolute
  program path if you do not trust `PATH` (see "Not covered" in the threat model).
- Tools: the closed list per role is `toolsFor` in `src/policy.ts`. Remove a tool from the worker
  list to take it away. The live client also removes `Bash`, `WebFetch`, `WebSearch`, `Agent` and
  `Task`.
- Reviewer: keep `reviewerReadOnly` on so the reviewer cannot write.
- Do not switch a guard off outside a test. `withoutGuard` in `src/config.ts` exists to show a bad
  case passing in a red-control test.

After a change, add a row to `test/policy.test.ts` for the new refusal and one that shows it passing
with the guard off, as the existing rows do.

## Adding a worker role

Roles are a fixed union (`Role` in `src/types.ts`: planner, worker, reviewer), and the orchestrator
calls three methods on the model client. A new role is a code change, not a setting. The places to
touch, in order:

1. `Role` in `src/types.ts`: add the name.
2. `toolsFor` in `src/policy.ts`: give the role its closed tool list. Start with read tools only.
   Until you do, `npm run typecheck` fails and the role has no tools.
3. `PROMPTS` in `src/sdk-client.ts`: add its system prompt.
4. `ModelClient` in `src/types.ts`, `ScriptedModel` in `src/fake-model.ts` and `SdkModel` in
   `src/sdk-client.ts`: add the method that calls the role, if it needs its own call.
5. `src/run.ts`: where the role runs and what its result means. Every path must end in `done`,
   `failed` or `unknown`. A crash or an unreadable answer is `unknown`.
6. Tests: a policy row for each tool the role may and may not use, a run test with the fake model,
   and a red control for any new guard.

A second worker of the same kind needs none of this: set `concurrency` in the config.

## Running offline tests

`npm test` builds and runs every test against the scripted fake model (`src/fake-model.ts`). It
needs no key and no network. The suite includes a crash test that kills a child process mid-item and
checks resume. Run `npm run typecheck` and `npm run lint` as well; CI runs those three and `npm audit --audit-level=high`.

A scripted model proves the harness handles the cases you script. It says nothing about how a real
model behaves. Use it for the gate, the budgets and the outcomes, and use live runs for model
behaviour.

## What to measure in a pilot

Run the same small set of real tasks, a few times each. Everything below can be read from
`run.jsonl` and the run result:

- Outcome counts per task: how many `done`, `failed`, `unknown`. Read every `unknown` reason
  (`planner_error`, `plan_invalid`, `usage_invalid`, `budget_exhausted` and others in the log).
- Denials: the `tool_call` events with `allowed: false`, with their reasons. A denial for a call
  the worker should have been allowed to make means the gate is too tight; a stream of denials
  from one worker means the instructions are unclear.
- Cost and turns per item and per run: the `budget` events and `runTotals`.
- Rejections: how often the reviewer rejects, and whether the second attempt passes.
- Review quality: for a sample of `done` items, check the result by hand. Count accepted items
  that were wrong. The acceptance check only tests required files and text, so this number is the
  one that matters.
- Resume: kill a run once on purpose and check that it finishes with the items it had accepted
  kept.

Decide before the pilot what result would make you stop. The harness gives you the log to measure
with; it does not tell you whether the numbers are good enough for your work.

## Not covered by this guide

- Running many agents across many machines, shared spend limits, and landing work into a shared
  repository. None of that is here (README, "What this does not do").
- Containment. If the tasks or the files they read are not trusted, run the harness inside a
  container or a separate user account.
