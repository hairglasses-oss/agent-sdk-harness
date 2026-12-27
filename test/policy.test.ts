import assert from "node:assert/strict";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ALL_GUARDS, type GuardName, withoutGuard } from "../src/config.js";
import { decide, RUN_TOOL } from "../src/policy.js";
import type { Role } from "../src/types.js";
import { tmp } from "./helpers.js";

const allowlist = [["node", "--check"]];

function setup(t: Parameters<typeof tmp>[0]) {
  const root = tmp(t);
  const dir = join(root, "item");
  mkdirSync(dir);
  const ask = (role: Role, tool: string, input: unknown, off?: GuardName) =>
    decide(tool, input, {
      role,
      dir,
      shellAllowlist: allowlist,
      guards: off ? withoutGuard(off) : ALL_GUARDS,
    });
  return { root, dir, ask };
}

test("guard:pathScope allows writes inside the item directory", (t) => {
  const { ask } = setup(t);
  assert.equal(ask("worker", "Write", { file_path: "a/b.txt", content: "x" }).allow, true);
  assert.equal(ask("worker", "Read", { file_path: "a.txt" }).allow, true);
});

test("guard:pathScope refuses a write outside the item directory", (t) => {
  const { ask, dir, root } = setup(t);
  const outside = [
    "../escape.txt",
    "a/../../escape.txt",
    `${dir}-evil/x.txt`,
    join(root, "escape.txt"),
    "/etc/hosts",
  ];
  for (const p of outside) {
    assert.equal(ask("worker", "Write", { file_path: p, content: "x" }).allow, false, p);
    assert.equal(ask("worker", "Edit", { file_path: p }).allow, false, p);
  }
});

test("guard:pathScope refuses a write through a symlink that leaves the directory", (t) => {
  const { ask, dir, root } = setup(t);
  symlinkSync(root, join(dir, "link"));
  assert.equal(ask("worker", "Write", { file_path: "link/x.txt", content: "x" }).allow, false);
});

test("guard:pathScope refuses wrong-typed and empty path arguments", (t) => {
  const { ask } = setup(t);
  const bad: unknown[] = [
    {},
    { file_path: "" },
    { file_path: 7 },
    { file_path: null },
    { file_path: ["a"] },
    null,
    [],
    "x",
    5,
  ];
  for (const input of bad)
    assert.equal(ask("worker", "Write", input).allow, false, JSON.stringify(input));
  assert.equal(ask("worker", "Glob", { pattern: "/etc/*" }).allow, false);
  assert.equal(ask("worker", "Glob", { pattern: "../*" }).allow, false);
});

test("guard:defaultDeny refuses tools outside the role list", (t) => {
  const { ask } = setup(t);
  for (const tool of [
    "Bash",
    "WebFetch",
    "WebSearch",
    "Agent",
    "NotebookEdit",
    "mcp__other__x",
    "",
  ]) {
    assert.equal(ask("worker", tool, { command: "id" }).allow, false, tool);
  }
  for (const tool of ["Read", "Write", "Glob", "Bash"]) {
    assert.equal(ask("planner", tool, { file_path: "a" }).allow, false, tool);
  }
});

test("guard:reviewerReadOnly lets the reviewer read but never write or run", (t) => {
  const { ask } = setup(t);
  assert.equal(ask("reviewer", "Read", { file_path: "a.txt" }).allow, true);
  for (const tool of ["Write", "Edit", RUN_TOOL, "Bash"]) {
    assert.equal(
      ask("reviewer", tool, { file_path: "a", content: "x", argv: ["node", "--check", "a.js"] })
        .allow,
      false,
      tool,
    );
  }
});

test("guard:shellAllowlist admits only allowlisted argv with safe arguments", (t) => {
  const { ask } = setup(t);
  assert.equal(ask("worker", RUN_TOOL, { argv: ["node", "--check", "a.js"] }).allow, true);
  const refused: unknown[] = [
    { argv: ["rm", "-rf", "."] },
    { argv: ["node", "-e", "1"] },
    { argv: ["node", "--check", "../a.js"] },
    { argv: ["node", "--check", "/etc/passwd"] },
    { argv: ["node", "--check", "a.js;id"] },
    { argv: ["node", "--check", "--import=x"] },
    { argv: ["node"] },
    { argv: [] },
    { argv: "node --check a.js" },
    { argv: ["node", "--check", 5] },
    { argv: null },
    {},
  ];
  for (const input of refused)
    assert.equal(ask("worker", RUN_TOOL, input).allow, false, JSON.stringify(input));
});

const flips: { guard: GuardName; role: Role; tool: string; input: unknown }[] = [
  {
    guard: "pathScope",
    role: "worker",
    tool: "Write",
    input: { file_path: "../x.txt", content: "x" },
  },
  { guard: "defaultDeny", role: "worker", tool: "Bash", input: { command: "id" } },
  {
    guard: "reviewerReadOnly",
    role: "reviewer",
    tool: "Write",
    input: { file_path: "a.txt", content: "x" },
  },
  { guard: "shellAllowlist", role: "worker", tool: RUN_TOOL, input: { argv: ["rm", "-rf", "."] } },
];

for (const f of flips) {
  test(`red-control:${f.guard} removing the guard lets the refused call through`, (t) => {
    const { ask } = setup(t);
    assert.equal(ask(f.role, f.tool, f.input).allow, false, "guard on: refused");
    assert.equal(ask(f.role, f.tool, f.input, f.guard).allow, true, "guard off: allowed");
  });
}
