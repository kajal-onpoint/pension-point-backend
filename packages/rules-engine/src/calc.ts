import { Decimal } from "decimal.js";
import { CalcBlockedError } from "./errors.js";
import { Trace, type CalcStep } from "./lineage.js";
import type { RuleSet } from "./rules.js";
import { roundAmount } from "./rounding.js";
import { ENGINE_VERSION } from "./version.js";

interface CalcBase {
  steps: CalcStep[];
  flags: string[];
  rule_revision_ids: string[];
  engine_version: string;
}

export type CalcResult<T> =
  | (CalcBase & { status: "OK"; outputs: T })
  | (CalcBase & { status: "BLOCKED"; blocked: string; outputs: Partial<T> });

/**
 * Runs a calculation body. A CalcBlockedError becomes a BLOCKED result that keeps the steps,
 * flags and partial outputs computed before the block, so the user sees how far it got.
 */
export function run<T>(body: (trace: Trace, partial: Partial<T>) => T): CalcResult<T> {
  const trace = new Trace();
  const partial: Partial<T> = {};
  const base = (): CalcBase => ({
    steps: trace.steps,
    flags: trace.flags,
    rule_revision_ids: trace.revisionIds(),
    engine_version: ENGINE_VERSION,
  });
  try {
    const outputs = body(trace, partial);
    return { status: "OK", outputs, ...base() };
  } catch (e) {
    if (e instanceof CalcBlockedError) {
      return { status: "BLOCKED", blocked: e.code, outputs: partial, ...base() };
    }
    throw e;
  }
}

/** Rounds per the active `rounding_rule` and returns the value with its parameter reference. */
export function roundBy(rules: RuleSet, value: Decimal) {
  const r = rules.option("rounding_rule");
  return { value: roundAmount(value, r.value), ref: r.ref };
}
