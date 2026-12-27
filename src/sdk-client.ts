import { execFile } from "node:child_process";
import {
  type AgentDefinition,
  createSdkMcpServer,
  type Options,
  query,
  type SDKMessage,
  type SDKResultMessage,
  type SDKUserMessage,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { RUN_TOOL, shellDecision, toolsFor } from "./policy.js";
import {
  type Decision,
  type Limits,
  type ModelClient,
  type ModelReply,
  type PlanRequest,
  PlanSchema,
  type ReviewRequest,
  type Role,
  type ToolGate,
  VerdictWireSchema,
  type WorkRequest,
} from "./types.js";

const PROMPTS: Record<Role, string> = {
  planner:
    "You are the planner. Split the task into a few small work items. Each item needs an id slug, " +
    "a title, instructions, and an acceptance check: a description, requiredFiles (relative paths) " +
    "and optional contains entries. Every item runs in its own empty directory and cannot see " +
    "another item's files, so each item must create every file its own acceptance check names. " +
    "Workers cannot run programs they write: acceptance is checked from the files, not from a " +
    "test run. Answer only with the structured plan.",
  worker:
    "You are a worker. Do exactly one work item. Your working directory is your only workspace: " +
    "create or edit files there with the file tools. You have no shell; the run_allowed tool " +
    "runs a short list of allowed commands. Stop when the item is complete.",
  reviewer:
    "You are the reviewer. You get one item, its acceptance check and a diff. Judge only that. " +
    "Answer accept, reject with at least one reason, or cannot-tell. Answer only with the " +
    "structured verdict.",
};

export async function runAllowed(
  argv: string[],
  dir: string,
  allowlist: string[][],
): Promise<{ ok: boolean; text: string }> {
  const d = shellDecision(argv, allowlist, dir);
  const [cmd, ...args] = argv;
  if (!d.allow || cmd === undefined) return { ok: false, text: d.reason };
  return new Promise((done) => {
    execFile(
      cmd,
      args,
      { cwd: dir, timeout: 15000, maxBuffer: 64 * 1024, env: { PATH: process.env.PATH ?? "" } },
      (err, stdout, stderr) =>
        done({ ok: err === null, text: `${stdout}${stderr}`.slice(0, 4000) }),
    );
  });
}

function harnessServer(dir: string, allowlist: string[][]) {
  return createSdkMcpServer({
    name: "harness",
    tools: [
      tool(
        "run_allowed",
        "Run one allowlisted command (argv array, no shell) in the working directory.",
        { argv: z.array(z.string()).min(1) },
        async (args) => {
          const r = await runAllowed(args.argv, dir, allowlist);
          return { content: [{ type: "text" as const, text: r.text }], isError: !r.ok };
        },
      ),
    ],
  });
}

async function* oneShot(text: string): AsyncGenerator<SDKUserMessage> {
  yield { type: "user", message: { role: "user", content: text }, parent_tool_use_id: null };
}

export interface Ask {
  role: Role;
  model: string;
  cwd: string;
  prompt: string;
  limits: Limits;
  gate: ToolGate;
  schema?: Record<string, unknown>;
  resume?: string;
  allowlist?: string[][];
}

// Added by Claude Code when outputFormat is set; the agent calls it to return its answer. The
// docs do not say whether PreToolUse hooks and canUseTool see this call, so the gate lets it
// through for roles that asked for structured output: it has no side effect.
export const STRUCTURED_OUTPUT_TOOL = "StructuredOutput";

function gated(a: Ask, which: "decide" | "check", name: string, input: unknown): Decision {
  if (a.schema !== undefined && name === STRUCTURED_OUTPUT_TOOL) {
    return { allow: true, reason: "structured output return" };
  }
  return a.gate[which](name, input);
}

// Docs (agent-sdk/permissions, "How permissions are evaluated"): hooks run first and a hook
// deny wins; a hook allow would settle the call before canUseTool is consulted. The hook
// therefore only denies and returns {} (no decision) otherwise, so an allowed call still reaches
// the canUseTool layer when it needs approval.
export function buildOptions(a: Ask, env: NodeJS.ProcessEnv = process.env): Options {
  const listed = [...toolsFor(a.role)];
  const def: AgentDefinition = {
    description: `${a.role} for the harness`,
    prompt: PROMPTS[a.role],
    tools: listed,
    model: a.model,
  };
  const options: Options = {
    cwd: a.cwd,
    agent: a.role,
    agents: { [a.role]: def },
    tools: listed.filter((t) => t !== RUN_TOOL),
    disallowedTools: ["Bash", "WebFetch", "WebSearch", "Agent", "Task"],
    model: a.model,
    settingSources: [],
    strictMcpConfig: true,
    env: { ...env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" },
    permissionMode: "default",
    canUseTool: async (name, input) => {
      const d = gated(a, "decide", name, input);
      return d.allow ? { behavior: "allow" } : { behavior: "deny", message: d.reason };
    },
    hooks: {
      PreToolUse: [
        {
          onFailure: "block",
          hooks: [
            async (input) => {
              if (input.hook_event_name !== "PreToolUse") return {};
              const d = gated(a, "check", input.tool_name, input.tool_input);
              if (d.allow) return {};
              return {
                hookSpecificOutput: {
                  hookEventName: "PreToolUse",
                  permissionDecision: "deny",
                  permissionDecisionReason: d.reason,
                },
              };
            },
          ],
        },
      ],
    },
  };
  if (Number.isFinite(a.limits.turns)) options.maxTurns = Math.max(1, Math.floor(a.limits.turns));
  if (Number.isFinite(a.limits.costUsd)) options.maxBudgetUsd = a.limits.costUsd;
  if (a.schema) options.outputFormat = { type: "json_schema", schema: a.schema };
  if (a.resume) options.resume = a.resume;
  if (a.allowlist) options.mcpServers = { harness: harnessServer(a.cwd, a.allowlist) };
  return options;
}

// Docs (agent-sdk/agent-loop, "Handle the result"): after an error result such as
// error_max_turns the iterator raises. The result message was already yielded, so keep it.
export async function lastResult(
  stream: AsyncIterable<SDKMessage>,
): Promise<{ result?: SDKResultMessage; error?: string }> {
  let result: SDKResultMessage | undefined;
  try {
    for await (const m of stream) if (m.type === "result") result = m;
  } catch (e) {
    return {
      ...(result === undefined ? {} : { result }),
      error: e instanceof Error ? e.message : "query failed",
    };
  }
  return result === undefined ? {} : { result };
}

// Docs (agent-sdk/cost-tracking, streaming input): total_cost_usd includes spend restored from a
// resumed session, while maxBudgetUsd counts only the call's own spend. baselineUsd is the
// session total this process last saw for the resumed session; the call's own cost is the rest.
export function replyFrom(
  result: SDKResultMessage | undefined,
  error: string | undefined,
  baselineUsd: number,
): ModelReply {
  if (result === undefined) {
    return {
      status: "error",
      usage: { turns: 0, costUsd: 0 },
      detail: error ?? "no result message",
    };
  }
  const usage = {
    turns: result.num_turns,
    costUsd: Math.max(0, result.total_cost_usd - baselineUsd),
  };
  if (result.subtype === "success") {
    return {
      status: "ok",
      usage,
      sessionId: result.session_id,
      output: result.structured_output,
      detail: result.result,
    };
  }
  const capped = result.subtype === "error_max_turns" || result.subtype === "error_max_budget_usd";
  return {
    status: capped ? "budget_exhausted" : "error",
    usage,
    sessionId: result.session_id,
    detail: result.subtype,
  };
}

export type RunQuery = (params: {
  prompt: AsyncIterable<SDKUserMessage>;
  options: Options;
}) => AsyncIterable<SDKMessage>;

// The live implementation of the model seam. The suite never calls the live API; see the README,
// "Live runs", for the runs done by hand.
export class SdkModel implements ModelClient {
  private readonly sessionTotals = new Map<string, number>();

  constructor(
    private readonly plannerCwd: string,
    private readonly run: RunQuery = query,
  ) {}

  private async ask(a: Ask): Promise<ModelReply> {
    const baseline = a.resume === undefined ? 0 : (this.sessionTotals.get(a.resume) ?? 0);
    const { result, error } = await lastResult(
      this.run({ prompt: oneShot(a.prompt), options: buildOptions(a) }),
    );
    if (result !== undefined) this.sessionTotals.set(result.session_id, result.total_cost_usd);
    return replyFrom(result, error, baseline);
  }

  plan(req: PlanRequest): Promise<ModelReply> {
    return this.ask({
      role: "planner",
      model: req.model,
      cwd: this.plannerCwd,
      prompt: `Task: ${req.task}\nAt most ${req.maxItems} items.`,
      limits: req.limits,
      gate: {
        decide: () => ({ allow: false, reason: "planner has no tools" }),
        check: () => ({ allow: false, reason: "planner has no tools" }),
      },
      schema: outputSchema(PlanSchema),
    });
  }

  work(req: WorkRequest): Promise<ModelReply> {
    const feedback =
      req.feedback.length > 0
        ? `\nThe reviewer rejected the last attempt:\n- ${req.feedback.join("\n- ")}`
        : "";
    return this.ask({
      role: "worker",
      model: req.model,
      cwd: req.dir,
      prompt: `Item ${req.item.id}: ${req.item.title}\n${req.item.instructions}\nAcceptance: ${req.item.acceptance.description}${feedback}`,
      limits: req.limits,
      gate: req.gate,
      allowlist: req.shellAllowlist,
      ...(req.resumeSessionId === undefined ? {} : { resume: req.resumeSessionId }),
    });
  }

  review(req: ReviewRequest): Promise<ModelReply> {
    return this.ask({
      role: "reviewer",
      model: req.model,
      cwd: req.dir,
      prompt: JSON.stringify(req.packet),
      limits: req.limits,
      gate: req.gate,
      schema: outputSchema(VerdictWireSchema),
    });
  }
}

// Claude Code rejects an output schema that names the 2020-12 meta-schema ("no schema with key or
// ref"), so the schema is emitted as draft-07 and sent without a $schema key.
export function outputSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _meta, ...rest } = z.toJSONSchema(schema, { target: "draft-7" }) as Record<
    string,
    unknown
  >;
  if (rest.type !== "object") throw new Error("an output schema must be one object");
  return rest;
}
