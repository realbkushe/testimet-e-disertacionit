import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { Command } from "commander";
import { ContractFactory, JsonRpcProvider, Interface, Wallet, getBytes, id, isAddress } from "ethers";
import { ThorClient, VeChainProvider, VeChainPrivateKeySigner } from "@vechain/sdk-network";
import { localUrl } from "../adapters/network.js";

const cli = new Command().requiredOption("--target <name>", "al-delivery ose beetraceability")
  .requiredOption("--rpc <url>", "Endpoint-i lokal").option("--genesis-id <hash>", "Identifikuesi i bllokut zero të Thor Solo")
  .option("--output <file>", "Skedari me adresat e kontratave").parse();
const { target, rpc, genesisId, output } = cli.opts();
const url = localUrl(rpc);
const file = output || new URL("../config/networks.json", import.meta.url);
const example = new URL("../config/networks.example.json", import.meta.url);
const current = JSON.parse(await readFile(file, "utf8").catch(error => {
  if (error.code !== "ENOENT") throw error;
  return readFile(example, "utf8");
}));
if (target === "al-delivery") current[target] = await ethereum();
else if (target === "beetraceability") current[target] = await vechain();
else throw Error("Për Fabric përdorni npm run network:up te dosja e prototipit.");
await writeFile(file, JSON.stringify(current, null, 2) + "\n");
console.log("Adresat lokale u ruajtën në " + (output || "config/networks.json") + ".");

async function ethereum() {
  const provider = new JsonRpcProvider(url);
  try {
    if ((await provider.getNetwork()).chainId !== 31337n) throw Error("Pritet chain ID lokal 31337.");
    const [operator, ...accounts] = await provider.listAccounts();
    if (!operator || accounts.length < 3) throw Error("Nevojiten operatori dhe tre adresa prove të disponueshme në nyje.");
    const { artifacts } = await import("../prototipet/AL-Delivery/deployment/compile.js");
    const config = { rpc: url, businesses: accounts.slice(0, 3).map(wallet => wallet.address) };
    async function deploy(name, ...args) {
      const { abi, bytecode } = artifacts[name];
      const instance = await new ContractFactory(abi, bytecode, operator).deploy(...args);
      await instance.waitForDeployment();
      config[name[0].toLowerCase() + name.slice(1) + "Address"] = instance.target;
      return instance;
    }
    const actors = await deploy("ActorRegistry");
    const products = await deploy("ProductCatalog");
    const inventory = await deploy("InventoryLedger", actors.target, products.target);
    const history = await deploy("DeliveryHistory", actors.target);
    const workflow = await deploy("DeliveryWorkflow", actors.target, products.target, inventory.target, history.target);
    await (await inventory.setWorkflow(workflow.target)).wait();
    await (await history.setWorkflow(workflow.target)).wait();
    const [ids] = await products.getProducts();
    config.productId = ids[0];
    await (await inventory.initializeInventoryBatch(operator.address, [config.productId], [1_000_000])).wait();
    for (const [i, business] of config.businesses.entries()) {
      await (await actors.registerBusiness(business, "PROVE-" + (i + 1), "Biznes prove " + (i + 1))).wait();
      await (await inventory.initializeInventoryBatch(business, [config.productId], [1_000_000])).wait();
    }
    return config;
  } finally {
    provider.destroy();
  }
}

async function vechain() {
  const thor = ThorClient.at(url);
  const head = await thor.blocks.getBlockCompressed(0);
  if (!genesisId || genesisId !== head?.id || head.id === "0x000000000b2bce3c70bc649a02749e8687721b09ed2e15997f466536b20bb127")
    throw Error("Specifikoni identifikuesin e bllokut zero të nyjes lokale Thor Solo.");
  const { artifacts } = await import("../prototipet/BeeTraceability/blockchain/deployment/compile.js");
  const keysEnv = ["BT_PRODUCER_KEY", "BT_SOURCE_KEY", "BT_SELLER_KEY"];
  const keys = keysEnv.map(name => {
    if (!process.env[name]) throw Error("Plotësoni " + name + " në .env për llogaritë lokale.");
    return process.env[name];
  });
  const [producer, source, seller] = keys.map(key => new Wallet(key).address);
  const provider = new VeChainProvider(thor);
  const signer = new VeChainPrivateKeySigner(getBytes(keys[0]), provider);
  const config = { protocol: "thor", rpc: url, genesisId, keysEnv, producer, source, seller,
    hiveId: id("KOSHERE-PROVE-" + randomUUID()), sourceId: id("BURIM-PROVE") };
  async function send(to, data) {
    const txId = await signer.sendTransaction({ to, data, value: 0 });
    const receipt = await thor.transactions.waitForTransaction(txId, { timeoutMs: 60000 });
    if (!receipt || receipt.reverted) throw Error("Transaksioni përgatitor nuk u konfirmua: " + txId);
    return receipt;
  }
  async function deploy(name, ...args) {
    const { abi, bytecode } = artifacts[name];
    const result = await send(null, bytecode + new Interface(abi).encodeDeploy(args).slice(2));
    const address = result.outputs[0].contractAddress;
    if (!isAddress(address)) throw Error("Vendosja e kontratës dështoi: " + name);
    config[name] = address;
    return address;
  }
  try {
    const registry = await deploy("ApiaryRegistry");
    const ledger = await deploy("HiveDataLedger", registry);
    const batches = await deploy("BatchRegistry", registry, ledger);
    const products = await deploy("ProductTraceability", registry, batches);
    await deploy("TraceabilityInspector", products, batches, ledger);
    const abi = new Interface(artifacts.ApiaryRegistry.abi);
    const apiary = id("BLETORI-PROVE");
    for (const [method, args] of [
      ["authorizeSeller", [seller, true]],
      ["registerApiary", [apiary]],
      ["registerHive", [apiary, config.hiveId]],
      ["registerSource", [config.hiveId, config.sourceId, source]]
    ]) await send(registry, abi.encodeFunctionData(method, args));
    return config;
  } finally {
    provider.destroy();
  }
}
