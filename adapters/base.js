export class BenchmarkAdapter {
  constructor(config, context) {
    this.config = config;
    this.context = context;
  }

  async connect() {
    throw new Error("connect() duhet te implementohet nga adapteri.");
  }

  async prepareTasks() {
    throw new Error("prepareTasks() duhet te implementohet nga adapteri.");
  }

  async execute() {
    throw new Error("execute() duhet te implementohet nga adapteri.");
  }

  async close() {}

  result({ valid, txId = null, status, metadata = {}, checks = [] }) {
    return { valid, txId, status, metadata, checks };
  }
}

export function withTimeout(promise, timeoutMs, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} tejkaloi ${timeoutMs} ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
