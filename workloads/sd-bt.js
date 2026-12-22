import { buildWeightedPlan } from "../lib/random.js";

const profiles = {
  write: [
    { operation: "acceptRecord", scenario: "SD-BT-01", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.60 },
    { operation: "createProduct", scenario: "SD-BT-02", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.40 }
  ],
  read: [{ operation: "readTrace", scenario: "SD-BT-03", metrics: ["R1", "R4", "R5"], weight: 1 }],
  mixed: [
    { operation: "submitRecord", scenario: "SD-BT-01", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.25 },
    { operation: "acceptRecord", scenario: "SD-BT-01", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.20 },
    { operation: "createProduct", scenario: "SD-BT-02", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.15 },
    { operation: "readTrace", scenario: "SD-BT-03", metrics: ["R1", "R4", "R5"], weight: 0.40 }
  ]
};

export function buildBtPlan(profile, count, seed) {
  return buildWeightedPlan(count, profiles[profile], seed);
}
