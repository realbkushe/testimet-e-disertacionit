import { buildWeightedPlan } from "../lib/random.js";

const profiles = {
  write: [
    { operation: "confirmTransfer", scenario: "SD-AD-01", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.45 },
    { operation: "confirmReturn", scenario: "SD-AD-02", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.35 },
    { operation: "rejectTransfer", scenario: "SD-AD-03", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.20 }
  ],
  read: [{ operation: "readRequestBundle", scenario: "SD-AD-01–SD-AD-03", metrics: ["R1", "R4", "R5"], weight: 1 }],
  mixed: [
    { operation: "createTransfer", scenario: "SD-AD-01", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.30 },
    { operation: "confirmTransfer", scenario: "SD-AD-01", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.20 },
    { operation: "confirmReturn", scenario: "SD-AD-02", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.15 },
    { operation: "rejectTransfer", scenario: "SD-AD-03", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.10 },
    { operation: "readRequestBundle", scenario: "SD-AD-01–SD-AD-03", metrics: ["R1", "R4", "R5"], weight: 0.25 }
  ]
};

export function buildAdPlan(profile, count, seed) {
  return buildWeightedPlan(count, profiles[profile], seed);
}
