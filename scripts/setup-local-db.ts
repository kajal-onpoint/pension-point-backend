/**
 * Creates pension_point + app_owner / app_user on a local Postgres (no Docker).
 * Set POSTGRES_SUPERUSER_URL in .env, e.g.
 *   postgres://postgres:YOUR_PASSWORD@localhost:5432/postgres
 *
 * pnpm db:setup
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import "./load-env.js";

const superUrl = process.env.POSTGRES_SUPERUSER_URL;
if (!superUrl) {
  console.error(
    "Set POSTGRES_SUPERUSER_URL in .env (postgres superuser), then run pnpm db:setup again.\n" +
      "Example: POSTGRES_SUPERUSER_URL=postgres://postgres:YOUR_PASSWORD@localhost:5432/postgres",
  );
  process.exit(1);
}

const ownerPassword = "app_owner_dev";
const dbName = process.env.PENSION_DB_NAME ?? "pension_point";
const dbIdent = (name: string) => `"${name.replace(/"/g, '""')}"`;

const rolesSql = await readFile(join(import.meta.dirname, "../infra/postgres/init/01-roles.sql"), "utf8");

const admin = new pg.Client({ connectionString: superUrl });
await admin.connect();
try {
  const owner = await admin.query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_owner') AS exists`,
  );
  const qPass = (p: string) => p.replace(/'/g, "''");
  if (!owner.rows[0]!.exists) {
    await admin.query(
      `CREATE ROLE app_owner LOGIN PASSWORD '${qPass(ownerPassword)}' SUPERUSER CREATEDB`,
    );
    console.log("created role app_owner");
  } else {
    await admin.query(
      `ALTER ROLE app_owner WITH LOGIN PASSWORD '${qPass(ownerPassword)}' SUPERUSER CREATEDB`,
    );
    console.log("ok   role app_owner (password reset)");
  }

  const db = await admin.query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS exists`,
    [dbName],
  );
  if (!db.rows[0]!.exists) {
    await admin.query(`CREATE DATABASE ${dbIdent(dbName)} OWNER app_owner`);
    console.log(`created database ${dbName}`);
  } else {
    await admin.query(`ALTER DATABASE ${dbIdent(dbName)} OWNER TO app_owner`);
    console.log(`ok   database ${dbName} (owner → app_owner)`);
  }
} finally {
  await admin.end();
}

const ownerUrl = `postgres://app_owner:${encodeURIComponent(ownerPassword)}@localhost:5432/${encodeURIComponent(dbName)}`;
const app = new pg.Client({ connectionString: ownerUrl });
await app.connect();
try {
  const user = await app.query<{ exists: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') AS exists`,
  );
  if (!user.rows[0]!.exists) {
    await app.query(
      `CREATE ROLE app_user LOGIN PASSWORD 'app_user_dev' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
    );
    await app.query(`GRANT CONNECT ON DATABASE ${dbIdent(dbName)} TO app_user`);
    await app.query(`GRANT USAGE ON SCHEMA public TO app_user`);
    await app.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
         GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user`,
    );
    await app.query(
      `ALTER DEFAULT PRIVILEGES FOR ROLE app_owner IN SCHEMA public
         GRANT USAGE, SELECT ON SEQUENCES TO app_user`,
    );
    console.log("created role app_user and grants");
    void rolesSql;
    await app.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user`);
    await app.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user`);
  } else {
    console.log("ok   role app_user");
    await app.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user`);
    await app.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user`);
  }
} finally {
  await app.end();
}

console.log("local database ready — run: pnpm db:migrate && pnpm db:seed");