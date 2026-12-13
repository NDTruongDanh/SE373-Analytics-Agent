import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { buildLiveAdapter, loadUcCases, runEval } from "../evals/run.js";
import { summarizeCases, type EvalCaseResult } from "../evals/regression.js";

const tag = process.argv[2];
if (!tag || !/^[a-z0-9-]+$/.test(tag)) throw new Error("Provide a unique lowercase run tag");
const root = process.cwd();
const outputDir = path.join(root, "results", `uc01-${tag}`);
if (existsSync(outputDir)) throw new Error(`Output already exists: ${outputDir}`);
mkdirSync(outputDir, { recursive: true });
const hash = (name: string) => createHash("sha256").update(readFileSync(path.join(root, name))).digest("hex");
const selection = process.argv[3] ?? "all";
if (selection !== "all" && selection !== "new-only") throw new Error("Selection must be all or new-only");
const cases = loadUcCases(root, "uc01").filter((c) => selection === "all" || /^uc01-(3[1-9]|4[0-5])$/.test(c.id));
if (selection === "new-only" && cases.length !== 15) throw new Error("Expected 15 new UC01 cases");
const metadata = {
  gitHead: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  datasetVersion: cases[0]?.datasetVersion,
  caseSelection: selection,
  fixtureSha256: hash("evals/uc01/cases.jsonl"),
  originalGoldSha256: hash("evals/questions/gold/uc01.json"),
  expandedGoldSha256: hash("evals/questions/gold/uc01-extended.json"),
  runnerSha256: hash("scripts/verify-uc01-expanded.ts"),
  trackedDiffSha256: createHash("sha256").update(execFileSync("git", ["diff", "--binary", "HEAD"], { cwd: root, maxBuffer: 20_000_000 })).digest("hex"),
  modelId: process.env.AGENT_MODEL_ID ?? "unknown",
  startedAt: new Date().toISOString(),
  completed: false,
};
const results: EvalCaseResult[] = [];
const save = () => writeFileSync(path.join(outputDir, "uc01.json"), `${JSON.stringify({ uc: "uc01", ...metadata, cases: results, summary: summarizeCases(results) }, null, 2)}\n`);
save();
const live = await buildLiveAdapter(root, { loadEnv: false });
try {
  let next = 0;
  let stop = false;
  const work = async () => {
    while (!stop && next < cases.length) {
      const c = cases[next++]!;
      const single = await runEval([c], live.adapter);
      const result = single.cases[0]!;
      results.push(result);
      results.sort((a, b) => a.id.localeCompare(b.id));
      if (result.runId) {
        const trace = path.join(live.tracesDir, `${result.runId}.jsonl`);
        if (existsSync(trace)) copyFileSync(trace, path.join(outputDir, `${c.id}-${result.runId}.jsonl`));
      }
      save();
      console.log(`${results.length}/${cases.length} ${c.id} ${result.classification ?? "REVIEW"}`);
      if (results.filter((entry) => entry.classification === "BLOCKED").length >= 3) {
        stop = true;
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  if (stop) console.error("Stopping after three blocked cases; the remaining cases were not executed.");
  metadata.completed = results.length === cases.length;
  save();
  if (!metadata.completed) process.exitCode = 1;
} finally {
  await live.close();
}
