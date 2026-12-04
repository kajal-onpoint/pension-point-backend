import { Decimal } from "decimal.js";
import { roundBy, run, type CalcResult } from "./calc.js";
import { blocked } from "./errors.js";
import type { ParamRef, Trace } from "./lineage.js";
import { toAmount, type RuleSet } from "./rules.js";

export interface GratuityInput {
  pensionable_pay: Decimal.Value;
  half_year_units: number;
  /** needed when gratuity_emoluments_basis = BASIC_PLUS_DA */
  dearness_allowance?: Decimal.Value;
}

export type GratuityCap = "NONE" | "MULTIPLIER" | "CEILING";

export interface GratuityOutput {
  emoluments: Decimal;
  units_used: number;
  formula_amount: Decimal;
  multiplier_cap_amount?: Decimal;
  gratuity: Decimal;
  capped_by: GratuityCap;
}

function units(input: GratuityInput): number {
  if (!Number.isInteger(input.half_year_units) || input.half_year_units < 0) {
    return blocked("INVALID_INPUT:half_year_units");
  }
  return input.half_year_units;
}

/** Emoluments for gratuity per `gratuity_emoluments_basis` (Q-04). */
export function emolumentsStep(input: GratuityInput, rules: RuleSet, trace: Trace): Decimal {
  const pay = toAmount(input.pensionable_pay, "pensionable_pay");
  const basis = rules.option("gratuity_emoluments_basis");
  let em = pay;
  const inputs: Record<string, Decimal> = { pensionable_pay: pay };
  if (basis.value === "BASIC_PLUS_DA") {
    inputs.dearness_allowance = toAmount(input.dearness_allowance, "dearness_allowance");
    em = pay.plus(inputs.dearness_allowance);
  }
  trace.step({
    id: "gratuity_emoluments",
    label: "Emoluments for gratuity",
    formula: basis.value === "BASIC" ? "pensionable pay" : "pensionable pay + DA",
    inputs,
    params: [basis.ref],
    result: em,
  });
  return em;
}

function applyCeiling(
  amount: Decimal,
  rules: RuleSet,
  trace: Trace,
  current: GratuityCap,
): { gratuity: Decimal; capped_by: GratuityCap } {
  const ceiling = rules.decimal("gratuity_ceiling");
  const capped = amount.gt(ceiling.value);
  const gratuity = capped ? ceiling.value : amount;
  trace.step({
    id: "gratuity_ceiling",
    label: "Gratuity after monetary ceiling",
    formula: "MIN(amount, gratuity_ceiling)",
    inputs: { amount },
    params: [ceiling.ref],
    result: gratuity,
  });
  if (capped) trace.flag("GRATUITY_CEILING_APPLIED");
  return { gratuity, capped_by: capped ? "CEILING" : current };
}

/** Retirement gratuity (docs/02 §6.1). */
export function retirementGratuityStep(
  input: GratuityInput,
  rules: RuleSet,
  trace: Trace,
): GratuityOutput {
  const u = units(input);
  const em = emolumentsStep(input, rules, trace);
  const rate = rules.decimal("gratuity_rate_per_half_year");
  const maxU = rules.decimal("gratuity_max_half_years");
  const mult = rules.decimal("gratuity_multiplier_cap");
  const used = Math.min(u, maxU.value.toNumber());
  const formula = roundBy(rules, em.times(rate.value).times(used));
  trace.step({
    id: "gratuity_formula",
    label: "Gratuity by formula",
    formula:
      "emoluments × gratuity_rate_per_half_year × MIN(half_year_units, gratuity_max_half_years)",
    inputs: { emoluments: em, half_year_units: u, units_used: used },
    params: [rate.ref, maxU.ref, formula.ref],
    result: formula.value,
  });
  const multCap = roundBy(rules, em.times(mult.value)).value;
  let amount = formula.value;
  let cappedBy: GratuityCap = "NONE";
  if (multCap.lt(amount)) {
    amount = multCap;
    cappedBy = "MULTIPLIER";
    trace.flag("GRATUITY_MULTIPLIER_CAP_APPLIED");
  }
  trace.step({
    id: "gratuity_multiplier_cap",
    label: "Gratuity multiplier cap",
    formula: "MIN(formula amount, emoluments × gratuity_multiplier_cap)",
    inputs: { formula_amount: formula.value, multiplier_cap_amount: multCap },
    params: [mult.ref],
    result: amount,
  });
  const c = applyCeiling(amount, rules, trace, cappedBy);
  return {
    emoluments: em,
    units_used: used,
    formula_amount: formula.value,
    multiplier_cap_amount: multCap,
    gratuity: c.gratuity,
    capped_by: c.capped_by,
  };
}

export function calculateRetirementGratuity(
  input: GratuityInput,
  rules: RuleSet,
): CalcResult<GratuityOutput> {
  return run((t) => retirementGratuityStep(input, rules, t));
}

/** Service gratuity when QS is below the pension minimum (`service_gratuity_rule`). */
export function serviceGratuityStep(
  input: GratuityInput,
  rules: RuleSet,
  trace: Trace,
): GratuityOutput {
  const rule = rules.option("service_gratuity_rule");
  const u = units(input);
  const em = emolumentsStep(input, rules, trace);
  // HALF_MONTH_EMOLUMENTS_PER_HALF_YEAR is the only option today.
  const amount = roundBy(rules, em.times(u).div(2));
  trace.step({
    id: "service_gratuity",
    label: "Service gratuity",
    formula: "½ × emoluments × completed half-year units",
    inputs: { emoluments: em, half_year_units: u },
    params: [rule.ref, amount.ref],
    result: amount.value,
  });
  const c = applyCeiling(amount.value, rules, trace, "NONE");
  return {
    emoluments: em,
    units_used: u,
    formula_amount: amount.value,
    gratuity: c.gratuity,
    capped_by: c.capped_by,
  };
}

export function calculateServiceGratuity(
  input: GratuityInput,
  rules: RuleSet,
): CalcResult<GratuityOutput> {
  return run((t) => serviceGratuityStep(input, rules, t));
}

interface DeathSlab {
  qs_from_years: number;
  qs_to_years: number | null;
  multiple_of_emoluments?: number;
  per_half_year?: number;
  max_multiple?: number;
}

function readSlabs(ref: ParamRef): DeathSlab[] {
  const v = ref.value;
  if (!Array.isArray(v) || v.length === 0) return blocked(`INVALID_RULE_VALUE:${ref.key}`);
  return v as DeathSlab[];
}

/**
 * Death gratuity (docs/02 §6.2): slab by qualifying service years. A slab is either a fixed
 * multiple of emoluments, or a per-half-year multiple with a maximum multiple.
 */
export function deathGratuityStep(
  input: GratuityInput,
  rules: RuleSet,
  trace: Trace,
): GratuityOutput {
  const u = units(input);
  const em = emolumentsStep(input, rules, trace);
  const ref = rules.param("death_gratuity_slabs");
  const years = new Decimal(u).div(2);
  const slab = readSlabs(ref).find(
    (s) => years.gte(s.qs_from_years) && (s.qs_to_years == null || years.lt(s.qs_to_years)),
  );
  if (!slab) return blocked("RULE_NOT_CONFIGURED:death_gratuity_slabs");
  let raw: Decimal;
  let formula: string;
  if (typeof slab.multiple_of_emoluments === "number") {
    raw = em.times(new Decimal(String(slab.multiple_of_emoluments)));
    formula = `emoluments × ${slab.multiple_of_emoluments}`;
  } else if (typeof slab.per_half_year === "number" && typeof slab.max_multiple === "number") {
    const per = new Decimal(String(slab.per_half_year));
    const multiple = Decimal.min(per.times(u), new Decimal(String(slab.max_multiple)));
    raw = em.times(multiple);
    formula = `emoluments × MIN(${slab.per_half_year} × half_year_units, ${slab.max_multiple})`;
  } else {
    return blocked(`INVALID_RULE_VALUE:${ref.key}`);
  }
  const amount = roundBy(rules, raw);
  trace.step({
    id: "death_gratuity",
    label: "Death gratuity",
    formula,
    inputs: { emoluments: em, half_year_units: u, qs_years: years },
    params: [ref, amount.ref],
    result: amount.value,
  });
  const c = applyCeiling(amount.value, rules, trace, "NONE");
  return {
    emoluments: em,
    units_used: u,
    formula_amount: amount.value,
    gratuity: c.gratuity,
    capped_by: c.capped_by,
  };
}

export function calculateDeathGratuity(
  input: GratuityInput,
  rules: RuleSet,
): CalcResult<GratuityOutput> {
  return run((t) => deathGratuityStep(input, rules, t));
}

export interface NetGratuityInput {
  gratuity: Decimal.Value;
  provisional_gratuity_paid?: Decimal.Value;
  recoveries_from_gratuity?: Decimal.Value[];
  withheld_gratuity?: Decimal.Value;
}

/** docs/02 §6.3. A negative result blocks: recoveries must not exceed the gratuity. */
export function netGratuityStep(input: NetGratuityInput, trace: Trace): Decimal {
  const g = toAmount(input.gratuity, "gratuity");
  const prov = toAmount(input.provisional_gratuity_paid ?? 0, "provisional_gratuity_paid");
  const rec = (input.recoveries_from_gratuity ?? []).reduce<Decimal>(
    (a, r, i) => a.plus(toAmount(r, `recoveries_from_gratuity[${i}]`)),
    new Decimal(0),
  );
  const wh = toAmount(input.withheld_gratuity ?? 0, "withheld_gratuity");
  const net = g.minus(prov).minus(rec).minus(wh);
  if (net.isNegative()) return blocked("NET_GRATUITY_NEGATIVE");
  trace.step({
    id: "net_gratuity",
    label: "Net gratuity payable",
    formula: "gratuity − provisional paid − recoveries − withheld",
    inputs: { gratuity: g, provisional_gratuity_paid: prov, recoveries: rec, withheld: wh },
    result: net,
  });
  return net;
}

export function calculateNetGratuity(
  input: NetGratuityInput,
): CalcResult<{ net_gratuity: Decimal }> {
  return run((t) => ({ net_gratuity: netGratuityStep(input, t) }));
}
