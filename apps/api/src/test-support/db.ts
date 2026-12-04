/**
 * Database test support. DB tests (*.db.test.ts) run against a real, migrated Postgres:
 *   TEST_DATABASE_URL      owner role (fixtures only; it is subject to FORCE RLS too)
 *   TEST_APP_DATABASE_URL  runtime role app_user (what the code under test uses)
 * CI sets both (see .github/workflows/ci.yml). Locally: docker compose up -d, pnpm db:migrate,
 * then export both. Without them the DB suites are skipped with a visible notice.
 */
import pg from "pg";

export const OWNER_URL = process.env.TEST_DATABASE_URL;
export const APP_URL = process.env.TEST_APP_DATABASE_URL;
export const HAS_DB = Boolean(OWNER_URL && APP_URL);

if (!HAS_DB && process.env.CI) {
  throw new Error("CI must run DB tests: set TEST_DATABASE_URL and TEST_APP_DATABASE_URL");
}
if (!HAS_DB) {
  console.warn("DB tests skipped: set TEST_DATABASE_URL and TEST_APP_DATABASE_URL to run them");
}

export interface Fixture {
  tmc: string;
  kmc: string;
  suspended: string;
}

/** Synthetic tenants used by every DB suite. Idempotent; codes never collide with seed data in CI. */
export async function ensureTenants(): Promise<Fixture> {
  const owner = new pg.Client({ connectionString: OWNER_URL });
  await owner.connect();
  try {
    const upsert = async (code: string, name: string, status: string): Promise<string> => {
      const { rows } = await owner.query<{ id: string }>(
        `INSERT INTO tenants (code, name_en, name_mr, type, status)
         VALUES ($1, $2, $2, 'MUNICIPAL_CORPORATION', $3)
         ON CONFLICT (code) DO UPDATE SET status = EXCLUDED.status
         RETURNING id`,
        [code, name, status],
      );
      return rows[0]!.id;
    };
    const tmc = await upsert("TMC", "Thane Municipal Corporation", "SETUP");
    const kmc = await upsert("KMC", "Kolhapur Municipal Corporation", "SETUP");
    const suspended = await upsert("ZZT", "Suspended Test Body", "SUSPENDED");
    await owner.query(
      `INSERT INTO tenant_domains (owner_tenant_id, hostname, is_primary)
       VALUES ($1, 'pension.thane-test.example', true)
       ON CONFLICT (hostname) DO NOTHING`,
      [tmc],
    );
    return { tmc, kmc, suspended };
  } finally {
    await owner.end();
  }
}

/** Runs fn on a fresh app_user connection inside a transaction with the given tenant (or none). */
export async function asApp<T>(
  tenantId: string | null,
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  const c = new pg.Client({ connectionString: APP_URL });
  await c.connect();
  try {
    await c.query("BEGIN");
    if (tenantId) await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const r = await fn(c);
    await c.query("ROLLBACK");
    return r;
  } finally {
    await c.end();
  }
}

/** Runs one statement inside a savepoint and returns its error message, or null if it succeeded. */
export async function errorOf(
  c: pg.Client,
  sql: string,
  params: unknown[] = [],
): Promise<string | null> {
  await c.query("SAVEPOINT t");
  try {
    await c.query(sql, params);
    await c.query("RELEASE SAVEPOINT t");
    return null;
  } catch (e) {
    await c.query("ROLLBACK TO SAVEPOINT t");
    return (e as Error).message;
  }
}
