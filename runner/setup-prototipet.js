import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

if (!process.env.npm_execpath) throw Error("Përdorni npm run setup:prototipet.");
for (const folder of [
  "AL-Delivery", "BeeTraceability", "E-Prescription", "E-Prescription/chaincode/eprescription"
]) {
  const cwd = fileURLToPath(new URL("../prototipet/" + folder + "/", import.meta.url));
  console.log("\nInstalimi · " + folder);
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [process.env.npm_execpath, "ci", "--ignore-scripts"], {
      cwd, stdio: "inherit", windowsHide: true
    });
    child.once("error", reject);
    child.once("exit", code => code === 0 ? resolve() : reject(Error("Instalimi dështoi për " + folder)));
  });
}
