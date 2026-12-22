import { buildWeightedPlan } from "../lib/random.js";

const profiles = {
  write: [
    { operation: "executePrescription", scenario: "SD-RE-01", role: "pharmacist", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.50 },
    { operation: "completeSupply", scenario: "SD-RE-02", role: "depot", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.30 },
    { operation: "cancelPrescription", scenario: "SD-RE-03", role: "doctor", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.20 }
  ],
  read: [{ operation: "readPrescription", scenario: "SD-RE-01–SD-RE-03", role: "pharmacist", metrics: ["R1", "R3", "R4", "R5"], weight: 1 }],
  mixed: [
    { operation: "createPrescription", scenario: "SD-RE-01", role: "doctor", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.25 },
    { operation: "readPrescription", scenario: "SD-RE-01–SD-RE-03", role: "pharmacist", metrics: ["R1", "R3", "R4", "R5"], weight: 0.20 },
    { operation: "completeSupply", scenario: "SD-RE-02", role: "depot", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.15 },
    { operation: "executePrescription", scenario: "SD-RE-01", role: "pharmacist", metrics: ["R1", "R2", "R3", "R4", "R5"], weight: 0.25 },
    { operation: "cancelPrescription", scenario: "SD-RE-03", role: "doctor", metrics: ["R1", "R2", "R3", "R4", "R5", "R6"], weight: 0.15 }
  ]
};

export function buildRePlan(profile, count, seed) {
  return buildWeightedPlan(count, profiles[profile], seed);
}
