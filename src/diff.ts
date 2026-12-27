import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MAX_BYTES = 256 * 1024;

export type Snapshot = Map<string, string>;

export function snapshot(root: string): Snapshot {
  const out: Snapshot = new Map();
  const walk = (rel: string): void => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      const r = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(r);
      else if (entry.isSymbolicLink()) out.set(r, "[symlink]");
      else if (entry.isFile()) {
        const size = lstatSync(join(root, r)).size;
        out.set(
          r,
          size > MAX_BYTES ? `[file over ${MAX_BYTES} bytes]` : readFileSync(join(root, r), "utf8"),
        );
      }
    }
  };
  walk("");
  return out;
}

function hunk(a: string[], b: string[]): string[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s += 1;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e])
    e += 1;
  return [
    ...a.slice(s, a.length - e).map((l) => `-${l}`),
    ...b.slice(s, b.length - e).map((l) => `+${l}`),
  ];
}

// A plain line diff (common prefix and suffix trimmed). Empty string means no change.
export function diffSnapshots(before: Snapshot, after: Snapshot): string {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const parts: string[] = [];
  for (const p of paths) {
    const a = before.get(p);
    const b = after.get(p);
    if (a === b) continue;
    parts.push(`--- ${a === undefined ? "/dev/null" : `a/${p}`}`);
    parts.push(`+++ ${b === undefined ? "/dev/null" : `b/${p}`}`);
    parts.push(...hunk(a === undefined ? [] : a.split("\n"), b === undefined ? [] : b.split("\n")));
  }
  return parts.join("\n");
}
