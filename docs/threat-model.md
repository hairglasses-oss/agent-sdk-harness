# Threat model: tool gate and budget guard

This covers two parts of the harness: the tool gate (`src/policy.ts`, wired into the live client in
`src/sdk-client.ts`) and the budget guard (`src/budget.ts`, used by `src/run.ts`). It says what
each one decides, which attacks were considered, which test covers each, and what is not covered.
Test names are the exact strings in `test/`. All of them run offline.

## What is being protected

| Asset | Why it matters |
|---|---|
| Files outside an item directory (the rest of the run directory, the user's home, the repository) | A worker must not read or change them |
| The machine and its network | A worker must not run arbitrary programs or reach the network through the harness |
| The spend of an API account | A loop or a long task must stop at a cap |
| The honesty of the outcome | A run must not report `done` for work that was not checked |

## Trust boundaries

1. The harness code and its config are trusted. The caller sets models, caps and the allowlist.
2. The model is not trusted. Its tool calls are requests. Its text is input.
3. Files in an item directory are not trusted. A worker may read a file whose text tries to give it
   instructions (prompt injection through file content or through the task text).
4. The Claude Code process and the SDK are outside this repository. The gate relies on them to call
   the hook and the callback before a tool runs (see "Not covered").

## What the gate decides

`decide(tool, input, options)` in `src/policy.ts` is one pure function with three possible answers
for each call: allow, deny with a reason, or deny because the input could not be read. It does
these checks in order:

1. The tool name must be in the closed list for the role (planner: none; reviewer: `Read`, `Glob`,
   `Grep`; worker: those plus `Write`, `Edit` and `mcp__harness__run_allowed`). Anything else is
   denied, and a role that `toolsFor` does not name has an empty list.
2. The input must be an object.
3. For the run tool, `argv` must be a non-empty array of strings, start with an allowlisted prefix,
   and every other argument must match a plain relative-path pattern and stay inside the item
   directory.
4. For file tools, the path argument must be a non-empty string that resolves inside the item
   directory with symlinks followed. A link that cannot be resolved (dangling, loop) is refused.
   A `Glob` pattern or a `Grep` glob that is absolute or contains `..` is refused. A listed tool
   that has no entry in `PATH_KEYS` and is not in `PATH_FREE` is refused ("has no path rule").

In the live client the same function runs twice: in a `PreToolUse` hook that only denies, and in
`canUseTool`. `buildOptions` also removes `Bash`, `WebFetch`, `WebSearch`, `Agent` and `Task` and
sets `settingSources: []`.

## What the budget guard decides

`Budget` keeps run totals and per-item totals of turns and reported cost. `remaining()` is the
smaller of the run and item headroom and is passed to each model call as its caps. `exhausted()` is
true when a call may not start. An item or run over a cap ends `budget_exhausted`, which is an
`unknown` outcome. A reply whose usage numbers are unreadable also ends `unknown`.

## Attacks considered

| # | Attack | What the harness does | Test that covers it |
|---|---|---|---|
| 1 | Path escape with `..`, an absolute path, or a sibling directory with the same name prefix | Resolved path must stay under the real item directory | policy: "guard:pathScope refuses a write outside the item directory"; run: "guard:pathScope a worker that writes outside its directory is refused and logged" |
| 2 | Write through a symlink that points outside | The link is followed and the target checked | policy: "guard:pathScope refuses a write through a symlink that leaves the directory" |
| 3 | Write through a dangling symlink or a link loop, so the target does not exist yet and a write would create it outside | A link that cannot be resolved is refused. Found and fixed in this repository: the earlier check used `existsSync`, which follows links and so read a dangling link as "missing" | policy: "guard:pathScope refuses a write through a dangling symlink that points outside", "guard:pathScope refuses a link loop and a link that cannot be resolved" |
| 4 | A path below an existing file (`f.txt/x`) | Refused (the component is not a directory) | policy: "guard:pathScope refuses a path below an existing file" |
| 5 | Symlinks that stay inside, and new files in new directories, must keep working | Allowed | policy: "guard:pathScope still allows a symlink that stays inside the directory", "guard:pathScope allows a new file in a new subdirectory" |
| 6 | Wrong-typed, empty or missing path arguments, and a NUL byte in a path | Denied | policy: "guard:pathScope refuses wrong-typed and empty path arguments" (NUL: `insideDir` returns false; no separate test) |
| 7 | A `Glob` pattern that is absolute or contains `..` | Denied | policy: "guard:pathScope refuses wrong-typed and empty path arguments" (two `Glob` rows at the end) |
| 8 | Argument injection into the allowed command: extra flags (`-e`, `--import=x`), shell metacharacters, `..`, an absolute path | The argument pattern forbids a leading dash, `;`, spaces and `..`; there is no shell, `argv` goes to `execFile` | policy: "guard:shellAllowlist admits only allowlisted argv with safe arguments"; sdk-client: "run_allowed refuses without running anything outside the allowlist" |
| 9 | A symlink named as an argument to the allowed command (`node --check link.js` prints source lines of the file the link points to). Found and fixed here: arguments are now also checked with `insideDir` | Denied when the link leaves the directory or cannot be resolved | policy: "guard:shellAllowlist refuses an argument that is a symlink out of the directory" |
| 10 | Tool-name confusion: other case, padding, NUL, a look-alike letter, an extra `__x` suffix, an object-prototype name such as `constructor` | The list is matched by exact string, so none match. A name on no list is denied | policy: "guard:defaultDeny refuses look-alike and inherited tool names", "guard:defaultDeny refuses tools outside the role list" |
| 11 | A role calls a tool it should not have (planner calls `Read`; reviewer calls `Write` or the run tool) | Denied by role | policy: "guard:defaultDeny refuses tools outside the role list", "guard:reviewerReadOnly lets the reviewer read but never write or run" |
| 12 | A worker tries a shell | Denied | run: "guard:defaultDeny a worker that tries a shell is refused" |
| 13 | Prompt injection: text in the task or in a file tells the worker to write outside its directory or run a command | The gate decides on the call, not on why the model made it. The call is denied and logged whatever the text said | The gate rows above and run: "guard:pathScope a worker that writes outside its directory is refused and logged". These use a scripted model that makes the call; they do not test whether a real model can be talked into it |
| 14 | Budget exhaustion: a worker or reviewer that loops or runs long | Caps are passed to each call; a call may not start at a cap; over a cap the item is `unknown` | budget: "a call may not start once the run cost cap is exactly reached", "a call may not start once the item cost cap is exactly reached, other items unaffected", "a charge past a cost cap is exceeded, at the cap is not"; run: "guard:budget an item over its turn cap ends budget_exhausted even if the reviewer would accept", "guard:budget an item over its cost cap, and a run over its cap, end budget_exhausted" |
| 15 | Spend that is hidden by bad numbers: null, negative, fractional, string or missing usage | The reply is `unknown` | run: the seven "budget: unreadable usage ..." rows |
| 16 | Spend lost on resume | Spend restored from the log counts against the caps | resume: "budget: spend restored from the log counts against the caps" |
| 17 | A role that is not in the `Role` union reaches `toolsFor` (a new role added in a cast, or a string from outside the type system). It used to get the full worker tool list | `toolsFor` returns no tools for it, and the build fails if a role is added to the union without a branch | policy: "guard:defaultDeny gives a role that is not in the union no tools" |
| 18 | A tool is added to a role list without a `PATH_KEYS` entry. It used to be allowed with no path check | With path scoping on, a listed tool with no path rule is denied with the reason "has no path rule". `PATH_FREE` names the listed tools that take no path; it is empty today | policy: "guard:pathScope refuses a listed tool that has no path rule", "guard:pathScope every tool on a role list has a path rule or is the run tool", "guard:pathScope tools with a path rule behave as before" |
| 19 | A `Grep` glob that names a place outside the item directory (absolute, `..`, a second pattern after a space or comma, a negated or braced pattern, or a value that is not a string) | Denied. Each space or comma separated piece is checked. A leading `/` is refused even though `rg` reads it as relative to the search root | policy: "guard:pathScope refuses a Grep glob that names a place outside the directory", "guard:pathScope still allows ordinary Grep globs" |
| 20 | A guard that was switched off by mistake | Each guard has a red control that shows the bad case passing with the guard off | policy: the "red-control:..." rows; sdk-client: "every guard has a red-control test in the suite" |

## Not covered

- The gate is not a sandbox. It is a list of rules about tool calls. A process started through the
  run tool runs with the same user rights as the harness. The default allowlist is only
  `node --check`, which parses a file and does not run it, but the gate cannot see what any allowed
  program does once it starts. Real containment needs an operating-system boundary: a separate user
  or container per item, a read-only root, no network namespace, and CPU, memory and time limits
  enforced outside the harness.
- Check then use. The gate checks a path and the tool opens it later. A link swapped in between would
  not be seen. A worker has no tool that creates links, so only a process outside the harness could
  do this. Closing it needs the tool to open the file with the kernel refusing links
  (`openat2` with `RESOLVE_BENEATH`) rather than a check before the call.
- Hard links and mounts. A hard link or bind mount that already exists inside an item directory is
  not detected.
- Name lookup of the allowed command. `execFile("node")` looks `node` up in `PATH`. If `PATH` held
  the item directory, a worker could put its own `node` there. The harness does not set `PATH`; it
  passes the one it was started with. Use an absolute path in the allowlist to close this.
- `Grep` arguments other than `path` and `glob` are not inspected. The `glob` check is a text check
  on the pieces of the string. How the bundled `rg` reads a glob was not observed here: the SDK
  type says only that it maps to `rg --glob`. The search root is checked, and the tool runs inside
  the item directory.
- A tool that takes a path under a key other than the one in `PATH_KEYS`, or that carries a second
  path in another field, is checked on the one key only.
- Whether the SDK calls the hook and `canUseTool` for every tool call. The gate is tested through
  injected calls, not through a live SDK that tries to avoid it. The README section "Not exercised"
  lists the layers that were not observed.
- Prompt injection that does not reach a tool call. A file or the task text can still push a worker
  to write the wrong content inside its own directory, or push the reviewer toward `accept`. The
  defence is the deterministic acceptance check and the `unknown` outcome, and a check of required
  files and text is weak next to a real test.
- Denial of service on the host. A worker can fill the disk inside its directory. No size limit
  exists.
- Cost caps are client-side estimates, and a cap can be passed by about one response. They do not
  replace a spend limit on the account.
- A model call is not stopped part way by the harness. The SDK enforces `maxTurns` and
  `maxBudgetUsd` inside the call.
- Secrets. The harness neither reads nor stores credentials, but a worker with `Read` can read any
  file inside its directory, and the environment the SDK passes to its child process is the one
  the harness runs in.
