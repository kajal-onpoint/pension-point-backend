/**
 * Creates or updates the runtime role (app_user) on a hosted database, then proves it
 * cannot bypass Row-Level Security (CLAUDE.md §2.1, ADR-002). Idempotent.
 *
 * Runs as the owner role (DATABASE_URL). The app_user password comes from APP_DB_PASSWORD.
 * Local Docker does the same job in infra/postgres/init/01-roles.sql.
 *
 *   DATABASE_URL=... APP_DB_PASSWORD=... pnpm db:roles
 *   DATABASE_URL=... pnpm db:roles --check      # verify only, change nothing
 */
import "./load-env.js";
import pg from "pg";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL (owner role) is required");
const checkOnly = process.argv.includes("--check");
const password = process.env.APP_DB_PASSWORD;
if (!checkOnly && (!password || password.length < 24)) {
  throw new Error("APP_DB_PASSWORD is required and must be at least 24 characters");
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (!checkOnly && password) {
    const owner = (await client.query<{ u: string }>("SELECT current_user AS u")).rows[0]!.u;
    const db = (await client.query<{ d: string }>("SELECT current_database() AS d")).rows[0]!.d;
    const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'app_user'"))
      .rowCount;
    const attrs = "LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION";
    const pw = client.escapeLiteral(password);
    await client.query(
      exists
        ? `ALTER ROLE app_user ${attrs} PASSWORD ${pw}`
        : `CREATE ROLE app_user ${attrs} PASSWORD ${pw}`,
    );
    const o = client.escapeIdentifier(owner);
    await client.query(`GRANT CONNECT ON DATABASE ${client.escapeIdentifier(db)} TO app_user`);
    await client.query("GRANT USAGE ON SCHEMA public TO app_user");
    // No blanket "GRANT ... ON ALL TABLES": migrations own per-table grants, and a blanket grant
    // re-run on every deploy would undo them (audit tables are append-only, platform tables are
    // closed to app_user). New tables get the default privileges below; migrations revoke as needed.
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${o} IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user`,
    );
    await client.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${o} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_user`,
    );
    console.log(exists ? "updated app_user" : "created app_user");
  }

  // The guard: fail loudly if the runtime role could ever see across tenants, including
  // by SET ROLE to a member role that is superuser or BYPASSRLS.
  const r = await client.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'app_user'",
  );
  const row = r.rows[0];
  if (!row) throw new Error("app_user does not exist");
  const inherited = await client.query(
    `SELECT g.rolname FROM pg_roles g
      WHERE (g.rolsuper OR g.rolbypassrls) AND pg_has_role('app_user', g.oid, 'MEMBER')
        AND g.rolname <> 'app_user'`,
  );
  if (row.rolsuper || row.rolbypassrls || inherited.rowCount) {
    throw new Error(
      `app_user can bypass RLS (super=${row.rolsuper}, bypassrls=${row.rolbypassrls}, via=${inherited.rows
        .map((x: { rolname: string }) => x.rolname)
        .join(",")})`,
    );
  }
  console.log("ok   app_user is not superuser, has no BYPASSRLS, inherits neither");

  // Grants that must never be present, checked once the tables exist (after migrations).
  const forbidden: Array<[string, string]> = [
    ["audit_events", "UPDATE"],
    ["audit_events", "DELETE"],
    ["audit_events", "TRUNCATE"],
    ["platform_audit_events", "SELECT"],
    ["platform_audit_events", "INSERT"],
    ["platform_audit_events", "UPDATE"],
    ["platform_audit_events", "DELETE"],
    ["tenants", "SELECT"],
    ["tenants", "UPDATE"],
    ["tenant_domains", "SELECT"],
    ["platform_users", "SELECT"],
    ["platform_sessions", "SELECT"],
  ];
  const leaks: string[] = [];
  for (const [table, priv] of forbidden) {
    const q = await client.query<{ has: boolean | null }>(
      `SELECT CASE WHEN to_regclass($1) IS NULL THEN NULL
                   ELSE has_table_privilege('app_user', to_regclass($1), $2) END AS has`,
      [`public.${table}`, priv],
    );
    if (q.rows[0]?.has) leaks.push(`${priv} on ${table}`);
  }
  if (leaks.length) throw new Error(`app_user holds forbidden grants: ${leaks.join(", ")}`);
  console.log("ok   app_user cannot rewrite audit tables or read platform tables");
} finally {
  await client.end();
}
