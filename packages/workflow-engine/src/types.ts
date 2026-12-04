/**
 * Workflow definition and instance types (docs/04). A definition is tenant configuration
 * (JSON in `workflow_definitions.definition`); the engine never hard-codes a chain.
 */

export const WORKFLOW_ACTIONS = [
  "SUBMIT",
  "APPROVE",
  "RETURN",
  "REJECT",
  "HOLD",
  "RESUME",
  "REASSIGN",
  "WITHDRAW",
  "STATUS_UPDATE",
] as const;
export type WorkflowAction = (typeof WORKFLOW_ACTIONS)[number];

/** Actions a stage may list in `actions`. RESUME follows from HOLD; WITHDRAW and REASSIGN are always available to the right people. */
export const STAGE_ACTIONS = [
  "SUBMIT",
  "APPROVE",
  "RETURN",
  "REJECT",
  "HOLD",
  "STATUS_UPDATE",
] as const;
export type StageAction = (typeof STAGE_ACTIONS)[number];

export const WORKFLOW_HOOKS = [
  "SNAPSHOT_CALC",
  "ISSUE_PPO",
  "ISSUE_GPO",
  "ISSUE_CPO",
  "CREATE_PENSIONER",
  "ADD_TO_ROLL",
  "FREEZE_ROLL",
  "GENERATE_BILL",
  "GENERATE_PAYMENT_FILE",
  "SUBMIT_TREASURY",
  "CLOSE_MONTH",
  "APPLY_BANK_CHANGE",
  "ACTIVATE_RULE_REVISION",
  "PUBLISH_CONFIG",
] as const;
export type WorkflowHook = (typeof WORKFLOW_HOOKS)[number];

export const PROCESS_TYPES = [
  "PENSION_CASE_NEW",
  "PENSION_CASE_FAMILY",
  "PENSION_REVISION",
  "MONTHLY_BILL",
  "ADJUSTMENT_APPROVAL",
  "PENSIONER_REQUEST_BANK",
  "PENSIONER_REQUEST_GENERIC",
  "RULE_REVISION",
  "CONFIG_PUBLISH",
  "DEATH_STOP",
] as const;
export type ProcessType = (typeof PROCESS_TYPES)[number];

export const ASSIGNEE_SCOPES = [
  "ALL",
  "SAME_DEPARTMENT_AS_CASE",
  "SAME_WARD_AS_CASE",
  "LIST",
] as const;
export type AssigneeScope = (typeof ASSIGNEE_SCOPES)[number];

export type Assignee =
  | {
      type: "DESIGNATION";
      designations: string[];
      scope?: AssigneeScope;
      /** department codes or ids for scope LIST */
      departments?: string[];
    }
  | { type: "ROLE"; roles: string[]; scope?: AssigneeScope; departments?: string[] }
  | { type: "USER"; userIds: string[] }
  | { type: "SYSTEM" };

export interface Label {
  en: string;
  mr?: string;
}

export interface ChecklistItem {
  key: string;
  label: Label;
}

/** JSONLogic expression (D-11): data, evaluated with an operator allowlist. */
export type Condition = unknown;

export interface StageDef {
  key: string;
  name: Label;
  assignee: Assignee;
  actions: StageAction[];
  isInitiator?: boolean;
  returnTargets?: string[];
  checklist?: ChecklistItem[];
  requiredDocuments?: string[];
  /** working days (tenant calendar) — or `dueDay` for monthly processes, never both */
  slaDays?: number | null;
  dueDay?: number | null;
  escalateTo?: Assignee | null;
  condition?: Condition | null;
  onApprove?: string[];
  allowSameActor?: boolean;
  /** SYSTEM stages: external statuses accepted, and the one that completes the stage */
  systemStatuses?: string[];
  completeOnStatus?: string;
  /** free text for the designer (e.g. an open question reference) */
  note?: string;
}

export interface WorkflowDefinition {
  processType: string;
  version?: number;
  name?: Label;
  claimMode?: "SHARED" | "CLAIM";
  resubmitTo?: "RETURNING_STAGE" | "NEXT_STAGE_FROM_TARGET";
  stages: StageDef[];
}

export type DataScope =
  | { kind: "ALL" }
  | { kind: "LIMITED"; departmentIds: readonly string[]; officeIds: readonly string[] };

/** One posting the actor can act under today (own or delegated). */
export interface ActorPosting {
  postingId: string;
  /** designation code (e.g. HOD), or null for a role-only posting */
  designationCode: string | null;
  roleCodes: readonly string[];
  scope: DataScope;
  /** set when the posting is held through a delegation: the action is recorded "B for A" */
  delegationId?: string;
}

export type Actor =
  | {
      kind: "USER";
      userId: string;
      postings: readonly ActorPosting[];
      /** the API sets this when the user holds the reassign permission */
      canReassign?: boolean;
    }
  | { kind: "SYSTEM"; onBehalfOfUserId?: string };

/** Where the subject sits in the organisation; codes or ids, matched as given. */
export interface Subject {
  departmentId?: string | null;
  departmentCode?: string | null;
  officeId?: string | null;
}

export type InstanceStatus =
  "IN_PROGRESS" | "RETURNED" | "ON_HOLD" | "APPROVED" | "REJECTED" | "WITHDRAWN";

export const TERMINAL_STATUSES: ReadonlySet<InstanceStatus> = new Set(["APPROVED", "REJECTED"]);

export interface InstanceState {
  status: InstanceStatus;
  /** null once the instance is terminal */
  currentStageKey: string | null;
  /** ISO timestamp */
  stageEnteredAt: string;
  /** ISO date (YYYY-MM-DD) the current stage is due, inclusive */
  slaDueAt: string | null;
  /** stage that returned the instance (resubmit target) */
  returnedFrom: string | null;
  assignedUserId: string | null;
  /** status before HOLD and when it started */
  heldFromStatus: InstanceStatus | null;
  heldAt: string | null;
  /** the last forward move: who moved it out of which stage (separation of duties, WITHDRAW) */
  lastAdvance: { userId: string; stageKey: string } | null;
  /** has the next stage acted since the last forward move? */
  actedSinceAdvance: boolean;
  /** for monthly processes: the subject month "YYYY-MM" (dueDay resolution) */
  periodMonth: string | null;
  /** last external status on a SYSTEM stage */
  externalStatus: string | null;
}

/** Tenant working calendar. Absent = calendar days (docs/04 §5). */
export interface Calendar {
  /** ISO dates */
  holidays: readonly string[];
  /** 0 = Sunday … 6 = Saturday; default [0] */
  weeklyOff?: readonly number[];
}

export interface EvalContext {
  case?: Record<string, unknown>;
  calc?: Record<string, unknown>;
  employee?: Record<string, unknown>;
  tenant?: Record<string, unknown>;
  bill?: Record<string, unknown>;
}

export interface WorkflowEvent {
  fromStage: string | null;
  toStage: string | null;
  action: WorkflowAction;
  actorUserId: string | null;
  onBehalfOfPostingId: string | null;
  delegationId: string | null;
  remarks: string | null;
  checklist: Record<string, boolean> | null;
  /** stages skipped because their condition was false */
  skipped: string[];
  externalStatus: string | null;
}

export type ActResult =
  | {
      ok: true;
      state: InstanceState;
      event: WorkflowEvent;
      /** onApprove hooks of the stage that was completed, in order */
      hooks: string[];
    }
  | { ok: false; code: WorkflowErrorCode; details?: Record<string, unknown> };

export type WorkflowErrorCode =
  | "WF_TERMINAL"
  | "WF_ACTION_NOT_ALLOWED"
  | "WF_NOT_ELIGIBLE"
  | "WF_REASON_REQUIRED"
  | "WF_CHECKLIST_INCOMPLETE"
  | "WF_INVALID_RETURN_TARGET"
  | "WF_SAME_ACTOR"
  | "WF_ON_HOLD"
  | "WF_NOT_ON_HOLD"
  | "WF_WITHDRAW_NOT_ALLOWED"
  | "WF_REASSIGN_NOT_ALLOWED"
  | "WF_REASSIGN_TARGET_NOT_ELIGIBLE"
  | "WF_CLAIMED_BY_OTHER"
  | "WF_SYSTEM_ONLY"
  | "WF_UNKNOWN_STATUS"
  | "WF_STAGE_NOT_FOUND";
