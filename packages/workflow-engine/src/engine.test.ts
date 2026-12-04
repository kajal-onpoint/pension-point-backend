import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  act,
  availableActions,
  canMigrate,
  claim,
  requiresReason,
  simulate,
  stageProgress,
  start,
  validateDefinition,
  type ActInput,
  type Actor,
  type ActorPosting,
  type InstanceState,
  type WorkflowDefinition,
} from "./index.js";

// ---------------------------------------------------------------- fixtures
/** The real TMC seed chain, so tests follow the configuration that ships. */
const tmc = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../seed/tenants/tmc.json", import.meta.url)), "utf8"),
) as { workflows: WorkflowDefinition[] };
const NEW_CASE = tmc.workflows.find((w) => w.processType === "PENSION_CASE_NEW")!;
const BILL = tmc.workflows.find((w) => w.processType === "MONTHLY_BILL")!;

const HEALTH = "dept-health";
const WATER = "dept-water";

function posting(
  id: string,
  designationCode: string | null,
  roles: string[],
  depts?: string[],
): ActorPosting {
  return {
    postingId: id,
    designationCode,
    roleCodes: roles,
    scope: depts ? { kind: "LIMITED", departmentIds: depts, officeIds: [] } : { kind: "ALL" },
  };
}
const user = (userId: string, ...postings: ActorPosting[]): Actor & { kind: "USER" } => ({
  kind: "USER",
  userId,
  postings,
});

const clerk = user("u-clerk", posting("p-clerk", "EST_CLERK", ["CLERK"], [HEALTH]));
const hod = user("u-hod", posting("p-hod", "HOD", ["APPROVER"], [HEALTH]));
const hodWater = user("u-hod-w", posting("p-hod-w", "HOD", ["APPROVER"], [WATER]));
const amc = user("u-amc", posting("p-amc", "ADDL_COMMISSIONER", ["SANCTIONING_AUTHORITY"]));
const audit = user("u-audit", posting("p-audit", "MUNICIPAL_AUDIT_OFFICER", ["AUDIT"]));
const cafo = user("u-cafo", posting("p-cafo", "CAFO", ["ACCOUNTS"]));
const aocash = user("u-ao", posting("p-ao", "AO_CASH", ["ACCOUNTS"]));
const cell = user("u-cell", posting("p-cell", "PENSION_CELL", ["DISBURSING"]));
const subject = { departmentId: HEALTH };
const T0 = "2026-12-01T05:00:00Z";

function allTicked(def: WorkflowDefinition, key: string): Record<string, boolean> {
  const s = def.stages.find((x) => x.key === key)!;
  return Object.fromEntries((s.checklist ?? []).map((c) => [c.key, true]));
}

function step(
  def: WorkflowDefinition,
  state: InstanceState,
  actor: Actor,
  action: ActInput["action"],
  extra: Partial<ActInput> = {},
) {
  const r = act(def, state, {
    action,
    actor,
    at: extra.at ?? T0,
    subject,
    checklist: state.currentStageKey ? allTicked(def, state.currentStageKey) : null,
    ...extra,
  });
  if (!r.ok) throw new Error(`${action} failed: ${r.code} ${JSON.stringify(r.details ?? {})}`);
  return r;
}

function newCase(): InstanceState {
  return start(NEW_CASE, { at: T0, subject });
}

// ---------------------------------------------------------------- definition checks
describe("validateDefinition", () => {
  it("accepts the TMC seed definitions", () => {
    expect(validateDefinition(NEW_CASE)).toEqual([]);
    expect(validateDefinition(BILL)).toEqual([]);
  });

  it("checks designations against tenant master data", () => {
    const issues = validateDefinition(NEW_CASE, { designations: ["EST_CLERK"] });
    expect(issues.some((i) => i.message.includes("unknown designation HOD"))).toBe(true);
  });

  it("rejects bad references, forward returns, both SLA kinds and disallowed operators", () => {
    const bad: WorkflowDefinition = {
      processType: "PENSION_CASE_NEW",
      stages: [
        {
          key: "A",
          name: { en: "A" },
          assignee: { type: "ROLE", roles: ["CLERK"] },
          actions: ["SUBMIT"],
          isInitiator: true,
        },
        {
          key: "B",
          name: { en: "B" },
          assignee: { type: "DESIGNATION", designations: ["HOD"] },
          actions: ["APPROVE", "RETURN"],
          returnTargets: ["C"],
          slaDays: 3,
          dueDay: 5,
          condition: { eval: ["x"] },
        },
        {
          key: "C",
          name: { en: "" },
          assignee: { type: "SYSTEM" },
          actions: ["APPROVE"],
          isInitiator: true,
        },
        {
          key: "C",
          name: { en: "C2" },
          assignee: { type: "DESIGNATION", designations: [] },
          actions: ["RETURN"],
        },
      ],
    };
    const codes = validateDefinition(bad).map((i) => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "RETURN_FORWARD",
        "SLA_BOTH",
        "CONDITION",
        "NO_NAME",
        "SYSTEM_ACTIONS",
        "INITIATOR_NOT_FIRST",
        "DUPLICATE_KEY",
        "ASSIGNEE",
        "RETURN_NO_TARGET",
        "NO_FORWARD",
      ]),
    );
  });

  it("rejects an empty workflow", () => {
    expect(validateDefinition({ processType: "X", stages: [] })[0]!.code).toBe("NO_STAGES");
  });
});

// ---------------------------------------------------------------- 04 §8 required tests
describe("NEW_CASE chain (docs/04 §8)", () => {
  it("linear happy path: clerk → HOD → AMC → audit → CAFO → pension cell, with hooks", () => {
    let s = newCase();
    expect(s.currentStageKey).toBe("INITIATE");
    s = step(NEW_CASE, s, clerk, "SUBMIT").state;
    expect(s.currentStageKey).toBe("DEPT_VERIFY");
    expect(s.slaDueAt).toBe("2026-12-08"); // 7 calendar days without a holiday calendar
    s = step(NEW_CASE, s, hod, "APPROVE").state;
    expect(s.currentStageKey).toBe("AMC_SANCTION");
    s = step(NEW_CASE, s, amc, "APPROVE").state;
    s = step(NEW_CASE, s, audit, "APPROVE").state;
    const auth = step(NEW_CASE, s, cafo, "APPROVE");
    expect(auth.hooks).toEqual(["SNAPSHOT_CALC", "ISSUE_PPO", "ISSUE_GPO", "ISSUE_CPO"]);
    const setup = step(NEW_CASE, auth.state, cell, "APPROVE");
    expect(setup.hooks).toEqual(["CREATE_PENSIONER", "ADD_TO_ROLL"]);
    expect(setup.state.status).toBe("APPROVED");
    expect(setup.state.currentStageKey).toBeNull();
    expect(act(NEW_CASE, setup.state, { action: "APPROVE", actor: cell, at: T0, subject }).ok).toBe(
      false,
    );
  });

  it("return to initiator and resubmit goes back to the returning stage", () => {
    let s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    s = step(NEW_CASE, s, hod, "APPROVE").state;
    s = step(NEW_CASE, s, amc, "APPROVE").state;
    const r = step(NEW_CASE, s, audit, "RETURN", {
      remarks: "Service book page 12 missing",
      returnTo: "INITIATE",
    });
    expect(r.state.status).toBe("RETURNED");
    expect(r.state.currentStageKey).toBe("INITIATE");
    expect(r.event.remarks).toBe("Service book page 12 missing");
    const back = step(NEW_CASE, r.state, clerk, "SUBMIT");
    expect(back.state.currentStageKey).toBe("AUDIT");
    expect(back.state.status).toBe("IN_PROGRESS");
  });

  it("NEXT_STAGE_FROM_TARGET resubmits through every stage again", () => {
    const def = { ...NEW_CASE, resubmitTo: "NEXT_STAGE_FROM_TARGET" as const };
    let s = step(def, start(def, { at: T0, subject }), clerk, "SUBMIT").state;
    s = step(def, s, hod, "APPROVE").state;
    s = step(def, s, amc, "RETURN", { remarks: "Recheck", returnTo: "INITIATE" }).state;
    expect(step(def, s, clerk, "SUBMIT").state.currentStageKey).toBe("DEPT_VERIFY");
  });

  it("return to a middle stage", () => {
    let s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    s = step(NEW_CASE, s, hod, "APPROVE").state;
    s = step(NEW_CASE, s, amc, "RETURN", {
      remarks: "Verify no-dues",
      returnTo: "DEPT_VERIFY",
    }).state;
    expect(s.currentStageKey).toBe("DEPT_VERIFY");
    expect(step(NEW_CASE, s, hod, "APPROVE").state.currentStageKey).toBe("AMC_SANCTION");
  });

  it("refuses a return target the stage does not list", () => {
    let s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    s = step(NEW_CASE, s, hod, "APPROVE").state;
    s = step(NEW_CASE, s, amc, "APPROVE").state;
    const r = act(NEW_CASE, s, {
      action: "RETURN",
      actor: audit,
      at: T0,
      subject,
      remarks: "x",
      returnTo: "DEPT_VERIFY",
    });
    expect(r.ok === false && r.code).toBe("WF_INVALID_RETURN_TARGET");
  });

  it("conditional stage is skipped and recorded", () => {
    const def: WorkflowDefinition = {
      ...NEW_CASE,
      stages: NEW_CASE.stages.map((s) =>
        s.key === "AMC_SANCTION"
          ? {
              ...s,
              condition: {
                or: [
                  { in: [{ var: "case.category" }, ["COMPASSIONATE", "INVALID"]] },
                  { ">": [{ var: "calc.gratuity" }, 1500000] },
                ],
              },
            }
          : s,
      ),
    };
    let s = step(def, start(def, { at: T0, subject }), clerk, "SUBMIT").state;
    const ctx = { case: { category: "SUPERANNUATION" }, calc: { gratuity: "960000" } };
    const r = step(def, s, hod, "APPROVE", { context: ctx });
    expect(r.state.currentStageKey).toBe("AUDIT");
    expect(r.event.skipped).toEqual(["AMC_SANCTION"]);
    expect(stageProgress(def, r.state, ctx).find((x) => x.key === "AMC_SANCTION")!.state).toBe(
      "skipped",
    );
    s = step(def, start(def, { at: T0, subject }), clerk, "SUBMIT").state;
    const big = step(def, s, hod, "APPROVE", {
      context: { case: { category: "SUPERANNUATION" }, calc: { gratuity: "1600000" } },
    });
    expect(big.state.currentStageKey).toBe("AMC_SANCTION");
  });

  it("no eligible assignee: simulation flags the unassigned queue", () => {
    const sim = simulate(NEW_CASE, {
      subject: { departmentId: WATER },
      directory: [clerk, hod, amc, audit, cafo, cell].map((u) => ({
        userId: u.userId,
        name: u.userId,
        postings: u.postings,
      })),
    });
    expect(sim.unassignedStages).toEqual(["INITIATE", "DEPT_VERIFY"]);
    expect(sim.stages.find((s) => s.key === "AUTHORIZE")!.eligible.map((e) => e.userId)).toEqual([
      "u-cafo",
    ]);
    expect(sim.totalSlaDays).toBe(7 + 5 + 7 + 5 + 5);
  });

  it("department scope: a HOD of another department cannot act", () => {
    const s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    const r = act(NEW_CASE, s, {
      action: "APPROVE",
      actor: hodWater,
      at: T0,
      subject,
      checklist: allTicked(NEW_CASE, "DEPT_VERIFY"),
    });
    expect(r.ok === false && r.code).toBe("WF_NOT_ELIGIBLE");
    expect(availableActions(NEW_CASE, s, hodWater, subject)).toEqual([]);
  });

  it("delegation: B acts for A and the event records A's posting", () => {
    const deputy = user("u-deputy", { ...hod.postings[0]!, delegationId: "d-1" });
    const s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    const r = step(NEW_CASE, s, deputy, "APPROVE");
    expect(r.event.actorUserId).toBe("u-deputy");
    expect(r.event.onBehalfOfPostingId).toBe("p-hod");
    expect(r.event.delegationId).toBe("d-1");
  });

  it("separation of duties: the same user cannot act on two consecutive stages", () => {
    const both = user(
      "u-both",
      posting("p1", "EST_CLERK", ["CLERK"], [HEALTH]),
      posting("p2", "HOD", ["APPROVER"], [HEALTH]),
    );
    const s = step(NEW_CASE, newCase(), both, "SUBMIT").state;
    const r = act(NEW_CASE, s, {
      action: "APPROVE",
      actor: both,
      at: T0,
      subject,
      checklist: allTicked(NEW_CASE, "DEPT_VERIFY"),
    });
    expect(r.ok === false && r.code).toBe("WF_SAME_ACTOR");
    expect(availableActions(NEW_CASE, s, both, subject)).toEqual(["WITHDRAW"]);
  });

  it("allowSameActor lets the CAFO approve and sign the bill", () => {
    let s = start(BILL, { at: T0, subject: {}, periodMonth: "2026-12" });
    s = step(BILL, s, cell, "APPROVE").state;
    s = step(BILL, s, aocash, "APPROVE").state;
    s = step(BILL, s, cafo, "APPROVE").state;
    expect(s.currentStageKey).toBe("SIGN_SEND");
    expect(step(BILL, s, cafo, "APPROVE").state.currentStageKey).toBe("TREASURY");
  });

  it("reject only where allowed, and only with a reason", () => {
    let s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    const noReject = act(NEW_CASE, s, {
      action: "REJECT",
      actor: hod,
      at: T0,
      subject,
      remarks: "x",
    });
    expect(noReject.ok === false && noReject.code).toBe("WF_ACTION_NOT_ALLOWED");
    s = step(NEW_CASE, s, hod, "APPROVE").state;
    const noReason = act(NEW_CASE, s, {
      action: "REJECT",
      actor: amc,
      at: T0,
      subject,
      remarks: "  ",
    });
    expect(noReason.ok === false && noReason.code).toBe("WF_REASON_REQUIRED");
    const r = step(NEW_CASE, s, amc, "REJECT", { remarks: "Not eligible: service below minimum" });
    expect(r.state.status).toBe("REJECTED");
    expect(r.state.currentStageKey).toBeNull();
  });

  it("checklist enforcement before approve", () => {
    const s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    const r = act(NEW_CASE, s, {
      action: "APPROVE",
      actor: hod,
      at: T0,
      subject,
      checklist: { leave_account_verified: true },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.code).toBe("WF_CHECKLIST_INCOMPLETE");
    expect((r.details!.missing as string[]).length).toBe(5);
  });

  it("version pinning: migration only when the current stage exists in the new version", () => {
    const s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    const v2 = {
      ...NEW_CASE,
      version: 2,
      stages: NEW_CASE.stages.filter((x) => x.key !== "DEPT_VERIFY"),
    };
    expect(canMigrate(s, v2)).toBe(false);
    expect(canMigrate(s, { ...NEW_CASE, version: 2 })).toBe(true);
  });
});

describe("hold, withdraw, reassign, claim", () => {
  it("hold pauses the SLA and resume extends the due date", () => {
    let s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    expect(s.slaDueAt).toBe("2026-12-08");
    s = step(NEW_CASE, s, hod, "HOLD", {
      remarks: "Awaiting no-dues from Water",
      at: "2026-12-02T05:00:00Z",
    }).state;
    expect(s.status).toBe("ON_HOLD");
    const blocked = act(NEW_CASE, s, {
      action: "APPROVE",
      actor: hod,
      at: T0,
      subject,
      checklist: allTicked(NEW_CASE, "DEPT_VERIFY"),
    });
    expect(blocked.ok === false && blocked.code).toBe("WF_ON_HOLD");
    expect(availableActions(NEW_CASE, s, hod, subject)).toEqual(["RESUME"]);
    s = step(NEW_CASE, s, hod, "RESUME", {
      remarks: "No-dues received",
      at: "2026-12-05T05:00:00Z",
    }).state;
    expect(s.status).toBe("IN_PROGRESS");
    expect(s.slaDueAt).toBe("2026-12-11");
    const again = act(NEW_CASE, s, { action: "RESUME", actor: hod, at: T0, subject, remarks: "x" });
    expect(again.ok === false && again.code).toBe("WF_NOT_ON_HOLD");
  });

  it("initiator can withdraw before the next stage acts, not after", () => {
    const s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    expect(availableActions(NEW_CASE, s, clerk, subject)).toContain("WITHDRAW");
    const w = step(NEW_CASE, s, clerk, "WITHDRAW", { remarks: "Wrong retirement date entered" });
    expect(w.state.status).toBe("WITHDRAWN");
    expect(w.state.currentStageKey).toBe("INITIATE");
    expect(step(NEW_CASE, w.state, clerk, "SUBMIT").state.currentStageKey).toBe("DEPT_VERIFY");

    const held = step(NEW_CASE, s, hod, "HOLD", { remarks: "wait" }).state;
    const late = act(NEW_CASE, held, {
      action: "WITHDRAW",
      actor: clerk,
      at: T0,
      subject,
      remarks: "x",
    });
    expect(late.ok === false && late.code).toBe("WF_WITHDRAW_NOT_ALLOWED");
  });

  it("reassign needs the supervisor flag and an eligible target", () => {
    const s = step(NEW_CASE, newCase(), clerk, "SUBMIT").state;
    const admin: Actor = { kind: "USER", userId: "u-admin", postings: [], canReassign: true };
    const bad = act(NEW_CASE, s, {
      action: "REASSIGN",
      actor: admin,
      at: T0,
      subject,
      remarks: "leave",
      reassignTo: { userId: "u-hod-w", postings: hodWater.postings },
    });
    expect(bad.ok === false && bad.code).toBe("WF_REASSIGN_TARGET_NOT_ELIGIBLE");
    const none = act(NEW_CASE, s, {
      action: "REASSIGN",
      actor: clerk,
      at: T0,
      subject,
      remarks: "x",
    });
    expect(none.ok === false && none.code).toBe("WF_REASSIGN_NOT_ALLOWED");
    const ok = step(NEW_CASE, s, admin, "REASSIGN", {
      remarks: "HOD on leave",
      reassignTo: { userId: "u-hod", postings: hod.postings },
    });
    expect(ok.state.assignedUserId).toBe("u-hod");
  });

  it("claim mode: only the claimant acts", () => {
    const def = { ...NEW_CASE, claimMode: "CLAIM" as const };
    const hod2 = user("u-hod2", posting("p-hod2", "WARD_OFFICER", ["APPROVER"], [HEALTH]));
    let s = step(def, start(def, { at: T0, subject }), clerk, "SUBMIT").state;
    s = claim(def, s, hod, subject)!;
    expect(s.assignedUserId).toBe("u-hod");
    expect(claim(def, s, hod2, subject)).toBeNull();
    const r = act(def, s, {
      action: "APPROVE",
      actor: hod2,
      at: T0,
      subject,
      checklist: allTicked(def, "DEPT_VERIFY"),
    });
    expect(r.ok === false && r.code).toBe("WF_CLAIMED_BY_OTHER");
    expect(step(def, s, hod, "APPROVE").state.currentStageKey).toBe("AMC_SANCTION");
  });
});

describe("MONTHLY_BILL chain", () => {
  it("uses dueDay of the bill month and system treasury updates", () => {
    let s = start(BILL, { at: T0, subject: {}, periodMonth: "2026-12" });
    expect(s.slaDueAt).toBe("2026-12-15");
    const prep = step(BILL, s, cell, "APPROVE");
    expect(prep.hooks).toEqual(["FREEZE_ROLL"]);
    s = prep.state;
    expect(s.slaDueAt).toBe("2026-12-18");
    s = step(BILL, s, aocash, "RETURN", {
      remarks: "Arrears for 2 pensioners missing",
      returnTo: "PREPARE",
    }).state;
    s = step(BILL, s, cell, "APPROVE").state;
    expect(s.currentStageKey).toBe("VERIFY");
    s = step(BILL, s, aocash, "APPROVE").state;
    expect(step(BILL, s, cafo, "APPROVE").hooks).toEqual(["GENERATE_BILL"]);
    s = step(BILL, s, cafo, "APPROVE").state;
    const sign = step(BILL, s, cafo, "APPROVE");
    expect(sign.hooks).toEqual(["GENERATE_PAYMENT_FILE", "SUBMIT_TREASURY"]);
    s = sign.state;
    expect(s.currentStageKey).toBe("TREASURY");

    const human = act(BILL, s, {
      action: "STATUS_UPDATE",
      actor: cafo,
      at: T0,
      subject: {},
      status: "PAID",
    });
    expect(human.ok === false && human.code).toBe("WF_SYSTEM_ONLY");
    const sys: Actor = { kind: "SYSTEM", onBehalfOfUserId: "u-cell" };
    const bad = act(BILL, s, {
      action: "STATUS_UPDATE",
      actor: sys,
      at: T0,
      subject: {},
      status: "LOST",
    });
    expect(bad.ok === false && bad.code).toBe("WF_UNKNOWN_STATUS");
    const token = step(BILL, s, sys, "STATUS_UPDATE", { status: "TOKEN" });
    expect(token.state.currentStageKey).toBe("TREASURY");
    expect(token.state.externalStatus).toBe("TOKEN");
    expect(token.event.actorUserId).toBe("u-cell");
    const paid = step(BILL, token.state, sys, "STATUS_UPDATE", { status: "PAID" });
    expect(paid.state.currentStageKey).toBe("RECONCILE");
    const done = step(BILL, paid.state, cell, "APPROVE");
    expect(done.hooks).toEqual(["CLOSE_MONTH"]);
    expect(done.state.status).toBe("APPROVED");
  });
});

describe("requiresReason", () => {
  it("requires a reason for return, reject, hold, resume, reassign and withdraw", () => {
    for (const a of ["RETURN", "REJECT", "HOLD", "RESUME", "REASSIGN", "WITHDRAW"] as const) {
      expect(requiresReason(a)).toBe(true);
    }
    expect(requiresReason("APPROVE")).toBe(false);
    expect(requiresReason("SUBMIT")).toBe(false);
  });
});
