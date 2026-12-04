import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  Decimal,
  addDays,
  formatDate,
  parseDate,
  RuleSet,
  calculateAveragePay,
  calculateCase,
  calculateCommutation,
  calculateDrArrears,
  calculateFamilyPension,
  calculateRetirementGratuity,
  calculateRollLine,
  calculateServicePension,
  resolveRevision,
  type CalcResult,
  type DeathType,
  type RuleRevision,
} from "./index.js";

/** The contract: seed/calc-golden-cases.json. Never edit an expected value to make a test pass. */
type Json = Record<string, unknown>;
interface GoldenCase {
  id: string;
  fixture: Json;
  input: Json;
  expected: Json;
}
interface RollCase {
  id: string;
  input: Json;
  expected: Json;
  fixture_override?: Json;
}
const golden = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../../../seed/calc-golden-cases.json", import.meta.url)),
    "utf8",
  ),
) as { case_calculations: GoldenCase[]; roll_line_fixture: Json; roll_lines: RollCase[] };

const byId = (id: string): GoldenCase => {
  const c = golden.case_calculations.find((x) => x.id === id);
  if (!c) throw new Error(`missing golden case ${id}`);
  return c;
};

/** Compare only the fields the golden case lists; Decimals by value. */
function expectFields(actual: Json, expected: Json): void {
  for (const [k, v] of Object.entries(expected)) {
    if (k === "flags" || k === "blocked") continue;
    const a = actual[k];
    if (typeof v === "number") {
      expect(a, k).toBeDefined();
      expect(new Decimal(a as Decimal.Value).toString(), k).toBe(new Decimal(v).toString());
    } else {
      expect(a, k).toEqual(v);
    }
  }
}

function expectResult<T>(r: CalcResult<T>, expected: Json, outputs?: Json): void {
  if (typeof expected.blocked === "string") {
    expect(r.status).toBe("BLOCKED");
    if (r.status === "BLOCKED") expect(r.blocked).toBe(expected.blocked);
  } else {
    expect(r.status, r.status === "BLOCKED" ? r.blocked : "").toBe("OK");
  }
  if (Array.isArray(expected.flags)) {
    for (const f of expected.flags) expect(r.flags).toContain(f);
  }
  expectFields(outputs ?? (r.outputs as Json), expected);
  // lineage: every step names its formula; every OK result records the revisions it used
  for (const s of r.steps) expect(s.formula.length).toBeGreaterThan(0);
}

describe("golden case calculations (GC-*)", () => {
  it.each(["GC-01", "GC-06", "GC-07", "GC-11"])("%s service pension", (id) => {
    const c = byId(id);
    const r = calculateServicePension(
      {
        category: c.input.category as string,
        qualifying_service_years: c.input.qualifying_service_years as number,
        pensionable_pay: c.input.pensionable_pay as number,
      },
      RuleSet.fromValues(c.fixture),
    );
    expectResult(r, c.expected);
    expect(r.rule_revision_ids).toEqual(["fixture"]);
  });

  it.each(["GC-02", "GC-08"])("%s retirement gratuity", (id) => {
    const c = byId(id);
    // Fixtures predate gratuity_emoluments_basis; supply BASIC (the baseline value) explicitly.
    const rules = RuleSet.fromValues({ gratuity_emoluments_basis: "BASIC", ...c.fixture });
    const r = calculateRetirementGratuity(
      {
        pensionable_pay: c.input.pensionable_pay as number,
        half_year_units: c.input.half_year_units as number,
      },
      rules,
    );
    expectResult(r, c.expected);
  });

  it.each(["GC-03", "GC-09", "GC-10"])("%s commutation", (id) => {
    const c = byId(id);
    const r = calculateCommutation(
      {
        basic_pension: c.input.basic_pension as number,
        requested_pct: c.input.requested_pct as number,
        age_next_birthday: c.input.age_next_birthday as number,
      },
      // commutation_age_basis predates the fixtures; the baseline value is AGE_NEXT_BIRTHDAY
      RuleSet.fromValues({ commutation_age_basis: "AGE_NEXT_BIRTHDAY", ...c.fixture }),
    );
    expectResult(r, c.expected);
  });

  it.each(["GC-04", "GC-14", "GC-15"])("%s family pension", (id) => {
    const c = byId(id);
    const input = {
      last_pay: c.input.last_pay as number,
      date_of_death: c.input.date_of_death as string,
      employee_dob: c.input.employee_dob as string,
      // GC-04 is a death in service (title) and predates the death_type input
      death_type: (c.input.death_type as DeathType | undefined) ?? "IN_SERVICE",
    };
    const sp = c.input.service_pension_admissible as number | undefined;
    const r = calculateFamilyPension(
      sp === undefined ? input : { ...input, service_pension_admissible: sp },
      RuleSet.fromValues(c.fixture),
    );
    expectResult(r, c.expected);
  });

  it("GC-05 QS below minimum blocks on the unconfigured service gratuity rule", () => {
    const c = byId("GC-05");
    const r = calculateCase(
      {
        category: c.input.category as string,
        qualifying_service_years: c.input.qualifying_service_years as number,
        pensionable_pay: c.input.pensionable_pay as number,
      },
      RuleSet.fromValues(c.fixture),
    );
    expectResult(r, c.expected, (r.outputs.pension ?? {}) as Json);
  });

  it("GC-12 ten-month average pay", () => {
    const c = byId("GC-12");
    const r = calculateAveragePay(
      c.input.monthly_pay as number[],
      RuleSet.fromValues({ avg_pay_months: 10, ...c.fixture }),
    );
    expectResult(r, c.expected);
  });

  it("GC-13 revision boundary selects exactly one revision; overlap is an error", () => {
    const c = byId("GC-13");
    const revisions = c.fixture.revisions as RuleRevision[];
    const r = resolveRevision(revisions, "minimum_pension", c.input.event_date as string);
    expect(r?.id).toBe(c.expected.selected_revision);
    expect(resolveRevision(revisions, "minimum_pension", "2025-12-31")?.id).toBe("R1");
    const overlapping = [...revisions, { ...revisions[1]!, id: "R3" }];
    expect(() => resolveRevision(overlapping, "minimum_pension", "2026-01-01")).toThrow(
      "RULE_REVISION_OVERLAP:minimum_pension",
    );
  });
});

describe("golden roll lines (RL-*)", () => {
  const f = golden.roll_line_fixture;
  const rollRules = RuleSet.fromValues({
    dr_rate: f.dr_rate,
    additional_pension_slabs: f.additional_slabs,
    rounding_rule: f.rounding_rule,
    dr_base: f.dr_base,
    additional_pension_effective_rule: "FROM_FIRST_OF_MONTH_OF_BIRTHDAY",
  });

  it.each(golden.roll_lines.filter((r) => r.id !== "RL-08").map((r) => [r.id, r] as const))(
    "%s",
    (_id, rl) => {
      const i = rl.input;
      const input = {
        full_basic: i.full_basic as number,
        cvp: i.cvp as number[],
        ...(i.age !== undefined ? { age: i.age as number } : {}),
        ...(i.dob !== undefined
          ? { date_of_birth: i.dob as string, month: i.month as string }
          : {}),
        ...(i.pension_arrear !== undefined ? { pension_arrears: i.pension_arrear as number } : {}),
        ...(i.commutation_paid !== undefined
          ? { commutation_lump_sum: i.commutation_paid as number }
          : {}),
        ...(i.gratuity_paid !== undefined ? { gratuity_lump_sum: i.gratuity_paid as number } : {}),
        ...(i.recoveries !== undefined ? { recoveries: i.recoveries as number[] } : {}),
        ...(i.income_tax !== undefined ? { income_tax: i.income_tax as number } : {}),
      };
      expectResult(calculateRollLine(input, rollRules), rl.expected);
    },
  );

  it("RL-08 DR retro arrears 58% → 60%", () => {
    const rl = golden.roll_lines.find((r) => r.id === "RL-08")!;
    const hist = (rl.fixture_override!.dr_history as { rate: number; from: string }[]).map(
      (h, idx, all) => ({
        id: `DR-${idx}`,
        rule_key: "dr_rate",
        value: h.rate,
        effective_from: h.from,
        effective_to: null as string | null,
        next: all[idx + 1]?.from,
      }),
    );
    // close each revision the day before the next one starts
    const revisions: RuleRevision[] = hist.map(({ next, ...r }) => ({
      ...r,
      effective_to: next ? formatDate(addDays(parseDate(next), -1)) : null,
    }));
    const base = rl.input.full_basic as number;
    const oldRate = new Decimal(hist[0]!.value);
    const paid = (rl.input.paid_months_at_old_rate as string[]).map((m) => ({
      month: m,
      base,
      dr_paid: oldRate.times(base).toDecimalPlaces(0, Decimal.ROUND_HALF_UP),
    }));
    const rules = RuleSet.fromValues({ rounding_rule: f.rounding_rule });
    const arrears = calculateDrArrears(paid, revisions, rules);
    expectResult(arrears, { da_arrear: rl.expected.da_arrear });

    const month = rl.fixture_override!.gr_applied_in_month as string;
    const current = RuleSet.fromRevisions(
      [
        ...revisions,
        ...[
          {
            id: "S1",
            rule_key: "additional_pension_slabs",
            value: f.additional_slabs,
            effective_from: "1982-01-01",
          },
          {
            id: "S2",
            rule_key: "rounding_rule",
            value: f.rounding_rule,
            effective_from: "1982-01-01",
          },
          { id: "S3", rule_key: "dr_base", value: f.dr_base, effective_from: "1982-01-01" },
        ],
      ],
      { eventDate: `${month}-01` },
    );
    const line = calculateRollLine(
      {
        full_basic: base,
        cvp: [0],
        age: rl.input.age as number,
        da_arrears: arrears.outputs.da_arrear as Decimal,
      },
      current,
    );
    expectResult(line, { dr: rl.expected.dr });
    expect(line.rule_revision_ids).toContain("DR-1");
  });
});
