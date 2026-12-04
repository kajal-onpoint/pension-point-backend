import { describe, expect, it } from "vitest";
import {
  BUILTIN_ROLE_CODES,
  BUILTIN_ROLE_TEMPLATES,
  PERMISSION_CATALOGUE,
  can,
  canOn,
  grantsOn,
  isActiveOn,
  requiresMfa,
  resolveAccess,
  scopeOf,
  type PostingInput,
} from "./index.js";

const HEALTH = "dept-health";
const ROADS = "dept-roads";
const WARD1 = "office-ward-1";

function posting(over: Partial<PostingInput> & { postingId: string }): PostingInput {
  return {
    designationId: "desig-x",
    scopeType: "ALL",
    scopeIds: [],
    fromDate: "2026-01-01",
    toDate: null,
    roleCodes: [],
    permissions: [],
    ...over,
  };
}

describe("permission catalogue", () => {
  it("has unique, well-formed codes", () => {
    const codes = PERMISSION_CATALOGUE.map((d) => d.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of codes) expect(c).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
  });

  it("covers every code docs/08 §3 names", () => {
    const documented = [
      "case.create",
      "case.edit.own",
      "case.view.scope",
      "case.view.all",
      "case.action.stage",
      "calc.run",
      "calc.override",
      "doc.issue",
      "doc.reissue",
      "pensioner.view",
      "pensioner.bank.unmask",
      "pensioner.event.record",
      "roll.prepare",
      "roll.freeze",
      "roll.verify",
      "bill.approve",
      "bill.sign",
      "treasury.update",
      "recon.import",
      "adjustment.create",
      "adjustment.approve",
      "lc.record",
      "request.resolve",
      "report.view",
      "report.export",
      "rules.edit",
      "rules.activate",
      "users.manage",
      "audit.view",
      "case.reassign",
      "delegation.manage",
      "config.export",
      "pensioner.aadhaar.view",
    ];
    const codes = new Set<string>(PERMISSION_CATALOGUE.map((d) => d.code));
    for (const c of documented) expect(codes, c).toContain(c);
  });

  it("never lets a delegation carry administration", () => {
    for (const d of PERMISSION_CATALOGUE) {
      if (["config", "rules", "access", "audit"].includes(d.group)) {
        expect(d.delegable, d.code).toBe(false);
      }
    }
  });

  it("role templates reference only catalogue codes and cover every built-in role", () => {
    const codes = new Set<string>(PERMISSION_CATALOGUE.map((d) => d.code));
    expect(Object.keys(BUILTIN_ROLE_TEMPLATES).sort()).toEqual([...BUILTIN_ROLE_CODES].sort());
    for (const [role, perms] of Object.entries(BUILTIN_ROLE_TEMPLATES)) {
      for (const p of perms) expect(codes, `${role}: ${p}`).toContain(p);
    }
  });

  it("requires MFA for approvers and admins but not for clerks", () => {
    expect(requiresMfa(BUILTIN_ROLE_TEMPLATES.CLERK)).toBe(false);
    expect(requiresMfa(BUILTIN_ROLE_TEMPLATES.APPROVER)).toBe(true);
    expect(requiresMfa(BUILTIN_ROLE_TEMPLATES.TENANT_ADMIN)).toBe(true);
    expect(requiresMfa(BUILTIN_ROLE_TEMPLATES.ACCOUNTS)).toBe(true);
    expect(requiresMfa(["no.such.permission"])).toBe(false);
  });
});

describe("isActiveOn", () => {
  it("is inclusive at both ends and open-ended without a to date", () => {
    expect(isActiveOn("2026-01-01", "2026-01-31", "2026-01-01")).toBe(true);
    expect(isActiveOn("2026-01-01", "2026-01-31", "2026-01-31")).toBe(true);
    expect(isActiveOn("2026-01-01", "2026-01-31", "2026-02-01")).toBe(false);
    expect(isActiveOn("2026-01-01", null, "2099-12-31")).toBe(true);
    expect(isActiveOn("2026-02-01", null, "2026-01-31")).toBe(false);
  });
});

describe("resolveAccess", () => {
  const today = "2026-11-30";

  it("unions permissions from active postings only", () => {
    const s = resolveAccess({
      today,
      postings: [
        posting({ postingId: "p1", permissions: ["case.create", "case.view.scope"] }),
        posting({ postingId: "old", toDate: "2026-06-30", permissions: ["users.manage"] }),
        posting({ postingId: "future", fromDate: "2027-01-01", permissions: ["rules.edit"] }),
      ],
    });
    expect(s.permissions).toEqual(["case.create", "case.view.scope"]);
    expect(s.activePostingIds).toEqual(["p1"]);
    expect(can(s, "users.manage")).toBe(false);
  });

  it("ignores unknown permission codes", () => {
    const s = resolveAccess({
      today,
      postings: [posting({ postingId: "p1", permissions: ["case.create", "made.up"] })],
    });
    expect(s.permissions).toEqual(["case.create"]);
  });

  it("narrows scoped permissions to the posting's departments", () => {
    const s = resolveAccess({
      today,
      postings: [
        posting({
          postingId: "p1",
          scopeType: "DEPARTMENTS",
          scopeIds: [HEALTH],
          permissions: ["case.view.scope", "import.run"],
        }),
      ],
    });
    expect(canOn(s, "case.view.scope", { departmentId: HEALTH })).toBe(true);
    expect(canOn(s, "case.view.scope", { departmentId: ROADS })).toBe(false);
    expect(canOn(s, "case.view.scope", {})).toBe(false);
    // import.run is unscoped: the department posting does not narrow it.
    expect(scopeOf(s, "import.run")).toEqual({ kind: "ALL" });
  });

  it("matches office-scoped postings on the resource's office", () => {
    const s = resolveAccess({
      today,
      postings: [
        posting({
          postingId: "p1",
          scopeType: "OFFICES",
          scopeIds: [WARD1],
          permissions: ["case.view.scope"],
        }),
      ],
    });
    expect(canOn(s, "case.view.scope", { departmentId: HEALTH, officeId: WARD1 })).toBe(true);
    expect(canOn(s, "case.view.scope", { departmentId: HEALTH, officeId: "w2" })).toBe(false);
  });

  it("merges scopes across postings (additional charge)", () => {
    const s = resolveAccess({
      today,
      postings: [
        posting({
          postingId: "p1",
          scopeType: "DEPARTMENTS",
          scopeIds: [HEALTH],
          permissions: ["case.view.scope"],
        }),
        posting({
          postingId: "p2",
          scopeType: "DEPARTMENTS",
          scopeIds: [ROADS],
          permissions: ["case.view.scope"],
        }),
      ],
    });
    expect(scopeOf(s, "case.view.scope")).toEqual({
      kind: "LIMITED",
      departmentIds: [HEALTH, ROADS],
      officeIds: [],
    });
    expect(grantsOn(s, "case.view.scope", { departmentId: ROADS })[0]?.postingId).toBe("p2");
    expect(scopeOf(s, "case.approve")).toBeNull();
  });

  it("carries only delegable permissions through a delegation, recorded as 'for' the posting", () => {
    const hodPosting = posting({
      postingId: "hod",
      scopeType: "DEPARTMENTS",
      scopeIds: [HEALTH],
      permissions: ["case.view.scope", "case.approve", "users.manage"],
    });
    const s = resolveAccess({
      today,
      postings: [],
      delegations: [
        { delegationId: "d1", fromDate: "2026-11-25", toDate: "2026-12-05", posting: hodPosting },
      ],
    });
    expect(s.permissions).toEqual(["case.approve", "case.view.scope"]);
    const g = grantsOn(s, "case.approve", { departmentId: HEALTH })[0];
    expect(g).toMatchObject({ postingId: "hod", delegationId: "d1" });
    expect(s.activePostingIds).toEqual([]);
  });

  it("drops expired delegations and delegations whose posting has ended", () => {
    const ended = posting({
      postingId: "hod",
      toDate: "2026-11-01",
      permissions: ["case.approve"],
    });
    const live = posting({ postingId: "hod2", permissions: ["case.approve"] });
    const s = resolveAccess({
      today,
      postings: [],
      delegations: [
        { delegationId: "d1", fromDate: "2026-11-01", toDate: "2026-12-31", posting: ended },
        { delegationId: "d2", fromDate: "2026-10-01", toDate: "2026-11-29", posting: live },
      ],
    });
    expect(s.permissions).toEqual([]);
  });

  it("rejects a malformed today", () => {
    expect(() => resolveAccess({ today: "30/11/2026", postings: [] })).toThrow();
  });
});
