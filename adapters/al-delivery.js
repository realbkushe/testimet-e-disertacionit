import { evm, event, committed, loadAbi } from "./network.js";
import { checks, sameAddress, verifyAfterCommit } from "./checks.js";

const abiDir = new URL("../prototipet/AL-Delivery/abi/", import.meta.url);
const quantity = 1n;

export class AlDeliveryAdapter {
  constructor(config) { this.config = config; }

  async connect() {
    const c = this.config;
    this.net = await evm(c);
    [this.workflow, this.inventory, this.history, this.actors, this.catalog] = await Promise.all(
      ["DeliveryWorkflow", "InventoryLedger", "DeliveryHistory", "ActorRegistry", "ProductCatalog"].map(async name => {
        const key = name.charAt(0).toLowerCase() + name.slice(1) + "Address";
        return this.net.bind(name, c[key], await loadAbi(abiDir, name));
      })
    );
    this.operator = await this.read(this.actors, "centralOperator");
    this.businesses = c.businesses || c.roles?.filter(role => /Biznesi/.test(role.label)).map(role => role.address);
    if (!this.businesses?.length) throw Error("Konfiguroni bizneset aktive për provën.");
    this.product = c.productId || (await this.read(this.catalog, "getProducts"))[0][0];
    if (!await this.read(this.catalog, "isActiveProduct", this.product)) throw Error("Produkti i provës nuk është aktiv.");
    for (const business of this.businesses)
      if (!await this.read(this.actors, "isActiveBusiness", business)) throw Error("Biznes joaktiv: " + business);
  }

  read(...args) { return this.net.read(...args); }
  write(actor, ...args) { return this.net.write(this.workflow, actor, ...args); }

  async open(business, returns = false) {
    const receipt = committed(await (returns
      ? this.write(business, "createReturnRequest", this.product, quantity)
      : this.write(this.operator, "createTransferRequest", business, this.product, quantity)));
    const opened = event(this.workflow, receipt, "RequestOpened");
    if (!opened) throw Error("Mungon ngjarja RequestOpened.");
    return opened.requestId;
  }

  async prepareTasks(plan) {
    const tasks = [];
    for (const item of plan) {
      const business = this.businesses[item.index % this.businesses.length];
      const returning = item.operation === "confirmReturn" || (item.operation === "readRequestBundle" && item.index % 3 === 1);
      const scenario = item.operation !== "readRequestBundle" ? item.scenario :
        ["SD-AD-01", "SD-AD-02", "SD-AD-03"][item.index % 3];
      const requestId = item.operation === "createTransfer" ? null : await this.open(business, returning);
      if (item.operation === "readRequestBundle") {
        committed(await (scenario === "SD-AD-03"
          ? this.write(business, "rejectRequest", requestId, "Refuzim prove")
          : this.write(returning ? this.operator : business, "confirmRequest", requestId)));
      }
      const task = { ...item, scenario, business, requestId, returning, reason: "Refuzim prove" };
      if (task.metrics.includes("R3")) task.authorization = await this.probeAuthorization(task);
      tasks.push(task);
    }
    return tasks;
  }

  async probeAuthorization(task) {
    const opening = task.operation === "createTransfer";
    const rejecting = task.operation === "rejectTransfer";
    const wrongActor = opening ? task.business : task.returning ? task.business : this.operator;
    const method = opening ? "createTransferRequest" : rejecting ? "rejectRequest" : "confirmRequest";
    const args = opening ? [task.business, this.product, quantity] :
      rejecting ? [task.requestId, task.reason] : [task.requestId];
    const expected = opening ? "Vetem operatori qendror" :
      rejecting ? "Vetem pala marrese refuzon" : "Vetem pala marrese konfirmon";
    const probe = await this.net.probe(this.workflow, wrongActor, method, ...args).catch(error =>
      ({ allowed: null, reason: error.message }));
    return { actor: wrongActor, expected, ...probe, passed: probe.allowed === false && probe.reason?.includes(expected) === true };
  }

  async execute(task) {
    const opening = task.operation === "createTransfer";
    const rejecting = task.operation === "rejectTransfer";
    const reading = task.operation === "readRequestBundle";
    const sender = task.returning ? task.business : this.operator;
    const receiver = task.returning ? this.operator : task.business;
    const actor = opening ? sender : receiver;
    const receipt = reading ? null : await (opening
      ? this.write(actor, "createTransferRequest", receiver, this.product, quantity)
      : rejecting ? this.write(actor, "rejectRequest", task.requestId, task.reason)
        : this.write(actor, "confirmRequest", task.requestId));
    if (receipt && !receipt.valid) return { ...receipt, status: "INVALID_COMMIT" };
    return verifyAfterCommit(receipt, task, () => this.verify(task, { opening, rejecting, reading, sender, receiver, actor, receipt }));
  }

  async verify(task, { opening, rejecting, reading, sender, receiver, actor, receipt }) {
    const requestId = opening ? event(this.workflow, receipt, "RequestOpened")?.requestId : task.requestId;
    if (requestId == null) return { valid: true, txId: receipt.txId, status: "COMMITTED",
      checks: checks(task, Object.fromEntries(task.metrics.map(m => [m, [false, "Mungon identifikuesi i kërkesës", "RequestOpened", null]]))) };
    const [request, history] = await Promise.all([
      this.read(this.workflow, "getRequest", requestId), this.read(this.history, "getRecords", requestId)
    ]);
    const last = history.at(-1);
    const expectedStatus = opening ? 1 : rejecting || (reading && task.scenario === "SD-AD-03") ? 3 : 2;
    const state = Number(request.status) === expectedStatus;
    const linked = request.id === requestId && sameAddress(sender, request.sender) &&
      sameAddress(receiver, request.receiver) && request.productId === this.product && request.quantity === quantity;
    const authorized = !receipt || (sameAddress(actor, receipt.actor) &&
      sameAddress(actor, opening ? request.initiator : request.decidedBy) && task.authorization?.passed === true);
    const evidence = Boolean(last && last.requestId === requestId && last.blockNumber > 0 && last.timestamp > 0 &&
      Number(last.actionCode) === expectedStatus && (!receipt || (sameAddress(last.actor, actor) && last.blockNumber === BigInt(receipt.block))));
    const change = reading ? null : event(this.inventory, receipt,
      opening ? "InventoryReserved" : rejecting ? "ReservationReleased" : "InventorySettled");
    const inventoryEventOK = reading ? true :
      Boolean(change && change.productId === this.product && change.quantity === quantity &&
        (opening || rejecting ? sameAddress(change.account, sender) :
          sameAddress(change.sender, sender) && sameAddress(change.receiver, receiver) &&
          change.senderBalance === last?.senderBalance && change.receiverBalance === last?.receiverBalance));
    const block = Number(receipt?.block ?? last?.blockNumber);
    const reconciliation = await this.inventoryAtBlock(request, block, receipt?.txId, expectedStatus);
    const inventoryOK = inventoryEventOK && reconciliation.passed;
    const reasonOK = !(rejecting || (reading && task.scenario === "SD-AD-03")) || request.rejectionReason === task.reason;
    return { valid: true, txId: receipt?.txId || null, status: reading ? "READ_OK" : "COMMITTED",
      metadata: { requestId, block: receipt?.block ?? null },
      checks: checks(task, {
        R1: [state && linked && reasonOK, "Rezultati, palët dhe produkti i kërkesës", expectedStatus, Number(request.status)], // Kontrolli i R1 për AL-Delivery (saktësia e rezultatit). R1 = (Kontrolle të përmbushura të rezultatit / Kontrolle të zbatueshme të rezultatit) × 100%
        R2: [state, "Statusi i kërkesës", expectedStatus, Number(request.status)], // Kontrolli i R2 për AL-Delivery (kalimi i gjendjes). R2 = (Kalime të sakta të gjendjes / Kalime të kontrolluara të gjendjes) × 100%
        R3: [authorized, "Aktori i autorizuar pranohet dhe aktori tjetër refuzohet", { authorized: actor, forbidden: task.authorization?.actor }, { signer: receipt?.actor, probe: task.authorization }], // Kontrolli i R3 për AL-Delivery (roli dhe aksesi). R3 = (Vendime të sakta të autorizimit / Vendime të kontrolluara të autorizimit) × 100%
        R4: [linked && inventoryOK, "Ndryshimet e inventarit përputhen me ngjarjet dhe gjendjen para/pas bllokut", true, reconciliation], // Kontrolli i R4 për AL-Delivery (konsistenca e të dhënave). R4 = (Kontrolle të përmbushura të konsistencës / Kontrolle të zbatueshme të konsistencës) × 100%
        R5: [evidence, "Lidhja e historikut me kërkesën, aktorin dhe bllokun", true, evidence], // Kontrolli i R5 për AL-Delivery (plotësia e evidencës dhe e historikut). R5 = (Kontrolle me evidencë të plotë / Kontrolle të zbatueshme të evidencës) × 100%
        R6: [state && reasonOK && inventoryOK, "Refuzimi ruan arsyen, liron rezervimin dhe nuk transferon produktin", task.reason, { reason: request.rejectionReason, inventory: reconciliation }] // Kontrolli i R6 për AL-Delivery (trajtimi i degëzimit). R6 = (Degëzime të trajtuara saktë / Degëzime të kontrolluara) × 100%
      }) };
  }

  async inventoryAtBlock(request, block, txId, expectedStatus) {
    if (!Number.isSafeInteger(block) || block < 1) return { passed: false, block };
    const accounts = [request.sender, request.receiver];
    const snapshot = async (account, blockTag) => {
      const [total, reserved, available] = await Promise.all(
        ["getInventory", "getReservedInventory", "getAvailableInventory"].map(method =>
          this.read(this.inventory, method, account, request.productId, { blockTag })));
      return { total, reserved, available };
    };
    const [before, after, logs, historyLogs] = await Promise.all([
      Promise.all(accounts.map(account => snapshot(account, block - 1))),
      Promise.all(accounts.map(account => snapshot(account, block))),
      this.net.logs(this.inventory, block),
      txId ? [] : this.net.logs(this.history, block)
    ]);
    const historyLog = historyLogs.find(log => {
      const item = this.history.interface.parseLog(log);
      return item?.name === "ActionRecorded" && item.args.requestId === request.id &&
        Number(item.args.actionCode) === expectedStatus;
    });
    const decisionTx = txId || historyLog?.transactionHash;
    const expected = before.map(row => ({ total: row.total, reserved: row.reserved }));
    const index = address => accounts.findIndex(account => sameAddress(account, address));
    const change = (address, total, reserved) => {
      const i = index(address);
      if (i !== -1) { expected[i].total += total; expected[i].reserved += reserved; }
    };
    let consistent = true, matched = false;
    for (const log of [...logs].sort((a, b) => a.index - b.index)) {
      const parsed = this.inventory.interface.parseLog(log);
      if (!parsed || parsed.args.productId !== request.productId) continue;
      const args = parsed.args;
      if (log.transactionHash === decisionTx && args.quantity === request.quantity) {
        if (expectedStatus === 1 && parsed.name === "InventoryReserved" && sameAddress(args.account, request.sender)) matched = true;
        if (expectedStatus === 3 && parsed.name === "ReservationReleased" && sameAddress(args.account, request.sender)) matched = true;
        if (expectedStatus === 2 && parsed.name === "InventorySettled" && sameAddress(args.sender, request.sender) &&
            sameAddress(args.receiver, request.receiver)) matched = true;
      }
      if (parsed.name === "OpeningInventoryRecorded") change(args.account, args.quantity, 0n);
      if (parsed.name === "InventoryReserved") change(args.account, 0n, args.quantity);
      if (parsed.name === "ReservationReleased") change(args.account, 0n, -args.quantity);
      if (parsed.name === "InventorySettled") {
        change(args.sender, -args.quantity, -args.quantity);
        change(args.receiver, args.quantity, 0n);
        const s = index(args.sender), r = index(args.receiver);
        if ((s !== -1 && expected[s].total !== args.senderBalance) ||
            (r !== -1 && expected[r].total !== args.receiverBalance)) consistent = false;
      }
    }
    const invariant = row => row.total >= row.reserved && row.reserved >= 0n && row.available === row.total - row.reserved;
    const passed = matched && consistent && before.every(invariant) && after.every(invariant) &&
      after.every((row, i) => row.total === expected[i].total && row.reserved === expected[i].reserved);
    return { passed, matched, block, txId: decisionTx || null, accounts, before, after, expected, blockEvents: logs.length };
  }

  close() { this.net?.close(); }
}
