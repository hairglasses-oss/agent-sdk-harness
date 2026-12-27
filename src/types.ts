import { z } from "zod";

export type Outcome = "done" | "failed" | "unknown";
export type Role = "planner" | "worker" | "reviewer";

const relPath = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (p) =>
      !p.startsWith("/") &&
      !p.includes("\\") &&
      !p.includes("\0") &&
      !p.split("/").some((s) => s === ".." || s === ""),
    "must be a relative path inside the item directory",
  );

export const AcceptanceSchema = z.object({
  description: z.string().min(1).max(2000),
  requiredFiles: z.array(relPath).min(1).max(20),
  contains: z.array(z.object({ path: relPath, text: z.string().min(1).max(500) })).default([]),
});

export const WorkItemSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, "id must be a short lowercase slug"),
  title: z.string().min(1).max(200),
  instructions: z.string().min(1).max(4000),
  acceptance: AcceptanceSchema,
});

export const PlanSchema = z.object({ items: z.array(WorkItemSchema).min(1) });

export const VerdictSchema = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("accept") }),
  z.object({ verdict: z.literal("reject"), reasons: z.array(z.string().min(1)).min(1) }),
  z.object({
    verdict: z.literal("cannot-tell"),
    reasons: z.array(z.string()).default([]),
  }),
]);

// What the reviewer is asked to return. Claude Code builds a tool from the output schema, and a
// tool input must be one object, so the union above cannot be sent. The answer is still parsed
// with VerdictSchema: a reject without reasons stays unparseable.
export const VerdictWireSchema = z.object({
  verdict: z.enum(["accept", "reject", "cannot-tell"]),
  reasons: z.array(z.string()).optional(),
});

export type Acceptance = z.infer<typeof AcceptanceSchema>;
export type WorkItem = z.infer<typeof WorkItemSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;

export interface Usage {
  turns: number;
  costUsd: number;
}

export interface Limits {
  turns: number;
  costUsd: number;
}

export interface Decision {
  allow: boolean;
  reason: string;
}

export interface ToolGate {
  decide(tool: string, input: unknown): Decision;
  check(tool: string, input: unknown): Decision;
}

export type ReplyStatus = "ok" | "budget_exhausted" | "error";

export interface ModelReply {
  status: ReplyStatus;
  output?: unknown;
  usage: Usage;
  sessionId?: string;
  detail?: string;
}

export interface PlanRequest {
  task: string;
  maxItems: number;
  model: string;
  limits: Limits;
}

export interface WorkRequest {
  item: WorkItem;
  dir: string;
  feedback: string[];
  resumeSessionId?: string;
  model: string;
  limits: Limits;
  gate: ToolGate;
  shellAllowlist: string[][];
}

export interface ReviewPacket {
  item: { id: string; title: string; instructions: string };
  acceptance: Acceptance;
  diff: string;
}

export interface ReviewRequest {
  packet: ReviewPacket;
  dir: string;
  model: string;
  limits: Limits;
  gate: ToolGate;
}

export interface ModelClient {
  plan(req: PlanRequest): Promise<ModelReply>;
  work(req: WorkRequest): Promise<ModelReply>;
  review(req: ReviewRequest): Promise<ModelReply>;
}

export interface ItemResult {
  id: string;
  outcome: Outcome;
  reason: string;
}

export interface RunResult {
  outcome: Outcome;
  reason: string;
  items: ItemResult[];
}
