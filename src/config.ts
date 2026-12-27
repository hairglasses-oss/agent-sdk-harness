import type { Limits } from "./types.js";

export const GUARD_NAMES = [
  "defaultDeny",
  "pathScope",
  "shellAllowlist",
  "reviewerReadOnly",
  "planValidate",
  "noChangeCheck",
  "acceptanceCheck",
  "verdictParse",
  "budget",
  "crashIsUnknown",
] as const;

export type GuardName = (typeof GUARD_NAMES)[number];
export type Guards = Record<GuardName, boolean>;

export const ALL_GUARDS: Guards = Object.fromEntries(GUARD_NAMES.map((g) => [g, true])) as Guards;

export function withoutGuard(name: GuardName): Guards {
  return { ...ALL_GUARDS, [name]: false };
}

export interface HarnessConfig {
  models: { planner: string; worker: string; reviewer: string };
  maxItems: number;
  concurrency: number;
  maxRejections: number;
  runCaps: Limits;
  itemCaps: Limits;
  shellAllowlist: string[][];
}

// Example defaults only: SDK aliases (opus, sonnet, haiku), not pinned model ids. The caller sets the model per role.
export const DEFAULT_CONFIG: HarnessConfig = {
  models: { planner: "opus", worker: "sonnet", reviewer: "sonnet" },
  maxItems: 4,
  concurrency: 2,
  maxRejections: 1,
  runCaps: { turns: 120, costUsd: 5 },
  itemCaps: { turns: 30, costUsd: 1 },
  shellAllowlist: [["node", "--check"]],
};
