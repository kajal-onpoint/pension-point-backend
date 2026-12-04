/**
 * Create an onPoint platform user, or reset one's MFA (docs/08 §2). Runs with the owner
 * connection (DATABASE_URL) because app_user cannot write platform tables.
 *
 *   PLATFORM_USER_PASSWORD=... pnpm platform:user <username> "<Full name>"
 *   pnpm platform:user <username> --reset-mfa      # next sign-in enrols MFA again
 *
 * The user gets every platform permission and must enrol TOTP at first sign-in.
 */
import "./load-env.js";
import { hash } from "@node-rs/argon2";
import pg from "pg";
import {
  DEFAULT_AUTH_POLICY,
  PLATFORM_PERMISSIONS,
  checkPassword,
} from "../packages/shared/src/index.js";

const [username, nameOrFlag] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!url) throw new Error("Set DATABASE_URL (owner role)");
if (!username || !nameOrFlag) {
  throw new Error('Usage: pnpm platform:user <username> "<Full name>" | --reset-mfa');
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (nameOrFlag === "--reset-mfa") {
    const r = await client.query(
      `UPDATE platform_users SET mfa_secret_enc = NULL, mfa_enrolled_at = NULL, mfa_last_step = NULL,
              updated_at = now(), version = version + 1 WHERE lower(username) = lower($1)`,
      [username],
    );
    await client.query(
      `UPDATE platform_sessions SET revoked_at = now()
                          WHERE revoked_at IS NULL AND user_id IN
                            (SELECT id FROM platform_users WHERE lower(username) = lower($1))`,
      [username],
    );
    console.log(r.rowCount ? `ok   MFA reset for ${username}` : `no platform user ${username}`);
  } else {
    const password = process.env.PLATFORM_USER_PASSWORD ?? "";
    const problems = checkPassword(DEFAULT_AUTH_POLICY, password, { username });
    if (problems.length) throw new Error(`PLATFORM_USER_PASSWORD: ${problems.join(", ")}`);
    const passwordHash = await hash(password, {
      algorithm: 2, // Argon2id
      memoryCost: 19456,
      timeCost: 2,
      parallelism: 1,
    });
    const r = await client.query(
      `INSERT INTO platform_users (username, name, password_hash, permissions)
       VALUES ($1, $2, $3, $4) ON CONFLICT (lower(username)) DO NOTHING RETURNING id`,
      [username, nameOrFlag, passwordHash, [...PLATFORM_PERMISSIONS]],
    );
    console.log(
      r.rowCount ? `ok   platform user ${username} created` : `skip ${username} already exists`,
    );
  }
} finally {
  await client.end();
}
