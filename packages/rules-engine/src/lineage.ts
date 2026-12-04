import { Decimal } from "decimal.js";

/** A rule parameter as used by one step: key, value and the revision it came from. */
export interface ParamRef {
  key: string;
  value: unknown;
  revision_id: string;
}

/** One line of calculation lineage (CLAUDE.md §2.3): inputs, parameters, formula, result. */
export interface CalcStep {
  id: string;
  label: string;
  formula: string;
  inputs: Record<string, string>;
  params: ParamRef[];
  result: string;
  note?: string;
}

export type StepValue = Decimal | string | number | boolean | null;

function show(v: StepValue): string {
  if (v instanceof Decimal) return v.toString();
  return String(v);
}

/** Collects steps, flags and the revision IDs used during one calculation. */
export class Trace {
  readonly steps: CalcStep[] = [];
  readonly flags: string[] = [];

  step(s: {
    id: string;
    label: string;
    formula: string;
    inputs?: Record<string, StepValue>;
    params?: ParamRef[];
    result: StepValue;
    note?: string;
  }): void {
    const inputs: Record<string, string> = {};
    for (const [k, v] of Object.entries(s.inputs ?? {})) inputs[k] = show(v);
    const step: CalcStep = {
      id: s.id,
      label: s.label,
      formula: s.formula,
      inputs,
      params: s.params ?? [],
      result: show(s.result),
    };
    if (s.note !== undefined) step.note = s.note;
    this.steps.push(step);
  }

  flag(code: string): void {
    if (!this.flags.includes(code)) this.flags.push(code);
  }

  revisionIds(): string[] {
    const ids = new Set<string>();
    for (const s of this.steps) for (const p of s.params) ids.add(p.revision_id);
    return [...ids].sort();
  }
}
