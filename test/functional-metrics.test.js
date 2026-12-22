import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { aggregateRun } from "../runner/aggregate.js";
import { check, failedChecksForTask } from "../lib/functional-metrics.js";
import { buildAdPlan } from "../workloads/sd-ad.js";
import { buildBtPlan } from "../workloads/sd-bt.js";
import { buildRePlan } from "../workloads/sd-re.js";

test("plani ruan metrikat funksionale te operacionit", () => {
  const [task] = buildAdPlan("read", 1, 20250415);
  assert.deepEqual(task.metrics, ["R1", "R4", "R5"]);
});

test("gabimi teknik shenon si te deshtuara vetem metrikat e zbatueshme", () => {
  const checks = failedChecksForTask({ metrics: ["R1", "R3", "R5"] }, "timeout");
  assert.deepEqual(checks.map((item) => item.metric), ["R1", "R3", "R5"]);
  assert.ok(checks.every((item) => item.passed === false));
});

test("permbledhja llogarit R1-R7 dhe i ndan sipas skenarit", () => {
  const results = [
    result("SD-01", true, [check("R1", true, { assertion: "dalja" }), check("R5", true, { assertion: "evidenca" })]),
    result("SD-01", false, [check("R1", false, { assertion: "dalja" }), check("R5", true, { assertion: "evidenca" })]),
    result("SD-02", true, [check("R1", true, { assertion: "dalja" }), check("R6", true, { assertion: "degezimi" })])
  ];
  const summary = aggregateRun(results, 1000, {
    averageCpuPercent: 10,
    peakCpuPercent: 20,
    peakMemoryBytes: 1048576
  });
  assert.equal(summary.r1Percent, 66.667);
  assert.equal(summary.r5Percent, 100);
  assert.equal(summary.r2Percent, "NZ (Nuk Zbatohet)");
  assert.equal(summary.r2Passed, null);
  assert.equal(summary.r2Total, null);
  assert.equal(summary.r7Percent, 66.667);
  assert.equal(summary.scenarioMetrics["SD-01"].R7.percent, 50);
  assert.equal(summary.scenarioMetrics["SD-02"].R6.percent, 100);
});

function result(scenario, valid, checks) {
  return { scenario, valid, latencyMs: 10, checks };
}


test("profilit MIXED i ruhen kuotat e Tabelës 5.1 dhe rendi përsëritet nga fara", () => {
  for (const [build, expected] of [
    [buildAdPlan, { createTransfer: 300, confirmTransfer: 200, confirmReturn: 150, rejectTransfer: 100, readRequestBundle: 250 }],
    [buildBtPlan, { submitRecord: 250, acceptRecord: 200, createProduct: 150, readTrace: 400 }],
    [buildRePlan, { createPrescription: 250, readPrescription: 200, completeSupply: 150, executePrescription: 250, cancelPrescription: 150 }]
  ]) {
    const plan = build("mixed", 1000, 111);
    const counts = Object.create(null);
    for (const item of plan) counts[item.operation] = (counts[item.operation] || 0) + 1;
    assert.deepEqual({ ...counts }, expected);
    assert.deepEqual(plan, build("mixed", 1000, 111));
    assert.notDeepEqual(plan, build("mixed", 1000, 112));
  }
});

test("matrica e plotë ruan numrin e kontrolleve të Kapitullit V", () => {
  const config = JSON.parse(readFileSync(new URL("../config/benchmark.config.json", import.meta.url), "utf8"));
  const seriesPerProfile = config.concurrency.length * config.repetitions;
  const totals = Array(7).fill(0);
  assert.equal(seriesPerProfile * config.profiles.length * config.targets.length, 180);
  assert.equal(config.warmupOperations, 100);
  assert.equal(config.measuredOperations, 1000);
  for (const [buildPlan, expected] of [
    [buildAdPlan, [60000, 35000, 35000, 60000, 60000, 6000, 60000]],
    [buildBtPlan, [60000, 32000, 32000, 60000, 60000, 16000, 60000]],
    [buildRePlan, [60000, 36000, 60000, 60000, 60000, 16000, 60000]]
  ]) {
    const counts = Array(7).fill(0);
    for (const profile of config.profiles) {
      for (const task of buildPlan(profile, config.measuredOperations, config.seed)) {
        assert.equal(new Set(task.metrics).size, task.metrics.length);
        for (const metric of task.metrics) counts[Number(metric.slice(1)) - 1] += seriesPerProfile;
        counts[6] += seriesPerProfile;
      }
    }
    assert.deepEqual(counts, expected);
    counts.forEach((count, index) => { totals[index] += count; });
  }
  assert.deepEqual(totals, [180000, 103000, 127000, 180000, 180000, 38000, 180000]);
  assert.equal(totals.slice(0, 6).reduce((sum, count) => sum + count, 0), 808000);
});

test("dështimi pas commit-it ruan vlefshmërinë teknike", async () => {
  const { verifyAfterCommit } = await import("../adapters/checks.js");
  const actual = await verifyAfterCommit({ valid: true, txId: "TX-test", block: 5 },
    { metrics: ["R1", "R5"] }, () => { throw Error("Leximi nuk përfundoi"); });
  assert.equal(actual.valid, true);
  assert.equal(actual.txId, "TX-test");
  assert.equal(actual.status, "CHECK_ERROR");
  assert.equal(actual.checks.length, 2);
  assert.ok(actual.checks.every(item => !item.passed));
});
