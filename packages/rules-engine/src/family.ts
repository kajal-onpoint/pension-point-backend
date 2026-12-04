import { Decimal } from "decimal.js";
import { roundBy, run, type CalcResult } from "./calc.js";
import { addYears, compareYmd, formatDate, parseDate } from "./dates.js";
import { blocked } from "./errors.js";
import type { ParamRef, Trace } from "./lineage.js";
import { toAmount, type RuleSet } from "./rules.js";

export type DeathType = "IN_SERVICE" | "AFTER_RETIREMENT";

export interface FamilyPensionInput {
  last_pay: Decimal.Value;
  date_of_death: string;
  /** employee's (or pensioner's) date of birth */
  employee_dob: string;
  death_type: DeathType;
  /** service pension that would have been admissible (needed when fp_enhanced_cap_to_service_pension) */
  service_pension_admissible?: Decimal.Value;
}

export interface FamilyPensionOutput {
  enhanced_fp: Decimal;
  ordinary_fp: Decimal;
  /** last day on which the enhanced rate applies; the ordinary rate applies from the next day */
  enhanced_until: string;
  enhanced_until_reason: string;
}

function wholeYears(ref: ParamRef): number {
  if (typeof ref.value !== "number" || !Number.isInteger(ref.value) || ref.value < 0) {
    return blocked(`INVALID_RULE_VALUE:${ref.key}`);
  }
  return ref.value;
}

/**
 * docs/02 §5. Enhanced period:
 *  - death in service, when the rule set has `fp_enhanced_years_death_in_service` (2019 7th PC GR,
 *    para 7.1, deaths from 1 Jan 2016): death date + N years, no age limit;
 *  - otherwise: EARLIER(death date + fp_enhanced_years, date the employee would turn fp_enhanced_until_age).
 * Which rule applies by date is decided by the revision effective dates, not here.
 */
export function familyPensionStep(
  input: FamilyPensionInput,
  rules: RuleSet,
  trace: Trace,
): FamilyPensionOutput {
  if (input.death_type !== "IN_SERVICE" && input.death_type !== "AFTER_RETIREMENT") {
    return blocked("INVALID_INPUT:death_type");
  }
  const pay = toAmount(input.last_pay, "last_pay");
  const dod = parseDate(input.date_of_death, "date_of_death");
  const dob = parseDate(input.employee_dob, "employee_dob");
  if (compareYmd(dod, dob) <= 0) return blocked("INVALID_INPUT:date_of_death");
  const leap = rules.leapRule();

  const enhRate = rules.decimal("fp_enhanced_rate");
  const ordRate = rules.decimal("fp_ordinary_rate");
  const enhRaw = roundBy(rules, pay.times(enhRate.value));
  let enhanced = enhRaw.value;
  trace.step({
    id: "enhanced_fp_formula",
    label: "Enhanced family pension by formula",
    formula: "last_pay × fp_enhanced_rate",
    inputs: { last_pay: pay },
    params: [enhRate.ref, enhRaw.ref],
    result: enhanced,
  });

  const cap = rules.param("fp_enhanced_cap_to_service_pension");
  if (typeof cap.value !== "boolean")
    return blocked("INVALID_RULE_VALUE:fp_enhanced_cap_to_service_pension");
  if (cap.value && input.service_pension_admissible !== undefined) {
    const sp = toAmount(input.service_pension_admissible, "service_pension_admissible");
    if (enhanced.gt(sp)) {
      enhanced = sp;
      trace.flag("ENHANCED_FP_CAPPED_TO_SERVICE_PENSION");
    }
    trace.step({
      id: "enhanced_fp_cap",
      label: "Enhanced family pension cap",
      formula: "MIN(enhanced FP, service pension admissible)",
      inputs: { service_pension_admissible: sp },
      params: [cap],
      result: enhanced,
    });
  }

  const ordRounded = roundBy(rules, pay.times(ordRate.value));
  let ordinary = ordRounded.value;
  trace.step({
    id: "ordinary_fp",
    label: "Ordinary family pension",
    formula: "last_pay × fp_ordinary_rate",
    inputs: { last_pay: pay },
    params: [ordRate.ref, ordRounded.ref],
    result: ordinary,
  });

  const minFp = rules.optional("minimum_family_pension");
  if (minFp) {
    const min = rules.decimal("minimum_family_pension").value;
    if (ordinary.lt(min)) {
      ordinary = min;
      trace.flag("MINIMUM_FAMILY_PENSION_APPLIED");
    }
    if (enhanced.lt(min)) {
      enhanced = min;
      trace.flag("MINIMUM_FAMILY_PENSION_APPLIED");
    }
    trace.step({
      id: "minimum_family_pension",
      label: "Minimum family pension",
      formula: "each rate floored at minimum_family_pension",
      inputs: { enhanced_fp: enhanced, ordinary_fp: ordinary },
      params: [minFp],
      result: `${enhanced.toString()} / ${ordinary.toString()}`,
    });
  }

  const dis =
    input.death_type === "IN_SERVICE"
      ? rules.optional("fp_enhanced_years_death_in_service")
      : undefined;
  let until: string;
  let reason: string;
  let params: ParamRef[];
  let formula: string;
  if (dis) {
    const n = wholeYears(dis);
    until = formatDate(addYears(dod, n, leap));
    reason = `${n}_YEARS_DEATH_IN_SERVICE`;
    params = [dis];
    formula = "date_of_death + fp_enhanced_years_death_in_service (no age limit)";
  } else {
    const yearsRef = rules.param("fp_enhanced_years");
    const ageRef = rules.param("fp_enhanced_until_age");
    const n = wholeYears(yearsRef);
    const a = wholeYears(ageRef);
    const byYears = addYears(dod, n, leap);
    const byAge = addYears(dob, a, leap);
    const yearsFirst = compareYmd(byYears, byAge) <= 0;
    until = formatDate(yearsFirst ? byYears : byAge);
    reason = yearsFirst ? `${n}_YEARS_BEFORE_AGE_${a}` : `AGE_${a}_BEFORE_${n}_YEARS`;
    params = [yearsRef, ageRef];
    formula = "EARLIER(date_of_death + fp_enhanced_years, employee_dob + fp_enhanced_until_age)";
  }
  trace.step({
    id: "enhanced_until",
    label: "Enhanced rate ends",
    formula,
    inputs: {
      date_of_death: input.date_of_death,
      employee_dob: input.employee_dob,
      death_type: input.death_type,
    },
    params,
    result: until,
    note: reason,
  });

  return {
    enhanced_fp: enhanced,
    ordinary_fp: ordinary,
    enhanced_until: until,
    enhanced_until_reason: reason,
  };
}

export function calculateFamilyPension(
  input: FamilyPensionInput,
  rules: RuleSet,
): CalcResult<FamilyPensionOutput> {
  return run((t) => familyPensionStep(input, rules, t));
}
