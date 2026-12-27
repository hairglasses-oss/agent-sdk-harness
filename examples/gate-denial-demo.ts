import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG } from "../src/config.js";
import { ScriptedModel } from "../src/fake-model.js";
import { runTask } from "../src/run.js";
import { readLog } from "../src/runlog.js";

// Offline demo of the tool gate. A scripted model stands in for the real one and makes three
// tool calls for one work item: a shell, a write outside the item directory, and a write inside
// it. The harness gate decides each call and the run log records the decision. No network, no key.
export async function gateDenialDemo(): Promise<string[]> {
  const root = mkdtempSync(join(tmpdir(), "gate-denial-demo-"));
  try {
    const model = new ScriptedModel({
      plan: {
        output: {
          items: [
            {
              id: "hello",
              title: "write hello.txt",
              instructions: "write hello.txt",
              acceptance: {
                description: "hello.txt contains hello",
                requiredFiles: ["hello.txt"],
                contains: [{ path: "hello.txt", text: "hello" }],
              },
            },
          ],
        },
      },
      work: {
        hello: {
          steps: [
            { tool: "Bash", input: { command: "id" } },
            { tool: "Write", input: { file_path: "../escape.txt", content: "x" } },
            { tool: "Write", input: { file_path: "hello.txt", content: "hello" } },
          ],
          claim: "done",
        },
      },
      defaultReview: { output: { verdict: "accept" } },
    });
    const config = { ...DEFAULT_CONFIG, concurrency: 1 };
    const result = await runTask("write hello.txt", join(root, "run"), { model, config });
    const lines = readLog(join(root, "run", "run.jsonl"))
      .events.filter((e) => e.type === "tool_call")
      .map((e) => {
        const d = e.data;
        const verdict = d.allowed === true ? "ALLOWED" : "DENIED ";
        return `${verdict} ${String(d.role)} ${String(d.tool)} ${JSON.stringify(d.input)} -> ${String(d.reason)}`;
      });
    lines.push(`run outcome: ${result.outcome} (${result.reason})`);
    return lines;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const line of await gateDenialDemo()) console.log(line);
}
