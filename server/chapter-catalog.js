import { API_CONTRACTS } from "../src/lib/api-version.js";
import { catalogSource, CATALOG_BATCH, MAX_AGE_MS, snapshot, validSnapshot } from "../src/lib/chapter-catalog.js";

const HOUR = 3600000;
const MAX_BYTES = 2 * 1024 * 1024;
const CAPACITY = 5000;

export function validBatch(body) {
  return Array.isArray(body?.works) && Object.keys(body).length === 1 &&
    body.works.length > 0 && body.works.length <= CATALOG_BATCH &&
    body.works.every((work) => work && Object.keys(work).length === 2 && catalogSource(work.site, work.id));
}

// Serialize admission, never network I/O. Renew demand without keeping
// account-to-work mappings. A full queue still serves existing entries.
export async function lookupWorks(pool, works) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('chapter-admission'))");
    const args = [JSON.stringify(works)];
    const requested = "SELECT DISTINCT site, id FROM jsonb_to_recordset($1::jsonb) AS w(site text, id text)";
    await client.query(`
      WITH requested AS (${requested})
      INSERT INTO chapter_catalog(site, work_id, expires_at)
      SELECT site, id, now() + interval '8 days' FROM requested r
      WHERE NOT EXISTS (SELECT FROM chapter_catalog c WHERE c.site=r.site AND c.work_id=r.id)
      LIMIT (SELECT greatest(0, $2 - count(*)) FROM chapter_catalog)
      ON CONFLICT DO NOTHING`, [...args, CAPACITY]);
    const { rows } = await client.query(`
      WITH requested AS (${requested})
      UPDATE chapter_catalog c SET expires_at = now() + interval '8 days'
      FROM requested r WHERE c.site=r.site AND c.work_id=r.id
      RETURNING c.site, c.work_id AS id, c.snapshot,
        EXTRACT(epoch FROM now()-c.verified_at)*1000 AS age`, args);
    await client.query("COMMIT");
    return rows.filter((row) => row.snapshot && row.age != null && Number(row.age) < MAX_AGE_MS)
      .map(({ site, id, snapshot, age }) => ({ site, id, ageMs: Math.max(0, Math.floor(Number(age))), ...snapshot }));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function registerCatalog(app, pool, sites) {
  app.post(API_CONTRACTS.v1.endpoints.chapterCatalog.path, { bodyLimit: 8192 }, async (request, reply) => {
    if (!validBatch(request.body)) return reply.code(400).send({ error: "invalid works" });
    const works = request.body.works.filter(({ site }) => sites.includes(site));
    reply.header("cache-control", "no-store");
    return { results: works.length ? await lookupWorks(pool, works) : [] };
  });
}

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

async function readBody(response) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > MAX_BYTES) throw new Error("Response too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function discover(row, fetchImpl, shutdown) {
  const source = catalogSource(row.site, row.work_id);
  if (!source) return { outcome: "unsupported" };
  const url = source.publicUrl(row.work_id);
  const headers = {};
  if (source.policy.conditional && row.etag) headers["if-none-match"] = row.etag;
  if (source.policy.conditional && row.modified) headers["if-modified-since"] = row.modified;
  let response;
  try {
    const timeout = AbortSignal.timeout(source.policy.timeoutSeconds * 1000);
    const signal = shutdown ? AbortSignal.any([timeout, shutdown]) : timeout;
    response = await fetchImpl(url, { headers, credentials: "omit", redirect: "error", signal });
    if (response.status === 304 && row.snapshot) {
      return { outcome: "unchanged", data: row.snapshot, etag: row.etag, modified: row.modified };
    }
    if (!response.ok) {
      await response.body?.cancel();
      if ([404, 410].includes(response.status)) return { outcome: "gone" };
      const retry = response.headers.get("retry-after");
      const retryMs = Number(retry) * 1000 || Date.parse(retry) - Date.now() || 0;
      return { outcome: [429, 403].includes(response.status) ? "blocked" : "http", retryMs };
    }
    const data = snapshot(source.parse(await readBody(response), url));
    if (!validSnapshot(data, source, row.work_id)) return { outcome: "layout" };
    return { outcome: "ok", data, etag: response.headers.get("etag"), modified: response.headers.get("last-modified") };
  } catch {
    return { outcome: response ? "layout" : "network" };
  }
}

function backoff(failures) {
  return Math.min(24 * HOUR, 15 * 60000 * 2 ** Math.min(7, failures));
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
      : outcome === "gone" ? 24 * HOUR : backoff(row.failures);
    const failed = !data && outcome !== "gone";
    const cooldown = failed ? Math.min(24 * HOUR, Math.max(result.retryMs || 0, backoff(row.site_failures))) : policy.spacingSeconds * 1000;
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
    [row.site, row.work_id, cooldown, failed ? row.site_failures + 1 : 0, outcome, delay,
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
