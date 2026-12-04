/**
 * Platform (onPoint staff) sign-in over HTTP: mandatory MFA, sessions, CSRF and the IP
 * allowlist (docs/08 §2). Real AppModule and Postgres, fake clock, synthetic users.
 */
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppModule } from "../app.module";
import { hashPassword } from "../auth/crypto/password";
import { totpAt } from "../auth/crypto/totp";
import { CLOCK, type Clock } from "../auth/ports";
import { APP_URL, HAS_DB, OWNER_URL, ensureTenants } from "../test-support/db";

const PASSWORD = "Synthetic-Platform-2026";

class FakeClock implements Clock {
  t = Date.parse("2026-11-30T06:00:00Z");
  now(): Date {
    return new Date(this.t);
  }
}

async function makeApp(clock: Clock): Promise<INestApplication> {
  const mod = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CLOCK)
    .useValue(clock)
    .compile();
  const app = mod.createNestApplication();
  app.use(cookieParser());
  app.setGlobalPrefix("api/v1");
  await app.init();
  return app;
}

describe.skipIf(!HAS_DB)("platform sign-in over HTTP", () => {
  let app: INestApplication;
  const clock = new FakeClock();
  const username = `p${Date.now().toString(36)}.ops`;

  async function client(target = app) {
    const agent = request.agent(target.getHttpServer());
    const csrf = (await agent.get("/api/v1/platform/auth/csrf").expect(200)).body.token as string;
    return {
      get: (url: string) => agent.get(`/api/v1/platform${url}`),
      post: (url: string, body: object = {}) =>
        agent.post(`/api/v1/platform${url}`).set("X-CSRF-Token", csrf).send(body),
    };
  }

  beforeAll(async () => {
    await ensureTenants();
    process.env.APP_DATABASE_URL = APP_URL;
    process.env.AUTH_COOKIE_SECURE = "false";
    delete process.env.PLATFORM_IP_ALLOWLIST;
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    await owner.query(
      `INSERT INTO platform_users (username, name, password_hash, permissions)
       VALUES ($1, 'Synthetic Ops', $2, ARRAY['platform.tenants.manage'])`,
      [username, await hashPassword(PASSWORD)],
    );
    await owner.end();
    app = await makeApp(clock);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    clock.t += 60 * 60_000;
  });

  it("requires MFA enrolment before the first session, then TOTP on every sign-in", async () => {
    const c = await client();
    await c.post("/auth/login", { username: "nobody.here", password: PASSWORD }).expect(401);
    const first = await c.post("/auth/login", { username, password: PASSWORD }).expect(200);
    expect(first.body).toEqual({ status: "MFA_ENROLMENT_REQUIRED" });
    await c.get("/auth/me").expect(401);

    const start = await c.post("/auth/mfa/enrol/start").expect(200);
    const secret = start.body.secret as string;
    await c.post("/auth/mfa/enrol/confirm", { code: "000000" }).expect(400);
    const done = await c
      .post("/auth/mfa/enrol/confirm", { code: totpAt(secret, clock.now().getTime()) })
      .expect(200);
    expect(done.body).toEqual({ status: "OK" });
    const me = await c.get("/auth/me").expect(200);
    expect(me.body).toMatchObject({ user: { username }, permissions: ["platform.tenants.manage"] });
    await c.post("/auth/logout").expect(204);
    await c.get("/auth/me").expect(401);

    clock.t += 60_000;
    const c2 = await client();
    expect((await c2.post("/auth/login", { username, password: PASSWORD })).body).toEqual({
      status: "MFA_REQUIRED",
    });
    await c2.post("/auth/mfa/verify", { code: "123456" }).expect(401);
    const code = totpAt(secret, clock.now().getTime());
    await c2.post("/auth/mfa/verify", { code }).expect(200);
    await c2.get("/auth/me").expect(200);

    // The same code cannot be replayed for another session.
    const c3 = await client();
    await c3.post("/auth/login", { username, password: PASSWORD }).expect(200);
    await c3.post("/auth/mfa/verify", { code }).expect(401);

    // Idle for longer than 15 minutes ends the session.
    clock.t += 16 * 60_000;
    await c2.get("/auth/me").expect(401);
  });

  it("with AUTH_MFA_DISABLED=true signs in with just a password", async () => {
    process.env.AUTH_MFA_DISABLED = "true";
    const open = await makeApp(clock);
    try {
      const c = await client(open);
      const r = await c.post("/auth/login", { username, password: PASSWORD }).expect(200);
      expect(r.body).toEqual({ status: "OK" });
      await c.get("/auth/me").expect(200);
    } finally {
      delete process.env.AUTH_MFA_DISABLED;
      await open.close();
    }
  });

  it("refuses writes without the CSRF token", async () => {
    const r = await request(app.getHttpServer())
      .post("/api/v1/platform/auth/login")
      .send({ username, password: PASSWORD })
      .expect(403);
    expect(r.body.code).toBe("auth.csrf");
  });

  it("refuses addresses outside the allowlist and audits it", async () => {
    process.env.PLATFORM_IP_ALLOWLIST = "203.0.113.0/24";
    const fenced = await makeApp(clock);
    try {
      const r = await request(fenced.getHttpServer()).get("/api/v1/platform/auth/csrf").expect(403);
      expect(r.body.code).toBe("platform.ipNotAllowed");
      // Staff and health routes are unaffected.
      await request(fenced.getHttpServer()).get("/api/v1/health").expect(200);
    } finally {
      delete process.env.PLATFORM_IP_ALLOWLIST;
      await fenced.close();
    }
    const owner = new pg.Client({ connectionString: OWNER_URL });
    await owner.connect();
    const a = await owner.query(
      `SELECT count(*)::int AS n FROM platform_audit_events
        WHERE action = 'platform.access_denied' AND after->>'reason' = 'IP_NOT_ALLOWED'`,
    );
    await owner.end();
    expect(a.rows[0].n).toBeGreaterThan(0);
  });
});
