import { randomUUID } from "node:crypto";
import { id, ZeroHash } from "ethers";
import { evm, thor, event, committed, loadAbi } from "./network.js";
import { checks, sameAddress, verifyAfterCommit } from "./checks.js";

const abiDir = new URL("../prototipet/BeeTraceability/blockchain/abi/", import.meta.url);
export class BeeTraceabilityAdapter {
  constructor(config) { this.config = config; }

  async connect() {
    const c = this.config;
    this.net = await (c.protocol === "thor" ? thor(c) : evm(c));
    [this.registry, this.ledger, this.batches, this.products, this.inspector] = await Promise.all(
      ["ApiaryRegistry", "HiveDataLedger", "BatchRegistry", "ProductTraceability", "TraceabilityInspector"]
        .map(async name => this.net.bind(name, c[name], await loadAbi(abiDir, name)))
    );
    this.producer = c.producer || c.roles?.find(r => r.role === "producer")?.address;
    this.source = c.source || this.producer;
    this.seller = c.seller || c.roles?.find(r => r.role === "seller")?.address;
    this.hiveId = c.hiveId || id("K-001");
    this.sourceId = c.sourceId || id("MANUAL");
    const [owner, sourceAllowed, sellerAllowed] = await Promise.all([
      this.read(this.registry, "hiveOwner", this.hiveId),
      this.read(this.registry, "isAuthorizedSource", this.hiveId, this.sourceId, this.source),
      this.read(this.registry, "isAuthorizedSeller", this.seller)
    ]);
    if (!sameAddress(owner, this.producer) || !sourceAllowed || !sellerAllowed ||
        sameAddress(this.seller, this.producer) || sameAddress(this.seller, this.source))
      throw Error("Kontrolloni pronarin e kosheres, burimin dhe shitësin.");
    const task = this.payload(await this.net.timestamp());
    const recordId = this.recordId(committed(await this.submitRecord(task)));
    await this.review(recordId, true);
    this.batchId = id(randomUUID());
    await this.persist(this.batches, this.producer, "createBatch", this.batchId, [this.hiveId]);
    await this.persist(this.batches, this.producer, "addRecordsToBatch", this.batchId, [recordId]);
    await this.persist(this.batches, this.producer, "closeBatch", this.batchId);
    this.traceId = id(randomUUID());
    this.traceData = JSON.stringify({ product: "Mjaltë prove" });
    await this.persist(this.products, this.producer, "createProduct", this.traceId, this.batchId, id(this.traceData), this.traceData);
    await this.persist(this.products, this.seller, "verifyAndPublish", this.traceId);
  }

  read(...args) { return this.net.read(...args); }
  async persist(...args) { return committed(await this.net.write(...args)); }
  payload(observedAt) { return { observedAt, payloadHash: id(randomUUID()) }; }
  recordArguments(task) {
    return [this.hiveId, this.sourceId, task.observedAt, task.payloadHash, "prove:" + task.payloadHash, ZeroHash];
  }
  submitRecord(task) {
    return this.net.write(this.ledger, this.source, "submitRecord", ...this.recordArguments(task));
  }
  recordId(receipt) {
    const id = event(this.ledger, receipt, "RecordSubmitted")?.recordId;
    if (!id) throw Error("Mungon identifikuesi i regjistrimit.");
    return id;
  }
  review(id, accepted) {
    return this.persist(this.ledger, this.producer, "reviewRecord", id, accepted, accepted ? "" : "Refuzim prove");
  }

  async prepareTasks(plan) {
    const observedAt = await this.net.timestamp();
    const out = [];
    for (const item of plan) {
      const task = { ...item, ...this.payload(observedAt), productId: id(randomUUID()) };
      if (task.operation === "acceptRecord") {
        task.recordId = this.recordId(committed(await this.submitRecord(task)));
        task.beforeRecord = await this.read(this.ledger, "getRecord", task.recordId);
        const alternative = this.payload(observedAt);
        const rejectedId = this.recordId(committed(await this.submitRecord(alternative)));
        const before = await this.read(this.ledger, "getRecord", rejectedId);
        const refusal = await this.review(rejectedId, false);
        const rejected = await this.read(this.ledger, "getRecord", rejectedId);
        const rejectedEvent = event(this.ledger, refusal, "RecordRejected");
        task.alternative = {
          recordId: rejectedId, txId: refusal.txId, status: rejected.status,
          passed: before.status === 0n && rejected.status === 2n &&
            this.recordMatches(rejected, alternative, rejectedId) &&
            sameAddress(rejected.reviewedBy, this.producer) &&
            rejectedEvent?.recordId === rejectedId && rejectedEvent.reasonHash === id("Refuzim prove") &&
            sameAddress(rejectedEvent.reviewedBy, this.producer)
        };
      }
      if (task.metrics.includes("R3")) task.authorization = await this.probeAuthorization(task).catch(error =>
        ({ passed: false, error: error.message }));
      out.push(task);
    }
    if (out.some(task => task.alternative)) {
      const accepted = new Set(await this.read(this.ledger, "getHiveHistory", this.hiveId));
      for (const task of out.filter(task => task.alternative)) {
        task.alternative.historyExcluded = !accepted.has(task.alternative.recordId);
        task.alternative.passed &&= task.alternative.historyExcluded;
      }
    }
    return out;
  }

  async probeAuthorization(task) {
    const create = task.operation === "createProduct", submit = task.operation === "submitRecord";
    const contract = create ? this.products : this.ledger;
    const method = create ? "createProduct" : submit ? "submitRecord" : "reviewRecord";
    const ref = this.productReference(task);
    const args = create ? [task.productId, this.batchId, id(ref), ref] :
      submit ? this.recordArguments(task) : [task.recordId, true, ""];
    const actor = submit ? this.source : this.producer;
    const [positive, negative] = await Promise.all([
      this.net.probe(contract, actor, method, ...args),
      this.net.probe(contract, this.seller, method, ...args)
    ]);
    const expectedReason = submit ? "Burim i paautorizuar" : create ? null : "Vetem prodhuesi";
    return { authorized: actor, unauthorized: this.seller, positive, negative,
      passed: positive.allowed === true && negative.allowed === false && (!expectedReason || negative.reason?.includes(expectedReason) === true) };
  }
  productReference(task) {
    return JSON.stringify({ product: "Mjaltë prove", id: task.productId });
  }
  recordMatches(row, task, objectId) {
    return row.recordId === objectId && row.hiveId === this.hiveId &&
      row.sourceId === this.sourceId && row.observedAt === BigInt(task.observedAt) &&
      row.payloadHash === task.payloadHash && row.dataRef === "prove:" + task.payloadHash &&
      row.correctionOf === ZeroHash && row.correctedBy === ZeroHash && sameAddress(row.submittedBy, this.source);
  }

  async execute(task) {
    if (task.operation === "readTrace") {
      const [trace, evidence] = await this.readTrace(this.traceId);
      const batch = await this.read(this.batches, "getBatch", this.batchId);
      const integrity = evidence.valid && trace.batchId === this.batchId && trace.traceRoot === batch.traceRoot &&
        trace.publicDataRef === this.traceData && trace.publicDataHash === id(this.traceData) &&
        batch.closed && evidence.recordCount === BigInt(batch.recordIds.length);
      return { valid: true, status: "READ_OK", metadata: { productId: this.traceId },
        checks: checks(task, {
          R1: [trace.productId === this.traceId, "Produkti i kërkuar", this.traceId, trace.productId], // Kontrolli i R1 për BeeTraceability (saktësia e rezultatit). R1 = (Kontrolle të përmbushura të rezultatit / Kontrolle të zbatueshme të rezultatit) × 100%
          R4: [integrity, "Produkti, seria, përmbajtja dhe rrënja e rindërtuar e gjurmës", trace.traceRoot, { calculatedRoot: evidence.calculatedRoot, batch: batch.batchId, integrity }], // Kontrolli i R4 për BeeTraceability (konsistenca e të dhënave). R4 = (Kontrolle të përmbushura të konsistencës / Kontrolle të zbatueshme të konsistencës) × 100%
          R5: [evidence.recordCount > 0n && trace.status === 1n, "Seri me regjistrime dhe produkt i publikuar", true, evidence.recordCount] // Kontrolli i R5 për BeeTraceability (plotësia e evidencës dhe e historikut). R5 = (Kontrolle me evidencë të plotë / Kontrolle të zbatueshme të evidencës) × 100%
        }) };
    }
    const create = task.operation === "createProduct";
    const submit = task.operation === "submitRecord";
    const ref = this.productReference(task);
    const actor = submit ? this.source : this.producer;
    const receipt = await (submit ? this.submitRecord(task) : create
      ? this.net.write(this.products, actor, "createProduct", task.productId, this.batchId, id(ref), ref)
      : this.net.write(this.ledger, actor, "reviewRecord", task.recordId, true, ""));
    if (!receipt.valid) return { ...receipt, status: "INVALID_COMMIT" };
    return verifyAfterCommit(receipt, task, () => this.verify(task, { create, submit, ref, actor, receipt }));
  }

  async verify(task, { create, submit, ref, actor, receipt }) {
    const objectId = create ? task.productId : submit ? this.recordId(receipt) : task.recordId;
    const actual = await this.read(create ? this.products : this.ledger, create ? "getProduct" : "getRecord", objectId);
    const expectedStatus = submit || create ? 0n : 1n;
    const batch = create ? await this.read(this.batches, "getBatch", this.batchId) : null;
    const matchesObject = create
      ? actual.batchId === this.batchId && actual.traceRoot === batch.traceRoot && actual.publicDataHash === id(ref)
      : actual.hiveId === this.hiveId && actual.sourceId === this.sourceId && actual.payloadHash === task.payloadHash;
    const integrity = create
      ? matchesObject && actual.productId === objectId &&
        batch.closed && batch.recordIds.length > 0 && sameAddress(batch.producer, this.producer) &&
        actual.publicDataRef === ref
      : this.recordMatches(actual, task, objectId) &&
        (submit || (task.beforeRecord?.status === 0n && this.recordMatches(task.beforeRecord, task, objectId)));
    const transition = actual.status === expectedStatus;
    const recordedActor = create ? actual.producer : submit ? actual.submittedBy : actual.reviewedBy;
    const evidence = event(create ? this.products : this.ledger, receipt,
      create ? "ProductCreated" : submit ? "RecordSubmitted" : "RecordAccepted");
    const acceptedInHistory = task.metrics.includes("R6") ?
      (await this.read(this.ledger, "getHiveHistory", this.hiveId)).includes(objectId) : false;
    return { valid: true, txId: receipt.txId, status: "COMMITTED", metadata: { objectId, block: receipt.block },
      checks: checks(task, {
        R1: [transition && matchesObject, "Rezultati mbi objektin e synuar", objectId, actual.productId ?? actual.recordId], // Kontrolli i R1 për BeeTraceability (saktësia e rezultatit). R1 = (Kontrolle të përmbushura të rezultatit / Kontrolle të zbatueshme të rezultatit) × 100%
        R2: [transition, "Statusi i regjistrimit ose produktit", expectedStatus, actual.status], // Kontrolli i R2 për BeeTraceability (kalimi i gjendjes). R2 = (Kalime të sakta të gjendjes / Kalime të kontrolluara të gjendjes) × 100%
        R3: [sameAddress(actor, receipt.actor) && sameAddress(actor, recordedActor) && task.authorization?.passed === true, "Aktori i autorizuar pranohet dhe shitësi pa kompetencë refuzohet", actor, { recordedActor, probe: task.authorization }], // Kontrolli i R3 për BeeTraceability (roli dhe aksesi). R3 = (Vendime të sakta të autorizimit / Vendime të kontrolluara të autorizimit) × 100%
        R4: [integrity, "Përputhja me burimin, kosheren ose serinë", true, integrity], // Kontrolli i R4 për BeeTraceability (konsistenca e të dhënave). R4 = (Kontrolle të përmbushura të konsistencës / Kontrolle të zbatueshme të konsistencës) × 100%
        R5: [Boolean(evidence && evidence[0] === objectId && receipt.block != null), "Ngjarja lidhet me objektin dhe bllokun", objectId, evidence?.[0]], // Kontrolli i R5 për BeeTraceability (plotësia e evidencës dhe e historikut). R5 = (Kontrolle me evidencë të plotë / Kontrolle të zbatueshme të evidencës) × 100%
        R6: [transition && acceptedInHistory && task.alternative?.passed === true, "Pranimi përfshin të dhënën në historik dhe refuzimi shoqërues e përjashton", true, { acceptedInHistory, alternative: task.alternative }] // Kontrolli i R6 për BeeTraceability (trajtimi i degëzimit). R6 = (Degëzime të trajtuara saktë / Degëzime të kontrolluara) × 100%
      }) };
  }
  async readTrace(id) {
    return Promise.all([this.read(this.products, "getPublicTrace", id), this.read(this.inspector, "inspect", id)]);
  }
  close() { this.net?.close(); }
}
