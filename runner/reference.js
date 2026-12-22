import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { createServer } from "node:net";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, writeFile, cp } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { HDNodeWallet } from "ethers";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const thorImage = "vechain/thor:v2.5.0";
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

async function portFree(port) {
  const server = createServer();
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", resolve);
    });
  } catch (error) {
    if (error.code === "EADDRINUSE") throw Error("Porta " + port + " është e zënë. Mbyllni rrjetin që e përdor.");
    throw error;
  } finally {
    if (server.listening) await new Promise(resolve => server.close(resolve));
  }
}

function run(command, args, { cwd = root, env = process.env, log } = {}) {
  const output = log ? createWriteStream(log, { flags: "a" }) : null;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", chunk => { output?.write(chunk); process.stdout.write(chunk); });
    child.stderr.on("data", chunk => { output?.write(chunk); process.stderr.write(chunk); });
    const cancel = () => child.kill("SIGTERM");
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    function finish(error) {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
      output?.end();
      if (error) reject(error); else resolve();
    }
    child.once("error", finish);
    child.once("exit", (code, signal) => finish(code === 0 ? null :
      Error(command + " dështoi (" + (code ?? signal) + "). Kontrolloni " + (log || "terminalin") + ".")));
  });
}

async function waitReady(check, label, child) {
  for (let i = 0; i < 120; i++) {
    if (child && (child.exitCode !== null || child.signalCode !== null)) throw Error(label + " u mbyll gjatë nisjes.");
    try {
      const value = await check();
      if (value) return value;
    } catch {}
    await pause(1000);
  }
  throw Error(label + " nuk u bë i disponueshëm brenda 120 sekondave.");
}

async function prepare(target, rpc, output, env, genesisId, log) {
  const args = ["runner/prepare-reference.js", "--target", target, "--rpc", rpc, "--output", output];
  if (genesisId) args.push("--genesis-id", genesisId);
  await run(process.execPath, args, { env, log });
  return JSON.parse(await readFile(output, "utf8"))[target];
}

export async function startReference(target, resultRoot) {
  const logs = path.join(resultRoot, "rrjetet");
  await mkdir(logs, { recursive: true });
  const state = path.join(root, "runtime", "reference", path.basename(resultRoot) + "-" + target + "-" + randomUUID().slice(0,8));
  await mkdir(state, { recursive: true, mode: 0o700 });
  const log = path.join(logs, target + ".log");
  const output = path.join(logs, target + "-konfigurimi.json");
  let stop = async () => {};
  let closing;
  const close = () => closing ??= stop().finally(() => {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  });
  const cancel = () => { void close().catch(error => console.error(error.message)).finally(() => process.exit(130)); };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    let config, metadata;
    if (target === "al-delivery") {
      const port = Number(process.env.BENCHMARK_HARDHAT_PORT || 8545);
      const rpc = "http://127.0.0.1:" + port;
      await portFree(port);
      const hardhat = path.join(root, "reference", "hardhat");
      const settings = path.join(state, "hardhat");
      await mkdir(settings, { recursive: true });
      const env = { ...process.env, HARDHAT_DISABLE_TELEMETRY_PROMPT: "true",
        XDG_CONFIG_HOME: settings, XDG_CACHE_HOME: settings,
        ...(process.platform === "win32" ? { APPDATA: settings, LOCALAPPDATA: settings } : {}) };
      const node = spawn(process.execPath,
        [path.join(hardhat, "node_modules", "hardhat", "internal", "cli", "bootstrap.js"),
          "node", "--hostname", "127.0.0.1", "--port", String(port)],
        { cwd: hardhat, env, stdio: ["ignore", "pipe", "pipe"] });
      const stream = createWriteStream(log, { flags: "a" });
      node.stdout.pipe(stream, { end: false });
      node.stderr.pipe(stream, { end: false });
      let startupError;
      node.once("error", error => { startupError = error; });
      stop = async () => {
        if (node.pid && node.exitCode === null && node.signalCode === null) {
          const exited = once(node, "exit");
          node.kill("SIGTERM");
          await Promise.race([exited, pause(5000)]);
          if (node.exitCode === null && node.signalCode === null) node.kill("SIGKILL");
        }
        stream.end();
      };
      await waitReady(async () => {
        if (startupError) throw startupError;
        const response = await fetch(rpc, { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }), signal: AbortSignal.timeout(2000) });
        return (await response.json()).result === "0x7a69";
      }, "Hardhat (regjistri: " + log + ")", node);
      config = await prepare(target, rpc, output, process.env, null, log);
      metadata = { version: "2.26.3", rpc, chainId: 31337, mining: "auto" };
    } else if (target === "beetraceability") {
      const port = Number(process.env.BENCHMARK_THOR_PORT || 8669);
      const rpc = "http://127.0.0.1:" + port;
      await portFree(port);
      const name = "benchmark-thor-" + randomUUID().slice(0,12);
      stop = async () => {
        const exists = await exec("docker", ["container", "inspect", name]).then(() => true, () => false);
        if (!exists) return;
        const { stdout, stderr } = await exec("docker", ["logs", name], { maxBuffer: 16 * 1024 * 1024 }).catch(() => ({ stdout: "", stderr: "" }));
        if (stdout || stderr) await writeFile(path.join(logs, target + "-thor.log"), stdout + stderr);
        await exec("docker", ["rm", "-f", name]);
      };
      await run("docker", ["run", "-d", "--name", name, "-p", "127.0.0.1:" + port + ":8669",
        thorImage, "solo", "--api-addr", "0.0.0.0:8669", "--on-demand"], { log });
      const head = await waitReady(async () => {
        const response = await fetch(rpc + "/blocks/0", { signal: AbortSignal.timeout(2000) });
        const data = await response.json();
        return response.ok && data.id ? data : null;
      }, "Thor Solo");
      const phrase = "denial kitchen pet squirrel other broom bar gas better priority spoil cross";
      const keys = ["BT_PRODUCER_KEY", "BT_SOURCE_KEY", "BT_SELLER_KEY"].map((key, i) =>
        [key, HDNodeWallet.fromPhrase(phrase, "", "m/44'/818'/0'/0/" + i).privateKey]);
      for (let i = 0; i < keys.length; i++) {
        const address = HDNodeWallet.fromPhrase(phrase, "", "m/44'/818'/0'/0/" + i).address;
        const response = await fetch(rpc + "/accounts/" + address, { signal: AbortSignal.timeout(10000) });
        const account = await response.json();
        if (!response.ok || !account.energy || BigInt(account.energy) === 0n)
          throw Error("Llogaria e provës " + address + " nuk ka VTHO në Thor Solo.");
      }
      const env = { ...process.env, ...Object.fromEntries(keys) };
      config = await prepare(target, rpc, output, env, head.id, log);
      delete config.keysEnv;
      config.keys = keys.map(([, value]) => value);
      const { stdout } = await exec("docker", ["image", "inspect", thorImage, "--format", "{{.Id}}"]);
      metadata = { image: thorImage, imageId: stdout.trim(), rpc, genesisId: head.id, blockProduction: "on-demand" };
    } else if (target === "e-prescription") {
      for (const port of [7051, 8051, 9051, 10051]) await portFree(port);
      const original = path.join(root, "prototipet", "E-Prescription");
      const copy = path.join(state, "E-Prescription");
      for (const folder of ["network", "chaincode", "integration/gateway"]) {
        await cp(path.join(original, folder), path.join(copy, folder), {
          recursive: true, filter: source => !path.relative(original, source).split(path.sep).some(part => ["node_modules", "runtime", ".env"].includes(part))
        });
      }
      const project = "rxbench" + randomUUID().replaceAll("-", "").slice(0,10);
      const network = project + "net";
      for (const file of ["compose-ca.yaml", "compose-orderers.yaml", "compose-peers.yaml"]) {
        const p = path.join(copy, "network", "compose", file);
        const value = (await readFile(p, "utf8")).replaceAll("rxnet", network)
          .replace(/CORE_PEER_ID: (peer\.[a-z]+\.rx)/g, "$1-" + project);
        await writeFile(p, value);
      }
      for (const file of ["startNetwork.sh", "stopNetwork.sh"]) {
        const p = path.join(copy, "network", "scripts", file);
        await writeFile(p, (await readFile(p, "utf8")).replaceAll("-p prescription", "-p " + project));
      }
      stop = async () => {
        const inspect = await exec("docker", ["ps", "-aq", "--filter", "network=" + network]).catch(() => ({ stdout: "" }));
        const containers = inspect.stdout.trim().split(/\s+/).filter(Boolean);
        if (containers.length) await exec("docker", ["rm", "-f", ...containers]);
        await run("bash", ["network/scripts/stopNetwork.sh"], { cwd: copy, log });
      };
      await run("bash", ["network/scripts/startNetwork.sh"], { cwd: copy, log });
      config = { gatewayModule: pathToFileURL(path.join(copy, "integration", "gateway", "connection.js")).href };
      metadata = { peer: "hyperledger/fabric-peer:2.5.12", orderer: "hyperledger/fabric-orderer:2.5.12",
        ca: "hyperledger/fabric-ca:1.5.15", gateway: "1.11.0", project, channel: "prescriptionchannel",
        chaincode: "eprescription", organizations: ["MedicalMSP", "PharmacyMSP", "DepotMSP", "CentralMSP"] };
    } else throw Error("Prototip i panjohur: " + target);
    await writeFile(path.join(logs, target + "-mjedisi.json"), JSON.stringify(metadata, null, 2) + "\n");
    return { config, metadata, close };
  } catch (error) {
    try { await close(); } catch (cleanupError) { console.error(cleanupError.message); }
    throw error;
  }
}
