import { createHash } from "node:crypto";

export function createPrng(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function deterministicHex(seed, scope, index) {
  return `0x${createHash("sha256").update(`${seed}:${scope}:${index}`).digest("hex")}`;
}

export function buildWeightedPlan(count, definitions, seed) {
  const random = createPrng(seed);
  const totalWeight = definitions.reduce((sum, item) => sum + item.weight, 0);
  const quotas = definitions.map(({ weight, ...definition }) => {
    const exact = count * weight / totalWeight;
    return { definition, size: Math.floor(exact), remainder: exact % 1 };
  });
  let remainder = count - quotas.reduce((sum, item) => sum + item.size, 0);
  for (const item of [...quotas].sort((a, b) => b.remainder - a.remainder))
    if (remainder-- > 0) item.size++;
  const plan = quotas.flatMap(item => Array.from({ length: item.size }, () => ({ ...item.definition })));
  for (let i = plan.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [plan[i], plan[j]] = [plan[j], plan[i]];
  }
  return plan.map((item, index) => ({ ...item, index }));
}
