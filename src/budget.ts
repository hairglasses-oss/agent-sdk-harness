import type { Limits, Usage } from "./types.js";

export function validUsage(u: unknown): u is Usage {
  if (typeof u !== "object" || u === null) return false;
  const { turns, costUsd } = u as Record<string, unknown>;
  return (
    typeof turns === "number" &&
    Number.isInteger(turns) &&
    turns >= 0 &&
    typeof costUsd === "number" &&
    Number.isFinite(costUsd) &&
    costUsd >= 0
  );
}

export class Budget {
  private runTurns = 0;
  private runCost = 0;
  private items = new Map<string, Usage>();

  constructor(
    private readonly runCaps: Limits,
    private readonly itemCaps: Limits,
    private readonly enabled = true,
  ) {}

  restore(itemId: string | undefined, u: Usage): void {
    this.charge(itemId, u);
  }

  charge(itemId: string | undefined, u: Usage): void {
    this.runTurns += u.turns;
    this.runCost += u.costUsd;
    if (itemId === undefined) return;
    const prev = this.items.get(itemId) ?? { turns: 0, costUsd: 0 };
    this.items.set(itemId, { turns: prev.turns + u.turns, costUsd: prev.costUsd + u.costUsd });
  }

  // What a model call may still spend. With the guard off nothing is capped.
  remaining(itemId?: string): Limits {
    if (!this.enabled)
      return { turns: Number.POSITIVE_INFINITY, costUsd: Number.POSITIVE_INFINITY };
    const run = {
      turns: this.runCaps.turns - this.runTurns,
      costUsd: this.runCaps.costUsd - this.runCost,
    };
    if (itemId === undefined) return run;
    const spent = this.items.get(itemId) ?? { turns: 0, costUsd: 0 };
    return {
      turns: Math.min(run.turns, this.itemCaps.turns - spent.turns),
      costUsd: Math.min(run.costUsd, this.itemCaps.costUsd - spent.costUsd),
    };
  }

  // True when a call may not start (cap reached) or the last charge went past a cap.
  exhausted(itemId?: string): boolean {
    const r = this.remaining(itemId);
    return r.turns <= 0 || r.costUsd <= 0;
  }

  exceeded(itemId?: string): boolean {
    const r = this.remaining(itemId);
    return r.turns < 0 || r.costUsd < 0;
  }

  totals(): Usage {
    return { turns: this.runTurns, costUsd: this.runCost };
  }
}
