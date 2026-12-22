import path from "node:path";
import { performance } from "node:perf_hooks";
import cliProgress from "cli-progress";
import { ResourceSampler } from "../lib/resources.js";
import { runWithConcurrency } from "./worker-pool.js";
import { aggregateRun } from "./aggregate.js";
import { writeJsonLines } from "../lib/io.js";
import { failedChecksForTask, normalizeChecks } from "../lib/functional-metrics.js";

export async function executeRun({
  adapter,
  plan,
  warmupPlan,
  target,
  profile,
  concurrency,
  repetition,
  seed,
  timeoutMs,
  resourceSampleMs,
  rawDirectory
}) {
  const runId = `${shortTarget(target)}_${profile.toUpperCase()}_C${concurrency}_R${String(repetition).padStart(2, "0")}`;
  const warmupTasks = await adapter.prepareTasks(warmupPlan);
  const warmupResults = await runWithConcurrency(warmupTasks, concurrency, (task) => executeMeasured(adapter, task, timeoutMs));
  if (warmupResults.length)
    await writeJsonLines(path.join(rawDirectory, `${runId}-warmup.jsonl`), warmupResults);

  const tasks = await adapter.prepareTasks(plan);
  const bar = new cliProgress.SingleBar({
    format: `${runId} |{bar}| {value}/{total} | {percentage}%`,
    hideCursor: true
  }, cliProgress.Presets.shades_classic);
  bar.start(tasks.length, 0);

  const sampler = new ResourceSampler(resourceSampleMs);
  await sampler.start();
  const startedAt = new Date().toISOString();
  const clockStart = performance.now();
  const results = await runWithConcurrency(
    tasks,
    concurrency,
    (task) => executeMeasured(adapter, task, timeoutMs, runId),
    (completed) => bar.update(completed)
  );
  const elapsedMs = performance.now() - clockStart;
  const endedAt = new Date().toISOString();
  const resources = await sampler.stop();
  bar.stop();

  const filePath = path.join(rawDirectory, `${runId}.jsonl`);
  const sha256 = await writeJsonLines(filePath, results);
  const summary = {
    runId,
    target,
    profile,
    concurrency,
    repetition,
    seed,
    warmup: warmupResults.length,
    warmupInvalid: warmupResults.filter(item => !item.valid).length,
    operations: tasks.reduce((counts, task) => {
      counts[task.operation] = (counts[task.operation] || 0) + 1;
      return counts;
    }, {}),
    startedAt,
    endedAt,
    elapsedMs: Number(elapsedMs.toFixed(3)),
    sha256,
    rawFile: filePath,
    ...aggregateRun(results, elapsedMs, resources)
  };
  printSummary(summary);
  return summary;
}

export async function executeMeasured(adapter, task, timeoutMs, runId = "warmup") {
  const startedAt = new Date().toISOString();
  const clockStart = performance.now();
  try {
    const outcome = await adapter.execute(task, timeoutMs);
    return {
      runId,
      index: task.index,
      scenario: task.scenario,
      operation: task.operation,
      startedAt,
      latencyMs: Number((performance.now() - clockStart).toFixed(3)),
      valid: outcome.valid === true,
      status: outcome.status,
      txId: outcome.txId ?? null,
      errorType: null,
      errorMessage: null,
      metadata: outcome.metadata ?? {},
      checks: normalizeChecks(outcome.checks ?? failedChecksForTask(task, outcome.status))
    };
  } catch (error) {
    return {
      runId,
      index: task.index,
      scenario: task.scenario,
      operation: task.operation,
      startedAt,
      latencyMs: Number((performance.now() - clockStart).toFixed(3)),
      valid: false,
      status: "TECHNICAL_ERROR",
      txId: error.txId || null,
      errorType: error.name,
      errorMessage: error.message,
      metadata: {},
      checks: failedChecksForTask(task, `${error.name}: ${error.message}`)
    };
  }
}

function shortTarget(value) {
  if (value === "al-delivery") return "AD";
  if (value === "beetraceability") return "BT";
  return "RE";
}

function printSummary(summary) {
  console.log(`\nBENCHMARK RUN ...... ${summary.runId}`);
  console.log(`Completed .......... ${summary.valid}/${summary.planned}`);
  console.log(`Errors ............. ${summary.errors}`);
  for (let index = 1; index <= 6; index += 1) {
    const key = `r${index}`;
    const value = summary[`${key}Percent`];
    const ratio = summary[`${key}Total`] === null
      ? "NZ (Nuk Zbatohet)"
      : `${summary[`${key}Passed`]}/${summary[`${key}Total`]}`;
    const display = typeof value === "number" ? `${value}%` : value;
    console.log(`${key.toUpperCase().padEnd(19, ".")} ${display} (${ratio})`);
  }
  console.log(`R7 ................ ${summary.r7Percent}% (${summary.valid}/${summary.planned})`);
  console.log(`Throughput ......... ${summary.throughputOpsPerSecond} ops/s`);
  console.log(`Median latency ..... ${summary.medianLatencyMs} ms`);
  console.log(`P95 latency ........ ${summary.p95LatencyMs} ms`);
  console.log(`P99 latency ........ ${summary.p99LatencyMs} ms`);
  console.log(`Peak CPU ........... ${summary.peakCpuPercent}%`);
  console.log(`Peak memory ........ ${summary.peakMemoryMb} MB`);
  console.log(`SHA-256 ............ ${summary.sha256}\n`);
  console.log("METRIKAT SIPAS SKENARIT");
  for (const [scenario, metrics] of Object.entries(summary.scenarioMetrics)) {
    const values = Object.entries(metrics)
      .map(([metric, item]) => `${metric}=${typeof item.percent === "number" ? `${item.percent}%` : "NZ"}`)
      .join(" | ");
    console.log(`${scenario.padEnd(19, ".")} ${values}`);
  }
  console.log();
}
