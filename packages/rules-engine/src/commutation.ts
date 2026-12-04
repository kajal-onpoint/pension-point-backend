import { Decimal } from "decimal.js";
import { roundBy, run, type CalcResult } from "./calc.js";
import {
  addMonths,
  addYears,
  ageOn,
  compareYmd,
  formatDate,
  parseDate,
  type Ymd,
} from "./dates.js";
import { blocked } from "./errors.js";
import type { ParamRef, Trace } from "./lineage.js";
import { toAmount, toDecimal, type RuleSet } from "./rules.js";

export interface CommutationInput {
  basic_pension: Decimal.Value;
  requested_pct: Decimal.Value;
  /** give either the age directly, or date_of_birth + reference_date (retirement or commutation date) */
  age_next_birthday?: number;
  date_of_birth?: string;
  reference_date?: string;
  /** optional, for reduction start and restoration */
  order_date?: string;
  payment_date?: string;
}

export interface CommutationOutput {
  applied_pct: Decimal;
  age_next_birthday: number;
  factor: Decimal;
  commuted_portion: Decimal;
  lump_sum: Decimal;
  residual_pension: Decimal;
  reduction_from?: string;
  restoration_date?: string;
}

/**
 * Reads the factor for an age. The table may be a map {"59": 9.073} (golden fixtures) or seed
 * rows [{age, factor, suspect?}]. A row marked suspect (possible typo in the source GR) is
 * refused until it is confirmed.
 */
export function commutationFactor(ref: ParamRef, age: number): Decimal {
  const t = ref.value;
  let raw: unknown;
  if (Array.isArray(t)) {
    const row = t.find((r: unknown) => (r as { age?: unknown }).age === age) as
      { factor?: unknown; suspect?: unknown } | undefined;
    if (row?.suspect === true) return blocked(`COMMUTATION_FACTOR_UNCONFIRMED:${age}`);
    raw = row?.factor;
  } else if (t && typeof t === "object") {
    raw = (t as Record<string, unknown>)[String(age)];
  } else {
    return blocked(`INVALID_RULE_VALUE:${ref.key}`);
  }
  if (raw === undefined || raw === null) return blocked(`COMMUTATION_FACTOR_MISSING:${age}`);
  return toDecimal(raw, ref.key);
}

function ageNextBirthday(input: CommutationInput, rules: RuleSet, trace: Trace): number {
  const basis = rules.option("commutation_age_basis");
  if (input.age_next_birthday !== undefined) {
    if (!Number.isInteger(input.age_next_birthday) || input.age_next_birthday <= 0) {
      return blocked("INVALID_INPUT:age_next_birthday");
    }
    trace.step({
      id: "commutation_age",
      label: "Age on next birthday",
      formula: "as entered",
      params: [basis.ref],
      result: input.age_next_birthday,
    });
    return input.age_next_birthday;
  }
  if (!input.date_of_birth || !input.reference_date)
    return blocked("INVALID_INPUT:age_next_birthday");
  const dob = parseDate(input.date_of_birth, "date_of_birth");
  const ref = parseDate(input.reference_date, "reference_date");
  // AGE_NEXT_BIRTHDAY: completed age on the reference date + 1
  const age = ageOn(dob, ref, rules.leapRule()) + 1;
  trace.step({
    id: "commutation_age",
    label: "Age on next birthday",
    formula: "completed age on reference date + 1",
    inputs: { date_of_birth: input.date_of_birth, reference_date: input.reference_date },
    params: [basis.ref],
    result: age,
  });
  return age;
}

/** docs/02 §7. */
export function commutationStep(
  input: CommutationInput,
  rules: RuleSet,
  trace: Trace,
): CommutationOutput {
  const basic = toAmount(input.basic_pension, "basic_pension");
  const req = toAmount(input.requested_pct, "requested_pct");
  if (req.lte(0) || req.gt(1)) return blocked("INVALID_INPUT:requested_pct");
  const maxPct = rules.decimal("commutation_max_pct");
  const applied = Decimal.min(req, maxPct.value);
  if (req.gt(maxPct.value)) trace.flag("COMMUTATION_PCT_CAPPED");
  trace.step({
    id: "commutation_pct",
    label: "Commutation percentage applied",
    formula: "MIN(requested_pct, commutation_max_pct)",
    inputs: { requested_pct: req },
    params: [maxPct.ref],
    result: applied,
  });

  const age = ageNextBirthday(input, rules, trace);
  const table = rules.param("commutation_factor_table");
  const factor = commutationFactor(table, age);
  const months = rules.decimal("commutation_months_multiplier");

  const portion = roundBy(rules, basic.times(applied));
  trace.step({
    id: "commuted_portion",
    label: "Commuted portion of pension",
    formula: "basic_pension × applied_pct",
    inputs: { basic_pension: basic, applied_pct: applied },
    params: [portion.ref],
    result: portion.value,
  });
  const lump = roundBy(rules, portion.value.times(months.value).times(factor));
  trace.step({
    id: "commutation_lump_sum",
    label: "Commuted value (lump sum)",
    formula: "commuted_portion × commutation_months_multiplier × factor(age next birthday)",
    inputs: { commuted_portion: portion.value, age_next_birthday: age, factor },
    params: [months.ref, table, lump.ref],
    result: lump.value,
  });
  const residual = basic.minus(portion.value);
  trace.step({
    id: "residual_pension",
    label: "Reduced (residual) pension",
    formula: "basic_pension − commuted_portion",
    inputs: { basic_pension: basic, commuted_portion: portion.value },
    result: residual,
  });

  const out: CommutationOutput = {
    applied_pct: applied,
    age_next_birthday: age,
    factor,
    commuted_portion: portion.value,
    lump_sum: lump.value,
    residual_pension: residual,
  };

  if (input.payment_date !== undefined) {
    const pay = parseDate(input.payment_date, "payment_date");
    const startRule = rules.option("commutation_reduction_start_rule");
    let from: Ymd;
    const inputs: Record<string, string> = { payment_date: input.payment_date };
    if (startRule.value === "FROM_MONTH_AFTER_PAYMENT") {
      from = addMonths({ y: pay.y, m: pay.m, d: 1 }, 1);
    } else {
      if (input.order_date === undefined) return blocked("INVALID_INPUT:order_date");
      inputs.order_date = input.order_date;
      const threeMonths = addMonths(parseDate(input.order_date, "order_date"), 3);
      from = compareYmd(threeMonths, pay) <= 0 ? threeMonths : pay;
    }
    out.reduction_from = formatDate(from);
    trace.step({
      id: "commutation_reduction_from",
      label: "Reduced pension payable from",
      formula: startRule.value,
      inputs,
      params: [startRule.ref],
      result: out.reduction_from,
    });
    const years = rules.decimal("commutation_restoration_years");
    if (!years.value.isInteger())
      return blocked("INVALID_RULE_VALUE:commutation_restoration_years");
    out.restoration_date = formatDate(addYears(pay, years.value.toNumber(), rules.leapRule()));
    trace.step({
      id: "commutation_restoration",
      label: "Commuted portion restored from",
      formula: "payment_date + commutation_restoration_years",
      inputs: { payment_date: input.payment_date },
      params: [years.ref],
      result: out.restoration_date,
    });
  }
  return out;
}

export function calculateCommutation(
  input: CommutationInput,
  rules: RuleSet,
): CalcResult<CommutationOutput> {
  return run((t) => commutationStep(input, rules, t));
}
