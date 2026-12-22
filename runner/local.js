import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { localUrl } from "../adapters/network.js";

const starters = {
  "al-delivery": ["AL-Delivery", "deployment/local.js", "LOCAL_AD_PORT"],
  beetraceability: ["BeeTraceability", "processing-integration/local.js", "LOCAL_BT_PORT"],
  "e-prescription": ["E-Prescription", "integration/local/start.js", "LOCAL_RE_PORT"]
};
export async function startPrototype(target) {
  const [folder, script, port] = starters[target];
  const cwd = fileURLToPath(new URL("../prototipet/" + folder + "/", import.meta.url));
  const child = spawn(process.execPath, [script], {
    cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, [port]: "0", ...(target === "e-prescription" ? { LOCAL_BENCHMARK: "1" } : {}) }
  });
  let diagnostics = "";
  child.stderr.on("data", chunk => { diagnostics = (diagnostics + chunk).slice(-6000); });
  const close = async () => {
    if (child.exitCode != null || child.signalCode != null || !child.pid) return;
    child.kill();
    await once(child, "exit");
  };
  try {
    const url = await new Promise((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(Error("Prototipi nuk u nis brenda 120 sekondash.")), 120000);
      function finish(error, url) {
        clearTimeout(timer);
        child.removeListener("error", failed);
        child.removeListener("exit", exited);
        child.stdout.removeListener("data", read);
        if (error) reject(error);
        else resolve(url);
      }
      const failed = error => finish(error);
      const exited = () => finish(Error("Prototipi u mbyll gjatë nisjes. " + diagnostics));
      function read(chunk) {
        output += chunk;
        const match = output.match(/http:\/\/127\.0\.0\.1:\d+\s/);
        if (match) finish(null, localUrl(match[0].trim()));
      }
      child.once("error", failed);
      child.once("exit", exited);
      child.stdout.on("data", read);
    });
    let config = { url };
    if (target !== "e-prescription") {
      const path = target === "al-delivery" ? "/sepolia.json" : "/vechain-testnet.json";
      config = await (await fetch(new URL(path, url))).json();
    }
    return { config, close };
  } catch (error) {
    await close();
    throw error;
  }
}
