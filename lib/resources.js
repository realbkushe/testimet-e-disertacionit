import si from "systeminformation/lib/index.js";

export class ResourceSampler {
  constructor(intervalMs) {
    this.intervalMs = intervalMs;
    this.samples = [];
    this.timer = null;
    this.pending = null;
  }

  async sample() {
    const [load, memory] = await Promise.all([si.currentLoad(), si.mem()]);
    this.samples.push({
      at: new Date().toISOString(),
      cpuPercent: Number(load.currentLoad.toFixed(2)),
      usedMemoryBytes: memory.active
    });
  }

  async start() {
    await this.sample();
    this.timer = setInterval(() => {
      if (!this.pending) this.pending = this.sample().catch(() => {}).finally(() => { this.pending = null; });
    }, this.intervalMs);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    await this.pending;
    await this.sample();
    const cpu = this.samples.map((item) => item.cpuPercent);
    const memory = this.samples.map((item) => item.usedMemoryBytes);
    return {
      samples: this.samples,
      averageCpuPercent: average(cpu),
      peakCpuPercent: Math.max(...cpu),
      peakMemoryBytes: Math.max(...memory)
    };
  }
}

function average(values) {
  return Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(2));
}
