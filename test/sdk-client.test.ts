import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { GUARD_NAMES } from "../src/config.js";
import { outputSchema, runAllowed, SdkModel } from "../src/sdk-client.js";
import { PlanSchema, VerdictSchema, VerdictWireSchema } from "../src/types.js";
import { tmp } from "./helpers.js";

const allow = [["node", "--check"]];

test("run_allowed runs an allowlisted command in the directory and reports failure", async (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, "good.js"), "const a = 1;\n");
  writeFileSync(join(dir, "bad.js"), "const = ;\n");
  assert.equal((await runAllowed(["node", "--check", "good.js"], dir, allow)).ok, true);
  assert.equal((await runAllowed(["node", "--check", "bad.js"], dir, allow)).ok, false);
});

test("run_allowed refuses without running anything outside the allowlist", async (t) => {
  const dir = tmp(t);
  writeFileSync(join(dir, "marker.js"), "1\n");
  const refused = [["rm", "marker.js"], ["node", "-e", "1"], ["node", "--check", "../x.js"], []];
  for (const argv of refused) {
    const r = await runAllowed(argv, dir, allow);
    assert.equal(r.ok, false, JSON.stringify(argv));
  }
  assert.deepEqual(readdirSync(dir), ["marker.js"]);
});

test("the output schemas convert to JSON Schema offline", () => {
  for (const schema of [PlanSchema, VerdictSchema]) {
    const js = z.toJSONSchema(schema) as Record<string, unknown>;
    assert.ok(js.type === "object" || Array.isArray(js.oneOf) || Array.isArray(js.anyOf));
  }
});

test("the schema sent to Claude Code is one object and names no meta-schema", () => {
  for (const schema of [PlanSchema, VerdictWireSchema]) {
    const sent = outputSchema(schema);
    assert.equal("$schema" in sent, false);
    assert.equal(JSON.stringify(sent).includes("2020-12"), false);
    assert.equal(sent.type, "object");
  }
  assert.throws(() => outputSchema(VerdictSchema), /one object/);
});

test("every answer the reviewer schema allows parses, except a reject without reasons", () => {
  const ok = [
    { verdict: "accept" },
    { verdict: "accept", reasons: [] },
    { verdict: "reject", reasons: ["missing file"] },
    { verdict: "cannot-tell" },
  ];
  for (const answer of ok) {
    assert.equal(VerdictWireSchema.safeParse(answer).success, true, JSON.stringify(answer));
    assert.equal(VerdictSchema.safeParse(answer).success, true, JSON.stringify(answer));
  }
  for (const answer of [{ verdict: "reject" }, { verdict: "reject", reasons: [] }]) {
    assert.equal(VerdictWireSchema.safeParse(answer).success, true, JSON.stringify(answer));
    assert.equal(VerdictSchema.safeParse(answer).success, false, JSON.stringify(answer));
  }
});

test("the live client constructs offline and makes no call until used", () => {
  assert.equal(new SdkModel("/nonexistent") instanceof SdkModel, true);
});

test("every guard has a red-control test in the suite", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const text = readdirSync(here)
    .filter((f) => f.endsWith(".test.js"))
    .map((f) => readFileSync(join(here, f), "utf8"))
    .join("\n");
  // policy.test.ts builds four red-control names from a table; the rest are literal.
  const fromTable = /red-control:\$\{f\.guard\}/.test(text)
    ? ["defaultDeny", "pathScope", "shellAllowlist", "reviewerReadOnly"]
    : [];
  for (const g of GUARD_NAMES) {
    assert.ok(
      text.includes(`red-control:${g}`) || fromTable.includes(g),
      `no red control for ${g}`,
    );
  }
});
