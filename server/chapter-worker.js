import { fetchChapters, retryDelay } from "../src/lib/chapter-fetch.js";
import { catalogSource } from "../src/lib/chapter-catalog.js";

const HOUR = 3600000;

export function refreshDelay(data, now, policy = { minimumMinutes: 60 }) {
  return Math.max(activityDelay(data, now), policy.minimumMinutes * 60000);
}

function activityDelay(data, now) {
  const latest = Date.parse(data.recent.at(-1).publishedAt);
  const previous = Date.parse(data.recent.at(-2)?.publishedAt);
  if (now - latest > 90 * 24 * HOUR) return 7 * 24 * HOUR;
  if (now - latest > 30 * 24 * HOUR) return 24 * HOUR;
  if (now - latest < 2 * 24 * HOUR && latest <= now) {
    return latest - previous < 12 * HOUR && latest > previous ? HOUR : 3 * HOUR;
  }
  return 6 * HOUR;
}

export async function discover(row, fetchImpl, shutdown) {
  const source = catalogSource(row.site, row.work_id);
  if (!source) return { outcome: "unsupported" };
  return fetchChapters(source, row.work_id, fetchImpl, row, shutdown);
}

// A session lock spans one bounded request. No transaction remains open
// during the fetch. Other replicas skip this tick rather than waiting.
export async function refreshOne(pool, sites, fetchImpl = fetch, shutdown) {
  const client = await pool.connect();
  let locked = false;
  try {
    locked = (await client.query("SELECT pg_try_advisory_lock(hashtext('chapter-worker')) AS locked")).rows[0].locked;
    if (!locked) return;
    const { rows: [row] } = await client.query(`
      SELECT c.*, coalesce(l.failures, 0) AS site_failures
      FROM chapter_catalog c LEFT JOIN chapter_site_limits l USING (site)
      WHERE c.site = ANY($1) AND c.expires_at > now() AND c.due_at <= now()
        AND (l.retry_at IS NULL OR l.retry_at <= now())
      ORDER BY c.due_at LIMIT 1`, [sites]);
    if (!row) return;
    const result = await discover(row, fetchImpl, shutdown);
    if (shutdown?.aborted) return;
    const { outcome, data, etag, modified } = result;
    const policy = catalogSource(row.site, row.work_id)?.policy;
    const delay = data
      ? refreshDelay(data, Date.now(), policy)
      : outcome === "gone" ? 24 * HOUR : retryDelay(row.failures, result.retryMs);
    const siteFailure = !data && outcome !== "gone" && outcome !== "layout";
    const cooldown = siteFailure ? retryDelay(row.site_failures, result.retryMs) : policy.spacingSeconds * 1000;
    await client.query(`
      WITH limits AS (
        INSERT INTO chapter_site_limits(site, retry_at, failures)
        VALUES ($1, now() + $3 * interval '1 millisecond', $4)
        ON CONFLICT (site) DO UPDATE SET retry_at=excluded.retry_at, failures=excluded.failures
      )
      UPDATE chapter_catalog SET outcome=$5, due_at=now() + $6 * interval '1 millisecond',
        failures=$7, snapshot=coalesce($8::jsonb, snapshot),
        verified_at=CASE WHEN $8 IS NULL THEN verified_at ELSE now() END,
        etag=$9, modified=$10
      WHERE site=$1 AND work_id=$2`,
    [row.site, row.work_id, cooldown, siteFailure ? row.site_failures + 1 : 0, outcome, delay,
      data ? 0 : row.failures + 1, data || null, etag, modified]);
    return { site: row.site, outcome };
  } finally {
    try {
      if (locked) await client.query("SELECT pg_advisory_unlock(hashtext('chapter-worker'))");
    } catch (error) {
      client.release(error);
      throw error;
    }
    client.release();
  }
}

export function startCatalog(pool, sites, log) {
  const shutdown = new AbortController();
  let active;
  let nextReport = 0;
  async function tick() {
    if (Date.now() >= nextReport) {
      nextReport = Date.now() + HOUR;
      await pool.query("DELETE FROM chapter_catalog WHERE expires_at <= now()");
      const { rows } = await pool.query(`
        SELECT site, outcome, count(*) AS works, count(*) FILTER (WHERE due_at <= now()) AS backlog,
          max(now() - due_at) FILTER (WHERE due_at <= now()) AS oldest_overdue,
          max(verified_at) AS last_success, min(verified_at) AS oldest_check
        FROM chapter_catalog GROUP BY site, outcome`);
      if (rows.length) log.info({ sites: rows }, "Chapter catalog health");
    }
    if (sites.length) {
      const result = await refreshOne(pool, sites, fetch, shutdown.signal);
      if (result && !["ok", "unchanged"].includes(result.outcome)) log.warn(result, "Chapter refresh unavailable");
    }
  }
  const timer = setInterval(() => {
    active ||= tick().catch((error) => log.error({ code: error.code }, "Chapter worker failed")).finally(() => { active = null; });
  }, sites.length ? 5000 : HOUR);
  timer.unref();
  return async () => {
    clearInterval(timer);
    shutdown.abort();
    await active;
  };
}
