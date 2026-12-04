import { Decimal } from "decimal.js";
import { addDays, compareYmd, formatDate, parseDate } from "./dates.js";

/**
 * Pay commissions as data (brief Part 2 §2.1, Part 3 §3.2). A commission is a dated pay structure:
 *   SCALE        5th PC style time scales, written "5500-175-9000" (start-increment-end, stages may repeat)
 *   PAY_BAND_GP  6th PC style pay band (min..max) plus a grade pay
 *   PAY_MATRIX   7th PC style matrix: each level is a column of cells
 * An 8th commission is one more record, never a code change. Used to validate the pay entered on a
 * case, to pick the structure in force on a date, and to fix pay in a new commission (fitment).
 *
 * Pure: no I/O. Amounts are whole rupees; arithmetic goes through decimal.js.
 */
export type PayStructureType = "SCALE" | "PAY_BAND_GP" | "PAY_MATRIX";

export interface PayLevel {
  /** "S-20", "PB-2/4400", "5500-9000" ... unique within the commission */
  code: string;
  label?: string | null;
  /** SCALE: "start-inc-stage-inc-end" */
  scale?: string | null;
  /** PAY_BAND_GP */
  band?: string | null;
  band_min?: number | null;
  band_max?: number | null;
  grade_pay?: number | null;
  /** PAY_MATRIX: cells, ascending */
  cells?: number[] | null;
}

export interface Fitment {
  /** multiply the old pay (basic + grade pay) by this factor */
  factor: number;
  /** PAY_BAND_GP: round the pay in band up to a multiple of this (6th PC: 10) */
  round_up_to?: number | null;
}

export interface ConcordanceRow {
  from_level: string;
  to_level: string;
}

export interface PayCommission {
  code: string;
  name: string;
  structure_type: PayStructureType;
  effective_from: string;
  effective_to?: string | null;
  levels: PayLevel[];
  fitment?: Fitment | null;
  /** level map from the commission before this one (concordance_from) */
  concordance_from?: string | null;
  concordance?: ConcordanceRow[] | null;
}

const cmp = (a: string, b: string) => compareYmd(parseDate(a), parseDate(b));
const maxDate = (a: string, b: string) => (cmp(a, b) >= 0 ? a : b);
const dayBefore = (s: string) => formatDate(addDays(parseDate(s), -1));

// ---------------------------------------------------------------- scales

/** Parses "2550-55-2660-60-3200" into start and stages. Returns null when malformed. */
export function parseScale(
  s: string,
): { start: number; stages: { inc: number; to: number }[] } | null {
  const parts = s
    .split("-")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  if (parts.length < 3 || parts.length % 2 === 0) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n <= 0)) return null;
  const start = nums[0]!;
  const stages: { inc: number; to: number }[] = [];
  let at = start;
  for (let i = 1; i < nums.length; i += 2) {
    const inc = nums[i]!;
    const to = nums[i + 1]!;
    if (to <= at || (to - at) % inc !== 0) return null;
    stages.push({ inc, to });
    at = to;
  }
  return { start, stages };
}

/** Every pay point on a scale, ascending. */
export function scalePoints(s: string): number[] {
  const p = parseScale(s);
  if (!p) return [];
  const out = [p.start];
  let at = p.start;
  for (const st of p.stages) {
    while (at < st.to) {
      at += st.inc;
      out.push(at);
    }
  }
  return out;
}

// ---------------------------------------------------------------- matrix

/**
 * Cells of a matrix level built the way pay matrices are: each cell is the previous one raised by
 * the increment rate and rounded up to a multiple (7th PC: 3%, next 100). The rate and rounding are
 * the commission's data, passed in by the caller.
 */
export function matrixCells(entry: number, count: number, rate: number, roundTo: number): number[] {
  const out: number[] = [entry];
  let cur = new Decimal(entry);
  for (let i = 1; i < count; i++) {
    cur = cur
      .mul(new Decimal(1).add(rate))
      .div(roundTo)
      .toDecimalPlaces(0, Decimal.ROUND_UP)
      .mul(roundTo);
    out.push(cur.toNumber());
  }
  return out;
}

// ---------------------------------------------------------------- validation

export type PayCheckCode =
  | "UNKNOWN_LEVEL"
  | "NOT_ON_SCALE"
  | "OUTSIDE_BAND"
  | "GRADE_PAY_MISMATCH"
  | "NOT_A_CELL"
  | "MALFORMED_LEVEL";

/** Checks the pay entered on a case against the level it claims. null = the pay fits. */
export function checkPay(
  pc: PayCommission,
  levelCode: string,
  pay: { basic: number; grade_pay?: number | null },
): PayCheckCode | null {
  const level = pc.levels.find((l) => l.code === levelCode);
  if (!level) return "UNKNOWN_LEVEL";
  switch (pc.structure_type) {
    case "SCALE": {
      const pts = level.scale ? scalePoints(level.scale) : [];
      if (pts.length === 0) return "MALFORMED_LEVEL";
      return pts.includes(pay.basic) ? null : "NOT_ON_SCALE";
    }
    case "PAY_BAND_GP": {
      if (level.band_min == null || level.band_max == null) return "MALFORMED_LEVEL";
      if (pay.basic < level.band_min || pay.basic > level.band_max) return "OUTSIDE_BAND";
      if (level.grade_pay != null && pay.grade_pay != null && pay.grade_pay !== level.grade_pay)
        return "GRADE_PAY_MISMATCH";
      return null;
    }
    case "PAY_MATRIX": {
      if (!level.cells?.length) return "MALFORMED_LEVEL";
      return level.cells.includes(pay.basic) ? null : "NOT_A_CELL";
    }
  }
}

/** Structural problems in a commission record, as messages (used when an admin saves one). */
export function validatePayCommission(pc: PayCommission): string[] {
  const errs: string[] = [];
  const codes = pc.levels.map((l) => l.code);
  const dup = codes.find((c, i) => codes.indexOf(c) !== i);
  if (dup) errs.push(`duplicate level ${dup}`);
  for (const l of pc.levels) {
    if (pc.structure_type === "SCALE" && (!l.scale || !parseScale(l.scale)))
      errs.push(`level ${l.code}: scale must look like 5500-175-9000`);
    if (pc.structure_type === "PAY_BAND_GP") {
      if (l.band_min == null || l.band_max == null || l.band_min > l.band_max)
        errs.push(`level ${l.code}: band minimum and maximum are required`);
      if (l.grade_pay == null) errs.push(`level ${l.code}: grade pay is required`);
    }
    if (pc.structure_type === "PAY_MATRIX") {
      const c = l.cells ?? [];
      if (c.length === 0) errs.push(`level ${l.code}: cells are required`);
      if (c.some((v, i) => i > 0 && v <= c[i - 1]!))
        errs.push(`level ${l.code}: cells must be ascending`);
    }
  }
  if (pc.effective_to && cmp(pc.effective_to, pc.effective_from) < 0)
    errs.push("effective_to is before effective_from");
  return errs;
}

// ---------------------------------------------------------------- resolution

/** The commission in force on a date (the latest one started on or before it). */
export function payCommissionOn<T extends Pick<PayCommission, "effective_from" | "effective_to">>(
  list: readonly T[],
  date: string,
): T | undefined {
  return [...list]
    .filter(
      (p) =>
        cmp(p.effective_from, date) <= 0 && (!p.effective_to || cmp(date, p.effective_to) <= 0),
    )
    .sort((a, b) => cmp(b.effective_from, a.effective_from))[0];
}

export interface BaselinePayCommissionInput extends PayCommission {
  /** state GR that brought it in; null = always in force from its own date */
  gr_id?: string | null;
}

export type PayCommissionState = "IN_FORCE" | "NOT_ADOPTED";

export interface ComposedPayCommission extends PayCommission {
  source: "BASELINE" | "TENANT";
  gr_id?: string | null;
  state: PayCommissionState;
  /** state-wide date, before the tenant's adoption moved it */
  statewide_from: string;
}

/**
 * The tenant's view of the pay commissions (same model as composeTenantRevisions):
 * - a commission linked to a state GR is in force for the tenant only once that GR is adopted, from
 *   the later of its own date and the adoption date;
 * - a tenant's own commission with the same code replaces the baseline one;
 * - each in-force commission ends the day before the next one starts.
 */
export function composeTenantPayCommissions(
  baseline: readonly BaselinePayCommissionInput[],
  adoptions: ReadonlyMap<string, string>,
  tenant: readonly PayCommission[] = [],
): ComposedPayCommission[] {
  const own = new Map(tenant.map((t) => [t.code, t]));
  const all: ComposedPayCommission[] = [];
  for (const b of baseline) {
    if (own.has(b.code)) continue;
    let state: PayCommissionState = "IN_FORCE";
    let from = b.effective_from;
    if (b.gr_id) {
      const at = adoptions.get(b.gr_id);
      if (at === undefined) state = "NOT_ADOPTED";
      else from = maxDate(b.effective_from, at);
    }
    all.push({
      ...b,
      effective_from: from,
      source: "BASELINE",
      state,
      statewide_from: b.effective_from,
    });
  }
  for (const t of tenant)
    all.push({
      ...t,
      source: "TENANT",
      gr_id: null,
      state: "IN_FORCE",
      statewide_from: t.effective_from,
    });

  const live = all
    .filter((p) => p.state === "IN_FORCE")
    .sort((a, b) => cmp(a.effective_from, b.effective_from));
  for (let i = 0; i < live.length; i++) {
    const next = live[i + 1];
    const handOver = next ? dayBefore(next.effective_from) : null;
    const own = live[i]!.effective_to ?? null;
    live[i]!.effective_to = handOver && (!own || cmp(handOver, own) < 0) ? handOver : own;
  }
  return all.sort((a, b) => cmp(a.statewide_from, b.statewide_from));
}

// ---------------------------------------------------------------- fitment

export interface FitmentStep {
  text: string;
  value: number | string;
}

export interface FitmentResult {
  level: string;
  basic: number;
  grade_pay: number | null;
  steps: FitmentStep[];
  /** the pay went past the top of the level; the top cell/band maximum was used */
  capped: boolean;
}

export type FitmentError = "NO_FITMENT" | "NO_CONCORDANCE" | "UNKNOWN_LEVEL" | "MALFORMED_LEVEL";

/**
 * Fixes pay in a new commission from the pay in the previous one: (basic + grade pay) × factor, then
 * the level from the concordance and the first cell (or band amount rounded up) not below it.
 */
export function fitPay(
  from: { level: string; basic: number; grade_pay?: number | null },
  to: PayCommission,
): FitmentResult | FitmentError {
  if (!to.fitment) return "NO_FITMENT";
  const map = to.concordance?.find((c) => c.from_level === from.level);
  if (!map) return "NO_CONCORDANCE";
  const level = to.levels.find((l) => l.code === map.to_level);
  if (!level) return "UNKNOWN_LEVEL";
  const old = new Decimal(from.basic).add(from.grade_pay ?? 0);
  const raised = old.mul(to.fitment.factor).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const steps: FitmentStep[] = [
    { text: "Existing pay (basic + grade pay)", value: old.toNumber() },
    { text: `× fitment factor ${to.fitment.factor}`, value: raised.toNumber() },
    { text: "Level by concordance", value: level.code },
  ];
  switch (to.structure_type) {
    case "PAY_MATRIX": {
      const cells = level.cells ?? [];
      if (!cells.length) return "MALFORMED_LEVEL";
      const cell = cells.find((c) => c >= raised.toNumber());
      const basic = cell ?? cells[cells.length - 1]!;
      steps.push({ text: "First cell not below it", value: basic });
      return { level: level.code, basic, grade_pay: null, steps, capped: cell === undefined };
    }
    case "PAY_BAND_GP": {
      if (level.band_min == null || level.band_max == null) return "MALFORMED_LEVEL";
      const r = to.fitment.round_up_to ?? 1;
      let band = raised.div(r).toDecimalPlaces(0, Decimal.ROUND_UP).mul(r).toNumber();
      band = Math.max(band, level.band_min);
      const capped = band > level.band_max;
      if (capped) band = level.band_max;
      steps.push({ text: `Pay in band (rounded up to ${r}, within the band)`, value: band });
      steps.push({ text: "Grade pay", value: level.grade_pay ?? 0 });
      return { level: level.code, basic: band, grade_pay: level.grade_pay ?? null, steps, capped };
    }
    case "SCALE": {
      const pts = level.scale ? scalePoints(level.scale) : [];
      if (!pts.length) return "MALFORMED_LEVEL";
      const pt = pts.find((p) => p >= raised.toNumber());
      const basic = pt ?? pts[pts.length - 1]!;
      steps.push({ text: "First stage not below it", value: basic });
      return { level: level.code, basic, grade_pay: null, steps, capped: pt === undefined };
    }
  }
}
