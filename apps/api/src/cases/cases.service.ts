/**
 * Pension cases (demo slice of stories 1.10-1.12): create, edit while with the initiator,
 * calculate with the rules engine, and move through the tenant's PENSION_CASE_NEW workflow.
 * Hooks from docs/04 §2.4 run in the same transaction as the transition.
 */
import { createHash } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { calculateCase } from "@pp/rules-engine";
import {
  PAY_COMMISSION_CODES,
  PENSION_CATEGORIES,
  type CaseDetails,
  type CaseDiscardInput,
  type DiscardableCaseView,
  scopeOf,
  type CaseInput,
  type CaseStatus,
  type PermissionCode,
  type WorkflowActionInput,
} from "@pp/shared";
import type { InstanceState, Subject, WorkflowAction } from "@pp/workflow-engine";
import { AccessService } from "../access/access.service";
import { AuditService } from "../audit/audit.service";
import { badRequest, conflict, forbidden, notFound } from "../auth/errors";
import { uuidv7 } from "../auth/ids";
import type { Principal } from "../auth/ports";
import { DocNumbers } from "../numbering/doc-numbers.service";
import { RuleSetService } from "../rules/rule-set.service";
import { WorkflowRuntime } from "../workflow/workflow-runtime.service";
import { engineInput, serialiseEngineOutputs, summarise, type CalcSummary } from "./case-calc";
import { CaseDetailsRepository } from "./case-details.repository";
import { CaseIntakeService, caseRules } from "./case-intake.service";
import { CasesRepository, type CaseRow } from "./cases.repository";
import { RollService } from "../roll/roll.service";

export const CASE_PROCESS = "PENSION_CASE_NEW";

/** Coarse permission per action; stage eligibility is then checked by the engine. */
const ACTION_PERMISSION: Record<string, PermissionCode> = {
  SUBMIT: "case.action.stage",
  APPROVE: "case.action.stage",
  RETURN: "case.action.stage",
  HOLD: "case.action.stage",
  RESUME: "case.action.stage",
  WITHDRAW: "case.action.stage",
  REJECT: "case.reject",
  REASSIGN: "case.reassign",
};

/** User-facing case status from the workflow state (docs/04 §4). */
export function caseStatusOf(state: InstanceState, orders: { ppo_no?: string }): CaseStatus {
  switch (state.status) {
    case "APPROVED":
      return "PENSION_ACTIVE";
    case "REJECTED":
      return "REJECTED";
    case "RETURNED":
      return "RETURNED";
    case "ON_HOLD":
      return "ON_HOLD";
    case "WITHDRAWN":
      return "WITHDRAWN";
    default:
      if (orders.ppo_no) return "AUTHORIZED";
      return state.lastAdvance === null ? "DRAFT" : "UNDER_REVIEW";
  }
}

function subjectOf(c: Pick<CaseRow, "department_id" | "department_code" | "office_id">): Subject {
  return {
    departmentId: c.department_id,
    departmentCode: c.department_code,
    officeId: c.office_id,
  };
}

function contextOf(c: CaseRow) {
  return {
    case: {
      category: c.category,
      department: c.department_code,
      transaction_type: c.transaction_type,
    },
    calc: (c.calc_summary ?? {}) as Record<string, unknown>,
  };
}

function dto(c: CaseRow) {
  return {
    id: c.id,
    caseNo: c.case_no,
    transactionType: c.transaction_type,
    category: c.category,
    departmentId: c.department_id,
    departmentName: c.department_name,
    officeId: c.office_id,
    employeeNo: c.employee_no,
    employeeName: c.employee_name,
    designationName: c.designation_name,
    gender: c.gender,
    dateOfBirth: c.date_of_birth,
    dateOfJoining: c.date_of_joining,
    eventDate: c.event_date,
    lastPay: c.pay.last_pay ?? null,
    monthlyPay: c.pay.monthly_pay ?? null,
    commutationPct: c.commutation_pct === null ? null : Number(c.commutation_pct),
    commutationPaymentDate: c.commutation_payment_date,
    deathType: c.family.death_type ?? null,
    claimantName: c.family.claimant_name ?? null,
    bankIfsc: c.bank_ifsc,
    bankAccountLast4: c.bank_account_last4,
    status: c.status,
    orders: c.orders,
    calcStatus: c.calc_status,
    calc: c.calc_summary,
    source: c.source,
    updatedAt: c.updated_at,
    version: c.version,
  };
}

@Injectable()
export class CasesService {
  constructor(
    @Inject(CasesRepository) private readonly repo: CasesRepository,
    @Inject(WorkflowRuntime) private readonly wf: WorkflowRuntime,
    @Inject(RuleSetService) private readonly rules: RuleSetService,
    @Inject(DocNumbers) private readonly numbers: DocNumbers,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CaseDetailsRepository) private readonly details: CaseDetailsRepository,
    @Inject(CaseIntakeService) private readonly intake: CaseIntakeService,
    @Inject(RollService) private readonly roll: RollService,
  ) {}

  private readinessCore(c: CaseRow) {
    return {
      category: c.category,
      employeeNo: c.employee_no,
      dateOfBirth: c.date_of_birth,
      dateOfJoining: c.date_of_joining,
      eventDate: c.event_date,
      commutationPct: c.commutation_pct === null ? null : Number(c.commutation_pct),
      bankIfsc: c.bank_ifsc,
      bankAccountLast4: c.bank_account_last4,
    };
  }

  /** Department ids the user may see; null = all. Throws when the user may see none. */
  private visibleDepartments(p: Principal): string[] | null {
    const all = scopeOf(p.access, "case.view.all");
    if (all) return null;
    const scoped = scopeOf(p.access, "case.view.scope") ?? scopeOf(p.access, "case.action.stage");
    if (!scoped) throw forbidden("access.forbidden");
    return scoped.kind === "ALL" ? null : [...scoped.departmentIds];
  }

  private async load(p: Principal, id: string): Promise<CaseRow> {
    const c = await this.repo.find(id);
    if (!c) throw notFound();
    const visible = this.visibleDepartments(p);
    if (visible && !visible.includes(c.department_id)) throw notFound();
    return c;
  }

  async list(p: Principal, view: "queue" | "all") {
    const rows = await this.repo.list(view === "all" ? this.visibleDepartments(p) : null);
    const byInstance = new Map(
      rows.filter((r) => r.workflow_instance_id).map((r) => [r.workflow_instance_id!, r]),
    );
    const stage = new Map<string, { actions: WorkflowAction[] }>();
    const actor = await this.wf.userActor(p.userId);
    const queue = await this.wf.queue(CASE_PROCESS, actor, (subjectId) => {
      const c = rows.find((r) => r.id === subjectId);
      return c ? subjectOf(c) : undefined;
    });
    for (const q of queue) stage.set(q.instance.subject_id, { actions: q.actions });
    const described = await this.wf.describe([...byInstance.keys()]);
    const items = rows
      .filter((r) => view === "all" || stage.has(r.id))
      .map((r) => {
        const d = r.workflow_instance_id ? described.get(r.workflow_instance_id) : undefined;
        return {
          ...dto(r),
          stageKey: d?.stageKey ?? null,
          stageName: d?.stageName ?? null,
          pendingFromStageName: d?.pendingFromStageName ?? null,
          slaDueAt: d?.slaDueAt ?? null,
          sla: d?.sla ?? "NONE",
          myActions: stage.get(r.id)?.actions ?? [],
        };
      });
    return { items };
  }

  async get(p: Principal, id: string) {
    const c = await this.load(p, id);
    const actor = await this.wf.userActor(p.userId, p.access.permissions.includes("case.reassign"));
    const workflow = c.workflow_instance_id
      ? await this.wf.view(c.workflow_instance_id, actor, subjectOf(c), contextOf(c))
      : null;
    const calc = c.latest_calc_run_id ? await this.repo.calcRun(c.latest_calc_run_id) : undefined;
    const canEdit =
      !!workflow &&
      workflow.availableActions.includes("SUBMIT") &&
      p.access.permissions.includes("case.edit.own");
    const canCalculate =
      !!workflow &&
      workflow.availableActions.length > 0 &&
      !c.orders.ppo_no &&
      p.access.permissions.includes("calc.run");
    const details = await this.details.load(id);
    const intake = await this.intake.evaluate(c.id, this.readinessCore(c), details);
    return {
      case: dto(c),
      details,
      intake,
      workflow,
      canEdit,
      canCalculate,
      calc: calc
        ? {
            id: calc.id,
            status: calc.status,
            blockedCode: calc.blocked_code,
            summary: (calc.outputs._summary ?? null) as CalcSummary | null,
            steps: calc.steps,
            flags: calc.flags,
            ruleRevisionIds: calc.rule_revision_ids,
            engineVersion: calc.engine_version,
            isApproved: calc.is_approved,
            approvedAt: calc.approved_at,
            snapshotHash: calc.snapshot_hash,
            createdAt: calc.created_at,
            createdByName: calc.created_by_name,
          }
        : null,
    };
  }

  /** Departments the user may open cases in, and the pension categories. */
  async formOptions(p: Principal) {
    const scope = scopeOf(p.access, "case.create") ?? scopeOf(p.access, "case.edit.own");
    const all = await this.repo.departments();
    const departments = !scope
      ? []
      : scope.kind === "ALL"
        ? all
        : all.filter((d) => scope.departmentIds.includes(d.id));
    const today = this.wf.today();
    const docs = await this.intake.documentChecklist("SUPERANNUATION");
    return {
      departments,
      designations: await this.repo.designations(),
      categories: PENSION_CATEGORIES.filter((c) => c !== "PROVISIONAL"),
      payCommissions: PAY_COMMISSION_CODES,
      intake: await this.intake.config(),
      rules: caseRules(await this.rules.forEvent(today)),
      documents: docs.types,
    };
  }

  async create(p: Principal, input: CaseInput, source: "MANUAL" | "DEMO" = "MANUAL") {
    await this.access.assertOn(p, "case.create", {
      departmentId: input.departmentId,
      entityType: "case",
    });
    const id = uuidv7();
    const dept = (await this.repo.departments()).find((d) => d.id === input.departmentId)?.code;
    const caseNo = await this.numbers.next("CASE", {
      date: this.wf.today(),
      ...(dept ? { dept } : {}),
      entityType: "case",
      entityId: id,
      by: p.userId,
    });
    await this.repo.insert(id, caseNo, input, p.userId, source);
    if (input.details) await this.details.save(id, input.details, p.userId);
    const created = await this.repo.find(id);
    if (!created) throw notFound();
    const { id: instanceId } = await this.wf.startInstance({
      processType: CASE_PROCESS,
      subjectType: "case",
      subjectId: id,
      subject: subjectOf(created),
      userId: p.userId,
    });
    await this.repo.setWorkflow(id, instanceId);
    await this.audit.record({
      action: "case.created",
      entityType: "case",
      entityId: id,
      after: {
        caseNo,
        category: input.category,
        departmentId: input.departmentId,
        eventDate: input.eventDate,
      },
    });
    return { id, caseNo };
  }

  async update(p: Principal, id: string, input: CaseInput, version: number) {
    const before = await this.load(p, id);
    const { canEdit } = await this.get(p, id);
    if (!canEdit) throw forbidden("case.notEditable");
    if (input.departmentId !== before.department_id) {
      await this.access.assertOn(p, "case.create", {
        departmentId: input.departmentId,
        entityType: "case",
      });
    }
    if (!(await this.repo.update(id, input, version, p.userId)))
      throw conflict("common.staleVersion");
    const beforeDetails = input.details ? await this.details.load(id) : undefined;
    if (input.details) await this.details.save(id, input.details, p.userId);
    const { details: afterDetails, ...afterCore } = input;
    await this.audit.record({
      action: "case.updated",
      entityType: "case",
      entityId: id,
      before: {
        ...dto(before),
        ...(beforeDetails ? { details: maskForAudit(beforeDetails) } : {}),
      },
      after: { ...afterCore, ...(afterDetails ? { details: maskForAudit(afterDetails) } : {}) },
    });
    return this.get(p, id);
  }

  /**
   * Demo only (tenant not live): attaches full intake details to a sample case created before
   * story 1.10, whatever its stage, and sets its employee number. Audited.
   */
  async backfillDemoDetails(p: Principal, id: string, employeeNo: string, d: CaseDetails) {
    const c = await this.load(p, id);
    if (c.source !== "DEMO") throw forbidden("demo.notDemoCase");
    await this.repo.setEmployeeNo(id, employeeNo, p.userId);
    await this.details.save(id, d, p.userId);
    await this.audit.record({
      action: "case.details_backfilled",
      entityType: "case",
      entityId: id,
      after: { employeeNo, details: maskForAudit(d) },
    });
  }

  /** Runs the rules engine on the case as it stands and stores the run with full lineage. */
  async calculate(p: Principal, id: string) {
    const c = await this.load(p, id);
    const view = await this.get(p, id);
    if (!view.canCalculate) throw forbidden("case.calc.notAllowed");
    const scheme = view.details.header?.scheme;
    if (scheme && scheme !== "OPS") throw badRequest("case.calc.schemeNotCalculated", { scheme });
    const input = engineInput(c, view.details);
    const rules = await this.rules.forEvent(c.event_date, c.category);
    const result = calculateCase(input, rules);
    const outputs = serialiseEngineOutputs(result.outputs) as Record<string, unknown>;
    const summary = summarise(outputs);
    const runId = await this.repo.insertCalcRun({
      caseId: id,
      status: result.status,
      blockedCode: result.status === "BLOCKED" ? result.blocked : null,
      inputs: input,
      outputs: { ...outputs, _summary: summary },
      steps: result.steps,
      flags: result.flags,
      ruleRevisionIds: result.rule_revision_ids,
      engineVersion: result.engine_version,
      by: p.userId,
    });
    await this.audit.record({
      action: "calc.run",
      entityType: "case",
      entityId: id,
      after: {
        runId,
        status: result.status,
        blocked: result.status === "BLOCKED" ? result.blocked : null,
        summary,
      },
    });
    return this.get(p, id);
  }

  /**
   * Unsaved what-if: runs the engine and the readiness checks on form data without storing a
   * calculation (live qualifying service, average pay and estimate while the clerk types).
   */
  async preview(p: Principal, input: CaseInput, caseId: string | null) {
    if (caseId) await this.load(p, caseId);
    const details: CaseDetails = input.details ?? {};
    const record = {
      category: input.category,
      date_of_birth: input.dateOfBirth,
      date_of_joining: input.dateOfJoining,
      event_date: input.eventDate,
      pay: { last_pay: String(input.lastPay), monthly_pay: input.monthlyPay?.map(String) ?? null },
      service: {},
      commutation_pct: input.commutationPct == null ? null : String(input.commutationPct),
      commutation_payment_date: input.commutationPaymentDate ?? null,
      family:
        input.category === "FAMILY"
          ? { death_type: input.deathType ?? "IN_SERVICE", date_of_death: input.eventDate }
          : {},
    } as const;
    const engine = engineInput(record, details);
    const rules = await this.rules.forEvent(input.eventDate, input.category);
    const result = calculateCase(engine, rules);
    const outputs = serialiseEngineOutputs(result.outputs) as Record<string, unknown>;
    const intake = await this.intake.evaluate(
      caseId,
      {
        category: input.category,
        employeeNo: input.employeeNo ?? null,
        dateOfBirth: input.dateOfBirth,
        dateOfJoining: input.dateOfJoining,
        eventDate: input.eventDate,
        commutationPct: input.commutationPct ?? null,
        bankIfsc: input.bankIfsc ?? null,
        bankAccountLast4: input.bankAccountLast4 ?? null,
      },
      details,
    );
    return {
      status: result.status,
      blockedCode: result.status === "BLOCKED" ? result.blocked : null,
      summary: summarise(outputs),
      qualifyingService: outputs.qualifying_service ?? null,
      steps: result.steps,
      issues: intake.issues,
      rules: intake.rules,
    };
  }

  async act(p: Principal, id: string, body: WorkflowActionInput) {
    const permission = ACTION_PERMISSION[body.action];
    if (!permission || !p.access.permissions.includes(permission)) {
      throw forbidden("access.forbidden", { missing: [permission ?? body.action] });
    }
    const c = await this.load(p, id);
    if (!c.workflow_instance_id) throw conflict("case.noWorkflow");
    // Forwarding needs a successful calculation; the authorizing stage snapshots it.
    if ((body.action === "SUBMIT" || body.action === "APPROVE") && c.calc_status !== "OK") {
      throw badRequest("case.calc.required");
    }
    // The case must be complete per the tenant's intake configuration before it moves on.
    if (body.action === "SUBMIT" && c.transaction_type === "NEW") {
      const d = await this.details.load(id);
      const r = await this.intake.evaluate(c.id, this.readinessCore(c), d);
      const errors = r.issues.filter((i) => i.severity === "error");
      if (errors.length) throw badRequest("case.notReady", { issues: errors });
    }
    const actor = await this.wf.userActor(p.userId, p.access.permissions.includes("case.reassign"));
    const r = await this.wf.act({
      instanceId: c.workflow_instance_id,
      expectedVersion: body.version,
      action: body.action,
      actor,
      userId: p.userId,
      subject: subjectOf(c),
      context: contextOf(c),
      remarks: body.remarks ?? null,
      checklist: body.checklist ?? null,
      returnTo: body.returnTo ?? null,
      reassignToUserId: body.reassignToUserId ?? null,
      entityType: "case",
      entityId: id,
    });
    const orders = { ...c.orders };
    for (const hook of r.hooks)
      Object.assign(orders, await this.runHook(hook, c, p.userId, orders));
    await this.repo.setStatus(id, caseStatusOf(r.state, orders), p.userId);
    return this.get(p, id);
  }

  /** docs/04 §2.4 hooks for cases. Idempotent: a number is only allocated once. */
  private async runHook(hook: string, c: CaseRow, by: string, orders: CaseRow["orders"]) {
    const today = this.wf.today();
    const calc = c.latest_calc_run_id ? await this.repo.calcRun(c.latest_calc_run_id) : undefined;
    const summary = (calc?.outputs._summary ?? null) as CalcSummary | null;
    switch (hook) {
      case "SNAPSHOT_CALC": {
        if (!calc || calc.status !== "OK") throw badRequest("case.calc.required");
        const hash = createHash("sha256")
          .update(
            JSON.stringify({
              inputs: calc.inputs,
              outputs: calc.outputs,
              revisions: calc.rule_revision_ids,
            }),
          )
          .digest("hex");
        await this.repo.approveCalc(calc.id, hash, by);
        await this.audit.record({
          action: "calc.approved",
          entityType: "case",
          entityId: c.id,
          after: { runId: calc.id, hash },
        });
        return {};
      }
      case "ISSUE_PPO":
      case "ISSUE_GPO":
      case "ISSUE_CPO": {
        const doc = hook.slice(6) as "PPO" | "GPO" | "CPO";
        const key = `${doc.toLowerCase()}_no` as "ppo_no" | "gpo_no" | "cpo_no";
        if (orders[key]) return {};
        if (doc === "GPO" && !(Number(summary?.gratuity ?? 0) > 0)) return {};
        if (doc === "CPO" && !summary?.commutation_lump_sum) return {};
        const no = await this.numbers.next(doc, {
          date: today,
          dept: c.department_code,
          entityType: "case",
          entityId: c.id,
          by,
        });
        const out = { [key]: no, issued_at: today };
        await this.repo.setOrders(c.id, out);
        await this.audit.record({
          action: "document.issued",
          entityType: "case",
          entityId: c.id,
          after: { doc, number: no },
        });
        return out;
      }
      case "CREATE_PENSIONER": {
        if (!summary?.basic_pension) throw badRequest("case.calc.required");
        const ppo = orders.ppo_no ?? c.case_no;
        const commencement = nextDay(c.event_date);
        const pensionerId = await this.repo.insertPensioner({
          pensionerNo: ppo,
          ppoNo: ppo,
          caseId: c.id,
          name:
            c.category === "FAMILY" ? (c.family.claimant_name ?? c.employee_name) : c.employee_name,
          dob: c.date_of_birth,
          category: c.category,
          departmentId: c.department_id,
          basicPension: summary.basic_pension,
          cvpAmount: summary.commuted_portion ?? "0",
          cvpFrom: summary.reduction_from,
          cvpRestoredFrom: summary.restoration_date,
          commencement,
          bankLast4: c.bank_account_last4,
          by,
        });
        await this.repo.setPensioner(c.id, pensionerId);
        await this.audit.record({
          action: "pensioner.created",
          entityType: "pensioner",
          entityId: pensionerId,
          after: { caseId: c.id, ppo },
        });
        await this.roll.syncPensionerIntoPrepareRolls(commencement, by);
        return {};
      }
      case "ADD_TO_ROLL":
        return {};
      default:
        return {};
    }
  }

  /** Cases a tenant admin may permanently remove (never authorized / no pensioner). */
  async listDiscardable(p: Principal): Promise<{ items: DiscardableCaseView[] }> {
    if (!p.access.permissions.includes("case.discard")) throw forbidden();
    const rows = await this.repo.listDiscardable();
    return {
      items: rows.map((r) => ({
        id: r.id,
        caseNo: r.case_no,
        employeeName: r.employee_name,
        category: r.category,
        status: r.status,
        departmentName: r.department_name,
        createdAt: r.created_at.toISOString(),
      })),
    };
  }

  /** Hard-delete an unauthorized case and its intake/workflow rows (reason required; audited). */
  async discard(p: Principal, id: string, body: CaseDiscardInput): Promise<void> {
    if (!p.access.permissions.includes("case.discard")) throw forbidden();
    const c = await this.repo.find(id);
    if (!c) throw notFound();
    const before = dto(c);
    try {
      await this.repo.discard(id, body.reason);
    } catch (err) {
      mapDiscardError(err);
    }
    await this.audit.record({
      action: "case.discarded",
      entityType: "case",
      entityId: id,
      before,
      reason: body.reason,
    });
  }
}

function mapDiscardError(err: unknown): never {
  const e = err as { code?: string; constraint?: string };
  if (e.constraint === "case_discard_reason") throw badRequest("common.reasonRequired");
  if (e.constraint?.startsWith("case_discard_")) throw badRequest("case.discard_not_allowed");
  if (e.code === "P0002") throw notFound();
  throw err;
}

/** Audit copies of case details: PAN and mobile masked (CLAUDE.md §2.8). */
function maskForAudit(d: CaseDetails): CaseDetails {
  if (!d.personal) return d;
  const p = { ...d.personal };
  if (p.pan) p.pan = `••••••${p.pan.slice(-4)}`;
  if (p.mobile) p.mobile = `••••••${p.mobile.slice(-4)}`;
  return { ...d, personal: p };
}

function nextDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
