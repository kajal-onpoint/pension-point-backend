import { blocked } from "./errors.js";

/**
 * Option registry (ADR-005 §2). Every place where a local body may choose between formula
 * variants is a named option with stable codes. Adding a code is a code change (new
 * ENGINE_VERSION); choosing one is a rule revision. The engine refuses unknown codes.
 */
export interface OptionDef {
  key: string;
  description: string;
  values: Readonly<Record<string, string>>;
}

export const OPTION_REGISTRY = {
  pensionable_pay_basis: {
    key: "pensionable_pay_basis",
    description: "Pay used for pension and gratuity (docs/02 §3.3, Q-03)",
    values: {
      LAST_PAY: "Last basic pay drawn",
      AVG_10: "Average basic pay of the last `avg_pay_months` months",
      MAX_OF_BOTH: "Higher of last pay and the average",
    },
  },
  rounding_rule: {
    key: "rounding_rule",
    description: "Rounding of money amounts (docs/02 §8.3)",
    values: {
      HALF_UP_RUPEE_PER_COMPONENT: "Each component rounded half-up to the rupee, then summed",
    },
  },
  superannuation_date_rule: {
    key: "superannuation_date_rule",
    description: "Date of superannuation relative to the birthday (docs/02 §3.1)",
    values: { END_OF_MONTH: "Last day of the month in which the age is reached" },
  },
  birthday_on_first_rule: {
    key: "birthday_on_first_rule",
    description: "Superannuation when the date of birth is the 1st of a month (Q-22)",
    values: {
      PREVIOUS_MONTH_END: "Last day of the previous month",
      SAME_MONTH_END: "Last day of the birthday month (no special case)",
    },
  },
  leap_day_birthday_rule: {
    key: "leap_day_birthday_rule",
    description: "Anniversary of a 29 Feb date in a non-leap year (Q-22)",
    values: { FEB_28: "28 February", MAR_1: "1 March" },
  },
  qs_fraction_rule: {
    key: "qs_fraction_rule",
    description: "How a part of a six-month period counts in half-year units (docs/02 §3.2)",
    values: {
      COMPLETED_HALF_YEARS_ONLY: "Only completed six-month periods count",
      THREE_MONTHS_OR_MORE_AS_HALF_YEAR:
        "A remainder of three months or more counts as a half-year",
    },
  },
  gratuity_emoluments_basis: {
    key: "gratuity_emoluments_basis",
    description: "Emoluments for gratuity (docs/02 §6.1, Q-04)",
    values: {
      BASIC: "Pensionable pay only",
      BASIC_PLUS_DA: "Pensionable pay plus dearness allowance",
    },
  },
  service_gratuity_rule: {
    key: "service_gratuity_rule",
    description: "Gratuity when qualifying service is below the pension minimum",
    values: {
      HALF_MONTH_EMOLUMENTS_PER_HALF_YEAR:
        "Half a month of emoluments per completed half-year of QS",
    },
  },
  commutation_age_basis: {
    key: "commutation_age_basis",
    description: "Age used to read the commutation factor table (docs/02 §7)",
    values: { AGE_NEXT_BIRTHDAY: "Age on the next birthday after the reference date" },
  },
  commutation_reduction_start_rule: {
    key: "commutation_reduction_start_rule",
    description: "When the commuted portion starts being deducted (docs/02 §7, Q-25)",
    values: {
      EARLIER_OF_3_MONTHS_FROM_ORDER_OR_PAYMENT_DATE:
        "Earlier of 3 months from the order date or the payment date",
      FROM_MONTH_AFTER_PAYMENT: "From the 1st of the month after the lump sum is paid",
    },
  },
  additional_pension_effective_rule: {
    key: "additional_pension_effective_rule",
    description: "When an old-age additional pension slab starts (docs/02 §8.1)",
    values: { FROM_FIRST_OF_MONTH_OF_BIRTHDAY: "Whole month in which the age is attained" },
  },
  part_month_rule: {
    key: "part_month_rule",
    description: "Payment for a month that is only partly payable (docs/02 §8.4)",
    values: { PRO_RATA_CALENDAR_DAYS: "Each component × payable days ÷ days in the month" },
  },
  notional_increment_rule: {
    key: "notional_increment_rule",
    description:
      "Notional annual increment for an employee who retires the day before it falls due (e.g. 30 June / 31 December)",
    values: {
      NONE: "No notional increment",
      ONE_INCREMENT_FOR_PENSION:
        "One notional increment is added to last pay for pension and gratuity, not for arrears of pay",
    },
  },
  pension_revision_method: {
    key: "pension_revision_method",
    description:
      "How existing pensions are revised when a new pay commission is adopted (bulk revision)",
    values: {
      MULTIPLIER: "Old basic pension × pension_revision_multiplier",
      CONCORDANCE: "Notional pay fixed through the concordance table, then the pension formula",
      BETTER_OF_BOTH: "Whichever of the multiplier and the concordance gives more",
    },
  },
  dr_base: {
    key: "dr_base",
    description: "Base on which dearness relief is computed (docs/02 §8)",
    values: { FULL_BASIC_PLUS_ADDITIONAL: "Uncommuted basic pension plus additional pension" },
  },
} as const satisfies Record<string, OptionDef>;

export type OptionKey = keyof typeof OPTION_REGISTRY;
export type OptionValue<K extends OptionKey> = keyof (typeof OPTION_REGISTRY)[K]["values"] & string;

export function isOptionKey(key: string): key is OptionKey {
  return Object.prototype.hasOwnProperty.call(OPTION_REGISTRY, key);
}

/** Validates a configured option value; unknown codes block. */
export function assertOption<K extends OptionKey>(key: K, value: unknown): OptionValue<K> {
  const values: Record<string, string> = OPTION_REGISTRY[key].values;
  if (typeof value !== "string" || !Object.prototype.hasOwnProperty.call(values, value)) {
    return blocked(`UNKNOWN_OPTION:${key}:${String(value)}`);
  }
  return value as OptionValue<K>;
}
