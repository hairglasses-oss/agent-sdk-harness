# Extending the harness

Two changes people ask for: a new worker role, and a new tool behind the gate. This page lists the
exact edits and the tests that go with each. Line numbers are for the commit this page was written
against; search for the names if they have moved.

Short answers:

- A second worker of the same kind needs no code. Raise `concurrency` in `src/config.ts` (default 2).
- A new role touches seven files. See "Cost of change" below.
- A new built-in tool with a path argument touches one source file and one test file.
- A new tool that is not a built-in (like `run_allowed`) touches three source files.

## Add a tool to the gate

The gate is `decide(tool, input, options)` in `src/policy.ts`. Three things decide a call, in this
order (`decide` in `src/policy.ts`):

1. The tool name must be in the role list from `toolsFor`. Not listed means denied (guard
   `defaultDeny`). A role that `toolsFor` does not name gets an empty list.
2. The input must be an object.
3. If the tool has an entry in `PATH_KEYS`, the named path argument must stay inside the item
   directory (guard `pathScope`). A tool that is listed but has no `PATH_KEYS` entry is refused
   with the reason "tool X has no path rule". If the tool really takes no path, add its name to
   `PATH_FREE` in `src/policy.ts` (a set, empty today) and the gate allows it with the reason
   "listed tool that takes no path". Do that only when the tool has no path argument at all.

`buildOptions` in `src/sdk-client.ts` passes the same role list to the SDK as `tools`
(`src/sdk-client.ts:115-126`), so a built-in tool added to the list is offered to the model with no
other change.

### Case A: a built-in tool with a path argument

Example: let workers use `NotebookEdit`, whose path argument is `notebook_path`
(`node_modules/@anthropic-ai/claude-agent-sdk/sdk-tools.d.ts`, `notebook_path: string`).

1. `src/policy.ts`, `WORKER_TOOLS`: add `"NotebookEdit"` to the array. The reviewer list is separate
   and stays read-only.
2. `src/policy.ts`, `PATH_KEYS`: add `NotebookEdit: { key: "notebook_path", required: true },`.
3. `test/policy.test.ts`, "guard:defaultDeny refuses tools outside the role list": remove
   `"NotebookEdit"` from the list of names that must be refused for a worker. It is in that list today
   because it is not allowed today.
4. `test/policy.test.ts`: add one test next to the other `guard:pathScope` tests:

```ts
test("guard:pathScope scopes NotebookEdit to the item directory", (t) => {
  const { ask } = setup(t);
  assert.equal(ask("worker", "NotebookEdit", { notebook_path: "a.ipynb" }).allow, true);
  assert.equal(ask("worker", "NotebookEdit", { notebook_path: "../a.ipynb" }).allow, false);
  assert.equal(ask("worker", "NotebookEdit", {}).allow, false);
  assert.equal(ask("reviewer", "NotebookEdit", { notebook_path: "a.ipynb" }).allow, false);
  assert.equal(
    ask("worker", "NotebookEdit", { notebook_path: "../a.ipynb" }, "pathScope").allow,
    true,
  );
});
```

The rows are: inside the directory, a `..` escape, a missing argument, the reviewer, and the guard
off (the red control). `npm test` also keeps `test/sdk-client.test.ts` "every guard has a red-control
test" green, because no guard name is added.

What was run: these four edits were applied in an earlier lane, `npm test` gave 96 passing tests,
then the `PATH_KEYS` line was removed and `npm test` failed on the new test only
("guard:pathScope scopes NotebookEdit to the item directory"). All four edits were then undone, so
this repository does not contain the change. That run was made before the gate refused a listed
tool with no path rule and was not repeated. Today, a tool added to `WORKER_TOOLS` with no
`PATH_KEYS` line is refused by the gate itself, and the test "guard:pathScope every tool on a role
list has a path rule or is the run tool" fails until the line or a `PATH_FREE` name is added.

### Case B: a tool the harness runs itself

`run_allowed` is the pattern (`mcp__harness__run_allowed`). Edits:

1. `src/policy.ts`: export a name constant next to `RUN_TOOL`, add it to the worker list, and add a
   branch in `decide` before the `PATH_KEYS` lookup, as `RUN_TOOL` has at `src/policy.ts:103-106`.
   The branch must validate every field of the input and return a denial for anything it cannot
   read.
2. `src/sdk-client.ts`: register the tool in `harnessServer` (`src/sdk-client.ts:65-80`) and add its
   name to the filter at `src/sdk-client.ts:126`, so it is offered through the MCP server and not as
   a built-in. Re-check the call inside the tool body against the same decision function, as
   `runAllowed` does (`src/sdk-client.ts:51`); the hook and `canUseTool` are not the only line.
3. `test/policy.test.ts`: a table of accepted and refused inputs like "guard:shellAllowlist admits
   only allowlisted argv", including a non-object, a wrong type, an empty value and a path that
   leaves the directory.
4. `test/sdk-options.test.ts`: assert the new name is not in `options.tools` (the existing
   "shell, network and sub-agent tools are removed and the run tool is not a built-in" test is the
   model).
5. If the tool needs a switch so a test can show the bad case getting through, add a name to
   `GUARD_NAMES` in `src/config.ts` and a `red-control:<name>` test; `test/sdk-client.test.ts` fails
   until each guard name has one.

This case was not run in this lane; it follows the code paths named above.

## Add a worker role

A role is one of `"planner" | "worker" | "reviewer"` (`src/types.ts:4`). Example: a `tester` role
that runs after the worker and may read files and run the allowlisted command, but not write.

1. `src/types.ts`: add `"tester"` to `Role`. Add `TestRequest` (like `ReviewRequest`, with `gate`)
   and a `test(req): Promise<ModelReply>` method to `ModelClient` (`src/types.ts:117-121`).
2. `src/policy.ts`, `toolsFor`: add an explicit branch for `"tester"` before the last line. The
   function ends with `return noTools(role)`, whose parameter has type `never`. Until the branch
   exists, `npm run typecheck` fails on that line, and at run time a role the function does not
   name gets no tools, so every call it makes is denied. The new branch should return `["Read",
   "Glob", "Grep", RUN_TOOL]`.
3. `src/config.ts`: add `tester: string` to `HarnessConfig.models` and a value to `DEFAULT_CONFIG`
   (`src/config.ts:26` and `:37`).
4. `src/sdk-client.ts`: `PROMPTS` is a `Record<Role, string>` (`src/sdk-client.ts:28`), so the
   compiler fails until the new role has a prompt. Add a `test(req)` method to `SdkModel` like
   `review` (`src/sdk-client.ts:277-287`). If the role needs `run_allowed`, pass `allowlist` as
   `work` does; `buildOptions` only creates the MCP server when `allowlist` is set
   (`src/sdk-client.ts:163`).
5. `src/run.ts`: call the role from `processItem` through the existing `call(...)` helper
   (`src/run.ts:174-211`) with `gateFor("tester", dir, item.id)`, and decide what each answer does
   to the item outcome. `call` already handles budget, usage and crashes for any role.
6. `src/fake-model.ts`: add a `test(req)` method and a script field, so the suite can drive it.
7. Tests:
   - `test/policy.test.ts`: the tester may read, may run the allowlisted command, and is refused
     `Write`, `Edit` and `Bash`. Add the role to the `flips` table if a guard covers it.
   - `test/run.test.ts`: a tester that fails the item, one that passes it, one that throws
     (outcome `unknown`, reason `tester_crashed` from `src/run.ts:194`) and one that returns an
     unparseable answer. Each outcome that is not `done` needs a row.
   - `test/sdk-options.test.ts`: `buildOptions` for the new role lists exactly the tools from step 2.

Cost of change: seven files change (`types.ts`, `policy.ts`, `config.ts`, `sdk-client.ts`, `run.ts`,
`fake-model.ts`, and the tests), which is more than three places. The role list is a closed union by
design, so that every role has a tool list, a prompt and a model setting; the price is that adding
one is a change across the orchestrator, the live client and the fake. This page does not propose a
refactor. This case was not run in this lane.

## Limits

- Only the `NotebookEdit` change (Case A) was executed. Case B and the role change are read from
  the code and were not built or run.
- The tests prove what the gate decides on scripted inputs. They do not show how a live model uses
  a new tool or role; the live path has had four runs of one task (README, "Live runs").
- The gate checks path arguments. A tool whose input names something other than a path inside the
  item directory (a URL, a command string, a process) needs its own branch in `decide`; a
  `PATH_KEYS` entry is not enough.
- A tool that runs a process has the same limit as the shell tool: directory scoping is not a
  sandbox (README, "Limits").
- Line numbers drift. The names are the stable reference.
