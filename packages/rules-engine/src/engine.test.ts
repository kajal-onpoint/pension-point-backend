import { describe, expect, it } from "vitest";
import {
  CalcBlockedError,
  Decimal,
  RuleSet,
  addMonths,
  addYears,
  ageOn,
  assertOption,
  calculateAveragePay,
  calculateCase,
  calculateCommutation,
  calculateDeathGratuity,
  calculateFamilyPension,
  calculateNetGratuity,
  calculatePensionablePay,
  calculateQualifyingService,
  calculateRetirementGratuity,
  calculateRollLine,
  calculateServiceGratuity,
  calculateServicePension,
  calculateSuperannuationDate,
  formatMonth,
  parseDate,
  parseMonth,
  resolveRevision,
  run,
  toAmount,
  toDecimal,
  ymdBetween,
  type CalcResult,
  type RuleRevision,
} from "./index.js";

const blockedCode = <T>(r: CalcResult<T>): string | undefined =>
  r.status === "BLOCKED" ? r.blocked : undefined;
const ok = <T>(r: CalcResult<T>): T => {
  if (r.status !== "OK") throw new Error(`blocked: ${r.blocked}`);
  return r.outputs;
};
const thrown = (fn: () => unknown): string => {
  try {
    fn();
  } catch (e) {
    if (e instanceof CalcBlockedError) return e.code;
    throw e;
  }
  return "NO_ERROR";
};

const BASE = {
  rounding_rule: "HALF_UP_RUPEE_PER_COMPONENT",
  pension_rate: 0.5,
  full_pension_service_years: 20,
  minimum_qualifying_service_years: 10,
  minimum_pension: 7500,
  compassionate_max_fraction: 0.6667,
  gratuity_rate_per_half_year: 0.25,
  gratuity_max_half_years: 66,
  gratuity_multiplier_cap: 16.5,
  gratuity_ceiling: 1400000,
  gratuity_emoluments_basis: "BASIC",
  service_gratuity_rule: "HALF_MONTH_EMOLUMENTS_PER_HALF_YEAR",
  commutation_max_pct: 0.4,
  commutation_months_multiplier: 12,
  commutation_age_basis: "AGE_NEXT_BIRTHDAY",
  commutation_restoration_years: 15,
  commutation_reduction_start_rule: "EARLIER_OF_3_MONTHS_FROM_ORDER_OR_PAYMENT_DATE",
  commutation_factor_table: [
    { age: 59, factor: 8.371 },
    { age: 61, factor: 8.194 },
  ],
  fp_enhanced_rate: 0.5,
  fp_ordinary_rate: 0.3,
  fp_enhanced_years: 7,
  fp_enhanced_until_age: 65,
  fp_enhanced_cap_to_service_pension: true,
  minimum_family_pension: 7500,
  avg_pay_months: 10,
  pensionable_pay_basis: "MAX_OF_BOTH",
  superannuation_age_years: { default: 58, by_group: { D: 60 } },
  superannuation_date_rule: "END_OF_MONTH",
  birthday_on_first_rule: "PREVIOUS_MONTH_END",
  service_end_inclusive: true,
  qs_fraction_rule: "THREE_MONTHS_OR_MORE_AS_HALF_YEAR",
  break_types: [
    { code: "EOL_NO_MC", qualifying: false },
    { code: "EOL_MC", qualifying: true },
  ],
  death_gratuity_slabs: [
    { qs_from_years: 0, qs_to_years: 1, multiple_of_emoluments: 2 },
    { qs_from_years: 1, qs_to_years: 5, multiple_of_emoluments: 6 },
    { qs_from_years: 5, qs_to_years: 20, multiple_of_emoluments: 12 },
    { qs_from_years: 20, qs_to_years: null, per_half_year: 0.5, max_multiple: 33 },
  ],
  dr_rate: 0.6,
  dr_base: "FULL_BASIC_PLUS_ADDITIONAL",
  additional_pension_effective_rule: "FROM_FIRST_OF_MONTH_OF_BIRTHDAY",
  additional_pension_slabs: [
    { from_age: 80, to_age: 85, pct: 0.2 },
    { from_age: 100, to_age: null, pct: 1 },
  ],
  part_month_rule: "PRO_RATA_CALENDAR_DAYS",
  max_recovery_pct_of_pension: null,
};
const rs = (over: Record<string, unknown> = {}) => RuleSet.fromValues({ ...BASE, ...over });

describe("dates", () => {
  it("validates dates and months", () => {
    expect(thrown(() => parseDate("2026-02-30"))).toBe("INVALID_INPUT:date");
    expect(thrown(() => parseDate("30/01/2026", "dob"))).toBe("INVALID_INPUT:dob");
    expect(thrown(() => parseMonth("2026-13"))).toBe("INVALID_INPUT:month");
    expect(thrown(() => parseMonth("2026"))).toBe("INVALID_INPUT:month");
    expect(formatMonth(parseMonth("2026-03"))).toBe("2026-03");
  });
  it("handles leap days only with a configured rule", () => {
    const feb29 = parseDate("2024-02-29");
    expect(thrown(() => addYears(feb29, 1))).toBe("RULE_NOT_CONFIGURED:leap_day_birthday_rule");
    expect(addYears(feb29, 1, "FEB_28")).toEqual({ y: 2025, m: 2, d: 28 });
    expect(addYears(feb29, 1, "MAR_1")).toEqual({ y: 2025, m: 3, d: 1 });
    expect(addYears(feb29, 4)).toEqual({ y: 2028, m: 2, d: 29 });
    expect(addMonths(parseDate("2026-01-31"), 1)).toEqual({ y: 2026, m: 2, d: 28 });
    expect(addMonths(parseDate("2026-01-15"), -2)).toEqual({ y: 2025, m: 11, d: 15 });
    expect(addYears(parseDate("1900-03-01"), 100)).toEqual({ y: 2000, m: 3, d: 1 });
  });
  it("computes ages and Y-M-D differences", () => {
    expect(ageOn(parseDate("1946-12-20"), parseDate("2026-12-19"))).toBe(79);
    expect(ageOn(parseDate("1946-12-20"), parseDate("2026-12-20"))).toBe(80);
    expect(ageOn(parseDate("2030-01-01"), parseDate("2026-01-01"))).toBe(0);
    expect(ymdBetween(parseDate("2020-01-31"), parseDate("2020-03-01"))).toEqual({
      years: 0,
      months: 1,
      days: 1,
    });
    expect(ymdBetween(parseDate("2020-11-15"), parseDate("2021-01-10"))).toEqual({
      years: 0,
      months: 1,
      days: 26,
    });
    expect(thrown(() => ymdBetween(parseDate("2021-01-01"), parseDate("2020-01-01")))).toBe(
      "INVALID_INPUT:date_range",
    );
  });
});

describe("rule resolution", () => {
  const revs: RuleRevision[] = [
    {
      id: "ALL",
      rule_key: "pension_rate",
      category: null,
      value: 0.5,
      effective_from: "1982-01-01",
    },
    {
      id: "INV",
      rule_key: "pension_rate",
      category: "INVALID",
      value: 0.6,
      effective_from: "2020-01-01",
      effective_to: null,
    },
    { id: "NULL", rule_key: "gratuity_ceiling", value: null, effective_from: "1982-01-01" },
  ];
  it("prefers the category-specific revision", () => {
    expect(resolveRevision(revs, "pension_rate", "2026-01-01", "INVALID")?.id).toBe("INV");
    expect(resolveRevision(revs, "pension_rate", "2019-12-31", "INVALID")?.id).toBe("ALL");
    expect(resolveRevision(revs, "pension_rate", "2026-01-01", "SUPERANNUATION")?.id).toBe("ALL");
    expect(resolveRevision(revs, "pension_rate", "1981-12-31")).toBeUndefined();
  });
  it("blocks on absent, null, malformed and unknown values", () => {
    const set = RuleSet.fromRevisions(revs, { eventDate: "2026-01-01", category: "INVALID" });
    expect(set.decimal("pension_rate").ref.revision_id).toBe("INV");
    expect(thrown(() => set.param("missing"))).toBe("RULE_NOT_CONFIGURED:missing");
    expect(thrown(() => set.param("gratuity_ceiling"))).toBe(
      "RULE_NOT_CONFIGURED:gratuity_ceiling",
    );
    expect(set.optional("missing")).toBeUndefined();
    expect(thrown(() => set.optional("gratuity_ceiling"))).toBe(
      "RULE_NOT_CONFIGURED:gratuity_ceiling",
    );
    expect(set.configured("gratuity_ceiling")).toBeUndefined();
    expect(thrown(() => RuleSet.fromRevisions(revs, { eventDate: "26-01-01" }))).toBe(
      "INVALID_INPUT:event_date",
    );
    expect(thrown(() => assertOption("rounding_rule", "HALF_EVEN"))).toBe(
      "UNKNOWN_OPTION:rounding_rule:HALF_EVEN",
    );
    expect(thrown(() => toDecimal("abc", "k"))).toBe("INVALID_RULE_VALUE:k");
    expect(thrown(() => toDecimal({}, "k"))).toBe("INVALID_RULE_VALUE:k");
    expect(toDecimal("0.25", "k").toString()).toBe("0.25");
    expect(toDecimal(new Decimal(2), "k").toString()).toBe("2");
    expect(thrown(() => toAmount(Number.NaN, "x"))).toBe("INVALID_INPUT:x");
    expect(thrown(() => toAmount("1,000", "x"))).toBe("INVALID_INPUT:x");
    expect(thrown(() => toAmount(undefined, "x"))).toBe("INVALID_INPUT:x");
    expect(thrown(() => rs({ leap_day_birthday_rule: "FEB_30" }).leapRule())).toBe(
      "UNKNOWN_OPTION:leap_day_birthday_rule:FEB_30",
    );
  });
  it("run() rethrows programming errors", () => {
    expect(() =>
      run(() => {
        throw new TypeError("bug");
      }),
    ).toThrow("bug");
  });
});

describe("service and pay", () => {
  it("superannuation date by group and the born-on-the-1st rule", () => {
    expect(
      ok(calculateSuperannuationDate({ date_of_birth: "1968-05-15" }, rs())).superannuation_date,
    ).toBe("2026-05-31");
    expect(
      ok(calculateSuperannuationDate({ date_of_birth: "1966-05-15", group: "D" }, rs()))
        .superannuation_date,
    ).toBe("2026-05-31");
    expect(
      ok(calculateSuperannuationDate({ date_of_birth: "1968-06-01" }, rs())).superannuation_date,
    ).toBe("2026-05-31");
    expect(
      ok(
        calculateSuperannuationDate(
          { date_of_birth: "1968-06-01" },
          rs({ birthday_on_first_rule: "SAME_MONTH_END" }),
        ),
      ).superannuation_date,
    ).toBe("2026-06-30");
    expect(
      ok(
        calculateSuperannuationDate(
          { date_of_birth: "1968-06-01" },
          rs({ superannuation_age_years: 60 }),
        ),
      ).superannuation_age,
    ).toBe(60);
    expect(
      blockedCode(
        calculateSuperannuationDate(
          { date_of_birth: "1968-06-01" },
          rs({ superannuation_age_years: "x" }),
        ),
      ),
    ).toBe("INVALID_RULE_VALUE:superannuation_age_years");
  });

  it("qualifying service with breaks and the fraction rule", () => {
    const qs = ok(
      calculateQualifyingService(
        {
          date_of_joining: "2000-01-01",
          date_of_retirement: "2025-04-30",
          breaks: [
            { from: "2010-01-01", to: "2010-01-31", type: "EOL_NO_MC" },
            { from: "2012-01-01", to: "2012-06-30", type: "EOL_MC" },
          ],
          added_service: { years: 0, months: 0, days: 0 },
        },
        rs(),
      ),
    );
    expect(qs.gross_service).toEqual({ years: 25, months: 4, days: 0 });
    expect(qs.qualifying_service).toEqual({ years: 25, months: 3, days: 0 });
    expect(qs.half_year_units).toBe(51); // 50 + remainder of 3 months
    expect(qs.qualifying_service_years).toBe("25.5");
    const strict = ok(
      calculateQualifyingService(
        {
          date_of_joining: "2000-01-01",
          date_of_retirement: "2025-04-30",
          breaks: [{ from: "2010-01-01", to: "2010-01-31", type: "EOL_NO_MC" }],
        },
        rs({ qs_fraction_rule: "COMPLETED_HALF_YEARS_ONLY", service_end_inclusive: false }),
      ),
    );
    expect(strict.half_year_units).toBe(50);
    expect(
      blockedCode(
        calculateQualifyingService(
          { date_of_joining: "2000-01-01", date_of_retirement: "2000-03-10" },
          rs({ qs_fraction_rule: null }),
        ),
      ),
    ).toBe("RULE_NOT_CONFIGURED:qs_fraction_rule");
    expect(
      blockedCode(
        calculateQualifyingService(
          {
            date_of_joining: "2000-01-01",
            date_of_retirement: "2001-01-01",
            breaks: [{ from: "2000-02-01", to: "2000-02-02", type: "XYZ" }],
          },
          rs(),
        ),
      ),
    ).toBe("UNKNOWN_BREAK_TYPE:XYZ");
    expect(
      blockedCode(
        calculateQualifyingService(
          {
            date_of_joining: "2000-01-01",
            date_of_retirement: "2001-01-01",
            breaks: [{ from: "1999-02-01", to: "2000-02-02", type: "EOL_MC" }],
          },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:breaks[0]");
    expect(
      blockedCode(
        calculateQualifyingService(
          { date_of_joining: "2000-01-01", date_of_retirement: "1999-01-01" },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:date_of_retirement");
    expect(
      blockedCode(
        calculateQualifyingService(
          {
            date_of_joining: "2000-01-01",
            date_of_retirement: "2001-01-01",
            breaks: [{ from: "2000-02-01", to: "2000-02-02", type: "EOL_MC" }],
          },
          rs({ break_types: {} }),
        ),
      ),
    ).toBe("INVALID_RULE_VALUE:break_types");
    expect(
      blockedCode(
        calculateQualifyingService(
          { date_of_joining: "2000-01-01", date_of_retirement: "2001-01-01" },
          rs({ service_end_inclusive: "yes" }),
        ),
      ),
    ).toBe("INVALID_RULE_VALUE:service_end_inclusive");
  });

  it("pensionable pay per basis", () => {
    const months = [10, 10, 10, 10, 10, 10, 10, 10, 10, 20].map((x) => x * 1000);
    expect(
      ok(
        calculatePensionablePay({ last_pay: 20000, monthly_pay: months }, rs()),
      ).pensionable_pay.toString(),
    ).toBe("20000");
    expect(
      ok(
        calculatePensionablePay({ monthly_pay: months }, rs({ pensionable_pay_basis: "AVG_10" })),
      ).pensionable_pay.toString(),
    ).toBe("11000");
    expect(
      ok(
        calculatePensionablePay({ last_pay: 20000 }, rs({ pensionable_pay_basis: "LAST_PAY" })),
      ).pensionable_pay.toString(),
    ).toBe("20000");
    expect(blockedCode(calculatePensionablePay({ last_pay: 20000 }, rs()))).toBe(
      "INVALID_INPUT:monthly_pay",
    );
    expect(
      blockedCode(calculatePensionablePay({ last_pay: 1 }, rs({ pensionable_pay_basis: null }))),
    ).toBe("RULE_NOT_CONFIGURED:pensionable_pay_basis");
    expect(blockedCode(calculateAveragePay([1, 2], rs()))).toBe("INVALID_INPUT:monthly_pay");
    expect(blockedCode(calculateAveragePay([1, 2], rs({ avg_pay_months: 1.5 })))).toBe(
      "INVALID_RULE_VALUE:avg_pay_months",
    );
  });
});

describe("service pension", () => {
  it("compassionate allowance within and above the cap", () => {
    const input = {
      category: "COMPASSIONATE",
      qualifying_service_years: 20,
      pensionable_pay: 30000,
    };
    // invalid pension 15,000 → cap 0.6667 × 15,000 = 10,000.5 → 10,001
    expect(
      ok(
        calculateServicePension({ ...input, sanctioned_amount: 10000 }, rs()),
      ).basic_pension.toString(),
    ).toBe("10000");
    expect(blockedCode(calculateServicePension({ ...input, sanctioned_amount: 10002 }, rs()))).toBe(
      "COMPASSIONATE_ABOVE_CAP",
    );
  });
  it("rejects bad input", () => {
    expect(
      blockedCode(
        calculateServicePension(
          { category: "FAMILY", qualifying_service_years: 20, pensionable_pay: 1 },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:category");
    expect(
      blockedCode(
        calculateServicePension(
          { category: "INVALID", qualifying_service_years: -1, pensionable_pay: 1 },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:qualifying_service_years");
    expect(
      blockedCode(
        calculateServicePension(
          { category: "INVALID", qualifying_service_years: 1, pensionable_pay: -1 },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:pensionable_pay");
  });
  it("records lineage with formula and revision ids", () => {
    const r = calculateServicePension(
      { category: "RETIRING", qualifying_service_years: "17.5", pensionable_pay: 41234 },
      rs(),
    );
    const o = ok(r);
    // 41,234 × 0.5 × 17.5 / 20 = 18,039.875 → 18,040
    expect(o.basic_pension.toString()).toBe("18040");
    const step = r.steps.find((s) => s.id === "formula_pension");
    expect(step?.inputs.unrounded).toBe("18039.875");
    expect(step?.params.map((p) => p.key)).toEqual([
      "pension_rate",
      "full_pension_service_years",
      "rounding_rule",
    ]);
  });
});

describe("family pension", () => {
  const base = {
    last_pay: 20000,
    date_of_death: "2026-06-15",
    employee_dob: "1970-03-10",
    death_type: "IN_SERVICE" as const,
  };
  it("applies the minimum family pension and needs the admissible pension for the cap", () => {
    const o = ok(calculateFamilyPension({ ...base, service_pension_admissible: 10000 }, rs()));
    expect(o.ordinary_fp.toString()).toBe("7500"); // 6,000 floored
    expect(o.enhanced_fp.toString()).toBe("10000");
    const uncapped = ok(calculateFamilyPension(base, rs()));
    expect(uncapped.enhanced_fp.toString()).toBe("10000");
    expect(uncapped.ordinary_fp.toString()).toBe("7500");
    expect(
      blockedCode(
        calculateFamilyPension(
          base,
          rs({ fp_enhanced_cap_to_service_pension: false, minimum_family_pension: null }),
        ),
      ),
    ).toBe("RULE_NOT_CONFIGURED:minimum_family_pension");
  });
  it("floors a low enhanced rate too", () => {
    const o = ok(
      calculateFamilyPension(
        { ...base, last_pay: 12000 },
        rs({ fp_enhanced_cap_to_service_pension: false }),
      ),
    );
    expect(o.enhanced_fp.toString()).toBe("7500");
  });
  it("validates inputs and rule values", () => {
    const noCap = rs({ fp_enhanced_cap_to_service_pension: false });
    expect(
      blockedCode(calculateFamilyPension({ ...base, death_type: "OTHER" as never }, noCap)),
    ).toBe("INVALID_INPUT:death_type");
    expect(
      blockedCode(calculateFamilyPension({ ...base, date_of_death: "1960-01-01" }, noCap)),
    ).toBe("INVALID_INPUT:date_of_death");
    expect(
      blockedCode(calculateFamilyPension(base, rs({ fp_enhanced_cap_to_service_pension: "no" }))),
    ).toBe("INVALID_RULE_VALUE:fp_enhanced_cap_to_service_pension");
    expect(
      blockedCode(
        calculateFamilyPension(
          base,
          rs({ fp_enhanced_cap_to_service_pension: false, fp_enhanced_years: 7.5 }),
        ),
      ),
    ).toBe("INVALID_RULE_VALUE:fp_enhanced_years");
    expect(
      blockedCode(
        calculateFamilyPension(
          base,
          rs({
            fp_enhanced_cap_to_service_pension: false,
            fp_enhanced_years_death_in_service: null,
          }),
        ),
      ),
    ).toBe("RULE_NOT_CONFIGURED:fp_enhanced_years_death_in_service");
  });
  it("death after retirement ignores the death-in-service key", () => {
    const o = ok(
      calculateFamilyPension(
        { ...base, death_type: "AFTER_RETIREMENT" },
        rs({ fp_enhanced_cap_to_service_pension: false, fp_enhanced_years_death_in_service: 10 }),
      ),
    );
    expect(o.enhanced_until).toBe("2033-06-15");
  });
});

describe("gratuity", () => {
  it("multiplier cap binds when units exceed 66 and pay is low", () => {
    // 30,000 × 0.25 × 66 = 4,95,000 = 16.5 × 30,000 → equal, not capped
    const eq = ok(
      calculateRetirementGratuity({ pensionable_pay: 30000, half_year_units: 70 }, rs()),
    );
    expect(eq.capped_by).toBe("NONE");
    const r = ok(
      calculateRetirementGratuity(
        { pensionable_pay: 30000, half_year_units: 70 },
        rs({ gratuity_max_half_years: 70 }),
      ),
    );
    expect(r.capped_by).toBe("MULTIPLIER");
    expect(r.gratuity.toString()).toBe("495000");
  });
  it("BASIC_PLUS_DA basis", () => {
    const rules = rs({ gratuity_emoluments_basis: "BASIC_PLUS_DA" });
    expect(
      ok(
        calculateRetirementGratuity(
          { pensionable_pay: 30000, dearness_allowance: 10000, half_year_units: 40 },
          rules,
        ),
      ).gratuity.toString(),
    ).toBe("400000");
    expect(
      blockedCode(
        calculateRetirementGratuity({ pensionable_pay: 30000, half_year_units: 40 }, rules),
      ),
    ).toBe("INVALID_INPUT:dearness_allowance");
  });
  it("service gratuity and ceiling", () => {
    expect(
      ok(
        calculateServiceGratuity({ pensionable_pay: 30000, half_year_units: 15 }, rs()),
      ).gratuity.toString(),
    ).toBe("225000");
    const c = ok(
      calculateServiceGratuity(
        { pensionable_pay: 30000, half_year_units: 15 },
        rs({ gratuity_ceiling: 100000 }),
      ),
    );
    expect(c.capped_by).toBe("CEILING");
    expect(
      blockedCode(calculateServiceGratuity({ pensionable_pay: 30000, half_year_units: 1.5 }, rs())),
    ).toBe("INVALID_INPUT:half_year_units");
  });
  it("death gratuity slabs", () => {
    const g = (u: number, over = {}) =>
      calculateDeathGratuity({ pensionable_pay: 10000, half_year_units: u }, rs(over));
    expect(ok(g(1)).gratuity.toString()).toBe("20000");
    expect(ok(g(4)).gratuity.toString()).toBe("60000");
    expect(ok(g(30)).gratuity.toString()).toBe("120000");
    expect(ok(g(50)).gratuity.toString()).toBe("250000");
    expect(ok(g(80)).gratuity.toString()).toBe("330000");
    expect(blockedCode(g(4, { death_gratuity_slabs: [] }))).toBe(
      "INVALID_RULE_VALUE:death_gratuity_slabs",
    );
    expect(
      blockedCode(
        g(4, {
          death_gratuity_slabs: [
            { qs_from_years: 10, qs_to_years: null, multiple_of_emoluments: 2 },
          ],
        }),
      ),
    ).toBe("RULE_NOT_CONFIGURED:death_gratuity_slabs");
    expect(
      blockedCode(g(4, { death_gratuity_slabs: [{ qs_from_years: 0, qs_to_years: null }] })),
    ).toBe("INVALID_RULE_VALUE:death_gratuity_slabs");
  });
  it("net gratuity", () => {
    const o = ok(
      calculateNetGratuity({
        gratuity: 600000,
        provisional_gratuity_paid: 100000,
        recoveries_from_gratuity: [5000, 2500],
        withheld_gratuity: 50000,
      }),
    );
    expect(o.net_gratuity.toString()).toBe("442500");
    expect(ok(calculateNetGratuity({ gratuity: 1000 })).net_gratuity.toString()).toBe("1000");
    expect(blockedCode(calculateNetGratuity({ gratuity: 1000, withheld_gratuity: 2000 }))).toBe(
      "NET_GRATUITY_NEGATIVE",
    );
  });
});

describe("commutation", () => {
  it("age from DOB, earlier-of reduction start and restoration", () => {
    const r = ok(
      calculateCommutation(
        {
          basic_pension: 25000,
          requested_pct: 0.4,
          date_of_birth: "1966-05-15",
          reference_date: "2026-05-31",
          order_date: "2026-06-10",
          payment_date: "2026-08-20",
        },
        rs(),
      ),
    );
    expect(r.age_next_birthday).toBe(61);
    expect(r.lump_sum.toString()).toBe("983280"); // 10,000 × 12 × 8.194
    expect(r.reduction_from).toBe("2026-08-20"); // payment before 3 months from order (10 Sep)
    expect(r.restoration_date).toBe("2041-08-20");
    const later = ok(
      calculateCommutation(
        {
          basic_pension: 25000,
          requested_pct: 0.4,
          age_next_birthday: 59,
          order_date: "2026-06-10",
          payment_date: "2026-12-01",
        },
        rs(),
      ),
    );
    expect(later.reduction_from).toBe("2026-09-10");
  });
  it("blocks on bad input and table shapes", () => {
    const c = (inp: Record<string, unknown>, over = {}) =>
      calculateCommutation(
        { basic_pension: 25000, requested_pct: 0.4, age_next_birthday: 59, ...inp },
        rs(over),
      );
    expect(blockedCode(c({ requested_pct: 0 }))).toBe("INVALID_INPUT:requested_pct");
    expect(blockedCode(c({ age_next_birthday: 0 }))).toBe("INVALID_INPUT:age_next_birthday");
    expect(blockedCode(c({ age_next_birthday: undefined }))).toBe(
      "INVALID_INPUT:age_next_birthday",
    );
    expect(blockedCode(c({ payment_date: "2026-08-01" }))).toBe("INVALID_INPUT:order_date");
    expect(blockedCode(c({}, { commutation_factor_table: 9 }))).toBe(
      "INVALID_RULE_VALUE:commutation_factor_table",
    );
    expect(blockedCode(c({}, { commutation_factor_table: [{ age: 60, factor: 8 }] }))).toBe(
      "COMMUTATION_FACTOR_MISSING:59",
    );
    expect(
      blockedCode(
        c(
          { payment_date: "2026-08-01" },
          {
            commutation_reduction_start_rule: "FROM_MONTH_AFTER_PAYMENT",
            commutation_restoration_years: 15.5,
          },
        ),
      ),
    ).toBe("INVALID_RULE_VALUE:commutation_restoration_years");
  });
});

describe("roll line", () => {
  it("CVP windows: not yet deducted, deducted, restored", () => {
    const cvp = [{ amount: 5000, deduct_from: "2026-09-01", restored_from: "2041-08-20" }];
    const line = (month: string) =>
      ok(calculateRollLine({ month, full_basic: 25000, age: 60, cvp }, rs())).cvp_total.toString();
    expect(line("2026-08")).toBe("0");
    expect(line("2026-09")).toBe("5000");
    expect(line("2041-08")).toBe("5000");
    expect(line("2041-09")).toBe("0");
    expect(blockedCode(calculateRollLine({ full_basic: 25000, age: 60, cvp }, rs()))).toBe(
      "INVALID_INPUT:month",
    );
    expect(
      ok(
        calculateRollLine({ full_basic: 25000, age: 60, cvp: [{ amount: 100 }] }, rs()),
      ).cvp_total.toString(),
    ).toBe("100");
  });
  it("100+ slab and part month", () => {
    const o = ok(
      calculateRollLine(
        { month: "2026-06", full_basic: 10000, age: 101, payable_from: "2026-06-16" },
        rs(),
      ),
    );
    // full month: additional 10,000; DR 12,000 → half month each
    expect(o.full_basic.toString()).toBe("5000");
    expect(o.additional.toString()).toBe("5000");
    expect(o.dr.toString()).toBe("6000");
    expect(o.net.toString()).toBe("16000");
    expect(
      blockedCode(calculateRollLine({ full_basic: 1, age: 60, payable_to: "2026-06-10" }, rs())),
    ).toBe("INVALID_INPUT:month");
    expect(
      blockedCode(
        calculateRollLine(
          { month: "2026-06", full_basic: 1, age: 60, payable_to: "2026-07-10" },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:payable_from");
    expect(
      blockedCode(
        calculateRollLine(
          { month: "2026-06", full_basic: 1, age: 60, payable_to: "2026-06-10" },
          rs({ part_month_rule: null }),
        ),
      ),
    ).toBe("RULE_NOT_CONFIGURED:part_month_rule");
  });
  it("recovery cap flag and negative net", () => {
    const r = calculateRollLine(
      { full_basic: 10000, age: 60, recoveries: [9000], other_recovery: 9000 },
      rs({ max_recovery_pct_of_pension: 0.5 }),
    );
    expect(r.flags).toContain("RECOVERY_CAP_EXCEEDED");
    expect(r.flags).toContain("NET_NEGATIVE");
  });
  it("rejects bad input", () => {
    expect(blockedCode(calculateRollLine({ full_basic: -1, age: 60 }, rs()))).toBe(
      "INVALID_INPUT:full_basic",
    );
    expect(blockedCode(calculateRollLine({ full_basic: 1, age: 6.5 }, rs()))).toBe(
      "INVALID_INPUT:age",
    );
    expect(blockedCode(calculateRollLine({ full_basic: 1 }, rs()))).toBe("INVALID_INPUT:age");
    expect(
      blockedCode(
        calculateRollLine({ full_basic: 1, age: 60 }, rs({ additional_pension_slabs: {} })),
      ),
    ).toBe("INVALID_RULE_VALUE:additional_pension_slabs");
  });
});

describe("case orchestration", () => {
  it("gratuity-only case pays service gratuity", () => {
    const r = ok(
      calculateCase(
        {
          category: "SUPERANNUATION",
          qualifying_service_years: 8,
          half_year_units: 16,
          pensionable_pay: 30000,
        },
        rs(),
      ),
    );
    expect(r.pension?.eligible).toBe(false);
    expect(r.gratuity?.gratuity.toString()).toBe("240000");
  });
  it("deducts provisional gratuity, recoveries and withheld amounts from the gratuity", () => {
    const r = ok(
      calculateCase(
        {
          category: "SUPERANNUATION",
          qualifying_service_years: 8,
          half_year_units: 16,
          pensionable_pay: 30000,
          gratuity_deductions: {
            provisional_gratuity_paid: 100000,
            recoveries_from_gratuity: [15000],
            withheld_gratuity: 25000,
          },
        },
        rs(),
      ),
    );
    expect(r.gratuity?.gratuity.toString()).toBe("240000");
    expect(r.net_gratuity?.toString()).toBe("100000");
  });
  it("compassionate case and DA-based gratuity", () => {
    const r = ok(
      calculateCase(
        {
          category: "COMPASSIONATE",
          qualifying_service_years: 20,
          half_year_units: 40,
          pensionable_pay: 30000,
          sanctioned_amount: 9000,
          dearness_allowance: 1000,
        },
        rs({ gratuity_emoluments_basis: "BASIC_PLUS_DA" }),
      ),
    );
    expect(r.pension?.basic_pension.toString()).toBe("9000");
    expect(r.gratuity?.gratuity.toString()).toBe("310000");
  });
  it("family case: computes the admissible pension, or blocks when there is none", () => {
    const death = {
      date_of_death: "2026-06-15",
      employee_dob: "1970-03-10",
      death_type: "IN_SERVICE" as const,
    };
    const r = ok(
      calculateCase(
        {
          category: "FAMILY",
          qualifying_service_years: 12,
          half_year_units: 24,
          pensionable_pay: 40000,
          death,
        },
        rs(),
      ),
    );
    // admissible 40,000 × 0.5 × 12/20 = 12,000 caps enhanced 20,000
    expect(r.family_pension?.enhanced_fp.toString()).toBe("12000");
    expect(r.gratuity?.gratuity.toString()).toBe("480000");
    const lowQsInService = ok(
      calculateCase(
        {
          category: "FAMILY",
          qualifying_service_years: 8.5,
          half_year_units: 17,
          pensionable_pay: 29600,
          death: {
            date_of_death: "2016-05-06",
            employee_dob: "1978-06-10",
            death_type: "IN_SERVICE",
          },
        },
        rs(),
      ),
    );
    expect(lowQsInService.family_pension?.enhanced_fp.toString()).toBe("14800");
    expect(lowQsInService.family_pension?.ordinary_fp.toString()).toBe("8880");
    expect(lowQsInService.gratuity?.gratuity.toString()).toBe("355200");
    const after = ok(
      calculateCase(
        {
          category: "FAMILY",
          qualifying_service_years: 30,
          pensionable_pay: 40000,
          death: {
            ...death,
            death_type: "AFTER_RETIREMENT",
            service_pension_admissible: 20000,
            last_pay: 40000,
          },
        },
        rs(),
      ),
    );
    expect(after.gratuity).toBeUndefined();
    expect(after.family_pension?.enhanced_fp.toString()).toBe("20000");
    expect(
      blockedCode(
        calculateCase(
          { category: "FAMILY", qualifying_service_years: 30, pensionable_pay: 1 },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:death");
    expect(
      ok(
        calculateCase(
          {
            category: "FAMILY",
            qualifying_service_years: 30,
            pensionable_pay: 40000,
            death: { ...death, death_type: "AFTER_RETIREMENT" },
          },
          rs({ fp_enhanced_cap_to_service_pension: false }),
        ),
      ).family_pension?.enhanced_fp.toString(),
    ).toBe("20000");
  });
  it("needs half-year units for gratuity", () => {
    expect(
      blockedCode(
        calculateCase(
          { category: "SUPERANNUATION", qualifying_service_years: 20, pensionable_pay: 30000 },
          rs(),
        ),
      ),
    ).toBe("INVALID_INPUT:half_year_units");
  });
});
