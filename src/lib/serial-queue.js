/** Run every task in submission order, returning each caller its own result. */
export function createSerialQueue() {
  let tail = Promise.resolve();
  return function enqueue(task) {
    const result = tail.then(task, task);
    // Keep the chain alive regardless of how the caller's task settled; the
    // caller still receives the original (possibly rejecting) promise.
    tail = result.then(() => {}, () => {});
    return result;
  };
}
