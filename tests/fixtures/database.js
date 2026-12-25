import { randomUUID } from "node:crypto";
import test from "node:test";
import pg from "pg";
import { runMigrations } from "../../server/migrations.js";

// Each case gets a fresh schema in the disposable integration database.
export function databaseTest(name, run) {
  const connectionString = process.env.CATALOG_TEST_DATABASE_URL;
  test(name, { skip: !connectionString }, async (t) => {
    const schema = "test_" + randomUUID().replaceAll("-", "");
    const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
    t.after(() => pool.end());
    await pool.query("CREATE SCHEMA " + schema);
    try {
      await runMigrations(pool);
      await run(pool, t);
    } finally {
      await pool.query("DROP SCHEMA " + schema + " CASCADE");
    }
  });
}
