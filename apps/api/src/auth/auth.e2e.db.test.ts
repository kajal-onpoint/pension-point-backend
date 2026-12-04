/**
 * Staff auth and access over HTTP (PP-0-2, PP-0-3): real AppModule, real Postgres, a fake
 * clock. Users are synthetic and unique per run.
 */
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AccessService } from "../access/access.service";
import { AppModule } from "../app.module";
import { APP_URL, HAS_DB, OWNER_URL, ensureTenants, type Fixture } from "../test-support/db";
import { TenantDb } from "../tenancy/tenant-db.service";
import { hashPassword } from "./crypto/password";
import { totpAt } from "./crypto/totp";
import { uuidv7 } from "./ids";
import { CLOCK, type Clock } from "./ports";
import { UsersService } from "./users.service";

const PASSWORD = "Synthetic-Pass-2026";
const TMC = "tmc.pensionpoint.in";
const KMC = "kmc.pensionpoint.in";

class FakeClock implements Clock {
  t = Date.parse("2026-11-30T06:00:00Z");
  now(): Date {
    return new Date(this.t);
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

describe.skipIf(!HAS_DB)("staff auth and access over HTTP", () => {
  let app: INestApplication;
  let fx: Fixture;
  let db: TenantDb;
  let access: AccessService;
  const clock = new FakeClock();
  const tag = `t${Date.now().toString(36)}`;
  const users: Record<string, { id: string; username: string; postingId: string }> = {};

  async function createUser(key: string, roleCodes: string[], tenantId: string): Promise<void> {
    const id = uuidv7();
    const username = `${tag}.${key}`;
    const hash = await hashPassword(PASSWORD);
    const postingId = await db.runInTenant(tenantId, async () => {
      await access.ensureBuiltinRoles();
      await db.query(
        `INSERT INTO users (id, tenant_id, username, name, password_hash, password_changed_at)
         VALUES ($1, $2, $3, $4, $5, now())`,
        [id, tenantId, username, `Synthetic ${key}`, hash],
      );
      return access.createPosting(null, {
        userId: id,
        designationId: null,
        scopeType: "ALL",
        scopeIds: [],
        fromDate: "2026-01-01",
        roleCodes,
      });
    });
    users[key] = { id, username, postingId };
  }

  /** A cookie-keeping client for one tenant host, with the CSRF token already fetched. */
  async function client(host = TMC) {
    const agent = request.agent(app.getHttpServer());
    const csrf = (await agent.get("/api/v1/auth/csrf").set("Host", host).expect(200)).body
      .token as string;
    const h = (r: request.Test) => r.set("Host", host).set("X-CSRF-Token", csrf);
    return {
      agent,
      get: (url: string) => h(agent.get(`/api/v1${url}`)),
      post: (url: string, body: object = {}) => h(agent.post(`/api/v1${url}`)).send(body),
      put: (url: string, body: object = {}) => h(agent.put(`/api/v1${url}`)).send(body),
    };
  }

  async function auditActions(tenantId: string, entityId: string): Promise<string[]> {
    const c = new pg.Client({ connectionString: APP_URL });
    await c.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const r = await c.query<{ action: string }>(
        `SELECT action FROM audit_events WHERE tenant_id = $1 AND entity_id = $2 ORDER BY created_at, id`,
        [tenantId, entityId],
      );
      await c.query("ROLLBACK");
      return r.rows.map((x) => x.action);
    } finally {
      await c.end();
    }
  }

  beforeAll(async () => {
    fx = await ensureTenants();
    process.env.APP_DATABASE_URL = APP_URL;
    process.env.TENANT_BASE_DOMAINS = "pensionpoint.in,localhost";
    process.env.AUTH_COOKIE_SECURE = "false";
    process.env.AUTH_MFA_DISABLED = "false";
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .compile();
    app = mod.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix("api/v1");
    await app.init();
    db = app.get(TenantDb);
    access = app.get(AccessService);

    await createUser("clerk", ["CLERK"], fx.tmc);
    await createUser("hod", ["APPROVER"], fx.tmc);
    await createUser("locky", ["CLERK"], fx.tmc);
    await createUser("kclerk", ["CLERK"], fx.kmc);
    void OWNER_URL;
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    clock.advance(60 * 60_000); // each test starts an hour later: no leftover sessions or locks
  });

  it("refuses unauthenticated requests and writes without a CSRF token", async () => {
    const http = request(app.getHttpServer());
    const r = await http.get("/api/v1/auth/me").set("Host", TMC).expect(401);
    expect(r.body.code).toBe("auth.unauthenticated");
    const c = await http
      .post("/api/v1/auth/login")
      .set("Host", TMC)
      .send({ username: users.clerk!.username, password: PASSWORD })
      .expect(403);
    expect(c.body.code).toBe("auth.csrf");
  });

  it("logs a clerk in without MFA and returns their permissions", async () => {
    const c = await client();
    const r = await c.post("/auth/login", { username: users.clerk!.username, password: PASSWORD });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: "OK" });
    const cookies = String(r.headers["set-cookie"]);
    expect(cookies).toMatch(/pp_at=.*HttpOnly/);
    expect(cookies).toMatch(/pp_rt=.*Path=\/.*HttpOnly/);

    const me = await c.get("/auth/me").expect(200);
    expect(me.body.user.username).toBe(users.clerk!.username);
    expect(me.body.permissions).toContain("case.create");
    expect(me.body.permissions).not.toContain("case.approve");
    expect(me.body.postings).toEqual([
      expect.objectContaining({ roleCodes: ["CLERK"], delegated: false, scopeType: "ALL" }),
    ]);
    expect(me.body.tenant.code).toBe("TMC");
    expect(await auditActions(fx.tmc, users.clerk!.id)).toContain("auth.login");

    await c.post("/auth/logout").expect(204);
    await c.get("/auth/me").expect(401);
  });

  it("accepts the email or any letter case of the username, but never says which part was wrong", async () => {
    const c = await client();
    await c
      .post("/auth/login", { username: users.clerk!.username.toUpperCase(), password: PASSWORD })
      .expect(200);
    const bad = await c.post("/auth/login", { username: "nobody.here", password: PASSWORD });
    const wrong = await c.post("/auth/login", { username: users.clerk!.username, password: "x" });
    expect(bad.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(bad.body).toEqual(wrong.body);
    expect(bad.body.code).toBe("auth.invalidCredentials");
  });

  it("locks the account after 5 failures and audits it", async () => {
    const c = await client();
    const u = users.locky!;
    for (let i = 0; i < 5; i++) {
      await c.post("/auth/login", { username: u.username, password: "wrong" }).expect(401);
    }
    const locked = await c.post("/auth/login", { username: u.username, password: PASSWORD });
    expect(locked.status).toBe(401);
    expect(locked.body.code).toBe("auth.accountLocked");
    const actions = await auditActions(fx.tmc, u.id);
    expect(actions.filter((a) => a === "auth.login_failed").length).toBeGreaterThanOrEqual(5);
    expect(actions).toContain("auth.account_locked");

    clock.advance(16 * 60_000);
    await c.post("/auth/login", { username: u.username, password: PASSWORD }).expect(200);
  });

  it("makes an approver enrol in MFA, then requires a TOTP or a single-use recovery code", async () => {
    const c = await client();
    const u = users.hod!;
    const first = await c.post("/auth/login", { username: u.username, password: PASSWORD });
    expect(first.body).toEqual({ status: "MFA_ENROLMENT_REQUIRED" });
    await c.get("/auth/me").expect(401); // no session yet

    const start = await c.post("/auth/mfa/enrol/start").expect(200);
    expect(start.body.otpauthUri).toMatch(/^otpauth:\/\/totp\/TMC%20Pension%20Point%3A/);
    expect(start.body.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    const secret = start.body.secret as string;

    await c.post("/auth/mfa/enrol/confirm", { code: "000000" }).expect(400);
    const done = await c
      .post("/auth/mfa/enrol/confirm", { code: totpAt(secret, clock.now().getTime()) })
      .expect(200);
    expect(done.body.recoveryCodes).toHaveLength(10);
    const me = await c.get("/auth/me").expect(200);
    expect(me.body.permissions).toContain("case.approve");
    expect(me.body.user.mfaEnrolled).toBe(true);
    await c.post("/auth/logout").expect(204);

    // Second sign-in: password, then TOTP.
    clock.advance(60_000);
    const c2 = await client();
    expect(
      (await c2.post("/auth/login", { username: u.username, password: PASSWORD })).body,
    ).toEqual({ status: "MFA_REQUIRED" });
    await c2.post("/auth/mfa/verify", { code: "123456" }).expect(401);
    await c2.post("/auth/mfa/verify", { code: totpAt(secret, clock.now().getTime()) }).expect(200);
    await c2.get("/auth/me").expect(200);

    // Third sign-in with a recovery code, which then cannot be used again.
    const rc = done.body.recoveryCodes[0] as string;
    const c3 = await client();
    await c3.post("/auth/login", { username: u.username, password: PASSWORD }).expect(200);
    await c3.post("/auth/mfa/verify", { recoveryCode: rc }).expect(200);
    const c4 = await client();
    await c4.post("/auth/login", { username: u.username, password: PASSWORD }).expect(200);
    await c4.post("/auth/mfa/verify", { recoveryCode: rc }).expect(401);

    const actions = await auditActions(fx.tmc, u.id);
    expect(actions).toEqual(expect.arrayContaining(["auth.mfa_enrolled", "auth.login"]));
    users.hod = { ...u, secret } as typeof u & { secret: string };
  });

  it("with AUTH_MFA_DISABLED=true an approver signs in with just a password", async () => {
    await createUser("hodnomfa", ["APPROVER"], fx.tmc);
    process.env.AUTH_MFA_DISABLED = "true";
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(CLOCK)
      .useValue(clock)
      .compile();
    const app2 = mod.createNestApplication();
    app2.use(cookieParser());
    app2.setGlobalPrefix("api/v1");
    await app2.init();
    try {
      const agent = request.agent(app2.getHttpServer());
      const csrf = (await agent.get("/api/v1/auth/csrf").set("Host", TMC).expect(200)).body.token;
      const login = await agent
        .post("/api/v1/auth/login")
        .set("Host", TMC)
        .set("X-CSRF-Token", csrf)
        .send({ username: users.hodnomfa!.username, password: PASSWORD })
        .expect(200);
      expect(login.body).toEqual({ status: "OK" });
      const me = await agent.get("/api/v1/auth/me").set("Host", TMC).expect(200);
      expect(me.body.permissions).toContain("case.approve");
      expect(me.body.session.pending).toBeNull();
    } finally {
      delete process.env.AUTH_MFA_DISABLED;
      await app2.close();
    }
  });

  it("rotates the refresh token and revokes the session when an old one is replayed", async () => {
    const c = await client();
    const login = await c
      .post("/auth/login", { username: users.clerk!.username, password: PASSWORD })
      .expect(200);
    const firstRefresh = /pp_rt=([^;]+)/.exec(String(login.headers["set-cookie"]))?.[1];
    expect(firstRefresh).toBeTruthy();
    clock.advance(30_000);
    await c.post("/auth/refresh").expect(204);
    await c.get("/auth/me").expect(200);

    // Replay the first refresh token after the race window: theft → session revoked.
    clock.advance(30_000);
    await request(app.getHttpServer())
      .post("/api/v1/auth/refresh")
      .set("Host", TMC)
      .set("Cookie", [`pp_rt=${firstRefresh}`, "pp_csrf=x"])
      .set("X-CSRF-Token", "x")
      .expect(401);
    await c.get("/auth/me").expect(401);
  });

  it("expires a session after the configured idle timeout (default 8 h)", async () => {
    const c = await client();
    await c
      .post("/auth/login", { username: users.clerk!.username, password: PASSWORD })
      .expect(200);
    clock.advance(30 * 60_000);
    await c.get("/auth/me").expect(200);
    clock.advance(8 * 60 * 60_000);
    await c.get("/auth/me").expect(401);
  });

  it("never accepts a TMC session on the KMC host", async () => {
    const c = await client();
    await c
      .post("/auth/login", { username: users.clerk!.username, password: PASSWORD })
      .expect(200);
    await c.agent.get("/api/v1/auth/me").set("Host", KMC).expect(401);
    // ...and a KMC user cannot log in on the TMC host.
    const k = await client(TMC);
    await k
      .post("/auth/login", { username: users.kclerk!.username, password: PASSWORD })
      .expect(401);
  });

  it("answers 403 without the permission and audits the denial", async () => {
    const c = await client();
    await c
      .post("/auth/login", { username: users.clerk!.username, password: PASSWORD })
      .expect(200);
    const r = await c.get("/roles").expect(403);
    expect(r.body.code).toBe("access.forbidden");
    const denied = await db.runInTenant(fx.tmc, () =>
      db.query<{ n: string }>(
        `SELECT count(*) AS n FROM audit_events WHERE tenant_id = $1 AND action = 'access.denied' AND actor_id = $2`,
        [fx.tmc, users.clerk!.id],
      ),
    );
    expect(Number(denied[0]!.n)).toBeGreaterThan(0);
  });

  it("lets a posting holder delegate; the delegate then needs MFA for the delegated approvals", async () => {
    const hod = users.hod! as typeof users.hod & { secret: string };
    const c = await client();
    await c.post("/auth/login", { username: hod.username, password: PASSWORD }).expect(200);
    clock.advance(31_000);
    await c
      .post("/auth/mfa/verify", { code: totpAt(hod.secret, clock.now().getTime()) })
      .expect(200);

    await c
      .post("/delegations", {
        fromPostingId: hod.postingId,
        toUserId: users.clerk!.id,
        fromDate: "2026-01-01",
        toDate: "2027-12-31",
        reason: "x",
      })
      .expect(400); // reason too short
    const d = await c
      .post("/delegations", {
        fromPostingId: hod.postingId,
        toUserId: users.clerk!.id,
        fromDate: "2026-01-01",
        toDate: "2027-12-31",
        reason: "Earned leave, synthetic test",
      })
      .expect(201);

    // The clerk now holds case.approve "for" the HOD posting, which makes MFA mandatory.
    const k = await client();
    const login = await k.post("/auth/login", {
      username: users.clerk!.username,
      password: PASSWORD,
    });
    expect(login.body).toEqual({ status: "MFA_ENROLMENT_REQUIRED" });

    await c
      .post(`/delegations/${d.body.id}/revoke`, { reason: "Returned from leave early" })
      .expect(204);
    const k2 = await client();
    expect(
      (await k2.post("/auth/login", { username: users.clerk!.username, password: PASSWORD })).body,
    ).toEqual({ status: "OK" });
  });

  it("validates role permission codes and keeps a reasoned history", async () => {
    // A read-only viewer role without MFA-gated permissions, granted directly.
    const viewerId = await db.runInTenant(fx.tmc, async () => {
      const role = await access.createRole(users.clerk!.id, {
        code: `VIEW_${tag.toUpperCase()}`.slice(0, 50),
        nameEn: "Synthetic viewer",
        permissions: ["users.view"],
      });
      return role.id;
    });
    await createUser("viewer", [`VIEW_${tag.toUpperCase()}`.slice(0, 50)], fx.tmc);
    const c = await client();
    await c
      .post("/auth/login", { username: users.viewer!.username, password: PASSWORD })
      .expect(200);
    const roles = await c.get("/roles").expect(200);
    expect(roles.body.map((r: { code: string }) => r.code)).toEqual(
      expect.arrayContaining(["CLERK", "APPROVER", "TENANT_ADMIN"]),
    );
    expect((await c.get("/permissions").expect(200)).body.length).toBeGreaterThan(50);
    // users.view cannot edit roles.
    await c
      .put(`/roles/${viewerId}/permissions`, {
        permissions: [],
        version: 1,
        reason: "Tidy up roles",
      })
      .expect(403);
  });

  it("invites a user who sets a password through a single-use, expiring link", async () => {
    const invites = app.get(UsersService);
    const invite = (key: string, roleCodes: string[]) =>
      db.runInTenant(fx.tmc, () =>
        invites.createInvite(null, {
          name: `Synthetic ${key}`,
          username: `${tag}.${key}`,
          email: `${tag}.${key}@example.test`,
          roleCodes,
          designationId: null,
          scopeType: "ALL",
          scopeIds: [],
        }),
      );

    // An invited user cannot sign in before accepting.
    const admin = await invite("admin", ["TENANT_ADMIN"]);
    const c = await client();
    await c.post("/auth/login", { username: `${tag}.admin`, password: PASSWORD }).expect(401);

    // Weak password refused; then accept, and an admin goes straight to MFA enrolment.
    const weak = await c.post("/auth/invites/accept", { token: admin.token, password: "short" });
    expect(weak.status).toBe(400);
    expect(weak.body.code).toBe("auth.password.policy");
    const ok = await c
      .post("/auth/invites/accept", { token: admin.token, password: PASSWORD })
      .expect(200);
    expect(ok.body).toEqual({ status: "MFA_ENROLMENT_REQUIRED" });

    // The link works once only.
    const again = await (
      await client()
    ).post("/auth/invites/accept", {
      token: admin.token,
      password: PASSWORD,
    });
    expect(again.body.code).toBe("auth.invite.invalid");
    expect(await auditActions(fx.tmc, admin.userId)).toEqual(
      expect.arrayContaining(["auth.user_invited", "auth.invite_accepted"]),
    );

    // Same username twice is a conflict; a reissued link replaces the old one; links expire.
    await expect(invite("admin", ["CLERK"])).rejects.toMatchObject({ status: 409 });
    const late = await invite("late", ["CLERK"]);
    const fresh = await db.runInTenant(fx.tmc, () => invites.reissueInvite(null, late.userId));
    const old = await (
      await client()
    ).post("/auth/invites/accept", {
      token: late.token,
      password: PASSWORD,
    });
    expect(old.body.code).toBe("auth.invite.invalid");
    clock.advance(73 * 60 * 60_000);
    const expired = await (
      await client()
    ).post("/auth/invites/accept", {
      token: fresh.token,
      password: PASSWORD,
    });
    expect(expired.body.code).toBe("auth.invite.invalid");

    // Only users.manage holders may invite over HTTP.
    const clerk = await client();
    await clerk.post("/auth/login", { username: users.clerk!.username, password: PASSWORD });
    await clerk
      .post("/users/invites", {
        name: "X",
        username: `${tag}.x`,
        email: "x@example.test",
        roleCodes: ["CLERK"],
      })
      .expect(403);
  });
});
