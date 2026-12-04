/**
 * GR configuration (story 1.7; brief Part 3 §3.1; ADR-005 §4-6; D-18, D-19).
 *
 * - STATE GRs come from the platform baseline. The tenant adopts one with its own date (or declines
 *   with a reason); a second user approves. Only adopted GRs reach calculations.
 * - TENANT GRs are recorded by the tenant, old or new, with the rules they change. A second user
 *   approves; approval writes ACTIVE tenant rule_revisions referencing the GR.
 * Calculations resolve by statutory event date, so a GR only governs events in its own period.
 * Maker-checker, written reasons and audit are enforced here (CLAUDE.md §2.2, §2.6, §2.7).
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  OPTION_REGISTRY,
  RULE_CATALOGUE,
  addDays,
  formatDate,
  isOptionKey,
  parseDate,
  resolveRevision,
  ruleKeyDef,
  validateRuleValue,
  type ComposedRevision,
} from "@pp/rules-engine";
import type {
  AdoptionPropose,
  GrAdoptionView,
  GrRegisterEntry,
  GrTenantState,
  RuleCatalogueEntry,
  RuleDiffView,
  RuleInForceView,
  TenantGrUpsert,
  TenantGrView,
} from "@pp/shared";
import { AuditService } from "../audit/audit.service";
import { badRequest, conflict, forbidden, isUniqueViolation, notFound } from "../auth/errors";
import { GrRepository, type AdoptionRow, type TenantGrRow } from "./gr.repository";
import { RuleSetService } from "./rule-set.service";

const dayBefore = (d: string) => formatDate(addDays(parseDate(d), -1));
const isExclusion = (e: unknown) => (e as { code?: string } | null)?.code === "23P01";

function adoptionView(a: AdoptionRow): GrAdoptionView {
  return {
    id: a.id,
    decision: a.decision,
    effectiveFrom: a.effective_from,
    resolutionRef: a.resolution_ref,
    resolutionDate: a.resolution_date,
    reason: a.reason,
    status: a.status,
    source: a.source,
    makerId: a.maker_id,
    checkerId: a.checker_id,
    decidedAt: a.decided_at ? new Date(a.decided_at).toISOString() : null,
    decisionReason: a.decision_reason,
    createdAt: new Date(a.created_at).toISOString(),
    version: a.version,
  };
}

function tenantGrView(g: TenantGrRow): TenantGrView {
  return {
    id: g.id,
    kind: g.kind,
    grNo: g.gr_no,
    grDate: g.gr_date,
    subjectEn: g.subject_en,
    subjectMr: g.subject_mr,
    issuingAuthority: g.issuing_authority,
    grType: g.gr_type as TenantGrView["grType"],
    payCommission: g.pay_commission as TenantGrView["payCommission"],
    effectiveFrom: g.effective_from,
    effectiveTo: g.effective_to,
    resolutionRef: g.resolution_ref,
    resolutionDate: g.resolution_date,
    summaryEn: g.summary_en,
    appliesCategories: g.applies_categories,
    appliesTo: g.applies_to,
    revisionMethod: g.revision_method as TenantGrView["revisionMethod"],
    revisionMultiplier: g.revision_multiplier,
    arrearsFrom: g.arrears_from,
    revisedPpo: g.revised_ppo,
    ruleChanges: g.rule_changes.map((c) => ({
      ruleKey: c.ruleKey,
      category: c.category ?? null,
      value: c.value,
      ...(c.effectiveFrom ? { effectiveFrom: c.effectiveFrom } : {}),
      effectiveTo: c.effectiveTo ?? null,
      ...(c.note ? { note: c.note } : {}),
    })),
    status: g.status,
    revisionNo: g.revision_no,
    supersedesId: g.supersedes_id,
    makerId: g.maker_id,
    submittedAt: g.submitted_at ? new Date(g.submitted_at).toISOString() : null,
    checkerId: g.checker_id,
    decidedAt: g.decided_at ? new Date(g.decided_at).toISOString() : null,
    decisionReason: g.decision_reason,
    version: g.version,
  };
}

/** The revisions one tenant GR produces: one per rule change and applicable category. */
export function plannedRevisions(g: {
  effective_from: string;
  effective_to: string | null;
  applies_categories: string[];
  rule_changes: TenantGrRow["rule_changes"];
}) {
  return g.rule_changes.flatMap((c) => {
    const cats = c.category
      ? [c.category]
      : g.applies_categories.length
        ? g.applies_categories
        : [null];
    return cats.map((category) => ({
      ruleKey: c.ruleKey,
      category,
      value: c.value === undefined ? null : c.value,
      effectiveFrom: c.effectiveFrom ?? g.effective_from,
      effectiveTo: c.effectiveTo !== undefined ? c.effectiveTo : g.effective_to,
      note: c.note ?? null,
    }));
  });
}

@Injectable()
export class GrService {
  constructor(
    @Inject(GrRepository) private readonly repo: GrRepository,
    @Inject(RuleSetService) private readonly rules: RuleSetService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // ---------------------------------------------------------------- reads

  catalogue(): RuleCatalogueEntry[] {
    return RULE_CATALOGUE.map((d) => {
      const opt = isOptionKey(d.key) ? OPTION_REGISTRY[d.key] : null;
      return {
        key: d.key,
        kind: d.kind,
        group: d.group,
        unit: d.unit ?? null,
        min: d.min ?? null,
        max: d.max ?? null,
        options: opt
          ? Object.entries(opt.values as Record<string, string>).map(([code, label]) => ({
              code,
              label,
            }))
          : null,
        description: opt?.description ?? null,
      };
    });
  }

  async register(): Promise<GrRegisterEntry[]> {
    const [grs, adoptions, tenantGrs] = await Promise.all([
      this.repo.stateGrs(),
      this.repo.adoptions(),
      this.repo.tenantGrs(),
    ]);
    const out: GrRegisterEntry[] = grs.map((g) => {
      const mine = adoptions.filter((a) => a.government_resolution_id === g.id);
      const active = mine.find((a) => a.status === "ACTIVE") ?? null;
      const pending = mine.find((a) => a.status === "PENDING_APPROVAL") ?? null;
      let state: GrTenantState;
      if (g.revisions.length === 0 && g.pay_commission_codes.length === 0 && !active)
        state = "NOT_STAGED";
      else if (active) state = active.decision === "ADOPTED" ? "ADOPTED" : "DECLINED";
      else if (pending) state = "PENDING_APPROVAL";
      else state = "NOT_ADOPTED";
      return {
        source: "STATE",
        id: g.id,
        grNo: g.gr_no,
        grDate: g.gr_date,
        subjectEn: g.subject_en,
        subjectMr: g.subject_mr,
        issuedBy: g.issuing_department,
        grType: g.gr_type as GrRegisterEntry["grType"],
        payCommission: g.pay_commission as GrRegisterEntry["payCommission"],
        confidence: g.confidence,
        effectiveFrom: g.statewide_effective_from,
        effectiveTo: null,
        summaryEn: g.summary_en,
        note: g.note,
        payCommissions: g.pay_commission_codes,
        ruleChanges: g.revisions.map((r) => ({
          ruleKey: r.ruleKey.startsWith("TABLE:") ? r.ruleKey.slice(6) : r.ruleKey,
          category: r.category,
          value: r.value,
          effectiveFrom: r.effectiveFrom,
          effectiveTo: r.effectiveTo,
          confidence: r.confidence,
          note: r.note,
        })),
        state,
        inForceFrom: active?.decision === "ADOPTED" ? active.effective_from : null,
        adoption: active ? adoptionView(active) : null,
        pendingAdoption: pending ? adoptionView(pending) : null,
        tenantGr: null,
      };
    });
    for (const t of tenantGrs) {
      const v = tenantGrView(t);
      out.push({
        source: "TENANT",
        id: t.id,
        grNo: t.gr_no,
        grDate: t.gr_date,
        subjectEn: t.subject_en,
        subjectMr: t.subject_mr,
        issuedBy: t.issuing_authority,
        grType: v.grType,
        payCommission: v.payCommission,
        confidence: "TENANT",
        effectiveFrom: t.effective_from,
        effectiveTo: t.effective_to,
        summaryEn: t.summary_en,
        note: null,
        payCommissions: [],
        ruleChanges: plannedRevisions(t).map((r) => ({ ...r, confidence: "TENANT" })),
        state: t.status,
        inForceFrom: t.status === "ACTIVE" ? t.effective_from : null,
        adoption: null,
        pendingAdoption: null,
        tenantGr: v,
      });
    }
    return out.sort((a, b) => b.grDate.localeCompare(a.grDate) || a.grNo.localeCompare(b.grNo));
  }

  /** Every rule in force for the tenant on a date, with the GR it comes from. */
  async inForce(date: string, category?: string): Promise<RuleInForceView[]> {
    const [snap, grs, tgrs] = await Promise.all([
      this.rules.snapshot(),
      this.repo.stateGrs(),
      this.repo.tenantGrs(),
    ]);
    const stateById = new Map(grs.map((g) => [g.id, g]));
    const tenantById = new Map(tgrs.map((g) => [g.id, g]));
    const keys = [...new Set(snap.revisions.map((r) => r.rule_key))].sort();
    const out: RuleInForceView[] = [];
    for (const key of keys) {
      let r: ComposedRevision | undefined;
      try {
        r = resolveRevision(snap.revisions, key, date, category ?? null) as
          ComposedRevision | undefined;
      } catch {
        r = undefined; // overlapping configuration: shown as not resolved
      }
      if (!r) continue;
      const m = snap.meta.get(r.id);
      let gr: RuleInForceView["gr"] = null;
      if (m?.gr_id && stateById.has(m.gr_id)) {
        const g = stateById.get(m.gr_id)!;
        gr = { id: g.id, grNo: g.gr_no, grDate: g.gr_date, kind: "STATE" };
      } else if (m?.tenant_resolution_id && tenantById.has(m.tenant_resolution_id)) {
        const g = tenantById.get(m.tenant_resolution_id)!;
        gr = { id: g.id, grNo: g.gr_no, grDate: g.gr_date, kind: "TENANT" };
      } else if (m?.gr_ref) {
        gr = { id: null, grNo: m.gr_ref, grDate: m.gr_date, kind: "BASE" };
      }
      out.push({
        ruleKey: key,
        category: r.category ?? null,
        value: r.value,
        effectiveFrom: r.effective_from,
        effectiveTo: r.effective_to ?? null,
        source: r.source,
        confidence: m?.confidence ?? null,
        gr,
      });
    }
    return out;
  }

  /**
   * What a GR adoption changes for this tenant (ADR-005 §6, rule level): for each rule the GR
   * touches, the value before and after on each date where it differs. Writes nothing.
   */
  async adoptionImpact(grId: string, effectiveFrom: string | null): Promise<RuleDiffView[]> {
    const gr = (await this.repo.stateGrs()).find((g) => g.id === grId);
    if (!gr) throw notFound();
    const before = (await this.rules.snapshot()).revisions;
    const after = (await this.rules.snapshot({ grId, effectiveFrom })).revisions;
    return diffRevisions(
      before,
      after,
      gr.revisions.map((r) => ({
        key: r.ruleKey.startsWith("TABLE:") ? null : r.ruleKey,
        category: r.category,
        dates: [r.effectiveFrom, ...(effectiveFrom ? [effectiveFrom] : [])],
      })),
    );
  }

  // ---------------------------------------------------------------- state GR adoption

  async proposeAdoption(by: string, input: AdoptionPropose): Promise<string> {
    const gr = (await this.repo.stateGrs()).find((g) => g.id === input.governmentResolutionId);
    if (!gr) throw notFound("rules.gr.notFound");
    if (gr.revisions.length === 0 && gr.pay_commission_codes.length === 0)
      throw badRequest("rules.gr.notStaged");
    const effectiveFrom =
      input.decision === "ADOPTED"
        ? (input.effectiveFrom ?? gr.statewide_effective_from ?? gr.gr_date)
        : null;
    const impact =
      input.decision === "ADOPTED"
        ? await this.adoptionImpact(gr.id, effectiveFrom)
        : await this.adoptionImpact(gr.id, null);
    let id: string;
    try {
      id = await this.repo.insertAdoption({
        grId: gr.id,
        decision: input.decision,
        effectiveFrom,
        resolutionRef: input.resolutionRef ?? null,
        resolutionDate: input.resolutionDate ?? null,
        reason: input.reason ?? null,
        impact: { rules: impact },
        by,
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw conflict("rules.adoption.alreadyPending");
      throw e;
    }
    await this.audit.record({
      action: "rules.gr_adoption_proposed",
      entityType: "gr_adoption",
      entityId: id,
      after: {
        grNo: gr.gr_no,
        decision: input.decision,
        effectiveFrom,
        resolutionRef: input.resolutionRef ?? null,
      },
      reason: input.reason ?? null,
    });
    return id;
  }

  async decideAdoption(
    by: string,
    id: string,
    approve: boolean,
    version: number,
    reason: string | undefined,
  ): Promise<void> {
    const a = await this.repo.adoption(id);
    if (!a) throw notFound();
    if (a.status !== "PENDING_APPROVAL") throw conflict("rules.adoption.notPending");
    if (approve && a.maker_id === by) throw forbidden("config.makerChecker.sameUser");
    if (!approve && !reason) throw badRequest("common.reasonRequired");
    const ok = approve
      ? await this.repo.approveAdoption(id, a.government_resolution_id, version, by, reason ?? null)
      : await this.repo.rejectAdoption(id, version, by, reason!);
    if (!ok) throw conflict("common.staleVersion");
    await this.audit.record({
      action: approve ? "rules.gr_adoption_approved" : "rules.gr_adoption_rejected",
      entityType: "gr_adoption",
      entityId: id,
      before: { status: a.status },
      after: {
        status: approve ? "ACTIVE" : "REJECTED",
        decision: a.decision,
        effectiveFrom: a.effective_from,
      },
      reason: reason ?? null,
    });
  }

  // ---------------------------------------------------------------- tenant-recorded GRs

  private validateChanges(g: TenantGrUpsert): void {
    const issues: { path: string; message: string }[] = [];
    g.ruleChanges.forEach((c, i) => {
      if (!ruleKeyDef(c.ruleKey)) {
        issues.push({ path: `ruleChanges.${i}.ruleKey`, message: "errors.rules.UNKNOWN_RULE_KEY" });
        return;
      }
      const err = validateRuleValue(c.ruleKey, c.value === undefined ? null : c.value);
      if (err) issues.push({ path: `ruleChanges.${i}.value`, message: `errors.rules.${err}` });
    });
    const seen = new Set<string>();
    plannedRevisions({
      effective_from: g.effectiveFrom,
      effective_to: g.effectiveTo ?? null,
      applies_categories: g.appliesCategories,
      rule_changes: g.ruleChanges,
    }).forEach((r) => {
      const k = `${r.ruleKey}|${r.category ?? "*"}|${r.effectiveFrom}`;
      if (seen.has(k))
        issues.push({ path: "ruleChanges", message: "errors.rules.DUPLICATE_CHANGE" });
      seen.add(k);
    });
    if (issues.length) throw badRequest("common.validation", { fields: issues });
  }

  async getTenantGr(id: string): Promise<TenantGrView> {
    const g = await this.repo.tenantGr(id);
    if (!g) throw notFound();
    return tenantGrView(g);
  }

  async createTenantGr(by: string, g: TenantGrUpsert, amendOf?: string): Promise<string> {
    this.validateChanges(g);
    let supersedes: { id: string; revisionNo: number } | null = null;
    if (amendOf) {
      const old = await this.repo.tenantGr(amendOf);
      if (!old) throw notFound();
      if (old.status !== "ACTIVE") throw conflict("rules.gr.amendOnlyActive");
      supersedes = { id: old.id, revisionNo: old.revision_no };
    }
    const id = await this.repo.insertTenantGr(g, by, supersedes);
    await this.audit.record({
      action: amendOf ? "rules.tenant_gr_amended" : "rules.tenant_gr_created",
      entityType: "tenant_resolution",
      entityId: id,
      after: {
        grNo: g.grNo,
        grDate: g.grDate,
        effectiveFrom: g.effectiveFrom,
        ruleChanges: g.ruleChanges,
        supersedes: amendOf ?? null,
      },
    });
    return id;
  }

  async updateTenantGr(by: string, id: string, g: TenantGrUpsert): Promise<void> {
    const before = await this.repo.tenantGr(id);
    if (!before) throw notFound();
    if (before.status !== "DRAFT") throw conflict("rules.gr.onlyDraftEditable");
    this.validateChanges(g);
    if (!(await this.repo.updateTenantGr(id, g, g.version ?? before.version, by)))
      throw conflict("common.staleVersion");
    await this.audit.record({
      action: "rules.tenant_gr_updated",
      entityType: "tenant_resolution",
      entityId: id,
      before: {
        grNo: before.gr_no,
        effectiveFrom: before.effective_from,
        ruleChanges: before.rule_changes,
      },
      after: { grNo: g.grNo, effectiveFrom: g.effectiveFrom, ruleChanges: g.ruleChanges },
    });
  }

  async transitionTenantGr(
    by: string,
    id: string,
    action: "submit" | "approve" | "reject" | "return" | "withdraw",
    version: number,
    reason: string | undefined,
  ): Promise<void> {
    const g = await this.repo.tenantGr(id);
    if (!g) throw notFound();
    const needsReason = action === "reject" || action === "return" || action === "withdraw";
    if (needsReason && !reason) throw badRequest("common.reasonRequired");
    const spec = {
      submit: { from: ["DRAFT"], to: "PENDING_APPROVAL" },
      approve: { from: ["PENDING_APPROVAL"], to: "ACTIVE" },
      reject: { from: ["PENDING_APPROVAL"], to: "REJECTED" },
      return: { from: ["PENDING_APPROVAL"], to: "DRAFT" },
      withdraw: { from: ["DRAFT", "PENDING_APPROVAL"], to: "WITHDRAWN" },
    }[action];
    if (!spec.from.includes(g.status)) throw conflict("rules.gr.wrongState");
    if (
      action === "submit" &&
      g.rule_changes.length === 0 &&
      g.applies_to === "NEW_CASES_ONLY" &&
      !g.revision_method
    )
      throw badRequest("rules.gr.nothingToApply");
    if (action === "approve") {
      if (g.maker_id === by) throw forbidden("config.makerChecker.sameUser");
      await this.applyTenantGr(g, by);
    }
    const ok = await this.repo.setTenantGrStatus(id, spec.from, spec.to, version, by, {
      checker: action === "approve" || action === "reject" || action === "return",
      reason: reason ?? null,
      submitted: action === "submit",
    });
    if (!ok) throw conflict("common.staleVersion");
    await this.audit.record({
      action: `rules.tenant_gr_${{ submit: "submitted", approve: "approved", reject: "rejected", return: "returned", withdraw: "withdrawn" }[action]}`,
      entityType: "tenant_resolution",
      entityId: id,
      before: { status: g.status },
      after: { status: spec.to },
      reason: reason ?? null,
    });
  }

  /** Writes the GR's rule changes as ACTIVE tenant revisions (inside the request transaction). */
  private async applyTenantGr(g: TenantGrRow, by: string): Promise<void> {
    const planned = plannedRevisions(g);
    let existing = await this.repo.activeOverrides();
    if (g.supersedes_id) {
      for (const r of existing.filter((x) => x.tenant_resolution_id === g.supersedes_id)) {
        if (r.used) throw conflict("rules.gr.usedCannotAmend");
        await this.repo.supersedeRevision(r.id, by);
      }
      await this.repo.markSuperseded(g.supersedes_id, by);
      existing = existing.filter((x) => x.tenant_resolution_id !== g.supersedes_id);
    }
    for (const p of planned) {
      const same = existing.filter(
        (x) => x.rule_key === p.ruleKey && (x.category ?? null) === (p.category ?? null),
      );
      for (const x of same) {
        const overlaps =
          (x.effective_to === null || x.effective_to >= p.effectiveFrom) &&
          (p.effectiveTo === null || x.effective_from <= p.effectiveTo);
        if (!overlaps) continue;
        // An earlier open revision hands over to the new GR; a later one would be cut, so refuse.
        if (
          x.effective_from >= p.effectiveFrom ||
          (p.effectiveTo !== null && (x.effective_to === null || x.effective_to > p.effectiveTo))
        )
          throw conflict("rules.gr.overlapsExisting");
        await this.repo.endRevision(x.id, dayBefore(p.effectiveFrom), by);
      }
      try {
        await this.repo.insertRevision({
          ruleKey: p.ruleKey,
          category: p.category,
          value: p.value,
          grRef: g.gr_no,
          grDate: g.gr_date,
          effectiveFrom: p.effectiveFrom,
          effectiveTo: p.effectiveTo,
          makerId: g.maker_id,
          checkerId: by,
          notes: p.note,
          tenantResolutionId: g.id,
        });
      } catch (e) {
        if (isExclusion(e) || isUniqueViolation(e)) throw conflict("rules.gr.overlapsExisting");
        throw e;
      }
    }
  }
}

/** Rule-level before/after on the dates a change could take effect. Pure. */
export function diffRevisions(
  before: ComposedRevision[],
  after: ComposedRevision[],
  touched: { key: string | null; category: string | null; dates: string[] }[],
): RuleDiffView[] {
  const out: RuleDiffView[] = [];
  const seen = new Set<string>();
  const val = (revs: ComposedRevision[], key: string, cat: string | null, d: string) => {
    try {
      return resolveRevision(revs, key, d, cat)?.value ?? null;
    } catch {
      return null;
    }
  };
  for (const t of touched) {
    if (!t.key) continue;
    for (const d of [...new Set(t.dates)].sort()) {
      const k = `${t.key}|${t.category ?? "*"}|${d}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const b = val(before, t.key, t.category, d);
      const a = val(after, t.key, t.category, d);
      if (JSON.stringify(a) !== JSON.stringify(b))
        out.push({ ruleKey: t.key, category: t.category, from: d, before: b, after: a });
    }
  }
  return out;
}
