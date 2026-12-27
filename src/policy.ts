import { lstatSync, realpathSync, type Stats } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { ALL_GUARDS, type Guards } from "./config.js";
import type { Decision, Role } from "./types.js";

export const RUN_TOOL = "mcp__harness__run_allowed";

const WORKER_TOOLS: readonly string[] = ["Read", "Write", "Edit", "Glob", "Grep", RUN_TOOL];

// Closed tool list per role. Anything not listed is denied, and so is a role not named here:
// the last line fails the build when a role is added to the union without a branch, and
// returns no tools at run time for a string that is not a role at all.
export function toolsFor(role: Role, guards: Guards = ALL_GUARDS): readonly string[] {
  if (role === "planner") return [];
  if (role === "reviewer") return guards.reviewerReadOnly ? ["Read", "Glob", "Grep"] : WORKER_TOOLS;
  if (role === "worker") return WORKER_TOOLS;
  return noTools(role);
}

function noTools(_unnamedRole: never): readonly string[] {
  return [];
}

const PATH_KEYS: Record<string, { key: string; required: boolean }> = {
  Read: { key: "file_path", required: true },
  Write: { key: "file_path", required: true },
  Edit: { key: "file_path", required: true },
  Glob: { key: "path", required: false },
  Grep: { key: "path", required: false },
};

// Tools that are on a role list, are not RUN_TOOL, and take no path. Every tool on a list needs
// a PATH_KEYS entry or a name here; with path scoping on, a listed tool with neither is denied.
// Empty today: all five built-in tools take a path, and RUN_TOOL has its own branch in decide.
const PATH_FREE: ReadonlySet<string> = new Set<string>();

// The Grep glob maps to rg --glob, where spaces and commas outside braces separate patterns and
// a leading "!" negates one. Check each piece: refuse an absolute one or any ".." in it.
function grepGlobLeavesDir(glob: string): boolean {
  return glob
    .split(/[\s,]+/)
    .map((piece) => piece.replace(/^[!{]+/, ""))
    .some((piece) => isAbsolute(piece) || piece.includes(".."));
}

function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

// True when p, resolved against dir, stays inside dir, symlinks included.
// Walks the path one component at a time with lstat, so a link is seen even when
// its target does not exist. A link that cannot be resolved (dangling, a loop) is
// refused, because a write through it could create a file at the target. Components
// that do not exist yet are new names inside the last real directory and are allowed.
export function insideDir(dir: string, p: string): boolean {
  if (p.includes("\0")) return false;
  const root = realpathSync(dir);
  const target = resolve(root, p);
  if (!within(root, target)) return false;
  let current = root;
  for (const part of relative(root, target).split(sep)) {
    if (part === "") continue;
    const next = join(current, part);
    let info: Stats;
    try {
      info = lstatSync(next);
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ENOENT";
    }
    if (info.isSymbolicLink()) {
      try {
        current = realpathSync(next);
      } catch {
        return false;
      }
      if (!within(root, current)) return false;
    } else {
      current = next;
    }
  }
  return true;
}

const SAFE_ARG = /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/;

// With dir, every argument after the allowed prefix must also stay inside dir, symlinks
// included: `node --check link.js` would otherwise print lines of a file the link points to.
export function shellDecision(argv: unknown, allowlist: string[][], dir?: string): Decision {
  if (!Array.isArray(argv) || argv.length === 0 || !argv.every((a) => typeof a === "string")) {
    return { allow: false, reason: "argv must be a non-empty string array" };
  }
  const args = argv as string[];
  const prefix = allowlist.find((p) => p.length <= args.length && p.every((s, i) => args[i] === s));
  if (!prefix) return { allow: false, reason: "command is not on the allowlist" };
  for (const a of args.slice(prefix.length)) {
    if (!SAFE_ARG.test(a) || a.split("/").includes("..")) {
      return { allow: false, reason: "argument outside the safe pattern" };
    }
    if (dir !== undefined && !insideDir(dir, a)) {
      return { allow: false, reason: "argument is outside the item directory" };
    }
  }
  return { allow: true, reason: "allowlisted command" };
}

export interface PolicyOptions {
  role: Role;
  dir: string;
  shellAllowlist: string[][];
  guards?: Guards;
  // Replaces the role list. For tests that need a listed tool the built-in lists do not contain.
  tools?: readonly string[];
}

export function decide(tool: string, input: unknown, opts: PolicyOptions): Decision {
  const guards = opts.guards ?? ALL_GUARDS;
  const listed = (opts.tools ?? toolsFor(opts.role, guards)).includes(tool);
  if (!listed && guards.defaultDeny) {
    return { allow: false, reason: `tool ${tool} is not in the ${opts.role} list` };
  }
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { allow: false, reason: "tool input must be an object" };
  }
  const args = input as Record<string, unknown>;
  if (tool === RUN_TOOL) {
    if (!guards.shellAllowlist) return { allow: true, reason: "allowlist guard off" };
    return shellDecision(args.argv, opts.shellAllowlist, guards.pathScope ? opts.dir : undefined);
  }
  const spec = Object.hasOwn(PATH_KEYS, tool) ? PATH_KEYS[tool] : undefined;
  if (!guards.pathScope) return { allow: true, reason: "path scope guard off" };
  if (!spec) {
    if (!listed) return { allow: true, reason: "default deny guard off" };
    if (PATH_FREE.has(tool)) return { allow: true, reason: "listed tool that takes no path" };
    return { allow: false, reason: `tool ${tool} has no path rule` };
  }
  const pattern = args.pattern;
  if (
    tool === "Glob" &&
    typeof pattern === "string" &&
    (isAbsolute(pattern) || pattern.includes(".."))
  ) {
    return { allow: false, reason: "glob pattern leaves the item directory" };
  }
  if (tool === "Grep" && args.glob !== undefined) {
    if (typeof args.glob !== "string") return { allow: false, reason: "glob must be a string" };
    if (grepGlobLeavesDir(args.glob)) {
      return { allow: false, reason: "glob pattern leaves the item directory" };
    }
  }
  const value = args[spec.key];
  if (value === undefined && !spec.required) return { allow: true, reason: "defaults to item dir" };
  if (typeof value !== "string" || value.length === 0) {
    return { allow: false, reason: `${spec.key} must be a non-empty string` };
  }
  if (!insideDir(opts.dir, value)) {
    return { allow: false, reason: `${spec.key} is outside the item directory` };
  }
  return { allow: true, reason: "inside item directory" };
}
