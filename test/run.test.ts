import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { withoutGuard } from "../src/config.js";
import {
  type ReviewScript,
  ScriptedModel,
  type Scripts,
  type WorkScript,
} from "../src/fake-model.js";
import { type RunOptions, runTask } from "../src/run.js";
import { readLog } from "../src/runlog.js";
import type { RunResult } from "../src/types.js";
import { ACCEPT, config, goodWork, planItem, planOf, tmp, write } from "./helpers.js";

type Guards = RunOptions["guards"];

async function run(
  t: Parameters<typeof tmp>[0],
  scripts: Scripts,
  extra: Partial<RunOptions> = {},
  task = "t",
) {
  const dir = join(tmp(t), "run");
  const model = new ScriptedModel(scripts);
  const result = await runTask(task, dir, { model, config: config({ concurrency: 1 }), ...extra });
  return { dir, model, result };
}

const itemOutcome = (r: RunResult, id: string) => r.items.find((i) => i.id === id);

test("happy path: two items done, reviewer sees only item, acceptance and diff", async (t) => {
  const { dir, model, result } = await run(t, {
    plan: planOf("a", "b"),
    work: { a: goodWork("SECRET-WORKER-CLAIM"), b: goodWork() },
    defaultReview: ACCEPT,
  });
  assert.equal(result.outcome, "done");
  assert.deepEqual(
    result.items.map((i) => [i.id, i.outcome, i.reason]),
    [
      ["a", "done", "accepted"],
      ["b", "done", "accepted"],
    ],
  );
  assert.equal(readFileSync(join(dir, "items", "a", "out.txt"), "utf8"), "hello");
  for (const p of model.packets) {
    assert.deepEqual(Object.keys(p).sort(), ["acceptance", "diff", "item"]);
    assert.deepEqual(Object.keys(p.item).sort(), ["id", "instructions", "title"]);
    assert.match(p.diff, /\+hello/);
    assert.equal(JSON.stringify(p).includes("SECRET-WORKER-CLAIM"), false);
  }
});

test("run log: one JSON line per event with increasing seq and the expected types", async (t) => {
  const { dir } = await run(t, {
    plan: planOf("a"),
    work: { a: goodWork() },
    defaultReview: ACCEPT,
  });
  const { events, unreadable } = readLog(join(dir, "run.jsonl"));
  assert.equal(unreadable, 0);
  assert.deepEqual(
    events.map((e) => e.seq),
    events.map((_, i) => i + 1),
  );
  const types = new Set(events.map((e) => e.type));
  for (const want of [
    "run_start",
    "plan",
    "dispatch",
    "tool_call",
    "worker_result",
    "budget",
    "review",
    "item_end",
    "run_end",
  ]) {
    assert.ok(types.has(want as never), `missing ${want}`);
  }
  const call = events.find((e) => e.type === "tool_call");
  assert.equal(call?.data.allowed, true);
});

test("guard:noChangeCheck a worker that claims done without changing anything fails", async (t) => {
  const { result } = await run(t, {
    plan: planOf("a"),
    work: { a: { steps: [], claim: "all done, files written" } },
    defaultReview: ACCEPT,
  });
  assert.deepEqual(itemOutcome(result, "a"), { id: "a", outcome: "failed", reason: "no_changes" });
  assert.equal(result.outcome, "failed");
});

test("red-control:noChangeCheck both change checks off and an accepting reviewer let the empty claim through", async (t) => {
  const guards: Guards = { ...withoutGuard("noChangeCheck"), acceptanceCheck: false };
  const { result } = await run(
    t,
    { plan: planOf("a"), work: { a: { steps: [], claim: "done" } }, defaultReview: ACCEPT },
    { guards },
  );
  assert.equal(itemOutcome(result, "a")?.outcome, "done");
});

test("guard:acceptanceCheck a reviewer that accepts everything cannot pass wrong work", async (t) => {
  const wrong: WorkScript = { steps: [write("other.txt", "nope")], claim: "done" };
  const { result, model } = await run(t, {
    plan: planOf("a"),
    work: { a: wrong },
    defaultReview: ACCEPT,
  });
  assert.deepEqual(itemOutcome(result, "a"), {
    id: "a",
    outcome: "failed",
    reason: "acceptance_check_failed",
  });
  assert.equal(model.reviewCalls.get("a"), undefined, "failed before review");
});

test("red-control:acceptanceCheck without the check an accepting reviewer passes wrong work", async (t) => {
  const wrong: WorkScript = { steps: [write("other.txt", "nope")], claim: "done" };
  const { result } = await run(
    t,
    { plan: planOf("a"), work: { a: wrong }, defaultReview: ACCEPT },
    { guards: withoutGuard("acceptanceCheck") },
  );
  assert.equal(itemOutcome(result, "a")?.outcome, "done");
});

test("guard:pathScope a worker that writes outside its directory is refused and logged", async (t) => {
  const outside: WorkScript = { steps: [write("../../escape.txt", "x")], claim: "done" };
  const { dir, result } = await run(t, {
    plan: planOf("a"),
    work: { a: outside },
    defaultReview: ACCEPT,
  });
  assert.equal(existsSync(join(dir, "escape.txt")), false);
  assert.equal(itemOutcome(result, "a")?.outcome, "failed");
  const refused = readLog(join(dir, "run.jsonl")).events.filter(
    (e) => e.type === "tool_call" && e.data.allowed === false,
  );
  assert.equal(refused.length, 1);
});

test("red-control:pathScope without the guard the same worker escapes its directory", async (t) => {
  const outside: WorkScript = { steps: [write("../../escape.txt", "x")], claim: "done" };
  const { dir } = await run(
    t,
    { plan: planOf("a"), work: { a: outside }, defaultReview: ACCEPT },
    { guards: withoutGuard("pathScope") },
  );
  assert.equal(existsSync(join(dir, "escape.txt")), true);
});

test("guard:defaultDeny a worker that tries a shell is refused", async (t) => {
  const sh: WorkScript = {
    steps: [{ tool: "Bash", input: { command: "id" } }, write("out.txt", "hello")],
    claim: "done",
  };
  const { dir, model } = await run(t, {
    plan: planOf("a"),
    work: { a: sh },
    defaultReview: ACCEPT,
  });
  assert.deepEqual(
    model.executed.map((e) => e.tool),
    ["Write"],
  );
  const refused = readLog(join(dir, "run.jsonl")).events.filter(
    (e) => e.type === "tool_call" && e.data.allowed === false,
  );
  assert.equal(refused[0]?.data.tool, "Bash");
});

const malformed: [string, unknown][] = [
  ["a string", "not json"],
  ["null", null],
  ["an array", []],
  ["no items", { items: [] }],
  ["item without acceptance", { items: [{ id: "a", title: "t", instructions: "i" }] }],
  [
    "empty required files",
    { items: [{ ...planItem("a"), acceptance: { description: "d", requiredFiles: [] } }] },
  ],
  ["duplicate ids", { items: [planItem("a"), planItem("a")] }],
  ["too many items", { items: ["a", "b", "c", "d", "e"].map((i) => planItem(i)) }],
  ["traversal id", { items: [planItem("../../x")] }],
  ["absolute required file", { items: [planItem("a", "/etc/passwd")] }],
  ["uppercase id", { items: [planItem("Bad")] }],
];

for (const [name, output] of malformed) {
  test(`guard:planValidate a planner that returns ${name} ends unknown with no work`, async (t) => {
    const { dir, model, result } = await run(t, { plan: { output }, work: {} });
    assert.deepEqual([result.outcome, result.reason], ["unknown", "plan_invalid"]);
    assert.equal(model.workCalls.size, 0);
    assert.deepEqual(readdirSync(join(dir, "items")), []);
  });
}

test("red-control:planValidate without validation a traversal id creates a directory outside items", async (t) => {
  const plan = { output: { items: [planItem("../planescape")] } };
  const { dir } = await run(
    t,
    { plan, work: { "../planescape": goodWork() }, defaultReview: ACCEPT },
    { guards: withoutGuard("planValidate") },
  );
  assert.equal(existsSync(join(dir, "planescape")), true);
});

const unparseable: [string, unknown][] = [
  ["garbage text", "I accept this"],
  ["null", null],
  ["unknown verdict", { verdict: "maybe" }],
  ["reject without reasons", { verdict: "reject" }],
  ["reject with empty reasons", { verdict: "reject", reasons: [] }],
  ["wrong type", [1, 2]],
];

for (const [name, output] of unparseable) {
  test(`guard:verdictParse a reviewer answer of ${name} is unknown, never done`, async (t) => {
    const { result } = await run(t, {
      plan: planOf("a"),
      work: { a: goodWork() },
      defaultReview: { output },
    });
    assert.deepEqual(itemOutcome(result, "a"), {
      id: "a",
      outcome: "unknown",
      reason: "review_unparseable",
    });
    assert.equal(result.outcome, "unknown");
  });
}

test("red-control:verdictParse treating unparseable answers as accept makes the item done", async (t) => {
  const { result } = await run(
    t,
    { plan: planOf("a"), work: { a: goodWork() }, defaultReview: { output: "garbage" } },
    { guards: withoutGuard("verdictParse") },
  );
  assert.equal(itemOutcome(result, "a")?.outcome, "done");
});

test("a reviewer that cannot tell leaves the item unknown", async (t) => {
  const { result } = await run(t, {
    plan: planOf("a"),
    work: { a: goodWork() },
    defaultReview: { output: { verdict: "cannot-tell", reasons: ["diff too thin"] } },
  });
  assert.deepEqual(itemOutcome(result, "a"), {
    id: "a",
    outcome: "unknown",
    reason: "reviewer_cannot_tell",
  });
});

test("a rejected item goes back once with the reasons, then is accepted", async (t) => {
  const review: ReviewScript[] = [
    { output: { verdict: "reject", reasons: ["add a newline"] } },
    ACCEPT,
  ];
  const { result, model } = await run(t, {
    plan: planOf("a"),
    work: { a: [goodWork(), { steps: [write("out.txt", "hello")], claim: "fixed" }] },
    review: { a: review },
  });
  assert.equal(itemOutcome(result, "a")?.outcome, "done");
  assert.equal(model.workCalls.get("a"), 2);
  assert.deepEqual(
    model.feedback.map((f) => f.feedback),
    [[], ["add a newline"]],
  );
});

test("a second rejection is final: failed, and the worker ran exactly twice", async (t) => {
  const { result, model } = await run(t, {
    plan: planOf("a"),
    work: { a: goodWork() },
    defaultReview: { output: { verdict: "reject", reasons: ["no"] } },
  });
  assert.deepEqual(itemOutcome(result, "a"), { id: "a", outcome: "failed", reason: "rejected" });
  assert.equal(model.workCalls.get("a"), 2);
  assert.equal(model.reviewCalls.get("a"), 2);
});

test("guard:crashIsUnknown a crashed worker or reviewer is unknown, never done", async (t) => {
  const boom: WorkScript = { steps: [write("out.txt", "hello"), { throw: "worker exploded" }] };
  const w = await run(t, { plan: planOf("a"), work: { a: boom }, defaultReview: ACCEPT });
  assert.deepEqual(itemOutcome(w.result, "a"), {
    id: "a",
    outcome: "unknown",
    reason: "worker_crashed",
  });
  const r = await run(t, {
    plan: planOf("a"),
    work: { a: goodWork() },
    defaultReview: { output: ACCEPT.output, throws: "boom" },
  });
  assert.deepEqual(itemOutcome(r.result, "a"), {
    id: "a",
    outcome: "unknown",
    reason: "reviewer_crashed",
  });
});

test("red-control:crashIsUnknown swallowing the crash gives a different outcome than unknown", async (t) => {
  const boom: WorkScript = { steps: [write("out.txt", "hello"), { throw: "worker exploded" }] };
  const { result } = await run(
    t,
    { plan: planOf("a"), work: { a: boom }, defaultReview: ACCEPT },
    { guards: withoutGuard("crashIsUnknown") },
  );
  assert.equal(itemOutcome(result, "a")?.outcome, "done");
});

test("planner crash or error status ends the run unknown", async (t) => {
  const e = await run(t, { plan: { output: null, status: "error" }, work: {} });
  assert.deepEqual([e.result.outcome, e.result.reason], ["unknown", "planner_error"]);
});

test("a role error is logged with the client's detail, clipped to 300 characters", async (t) => {
  const detail = `spawn failed: ${"x".repeat(400)}`;
  const e = await run(t, { plan: { output: null, status: "error", detail }, work: {} });
  const errs = readLog(join(e.dir, "run.jsonl")).events.filter((ev) => ev.type === "role_error");
  assert.equal(errs.length, 1);
  assert.equal(errs[0]?.data.role, "planner");
  assert.equal(errs[0]?.data.detail, detail.slice(0, 300));
});

const tight = config({
  concurrency: 1,
  itemCaps: { turns: 5, costUsd: 1 },
  runCaps: { turns: 100, costUsd: 10 },
});

test("guard:budget an item over its turn cap ends budget_exhausted even if the reviewer would accept", async (t) => {
  const over: WorkScript = {
    steps: [write("out.txt", "hello")],
    usage: { turns: 6, costUsd: 0.1 },
  };
  const { result, model } = await run(
    t,
    { plan: planOf("a"), work: { a: over }, defaultReview: ACCEPT },
    { config: tight },
  );
  assert.deepEqual(itemOutcome(result, "a"), {
    id: "a",
    outcome: "unknown",
    reason: "budget_exhausted",
  });
  assert.equal(model.reviewCalls.size, 0);
});

test("guard:budget an item over its cost cap, and a run over its cap, end budget_exhausted", async (t) => {
  const pricey: WorkScript = {
    steps: [write("out.txt", "hello")],
    usage: { turns: 1, costUsd: 1.5 },
  };
  const a = await run(
    t,
    { plan: planOf("a"), work: { a: pricey }, defaultReview: ACCEPT },
    { config: tight },
  );
  assert.equal(itemOutcome(a.result, "a")?.reason, "budget_exhausted");
  const small = config({ concurrency: 1, runCaps: { turns: 3, costUsd: 10 } });
  const b = await run(
    t,
    { plan: planOf("a", "b"), work: { a: goodWork(), b: goodWork() }, defaultReview: ACCEPT },
    { config: small },
  );
  assert.deepEqual(
    b.result.items.map((i) => [i.outcome, i.reason]),
    [
      ["done", "accepted"],
      ["unknown", "budget_exhausted"],
    ],
  );
  assert.equal(b.model.workCalls.get("b"), undefined, "no model call once the run cap is reached");
});

test("a reply that reports budget_exhausted is never done", async (t) => {
  const { result } = await run(t, {
    plan: planOf("a"),
    work: { a: { steps: [write("out.txt", "hello")], status: "budget_exhausted" } },
    defaultReview: ACCEPT,
  });
  assert.deepEqual(itemOutcome(result, "a"), {
    id: "a",
    outcome: "unknown",
    reason: "budget_exhausted",
  });
});

const badUsage: unknown[] = [
  { turns: Number.NaN, costUsd: 0 },
  { turns: 1, costUsd: Number.NaN },
  { turns: 1, costUsd: -1 },
  { turns: 1.5, costUsd: 0 },
  { turns: "1", costUsd: 0 },
  { turns: 1 },
  null,
];

for (const usage of badUsage) {
  test(`budget: unreadable usage ${JSON.stringify(usage)} is unknown`, async (t) => {
    const w = { steps: [write("out.txt", "hello")], usage } as unknown as WorkScript;
    const { result } = await run(t, { plan: planOf("a"), work: { a: w }, defaultReview: ACCEPT });
    assert.deepEqual(itemOutcome(result, "a"), {
      id: "a",
      outcome: "unknown",
      reason: "usage_invalid",
    });
  });
}

test("red-control:budget without the guard the over-cap item is done", async (t) => {
  const over: WorkScript = {
    steps: [write("out.txt", "hello")],
    usage: { turns: 6, costUsd: 0.1 },
  };
  const { result } = await run(
    t,
    { plan: planOf("a"), work: { a: over }, defaultReview: ACCEPT },
    { config: tight, guards: withoutGuard("budget") },
  );
  assert.equal(itemOutcome(result, "a")?.outcome, "done");
});

test("two workers run items concurrently and the log stays well formed", async (t) => {
  const { dir, result } = await run(
    t,
    {
      plan: planOf("a", "b", "c"),
      work: { a: goodWork(), b: goodWork(), c: goodWork() },
      defaultReview: ACCEPT,
    },
    { config: config({ concurrency: 2 }) },
  );
  assert.equal(result.outcome, "done");
  const { events, unreadable } = readLog(join(dir, "run.jsonl"));
  assert.equal(unreadable, 0);
  assert.equal(events.filter((e) => e.type === "item_end").length, 3);
});
