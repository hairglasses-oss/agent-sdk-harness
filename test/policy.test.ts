import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { ALL_GUARDS, type GuardName, withoutGuard } from "../src/config.js";
import { decide, RUN_TOOL, toolsFor } from "../src/policy.js";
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

test("guard:pathScope refuses a write through a dangling symlink that points outside", (t) => {
  const { ask, dir, root } = setup(t);
  const missing = join(root, "not-yet", "x.txt");
  symlinkSync(missing, join(dir, "dangling"));
  symlinkSync(join(root, "not-yet"), join(dir, "dangling-dir"));
  for (const tool of ["Write", "Edit", "Read"]) {
    assert.equal(ask("worker", tool, { file_path: "dangling", content: "x" }).allow, false, tool);
  }
  assert.equal(
    ask("worker", "Write", { file_path: "dangling-dir/x.txt", content: "x" }).allow,
    false,
  );
  assert.equal(ask("worker", "Write", { file_path: "dangling-dir", content: "x" }).allow, false);
  assert.equal(ask("worker", "Glob", { path: "dangling-dir" }).allow, false);
});

test("guard:pathScope refuses a link loop and a link that cannot be resolved", (t) => {
  const { ask, dir } = setup(t);
  symlinkSync(join(dir, "loop-b"), join(dir, "loop-a"));
  symlinkSync(join(dir, "loop-a"), join(dir, "loop-b"));
  symlinkSync("gone-inside.txt", join(dir, "dangling-inside"));
  for (const p of ["loop-a", "loop-a/x.txt", "dangling-inside", "dangling-inside/x.txt"]) {
    assert.equal(ask("worker", "Write", { file_path: p, content: "x" }).allow, false, p);
  }
});

test("guard:pathScope still allows a symlink that stays inside the directory", (t) => {
  const { ask, dir } = setup(t);
  mkdirSync(join(dir, "real"));
  writeFileSync(join(dir, "real", "a.txt"), "x");
  symlinkSync(join(dir, "real"), join(dir, "abs-link"));
  symlinkSync("real", join(dir, "rel-link"));
  symlinkSync(join("real", "a.txt"), join(dir, "file-link"));
  for (const p of ["abs-link/new.txt", "rel-link/new.txt", "rel-link/sub/new.txt", "file-link"]) {
    assert.equal(ask("worker", "Write", { file_path: p, content: "x" }).allow, true, p);
  }
});

test("guard:pathScope allows a new file in a new subdirectory", (t) => {
  const { ask } = setup(t);
  assert.equal(
    ask("worker", "Write", { file_path: "new/deep/er/x.txt", content: "x" }).allow,
    true,
  );
  assert.equal(ask("worker", "Write", { file_path: "./x.txt", content: "x" }).allow, true);
});

test("guard:pathScope refuses a path below an existing file", (t) => {
  const { ask, dir } = setup(t);
  writeFileSync(join(dir, "f.txt"), "x");
  assert.equal(ask("worker", "Write", { file_path: "f.txt/x", content: "x" }).allow, false);
});

test("red-control:pathScope dangling symlink is allowed when the guard is off", (t) => {
  const { ask, dir, root } = setup(t);
  symlinkSync(join(root, "not-yet", "x.txt"), join(dir, "dangling"));
  assert.equal(ask("worker", "Write", { file_path: "dangling", content: "x" }).allow, false);
  assert.equal(
    ask("worker", "Write", { file_path: "dangling", content: "x" }, "pathScope").allow,
    true,
  );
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

test("guard:defaultDeny gives a role that is not in the union no tools", (t) => {
  const { ask } = setup(t);
  for (const name of ["tester", "Worker", "", "constructor", "__proto__"]) {
    const stray = name as Role;
    assert.deepEqual(toolsFor(stray), [], name);
    assert.deepEqual(toolsFor(stray, withoutGuard("reviewerReadOnly")), [], name);
    for (const tool of ["Read", "Write", "Glob", "Grep", RUN_TOOL]) {
      const d = ask(stray, tool, { file_path: "a.txt", argv: ["node", "--check", "a.js"] });
      assert.equal(d.allow, false, `${name}/${tool}`);
      assert.match(d.reason, /is not in the .* list/);
    }
  }
  assert.deepEqual(toolsFor("worker"), ["Read", "Write", "Edit", "Glob", "Grep", RUN_TOOL]);
  assert.deepEqual(toolsFor("planner"), []);
});

test("guard:pathScope refuses a listed tool that has no path rule", (t) => {
  const { dir } = setup(t);
  const base = { role: "worker" as Role, dir, shellAllowlist: allowlist };
  const listed = [...toolsFor("worker"), "NotebookEdit", "constructor", ""];
  for (const tool of ["NotebookEdit", "constructor", ""]) {
    const d = decide(tool, { notebook_path: "../x.ipynb" }, { ...base, tools: listed });
    assert.equal(d.allow, false, tool);
    assert.match(d.reason, /has no path rule/, tool);
  }
  const off = { ...base, tools: listed, guards: withoutGuard("pathScope") };
  assert.equal(decide("NotebookEdit", { notebook_path: "../x.ipynb" }, off).allow, true);
  const notListed = decide("NotebookEdit", { notebook_path: "a.ipynb" }, base);
  assert.equal(notListed.allow, false);
  assert.match(notListed.reason, /is not in the worker list/);
});

test("guard:pathScope every tool on a role list has a path rule or is the run tool", (t) => {
  const { ask } = setup(t);
  for (const role of ["planner", "worker", "reviewer"] as Role[]) {
    for (const tool of toolsFor(role)) {
      const input = tool === RUN_TOOL ? { argv: ["node", "--check", "a.js"] } : { file_path: "a" };
      const d = ask(role, tool, input);
      assert.equal(d.allow, true, `${role}/${tool}: ${d.reason}`);
      assert.doesNotMatch(d.reason, /no path rule/, `${role}/${tool}`);
    }
  }
});

test("guard:pathScope refuses a Grep glob that names a place outside the directory", (t) => {
  const { ask } = setup(t);
  const refused: unknown[] = [
    "/etc/*",
    "../*",
    "a/../b",
    "*.ts ../x",
    "*.ts,/etc/*",
    "!/etc/x",
    "{/etc/x,y}",
    "*.ts\n/etc/*",
    5,
    null,
    ["*.ts"],
    {},
  ];
  for (const glob of refused) {
    for (const role of ["worker", "reviewer"] as Role[]) {
      const d = ask(role, "Grep", { pattern: "x", glob });
      assert.equal(d.allow, false, `${role} ${JSON.stringify(glob)}`);
    }
  }
  assert.match(ask("worker", "Grep", { pattern: "x", glob: "../*" }).reason, /leaves the item/);
  assert.match(ask("worker", "Grep", { pattern: "x", glob: 5 }).reason, /must be a string/);
  assert.equal(ask("worker", "Grep", { pattern: "x", glob: "../*" }, "pathScope").allow, true);
});

test("guard:pathScope still allows ordinary Grep globs", (t) => {
  const { ask } = setup(t);
  for (const glob of [undefined, "", "*.ts", "*.{ts,tsx}", "src/**/*.js", "*.ts *.js", "!dist/*"]) {
    assert.equal(ask("worker", "Grep", { pattern: "x", glob }).allow, true, String(glob));
  }
  assert.equal(ask("worker", "Grep", { pattern: "x", glob: "*.ts", path: "../" }).allow, false);
});

test("guard:pathScope tools with a path rule behave as before", (t) => {
  const { ask } = setup(t);
  assert.equal(ask("worker", "Glob", {}).allow, true);
  assert.equal(ask("worker", "Grep", { pattern: "x" }).allow, true);
  assert.equal(ask("worker", "Grep", { pattern: "x", path: "../" }).allow, false);
  assert.equal(ask("reviewer", "Read", { file_path: "a.txt" }).allow, true);
  assert.equal(ask("reviewer", "Read", { file_path: "/etc/hosts" }).allow, false);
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

test("guard:shellAllowlist refuses an argument that is a symlink out of the directory", (t) => {
  const { ask, dir, root } = setup(t);
  writeFileSync(join(root, "secret.js"), "not valid js (");
  symlinkSync(join(root, "secret.js"), join(dir, "link.js"));
  symlinkSync(join(root, "gone.js"), join(dir, "dangling.js"));
  for (const p of ["link.js", "dangling.js"]) {
    const d = ask("worker", RUN_TOOL, { argv: ["node", "--check", p] });
    assert.equal(d.allow, false, p);
    assert.match(d.reason, /outside the item directory/);
  }
  writeFileSync(join(dir, "ok.js"), "1");
  symlinkSync("ok.js", join(dir, "ok-link.js"));
  assert.equal(ask("worker", RUN_TOOL, { argv: ["node", "--check", "ok-link.js"] }).allow, true);
  assert.equal(
    ask("worker", RUN_TOOL, { argv: ["node", "--check", "link.js"] }, "pathScope").allow,
    true,
  );
});

test("guard:defaultDeny refuses look-alike and inherited tool names", (t) => {
  const { ask } = setup(t);
  const names = [
    "write",
    "WRITE",
    " Write",
    "Write ",
    "Write\0",
    "Wr\u0131te",
    "mcp__harness__run_allowed ",
    "MCP__HARNESS__RUN_ALLOWED",
    "mcp__harness__run_allowed__x",
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
  ];
  for (const name of names) {
    assert.equal(ask("worker", name, { file_path: "a.txt", content: "x" }).allow, false, name);
    assert.equal(ask("worker", name, { argv: ["node", "--check", "a.js"] }).allow, false, name);
  }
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
