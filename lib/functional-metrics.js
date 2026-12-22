export const FUNCTIONAL_METRICS = Object.freeze({
  R1: "Saktesia e rezultatit",
  R2: "Saktesia e kalimit te gjendjes",
  R3: "Kontrolli i rolit dhe aksesit",
  R4: "Konsistenca e te dhenave",
  R5: "Plotesia e evidences dhe historikut",
  R6: "Trajtimi i degezimit"
});

export function check(metric, passed, { assertion, expected = null, actual = null } = {}) {
  if (!FUNCTIONAL_METRICS[metric]) throw new Error(`Metrike funksionale e panjohur: ${metric}`);
  if (!assertion) throw new Error(`Mungon pershkrimi i kontrollit per ${metric}.`);
  return {
    metric,
    assertion,
    passed: passed === true,
    expected: serializable(expected),
    actual: serializable(actual)
  };
}

export function normalizeChecks(checks = []) {
  if (!Array.isArray(checks)) throw new Error("checks duhet te jete liste.");
  return checks.map((item) => check(item.metric, item.passed, item));
}

export function failedChecksForTask(task, reason) {
  return [...new Set(task.metrics ?? [])].map((metric) => check(metric, false, {
    assertion: "Operacioni perfundon pa gabim teknik perpara kontrollit funksional",
    expected: "Ekzekutim dhe verifikim i perfunduar",
    actual: reason
  }));
}

export function aggregateFunctionalMetrics(results) {
  const overall = summarize(results);
  const scenarios = {};
  for (const scenario of [...new Set(results.map((item) => item.scenario))].sort()) {
    scenarios[scenario] = summarize(results.filter((item) => item.scenario === scenario));
  }
  return { overall, scenarios };
}

function summarize(results) {
  return Object.fromEntries(Object.entries(FUNCTIONAL_METRICS).map(([metric, label]) => {
    const checks = results.flatMap((item) => item.checks ?? []).filter((item) => item.metric === metric);
    const passed = checks.filter((item) => item.passed).length;
    return [metric, {
      label,
      passed: checks.length ? passed : null,
      total: checks.length ? checks.length : null,
      percent: checks.length ? round(passed / checks.length * 100, 3) : "NZ (Nuk Zbatohet)" // Llogaritja e R1–R6 për secilin prototip (kontrollet e përmbushura / kontrollet e zbatueshme) × 100%
    }];
  }));
}

function serializable(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map(serializable);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, serializable(item)]));
  }
  return value;
}

function round(value, digits) {
  return Number(value.toFixed(digits));
}
