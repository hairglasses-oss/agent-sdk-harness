# SDK notes

Package: `@anthropic-ai/claude-agent-sdk`, installed version `0.3.358` (exact pin in `package.json`
and `package-lock.json`). Peer dependency `zod` `^4` is required by the SDK and pinned to `4.6.7`.

## How these notes were made

The client was written against the type declarations in
`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (SDK `0.3.358`; line numbers below refer to
that file). Each row was then compared with the published Claude Code and Agent SDK documentation.
Pages are named below by slug; the URL is `https://code.claude.com/docs/en/<slug>`.

The rows below were checked against the documentation, not by running them. A verdict of MATCHES
means the documentation agrees with the code. Four live runs were done later (README, "Live runs");
they changed two things recorded under "Design consequences". "Not documented" rows are listed in the README
under "Not exercised".

Page titles and slugs used:

- P1 "Configure permissions", `agent-sdk/permissions`
- P2 "Agent SDK reference - TypeScript", `agent-sdk/typescript`
- P3 "Intercept and control agent behavior with hooks", `agent-sdk/hooks`
- P4 "How the agent loop works", `agent-sdk/agent-loop`
- P5 "Track cost and usage", `agent-sdk/cost-tracking`
- P6 "Use Claude Code features in the SDK", `agent-sdk/claude-code-features`
- P7 "Give Claude custom tools", `agent-sdk/custom-tools`
- P8 "Subagents in the SDK", `agent-sdk/subagents`
- P9 "Get structured output from agents", `agent-sdk/structured-outputs`
- P10 "Model configuration", `model-config`

## APIs used and verdicts

Declaration lines are in `sdk.d.ts` 0.3.358.

| API | Declaration | Documentation | Verdict |
|---|---|---|---|
| `query({ prompt, options })` with an async-iterable prompt | `query`, line 4006 | P2 `Options`; P4 "Handle the result" | MATCHES the call shape. After an error result the iterator raises (P4 note); the client keeps the result in that case (`lastResult`) instead of discarding it. The page on streaming input vs single message (`agent-sdk/streaming-vs-single-mode`) was not read |
| `Options.agent`, `Options.agents`, `AgentDefinition` | 1885, 1901, 40 | P2 `Options` ("agent must be defined in the agents option"); P8 "AgentDefinition configuration" | MATCHES for the fields used (`description`, `prompt`, `tools`, `model`). NOT DOCUMENTED: whether `AgentDefinition.tools` binds when the agent is the main-thread agent, and what `tools: []` means in a definition (the planner). The harness does not rely on it: the `Options.tools` list is the binding restriction |
| `Options.tools` | 1970 | P2 `Options`; P7 "Control tool access" | MATCHES, and restricts availability only: unlisted built-ins are removed, MCP tools are unaffected. It does not approve calls |
| `Options.disallowedTools` (bare names `Bash`, `WebFetch`, `WebSearch`, `Agent`, `Task`) | 1929 | P2 `Options`; P1 "Allow and deny rules" | MATCHES: a bare name removes the tool from context, and a deny rule applies in every mode and even after a hook allow. `Agent` is the current sub-agent tool name; `Task` is kept as a harmless legacy name |
| `Options.allowedTools` | not used | P1 "Allow and deny rules" | Deliberately unused. It would pre-approve calls so that `canUseTool` is never reached (P1 warning "Auto-approved tools never reach canUseTool") |
| `Options.permissionMode: "default"` | 2369 | P1 "Permission modes" | MATCHES. In `default` mode a call that needs approval and matches no allow rule goes to `canUseTool`, and is denied if nothing approves it. `dontAsk` would deny without calling the callback, so it is not used. Caveat from P1: calls that need no approval in `default` mode (file reads inside the working directory, read-only shell commands, tools such as `Agent`) run without reaching `canUseTool`. That is why the hook is the check for those |
| `Options.canUseTool`, `PermissionResult` | 259, 1914, 2975 | P2 `CanUseTool`, `PermissionResult`; P1 steps 1 to 6 | MATCHES for `{behavior: "allow"}` and `{behavior: "deny", message}` (`updatedInput` is optional). It is invoked only when no earlier step resolves the call |
| `Options.hooks.PreToolUse` and which layer wins | 1184 | P1 "How permissions are evaluated" (hooks are step 1); P3 "Outputs" | A hook that returned `allow` for allowed calls would be a mistake. P1 says an allow from a hook still goes through deny and ask rules but settles the call, so `canUseTool` (step 6) would never be consulted and the second layer would be dead code. P3: return `{}` for no decision; `deny` beats `defer`, `ask` and `allow` across hooks. So the hook only denies and returns `{}` otherwise, so an allowed call still reaches `canUseTool` when it needs approval. A hook deny wins over everything, including `canUseTool`. The P1 text implies but does not state in one sentence that a hook allow skips `canUseTool` |
| `HookCallbackMatcher.onFailure: "block"` | 1206 | P3 "Block the action when a callback fails" | MATCHES. Needs SDK 0.3.317 or later (installed 0.3.358). Without it a crashing guard lets the call reach the normal permission flow. A callback that returns nothing counts as failing, and ours returns `{}` |
| `PreToolUseHookInput` fields `tool_name`, `tool_input` | 3251 | P3 "How hooks work" | MATCHES |
| `createSdkMcpServer` and `tool` | 730, 11939 | P2 `tool()`; P7 | MATCHES: `tool(name, description, zodShape, handler)`. The tool is called `mcp__harness__run_allowed`; P7 states MCP tools are unaffected by `tools` |
| `Options.mcpServers` | 2302 | P2 `Options` | MATCHES |
| `Options.strictMcpConfig` | 2767 | P2 `Options`; P6 "What settingSources does not control" | P6: claude.ai connectors load regardless of `settingSources`, and `mcpServers: {}` does not suppress them; `strictMcpConfig: true` does |
| `Options.settingSources: []` | 2718 | P2 `Options`; P6 "Control filesystem settings with settingSources" | `[]` disables user, project and local settings, hooks and CLAUDE.md files. P6 lists inputs read regardless: managed policy settings, `~/.claude.json`, auto memory in `~/.claude/projects/<project>/memory/` (loaded into the system prompt), claude.ai connectors. The client therefore also sets `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` through `Options.env`, and `strictMcpConfig`. Managed policy and server-managed settings cannot be disabled from the SDK; P6 says to use a separate filesystem for isolation |
| `Options.env` | 1990 | P2 `Options` | It replaces the subprocess environment, so the client passes `{...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1"}` |
| `Options.outputFormat` (`json_schema`) | 2350 | P2 `Options`; P9 | MATCHES: the validated object is `structured_output` on the result. P9: Claude Code adds a tool named `StructuredOutput`. NOT DOCUMENTED: whether `PreToolUse` and `canUseTool` see that call. The gate lets it through when a schema was requested (no side effect), so a deny-all planner cannot block its own answer |
| `SDKResultMessage` fields `num_turns`, `total_cost_usd`, `session_id`, subtypes `error_max_turns`, `error_max_budget_usd` | 7031, 7137 | P4 "Handle the result"; P5 | MATCHES: all subtypes carry cost, usage, turns and session id. Also documented: `error_during_execution` and `error_max_structured_output_retries` (both map to status error here). `total_cost_usd` is a client-side estimate, not billing (P5) |
| `Options.maxTurns`, `Options.maxBudgetUsd` | 2270, 2275 | P2 `Options`; P4 "Turns and budget" | MATCHES. The cost cap is checked after a response arrives, so spend can pass the cap by about one response plus any running subagents (P4 "Budget headroom"). The harness charges the reported cost, so a run can end slightly over its cap |
| `Options.resume` and cost accounting | 2476 | P2 `Options`; P5 "Track costs in streaming input mode" | P5: `total_cost_usd` carries the running total plus spend restored from the resumed session, while `maxBudgetUsd` counts only the call's own spend. The harness would have charged earlier spend again on every retry. The client now remembers the last total per session id and charges the difference. After a process restart the baseline is unknown and the full total is charged (over-count, never under-count). NOT DOCUMENTED: whether `num_turns` restarts on a resumed call |
| Permission callback and tool limits for subagents defined in `agents` | n/a | P1 "Permission modes" (subagent inheritance covers permission mode only); P8 | NOT DOCUMENTED that a subagent inherits the parent's `canUseTool`, hooks or `tools` restriction (`canUseTool` options carry an `agentID`, which suggests the callback sees subagent calls). The harness defines no subagent and removes `Agent` and `Task` so none can run. The `agents` entry exists only to define the main-thread agent |
| Model names `opus`, `sonnet` | 58 | P10 "Model aliases"; P8 `model` | MATCHES, see next section |

## Model names

P10 lists the aliases `default`, `best`, `fable`, `sonnet`, `opus`, `haiku`, `sonnet[1m]`,
`opus[1m]` and `opusplan`. `opus` and `sonnet` are documented aliases, and so is `haiku`. P2
`Options.model` accepts "Claude model alias or full model name", and P8 `AgentDefinition.model`
accepts an alias or a full id. Which model an alias resolves to depends on the provider and changes over time. P10 says a version
is pinned with its full name or the alias's environment variable (for example
`ANTHROPIC_DEFAULT_OPUS_MODEL`). The defaults here (`opus` for the planner, `sonnet` for workers
and reviewer) are examples: valid aliases but not pinned, so the same code can run a different
model later. The caller sets the model per role. No full model id is used or assumed.

## Present in the SDK, not used here

- Sessions: `listSessions` (line 1361) and `getSessionMessages` (line 1122) exist. The harness
  resumes from its own run log, not from SDK sessions, because the run log also holds the plan,
  the accepted items and the budget spent.
- `permissionMode: "dontAsk"` (line 2950): per P1 it denies every call that would prompt without
  calling `canUseTool`, and pairs with `allowedTools` for a locked-down agent. Not used, because the
  gate is a callback.
- `Options.sandbox` exists. The harness does not use it; isolation is directory scoping.
- `permission_policy: "always_ask"` on a custom tool (P7) would route that tool to `canUseTool` even
  if an allow rule matched. Not needed: nothing is in `allowedTools`.

## Design consequences

- `toJSONSchema` from zod 4 builds the structured-output schemas. Two things were learned from live
  runs and are not in the documentation read for this file: Claude Code `2.1.358` rejects a schema
  that names the 2020-12 meta-schema (the `--json-schema` error is "no schema with key or ref"), and
  an output schema whose top level is a union gave an answer the harness could not parse. The
  harness now sends draft-07 without a `$schema` key and refuses to send a schema that is not one
  object (`outputSchema` in `src/sdk-client.ts`).
- The SDK runs the built-in tools itself, so the harness cannot execute them. The offline fake
  model therefore executes only `Write` and `Read` itself, after the same gate allows the call.
- Offline tests cover the option object (`buildOptions`), the hook and callback behaviour, the
  result handling after the documented throw, and the resume cost baseline, through an injected
  `query` function. They check what the client sends and does with a scripted stream. They do not
  show that the SDK honours those options.
