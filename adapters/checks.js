import { check, failedChecksForTask } from "../lib/functional-metrics.js";

export const sameAddress = (a, b) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());
export function checks(task, outcomes) {
  return task.metrics.map(metric => {
    const value = outcomes[metric];
    if (!value) throw Error("Mungon kontrolli " + metric + " për " + task.operation);
    const [passed, assertion, expected, actual] = value;
    return check(metric, passed, { assertion, expected, actual });
  });
}

export async function verifyAfterCommit(receipt, task, verify) {
  try {
    return await verify();
  } catch (error) {
    if (receipt?.valid !== true) throw error;
    return {
      valid: true, txId: receipt.txId, status: "CHECK_ERROR",
      metadata: { block: receipt.block ?? null, verificationError: error.message },
      checks: failedChecksForTask(task, error.message)
    };
  }
}
