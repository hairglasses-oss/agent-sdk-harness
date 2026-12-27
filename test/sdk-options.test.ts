import assert from "node:assert/strict";
import { test } from "node:test";
import type { Options, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  buildOptions,
  type RunQuery,
  SdkModel,
  STRUCTURED_OUTPUT_TOOL,
} from "../src/sdk-client.js";
import type { ToolGate, WorkRequest } from "../src/types.js";
import { planItem } from "./helpers.js";

const denyAll: ToolGate = {
  decide: () => ({ allow: false, reason: "no" }),
  check: () => ({ allow: false, reason: "no" }),
};
const allowAll: ToolGate = {
  decide: () => ({ allow: true, reason: "ok" }),
  check: () => ({ allow: true, reason: "ok" }),
};

function ask(over: { gate?: ToolGate; schema?: Record<string, unknown>; role?: "worker" }) {
  return {
    role: over.role ?? ("worker" as const),
    model: "sonnet",
    cwd: "/nonexistent",
    prompt: "p",
    limits: { turns: 7.9, costUsd: 0.5 },
    gate: over.gate ?? allowAll,
    ...(over.schema === undefined ? {} : { schema: over.schema }),
  };
}

// Cast: a test message carries only the fields the client reads.
function result(fields: Record<string, unknown>): SDKMessage {
  return { type: "result", ...fields } as unknown as SDKMessage;
}

async function callHook(o: Options, tool: string, input: unknown) {
  const cb = o.hooks?.PreToolUse?.[0]?.hooks[0];
  assert.ok(cb);
  const hookInput = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input };
  return cb(hookInput as never, undefined, { signal: new AbortController().signal });
}

test("options isolate the run from user, project and host configuration", () => {
  const o = buildOptions(ask({}), { PATH: "/bin", KEEP: "1" });
  assert.deepEqual(o.settingSources, []);
  assert.equal(o.strictMcpConfig, true);
  assert.equal(o.permissionMode, "default");
  assert.equal(o.env?.CLAUDE_CODE_DISABLE_AUTO_MEMORY, "1");
  assert.equal(o.env?.KEEP, "1");
  assert.equal(o.env?.PATH, "/bin");
});

test("shell, network and sub-agent tools are removed and the run tool is not a built-in", () => {
  const o = buildOptions(ask({}));
  for (const t of ["Bash", "WebFetch", "WebSearch", "Agent", "Task"]) {
    assert.ok(o.disallowedTools?.includes(t), t);
  }
  assert.ok(Array.isArray(o.tools) && !o.tools.includes("mcp__harness__run_allowed"));
  assert.equal(o.maxTurns, 7);
  assert.equal(o.maxBudgetUsd, 0.5);
});

test("the hook only denies; an allowed call falls through to canUseTool", async () => {
  const denied = await callHook(buildOptions(ask({ gate: denyAll })), "Write", {});
  assert.equal(
    (denied as { hookSpecificOutput: { permissionDecision: string } }).hookSpecificOutput
      .permissionDecision,
    "deny",
  );
  const passed = await callHook(buildOptions(ask({ gate: allowAll })), "Write", {});
  assert.deepEqual(passed, {});
});

test("canUseTool is a live second layer that denies with the gate reason", async () => {
  const sig = { signal: new AbortController().signal, toolUseID: "t", requestId: "r" };
  const deny = await buildOptions(ask({ gate: denyAll })).canUseTool?.("Write", {}, sig);
  assert.deepEqual(deny, { behavior: "deny", message: "no" });
  const ok = await buildOptions(ask({ gate: allowAll })).canUseTool?.("Write", {}, sig);
  assert.deepEqual(ok, { behavior: "allow" });
});

test("the structured-output return is let through only when a schema was requested", async () => {
  const withSchema = buildOptions(ask({ gate: denyAll, schema: { type: "object" } }));
  assert.deepEqual(await callHook(withSchema, STRUCTURED_OUTPUT_TOOL, {}), {});
  const without = buildOptions(ask({ gate: denyAll }));
  const refused = (await callHook(without, STRUCTURED_OUTPUT_TOOL, {})) as object;
  assert.ok("hookSpecificOutput" in refused);
});

function workReq(resume?: string): WorkRequest {
  return {
    item: planItem("a") as WorkRequest["item"],
    dir: "/nonexistent",
    feedback: [],
    model: "sonnet",
    limits: { turns: 5, costUsd: 1 },
    gate: allowAll,
    shellAllowlist: [["node", "--check"]],
    ...(resume === undefined ? {} : { resumeSessionId: resume }),
  };
}

function throwingAfter(messages: SDKMessage[]): RunQuery {
  return () =>
    (async function* () {
      yield* messages;
      throw new Error("Reached maximum number of turns");
    })();
}

test("an error result followed by the documented throw keeps its usage and cap status", async () => {
  const run = throwingAfter([
    result({ subtype: "error_max_turns", num_turns: 5, total_cost_usd: 0.4, session_id: "s1" }),
  ]);
  const r = await new SdkModel("/nonexistent", run).work(workReq());
  assert.equal(r.status, "budget_exhausted");
  assert.deepEqual(r.usage, { turns: 5, costUsd: 0.4 });
  assert.equal(r.sessionId, "s1");
});

test("a throw with no result message is an error with zero usage", async () => {
  const r = await new SdkModel("/nonexistent", throwingAfter([])).work(workReq());
  assert.equal(r.status, "error");
  assert.deepEqual(r.usage, { turns: 0, costUsd: 0 });
});

test("a resumed call is charged only its own spend, not the restored session total", async () => {
  const totals = [0.5, 0.8];
  const run: RunQuery = () =>
    (async function* () {
      yield result({
        subtype: "success",
        num_turns: 2,
        total_cost_usd: totals.shift(),
        session_id: "s1",
        result: "done",
      });
    })();
  const model = new SdkModel("/nonexistent", run);
  const first = await model.work(workReq());
  assert.equal(first.usage.costUsd, 0.5);
  const second = await model.work(workReq("s1"));
  assert.ok(Math.abs(second.usage.costUsd - 0.3) < 1e-9, String(second.usage.costUsd));
});

test("the planner passes a schema and no mcp server, the worker an mcp server and no schema", async () => {
  const seen: Options[] = [];
  const run: RunQuery = ({ options }) => {
    seen.push(options);
    return (async function* () {
      yield result({
        subtype: "success",
        num_turns: 1,
        total_cost_usd: 0,
        session_id: "s",
        result: "",
        structured_output: { ok: true },
      });
    })();
  };
  const model = new SdkModel("/nonexistent", run);
  const plan = await model.plan({
    task: "t",
    maxItems: 2,
    model: "opus",
    limits: { turns: 3, costUsd: 1 },
  });
  await model.work(workReq());
  assert.deepEqual(plan.output, { ok: true });
  assert.equal(seen[0]?.outputFormat?.type, "json_schema");
  assert.equal(seen[0]?.mcpServers, undefined);
  assert.equal(seen[1]?.outputFormat, undefined);
  assert.ok(seen[1]?.mcpServers && "harness" in seen[1].mcpServers);
});
