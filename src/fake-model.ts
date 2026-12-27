import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type {
  ModelClient,
  ModelReply,
  PlanRequest,
  ReplyStatus,
  ReviewPacket,
  ReviewRequest,
  Usage,
  WorkRequest,
} from "./types.js";

export type Step =
  { tool: string; input: Record<string, unknown> } | { throw: string } | { kill: true };

export interface WorkScript {
  steps: Step[];
  claim?: string;
  usage?: Usage;
  status?: ReplyStatus;
  sessionId?: string;
}

export interface ReviewScript {
  output: unknown;
  usage?: Usage;
  status?: ReplyStatus;
  throws?: string;
}

export interface PlanScript {
  output: unknown;
  usage?: Usage;
  status?: ReplyStatus;
  detail?: string;
}

type Many<T> = T | T[];

const DEFAULT_USAGE: Usage = { turns: 1, costUsd: 0.01 };

function pick<T>(m: Many<T>, n: number): T {
  if (!Array.isArray(m)) return m;
  const v = m[Math.min(n, m.length - 1)];
  if (v === undefined) throw new Error("empty script list");
  return v;
}

function bump(map: Map<string, number>, key: string): number {
  const n = map.get(key) ?? 0;
  map.set(key, n + 1);
  return n;
}

export interface Scripts {
  plan: PlanScript;
  work: Record<string, Many<WorkScript>>;
  review?: Record<string, Many<ReviewScript>>;
  defaultReview?: ReviewScript;
}

// Deterministic stand-in for the model. Tool steps go through the same gate the
// real client uses; only Write and Read have effects, nothing here runs a shell.
export class ScriptedModel implements ModelClient {
  planCalls = 0;
  readonly workCalls = new Map<string, number>();
  readonly reviewCalls = new Map<string, number>();
  readonly executed: { itemId: string; tool: string }[] = [];
  readonly packets: ReviewPacket[] = [];
  readonly feedback: { itemId: string; feedback: string[] }[] = [];

  constructor(private readonly scripts: Scripts) {}

  async plan(_req: PlanRequest): Promise<ModelReply> {
    this.planCalls += 1;
    const s = this.scripts.plan;
    return {
      status: s.status ?? "ok",
      output: s.output,
      usage: s.usage ?? DEFAULT_USAGE,
      ...(s.detail === undefined ? {} : { detail: s.detail }),
    };
  }

  async work(req: WorkRequest): Promise<ModelReply> {
    const id = req.item.id;
    const script = this.scripts.work[id];
    if (script === undefined) throw new Error(`no work script for ${id}`);
    const s = pick(script, bump(this.workCalls, id));
    this.feedback.push({ itemId: id, feedback: req.feedback });
    for (const step of s.steps) {
      if ("throw" in step) throw new Error(step.throw);
      if ("kill" in step) process.kill(process.pid, "SIGKILL");
      else this.runStep(req, step.tool, step.input);
    }
    return {
      status: s.status ?? "ok",
      usage: "usage" in s ? (s.usage as Usage) : DEFAULT_USAGE,
      ...(s.claim === undefined ? {} : { detail: s.claim }),
      ...(s.sessionId === undefined ? {} : { sessionId: s.sessionId }),
    };
  }

  private runStep(req: WorkRequest, tool: string, input: Record<string, unknown>): void {
    if (!req.gate.check(tool, input).allow) return;
    this.executed.push({ itemId: req.item.id, tool });
    const p = input.file_path;
    if (typeof p !== "string") return;
    const target = resolve(req.dir, p);
    if (tool === "Write" && typeof input.content === "string") {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, input.content);
    } else if (tool === "Read") {
      readFileSync(target, "utf8");
    }
  }

  async review(req: ReviewRequest): Promise<ModelReply> {
    const id = req.packet.item.id;
    this.packets.push(req.packet);
    const script = this.scripts.review?.[id] ?? this.scripts.defaultReview;
    if (script === undefined) throw new Error(`no review script for ${id}`);
    const s = pick(script, bump(this.reviewCalls, id));
    if (s.throws !== undefined) throw new Error(s.throws);
    return { status: s.status ?? "ok", output: s.output, usage: s.usage ?? DEFAULT_USAGE };
  }
}
