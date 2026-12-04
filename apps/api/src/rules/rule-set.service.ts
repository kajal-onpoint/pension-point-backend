/**
 * Loads the tenant's rule revisions for the rules engine (CLAUDE.md §2.2, ADR-005 §5, D-18):
 *   platform baseline revisions and rate tables (with the GR that created each),
 *   + the tenant's ACTIVE GR adoptions (a GR-linked revision applies only once adopted, from the
 *     tenant's own date),
 *   + the tenant's ACTIVE override revisions (from GRs the tenant recorded itself).
 * The pure composeTenantRevisions does the date work; the engine then resolves by the statutory
 * event date (date of retirement/death, or the payment month).
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  RATE_TABLE_RULE_KEYS,
  RuleSet,
  composeTenantRevisions,
  type BaselineRevisionInput,
  type ComposedRevision,
  type GrAdoptionInput,
  type RuleRevision,
} from "@pp/rules-engine";
import { TenantDb } from "../tenancy/tenant-db.service";

interface Row {
  id: string;
  source: "BASELINE" | "TENANT";
  rule_key: string;
  category: string | null;
  value: unknown;
  effective_from: string;
  effective_to: string | null;
  gr_id: string | null;
  gr_ref: string | null;
  gr_date: string | null;
  confidence: string | null;
  note: string | null;
  tenant_resolution_id: string | null;
}

export interface RevisionMeta {
  gr_id: string | null;
  gr_ref: string | null;
  gr_date: string | null;
  confidence: string | null;
  note: string | null;
  tenant_resolution_id: string | null;
}

export interface TenantRuleSnapshot {
  revisions: ComposedRevision[];
  meta: ReadonlyMap<string, RevisionMeta>;
}

@Injectable()
export class RuleSetService {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  /** The composed revision set plus each revision's provenance (GR, confidence). */
  async snapshot(
    adoptionOverride?: { grId: string; effectiveFrom: string | null } | null,
  ): Promise<TenantRuleSnapshot> {
    const rows = await this.db.query<Row>(
      `SELECT id, source, rule_key, category, value, effective_from::text AS effective_from,
              effective_to::text AS effective_to, gr_id, gr_ref, gr_date::text AS gr_date,
              confidence, note, tenant_resolution_id
         FROM pp_tenant_rule_revisions()`,
    );
    const adoptions = await this.db.query<{ gr_id: string; effective_from: string }>(
      `SELECT government_resolution_id::text AS gr_id, effective_from::text AS effective_from
         FROM gr_adoptions
        WHERE tenant_id = $1 AND status = 'ACTIVE' AND decision = 'ADOPTED'`,
      [this.db.tenantId],
    );
    let adopted: GrAdoptionInput[] = adoptions;
    // What-if: the impact preview composes "as if" a pending adoption were approved (or removed).
    if (adoptionOverride) {
      adopted = adopted.filter((a) => a.gr_id !== adoptionOverride.grId);
      if (adoptionOverride.effectiveFrom)
        adopted.push({
          gr_id: adoptionOverride.grId,
          effective_from: adoptionOverride.effectiveFrom,
        });
    }

    const meta = new Map<string, RevisionMeta>();
    const baseline: BaselineRevisionInput[] = [];
    const overrides: RuleRevision[] = [];
    for (const r of rows) {
      let key = r.rule_key;
      if (key.startsWith("TABLE:")) {
        const mapped = RATE_TABLE_RULE_KEYS[key.slice(6)];
        if (!mapped) continue;
        key = mapped;
      }
      meta.set(r.id, {
        gr_id: r.gr_id,
        gr_ref: r.gr_ref,
        gr_date: r.gr_date,
        confidence: r.confidence,
        note: r.note,
        tenant_resolution_id: r.tenant_resolution_id,
      });
      const rev: RuleRevision = {
        id: r.id,
        rule_key: key,
        category: r.category,
        value: r.value,
        effective_from: r.effective_from,
        effective_to: r.effective_to,
      };
      if (r.source === "TENANT") overrides.push(rev);
      else baseline.push({ ...rev, gr_id: r.gr_id });
    }
    return { revisions: composeTenantRevisions(baseline, adopted, overrides), meta };
  }

  async revisions(): Promise<RuleRevision[]> {
    return (await this.snapshot()).revisions;
  }

  /** RuleSet for a statutory event date (date of retirement/death, or the payment month). */
  async forEvent(eventDate: string, category?: string): Promise<RuleSet> {
    return RuleSet.fromRevisions(await this.revisions(), {
      eventDate,
      ...(category ? { category } : {}),
    });
  }
}
