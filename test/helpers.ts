import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { DEFAULT_CONFIG, type HarnessConfig } from "../src/config.js";
import type { PlanScript, Step, WorkScript } from "../src/fake-model.js";

export function tmp(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function planItem(id: string, file = "out.txt", text = "hello") {
  return {
    id,
    title: `item ${id}`,
    instructions: `write ${file}`,
    acceptance: {
      description: `${file} contains ${text}`,
      requiredFiles: [file],
      contains: [{ path: file, text }],
    },
  };
}

export function planOf(...ids: string[]): PlanScript {
  return { output: { items: ids.map((id) => planItem(id)) } };
}

export const write = (file: string, content: string): Step => ({
  tool: "Write",
  input: { file_path: file, content },
});

export const goodWork = (claim = "done"): WorkScript => ({
  steps: [write("out.txt", "hello")],
  claim,
});

export const ACCEPT = { output: { verdict: "accept" } };

export function config(over: Partial<HarnessConfig> = {}): HarnessConfig {
  return { ...DEFAULT_CONFIG, ...over };
}
