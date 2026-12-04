import { OPTION_REGISTRY, isOptionKey } from "./options.js";

/**
 * Every rule key the engine reads, with the shape of its value. A GR recorded in the app may
 * change any of these, from any date (story 1.7). The catalogue is what makes the product generic:
 * a corporation's answer to "basic or basic + DA for gratuity?", "notional increment?", "multiplier
 * or concordance?" is a dated value of one of these keys, never a code change.
 *
 * A key that is not here cannot be set from a GR: the engine would never read it. Adding a key is
 * a code change (with an ENGINE_VERSION bump), as with options (ADR-005 §2).
 */
export type RuleValueKind =
  | "RATE" // fraction, 0.5 = 50%
  | "AMOUNT" // rupees
  | "NUMBER" // years, months, multiplier
  | "BOOLEAN"
  | "OPTION" // one code from OPTION_REGISTRY
  | "TABLE" // rows (array of objects)
  | "JSON"; // structured value (e.g. superannuation age by group)

export type RuleGroup =
  "SERVICE" | "PAY" | "PENSION" | "FAMILY" | "GRATUITY" | "COMMUTATION" | "MONTHLY" | "REVISION";

export interface RuleKeyDef {
  key: string;
  kind: RuleValueKind;
  group: RuleGroup;
  unit?: string;
  min?: number;
  max?: number;
}

const k = (
  key: string,
  kind: RuleValueKind,
  group: RuleGroup,
  extra: Partial<Omit<RuleKeyDef, "key" | "kind" | "group">> = {},
): RuleKeyDef => ({ key, kind, group, ...extra });

const RATE = { min: 0, max: 5 };

export const RULE_CATALOGUE: readonly RuleKeyDef[] = [
  // service and dates
  k("superannuation_age_years", "JSON", "SERVICE", { unit: "years" }),
  k("superannuation_date_rule", "OPTION", "SERVICE"),
  k("birthday_on_first_rule", "OPTION", "SERVICE"),
  k("leap_day_birthday_rule", "OPTION", "SERVICE"),
  k("service_end_inclusive", "BOOLEAN", "SERVICE"),
  k("qs_fraction_rule", "OPTION", "SERVICE"),
  k("minimum_qualifying_service_years", "NUMBER", "SERVICE", { unit: "years", min: 0, max: 40 }),
  k("break_types", "TABLE", "SERVICE"),
  // pay
  k("pensionable_pay_basis", "OPTION", "PAY"),
  k("avg_pay_months", "NUMBER", "PAY", { unit: "months", min: 1, max: 36 }),
  k("notional_increment_rule", "OPTION", "PAY"),
  k("notional_increment_rate", "RATE", "PAY", RATE),
  // service pension
  k("pension_rate", "RATE", "PENSION", RATE),
  k("full_pension_service_years", "NUMBER", "PENSION", { unit: "years", min: 1, max: 40 }),
  k("minimum_pension", "AMOUNT", "PENSION", { min: 0 }),
  k("compassionate_max_fraction", "RATE", "PENSION", RATE),
  // family pension
  k("fp_enhanced_rate", "RATE", "FAMILY", RATE),
  k("fp_ordinary_rate", "RATE", "FAMILY", RATE),
  k("fp_enhanced_years", "NUMBER", "FAMILY", { unit: "years", min: 0, max: 40 }),
  k("fp_enhanced_years_death_in_service", "NUMBER", "FAMILY", { unit: "years", min: 0, max: 40 }),
  k("fp_enhanced_until_age", "NUMBER", "FAMILY", { unit: "years", min: 0, max: 120 }),
  k("fp_enhanced_cap_to_service_pension", "BOOLEAN", "FAMILY"),
  k("minimum_family_pension", "AMOUNT", "FAMILY", { min: 0 }),
  k("family_eligibility_rules", "JSON", "FAMILY"),
  // gratuity
  k("gratuity_rate_per_half_year", "RATE", "GRATUITY", RATE),
  k("gratuity_max_half_years", "NUMBER", "GRATUITY", { min: 0, max: 100 }),
  k("gratuity_multiplier_cap", "NUMBER", "GRATUITY", { min: 0, max: 100 }),
  k("gratuity_ceiling", "AMOUNT", "GRATUITY", { min: 0 }),
  k("gratuity_emoluments_basis", "OPTION", "GRATUITY"),
  k("service_gratuity_rule", "OPTION", "GRATUITY"),
  k("death_gratuity_slabs", "TABLE", "GRATUITY"),
  // commutation
  k("commutation_max_pct", "RATE", "COMMUTATION", { min: 0, max: 1 }),
  k("commutation_months_multiplier", "NUMBER", "COMMUTATION", { min: 1, max: 24 }),
  k("commutation_age_basis", "OPTION", "COMMUTATION"),
  k("commutation_restoration_years", "NUMBER", "COMMUTATION", { unit: "years", min: 0, max: 30 }),
  k("commutation_reduction_start_rule", "OPTION", "COMMUTATION"),
  k("commutation_factor_table", "TABLE", "COMMUTATION"),
  // monthly roll
  k("dr_rate", "RATE", "MONTHLY", RATE),
  k("dr_base", "OPTION", "MONTHLY"),
  k("additional_pension_slabs", "TABLE", "MONTHLY"),
  k("additional_pension_effective_rule", "OPTION", "MONTHLY"),
  k("rounding_rule", "OPTION", "MONTHLY"),
  k("part_month_rule", "OPTION", "MONTHLY"),
  k("max_recovery_pct_of_pension", "RATE", "MONTHLY", { min: 0, max: 1 }),
  // revision of existing pensions (bulk revision)
  k("pension_revision_method", "OPTION", "REVISION"),
  k("pension_revision_multiplier", "NUMBER", "REVISION", { min: 0, max: 10 }),
];

const BY_KEY = new Map(RULE_CATALOGUE.map((d) => [d.key, d]));

export function ruleKeyDef(key: string): RuleKeyDef | undefined {
  return BY_KEY.get(key);
}

/**
 * Checks a value for a catalogue key. Returns an error code, or null when the value fits.
 * null is always accepted: it records "unknown" and makes the engine block (docs/02).
 */
export function validateRuleValue(key: string, value: unknown): string | null {
  const def = BY_KEY.get(key);
  if (!def) return "UNKNOWN_RULE_KEY";
  if (value === null) return null;
  const num = (): string | null => {
    const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (!Number.isFinite(n)) return "NOT_A_NUMBER";
    if (def.min !== undefined && n < def.min) return "OUT_OF_RANGE";
    if (def.max !== undefined && n > def.max) return "OUT_OF_RANGE";
    return null;
  };
  switch (def.kind) {
    case "RATE":
    case "AMOUNT":
    case "NUMBER":
      return num();
    case "BOOLEAN":
      return typeof value === "boolean" ? null : "NOT_A_BOOLEAN";
    case "OPTION": {
      if (!isOptionKey(key)) return "UNKNOWN_RULE_KEY";
      const values: Record<string, string> = OPTION_REGISTRY[key].values;
      return typeof value === "string" && Object.prototype.hasOwnProperty.call(values, value)
        ? null
        : "UNKNOWN_OPTION";
    }
    case "TABLE":
      return Array.isArray(value) && value.every((r) => r !== null && typeof r === "object")
        ? null
        : "NOT_A_TABLE";
    case "JSON":
      return typeof value === "object" ? null : "NOT_JSON";
  }
}
