// The pg query timeout starts after pool checkout. Keep the complete probe
// within Docker's deadline and share a pending checkout during an outage.
export function databaseProbe(database, timeoutMs = 2000) {
  let pending;
  return () => {
    if (pending) return pending;
    let timer;
    const query = database.query({ text: "SELECT 1", query_timeout: timeoutMs })
      .finally(() => {
        clearTimeout(timer);
        pending = null;
      });
    // Reuse even a timed-out result until the driver releases the query.
    pending = Promise.race([
      query,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Database readiness timed out")), timeoutMs);
      })
    ]);
    return pending;
  };
}
