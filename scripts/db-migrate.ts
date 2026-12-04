/**
 * Minimal SQL migration runner: applies db/migrations/*.sql in filename order,
 * once each, inside a transaction, recording them in schema_migrations.
 * Runs as the owner role (DATABASE_URL), never as app_user.
 */
import "./load-env.js";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";

const url =
  process.env.DATABASE_URL ?? "postgres://app_owner:app_owner_dev@localhost:5432/pension_point";
const dir = join(import.meta.dirname, "..", "db", "migrations");

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const done = new Set(
    (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
      (r) => r.name,
    ),
  );
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = await readFile(join(dir, f), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
      await client.query("COMMIT");
      console.log(`applied ${f}`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  }
  console.log("migrations up to date");
} finally {
  await client.end();
}
