import hdr from "hdr-histogram-js";
import { aggregateFunctionalMetrics } from "../lib/functional-metrics.js";

export function aggregateRun(results, elapsedMs, resources) {
  const histogram = hdr.build({
    lowestDiscernibleValue: 1,
    highestTrackableValue: 60_000_000,
    numberOfSignificantValueDigits: 3
  });
  for (const item of results) histogram.recordValue(Math.max(1, Math.round(item.latencyMs * 1000)));
  const valid = results.filter((item) => item.valid).length;
  const errors = results.length - valid;
  const functional = aggregateFunctionalMetrics(results);
  const scenarioMetrics = Object.fromEntries(Object.entries(functional.scenarios).map(([scenario, metrics]) => {
    const scenarioResults = results.filter((item) => item.scenario === scenario);
    const scenarioValid = scenarioResults.filter((item) => item.valid).length;
    return [scenario, {
      ...metrics,
      R7: {
        label: "Qendrueshmeria e ekzekutimit teknik",
        passed: scenarioValid,
        total: scenarioResults.length,
        percent: scenarioResults.length ? round(scenarioValid / scenarioResults.length * 100, 3) : null // Llogaritja e R7 për skenarin (operacionet teknikisht të vlefshme / operacionet e planifikuara) × 100%
      }
    }];
  }));
  const metricColumns = Object.fromEntries(Object.entries(functional.overall).flatMap(([metric, value]) => {
    const key = metric.toLowerCase();
    return [
      [`${key}Percent`, value.percent],
      [`${key}Passed`, value.passed],
      [`${key}Total`, value.total]
    ];
  }));
  return {
    planned: results.length,
    valid,
    errors,
    ...metricColumns,
    r7Passed: valid,
    r7Total: results.length,
    r7Percent: round(valid / results.length * 100, 3), // Llogaritja e R7 për serinë e secilit prototip (operacionet teknikisht të vlefshme / operacionet e planifikuara) × 100%
    throughputOpsPerSecond: round(valid / (elapsedMs / 1000), 3),
    meanLatencyMs: round(results.reduce((sum, item) => sum + item.latencyMs, 0) / results.length, 3),
    medianLatencyMs: round(histogram.getValueAtPercentile(50) / 1000, 3),
    p95LatencyMs: round(histogram.getValueAtPercentile(95) / 1000, 3),
    p99LatencyMs: round(histogram.getValueAtPercentile(99) / 1000, 3),
    maxLatencyMs: round(histogram.maxValue / 1000, 3),
    averageCpuPercent: resources.averageCpuPercent,
    peakCpuPercent: resources.peakCpuPercent,
    peakMemoryMb: round(resources.peakMemoryBytes / 1024 / 1024, 2),
    scenarioMetrics
  };
}

function round(value, digits) {
  return Number(value.toFixed(digits));
}
