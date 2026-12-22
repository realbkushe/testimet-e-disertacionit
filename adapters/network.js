import { readFile } from "node:fs/promises";
import { Contract, Interface, JsonRpcProvider, Wallet, NonceManager, FetchRequest, AbiCoder, getBytes } from "ethers";
import { ThorClient, VeChainProvider, VeChainPrivateKeySigner } from "@vechain/sdk-network";

export function localUrl(value) {
  const url = new URL(value);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password) throw Error("Benchmark-u përdor vetëm shërbime HTTP lokale.");
  return url.href;
}
export const loadAbi = async (directory, name) =>
  JSON.parse(await readFile(new URL(name + ".json", directory), "utf8"));

export async function evm(config) {
  const rpc = new FetchRequest(localUrl(config.rpc));
  rpc.timeout = config.timeoutMs;
  const provider = new JsonRpcProvider(rpc, undefined, { cacheTimeout: -1 });
  const { chainId } = await provider.getNetwork();
  if (![31337n, 31338n].includes(chainId)) {
    provider.destroy();
    throw Error("Pritet rrjet lokal me chain ID 31337 ose 31338.");
  }
  const signers = new Map();
  const key = address => address.toLowerCase();
  for (const pk of config.keys || []) {
    const wallet = new Wallet(pk, provider);
    signers.set(key(wallet.address), new NonceManager(wallet));
  }
  async function signer(address) {
    const id = key(address);
    if (!signers.has(id)) signers.set(id, await provider.getSigner(address));
    return signers.get(id);
  }
  return {
    async bind(name, address, abi) {
      if ((await provider.getCode(address)) === "0x") throw Error("Nuk u gjet kontrata " + name);
      return new Contract(address, abi, provider);
    },
    async read(contract, method, ...args) { return contract[method](...args); },
    async probe(contract, actor, method, ...args) {
      try {
        await provider.call({ to: contract.target, from: actor,
          data: contract.interface.encodeFunctionData(method, args) });
        return { allowed: true, reason: null };
      } catch (error) {
        if (error.code !== "CALL_EXCEPTION") throw error;
        return { allowed: false, reason: error.reason || revertReason(error.data) };
      }
    },
    logs(contract, block) {
      return provider.getLogs({ address: contract.target, fromBlock: block, toBlock: block });
    },
    async write(contract, actor, method, ...args) {
      const tx = await contract.connect(await signer(actor))[method](...args);
      let receipt;
      try { receipt = await tx.wait(1, config.timeoutMs); }
      catch (error) {
        if (!error.receipt) { error.txId = tx.hash; throw error; }
        receipt = error.receipt;
      }
      return { valid: receipt.status === 1, txId: tx.hash, block: receipt.blockNumber, actor: receipt.from,
        events: receipt.logs.map(log => ({ ...log.toJSON(), address: log.address })) };
    },
    async timestamp() { return (await provider.getBlock("latest")).timestamp; },
    blockNumber() { return provider.getBlockNumber(); },
    close() { provider.destroy(); }
  };
}

export async function thor(config) {
  const client = ThorClient.at(localUrl(config.rpc));
  const provider = new VeChainProvider(client);
  const signers = new Map();
  for (const key of config.keys || []) {
    const wallet = new Wallet(key);
    signers.set(wallet.address.toLowerCase(), new VeChainPrivateKeySigner(getBytes(key), provider));
  }
  const head = await client.blocks.getBlockCompressed(0);
  if (!config.genesisId || head?.id !== config.genesisId ||
      head.id === "0x000000000b2bce3c70bc649a02749e8687721b09ed2e15997f466536b20bb127") {
    provider.destroy();
    throw Error("Pritet një rrjet lokal Thor Solo.");
  }
  async function simulate(contract, method, args, caller) {
    const response = await fetch(new URL("/accounts/*", localUrl(config.rpc)), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ clauses: [{
        to: contract.target, value: "0x0", data: contract.interface.encodeFunctionData(method, args)
      }], ...(caller ? { caller } : {}) }), signal: AbortSignal.timeout(config.timeoutMs)
    });
    if (!response.ok) throw Error("Thirrja në Thor dështoi: " + response.status);
    const [result] = await response.json();
    if (!result || typeof result.reverted !== "boolean") throw Error("Përgjigje e paplotë nga Thor.");
    return result;
  }
  return {
    async bind(name, address, abi) {
      return { name, target: address, interface: new Interface(abi) };
    },
    async read(contract, method, ...args) {
      const result = await simulate(contract, method, args);
      if (result.reverted) throw Error("Leximi në Thor u refuzua.");
      const decoded = contract.interface.decodeFunctionResult(method, result.data);
      return decoded.length === 1 ? decoded[0] : decoded;
    },
    async probe(contract, actor, method, ...args) {
      const result = await simulate(contract, method, args, actor);
      return { allowed: !result.reverted, reason: revertReason(result.data) || result.vmError || null };
    },
    async write(contract, actor, method, ...args) {
      const signer = signers.get(actor.toLowerCase());
      if (!signer) throw Error("Mungon identiteti lokal i aktorit Thor.");
      const txId = await signer.sendTransaction({
        to: contract.target, value: 0, data: contract.interface.encodeFunctionData(method, args)
      });
      const receipt = await client.transactions.waitForTransaction(txId, { timeoutMs: config.timeoutMs });
      if (!receipt) throw Object.assign(Error("Mungon konfirmimi i transaksionit Thor."), { txId });
      return { valid: !receipt.reverted, txId, block: receipt.meta.blockNumber, actor: receipt.meta.txOrigin,
        events: receipt.outputs.flatMap(item => item.events) };
    },
    async timestamp() { return (await client.blocks.getBlockCompressed("best")).timestamp; },
    close() { provider.destroy(); }
  };
}
function revertReason(data) {
  if (typeof data === "string" && data.startsWith("0x08c379a0")) {
    try { return AbiCoder.defaultAbiCoder().decode(["string"], "0x" + data.slice(10))[0]; }
    catch {}
  }
  return null;
}
export function event(contract, receipt, name) {
  return receipt.events.filter(log => log.address.toLowerCase() === contract.target.toLowerCase())
    .map(log => contract.interface.parseLog(log)).find(log => log?.name === name)?.args;
}
export function committed(receipt) {
  if (!receipt.valid) throw Error("Transaksioni përgatitor rezultoi i pavlefshëm: " + receipt.txId);
  return receipt;
}
