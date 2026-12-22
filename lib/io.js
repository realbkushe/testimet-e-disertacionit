import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { writeToPath } from "@fast-csv/format";

export async function ensureResultDirectories(root) {
  await fsp.mkdir(path.join(root, "raw"), { recursive: true });
  await fsp.mkdir(path.join(root, "summary"), { recursive: true });
}

export async function writeJsonLines(filePath, rows) {
  const body = rows.map((row) => JSON.stringify(row, (_, value) =>
    typeof value === "bigint" ? value.toString() : value)).join("\n") + "\n";
  await fsp.writeFile(filePath, body, "utf8");
  const digest = createHash("sha256").update(body).digest("hex");
  await fsp.writeFile(`${filePath}.sha256`, `${digest}  ${path.basename(filePath)}\n`, "utf8");
  return digest;
}

export async function writeJson(filePath, value) {
  await fsp.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

export function writeCsv(filePath, rows) {
  return new Promise((resolve, reject) => {
    writeToPath(filePath, rows, { headers: true })
      .on("error", reject)
      .on("finish", resolve);
  });
}

export function createAppendStream(filePath) {
  return fs.createWriteStream(filePath, { flags: "a", encoding: "utf8" });
}
