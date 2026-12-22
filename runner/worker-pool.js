import pLimit from "p-limit";

export async function runWithConcurrency(items, concurrency, worker, onProgress = () => {}) {
  const limit = pLimit(concurrency);
  let completed = 0;
  const tasks = items.map((item) => limit(async () => {
    const result = await worker(item);
    completed += 1;
    onProgress(completed, items.length);
    return result;
  }));
  return Promise.all(tasks);
}
