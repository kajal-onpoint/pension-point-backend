/**
 * Pay-commission master (brief Part 2 §2.1, Part 3 §3.2).
 *
 * - STATE commissions come from the platform master, each linked to the state GR that brought it
 *   in. The tenant adopts that GR in GR configuration (own date, maker-checker); the commission is
 *   in force for the tenant from then. A commission with no GR is in force from its own date.
 * - TENANT commissions are recorded by the tenant (a new commission, or its own tables for a state
 *   one with the same code). A second user approves (CLAUDE.md §2.2, §2.7).
 * The pure composer and the pay checks live in packages/rules-engine (pay.ts).
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  buildCpcConcordanceMatrix,
  checkPay,
  composeTenantPayCommissions,
  fitPay,
  payCommissionOn,
  validatePayCommission,
  type ComposedPayCommission,
  type PayCommission,
} from "@pp/rules-engine";
import type {
  PayCheckInput,
  PayCheckView,
  PayCommissionView,
  PayConcordanceRowView,
  PayFitInput,
  PayFitView,
  PayLevelsView,
  TenantPayCommissionUpsert,
} from "@pp/shared";
import { AuditService } from "../audit/audit.service";
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from "../auth/errors";
import {
  PayCommissionRepository,
  type StatePayRow,
  type TenantPayRow,
  type TenantPayStatus,
} from "./pay-commission.repository";

const toEngine = (r: StatePayRow | TenantPayRow): PayCommission => ({
  code: r.code,
  name: r.name_en,
  structure_type: r.structure_type,
  effective_from: r.effective_from,
  effective_to: r.effective_to,
  levels: r.levels,
  fitment: r.fitment,
  concordance_from: r.concordance_from,
  concordance: r.concordance,
});

const fromUpsert = (p: TenantPayCommissionUpsert): PayCommission => ({
  code: p.code,
  name: p.nameEn,
  structure_type: p.structureType,
  effective_from: p.effectiveFrom,
  effective_to: p.effectiveTo ?? null,
  levels: p.levels,
  fitment: p.fitment ?? null,
  concordance_from: p.concordanceFrom ?? null,
  concordance: p.concordance,
});

@Injectable()
export class PayCommissionService {
  constructor(
    @Inject(PayCommissionRepository) private readonly repo: PayCommissionRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** The tenant's composed commissions (state + adoptions + its own ACTIVE records). */
  async composed(): Promise<{
    composed: ComposedPayCommission[];
    state: StatePayRow[];
    tenant: TenantPayRow[];
  }> {
    const [state, tenant, adopted] = await Promise.all([
      this.repo.statePay(),
      this.repo.tenantPay(),
      this.repo.adoptedGrs(),
    ]);
    const composed = composeTenantPayCommissions(
      state.map((s) => ({ ...toEngine(s), gr_id: s.gr_id })),
      adopted,
      tenant.filter((t) => t.status === "ACTIVE").map(toEngine),
    );
    return { composed, state, tenant };
  }

  async list(): Promise<PayCommissionView[]> {
    const { composed, state, tenant } = await this.composed();
    const stateByCode = new Map(state.map((s) => [s.code, s]));
    const activeByCode = new Map(
      tenant.filter((t) => t.status === "ACTIVE").map((t) => [t.code, t]),
    );
    const out: PayCommissionView[] = composed.map((c) => {
      const s = stateByCode.get(c.code);
      const t = activeByCode.get(c.code);
      if (c.source === "TENANT" && t) return this.tenantView(t, c, stateByCode.has(c.code));
      return {
        id: s!.id,
        source: "STATE",
        code: c.code,
        nameEn: c.name,
        nameMr: s!.name_mr,
        structureType: c.structure_type,
        statewideFrom: c.statewide_from,
        effectiveFrom: c.state === "IN_FORCE" ? c.effective_from : null,
        effectiveTo: c.state === "IN_FORCE" ? (c.effective_to ?? null) : null,
        state: c.state,
        gr: s!.gr_no ? { id: s!.gr_id, grNo: s!.gr_no, grDate: s!.gr_date } : null,
        confidence: s!.confidence,
        note: s!.note,
        levelCount: c.levels.length,
        fitment: c.fitment ?? null,
        concordanceFrom: c.concordance_from ?? null,
        replacesState: false,
        tenantRecord: null,
      };
    });
    // Records not (or no longer) in force: drafts, pending, rejected, superseded, withdrawn.
    for (const t of tenant.filter((x) => x.status !== "ACTIVE"))
      out.push(this.tenantView(t, null, stateByCode.has(t.code)));
    return out;
  }

  private tenantView(
    t: TenantPayRow,
    c: ComposedPayCommission | null,
    replacesState: boolean,
  ): PayCommissionView {
    return {
      id: t.id,
      source: "TENANT",
      code: t.code,
      nameEn: t.name_en,
      nameMr: t.name_mr,
      structureType: t.structure_type,
      statewideFrom: t.effective_from,
      effectiveFrom: c ? c.effective_from : null,
      effectiveTo: c ? (c.effective_to ?? null) : null,
      state: c ? "IN_FORCE" : t.status,
      gr: t.gr_ref ? { id: null, grNo: t.gr_ref, grDate: t.gr_date } : null,
      confidence: "TENANT",
      note: t.note,
      levelCount: t.levels.length,
      fitment: t.fitment,
      concordanceFrom: t.concordance_from,
      replacesState,
      tenantRecord: {
        status: t.status,
        makerId: t.maker_id,
        checkerId: t.checker_id,
        submittedAt: t.submitted_at ? new Date(t.submitted_at).toISOString() : null,
        decidedAt: t.decided_at ? new Date(t.decided_at).toISOString() : null,
        decisionReason: t.decision_reason,
        version: t.version,
      },
    };
  }

  /** 4th–7th CPC concordance rows for pay step (platform reference; falls back to composed commission chains). */
  async concordanceMatrix(): Promise<PayConcordanceRowView[]> {
    const ref = await this.repo.concordanceReference();
    if (ref.length > 0) return ref;
    const { composed } = await this.composed();
    return buildCpcConcordanceMatrix(composed).map((r) => ({
      sn: r.sn,
      pc4Scale: r.pc4Scale,
      pc5Grade: r.pc5Grade,
      pc5Scale: r.pc5Scale,
      pc6PayBand: r.pc6PayBand,
      pc6BandRange: r.pc6BandRange,
      pc6GradePay: r.pc6GradePay,
      pc7Level: r.pc7Level,
      pc7PayRange: r.pc7PayRange,
      levelByCommission: Object.fromEntries(
        Object.entries(r.levelByCommission).filter((e): e is [string, string] => e[1] != null),
      ),
    }));
  }

  /** Levels of a commission as the tenant uses it (its own tables win over the state ones). */
  async levels(code: string): Promise<PayLevelsView> {
    const { composed } = await this.composed();
    const c = composed.find((p) => p.code === code);
    if (!c) throw notFound("pay.notFound");
    return {
      code: c.code,
      structureType: c.structure_type,
      levels: c.levels,
      fitment: c.fitment ?? null,
      concordanceFrom: c.concordance_from ?? null,
      concordance: c.concordance ?? [],
    };
  }

  /** Levels of one record (a draft or a state commission), for the detail view. */
  async recordLevels(id: string): Promise<PayLevelsView> {
    const t = await this.repo.tenantPayById(id);
    const s = t ? undefined : (await this.repo.statePay()).find((x) => x.id === id);
    const r = t ?? s;
    if (!r) throw notFound("pay.notFound");
    return {
      code: r.code,
      structureType: r.structure_type,
      levels: r.levels,
      fitment: r.fitment,
      concordanceFrom: r.concordance_from,
      concordance: r.concordance,
    };
  }

  /** The commission in force for the tenant on a date (statutory event date or a pay month). */
  async inForce(date: string): Promise<{ date: string; payCommission: PayCommissionView | null }> {
    const all = await this.list();
    const live = all.filter(
      (p): p is PayCommissionView & { effectiveFrom: string } =>
        p.state === "IN_FORCE" && p.effectiveFrom !== null,
    );
    const hit = payCommissionOn(
      live.map((p) => ({ ...p, effective_from: p.effectiveFrom, effective_to: p.effectiveTo })),
      date,
    );
    return { date, payCommission: hit ? (live.find((p) => p.id === hit.id) ?? null) : null };
  }

  async check(code: string, input: PayCheckInput): Promise<PayCheckView> {
    const { composed } = await this.composed();
    const c = composed.find((p) => p.code === code);
    if (!c) throw notFound("pay.notFound");
    const err = checkPay(c, input.level, { basic: input.basic, grade_pay: input.gradePay ?? null });
    return { ok: err === null, error: err };
  }

  async fit(input: PayFitInput): Promise<PayFitView> {
    const { composed } = await this.composed();
    const to = composed.find((p) => p.code === input.toCode);
    if (!to || !composed.some((p) => p.code === input.fromCode)) throw notFound("pay.notFound");
    if (to.concordance_from && to.concordance_from !== input.fromCode)
      return {
        ok: false,
        error: "NO_CONCORDANCE",
        level: null,
        basic: null,
        gradePay: null,
        capped: false,
        steps: [],
      };
    const r = fitPay(
      { level: input.fromLevel, basic: input.basic, grade_pay: input.gradePay ?? null },
      to,
    );
    if (typeof r === "string")
      return {
        ok: false,
        error: r,
        level: null,
        basic: null,
        gradePay: null,
        capped: false,
        steps: [],
      };
    return {
      ok: true,
      error: null,
      level: r.level,
      basic: r.basic,
      gradePay: r.grade_pay,
      capped: r.capped,
      steps: r.steps,
    };
  }

  // ---------------------------------------------------------------- tenant records

  async getTenant(id: string): Promise<TenantPayRow> {
    const t = await this.repo.tenantPayById(id);
    if (!t) throw notFound("pay.notFound");
    return t;
  }

  private validate(pc: PayCommission): void {
    const errs = validatePayCommission(pc);
    const conc = pc.concordance ?? [];
    if (conc.length > 0 && !pc.concordance_from) errs.push("concordance needs concordanceFrom");
    const codes = new Set(pc.levels.map((l) => l.code));
    for (const c of conc)
      if (!codes.has(c.to_level)) errs.push(`concordance: unknown level ${c.to_level}`);
    if (errs.length) throw badRequest("pay.invalid", { problems: errs });
  }

  async create(by: string, p: TenantPayCommissionUpsert, newVersionOf?: string): Promise<string> {
    this.validate(fromUpsert(p));
    let supersedes: string | null = null;
    if (newVersionOf) {
      const old = await this.getTenant(newVersionOf);
      if (old.status !== "ACTIVE") throw conflict("pay.newVersionOnlyActive");
      if (old.code !== p.code) throw badRequest("pay.codeChanged");
      supersedes = old.id;
    }
    const id = await this.repo.insert(p, by, supersedes);
    await this.audit.record({
      action: newVersionOf ? "rules.pay_commission_revised" : "rules.pay_commission_created",
      entityType: "tenant_pay_commission",
      entityId: id,
      after: {
        code: p.code,
        effectiveFrom: p.effectiveFrom,
        structureType: p.structureType,
        levels: p.levels.length,
        supersedes,
      },
    });
    return id;
  }

  async update(
    by: string,
    id: string,
    p: TenantPayCommissionUpsert,
    version?: number,
  ): Promise<void> {
    const before = await this.getTenant(id);
    if (before.status !== "DRAFT") throw conflict("pay.onlyDraftEditable");
    if (before.supersedes_id && before.code !== p.code) throw badRequest("pay.codeChanged");
    this.validate(fromUpsert(p));
    if (!(await this.repo.update(id, p, version ?? before.version, by)))
      throw conflict("common.staleVersion");
    await this.audit.record({
      action: "rules.pay_commission_updated",
      entityType: "tenant_pay_commission",
      entityId: id,
      before: {
        code: before.code,
        effectiveFrom: before.effective_from,
        levels: before.levels.length,
      },
      after: { code: p.code, effectiveFrom: p.effectiveFrom, levels: p.levels.length },
    });
  }

  async transition(
    by: string,
    id: string,
    action: "submit" | "approve" | "reject" | "return" | "withdraw",
    version: number,
    reason: string | undefined,
  ): Promise<void> {
    const t = await this.getTenant(id);
    if ((action === "reject" || action === "return" || action === "withdraw") && !reason)
      throw badRequest("common.reasonRequired");
    const spec: { from: TenantPayStatus[]; to: TenantPayStatus } = {
      submit: { from: ["DRAFT"] as TenantPayStatus[], to: "PENDING_APPROVAL" as const },
      approve: { from: ["PENDING_APPROVAL"] as TenantPayStatus[], to: "ACTIVE" as const },
      reject: { from: ["PENDING_APPROVAL"] as TenantPayStatus[], to: "REJECTED" as const },
      return: { from: ["PENDING_APPROVAL"] as TenantPayStatus[], to: "DRAFT" as const },
      withdraw: {
        from: ["DRAFT", "PENDING_APPROVAL"] as TenantPayStatus[],
        to: "WITHDRAWN" as const,
      },
    }[action];
    if (!spec.from.includes(t.status)) throw conflict("pay.wrongState");
    if (action === "approve") {
      if (t.maker_id === by) throw forbidden("config.makerChecker.sameUser");
      this.validate(toEngine(t));
      await this.repo.supersedeActive(t.code, by);
    }
    let ok: boolean;
    try {
      ok = await this.repo.setStatus(id, spec.from, spec.to, version, by, {
        checker: action === "approve" || action === "reject" || action === "return",
        reason: reason ?? null,
        submitted: action === "submit",
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict("pay.alreadyActive");
      throw e;
    }
    if (!ok) throw conflict("common.staleVersion");
    await this.audit.record({
      action: `rules.pay_commission_${{ submit: "submitted", approve: "approved", reject: "rejected", return: "returned", withdraw: "withdrawn" }[action]}`,
      entityType: "tenant_pay_commission",
      entityId: id,
      before: { status: t.status },
      after: { status: spec.to },
      reason: reason ?? null,
    });
  }
}
