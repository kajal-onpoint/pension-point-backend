import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  OPTION_REGISTRY,
  RATE_TABLE_RULE_KEYS,
  RuleSet,
  calculateCase,
  calculateCommutation,
  calculateRollLine,
  isOptionKey,
  ruleKeyDef,
  validateRuleValue,
  type RuleRevision,
} from "./index.js";

/** Cross-checks the engine against the real baseline seed (seed/rules/maharashtra-mcs-1982.v0.json). */
interface Seed {
  default_revision: { effective_from: string; effective_to: string | null };
  parameters: {
    key: string;
    value?: unknown;
    effective_from?: string;
    effective_to?: string | null;
    revisions?: { value: unknown; effective_from: string; effective_to?: string | null }[];
  }[];
  rate_tables: Record<string, { rows: unknown[]; effective_from?: string }>;
  dr_rate_revisions: {
    rule_key: string;
    revisions: { value: number; effective_from: string; effective_to: string | null }[];
  };
}
const seed = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../seed/rules/maharashtra-mcs-1982.v0.json", import.meta.url)),
    "utf8",
  ),
) as Seed;

function seedRevisions(): RuleRevision[] {
  const d = seed.default_revision;
  const revs: RuleRevision[] = seed.parameters.flatMap((p) =>
    p.revisions
      ? p.revisions.map((r, i) => ({
          id: `seed:${p.key}:${i}`,
          rule_key: p.key,
          value: r.value,
          effective_from: r.effective_from,
          effective_to: r.effective_to ?? null,
        }))
      : [
          {
            id: `seed:${p.key}`,
            rule_key: p.key,
            value: p.value,
            effective_from: p.effective_from ?? d.effective_from,
            effective_to: p.effective_to !== undefined ? p.effective_to : d.effective_to,
          },
        ],
  );
  for (const [table, t] of Object.entries(seed.rate_tables)) {
    const key = RATE_TABLE_RULE_KEYS[table];
    if (!key) throw new Error(`no rule key for table ${table}`);
    revs.push({
      id: `seed:${table}`,
      rule_key: key,
      value: t.rows,
      effective_from: t.effective_from ?? d.effective_from,
      effective_to: null,
    });
  }
  seed.dr_rate_revisions.revisions.forEach((r, i) =>
    revs.push({ id: `seed:dr_rate:${i}`, rule_key: "dr_rate", ...r }),
  );
  return revs;
}

describe("baseline seed compatibility", () => {
  it("every option-valued seed parameter uses a registered code", () => {
    for (const p of seed.parameters) {
      if (!isOptionKey(p.key)) continue;
      const values: Record<string, string> = OPTION_REGISTRY[p.key].values;
      for (const v of p.revisions ? p.revisions.map((r) => r.value) : [p.value]) {
        if (v !== null) expect(Object.keys(values), p.key).toContain(v);
      }
    }
  });

  it("every registry option exists in the seed (or is a documented optional key)", () => {
    const keys = new Set(seed.parameters.map((p) => p.key));
    const optional = new Set(["leap_day_birthday_rule"]);
    for (const k of Object.keys(OPTION_REGISTRY)) {
      expect(keys.has(k) || optional.has(k), k).toBe(true);
    }
  });

  it("runs a superannuation case end to end on the baseline", () => {
    const rules = RuleSet.fromRevisions(seedRevisions(), {
      eventDate: "2026-05-31",
      category: "SUPERANNUATION",
    });
    const r = calculateCase(
      {
        category: "SUPERANNUATION",
        service: { date_of_joining: "1994-06-01", date_of_retirement: "2026-05-31" },
        pay: {
          last_pay: 60000,
          monthly_pay: [55000, 55000, 55000, 55000, 55000, 60000, 60000, 60000, 60000, 60000],
        },
        commutation: {
          requested_pct: 0.4,
          date_of_birth: "1968-05-15",
          reference_date: "2026-05-31",
          payment_date: "2026-08-10",
        },
      },
      rules,
    );
    expect(r.status, r.status === "BLOCKED" ? r.blocked : "").toBe("OK");
    if (r.status !== "OK") return;
    const o = r.outputs;
    expect(o.half_year_units).toBe(64); // 32 years
    expect(o.pensionable_pay.toString()).toBe("60000"); // MAX_OF_BOTH: last pay beats 57,500 average
    expect(o.pension?.basic_pension.toString()).toBe("30000");
    // 60,000 × 0.25 × 64 = 9,60,000 (< 16.5× = 9,90,000, < 14 lakh)
    expect(o.gratuity?.gratuity.toString()).toBe("960000");
    // age next birthday 59 → factor 8.371; 12,000 × 12 × 8.371 = 12,05,424
    expect(o.commutation?.age_next_birthday).toBe(59);
    expect(o.commutation?.lump_sum.toString()).toBe("1205424");
    expect(o.commutation?.reduction_from).toBe("2026-09-01"); // FROM_MONTH_AFTER_PAYMENT
    expect(o.commutation?.restoration_date).toBe("2041-08-10");
    expect(r.rule_revision_ids).toContain("seed:COMMUTATION_FACTOR");
    expect(r.rule_revision_ids).toContain("seed:pensionable_pay_basis:2");
  });

  it("every seed parameter is a catalogue key with a value of the right shape", () => {
    for (const p of seed.parameters) {
      expect(ruleKeyDef(p.key), p.key).toBeDefined();
      for (const v of p.revisions ? p.revisions.map((r) => r.value) : [p.value])
        expect(validateRuleValue(p.key, v ?? null), p.key).toBeNull();
    }
  });

  it("resolves the era of the event date: 5th, 6th and 7th PC values", () => {
    const at = (date: string) => RuleSet.fromRevisions(seedRevisions(), { eventDate: date });
    expect(at("2004-06-30").param("full_pension_service_years").value).toBe(33);
    expect(at("2004-06-30").param("pensionable_pay_basis").value).toBe("AVG_10");
    expect(at("2004-06-30").param("gratuity_ceiling").value).toBe(350000);
    expect(at("2010-06-30").param("gratuity_ceiling").value).toBe(700000);
    expect(at("2020-06-30").param("gratuity_ceiling").value).toBe(1400000);
    expect(at("2010-06-30").param("dr_rate").value).toBe(0.35);
    expect(at("2026-03-01").param("dr_rate").value).toBe(0.6);
  });

  it("refuses a suspect commutation factor row", () => {
    const rules = RuleSet.fromRevisions(seedRevisions(), { eventDate: "2026-05-31" });
    const r = calculateCommutation(
      { basic_pension: 20000, requested_pct: 0.4, age_next_birthday: 52 },
      rules,
    );
    expect(r.status === "BLOCKED" && r.blocked).toBe("COMMUTATION_FACTOR_UNCONFIRMED:52");
  });

  it("death in service on the baseline uses the 10-year enhanced period", () => {
    const rules = RuleSet.fromRevisions(seedRevisions(), {
      eventDate: "2026-06-15",
      category: "FAMILY",
    });
    const r = calculateCase(
      {
        category: "FAMILY",
        qualifying_service_years: 22,
        half_year_units: 44,
        pensionable_pay: 50000,
        death: {
          date_of_death: "2026-06-15",
          employee_dob: "1970-03-10",
          death_type: "IN_SERVICE",
        },
      },
      rules,
    );
    expect(r.status, r.status === "BLOCKED" ? r.blocked : "").toBe("OK");
    expect(r.outputs.family_pension?.enhanced_until).toBe("2036-06-15");
    expect(r.outputs.family_pension?.enhanced_fp.toString()).toBe("25000");
    // death gratuity ≥ 20 years: 50,000 × MIN(0.5 × 44, 33) = 11,00,000
    expect(r.outputs.gratuity?.gratuity.toString()).toBe("1100000");
  });

  it("roll line on the baseline: 80th birthday month and the recovery cap left unconfigured", () => {
    const rules = RuleSet.fromRevisions(seedRevisions(), { eventDate: "2026-12-01" });
    const r = calculateRollLine(
      { month: "2026-12", full_basic: 10000, date_of_birth: "1946-12-20", recoveries: [500] },
      rules,
    );
    expect(r.status).toBe("OK");
    expect(r.outputs.net?.toString()).toBe("18700");
    expect(r.steps.find((s) => s.id === "recovery_cap")?.result).toBe("NOT_CONFIGURED");
  });
});
