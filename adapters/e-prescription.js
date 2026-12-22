import { randomUUID, createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { localUrl } from "./network.js";
import { checks, verifyAfterCommit } from "./checks.js";

const code = "BENCH-" + randomUUID().slice(0, 8).toUpperCase();
const roles = ["doctor", "pharmacist", "depot", "admin", "auditor"];
const base = "../prototipet/E-Prescription/integration/";
const sha256 = value => createHash("sha256").update(value).digest("hex");
export class EPrescriptionAdapter {
  constructor(config) { this.config = config; }

  async connect() {
    if (this.config.url) {
      this.url = localUrl(this.config.url);
      const value = await (await fetch(new URL("/mode", this.url))).json();
      if (value.mode !== "memory") throw Error("Pritet mënyra lokale në memorie për provën e shpejtë.");
      this.tokens = value.roles;
    } else {
      const { connection } = await import(this.config.gatewayModule || base + "gateway/connection.js");
      this.connections = {};
      for (const role of roles) this.connections[role] = connection(role, this.config.users?.[role] || role);
      ({ operations: this.operations } = await import(base + "routes/operations.js"));
      ({ submit: this.submit } = await import(base + "gateway/transactionStatus.js"));
    }
    this.requireCommit(await this.call("admin", "registerDrug", { code, name: "Produkt prove" }));
  }

  requireCommit(response) {
    if (response.valid !== true || !response.result) throw Error("Shkrimi përgatitor nuk u konfirmua.");
    return response.result;
  }

  async call(role, method, fields, { evaluate = false } = {}) {
    if (this.url) {
      const response = await fetch(new URL("/api/" + method, this.url), {
        method: "POST", headers: { "Content-Type": "application/json",
          Authorization: "Bearer " + this.tokens[role], ...(evaluate ? { "X-Benchmark-Evaluate": "1" } : {}) },
        body: JSON.stringify(fields), signal: AbortSignal.timeout(this.config.timeoutMs)
      });
      if (!response.ok) {
        const problem = await response.json().catch(() => ({}));
        throw Error(problem.error || "HTTP " + response.status);
      }
      const value = await response.json();
      if (evaluate && value.evaluated !== true) throw Error("Shërbimi në memorie nuk konfirmoi provën pa shkrim.");
      return value;
    }
    const [name, allowed, args, endorsingOrganizations, secret] = this.operations[method];
    if (!allowed.includes(role)) throw Error("Roli nuk e lejon veprimin.");
    const contract = this.connections[role].network.getContract("eprescription", name);
    const options = { arguments: args.map(key => String(fields[key])) };
    if (endorsingOrganizations) options.endorsingOrganizations = endorsingOrganizations;
    if (secret) options.transientData = {
      [secret]: Buffer.from(secret === "reason" ? fields[secret] : JSON.stringify(fields[secret]))
    };
    const proposal = contract.newProposal(method, options);
    if (evaluate || !endorsingOrganizations) return { result: JSON.parse(Buffer.from(await proposal.evaluate()).toString()) };
    return this.submit(proposal);
  }

  prescriptionInput() {
    return {
      validUntil: Math.floor(Date.now() / 1000) + 86400,
      prescription: { patientId: "PROVE-" + randomUUID(), drugs: [{ code, quantity: 1, dose: "1", instructions: "Të dhëna prove" }] }
    };
  }
  create(input = this.prescriptionInput()) {
    return this.call("doctor", "createPrescription", input);
  }

  startSupply(rxId) {
    return this.call("pharmacist", "openSupplyRequest", { rxId, missingDrugs: [{ code, quantity: 1 }] });
  }

  async probeAuthorization(task) {
    const method = task.operation === "readPrescription" ? "getPrescription" :
      task.operation === "completeSupply" ? "completeSupplyRequest" : task.operation;
    const role = task.role === "depot" ? "doctor" : "depot";
    const fields = method === "createPrescription" ? task.input :
      { rxId: task.rxId, requestId: task.requestId, reason: task.reason };
    if (this.url) {
      const response = await fetch(new URL("/api/" + method, this.url), {
        method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + this.tokens[role] },
        body: JSON.stringify(fields), signal: AbortSignal.timeout(this.config.timeoutMs)
      });
      const result = await response.json().catch(() => ({}));
      return { role, method, mode: "http-access", passed: response.status === 403 &&
        result.error?.includes("paautorizuar") === true, response: response.status };
    }
    const [name, , args, , secret] = this.operations[method];
    const contract = this.connections[role].network.getContract("eprescription", name);
    const options = { arguments: args.map(key => String(fields[key])) };
    if (secret) options.transientData = {
      [secret]: Buffer.from(secret === "reason" ? fields[secret] : JSON.stringify(fields[secret]))
    };
    try {
      await contract.newProposal(method, options).evaluate();
      return { role, method, mode: "chaincode-evaluate", passed: false, response: "ACCEPTED" };
    } catch (error) {
      const reasons = [error.message, ...Array.from(error.details || [], item => item.message || "")].join(" ");
      const denied = /Veprim i paautorizuar|Akses i kufizuar/i.test(reasons);
      return { role, method, mode: "chaincode-evaluate", passed: denied, response: denied ? "ACCESS_DENIED" : reasons };
    }
  }

  async cancelledExecution(rxId) {
    return (await this.call("pharmacist", "executePrescription", { rxId }, { evaluate: true })).result;
  }

  async prepareTasks(plan) {
    const tasks = [];
    for (const item of plan) {
      const task = { ...item, reason: "Anulim prove", input: this.prescriptionInput() };
      if (item.operation !== "createPrescription") {
        task.rxId = this.requireCommit(await this.create(task.input)).rxId;
      }
      if (item.operation === "completeSupply") {
        task.requestId = this.requireCommit(await this.startSupply(task.rxId)).requestId;
        task.beforeSupply = (await this.call("depot", "getSupplyRequest", { requestId: task.requestId })).result;
        task.beforeConditions = (await this.call("pharmacist", "verifyPrescription", { rxId: task.rxId })).result.check;
      }
      if (item.operation === "readPrescription") {
        task.scenario = ["SD-RE-01", "SD-RE-02", "SD-RE-03"][item.index % 3];
        if (task.scenario === "SD-RE-02") {
          const { requestId } = this.requireCommit(await this.startSupply(task.rxId));
          this.requireCommit(await this.call("depot", "completeSupplyRequest", { requestId }));
        }
        const cancelled = task.scenario === "SD-RE-03";
        this.requireCommit(await this.call(cancelled ? "doctor" : "pharmacist",
          cancelled ? "cancelPrescription" : "executePrescription", { rxId: task.rxId, reason: task.reason }));
        task.expected = cancelled ? "CANCELLED" : "EXECUTED";
      }
      if (task.rxId) {
        task.before = (await this.call("pharmacist", "getPrescription", { rxId: task.rxId })).result;
      }
      if (task.metrics.includes("R3")) task.authorization = await this.probeAuthorization(task).catch(error =>
        ({ passed: false, error: error.message }));
      tasks.push(task);
    }
    return tasks;
  }

  async execute(task) {
    const method = task.operation;
    const read = method === "readPrescription";
    const supply = method === "completeSupply";
    const fields = { rxId: task.rxId, requestId: task.requestId, reason: task.reason };
    const value = method === "createPrescription" ? await this.create(task.input) :
      await this.call(task.role, read ? "getPrescription" : supply ? "completeSupplyRequest" : method, fields);
    if (!read && value.valid !== true) return { valid: false, txId: value.txId, status: "INVALID_COMMIT", metadata: { code: value.code } };
    return verifyAfterCommit(value, task, () => this.verify(task, { method, read, supply, fields, value }));
  }

  async verify(task, { method, read, supply, fields, value }) {
    const rxId = task.rxId || value.result.rxId;
    const [rx, history, supplyRow] = await Promise.all([
      read ? value : this.call("pharmacist", "getPrescription", { rxId }),
      this.call("auditor", "getHistory", { rxId }),
      supply ? this.call("depot", "getSupplyRequest", fields) : null
    ]).then(values => values.map(value => value?.result));
    const expected = task.expected || (method === "executePrescription" ? "EXECUTED" :
      method === "cancelPrescription" ? "CANCELLED" : "ACTIVE");
    const result = rx.rxId === rxId && rx.status === expected && (read || (supply
      ? value.result.status === "COMPLETED" : value.result.status === expected));
    const expectedMsp = { doctor: "MedicalMSP", pharmacist: "PharmacyMSP", depot: "DepotMSP" }[task.role];
    const action = { createPrescription: "CREATED", executePrescription: "EXECUTED", cancelPrescription: "CANCELLED", completeSupply: "SUPPLY_COMPLETED" }[method];
    const entry = read ? history.find(row => row.action === expected) : history.find(row => row.action === action &&
      (row.txId === value.txId || (this.url && "RX-" + row.txId === rxId && action === "CREATED")));
    const access = read ? Boolean(rx.details && task.role === "pharmacist") :
      Boolean(entry && entry.organization === expectedMsp && entry.role === task.role);
    const immutable = !task.before || ["rxId", "doctor", "payloadHash", "createdAt", "validUntil", "createdByMSP"]
      .every(key => rx[key] === task.before[key]);
    const prescriptionOK = rx.rxId === rxId && rx.validUntil === task.input.validUntil &&
      rx.payloadHash === sha256(JSON.stringify(task.input.prescription)) &&
      isDeepStrictEqual(rx.details, task.input.prescription);
    const supplyOK = !supply || (task.beforeSupply?.status === "OPEN" &&
      supplyRow?.requestId === fields.requestId && supplyRow?.status === "COMPLETED" &&
      supplyRow.payloadHash === task.beforeSupply.payloadHash && supplyRow.createdAt === task.beforeSupply.createdAt &&
      isDeepStrictEqual(supplyRow.items, task.beforeSupply.items) &&
      isDeepStrictEqual(supplyRow.items, [{ code, quantity: 1 }]));
    const consistency = immutable && prescriptionOK && supplyOK;
    const branch = await this.verifyBranch(task, { method, supply, rxId, rx, supplyOK })
      .catch(error => ({ passed: false, error: error.message }));
    const evidence = Boolean(entry && entry.rxId === rxId && entry.txId && entry.time);
    return { valid: true, txId: value.txId || null, status: read ? "READ_OK" : "COMMITTED",
      metadata: { rxId, block: value.block ?? null, status: rx.status },
      checks: checks(task, {
        R1: [result, "Rezultati i kërkuar mbi recetën ose furnizimin", expected, rx.status], // Kontrolli i R1 për receta elektronike (saktësia e rezultatit). R1 = (Kontrolle të përmbushura të rezultatit / Kontrolle të zbatueshme të rezultatit) × 100%
        R2: [rx.status === expected && (!supply || supplyRow?.status === "COMPLETED"), "Gjendja pas veprimit", expected, rx.status], // Kontrolli i R2 për receta elektronike (kalimi i gjendjes). R2 = (Kalime të sakta të gjendjes / Kalime të kontrolluara të gjendjes) × 100%
        R3: [access && task.authorization?.passed === true, "Roli i autorizuar pranohet dhe roli pa kompetencë refuzohet", task.role, { recordedRole: entry?.role ?? null, probe: task.authorization }], // Kontrolli i R3 për receta elektronike (roli dhe aksesi). R3 = (Vendime të sakta të autorizimit / Vendime të kontrolluara të autorizimit) × 100%
        R4: [consistency, "Identifikuesit, përmbajtja, sasitë dhe fushat e pandryshueshme përputhen para/pas veprimit", true, { immutable, prescriptionOK, supplyOK }], // Kontrolli i R4 për receta elektronike (konsistenca e të dhënave). R4 = (Kontrolle të përmbushura të konsistencës / Kontrolle të zbatueshme të konsistencës) × 100%
        R5: [evidence, "Historiku ruan veprimin, kohën dhe transaksionin", action ?? expected, entry?.action ?? null], // Kontrolli i R5 për receta elektronike (plotësia e evidencës dhe e historikut). R5 = (Kontrolle me evidencë të plotë / Kontrolle të zbatueshme të evidencës) × 100%
        R6: [result && branch?.passed === true, // Kontrolli i R6 për receta elektronike (trajtimi i degëzimit). R6 = (Degëzime të trajtuara saktë / Degëzime të kontrolluara) × 100%
          "Furnizimi heq pengesën pa ekzekutuar recetën dhe anulimi pengon ekzekutimin pasues", expected, branch]
      }) };
  }

  async verifyBranch(task, { method, supply, rxId, rx, supplyOK }) {
    if (method === "cancelPrescription") {
      const refusal = await this.cancelledExecution(rxId);
      const after = (await this.call("pharmacist", "getPrescription", { rxId })).result;
      return { passed: refusal.allowed === false && refusal.reasons?.includes("INACTIVE") === true &&
        after.status === "CANCELLED" && after.payloadHash === rx.payloadHash &&
        after.executionTxId === rx.executionTxId && after.executedAt === rx.executedAt &&
        rx.reasonHash === sha256(task.reason), result: refusal.allowed, reasons: refusal.reasons, status: after.status };
    }
    if (supply) {
      const after = (await this.call("pharmacist", "verifyPrescription", { rxId })).result;
      return { passed: task.beforeConditions?.allowed === false &&
        task.beforeConditions.reasons?.includes("SUPPLY_PENDING") === true &&
        after.check.allowed === true && after.rx.status === "ACTIVE" && supplyOK,
        before: task.beforeConditions, after: after.check };
    }
    return null;
  }

  close() { for (const c of Object.values(this.connections || {})) c.close(); }
}
