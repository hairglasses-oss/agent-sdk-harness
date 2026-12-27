import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { DEFAULT_CONFIG } from "./config.js";
import { runTask } from "./run.js";
import { SdkModel } from "./sdk-client.js";

// The only entry point that calls the API. The SDK reads credentials from the
// environment in its standard way; this file never touches them.
const task = process.argv.slice(2).join(" ").trim();
if (task === "") {
  console.error('usage: npm run demo -- "describe the task"');
  process.exit(2);
}
const runDir = resolve("runs", `run-${Date.now()}`);
mkdirSync(runDir, { recursive: true });
const result = await runTask(task, runDir, {
  model: new SdkModel(join(runDir, "items")),
  config: DEFAULT_CONFIG,
});
console.log(JSON.stringify(result, null, 2));
console.log(`run log: ${join(runDir, "run.jsonl")}`);
process.exit(result.outcome === "done" ? 0 : 1);
