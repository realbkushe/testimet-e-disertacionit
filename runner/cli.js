import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import os from "node:os";
import { Command } from "commander";
import "dotenv/config";
import { readJson, resolveFromRoot, validateBenchmarkConfig } from "../lib/config.js";
import { ensureResultDirectories, writeCsv, writeJson } from "../lib/io.js";
import { executeRun } from "./execute.js";
import { startPrototype } from "./local.js";
import { startReference } from "./reference.js";
import { demonstrate } from "./demonstrim.js";
import { AlDeliveryAdapter } from "../adapters/al-delivery.js";
import { BeeTraceabilityAdapter } from "../adapters/beetraceability.js";
import { EPrescriptionAdapter } from "../adapters/e-prescription.js";
import { buildAdPlan } from "../workloads/sd-ad.js";
import { buildBtPlan } from "../workloads/sd-bt.js";
import { buildRePlan } from "../workloads/sd-re.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const definitions = {
  "al-delivery": [AlDeliveryAdapter, buildAdPlan, "Ganache", "Hardhat / EVM lokal"],
  beetraceability: [BeeTraceabilityAdapter, buildBtPlan, "Ganache (kontratat e BeeTraceability)", "Thor Solo"],
  "e-prescription": [EPrescriptionAdapter, buildRePlan, "Chaincode me regjistër në memorie", "Hyperledger Fabric / Gateway"]
};
const profiles = ["write", "read", "mixed"];
const cli = new Command()
  .option("--config <path>", "Konfigurimi i provës", "config/benchmark.config.json")
  .option("--environment <mode>", "reference ose local", "reference")
  .option("--manage-reference", "Nis dhe mbyll rrjetin e referencës për secilin prototip")
  .option("--target <name>", "Prototipi ose all", "all")
  .option("--profile <name>", "Profili ose all", "all")
  .option("--operations <n>", "Operacionet e matura", Number)
  .option("--warmup <n>", "Operacionet paraprake", Number)
  .option("--concurrency <values>", "Nivelet e njëkohshmërisë, p.sh. 1,5,10,25")
  .option("--repetitions <n>", "Përsëritjet", Number)
  .option("--output <path>", "Dosja ku do të krijohet prova")
  .option("--demonstrate", "Ekzekuton skenarët e plotë, veçmas nga benchmark-u")
  .option("--no-figures", "Gjeneron vetëm CSV-të përmbledhëse")
  .parse();
const option = cli.opts();
const config = await readJson(resolveFromRoot(root, option.config));
for (const [key, optionKey] of [["measuredOperations", "operations"], ["warmupOperations", "warmup"], ["repetitions", "repetitions"]])
  if (option[optionKey] !== undefined) config[key] = option[optionKey];
if (option.concurrency) config.concurrency = option.concurrency.split(",").map(Number);
validateBenchmarkConfig(config);
for (const [key, minimum] of [["warmupOperations", 0], ["repetitions", 1], ["seed", 0], ["timeoutMs", 1], ["resourceSampleMs", 1]])
  if (!Number.isInteger(config[key]) || config[key] < minimum) throw Error("Vlerë e pavlefshme: " + key);
if (new Set(config.concurrency).size !== config.concurrency.length || !config.concurrency.length)
  throw Error("Jepni nivele të ndryshme dhe të vlefshme të njëkohshmërisë.");
if (!["reference", "local"].includes(option.environment)) throw Error("Zgjidhni reference ose local.");
const isLocal = option.environment === "local";
if (isLocal && option.manageReference) throw Error("Zgjidhni mjedisin reference për nisjen automatike të rrjeteve.");
const targets = option.target === "all" ? config.targets : [option.target];
const selected = option.profile === "all" ? config.profiles : [option.profile];
if (!targets.length || !selected.length || targets.some(t => !definitions[t]) || selected.some(t => !profiles.includes(t)))
  throw Error("Prototip ose profil i panjohur.");

const networks = !isLocal && !option.manageReference ?
  await readJson(resolveFromRoot(root, config.networkConfig)).catch(error => {
    if (error.code !== "ENOENT") throw error;
    if (targets.every(t => t === "e-prescription")) return {};
    throw Error("Kopjoni config/networks.example.json si config/networks.json dhe konfiguroni rrjetet lokale.");
  }) : {};
const resultRoot = resolveFromRoot(root, option.output || "rezultate/" + new Date().toISOString().replaceAll(":", "-") + "-" + randomUUID().slice(0, 8));
await fs.mkdir(path.dirname(resultRoot), { recursive: true });
await fs.mkdir(resultRoot);
await ensureResultDirectories(resultRoot);
const runs = [];
const manifest = { generatedAt: new Date().toISOString(), source: "matje-e-re", environment: option.environment,
  managedReference: Boolean(option.manageReference),
  platform: process.platform, node: process.version,
  host: { os: os.type(), release: os.release(), architecture: os.arch(), cpu: os.cpus()[0]?.model,
    logicalCores: os.cpus().length, memoryBytes: os.totalmem() },
  config, targets, profiles: selected, status: "running", runs };
const manifestFile = path.join(resultRoot, "summary", "manifest.json");
await writeJson(manifestFile, manifest);

function materialize(input) {
  return Object.fromEntries(Object.entries(input).map(([k, value]) => {
    if (k === "keysEnv") return ["keys", value.map(name => {
      if (!process.env[name]) throw Error("Mungon çelësi lokal " + name);
      return process.env[name];
    })];
    return [k, value];
  }));
}

try {
  for (const target of targets) {
    const [Adapter, plan, localNetwork, referenceNetwork] = definitions[target];
    const service = isLocal ? await startPrototype(target) : option.manageReference ?
      await startReference(target, resultRoot) : null;
    let adapter;
    try {
      const network = service?.config || materialize(networks[target] || {});
      if (!isLocal && target === "beetraceability" && network.protocol !== "thor")
        throw Error("Konfigurimi reference i BeeTraceability kërkon protocol=thor.");
      adapter = new Adapter({ ...network, timeoutMs: config.timeoutMs });
      if (service?.metadata) {
        manifest.networks ??= {};
        manifest.networks[target] = service.metadata;
        await writeJson(manifestFile, manifest);
      }
      await adapter.connect();
      const networkLabel = isLocal ? localNetwork : referenceNetwork;
      console.log("\n" + target + " · " + networkLabel);
      if (option.demonstrate) {
        const summary = await demonstrate(target, adapter);
        await writeJson(path.join(resultRoot, "summary", target + "-demonstrim.json"), { network: networkLabel, ...summary });
        runs.push({ target, network: networkLabel, ...summary });
        await writeCsv(path.join(resultRoot, "summary", "demonstrim.csv"), runs.flatMap(run =>
          run.scenarios.map(result => ({
            target: run.target, network: run.network, scenario: result.scenario,
            rezultat: "Përmbushur", evidenceJson: JSON.stringify(result)
          }))
        ));
        await writeJson(manifestFile, manifest);
        continue;
      }
      for (const profile of selected) {
        for (const concurrency of config.concurrency) {
          for (let repetition = 1; repetition <= config.repetitions; repetition++) {
            const seed = config.seed + concurrency * 10000 + repetition * 100 + profiles.indexOf(profile) * 11;
            const result = await executeRun({
              adapter, target, profile, concurrency, repetition, seed,
              plan: plan(profile, config.measuredOperations, seed),
              warmupPlan: plan(profile, config.warmupOperations, seed + 900000),
              timeoutMs: config.timeoutMs, resourceSampleMs: config.resourceSampleMs,
              rawDirectory: path.join(resultRoot, "raw")
            });
            runs.push({ ...result, network: networkLabel, environment: option.environment,
              rawFile: path.relative(resultRoot, result.rawFile) });
            await writeCsv(path.join(resultRoot, "summary", "serite.csv"), runs.map(run => {
              const { scenarioMetrics, operations, ...fields } = run;
              return { ...fields, scenarioMetricsJson: JSON.stringify(scenarioMetrics), operationsJson: JSON.stringify(operations) };
            }));
            await writeJson(manifestFile, manifest);
          }
        }
      }
    } finally {
      try { await adapter?.close(); } finally { await service?.close(); }
    }
  }
  manifest.status = "complete";
  if (!option.demonstrate) {
    const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
    const args = [path.join(root, "figurat", "gjenero.py"), path.join(resultRoot, "summary", "serite.csv")];
    if (!option.figures) args.push("--tables-only");
    await new Promise((resolve, reject) => {
      const process = spawn(python, args, { stdio: "inherit", windowsHide: true });
      process.once("error", reject);
      process.once("exit", code => code === 0 ? resolve() : reject(Error("Gjenerimi i tabelave ose figurave dështoi.")));
    });
  }
} catch (error) {
  manifest.status = manifest.status === "complete" ? "measurements-complete" : "incomplete";
  manifest.error = error.name === "Error" ? error.message : error.name;
  throw error;
} finally {
  await writeJson(manifestFile, manifest);
  console.log("\nRezultatet: " + resultRoot);
}
