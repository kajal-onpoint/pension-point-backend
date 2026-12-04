/**
 * Builds the rules-engine input from a case record and summarises the result. Pure, so it is
 * unit-tested without a database. No pension figure is computed here: the engine does that
 * from rule revisions (CLAUDE.md §2.2, §2.3).
 */
import { Decimal, type CaseInput as EngineCaseInput } from "@pp/rules-engine";
import { payRowTotal, type CaseDetails } from "@pp/shared";

export interface CaseRecord {
  category: string;
  date_of_birth: string;
  date_of_joining: string;
  event_date: string;
  pay: { last_pay?: string | number; monthly_pay?: (string | number)[] | null };
  service: { breaks?: { from: string; to: string; type: string }[] };
  commutation_pct: string | null;
  commutation_payment_date: string | null;
  family: { death_type?: "IN_SERVICE" | "AFTER_RETIREMENT"; date_of_death?: string };
}

/**
 * Break type used for a service period marked non-qualifying (e.g. service in a non-pensionable
 * post). It must exist in the tenant's `break_types` rate table; the engine blocks otherwise.
 */
export const NON_QUALIFYING_PERIOD_BREAK = "OTHER";

const positive = (v: number | null | undefined): v is number => typeof v === "number" && v > 0;

/**
 * Engine input from the case and its full intake (story 1.10). Without details it falls back to
 * the compact demo fields (last pay for every month), so older cases still calculate.
 */
export function engineInput(c: CaseRecord, d: CaseDetails = {}): EngineCaseInput {
  const s = d.service ?? {};
  const pay = d.pay ?? {};

  // Qualifying service starts at the first appointment in qualifying service.
  const firstAppt = s.dateOfFirstAppointment;
  const doj = firstAppt && firstAppt < c.date_of_joining ? firstAppt : c.date_of_joining;
  const breaks = [
    ...(s.breaks ?? [])
      .filter((b) => !b.condoned)
      .map((b) => ({ from: b.fromDate, to: b.toDate, type: b.breakType })),
    ...(s.periods ?? [])
      .filter((p) => !p.qualifying)
      .map((p) => ({ from: p.fromDate, to: p.toDate, type: NON_QUALIFYING_PERIOD_BREAK })),
  ];
  const legacyBreaks = c.service.breaks ?? [];
  const allBreaks = d.service ? breaks : legacyBreaks;
  const added =
    positive(s.addedYears) || positive(s.addedMonths) || positive(s.addedDays)
      ? { years: s.addedYears ?? 0, months: s.addedMonths ?? 0, days: s.addedDays ?? 0 }
      : undefined;

  // Pay: emoluments at retirement and the averaging window, oldest month first.
  const retirementPay = payRowTotal(pay);
  const lastPay: string | number = retirementPay > 0 ? retirementPay : (c.pay.last_pay ?? 0);
  const rows = [...(pay.months ?? [])].sort((a, b) => a.month.localeCompare(b.month));
  const monthly: (string | number)[] =
    rows.length > 0
      ? rows.map((m) => payRowTotal(m))
      : c.pay.monthly_pay?.length === 10
        ? c.pay.monthly_pay
        : Array<string | number>(10).fill(lastPay);

  const input: EngineCaseInput = {
    category: c.category,
    service: {
      date_of_joining: doj,
      date_of_retirement: c.event_date,
      ...(allBreaks.length ? { breaks: allBreaks } : {}),
      ...(added ? { added_service: added } : {}),
    },
    pay: { last_pay: lastPay, monthly_pay: monthly },
  };
  if (positive(pay.daAmount)) input.dearness_allowance = pay.daAmount;

  if (c.category === "FAMILY") {
    input.death = {
      date_of_death: c.family.date_of_death ?? c.event_date,
      employee_dob: c.date_of_birth,
      death_type: d.family?.deathType ?? c.family.death_type ?? "IN_SERVICE",
    };
  } else if (d.commutation?.opted !== false && c.commutation_pct && Number(c.commutation_pct) > 0) {
    input.commutation = {
      requested_pct: c.commutation_pct,
      date_of_birth: c.date_of_birth,
      reference_date: c.event_date,
      ...(c.commutation_payment_date ? { payment_date: c.commutation_payment_date } : {}),
    };
  }

  const g = d.gratuity ?? {};
  const fromGratuity = (d.recoveries ?? [])
    .filter((r) => r.fromSource === "GRATUITY" && r.balanceAmount > 0)
    .map((r) => r.balanceAmount);
  if (positive(g.provisionalPaidAmount) || positive(g.withheldAmount) || fromGratuity.length) {
    input.gratuity_deductions = {
      ...(positive(g.provisionalPaidAmount)
        ? { provisional_gratuity_paid: g.provisionalPaidAmount }
        : {}),
      ...(fromGratuity.length ? { recoveries_from_gratuity: fromGratuity } : {}),
      ...(positive(g.withheldAmount) ? { withheld_gratuity: g.withheldAmount } : {}),
    };
  }
  return input;
}

/** Headline figures for lists, conditions (calc.*) and hooks. Strings, never floats. */
export interface CalcSummary {
  qualifying_service_years: string | null;
  half_year_units: number | null;
  pensionable_pay: string | null;
  basic_pension: string | null;
  gratuity: string | null;
  net_gratuity: string | null;
  commutation_lump_sum: string | null;
  commuted_portion: string | null;
  residual_pension: string | null;
  reduction_from: string | null;
  restoration_date: string | null;
  enhanced_family_pension: string | null;
  ordinary_family_pension: string | null;
  enhanced_until: string | null;
}

const s = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  if (v instanceof Decimal) return v.toString();
  if (typeof v === "object") {
    try {
      const asDec = new Decimal(v as Decimal.Value);
      return asDec.toString();
    } catch {
      return null;
    }
  }
  return String(v);
};

/** Engine outputs hold Decimal instances; JSON and summaries need plain strings. */
export function serialiseEngineOutputs<T>(outputs: T): T {
  return JSON.parse(
    JSON.stringify(outputs, (_key, v) => (v instanceof Decimal ? v.toString() : v)),
  ) as T;
}

export function summarise(outputs: Record<string, unknown>): CalcSummary {
  const o = outputs as {
    qualifying_service_years?: unknown;
    half_year_units?: number;
    pensionable_pay?: unknown;
    pension?: { basic_pension?: unknown; eligible?: boolean };
    gratuity?: { gratuity?: unknown };
    net_gratuity?: unknown;
    commutation?: {
      lump_sum?: unknown;
      commuted_portion?: unknown;
      residual_pension?: unknown;
      reduction_from?: string;
      restoration_date?: string;
    };
    family_pension?: { enhanced_fp?: unknown; ordinary_fp?: unknown; enhanced_until?: string };
  };
  return {
    qualifying_service_years: s(o.qualifying_service_years),
    half_year_units: o.half_year_units ?? null,
    pensionable_pay: s(o.pensionable_pay),
    basic_pension:
      o.pension?.eligible === false
        ? "0"
        : s(o.pension?.basic_pension ?? o.family_pension?.enhanced_fp),
    gratuity: s(o.gratuity?.gratuity),
    net_gratuity: s(o.net_gratuity ?? o.gratuity?.gratuity),
    commutation_lump_sum: s(o.commutation?.lump_sum),
    commuted_portion: s(o.commutation?.commuted_portion),
    residual_pension: s(o.commutation?.residual_pension),
    reduction_from: o.commutation?.reduction_from ?? null,
    restoration_date: o.commutation?.restoration_date ?? null,
    enhanced_family_pension: s(o.family_pension?.enhanced_fp),
    ordinary_family_pension: s(o.family_pension?.ordinary_fp),
    enhanced_until: o.family_pension?.enhanced_until ?? null,
  };
}
