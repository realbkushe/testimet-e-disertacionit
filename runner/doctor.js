import os from "node:os";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import si from "systeminformation/lib/index.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageJson = JSON.parse(await fs.readFile(path.join(root, "package.json"), "utf8"));
const [cpu, memory, docker] = await Promise.all([
  si.cpu(),
  si.mem(),
  si.dockerInfo().catch(() => ({ serverVersion: "not available" }))
]);

console.log("DLT BENCHMARK - ENVIRONMENT CHECK");
console.log(`OS ................ ${os.type()} ${os.release()} ${os.arch()}`);
console.log(`CPU ............... ${cpu.manufacturer} ${cpu.brand}`);
console.log(`Logical cores ..... ${cpu.cores}`);
console.log(`Memory ............ ${(memory.total / 1024 / 1024 / 1024).toFixed(2)} GB`);
console.log(`Node.js ........... ${process.version}`);
console.log(`Docker ............ ${docker.serverVersion ?? "not available"}`);
console.log("Measurement ....... node:perf_hooks");
console.log("Histogram ......... hdr-histogram-js");
console.log("Resources ......... systeminformation");
console.log("Concurrency ....... p-limit");
console.log("Adapters .......... ethers.js | @vechain/sdk-network | @hyperledger/fabric-gateway");
console.log(`Package version ... ${packageJson.version}`);
