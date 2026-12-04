/**
 * Monthly roll and bill (demo slice of stories 2.3-2.6): open a month, compute every active
 * pensioner's line with the rules engine, show what changed from last month, and move the
 * month through the tenant's MONTHLY_BILL workflow. Status changes come from the workflow's
 * hooks (FREEZE_ROLL, GENERATE_BILL, SUBMIT_TREASURY, CLOSE_MONTH), never from stage names.
 */
import { Inject, Injectable } from "@nestjs/common";
import { Decimal, calculateRollLine } from "@pp/rules-engine";
import type { WorkflowActionInput } from "@pp/shared";
import type { Actor } from "@pp/workflow-engine";
import { AuditService } from "../audit/audit.service";
import { badRequest, conflict, forbidden, notFound } from "../auth/errors";
import type { Principal } from "../auth/ports";
import { DocNumbers } from "../numbering/doc-numbers.service";
import { RuleSetService } from "../rules/rule-set.service";
import { WorkflowRuntime } from "../workflow/workflow-runtime.service";
import { RollRepository, type RollMonthRow } from "./roll.repository";

export const BILL_PROCESS = "MONTHLY_BILL";

const COMPONENTS = [
  "full_basic",
  "additional",
  "dr",
  "cvp_total",
  "arrears",
  "gross",
  "recoveries",
  "deductions",
  "net",
] as const;

function monthLabel(m: string): string {
  return m.slice(0, 7);
}

function lastDay(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}`;
}

function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
}

function dto(r: RollMonthRow) {
  return {
    id: r.id,
    month: monthLabel(r.month),
    status: r.status,
    pensionerCount: r.pensioner_count,
    gross: r.gross,
    deductions: r.deductions,
    net: r.net,
    prevNet: r.prev_net,
    components: r.components,
    billNo: r.bill_no,
    treasuryStatus: r.treasury_status,
    generatedAt: r.generated_at,
    frozenAt: r.frozen_at,
    billedAt: r.billed_at,
    sentAt: r.sent_at,
    closedAt: r.closed_at,
    engineVersion: r.engine_version,
    version: r.version,
  };
}

@Injectable()
export class RollService {
  constructor(
    @Inject(RollRepository) private readonly repo: RollRepository,
    @Inject(WorkflowRuntime) private readonly wf: WorkflowRuntime,
    @Inject(RuleSetService) private readonly rules: RuleSetService,
    @Inject(DocNumbers) private readonly numbers: DocNumbers,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async list() {
    const rows = await this.repo.months();
    const d = await this.wf.describe(
      rows.flatMap((r) => (r.workflow_instance_id ? [r.workflow_instance_id] : [])),
    );
    const activePensioners = await this.repo.activePensionerCount();
    const earliest = await this.repo.earliestActiveCommencement();
    const suggestedOpenMonth = earliest ? earliest.slice(0, 7) : null;
    const eligibleForSuggested = suggestedOpenMonth
      ? await this.repo.eligiblePensionerCount(lastDay(suggestedOpenMonth))
      : 0;
    return {
      items: rows.map((r) => {
        const w = r.workflow_instance_id ? d.get(r.workflow_instance_id) : undefined;
        return {
          ...dto(r),
          stageName: w?.stageName ?? null,
          slaDueAt: w?.slaDueAt ?? null,
          sla: w?.sla ?? "NONE",
        };
      }),
      activePensioners,
      suggestedOpenMonth,
      eligibleForSuggestedMonth: eligibleForSuggested,
    };
  }

  /** Recompute PREPARE rolls that include this pensioner's commencement month (after case approval). */
  async syncPensionerIntoPrepareRolls(commencement: string, by: string) {
    for (const m of await this.repo.prepareMonths()) {
      const label = monthLabel(m.month);
      if (commencement > lastDay(label)) continue;
      await this.generateLines(m.id, label);
      await this.audit.record({
        action: "roll.regenerated",
        entityType: "roll_month",
        entityId: m.id,
        after: { reason: "pensioner_from_case", commencement, by },
      });
    }
  }

  async open(p: Principal, month: string) {
    if (await this.repo.findByMonth(`${month}-01`)) throw conflict("roll.monthExists");
    const id = await this.repo.insertMonth(`${month}-01`, p.userId);
    await this.generateLines(id, month);
    const { id: instanceId } = await this.wf.startInstance({
      processType: BILL_PROCESS,
      subjectType: "roll_month",
      subjectId: id,
      subject: {},
      periodMonth: month,
      userId: p.userId,
    });
    await this.repo.setWorkflow(id, instanceId);
    await this.audit.record({
      action: "roll.opened",
      entityType: "roll_month",
      entityId: id,
      after: { month },
    });
    return this.get(p, id);
  }

  async regenerate(p: Principal, id: string) {
    const m = await this.repo.find(id);
    if (!m) throw notFound();
    if (m.status !== "PREPARE") throw conflict("roll.frozen");
    const actor = await this.wf.userActor(p.userId);
    const view = await this.wf.view(m.workflow_instance_id!, actor, {});
    if (!view.availableActions.includes("APPROVE")) throw forbidden("roll.notYourStage");
    await this.generateLines(id, monthLabel(m.month));
    await this.audit.record({ action: "roll.regenerated", entityType: "roll_month", entityId: id });
    return this.get(p, id);
  }

  /** Computes one line per active pensioner with the roll engine and compares with last month. */
  private async generateLines(id: string, month: string) {
    const pensioners = await this.repo.activePensioners(lastDay(month));
    const prev = await this.repo.findByMonth(`${prevMonth(month)}-01`);
    const prevLines = prev ? await this.repo.lineMap(prev.id) : new Map();
    const revisions = await this.rules.forEvent(`${month}-01`);
    await this.repo.clearLines(id);
    const totals: Record<string, Decimal> = Object.fromEntries(
      COMPONENTS.map((c) => [c, new Decimal(0)]),
    );
    const ruleIds = new Set<string>();
    let engineVersion = "";
    let count = 0;
    for (const pn of pensioners) {
      const commencesThisMonth = pn.commencement_date.slice(0, 7) === month;
      const res = calculateRollLine(
        {
          month,
          full_basic: pn.basic_pension,
          date_of_birth: pn.date_of_birth,
          cvp:
            Number(pn.cvp_amount) > 0
              ? [
                  {
                    amount: pn.cvp_amount,
                    ...(pn.cvp_from ? { deduct_from: pn.cvp_from } : {}),
                    ...(pn.cvp_restored_from ? { restored_from: pn.cvp_restored_from } : {}),
                  },
                ]
              : [],
          ...(commencesThisMonth ? { payable_from: pn.commencement_date } : {}),
        },
        revisions,
      );
      engineVersion = res.engine_version;
      res.rule_revision_ids.forEach((r) => ruleIds.add(r));
      if (res.status !== "OK")
        throw badRequest("roll.calcBlocked", { pensioner: pn.pensioner_no, code: res.blocked });
      const o = res.outputs;
      const comps = Object.fromEntries(COMPONENTS.map((c) => [c, o[c].toString()])) as Record<
        string,
        string
      >;
      comps.age = String(o.age);
      const before = prevLines.get(pn.id);
      const reasons: string[] = [];
      if (!before) {
        const isNew =
          !prev || commencesThisMonth || !prev.generated_at || pn.created_at > prev.generated_at;
        reasons.push(isNew ? "NEW_PENSIONER" : "RESUMED");
      } else if (!new Decimal(before.net).eq(comps.net!)) {
        const differs = (k: string) => !new Decimal(before.components[k] ?? 0).eq(comps[k] ?? 0);
        if (differs("additional")) reasons.push("ADDITIONAL_PENSION_SLAB");
        else if (differs("dr")) reasons.push("DR_RATE");
        if (differs("cvp_total")) reasons.push("COMMUTATION_RESTORED");
        if (!reasons.length) reasons.push("AMOUNT_CHANGED");
      }
      await this.repo.insertLine(
        id,
        pn.id,
        comps,
        o.gross.toString(),
        o.deductions.toString(),
        o.net.toString(),
        before?.net ?? null,
        reasons,
      );
      for (const c of COMPONENTS) totals[c] = totals[c]!.plus(o[c]);
      count++;
    }
    const stopped = [...prevLines.keys()].filter(
      (pid) => !pensioners.some((pn) => pn.id === pid),
    ).length;
    await this.repo.setTotals(id, {
      count,
      gross: totals.gross!.toString(),
      deductions: totals.deductions!.toString(),
      net: totals.net!.toString(),
      prevNet: prev ? prev.net : null,
      components: {
        ...Object.fromEntries(COMPONENTS.map((c) => [c, totals[c]!.toString()])),
        stopped,
      },
      ruleIds: [...ruleIds],
      engineVersion,
    });
  }

  async get(p: Principal, id: string) {
    const m = await this.repo.find(id);
    if (!m) throw notFound();
    const actor = await this.wf.userActor(p.userId);
    const workflow = m.workflow_instance_id
      ? await this.wf.view(m.workflow_instance_id, actor, {})
      : null;
    const lines = await this.repo.lines(id);
    const changes = lines.filter((l) => l.change_reasons.length > 0);
    return {
      month: dto(m),
      workflow,
      canRegenerate: m.status === "PREPARE" && !!workflow?.availableActions.includes("APPROVE"),
      canUpdateTreasury:
        !!workflow?.currentStage?.system && p.access.permissions.includes("treasury.update"),
      lines: lines.map((l) => ({
        id: l.id,
        pensionerNo: l.pensioner_no,
        name: l.name,
        category: l.category,
        bankLast4: l.bank_account_last4,
        components: l.components,
        gross: l.gross,
        deductions: l.deductions,
        net: l.net,
        prevNet: l.prev_net,
        reasons: l.change_reasons,
      })),
      changeCount: changes.length,
    };
  }

  async act(p: Principal, id: string, body: WorkflowActionInput) {
    const m = await this.repo.find(id);
    if (!m?.workflow_instance_id) throw notFound();
    const actor = await this.wf.userActor(p.userId);
    const r = await this.wf.act({
      instanceId: m.workflow_instance_id,
      expectedVersion: body.version,
      action: body.action,
      actor,
      userId: p.userId,
      subject: {},
      context: { bill: { net: m.net, pensioner_count: m.pensioner_count } },
      remarks: body.remarks ?? null,
      checklist: body.checklist ?? null,
      returnTo: body.returnTo ?? null,
      entityType: "roll_month",
      entityId: id,
    });
    if (body.action === "RETURN" && r.state.currentStageKey === r.def.stages[0]?.key) {
      await this.repo.unfreeze(id, p.userId);
    }
    await this.runHooks(m, r.hooks, p.userId);
    return this.get(p, id);
  }

  /** Manual treasury mode: the disbursing cell records the treasury's status on the SYSTEM stage. */
  async treasury(
    p: Principal,
    id: string,
    status: string,
    remarks: string | null,
    version: number,
  ) {
    const m = await this.repo.find(id);
    if (!m?.workflow_instance_id) throw notFound();
    const actor: Actor = { kind: "SYSTEM", onBehalfOfUserId: p.userId };
    const r = await this.wf.act({
      instanceId: m.workflow_instance_id,
      expectedVersion: version,
      action: "STATUS_UPDATE",
      actor,
      userId: p.userId,
      subject: {},
      status,
      remarks,
      entityType: "roll_month",
      entityId: id,
    });
    await this.repo.setTreasuryStatus(
      id,
      status,
      r.event.toStage !== r.event.fromStage ? "RECONCILING" : null,
      p.userId,
    );
    await this.runHooks(m, r.hooks, p.userId);
    return this.get(p, id);
  }

  private async runHooks(m: RollMonthRow, hooks: string[], by: string) {
    for (const h of hooks) {
      switch (h) {
        case "FREEZE_ROLL":
          await this.repo.mark(m.id, "FROZEN", "frozen_at", by);
          break;
        case "GENERATE_BILL": {
          if (!m.bill_no) {
            const billNo = await this.numbers.next("BILL", {
              date: `${monthLabel(m.month)}-01`,
              billType: "R",
              entityType: "roll_month",
              entityId: m.id,
              by,
            });
            await this.repo.setBillNo(m.id, billNo, by);
            await this.audit.record({
              action: "document.issued",
              entityType: "roll_month",
              entityId: m.id,
              after: { doc: "BILL", number: billNo },
            });
          }
          break;
        }
        case "SUBMIT_TREASURY":
          await this.repo.mark(m.id, "SENT", "sent_at", by);
          await this.repo.setTreasuryStatus(m.id, "SUBMITTED", null, by);
          break;
        case "CLOSE_MONTH":
          await this.repo.mark(m.id, "CLOSED", "closed_at", by);
          break;
        default:
          // GENERATE_PAYMENT_FILE: story 2.7.
          break;
      }
    }
  }
}
