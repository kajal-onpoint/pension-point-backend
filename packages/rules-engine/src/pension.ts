import { Decimal } from "decimal.js";
import { roundBy, run, type CalcResult } from "./calc.js";
import { blocked } from "./errors.js";
import type { Trace } from "./lineage.js";
import { toAmount, type RuleSet } from "./rules.js";

/** Categories whose monthly pension uses the service-pension formula (docs/02 §4). */
const SERVICE_FORMULA = new Set([
  "SUPERANNUATION",
  "RETIRING",
  "INVALID",
  "COMPENSATION",
  "COMPULSORY",
  "PROVISIONAL",
]);

export interface ServicePensionInput {
  category: string;
  /** may be fractional, e.g. 24.5 (half-year units ÷ 2) */
  qualifying_service_years: Decimal.Value;
  pensionable_pay: Decimal.Value;
  /** COMPASSIONATE only: amount entered by the sanctioning authority */
  sanctioned_amount?: Decimal.Value;
}

export interface ServicePensionOutput {
  qs_used_years: Decimal;
  formula_pension: Decimal;
  basic_pension: Decimal;
  eligible: boolean;
}

/**
 * basic_pension = pensionable_pay × pension_rate × MIN(QS, full_pension_service_years) / full_pension_service_years,
 * floored at minimum_pension. Below minimum QS: no monthly pension (flag GRATUITY_ONLY).
 */
export function servicePensionStep(
  input: ServicePensionInput,
  rules: RuleSet,
  trace: Trace,
): ServicePensionOutput {
  const isCompassionate = input.category === "COMPASSIONATE";
  if (!SERVICE_FORMULA.has(input.category) && !isCompassionate)
    return blocked("INVALID_INPUT:category");
  const qs = toAmount(input.qualifying_service_years, "qualifying_service_years");
  const pay = toAmount(input.pensionable_pay, "pensionable_pay");
  if (qs.isNegative()) return blocked("INVALID_INPUT:qualifying_service_years");
  if (pay.isNegative()) return blocked("INVALID_INPUT:pensionable_pay");

  const minQs = rules.decimal("minimum_qualifying_service_years");
  if (qs.lt(minQs.value)) {
    trace.step({
      id: "eligibility",
      label: "Pension eligibility",
      formula: "QS < minimum_qualifying_service_years → no monthly pension, gratuity only",
      inputs: { qualifying_service_years: qs },
      params: [minQs.ref],
      result: "GRATUITY_ONLY",
    });
    trace.flag("GRATUITY_ONLY");
    const zero = new Decimal(0);
    return { qs_used_years: qs, formula_pension: zero, basic_pension: zero, eligible: false };
  }

  const full = rules.decimal("full_pension_service_years");
  const rate = rules.decimal("pension_rate");
  const qsUsed = Decimal.min(qs, full.value);
  trace.step({
    id: "qs_used",
    label: "Qualifying service used",
    formula: "MIN(QS, full_pension_service_years)",
    inputs: { qualifying_service_years: qs },
    params: [full.ref],
    result: qsUsed,
  });
  const raw = pay.times(rate.value).times(qsUsed).div(full.value);
  const r = roundBy(rules, raw);
  trace.step({
    id: "formula_pension",
    label: "Pension by formula",
    formula: "pensionable_pay × pension_rate × qs_used ÷ full_pension_service_years",
    inputs: { pensionable_pay: pay, qs_used: qsUsed, unrounded: raw },
    params: [rate.ref, full.ref, r.ref],
    result: r.value,
  });

  const min = rules.decimal("minimum_pension");
  let basic = r.value;
  if (basic.lt(min.value)) {
    basic = min.value;
    trace.flag("MINIMUM_PENSION_APPLIED");
  }
  trace.step({
    id: "basic_pension",
    label: isCompassionate ? "Invalid pension that would be admissible" : "Basic pension",
    formula: "MAX(formula pension, minimum_pension)",
    inputs: { formula_pension: r.value },
    params: [min.ref],
    result: basic,
  });

  if (!isCompassionate)
    return {
      qs_used_years: qsUsed,
      formula_pension: r.value,
      basic_pension: basic,
      eligible: true,
    };

  // Compassionate allowance: amount sanctioned within compassionate_max_fraction × invalid pension.
  const frac = rules.decimal("compassionate_max_fraction");
  const cap = roundBy(rules, basic.times(frac.value));
  const sanctioned = toAmount(input.sanctioned_amount, "sanctioned_amount");
  trace.step({
    id: "compassionate_cap",
    label: "Compassionate allowance cap",
    formula: "invalid pension × compassionate_max_fraction",
    inputs: { invalid_pension: basic, sanctioned_amount: sanctioned },
    params: [frac.ref, cap.ref],
    result: cap.value,
  });
  if (sanctioned.gt(cap.value)) return blocked("COMPASSIONATE_ABOVE_CAP");
  return {
    qs_used_years: qsUsed,
    formula_pension: r.value,
    basic_pension: sanctioned,
    eligible: true,
  };
}

export function calculateServicePension(
  input: ServicePensionInput,
  rules: RuleSet,
): CalcResult<ServicePensionOutput> {
  return run((t) => servicePensionStep(input, rules, t));
}
