import { Decimal } from "decimal.js";
import { roundBy, run, type CalcResult } from "./calc.js";
import {
  addDays,
  addYears,
  endOfMonth,
  formatDate,
  parseDate,
  ymdBetween,
  compareYmd,
} from "./dates.js";
import { blocked } from "./errors.js";
import type { Trace } from "./lineage.js";
import { assertOption } from "./options.js";
import { toAmount, type RuleSet } from "./rules.js";

// ---------------------------------------------------------------- superannuation date

export interface SuperannuationInput {
  date_of_birth: string;
  /** designation group, e.g. "D"; looked up in superannuation_age_years.by_group */
  group?: string;
}

export interface SuperannuationOutput {
  superannuation_age: number;
  superannuation_date: string;
}

function ageForGroup(value: unknown, group: string | undefined): number {
  if (typeof value === "number") return value;
  if (value && typeof value === "object") {
    const v = value as { default?: unknown; by_group?: Record<string, unknown> };
    const g = group !== undefined ? v.by_group?.[group] : undefined;
    const age = g ?? v.default;
    if (typeof age === "number") return age;
  }
  return blocked("INVALID_RULE_VALUE:superannuation_age_years");
}

export function superannuationDateStep(
  input: SuperannuationInput,
  rules: RuleSet,
  trace: Trace,
): SuperannuationOutput {
  const dob = parseDate(input.date_of_birth, "date_of_birth");
  const ageRef = rules.param("superannuation_age_years");
  const age = ageForGroup(ageRef.value, input.group);
  const dateRule = rules.option("superannuation_date_rule");
  const birthday = addYears(dob, age, rules.leapRule());
  let date = endOfMonth(birthday);
  const params = [ageRef, dateRule.ref];
  let formula = "last day of the month in which age is reached";
  if (dob.d === 1) {
    const first = rules.option("birthday_on_first_rule");
    params.push(first.ref);
    if (first.value === "PREVIOUS_MONTH_END") {
      date = addDays(birthday, -1);
      formula = "born on the 1st: last day of the month before the birthday";
    }
  }
  const out = { superannuation_age: age, superannuation_date: formatDate(date) };
  trace.step({
    id: "superannuation_date",
    label: "Date of superannuation",
    formula,
    inputs: { date_of_birth: input.date_of_birth, group: input.group ?? null, age },
    params,
    result: out.superannuation_date,
  });
  return out;
}

export function calculateSuperannuationDate(
  input: SuperannuationInput,
  rules: RuleSet,
): CalcResult<SuperannuationOutput> {
  return run((t) => superannuationDateStep(input, rules, t));
}

// ---------------------------------------------------------------- qualifying service

export interface ServiceBreak {
  from: string;
  to: string;
  type: string;
}

export interface QualifyingServiceInput {
  date_of_joining: string;
  /** last day of service (date of retirement or death) */
  date_of_retirement: string;
  breaks?: ServiceBreak[];
  /** weightage / added years allowed by an order (rare) */
  added_service?: { years: number; months: number; days: number };
}

export interface Ymdur {
  years: number;
  months: number;
  days: number;
}

export interface QualifyingServiceOutput {
  gross_service: Ymdur;
  non_qualifying: Ymdur;
  qualifying_service: Ymdur;
  half_year_units: number;
  qualifying_service_years: string;
}

/**
 * Engine convention for adding and subtracting Y-M-D periods: 30 days to a month and 12 months
 * to a year when borrowing or carrying (service-book practice). Recorded in lineage; Q-36.
 */
const toDays30 = (p: Ymdur): number => p.years * 360 + p.months * 30 + p.days;
const fromDays30 = (n: number): Ymdur => ({
  years: Math.floor(n / 360),
  months: Math.floor((n % 360) / 30),
  days: n % 30,
});
const showYmd = (p: Ymdur): string => `${p.years}y ${p.months}m ${p.days}d`;

function isBreakQualifying(table: unknown, type: string): boolean {
  if (!Array.isArray(table)) return blocked("INVALID_RULE_VALUE:break_types");
  const row = table.find((r: unknown) => (r as { code?: unknown }).code === type) as
    { qualifying?: unknown } | undefined;
  if (!row || typeof row.qualifying !== "boolean") return blocked(`UNKNOWN_BREAK_TYPE:${type}`);
  return row.qualifying;
}

export function qualifyingServiceStep(
  input: QualifyingServiceInput,
  rules: RuleSet,
  trace: Trace,
): QualifyingServiceOutput {
  const doj = parseDate(input.date_of_joining, "date_of_joining");
  const dor = parseDate(input.date_of_retirement, "date_of_retirement");
  if (compareYmd(dor, doj) < 0) return blocked("INVALID_INPUT:date_of_retirement");
  const incl = rules.param("service_end_inclusive");
  if (typeof incl.value !== "boolean") return blocked("INVALID_RULE_VALUE:service_end_inclusive");
  const endEx = (d: typeof dor) => (incl.value ? addDays(d, 1) : d);

  const gross = ymdBetween(doj, endEx(dor));
  trace.step({
    id: "gross_service",
    label: "Gross service",
    formula: incl.value
      ? "date of retirement − date of joining, end date inclusive"
      : "date of retirement − date of joining",
    inputs: {
      date_of_joining: input.date_of_joining,
      date_of_retirement: input.date_of_retirement,
    },
    params: [incl],
    result: showYmd(gross),
  });

  let nq = 0;
  const breaks = input.breaks ?? [];
  if (breaks.length > 0) {
    const table = rules.param("break_types");
    for (const [i, b] of breaks.entries()) {
      const from = parseDate(b.from, `breaks[${i}].from`);
      const to = parseDate(b.to, `breaks[${i}].to`);
      if (compareYmd(from, doj) < 0 || compareYmd(to, dor) > 0 || compareYmd(to, from) < 0) {
        return blocked(`INVALID_INPUT:breaks[${i}]`);
      }
      const qualifying = isBreakQualifying(table.value, b.type);
      const len = ymdBetween(from, endEx(to));
      trace.step({
        id: `break_${i + 1}`,
        label: `Break ${i + 1} (${b.type})`,
        formula: qualifying ? "qualifying break: not deducted" : "non-qualifying break: deducted",
        inputs: { from: b.from, to: b.to, type: b.type },
        params: [table],
        result: showYmd(len),
      });
      if (!qualifying) nq += toDays30(len);
    }
  }
  const added = input.added_service ? toDays30(input.added_service) : 0;
  const qsDays = toDays30(gross) - nq + added;
  if (qsDays < 0) return blocked("INVALID_INPUT:breaks");
  const qs = fromDays30(qsDays);
  trace.step({
    id: "qualifying_service",
    label: "Qualifying service",
    formula: "gross − non-qualifying + added (30-day month convention when borrowing)",
    inputs: {
      gross: showYmd(gross),
      non_qualifying: showYmd(fromDays30(nq)),
      added: showYmd(fromDays30(added)),
    },
    result: showYmd(qs),
    note: "Y-M-D arithmetic uses 30 days per month and 12 months per year (Q-36)",
  });

  const totalMonths = qs.years * 12 + qs.months;
  let units = Math.floor(totalMonths / 6);
  const remMonths = totalMonths % 6;
  const params = [];
  let formula = "completed six-month periods";
  if (remMonths > 0 || qs.days > 0) {
    const fr = rules.option("qs_fraction_rule");
    params.push(fr.ref);
    if (fr.value === "THREE_MONTHS_OR_MORE_AS_HALF_YEAR" && remMonths >= 3) {
      units += 1;
      formula = "completed six-month periods, plus one for a remainder of three months or more";
    }
  }
  trace.step({
    id: "half_year_units",
    label: "Half-year units",
    formula,
    inputs: { qualifying_service: showYmd(qs) },
    params,
    result: units,
  });

  return {
    gross_service: gross,
    non_qualifying: fromDays30(nq),
    qualifying_service: qs,
    half_year_units: units,
    qualifying_service_years: new Decimal(units).div(2).toString(),
  };
}

export function calculateQualifyingService(
  input: QualifyingServiceInput,
  rules: RuleSet,
): CalcResult<QualifyingServiceOutput> {
  return run((t) => qualifyingServiceStep(input, rules, t));
}

// ---------------------------------------------------------------- pay

export interface AveragePayOutput {
  total: Decimal;
  average_pay: Decimal;
}

/** Average of the last `avg_pay_months` monthly pay figures. The average is not rounded. */
export function averagePayStep(
  monthlyPay: readonly Decimal.Value[],
  rules: RuleSet,
  trace: Trace,
): AveragePayOutput {
  const months = rules.decimal("avg_pay_months");
  if (!months.value.isInteger() || months.value.lte(0))
    return blocked("INVALID_RULE_VALUE:avg_pay_months");
  if (monthlyPay.length !== months.value.toNumber()) return blocked("INVALID_INPUT:monthly_pay");
  const amounts = monthlyPay.map((p, i) => toAmount(p, `monthly_pay[${i}]`));
  const total = amounts.reduce((a, b) => a.plus(b), new Decimal(0));
  const average = total.div(months.value);
  trace.step({
    id: "average_pay",
    label: "Average pay",
    formula: "Σ monthly pay ÷ avg_pay_months",
    inputs: { total, months: months.value },
    params: [months.ref],
    result: average,
  });
  return { total, average_pay: average };
}

export function calculateAveragePay(
  monthlyPay: readonly Decimal.Value[],
  rules: RuleSet,
): CalcResult<AveragePayOutput> {
  return run((t) => averagePayStep(monthlyPay, rules, t));
}

export interface PensionablePayInput {
  last_pay?: Decimal.Value;
  monthly_pay?: Decimal.Value[];
  /** retired the day before an annual increment fell due (see notional_increment_rule) */
  increment_due_next_day?: boolean;
}

/**
 * Last pay, plus one notional increment when the tenant's rule grants it and the employee retired
 * the day before the increment fell due (input.increment_due_next_day). Absent rule = none.
 */
function notionalLastPay(input: PensionablePayInput, rules: RuleSet, trace: Trace): Decimal {
  const last = toAmount(input.last_pay, "last_pay");
  if (!input.increment_due_next_day) return last;
  const rule = rules.optional("notional_increment_rule");
  if (!rule || assertOption("notional_increment_rule", rule.value) === "NONE") return last;
  const rate = rules.decimal("notional_increment_rate");
  const pay = roundBy(rules, last.times(rate.value.plus(1))).value;
  trace.step({
    id: "notional_increment",
    label: "Notional increment",
    formula: "last pay × (1 + notional_increment_rate)",
    inputs: { last_pay: last },
    params: [rule, rate.ref, rules.param("rounding_rule")],
    result: pay,
  });
  return pay;
}

export function pensionablePayStep(
  input: PensionablePayInput,
  rules: RuleSet,
  trace: Trace,
): Decimal {
  const basis = rules.option("pensionable_pay_basis");
  const last = (): Decimal => notionalLastPay(input, rules, trace);
  const avg = (): Decimal => {
    if (!input.monthly_pay) return blocked("INVALID_INPUT:monthly_pay");
    return averagePayStep(input.monthly_pay, rules, trace).average_pay;
  };
  let pay: Decimal;
  let formula: string;
  const inputs: Record<string, Decimal> = {};
  switch (basis.value) {
    case "LAST_PAY":
      pay = inputs.last_pay = last();
      formula = "last pay";
      break;
    case "AVG_10":
      pay = inputs.average_pay = avg();
      formula = "average pay";
      break;
    case "MAX_OF_BOTH": {
      inputs.last_pay = last();
      inputs.average_pay = avg();
      pay = Decimal.max(inputs.last_pay, inputs.average_pay);
      formula = "MAX(last pay, average pay)";
      break;
    }
  }
  trace.step({
    id: "pensionable_pay",
    label: "Pensionable pay",
    formula,
    inputs,
    params: [basis.ref],
    result: pay,
  });
  return pay;
}

export function calculatePensionablePay(
  input: PensionablePayInput,
  rules: RuleSet,
): CalcResult<{ pensionable_pay: Decimal }> {
  return run((t) => ({ pensionable_pay: pensionablePayStep(input, rules, t) }));
}
