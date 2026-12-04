import { Decimal } from "decimal.js";
import { run, type CalcResult } from "./calc.js";
import { commutationStep, type CommutationInput, type CommutationOutput } from "./commutation.js";
import { blocked } from "./errors.js";
import { familyPensionStep, type DeathType, type FamilyPensionOutput } from "./family.js";
import {
  deathGratuityStep,
  netGratuityStep,
  retirementGratuityStep,
  serviceGratuityStep,
  type GratuityOutput,
  type NetGratuityInput,
} from "./gratuity.js";
import type { Trace } from "./lineage.js";
import { servicePensionStep, type ServicePensionOutput } from "./pension.js";
import { toAmount, type RuleSet } from "./rules.js";
import {
  pensionablePayStep,
  qualifyingServiceStep,
  type PensionablePayInput,
  type QualifyingServiceInput,
  type QualifyingServiceOutput,
} from "./service.js";

export interface CaseInput {
  category: string;
  /** derive QS from dates and breaks… */
  service?: QualifyingServiceInput;
  /** …or give it directly */
  qualifying_service_years?: Decimal.Value;
  half_year_units?: number;
  /** pay inputs (resolved by pensionable_pay_basis) or a pensionable pay already decided */
  pay?: PensionablePayInput;
  pensionable_pay?: Decimal.Value;
  dearness_allowance?: Decimal.Value;
  /** COMPASSIONATE only */
  sanctioned_amount?: Decimal.Value;
  commutation?: Omit<CommutationInput, "basic_pension">;
  /** provisional gratuity paid, recoveries from gratuity and amounts withheld */
  gratuity_deductions?: Omit<NetGratuityInput, "gratuity">;
  /** FAMILY only */
  death?: {
    date_of_death: string;
    employee_dob: string;
    death_type: DeathType;
    /** last pay for family pension; defaults to the pensionable pay */
    last_pay?: Decimal.Value;
    service_pension_admissible?: Decimal.Value;
  };
}

export interface CaseOutput {
  qualifying_service?: QualifyingServiceOutput;
  qualifying_service_years: Decimal;
  half_year_units?: number;
  pensionable_pay: Decimal;
  pension?: ServicePensionOutput;
  gratuity?: GratuityOutput;
  /** gratuity payable after provisional payment, recoveries and withholding */
  net_gratuity?: Decimal;
  commutation?: CommutationOutput;
  family_pension?: FamilyPensionOutput;
}

function caseBody(
  input: CaseInput,
  rules: RuleSet,
  trace: Trace,
  out: Partial<CaseOutput>,
): CaseOutput {
  const result = caseCore(input, rules, trace, out);
  if (input.gratuity_deductions && result.gratuity) {
    result.net_gratuity = netGratuityStep(
      { ...input.gratuity_deductions, gratuity: result.gratuity.gratuity },
      trace,
    );
  }
  return result;
}

function caseCore(
  input: CaseInput,
  rules: RuleSet,
  trace: Trace,
  out: Partial<CaseOutput>,
): CaseOutput {
  let qsYears: Decimal;
  let units = input.half_year_units;
  if (input.service) {
    const qs = qualifyingServiceStep(input.service, rules, trace);
    out.qualifying_service = qs;
    qsYears = new Decimal(qs.qualifying_service_years);
    units = qs.half_year_units;
  } else {
    qsYears = toAmount(input.qualifying_service_years, "qualifying_service_years");
  }
  out.qualifying_service_years = qsYears;
  if (units !== undefined) out.half_year_units = units;

  const pay =
    input.pensionable_pay !== undefined
      ? toAmount(input.pensionable_pay, "pensionable_pay")
      : pensionablePayStep(input.pay ?? {}, rules, trace);
  out.pensionable_pay = pay;
  const needUnits = (): number =>
    units === undefined ? blocked("INVALID_INPUT:half_year_units") : units;
  const gInput = () => {
    const g = { pensionable_pay: pay, half_year_units: needUnits() };
    return input.dearness_allowance === undefined
      ? g
      : { ...g, dearness_allowance: input.dearness_allowance };
  };

  if (input.category === "FAMILY") {
    const d = input.death ?? blocked("INVALID_INPUT:death");
    if (d.death_type === "IN_SERVICE") {
      out.gratuity = deathGratuityStep(gInput(), rules, trace);
    }
    let admissible = d.service_pension_admissible;
    if (
      admissible === undefined &&
      rules.param("fp_enhanced_cap_to_service_pension").value === true
    ) {
      const sp = servicePensionStep(
        { category: "SUPERANNUATION", qualifying_service_years: qsYears, pensionable_pay: pay },
        rules,
        trace,
      );
      if (!sp.eligible) {
        // Death in service: family pension can still be payable when QS is below pension minimum (gratuity-only service).
        // Capping enhanced FP to a notional service pension of zero would wipe the rate; skip the cap (docs/02 §5, Q-07).
        if (d.death_type === "IN_SERVICE") {
          trace.flag("SERVICE_PENSION_NOT_ADMISSIBLE_FP_UNCAPPED");
        } else {
          return blocked("INVALID_INPUT:service_pension_admissible");
        }
      } else {
        admissible = sp.basic_pension;
      }
    }
    const fpInput = {
      last_pay: d.last_pay ?? pay,
      date_of_death: d.date_of_death,
      employee_dob: d.employee_dob,
      death_type: d.death_type,
    };
    out.family_pension = familyPensionStep(
      admissible === undefined ? fpInput : { ...fpInput, service_pension_admissible: admissible },
      rules,
      trace,
    );
    return out as CaseOutput;
  }

  const pInput = {
    category: input.category,
    qualifying_service_years: qsYears,
    pensionable_pay: pay,
  };
  const pension = servicePensionStep(
    input.sanctioned_amount === undefined
      ? pInput
      : { ...pInput, sanctioned_amount: input.sanctioned_amount },
    rules,
    trace,
  );
  out.pension = pension;
  if (!pension.eligible) {
    // Gratuity-only case: check the rule exists before asking for inputs.
    rules.option("service_gratuity_rule");
    out.gratuity = serviceGratuityStep(gInput(), rules, trace);
    return out as CaseOutput;
  }
  out.gratuity = retirementGratuityStep(gInput(), rules, trace);
  if (input.commutation) {
    out.commutation = commutationStep(
      { ...input.commutation, basic_pension: pension.basic_pension },
      rules,
      trace,
    );
  }
  return out as CaseOutput;
}

/**
 * Full case calculation: QS → pensionable pay → pension (or family pension) → gratuity →
 * commutation, with one lineage. Returns BLOCKED with partial outputs when a rule is missing.
 */
export function calculateCase(input: CaseInput, rules: RuleSet): CalcResult<CaseOutput> {
  return run<CaseOutput>((t, partial) => caseBody(input, rules, t, partial));
}
