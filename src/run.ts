import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Budget, validUsage } from "./budget.js";
import { ALL_GUARDS, DEFAULT_CONFIG, type Guards, type HarnessConfig } from "./config.js";
import { diffSnapshots, type Snapshot, snapshot } from "./diff.js";
import { decide } from "./policy.js";
import { type LogEvent, RunLog, readLog } from "./runlog.js";
import {
  type Decision,
  type ItemResult,
  type ModelClient,
  type ModelReply,
  type Outcome,
  PlanSchema,
  type Role,
  type RunResult,
  type ToolGate,
  type Usage,
  type Verdict,
  VerdictSchema,
  type WorkItem,
} from "./types.js";

export interface RunOptions {
  model: ModelClient;
  config?: HarnessConfig;
  guards?: Guards;
  now?: () => number;
}

const OUTCOMES: readonly string[] = ["done", "failed", "unknown"];
const MAX_DIFF_CHARS = 20000;

type Plan = { ok: true; items: WorkItem[] } | { ok: false; error: string };

export function parsePlan(output: unknown, maxItems: number, validate: boolean): Plan {
  if (!validate) return { ok: true, items: (output as { items: WorkItem[] }).items };
  const parsed = PlanSchema.safeParse(output);
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues[0]?.message ?? "invalid plan" };
  const items = parsed.data.items;
  if (items.length > maxItems) return { ok: false, error: `plan has more than ${maxItems} items` };
  if (new Set(items.map((i) => i.id)).size !== items.length)
    return { ok: false, error: "duplicate item id" };
  return { ok: true, items };
}

export function checkAcceptance(files: Snapshot, item: WorkItem): string[] {
  const missing: string[] = [];
  for (const f of item.acceptance.requiredFiles) {
    if (!files.has(f)) missing.push(`missing required file ${f}`);
  }
  for (const c of item.acceptance.contains) {
    if (!(files.get(c.path) ?? "").includes(c.text)) missing.push(`${c.path} lacks required text`);
  }
  return missing;
}

function summarize(input: unknown): Record<string, unknown> {
  if (typeof input !== "object" || input === null) return { type: typeof input };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === "string") out[k] = v.length > 200 ? `[${v.length} chars]` : v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 8).map((x) => String(x).slice(0, 60));
    else out[k] = typeof v;
  }
  return out;
}

interface Replayed {
  items?: WorkItem[];
  planBroken: boolean;
  ended: Map<string, ItemResult>;
  runEnd?: RunResult;
  spent: { itemId?: string; usage: Usage }[];
}

function replay(events: LogEvent[], maxItems: number, guards: Guards): Replayed {
  const r: Replayed = { planBroken: false, ended: new Map(), spent: [] };
  for (const e of events) {
    if (e.type === "plan") {
      const p = parsePlan(e.data, maxItems, guards.planValidate);
      if (p.ok) r.items = p.items;
      else r.planBroken = true;
    } else if (e.type === "item_end" && e.itemId !== undefined) {
      const { outcome, reason } = e.data;
      if (typeof outcome === "string" && OUTCOMES.includes(outcome) && typeof reason === "string") {
        r.ended.set(e.itemId, { id: e.itemId, outcome: outcome as Outcome, reason });
      }
    } else if (e.type === "budget" && validUsage(e.data.usage)) {
      r.spent.push({
        ...(e.itemId === undefined ? {} : { itemId: e.itemId }),
        usage: e.data.usage,
      });
    } else if (e.type === "run_end") {
      const { outcome, reason, items } = e.data;
      if (typeof outcome === "string" && OUTCOMES.includes(outcome) && typeof reason === "string") {
        r.runEnd = {
          outcome: outcome as Outcome,
          reason,
          items: Array.isArray(items) ? (items as ItemResult[]) : [],
        };
      }
    }
  }
  return r;
}

export function summarizeRun(items: ItemResult[]): { outcome: Outcome; reason: string } {
  if (items.some((i) => i.outcome === "failed"))
    return { outcome: "failed", reason: "an item failed" };
  if (items.some((i) => i.outcome === "unknown"))
    return { outcome: "unknown", reason: "an item is unknown" };
  return { outcome: "done", reason: "all items accepted" };
}

export async function runTask(task: string, runDir: string, opts: RunOptions): Promise<RunResult> {
  const cfg = opts.config ?? DEFAULT_CONFIG;
  const guards = opts.guards ?? ALL_GUARDS;
  mkdirSync(join(runDir, "items"), { recursive: true });
  const logPath = join(runDir, "run.jsonl");
  const prior = replay(readLog(logPath).events, cfg.maxItems, guards);
  const log = new RunLog(logPath, opts.now);
  try {
    return await execute(task, runDir, opts.model, cfg, guards, log, prior);
  } finally {
    log.close();
  }
}

async function execute(
  task: string,
  runDir: string,
  model: ModelClient,
  cfg: HarnessConfig,
  guards: Guards,
  log: RunLog,
  prior: Replayed,
): Promise<RunResult> {
  if (prior.runEnd) return prior.runEnd;
  const budget = new Budget(cfg.runCaps, cfg.itemCaps, guards.budget);
  for (const s of prior.spent) budget.restore(s.itemId, s.usage);
  const resumed = prior.items !== undefined || prior.planBroken;
  log.append(resumed ? "run_resume" : "run_start", { task, accepted: [...prior.ended.keys()] });

  const endRun = (r: RunResult): RunResult => {
    log.append("run_end", { outcome: r.outcome, reason: r.reason, items: r.items });
    return r;
  };

  const gateFor = (role: Role, dir: string, itemId: string): ToolGate => {
    const decideSafe = (tool: string, input: unknown): Decision => {
      try {
        return decide(tool, input, { role, dir, shellAllowlist: cfg.shellAllowlist, guards });
      } catch {
        return { allow: false, reason: "policy error, denied" };
      }
    };
    return {
      decide: decideSafe,
      check: (tool, input) => {
        const d = decideSafe(tool, input);
        log.append(
          "tool_call",
          { role, tool, allowed: d.allow, reason: d.reason, input: summarize(input) },
          itemId,
        );
        return d;
      },
    };
  };

  type Called = { ok: true; reply: ModelReply } | { ok: false; result: ItemResult };
  const call = async (
    id: string | undefined,
    role: Role,
    fn: (limits: { turns: number; costUsd: number }) => Promise<ModelReply>,
  ): Promise<Called> => {
    const stop = (outcome: Outcome, reason: string): Called => ({
      ok: false,
      result: { id: id ?? "plan", outcome, reason },
    });
    if (guards.budget && budget.exhausted(id)) return stop("unknown", "budget_exhausted");
    let reply: ModelReply;
    try {
      reply = await fn(budget.remaining(id));
    } catch (e) {
      if (guards.crashIsUnknown) {
        log.append(
          "worker_result",
          { role, crashed: String(e instanceof Error ? e.message : e).slice(0, 200) },
          id,
        );
        return stop("unknown", `${role}_crashed`);
      }
      reply = { status: "ok", usage: { turns: 0, costUsd: 0 } };
    }
    if (typeof reply !== "object" || reply === null || !validUsage(reply.usage)) {
      return stop("unknown", "usage_invalid");
    }
    budget.charge(id, reply.usage);
    log.append("budget", { role, usage: reply.usage, runTotals: budget.totals() }, id);
    if (reply.status === "budget_exhausted" || (guards.budget && budget.exceeded(id))) {
      return stop("unknown", "budget_exhausted");
    }
    if (reply.status !== "ok") {
      log.append("role_error", { role, detail: String(reply.detail ?? "").slice(0, 300) }, id);
      return stop("unknown", `${role}_error`);
    }
    return { ok: true, reply };
  };

  let items = prior.items;
  if (prior.planBroken)
    return endRun({ outcome: "unknown", reason: "resume_log_invalid", items: [] });
  if (!items) {
    const planned = await call(undefined, "planner", (limits) =>
      model.plan({ task, maxItems: cfg.maxItems, model: cfg.models.planner, limits }),
    );
    if (!planned.ok)
      return endRun({ outcome: "unknown", reason: planned.result.reason, items: [] });
    const p = parsePlan(planned.reply.output, cfg.maxItems, guards.planValidate);
    if (!p.ok) {
      log.append("plan_invalid", { error: p.error });
      return endRun({ outcome: "unknown", reason: "plan_invalid", items: [] });
    }
    items = p.items;
    log.append("plan", { items });
  }

  const finish = (id: string, outcome: Outcome, reason: string, detail?: unknown): ItemResult => {
    log.append("item_end", { outcome, reason, ...(detail === undefined ? {} : { detail }) }, id);
    return { id, outcome, reason };
  };

  const processItem = async (item: WorkItem): Promise<ItemResult> => {
    const dir = join(runDir, "items", item.id);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    const baseline = snapshot(dir);
    let feedback: string[] = [];
    let sessionId: string | undefined;
    for (let attempt = 0; attempt <= cfg.maxRejections; attempt++) {
      log.append("dispatch", { attempt, model: cfg.models.worker }, item.id);
      const w = await call(item.id, "worker", (limits) =>
        model.work({
          item,
          dir,
          feedback,
          ...(sessionId === undefined ? {} : { resumeSessionId: sessionId }),
          model: cfg.models.worker,
          limits,
          gate: gateFor("worker", dir, item.id),
          shellAllowlist: cfg.shellAllowlist,
        }),
      );
      if (!w.ok) return finish(item.id, w.result.outcome, w.result.reason);
      sessionId = w.reply.sessionId;
      log.append(
        "worker_result",
        { attempt, claim: String(w.reply.detail ?? "").slice(0, 200) },
        item.id,
      );

      const after = snapshot(dir);
      const diff = diffSnapshots(baseline, after);
      if (guards.noChangeCheck && diff === "") return finish(item.id, "failed", "no_changes");
      if (guards.acceptanceCheck) {
        const missing = checkAcceptance(after, item);
        if (missing.length > 0)
          return finish(item.id, "failed", "acceptance_check_failed", missing);
      }

      const shown =
        diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS)}\n[diff truncated]` : diff;
      const r = await call(item.id, "reviewer", (limits) =>
        model.review({
          packet: {
            item: { id: item.id, title: item.title, instructions: item.instructions },
            acceptance: item.acceptance,
            diff: shown,
          },
          dir,
          model: cfg.models.reviewer,
          limits,
          gate: gateFor("reviewer", dir, item.id),
        }),
      );
      if (!r.ok) return finish(item.id, r.result.outcome, r.result.reason);
      const parsed = VerdictSchema.safeParse(r.reply.output);
      const verdict: Verdict | undefined = parsed.success
        ? parsed.data
        : guards.verdictParse
          ? undefined
          : { verdict: "accept" };
      log.append(
        "review",
        {
          attempt,
          verdict: verdict?.verdict ?? "unparseable",
          ...(verdict === undefined ? { detail: String(r.reply.detail ?? "").slice(0, 300) } : {}),
        },
        item.id,
      );
      if (verdict === undefined) return finish(item.id, "unknown", "review_unparseable");
      if (verdict.verdict === "accept") return finish(item.id, "done", "accepted");
      if (verdict.verdict === "cannot-tell")
        return finish(item.id, "unknown", "reviewer_cannot_tell");
      feedback = verdict.reasons;
    }
    return finish(item.id, "failed", "rejected");
  };

  const queue = items.filter((i) => !prior.ended.has(i.id));
  const results = new Map<string, ItemResult>(prior.ended);
  const worker = async (): Promise<void> => {
    for (let it = queue.shift(); it !== undefined; it = queue.shift()) {
      try {
        results.set(it.id, await processItem(it));
      } catch (e) {
        results.set(
          it.id,
          finish(it.id, "unknown", "harness_error", String(e instanceof Error ? e.message : e)),
        );
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, cfg.concurrency) }, worker));

  const ordered = items.map(
    (i) => results.get(i.id) ?? { id: i.id, outcome: "unknown" as Outcome, reason: "not_run" },
  );
  return endRun({ ...summarizeRun(ordered), items: ordered });
}
