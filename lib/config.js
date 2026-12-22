import fs from "node:fs/promises";
import path from "node:path";

export async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

export function resolveFromRoot(root, value) {
  return path.isAbsolute(value) ? value : path.resolve(root, value);
}

export function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Mungon variabli i mjedisit: ${name}`);
  return value;
}

export function splitSecretList(value) {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

export function assertConfiguredAddress(value, label) {
  if (!value || /^0x0{40}$/i.test(value)) {
    throw new Error(`${label} nuk eshte konfiguruar ne config/networks.json`);
  }
}

export function validateBenchmarkConfig(config) {
  if (!Number.isInteger(config.measuredOperations) || config.measuredOperations < 1) {
    throw new Error("measuredOperations duhet te jete numer pozitiv.");
  }
  if (!Array.isArray(config.concurrency) || config.concurrency.some((v) => !Number.isInteger(v) || v < 1)) {
    throw new Error("concurrency duhet te permbaje numra te plote pozitive.");
  }
  if (!Array.isArray(config.profiles) || config.profiles.some((p) => !["write", "read", "mixed"].includes(p))) {
    throw new Error("Profilet e lejuara jane write, read dhe mixed.");
  }
}
