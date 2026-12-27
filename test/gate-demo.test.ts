import assert from "node:assert/strict";
import { test } from "node:test";
import { gateDenialDemo } from "../examples/gate-denial-demo.js";

test("the offline gate demo shows two denied calls and one allowed call", async () => {
  const lines = await gateDenialDemo();
  const denied = lines.filter((l) => l.startsWith("DENIED"));
  const allowed = lines.filter((l) => l.startsWith("ALLOWED"));
  assert.equal(denied.length, 2, lines.join("\n"));
  assert.equal(allowed.length, 1, lines.join("\n"));
  assert.match(denied[0] ?? "", /Bash .* not in the worker list/);
  assert.match(denied[1] ?? "", /escape\.txt.* outside the item directory/);
  assert.match(allowed[0] ?? "", /hello\.txt/);
  assert.match(lines.at(-1) ?? "", /run outcome: done/);
});
