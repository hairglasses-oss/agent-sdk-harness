import { ScriptedModel } from "../src/fake-model.js";
import { runTask } from "../src/run.js";
import { ACCEPT, config, goodWork, planOf, write } from "./helpers.js";

// Test fixture: runs a two-item plan and kills its own process in the middle of item b.
const runDir = process.argv[2];
if (runDir === undefined) throw new Error("usage: crash-child <runDir>");

const model = new ScriptedModel({
  plan: planOf("a", "b"),
  work: {
    a: goodWork(),
    b: { steps: [write("stale.txt", "partial"), { kill: true }] },
  },
  defaultReview: ACCEPT,
});
await runTask("crash test", runDir, { model, config: config({ concurrency: 1 }) });
