const MAX_CONCURRENCY = 4;

function workerCountFor(limit) {
  const requested = Number(limit);
  if (!Number.isFinite(requested) || requested <= 0) return 1;
  return Math.min(MAX_CONCURRENCY, Math.floor(requested));
}

export async function mapLimit(items, limit, fn) {
  const values = Array.isArray(items) ? items : [];
  const output = new Array(values.length);
  let next = 0;
  const workerCount = Math.min(workerCountFor(limit), values.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (next < values.length) {
      const index = next;
      next += 1;
      output[index] = await fn(values[index], index);
    }
  }));
  return output;
}
