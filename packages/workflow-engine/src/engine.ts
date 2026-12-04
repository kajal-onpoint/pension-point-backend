/**
 * The workflow state machine (docs/04). Pure: definition + state + actor + action in,
 * next state + one event + hooks out. The API persists the result in one transaction and
 * runs the hooks; nothing here reads a clock, a database or the network.
 */
import { eligiblePostings, eligibleUsers, isEligible, type DirectoryUser } from "./assignee.js";
import { conditionHolds } from "./jsonlogic.js";
import { extendDue, stageDueDate } from "./sla.js";
import {
  TERMINAL_STATUSES,
  type ActResult,
  type Actor,
  type ActorPosting,
  type Calendar,
  type EvalContext,
  type InstanceState,
  type StageDef,
  type Subject,
  type WorkflowAction,
  type WorkflowDefinition,
  type WorkflowErrorCode,
  type WorkflowEvent,
} from "./types.js";

/** Actions that must carry a written reason, enforced in the API too (CLAUDE.md §2.7). */
const REASON_REQUIRED: ReadonlySet<WorkflowAction> = new Set([
  "RETURN",
  "REJECT",
  "HOLD",
  "RESUME",
  "REASSIGN",
  "WITHDRAW",
]);

export function requiresReason(action: WorkflowAction): boolean {
  return REASON_REQUIRED.has(action);
}

const DEFAULT_SYSTEM_STATUSES = ["SUBMITTED", "TOKEN", "PASSED", "PAID", "REJECTED"];

export interface StartInput {
  at: string;
  subject: Subject;
  context?: EvalContext;
  periodMonth?: string | null;
  calendar?: Calendar | null;
}

export interface ActInput {
  action: WorkflowAction;
  actor: Actor;
  /** ISO timestamp of the action (the API's clock) */
  at: string;
  subject: Subject;
  context?: EvalContext;
  remarks?: string | null;
  checklist?: Record<string, boolean> | null;
  returnTo?: string | null;
  /** REASSIGN: the new assignee, with their postings so eligibility can be checked */
  reassignTo?: { userId: string; postings: readonly ActorPosting[] } | null;
  /** STATUS_UPDATE: the external status */
  status?: string | null;
  calendar?: Calendar | null;
}

export function stageOf(def: WorkflowDefinition, key: string | null): StageDef | undefined {
  return key === null ? undefined : def.stages.find((s) => s.key === key);
}

/** Applicable stages after index `from` (exclusive): the next one, plus those skipped on the way. */
function nextApplicable(
  def: WorkflowDefinition,
  from: number,
  ctx: EvalContext,
): { next: StageDef | null; skipped: string[] } {
  const skipped: string[] = [];
  for (let j = from + 1; j < def.stages.length; j++) {
    const s = def.stages[j]!;
    if (conditionHolds(s.condition, ctx)) return { next: s, skipped };
    skipped.push(s.key);
  }
  return { next: null, skipped };
}

function enter(
  state: InstanceState,
  stage: StageDef | null,
  at: string,
  cal: Calendar | null | undefined,
): InstanceState {
  return {
    ...state,
    currentStageKey: stage?.key ?? null,
    stageEnteredAt: at,
    slaDueAt: stage ? stageDueDate(stage, at, state.periodMonth, cal) : null,
    assignedUserId: null,
    heldAt: null,
    heldFromStatus: null,
    externalStatus: null,
  };
}

/** A new instance at the first stage (the initiator's draft, or the first monthly stage). */
export function start(def: WorkflowDefinition, input: StartInput): InstanceState {
  const first = def.stages[0];
  if (!first) throw new Error("WF_NO_STAGES");
  const base: InstanceState = {
    status: "IN_PROGRESS",
    currentStageKey: null,
    stageEnteredAt: input.at,
    slaDueAt: null,
    returnedFrom: null,
    assignedUserId: null,
    heldFromStatus: null,
    heldAt: null,
    lastAdvance: null,
    actedSinceAdvance: false,
    periodMonth: input.periodMonth ?? null,
    externalStatus: null,
  };
  return enter(base, first, input.at, input.calendar);
}

const fail = (code: WorkflowErrorCode, details?: Record<string, unknown>): ActResult =>
  details ? { ok: false, code, details } : { ok: false, code };

interface Ctx {
  def: WorkflowDefinition;
  state: InstanceState;
  stage: StageDef;
  index: number;
  input: ActInput;
  posting: ActorPosting | null;
}

function event(c: Ctx, toStage: string | null, extra: Partial<WorkflowEvent> = {}): WorkflowEvent {
  const a = c.input.actor;
  return {
    fromStage: c.stage.key,
    toStage,
    action: c.input.action,
    actorUserId: a.kind === "USER" ? a.userId : (a.onBehalfOfUserId ?? null),
    onBehalfOfPostingId: c.posting?.delegationId ? c.posting.postingId : null,
    delegationId: c.posting?.delegationId ?? null,
    remarks: c.input.remarks?.trim() || null,
    checklist: c.input.checklist ?? null,
    skipped: [],
    externalStatus: null,
    ...extra,
  };
}

/** SUBMIT / APPROVE / completing STATUS_UPDATE: move to the next applicable stage. */
function advance(c: Ctx, extra: Partial<WorkflowEvent> = {}): ActResult {
  const { def, state, stage, input } = c;
  const ctx = input.context ?? {};
  const actorId = input.actor.kind === "USER" ? input.actor.userId : null;
  const lastAdvance = actorId ? { userId: actorId, stageKey: stage.key } : state.lastAdvance;
  // Resubmission after a return goes back to the stage that returned it (docs/04 §2.3).
  if (state.status === "RETURNED" && state.returnedFrom) {
    const mode = def.resubmitTo ?? "RETURNING_STAGE";
    if (mode === "RETURNING_STAGE") {
      const target = stageOf(def, state.returnedFrom);
      if (target) {
        const next = enter(
          {
            ...state,
            status: "IN_PROGRESS",
            returnedFrom: null,
            lastAdvance,
            actedSinceAdvance: false,
          },
          target,
          input.at,
          input.calendar,
        );
        return {
          ok: true,
          state: next,
          event: event(c, target.key, extra),
          hooks: [...(stage.onApprove ?? [])],
        };
      }
    }
  }
  const { next, skipped } = nextApplicable(def, c.index, ctx);
  const base: InstanceState = {
    ...state,
    status: next ? "IN_PROGRESS" : "APPROVED",
    returnedFrom: null,
    lastAdvance,
    actedSinceAdvance: false,
  };
  return {
    ok: true,
    state: enter(base, next, input.at, input.calendar),
    event: event(c, next?.key ?? null, { skipped, ...extra }),
    hooks: [...(stage.onApprove ?? [])],
  };
}

function checklistMissing(
  stage: StageDef,
  ticks: Record<string, boolean> | null | undefined,
): string[] {
  return (stage.checklist ?? []).filter((i) => ticks?.[i.key] !== true).map((i) => i.key);
}

/** Can this actor work on the current stage at all (eligibility + claim + separation of duties)? */
function gate(c: Ctx): WorkflowErrorCode | null {
  const { state, stage, input } = c;
  const actor = input.actor;
  if (actor.kind !== "USER") return "WF_NOT_ELIGIBLE";
  if (!c.posting && !isEligible(stage.assignee, actor, input.subject)) return "WF_NOT_ELIGIBLE";
  if (
    (c.def.claimMode ?? "SHARED") === "CLAIM" &&
    state.assignedUserId &&
    state.assignedUserId !== actor.userId
  ) {
    return "WF_CLAIMED_BY_OTHER";
  }
  return null;
}

function sameActorBlocked(c: Ctx): boolean {
  const a = c.input.actor;
  const la = c.state.lastAdvance;
  return (
    a.kind === "USER" &&
    !c.stage.allowSameActor &&
    la !== null &&
    la.userId === a.userId &&
    la.stageKey !== c.stage.key
  );
}

/**
 * Applies one action. Returns the new state, the event to append and the hooks to run, or a
 * stable error code. The API must still check coarse permissions and data scope.
 */
export function act(def: WorkflowDefinition, state: InstanceState, input: ActInput): ActResult {
  if (TERMINAL_STATUSES.has(state.status)) return fail("WF_TERMINAL");
  const stage = stageOf(def, state.currentStageKey);
  if (!stage) return fail("WF_STAGE_NOT_FOUND", { stage: state.currentStageKey });
  const index = def.stages.indexOf(stage);
  const action = input.action;
  if (requiresReason(action) && !input.remarks?.trim()) return fail("WF_REASON_REQUIRED");
  const posting =
    input.actor.kind === "USER"
      ? (eligiblePostings(stage.assignee, input.actor, input.subject)[0] ?? null)
      : null;
  const c: Ctx = { def, state, stage, index, input, posting };

  // System stages: only system status updates.
  if (stage.assignee.type === "SYSTEM") {
    if (action !== "STATUS_UPDATE") return fail("WF_ACTION_NOT_ALLOWED", { action });
    if (input.actor.kind !== "SYSTEM") return fail("WF_SYSTEM_ONLY");
    const status = input.status ?? "";
    const allowed = stage.systemStatuses ?? DEFAULT_SYSTEM_STATUSES;
    if (!allowed.includes(status)) return fail("WF_UNKNOWN_STATUS", { status, allowed });
    if (status === (stage.completeOnStatus ?? "PAID"))
      return advance(c, { externalStatus: status });
    return {
      ok: true,
      state: { ...state, externalStatus: status },
      event: event(c, stage.key, { externalStatus: status }),
      hooks: [],
    };
  }
  if (action === "STATUS_UPDATE") return fail("WF_SYSTEM_ONLY");

  switch (action) {
    case "REASSIGN": {
      if (input.actor.kind !== "USER" || !input.actor.canReassign)
        return fail("WF_REASSIGN_NOT_ALLOWED");
      const to = input.reassignTo;
      if (
        !to ||
        !isEligible(
          stage.assignee,
          { kind: "USER", userId: to.userId, postings: to.postings },
          input.subject,
        )
      ) {
        return fail("WF_REASSIGN_TARGET_NOT_ELIGIBLE");
      }
      return {
        ok: true,
        state: { ...state, assignedUserId: to.userId },
        event: event({ ...c, posting: null }, stage.key),
        hooks: [],
      };
    }
    case "WITHDRAW": {
      const a = input.actor;
      const first = def.stages[0]!;
      const la = state.lastAdvance;
      if (
        a.kind !== "USER" ||
        !first.isInitiator ||
        index === 0 ||
        state.status !== "IN_PROGRESS" ||
        state.actedSinceAdvance ||
        !la ||
        la.userId !== a.userId ||
        la.stageKey !== first.key
      ) {
        return fail("WF_WITHDRAW_NOT_ALLOWED");
      }
      return {
        ok: true,
        state: enter(
          { ...state, status: "WITHDRAWN", returnedFrom: null, lastAdvance: null },
          first,
          input.at,
          input.calendar,
        ),
        event: event({ ...c, posting: null }, first.key),
        hooks: [],
      };
    }
    case "RESUME": {
      if (state.status !== "ON_HOLD") return fail("WF_NOT_ON_HOLD");
      const g = gate(c);
      if (g) return fail(g);
      return {
        ok: true,
        state: {
          ...state,
          status: state.heldFromStatus ?? "IN_PROGRESS",
          slaDueAt: extendDue(state.slaDueAt, state.heldAt ?? input.at, input.at),
          heldAt: null,
          heldFromStatus: null,
          actedSinceAdvance: true,
        },
        event: event(c, stage.key),
        hooks: [],
      };
    }
    default:
      break;
  }

  if (state.status === "ON_HOLD") return fail("WF_ON_HOLD");
  const stageActions: readonly string[] = stage.actions;
  // A withdrawn or returned instance at the initiator resubmits with SUBMIT.
  if (!stageActions.includes(action)) return fail("WF_ACTION_NOT_ALLOWED", { action });
  const g = gate(c);
  if (g) return fail(g);
  if (sameActorBlocked(c)) return fail("WF_SAME_ACTOR");

  switch (action) {
    case "SUBMIT":
    case "APPROVE": {
      const missing = checklistMissing(stage, input.checklist);
      if (missing.length) return fail("WF_CHECKLIST_INCOMPLETE", { missing });
      return advance(c);
    }
    case "RETURN": {
      const target = input.returnTo ?? stage.returnTargets?.[0] ?? null;
      if (!target || !(stage.returnTargets ?? []).includes(target)) {
        return fail("WF_INVALID_RETURN_TARGET", { allowed: stage.returnTargets ?? [] });
      }
      const t = stageOf(def, target)!;
      return {
        ok: true,
        state: enter(
          { ...state, status: "RETURNED", returnedFrom: stage.key, actedSinceAdvance: true },
          t,
          input.at,
          input.calendar,
        ),
        event: event(c, t.key),
        hooks: [],
      };
    }
    case "REJECT":
      return {
        ok: true,
        state: {
          ...enter(state, null, input.at, input.calendar),
          status: "REJECTED",
          returnedFrom: null,
        },
        event: event(c, null),
        hooks: [],
      };
    case "HOLD":
      return {
        ok: true,
        state: {
          ...state,
          status: "ON_HOLD",
          heldFromStatus: state.status,
          heldAt: input.at,
          actedSinceAdvance: true,
        },
        event: event(c, stage.key),
        hooks: [],
      };
    default:
      return fail("WF_ACTION_NOT_ALLOWED", { action });
  }
}

/** Claim an item in CLAIM mode (docs/04 §2.1). Returns null when the actor cannot claim it. */
export function claim(
  def: WorkflowDefinition,
  state: InstanceState,
  actor: Actor,
  subject: Subject,
): InstanceState | null {
  const stage = stageOf(def, state.currentStageKey);
  if (!stage || actor.kind !== "USER" || TERMINAL_STATUSES.has(state.status)) return null;
  if (!isEligible(stage.assignee, actor, subject)) return null;
  if (state.assignedUserId && state.assignedUserId !== actor.userId) return null;
  return { ...state, assignedUserId: actor.userId };
}

/**
 * The actions this actor can take now, for the UI. The API still validates each one with
 * `act`; this only hides buttons that would fail.
 */
export function availableActions(
  def: WorkflowDefinition,
  state: InstanceState,
  actor: Actor,
  subject: Subject,
): WorkflowAction[] {
  if (TERMINAL_STATUSES.has(state.status)) return [];
  const stage = stageOf(def, state.currentStageKey);
  if (!stage || actor.kind !== "USER") return [];
  const out: WorkflowAction[] = [];
  const first = def.stages[0]!;
  const la = state.lastAdvance;
  if (
    first.isInitiator &&
    stage.key !== first.key &&
    state.status === "IN_PROGRESS" &&
    !state.actedSinceAdvance &&
    la?.userId === actor.userId &&
    la.stageKey === first.key
  ) {
    out.push("WITHDRAW");
  }
  if (actor.canReassign && stage.assignee.type !== "SYSTEM") out.push("REASSIGN");
  if (stage.assignee.type === "SYSTEM" || !isEligible(stage.assignee, actor, subject)) return out;
  if (
    (def.claimMode ?? "SHARED") === "CLAIM" &&
    state.assignedUserId &&
    state.assignedUserId !== actor.userId
  ) {
    return out;
  }
  if (state.status === "ON_HOLD") return [...out, "RESUME"];
  const sameActor =
    !stage.allowSameActor && la !== null && la.userId === actor.userId && la.stageKey !== stage.key;
  if (sameActor) return out;
  return [...stage.actions.filter((a) => a !== "STATUS_UPDATE"), ...out];
}

export interface SimulatedStage {
  key: string;
  name: StageDef["name"];
  applies: boolean;
  eligible: { userId: string; name: string }[];
  /** no eligible user: the item would land in the unassigned queue */
  unassigned: boolean;
  system: boolean;
  slaDays: number | null;
  dueDay: number | null;
}

/**
 * Designer simulation (docs/04 §7): which stages apply to a sample subject, who is eligible
 * at each, and the SLA total of the applicable stages.
 */
export function simulate(
  def: WorkflowDefinition,
  input: { subject: Subject; context?: EvalContext; directory: readonly DirectoryUser[] },
): { stages: SimulatedStage[]; totalSlaDays: number; unassignedStages: string[] } {
  const ctx = input.context ?? {};
  const stages = def.stages.map((s, i): SimulatedStage => {
    const applies = i === 0 || conditionHolds(s.condition, ctx);
    const system = s.assignee.type === "SYSTEM";
    const eligible = system
      ? []
      : eligibleUsers(s.assignee, input.directory, input.subject).map((u) => ({
          userId: u.userId,
          name: u.name,
        }));
    return {
      key: s.key,
      name: s.name,
      applies,
      eligible,
      unassigned: applies && !system && eligible.length === 0,
      system,
      slaDays: s.slaDays ?? null,
      dueDay: s.dueDay ?? null,
    };
  });
  return {
    stages,
    totalSlaDays: stages.filter((s) => s.applies).reduce((n, s) => n + (s.slaDays ?? 0), 0),
    unassignedStages: stages.filter((s) => s.unassigned).map((s) => s.key),
  };
}

/**
 * Version migration (docs/04 §6): an in-flight instance may move to a new definition only if
 * its current stage key exists there.
 */
export function canMigrate(state: InstanceState, next: WorkflowDefinition): boolean {
  if (TERMINAL_STATUSES.has(state.status) || state.currentStageKey === null) return false;
  return next.stages.some((s) => s.key === state.currentStageKey);
}

/** Stage keys in order with whether each was done, is current, or is still to come (for the tracker). */
export function stageProgress(
  def: WorkflowDefinition,
  state: InstanceState,
  context: EvalContext = {},
): {
  key: string;
  name: StageDef["name"];
  state: "done" | "current" | "returned" | "upcoming" | "skipped";
}[] {
  const cur =
    state.currentStageKey === null
      ? def.stages.length
      : def.stages.findIndex((s) => s.key === state.currentStageKey);
  return def.stages.map((s, i) => ({
    key: s.key,
    name: s.name,
    state:
      i !== 0 && !conditionHolds(s.condition, context)
        ? "skipped"
        : i < cur
          ? "done"
          : i === cur
            ? state.status === "RETURNED" || state.status === "WITHDRAWN"
              ? "returned"
              : "current"
            : "upcoming",
  }));
}
