import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Budget } from "../src/budget.js";
import { ScriptedModel } from "../src/fake-model.js";
import { runTask } from "../src/run.js";
import { RunLog, readLog } from "../src/runlog.js";
import { ACCEPT, config, goodWork, planOf, tmp, write } from "./helpers.js";

const child = fileURLToPath(new URL("./crash-child.js", import.meta.url));

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("resume: a run killed mid-item keeps accepted items and redoes only the open one", async (t) => {
  const runDir = join(tmp(t), "run");
  const proc = spawn(process.execPath, [child, runDir], { detached: true, stdio: "ignore" });
  const pid = proc.pid;
  assert.ok(pid !== undefined);
  t.after(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // group already gone
    }
  });
  const [code, signal] = await new Promise<[number | null, string | null]>((res) =>
    proc.on("exit", (c, s) => res([c, s])),
  );
  assert.deepEqual([code, signal], [null, "SIGKILL"], "child was killed mid-run");
  assert.equal(alive(pid), false, "nothing survives the killed run");

  const before = readLog(join(runDir, "run.jsonl")).events;
  assert.equal(
    before.some((e) => e.type === "run_end"),
    false,
  );
  assert.deepEqual(
    before.filter((e) => e.type === "item_end").map((e) => e.itemId),
    ["a"],
  );
  assert.equal(readFileSync(join(runDir, "items", "b", "stale.txt"), "utf8"), "partial");

  const model = new ScriptedModel({
    plan: { output: "must not be asked again" },
    work: {
      a: { steps: [{ throw: "accepted item a must not be redone" }] },
      b: { steps: [write("out.txt", "hello")], claim: "done after resume" },
    },
    defaultReview: ACCEPT,
  });
  const result = await runTask("crash test", runDir, { model, config: config({ concurrency: 1 }) });

  assert.equal(result.outcome, "done");
  assert.equal(model.planCalls, 0, "plan came from the log");
  assert.equal(model.workCalls.get("a"), undefined, "accepted item a was not redone");
  assert.equal(model.workCalls.get("b"), 1);
  assert.equal(
    existsSync(join(runDir, "items", "b", "stale.txt")),
    false,
    "partial work was discarded",
  );
  const events = readLog(join(runDir, "run.jsonl")).events;
  assert.equal(events.filter((e) => e.type === "run_resume").length, 1);
  assert.equal(events.filter((e) => e.type === "run_end").length, 1);
});

test("resume: a finished run returns its recorded result without calling the model", async (t) => {
  const runDir = join(tmp(t), "run");
  const first = new ScriptedModel({
    plan: planOf("a"),
    work: { a: goodWork() },
    defaultReview: ACCEPT,
  });
  const r1 = await runTask("t", runDir, { model: first, config: config() });
  const second = new ScriptedModel({ plan: { output: null }, work: {} });
  const r2 = await runTask("t", runDir, { model: second, config: config() });
  assert.deepEqual(r2, r1);
  assert.equal(second.planCalls, 0);
});

test("a run with one failed and one unknown item ends failed, and says which is which", async (t) => {
  const runDir = join(tmp(t), "run");
  const first = new ScriptedModel({
    plan: planOf("a", "b"),
    work: { a: { steps: [] }, b: { steps: [write("out.txt", "hello")], status: "error" } },
    defaultReview: ACCEPT,
  });
  const r1 = await runTask("t", runDir, { model: first, config: config({ concurrency: 1 }) });
  assert.deepEqual(
    r1.items.map((i) => i.outcome),
    ["failed", "unknown"],
  );
  assert.equal(r1.outcome, "failed");
});

test("run log: a torn last line is skipped, counted, and the next append starts a fresh line", (t) => {
  const path = join(tmp(t), "run.jsonl");
  const log = new RunLog(path);
  log.append("run_start", { task: "x" });
  log.close();
  appendFileSync(path, '{"seq":2,"ts":1,"type":"plan","da');
  assert.deepEqual([readLog(path).events.length, readLog(path).unreadable], [1, 1]);
  const again = new RunLog(path);
  again.append("run_resume", {});
  again.close();
  const { events, unreadable } = readLog(path);
  assert.deepEqual(
    events.map((e) => e.seq),
    [1, 2],
  );
  assert.equal(unreadable, 1);
});

test("run log: unreadable, empty and garbage files give no events", (t) => {
  const path = join(tmp(t), "run.jsonl");
  assert.deepEqual(readLog(path), { events: [], unreadable: 0 });
  writeFileSync(path, "");
  assert.deepEqual(readLog(path), { events: [], unreadable: 0 });
  writeFileSync(path, 'null\n[]\n{"seq":"x","type":1}\n{"seq":1,"type":"plan"}\nnot json\n');
  assert.deepEqual([readLog(path).events.length, readLog(path).unreadable], [0, 5]);
});

test("resume: a plan that fails validation in the log ends unknown instead of replanning", async (t) => {
  const runDir = join(tmp(t), "run");
  const first = new ScriptedModel({
    plan: planOf("a"),
    work: { a: goodWork() },
    defaultReview: ACCEPT,
  });
  await runTask("t", runDir, { model: first, config: config() });
  const path = join(runDir, "run.jsonl");
  const lines = readFileSync(path, "utf8")
    .split("\n")
    .filter((l) => !l.includes('"run_end"'));
  writeFileSync(
    path,
    `${lines.map((l) => (l.includes('"type":"plan"') ? l.replace('"id":"a"', '"id":"../a"') : l)).join("\n")}\n`,
  );
  const second = new ScriptedModel({ plan: planOf("a"), work: {} });
  const r = await runTask("t", runDir, { model: second, config: config() });
  assert.deepEqual([r.outcome, r.reason], ["unknown", "resume_log_invalid"]);
  assert.equal(second.planCalls, 0);
});

test("budget: spend restored from the log counts against the caps", () => {
  const b = new Budget({ turns: 10, costUsd: 1 }, { turns: 5, costUsd: 0.5 });
  b.restore(undefined, { turns: 1, costUsd: 0.1 });
  b.restore("a", { turns: 5, costUsd: 0.2 });
  assert.equal(b.exhausted("a"), true);
  assert.equal(b.exhausted("b"), false);
  assert.deepEqual(b.remaining("b"), { turns: 4, costUsd: 0.5 });
});
