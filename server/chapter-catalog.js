import { API_CONTRACTS } from "../src/lib/api-version.js";
import { chapterSourceFor } from "../src/lib/new-chapters.js";
import { SITES } from "../src/sites/index.js";
import { catalogSource, CATALOG_BATCH, MAX_AGE_MS, MAX_SCHEDULE_MS, validSnapshot } from "../src/lib/chapter-catalog.js";

const DEFAULT_CAPACITY = 5000;

export function catalogConfig(env) {
  const sites = (env.CHAPTER_CATALOG_SITES || "").split(",").map((id) => id.trim()).filter(Boolean);
  const capacity = Number(env.CHAPTER_CATALOG_CAPACITY || DEFAULT_CAPACITY);
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new Error("Invalid CHAPTER_CATALOG_CAPACITY");
  for (const id of sites) {
    if (!SITES.some((site) => site.id === id && site.backend.enabled)) {
      throw new Error("Unsupported site in CHAPTER_CATALOG_SITES: " + id);
    }
  }
  return { sites, capacity };
}

export function validBatch(body) {
  return Array.isArray(body?.works) && Object.keys(body).length === 1 &&
    body.works.length > 0 && body.works.length <= CATALOG_BATCH &&
    body.works.every((work) => work && Object.keys(work).length === 2 && catalogSource(work.site, work.id));
}

// Only consult already cached, public metadata. Viewing a shelf must not
// enroll the reader's books in background checks or renew catalog demand.
export async function cachedChapterEntries(database, sites, works) {
  const sources = new Map();
  for (const work of works) {
    for (const novel of work.group) {
      const source = chapterSourceFor(novel);
      if (source && sites.includes(source.site)) {
        sources.set(novel, { site: source.site, id: source.workId(novel), source });
      }
    }
  }
  // No eligible sources means the shelf should leave badge fields untouched.
  if (!sources.size) return null;
  const results = new Map();
  const entries = [...sources.values()];
  const { rows } = await database.query(
    `SELECT site, work_id, snapshot FROM chapter_catalog
     WHERE (site, work_id) IN (SELECT * FROM unnest($1::text[], $2::text[]))
       AND verified_at > now() - $3 * interval '1 millisecond' AND outcome <> 'gone'`,
    [entries.map((entry) => entry.site), entries.map((entry) => entry.id), MAX_AGE_MS]);
  const hits = new Map(rows.map((row) => [row.site + ":" + row.work_id, row.snapshot]));
  for (const [record, { site, id, source }] of sources) {
    const snapshot = hits.get(site + ":" + id);
    if (validSnapshot(snapshot, source, id)) {
      results.set(record, { ...snapshot, latest: snapshot.recent.at(-1) });
    }
  }
  return results;
}

// Serialize admission, never network I/O. Renew demand without keeping
// account-to-work mappings. A full queue still serves existing entries.
export async function lookupWorks(pool, works, { capacity = DEFAULT_CAPACITY, adaptive = false } = {}) {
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
      ON CONFLICT DO NOTHING`, [...args, capacity]);
    const { rows } = await client.query(`
      WITH requested AS (${requested})
      UPDATE chapter_catalog c SET expires_at = now() + interval '8 days'
      FROM requested r WHERE c.site=r.site AND c.work_id=r.id
      RETURNING c.site, c.work_id AS id, c.snapshot, c.outcome,
        EXTRACT(epoch FROM c.due_at-c.verified_at)*1000 AS lifetime,
        EXTRACT(epoch FROM now()-c.verified_at)*1000 AS age`, args);
    await client.query("COMMIT");
    const results = [];
    for (const { site, id, snapshot, age, outcome, lifetime } of rows) {
      if (!snapshot || age == null || (adaptive && outcome === "gone")) continue;
      // A retry deadline after failure cannot extend a snapshot's lifetime.
      const scheduled = adaptive && (outcome === "ok" || outcome === "unchanged");
      const lifetimeMs = scheduled ? Math.min(MAX_SCHEDULE_MS, Math.floor(Number(lifetime))) : MAX_AGE_MS;
      const ageMs = Math.max(0, Math.floor(Number(age)));
      if (ageMs < lifetimeMs) {
        results.push({ site, id, ageMs, ...(adaptive && { lifetimeMs }), ...snapshot });
      }
    }
    return results;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function registerCatalog(app, pool, sites, capacity) {
  app.post(API_CONTRACTS.v1.endpoints.chapterCatalog.path, { bodyLimit: 8192 }, async (request, reply) => {
    if (!validBatch(request.body)) return reply.code(400).send({ error: "invalid works" });
    const works = request.body.works.filter(({ site }) => sites.includes(site));
    reply.header("cache-control", "no-store");
    const adaptive = request.query.adaptive === "1";
    return { results: works.length ? await lookupWorks(pool, works, { capacity, adaptive }) : [] };
  });
}
