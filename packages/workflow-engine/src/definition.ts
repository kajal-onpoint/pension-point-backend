/**
 * Semantic checks on a workflow definition, run by the designer before saving a draft and
 * again at publish (docs/04 §2). Shape checks (types) happen in the API's Zod schema; this
 * file checks what a schema cannot: references between stages, action/assignee coherence,
 * conditions on the operator allowlist, and (optionally) the tenant's own master data.
 */
import { checkCondition } from "./jsonlogic.js";
import {
  STAGE_ACTIONS,
  WORKFLOW_HOOKS,
  type Assignee,
  type StageDef,
  type WorkflowDefinition,
} from "./types.js";

export interface DefinitionIssue {
  /** stage key, or "" for the whole definition */
  stage: string;
  code: string;
  message: string;
}

export interface MasterData {
  designations?: readonly string[];
  roles?: readonly string[];
  documentTypes?: readonly string[];
}

const KEY = /^[A-Z][A-Z0-9_]{0,39}$/;

function assigneeIssues(
  a: Assignee | null | undefined,
  where: string,
  master: MasterData,
): string[] {
  if (!a || typeof a !== "object" || !("type" in a)) return [`${where} needs a type`];
  switch (a.type) {
    case "DESIGNATION":
      if (!a.designations?.length) return [`${where} needs at least one designation`];
      if (master.designations) {
        return a.designations
          .filter((d) => !master.designations!.includes(d))
          .map((d) => `${where} uses unknown designation ${d}`);
      }
      return a.scope === "LIST" && !a.departments?.length
        ? [`${where} with scope LIST needs departments`]
        : [];
    case "ROLE":
      if (!a.roles?.length) return [`${where} needs at least one role`];
      if (master.roles) {
        return a.roles
          .filter((r) => !master.roles!.includes(r))
          .map((r) => `${where} uses unknown role ${r}`);
      }
      return [];
    case "USER":
      return a.userIds?.length ? [] : [`${where} needs at least one user`];
    case "SYSTEM":
      return [];
    default:
      return [`${where} has an unknown type`];
  }
}

export function validateDefinition(
  def: WorkflowDefinition,
  master: MasterData = {},
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const add = (stage: string, code: string, message: string) =>
    issues.push({ stage, code, message });

  if (!def.stages?.length) {
    add("", "NO_STAGES", "A workflow needs at least one stage");
    return issues;
  }
  const keys = def.stages.map((s) => s.key);
  const seen = new Set<string>();
  def.stages.forEach((s: StageDef, i) => {
    const k = s.key;
    if (!KEY.test(k ?? "")) add(k ?? "", "BAD_KEY", `Stage key "${k}" must be UPPER_SNAKE_CASE`);
    if (seen.has(k)) add(k, "DUPLICATE_KEY", `Stage key ${k} is used twice`);
    seen.add(k);
    if (!s.name?.en?.trim()) add(k, "NO_NAME", `Stage ${k} needs an English name`);
    if (s.isInitiator && i !== 0)
      add(k, "INITIATOR_NOT_FIRST", "Only the first stage can be the initiator");
    if (i === 0 && s.condition != null)
      add(k, "FIRST_CONDITIONAL", "The first stage cannot be conditional");

    for (const m of assigneeIssues(s.assignee, `Stage ${k} assignee`, master))
      add(k, "ASSIGNEE", m);
    if (s.escalateTo) {
      for (const m of assigneeIssues(s.escalateTo, `Stage ${k} escalation`, master))
        add(k, "ESCALATION", m);
    }

    const actions = s.actions ?? [];
    if (!actions.length) add(k, "NO_ACTIONS", `Stage ${k} needs at least one action`);
    for (const a of actions) {
      if (!(STAGE_ACTIONS as readonly string[]).includes(a))
        add(k, "BAD_ACTION", `Unknown action ${a}`);
    }
    const isSystem = s.assignee?.type === "SYSTEM";
    if (isSystem && actions.some((a) => a !== "STATUS_UPDATE")) {
      add(k, "SYSTEM_ACTIONS", `System stage ${k} only allows STATUS_UPDATE`);
    }
    if (!isSystem && actions.includes("STATUS_UPDATE")) {
      add(k, "STATUS_UPDATE_HUMAN", `STATUS_UPDATE is only for system stages`);
    }
    if (!isSystem && !actions.includes("APPROVE") && !actions.includes("SUBMIT")) {
      add(k, "NO_FORWARD", `Stage ${k} needs SUBMIT or APPROVE to move forward`);
    }
    if (actions.includes("SUBMIT") && i !== 0)
      add(k, "SUBMIT_NOT_FIRST", "Only the first stage can SUBMIT");

    const targets = s.returnTargets ?? [];
    if (actions.includes("RETURN") && !targets.length) {
      add(k, "RETURN_NO_TARGET", `Stage ${k} allows RETURN but has no return targets`);
    }
    for (const t of targets) {
      const j = keys.indexOf(t);
      if (j < 0) add(k, "RETURN_UNKNOWN", `Stage ${k} returns to unknown stage ${t}`);
      else if (j >= i)
        add(k, "RETURN_FORWARD", `Stage ${k} can only return to an earlier stage (${t})`);
    }

    if (s.slaDays != null && s.dueDay != null)
      add(k, "SLA_BOTH", "Use slaDays or dueDay, not both");
    if (s.slaDays != null && (!Number.isInteger(s.slaDays) || s.slaDays < 1 || s.slaDays > 365)) {
      add(k, "SLA_RANGE", "slaDays must be a whole number from 1 to 365");
    }
    if (s.dueDay != null && (!Number.isInteger(s.dueDay) || s.dueDay < 1 || s.dueDay > 31)) {
      add(k, "DUE_DAY_RANGE", "dueDay must be a day of the month (1-31)");
    }

    const ck = new Set<string>();
    for (const c of s.checklist ?? []) {
      if (!c.key || !c.label?.en?.trim())
        add(k, "CHECKLIST_ITEM", "Checklist items need a key and an English label");
      if (ck.has(c.key)) add(k, "CHECKLIST_DUPLICATE", `Checklist key ${c.key} is used twice`);
      ck.add(c.key);
    }
    for (const h of s.onApprove ?? []) {
      const base = h.startsWith("NOTIFY(") ? "NOTIFY" : h;
      if (base !== "NOTIFY" && !(WORKFLOW_HOOKS as readonly string[]).includes(base)) {
        add(k, "BAD_HOOK", `Unknown hook ${h}`);
      }
    }
    if (master.documentTypes) {
      for (const d of s.requiredDocuments ?? []) {
        if (!master.documentTypes.includes(d))
          add(k, "UNKNOWN_DOCUMENT", `Unknown document type ${d}`);
      }
    }
    for (const m of checkCondition(s.condition, `Stage ${k} condition`)) add(k, "CONDITION", m);
  });
  return issues;
}
