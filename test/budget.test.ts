import assert from "node:assert/strict";
import { test } from "node:test";
import { Budget } from "../src/budget.js";

const big = { turns: 1000, costUsd: 1000 };

test("a call may not start once the run cost cap is exactly reached", () => {
  const b = new Budget({ turns: 100, costUsd: 1 }, big);
  b.charge(undefined, { turns: 1, costUsd: 0.99 });
  assert.equal(b.exhausted(), false);
  b.charge(undefined, { turns: 1, costUsd: 0.01 });
  assert.equal(b.exhausted(), true);
});

test("a call may not start once the item cost cap is exactly reached, other items unaffected", () => {
  const b = new Budget(big, { turns: 100, costUsd: 1 });
  b.charge("a", { turns: 1, costUsd: 1 });
  assert.equal(b.exhausted("a"), true);
  assert.equal(b.exhausted("b"), false);
});

test("a charge past a cost cap is exceeded, at the cap is not", () => {
  const b = new Budget({ turns: 100, costUsd: 1 }, { turns: 100, costUsd: 0.5 });
  b.charge("a", { turns: 1, costUsd: 0.5 });
  assert.equal(b.exceeded("a"), false);
  b.charge("a", { turns: 1, costUsd: 0.01 });
  assert.equal(b.exceeded("a"), true);
  assert.equal(b.exceeded(), false);
});

test("remaining takes the smaller of the run and item cost, and restore recharges", () => {
  const b = new Budget({ turns: 100, costUsd: 2 }, { turns: 100, costUsd: 1 });
  b.restore("a", { turns: 2, costUsd: 0.25 });
  assert.equal(b.remaining("a").costUsd, 0.75);
  assert.equal(b.remaining("a").turns, 98);
  assert.equal(b.remaining().costUsd, 1.75);
  b.charge("b", { turns: 1, costUsd: 1.5 });
  assert.equal(b.remaining("a").costUsd, 0.25);
});

test("a disabled budget caps nothing", () => {
  const b = new Budget({ turns: 1, costUsd: 1 }, { turns: 1, costUsd: 1 }, false);
  b.charge("a", { turns: 50, costUsd: 50 });
  assert.equal(b.remaining("a").costUsd, Number.POSITIVE_INFINITY);
  assert.equal(b.exhausted("a"), false);
});
