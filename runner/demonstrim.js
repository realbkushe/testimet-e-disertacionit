import assert from "node:assert/strict";
import { id } from "ethers";
import { randomUUID } from "node:crypto";
import { committed } from "../adapters/network.js";
import { sameAddress } from "../adapters/checks.js";

export async function demonstrate(target, adapter) {
  const scenarios = target === "al-delivery" ? await delivery(adapter) :
    target === "beetraceability" ? await trace(adapter) : await prescriptions(adapter);
  return { completedAt: new Date().toISOString(), scenarios };
}

async function delivery(a) {
  const business = a.businesses[0];
  const answer = [];
  for (const [scenario, returns, rejects] of [["SD-AD-01", false, false], ["SD-AD-02", true, false], ["SD-AD-03", false, true]]) {
    const [sender, receiver] = returns ? [business, a.operator] : [a.operator, business];
    const total = addr => a.read(a.inventory, "getInventory", addr, a.product);
    const reserved = () => a.read(a.inventory, "getReservedInventory", sender, a.product);
    const [initialSender, initialReceiver, initialReserved] = await Promise.all([total(sender), total(receiver), reserved()]);
    const requestId = await a.open(business, returns);
    assert.equal((await a.read(a.workflow, "getRequest", requestId)).status, 1n);
    assert.equal(await reserved(), initialReserved + 1n);
    assert.equal(await total(sender), initialSender);
    const reason = "Refuzim prove";
    const receipt = committed(await (rejects ? a.write(receiver, "rejectRequest", requestId, reason) :
      a.write(receiver, "confirmRequest", requestId)));
    const state = await a.read(a.workflow, "getRequest", requestId);
    assert.equal(state.status, rejects ? 3n : 2n);
    assert.ok(sameAddress(state.decidedBy, receiver));
    assert.equal(state.rejectionReason, rejects ? reason : "");
    assert.equal(await total(sender), initialSender - (rejects ? 0n : 1n));
    assert.equal(await total(receiver), initialReceiver + (rejects ? 0n : 1n));
    assert.equal(await reserved(), initialReserved);
    assert.equal((await a.read(a.history, "getRecords", requestId)).length, 2);
    answer.push({ scenario, requestId: String(requestId), txId: receipt.txId, status: Number(state.status) });
  }
  return answer;
}

async function trace(a) {
  const timestamp = await a.net.timestamp();
  const accepted = a.recordId(committed(await a.submitRecord(a.payload(timestamp))));
  const rejected = a.recordId(committed(await a.submitRecord(a.payload(timestamp))));
  assert.equal((await a.read(a.ledger, "getRecord", accepted)).status, 0n);
  const approval = await a.review(accepted, true);
  const refusal = await a.review(rejected, false);
  const history = await a.read(a.ledger, "getHiveHistory", a.hiveId);
  assert.ok(history.includes(accepted) && !history.includes(rejected));
  assert.equal((await a.read(a.ledger, "getRecord", rejected)).status, 2n);
  const batch = id(randomUUID()), product = id(randomUUID()), ref = JSON.stringify({ name: "Produkt prove" });
  await a.persist(a.batches, a.producer, "createBatch", batch, [a.hiveId]);
  await a.persist(a.batches, a.producer, "addRecordsToBatch", batch, [accepted]);
  await a.persist(a.batches, a.producer, "closeBatch", batch);
  const created = await a.persist(a.products, a.producer, "createProduct", product, batch, id(ref), ref);
  const draft = await a.read(a.products, "getProduct", product);
  assert.equal(draft.status, 0n);
  assert.equal(draft.batchId, batch);
  const published = await a.persist(a.products, a.seller, "verifyAndPublish", product);
  const [item, proof] = await a.readTrace(product);
  assert.equal(item.traceRoot, draft.traceRoot);
  assert.ok(sameAddress(item.verifiedBy, a.seller));
  assert.ok(proof.valid);
  assert.equal(proof.recordCount, 1n);
  return [
    { scenario: "SD-BT-01", accepted, rejected, transactions: [approval.txId, refusal.txId] },
    { scenario: "SD-BT-02", batch, product, txId: created.txId },
    { scenario: "SD-BT-03", product, txId: published.txId, recordCount: Number(proof.recordCount) }
  ];
}

async function prescriptions(a) {
  const answer = [];
  for (const [index, mode] of ["direct", "supply", "cancel"].entries()) {
    const { rxId } = a.requireCommit(await a.create());
    const verify = () => a.call("pharmacist", "verifyPrescription", { rxId });
    const execution = () => a.call("pharmacist", "executePrescription", { rxId });
    assert.equal((await verify()).result.rx.status, "ACTIVE");
    let supply;
    if (mode === "supply") {
      supply = a.requireCommit(await a.startSupply(rxId)).requestId;
      assert.equal((await verify()).result.check.allowed, false);
      a.requireCommit(await a.call("depot", "completeSupplyRequest", { requestId: supply }));
      assert.equal((await verify()).result.rx.status, "ACTIVE");
      assert.equal((await a.call("depot", "getSupplyRequest", { requestId: supply })).result.status, "COMPLETED");
    }
    if (mode === "cancel") {
      a.requireCommit(await a.call("doctor", "cancelPrescription", { rxId, reason: "Anulim prove" }));
    }
    const result = await execution();
    assert.equal(a.requireCommit(result).allowed, mode !== "cancel");
    const expected = mode === "cancel" ? "CANCELLED" : "EXECUTED";
    assert.equal((await verify()).result.rx.status, expected);
    const history = (await a.call("auditor", "getHistory", { rxId })).result;
    assert.ok(history.some(row => row.action === expected && row.rxId === rxId));
    answer.push({ scenario: "SD-RE-0" + (index+1), rxId, supply, txId: result.txId, status: expected });
  }
  return answer;
}
