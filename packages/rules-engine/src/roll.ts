import { Decimal } from "decimal.js";
import { roundBy, run, type CalcResult } from "./calc.js";
import {
  ageOn,
  compareYmd,
  daysInMonth,
  endOfMonth,
  formatMonth,
  parseDate,
  parseMonth,
  type Ymd,
} from "./dates.js";
import { blocked } from "./errors.js";
import type { ParamRef, Trace } from "./lineage.js";
import { RuleSet, toAmount, type RuleRevision } from "./rules.js";

/** A commuted portion. A bare amount is always deducted; with dates it is deducted only inside its window. */
export type CvpEntry =
  | Decimal.Value
  | {
      amount: Decimal.Value;
      /** first day the reduction applies */
      deduct_from?: string;
      /** restoration date: not deducted for months starting on or after it */
      restored_from?: string;
    };

export interface RollLineInput {
  /** payment month "YYYY-MM"; needed for DOB-based age, CVP windows and part months */
  month?: string;
  /** basic pension or family pension before commutation */
  full_basic: Decimal.Value;
  /** completed age for the month, or give date_of_birth + month */
  age?: number;
  date_of_birth?: string;
  cvp?: CvpEntry[];
  pension_arrears?: Decimal.Value;
  da_arrears?: Decimal.Value;
  other_arrears?: Decimal.Value;
  commutation_lump_sum?: Decimal.Value;
  gratuity_lump_sum?: Decimal.Value;
  income_tax?: Decimal.Value;
  recoveries?: Decimal.Value[];
  allowance_recovery?: Decimal.Value;
  deduction_recovery?: Decimal.Value;
  other_recovery?: Decimal.Value;
  /** part month: first and/or last payable day inside `month` (commencement, death) */
  payable_from?: string;
  payable_to?: string;
}

export interface RollLineOutput {
  age: number;
  additional_pct: Decimal;
  full_basic: Decimal;
  additional: Decimal;
  dr: Decimal;
  cvp_total: Decimal;
  pension_payable: Decimal;
  arrears: Decimal;
  lump_sums: Decimal;
  gross: Decimal;
  recoveries: Decimal;
  deductions: Decimal;
  net: Decimal;
}

interface Slab {
  from_age: number;
  to_age: number | null;
  pct: number;
}

function readSlabs(ref: ParamRef): Slab[] {
  if (!Array.isArray(ref.value)) return blocked(`INVALID_RULE_VALUE:${ref.key}`);
  return ref.value as Slab[];
}

const sumOf = (vals: (Decimal.Value | undefined)[], field: string): Decimal =>
  vals.reduce<Decimal>(
    (a, v, i) => (v === undefined ? a : a.plus(toAmount(v, `${field}[${i}]`))),
    new Decimal(0),
  );

function rollAge(
  input: RollLineInput,
  month: Ymd | undefined,
  rules: RuleSet,
  trace: Trace,
): { age: number; ref?: ParamRef } {
  if (input.age !== undefined) {
    if (!Number.isInteger(input.age) || input.age < 0) return blocked("INVALID_INPUT:age");
    return { age: input.age };
  }
  if (!input.date_of_birth || !month) return blocked("INVALID_INPUT:age");
  const eff = rules.option("additional_pension_effective_rule");
  // FROM_FIRST_OF_MONTH_OF_BIRTHDAY: the age attained by the last day of the month counts for the whole month
  const age = ageOn(
    parseDate(input.date_of_birth, "date_of_birth"),
    endOfMonth(month),
    rules.leapRule(),
  );
  trace.step({
    id: "roll_age",
    label: "Age for the month",
    formula: "completed age on the last day of the payment month",
    inputs: { date_of_birth: input.date_of_birth, month: formatMonth(month) },
    params: [eff.ref],
    result: age,
  });
  return { age, ref: eff.ref };
}

function cvpActive(e: CvpEntry, month: Ymd | undefined, i: number): Decimal {
  if (typeof e !== "object" || e instanceof Decimal) return toAmount(e, `cvp[${i}]`);
  const amt = toAmount(e.amount, `cvp[${i}].amount`);
  if (!month) {
    if (e.deduct_from || e.restored_from) return blocked("INVALID_INPUT:month");
    return amt;
  }
  const last = endOfMonth(month);
  if (e.deduct_from && compareYmd(parseDate(e.deduct_from, `cvp[${i}].deduct_from`), last) > 0)
    return new Decimal(0);
  if (
    e.restored_from &&
    compareYmd(parseDate(e.restored_from, `cvp[${i}].restored_from`), month) <= 0
  ) {
    return new Decimal(0);
  }
  return amt;
}

/** Fraction of the month payable, per `part_month_rule`; 1 when the whole month is payable. */
function partMonthFactor(
  input: RollLineInput,
  month: Ymd | undefined,
  rules: RuleSet,
  trace: Trace,
): Decimal | null {
  if (input.payable_from === undefined && input.payable_to === undefined) return null;
  if (!month) return blocked("INVALID_INPUT:month");
  // PRO_RATA_CALENDAR_DAYS is the only option today
  const rule = rules.option("part_month_rule").ref;
  const dim = daysInMonth(month.y, month.m);
  const from = input.payable_from ? parseDate(input.payable_from, "payable_from") : month;
  const to = input.payable_to ? parseDate(input.payable_to, "payable_to") : endOfMonth(month);
  const inMonth = (d: Ymd) => d.y === month.y && d.m === month.m;
  if (!inMonth(from) || !inMonth(to) || to.d < from.d) return blocked("INVALID_INPUT:payable_from");
  const days = to.d - from.d + 1;
  const f = new Decimal(days).div(dim);
  trace.step({
    id: "part_month",
    label: "Part-month factor",
    formula: "payable days ÷ days in month",
    inputs: { payable_days: days, days_in_month: dim },
    params: [rule],
    result: f,
    note: "Each monthly component is pro-rated and rounded separately",
  });
  return f;
}

/** docs/02 §8: one pensioner's line in the monthly roll. */
export function rollLineStep(input: RollLineInput, rules: RuleSet, trace: Trace): RollLineOutput {
  const month = input.month !== undefined ? parseMonth(input.month) : undefined;
  let basic = toAmount(input.full_basic, "full_basic");
  if (basic.isNegative()) return blocked("INVALID_INPUT:full_basic");
  const { age } = rollAge(input, month, rules, trace);

  const slabsRef = rules.param("additional_pension_slabs");
  const slab = readSlabs(slabsRef).find(
    (s) => age >= s.from_age && (s.to_age == null || age < s.to_age),
  );
  const pct = slab ? new Decimal(String(slab.pct)) : new Decimal(0);
  let additional = roundBy(rules, basic.times(pct)).value;
  trace.step({
    id: "additional_pension",
    label: "Additional pension (old age)",
    formula: "full_basic × slab pct for age",
    inputs: { full_basic: basic, age, pct },
    params: [slabsRef, rules.param("rounding_rule")],
    result: additional,
  });

  const drRate = rules.decimal("dr_rate");
  const drBase = rules.option("dr_base");
  // FULL_BASIC_PLUS_ADDITIONAL: DR on the uncommuted basic plus additional pension
  let dr = roundBy(rules, basic.plus(additional).times(drRate.value)).value;
  trace.step({
    id: "dr",
    label: "Dearness relief",
    formula: "(full_basic + additional) × dr_rate",
    inputs: { full_basic: basic, additional },
    params: [drRate.ref, drBase.ref],
    result: dr,
  });

  let cvp = (input.cvp ?? []).reduce<Decimal>(
    (a, e, i) => a.plus(cvpActive(e, month, i)),
    new Decimal(0),
  );
  trace.step({
    id: "cvp_total",
    label: "Commuted portions deducted",
    formula: "Σ active commuted portions (CVP1 + CVP2 + CVP3)",
    inputs: { entries: (input.cvp ?? []).length },
    result: cvp,
  });

  const f = partMonthFactor(input, month, rules, trace);
  if (f) {
    const pr = (d: Decimal) => roundBy(rules, d.times(f)).value;
    basic = pr(basic);
    additional = pr(additional);
    dr = pr(dr);
    cvp = pr(cvp);
    trace.step({
      id: "part_month_components",
      label: "Pro-rated components",
      formula: "each component × part-month factor, rounded",
      inputs: { full_basic: basic, additional, dr, cvp },
      params: [rules.param("rounding_rule")],
      result: "applied",
    });
  }

  const payable = basic.minus(cvp).plus(additional).plus(dr);
  trace.step({
    id: "pension_payable",
    label: "Pension payable",
    formula: "full_basic − cvp_total + additional + dr",
    inputs: { full_basic: basic, cvp_total: cvp, additional, dr },
    result: payable,
  });

  const arrears = sumOf([input.pension_arrears, input.da_arrears, input.other_arrears], "arrears");
  const lumps = sumOf([input.commutation_lump_sum, input.gratuity_lump_sum], "lump_sums");
  const gross = payable.plus(arrears).plus(lumps);
  trace.step({
    id: "gross",
    label: "Gross",
    formula: "pension_payable + pension/DA/other arrears + commutation and gratuity lump sums",
    inputs: { pension_payable: payable, arrears, lump_sums: lumps },
    result: gross,
  });

  const recoveries = sumOf(
    [
      ...(input.recoveries ?? []),
      input.allowance_recovery,
      input.deduction_recovery,
      input.other_recovery,
    ],
    "recoveries",
  );
  const tax = toAmount(input.income_tax ?? 0, "income_tax");
  const capRef = rules.configured("max_recovery_pct_of_pension");
  if (capRef) {
    const capPct = rules.decimal("max_recovery_pct_of_pension");
    const limit = payable.times(capPct.value);
    if (recoveries.gt(limit)) trace.flag("RECOVERY_CAP_EXCEEDED");
    trace.step({
      id: "recovery_cap",
      label: "Recovery cap check",
      formula: "recoveries ≤ pension_payable × max_recovery_pct_of_pension",
      inputs: { recoveries, pension_payable: payable },
      params: [capPct.ref],
      result: limit,
    });
  } else if (recoveries.gt(0)) {
    trace.step({
      id: "recovery_cap",
      label: "Recovery cap check",
      formula: "not configured: no cap applied",
      inputs: { recoveries },
      result: "NOT_CONFIGURED",
    });
  }
  const deductions = recoveries.plus(tax);
  const net = gross.minus(deductions);
  if (net.isNegative()) trace.flag("NET_NEGATIVE");
  trace.step({
    id: "net",
    label: "Net payable",
    formula: "gross − (income tax + recoveries)",
    inputs: { gross, income_tax: tax, recoveries },
    result: net,
  });

  return {
    age,
    additional_pct: pct,
    full_basic: basic,
    additional,
    dr,
    cvp_total: cvp,
    pension_payable: payable,
    arrears,
    lump_sums: lumps,
    gross,
    recoveries,
    deductions,
    net,
  };
}

export function calculateRollLine(
  input: RollLineInput,
  rules: RuleSet,
): CalcResult<RollLineOutput> {
  return run((t) => rollLineStep(input, rules, t));
}

// ---------------------------------------------------------------- DR arrears

export interface DrPaidMonth {
  month: string;
  /** DR base for that month (full basic + additional) */
  base: Decimal.Value;
  dr_paid: Decimal.Value;
}

export interface DrArrearsOutput {
  da_arrear: Decimal;
  lines: { month: string; rate: Decimal; dr_due: Decimal; dr_paid: Decimal; arrear: Decimal }[];
}

/**
 * DA arrears after a retrospective DR GR (docs/02 §8.2): for each month already paid,
 * round(base × DR rate in force for that month) − DR paid. Each month resolves its own
 * `dr_rate` revision, so a rate change inside the period is handled.
 */
export function drArrearsStep(
  months: readonly DrPaidMonth[],
  drRevisions: readonly RuleRevision[],
  rules: RuleSet,
  trace: Trace,
): DrArrearsOutput {
  let total = new Decimal(0);
  const lines: DrArrearsOutput["lines"] = [];
  for (const [i, m] of months.entries()) {
    const ym = parseMonth(m.month, `months[${i}].month`);
    const monthRules = RuleSet.fromRevisions(drRevisions, { eventDate: `${formatMonth(ym)}-01` });
    const rate = monthRules.decimal("dr_rate");
    const base = toAmount(m.base, `months[${i}].base`);
    const paid = toAmount(m.dr_paid, `months[${i}].dr_paid`);
    const due = roundBy(rules, base.times(rate.value));
    const arrear = due.value.minus(paid);
    trace.step({
      id: `dr_arrear_${m.month}`,
      label: `DR arrear ${m.month}`,
      formula: "round(base × dr_rate for the month) − DR paid",
      inputs: { base, dr_paid: paid },
      params: [rate.ref, due.ref],
      result: arrear,
    });
    lines.push({ month: m.month, rate: rate.value, dr_due: due.value, dr_paid: paid, arrear });
    total = total.plus(arrear);
  }
  trace.step({
    id: "da_arrear",
    label: "DA arrears",
    formula: "Σ monthly DR arrears",
    result: total,
  });
  return { da_arrear: total, lines };
}

export function calculateDrArrears(
  months: readonly DrPaidMonth[],
  drRevisions: readonly RuleRevision[],
  rules: RuleSet,
): CalcResult<DrArrearsOutput> {
  return run((t) => drArrearsStep(months, drRevisions, rules, t));
}
