import { Decimal } from "decimal.js";
import { parseDate, compareYmd, type LeapDayRule } from "./dates.js";
import { blocked } from "./errors.js";
import type { ParamRef } from "./lineage.js";
import { assertOption, type OptionKey, type OptionValue } from "./options.js";

/**
 * A rule revision as the engine sees it (docs/06 `rule_revisions`). Rate tables are passed the
 * same way, with the table rows as `value` (see RATE_TABLE_RULE_KEYS).
 *
 * The caller decides which revisions are eligible (normally ACTIVE ones; CANDIDATE ones for a
 * what-if run). The engine only resolves by date and category.
 */
export interface RuleRevision {
  id: string;
  rule_key: string;
  /** null or absent = applies to every pension category */
  category?: string | null;
  value: unknown;
  effective_from: string;
  effective_to?: string | null;
}

/** Seed / `rate_tables.table_key` names mapped to the rule keys the engine reads. */
export const RATE_TABLE_RULE_KEYS: Readonly<Record<string, string>> = {
  COMMUTATION_FACTOR: "commutation_factor_table",
  ADDITIONAL_PENSION_SLABS: "additional_pension_slabs",
  ADDL_PENSION_SLABS: "additional_pension_slabs",
  DEATH_GRATUITY_SLABS: "death_gratuity_slabs",
  BREAK_TYPES: "break_types",
};

function covers(r: RuleRevision, eventDate: string): boolean {
  const ev = parseDate(eventDate, "event_date");
  if (compareYmd(ev, parseDate(r.effective_from, `${r.rule_key}.effective_from`)) < 0) return false;
  if (r.effective_to == null) return true;
  return compareYmd(ev, parseDate(r.effective_to, `${r.rule_key}.effective_to`)) <= 0;
}

/**
 * Picks the single revision of `ruleKey` in force on the statutory event date.
 * A category-specific revision wins over an all-category one. Two candidates at the same
 * specificity are a configuration error (RULE_REVISION_OVERLAP), never silently resolved.
 * Returns undefined when no revision covers the date.
 */
export function resolveRevision(
  revisions: readonly RuleRevision[],
  ruleKey: string,
  eventDate: string,
  category?: string | null,
): RuleRevision | undefined {
  const matching = revisions.filter((r) => r.rule_key === ruleKey && covers(r, eventDate));
  const specific = category == null ? [] : matching.filter((r) => r.category === category);
  const pool = specific.length > 0 ? specific : matching.filter((r) => r.category == null);
  if (pool.length > 1) return blocked(`RULE_REVISION_OVERLAP:${ruleKey}`);
  return pool[0];
}

type Lookup = (
  key: string,
) => { present: false } | { present: true; value: unknown; revisionId: string };

/**
 * The parameters available to one calculation. Lookups are lazy, so only the keys a
 * calculation actually uses are resolved and recorded in its lineage.
 *
 * Absent vs null: a key that is absent from the rule set and a key whose value is null both
 * block when the calculation needs it (`param`). `optional` lets a calculation fall back when
 * a key is absent (used only for keys added after older revisions, e.g.
 * `fp_enhanced_years_death_in_service`), but a present null still blocks.
 */
export class RuleSet {
  private readonly lookup: Lookup;
  private readonly cache = new Map<string, ParamRef | null>();

  private constructor(lookup: Lookup) {
    this.lookup = lookup;
  }

  /** Resolve from revisions by statutory event date (and pension category). */
  static fromRevisions(
    revisions: readonly RuleRevision[],
    ctx: { eventDate: string; category?: string | null },
  ): RuleSet {
    parseDate(ctx.eventDate, "event_date");
    return new RuleSet((key) => {
      const r = resolveRevision(revisions, key, ctx.eventDate, ctx.category);
      return r ? { present: true, value: r.value, revisionId: r.id } : { present: false };
    });
  }

  /** A flat parameter map, e.g. a golden-case fixture. Every value is tagged with `revisionId`. */
  static fromValues(values: Readonly<Record<string, unknown>>, revisionId = "fixture"): RuleSet {
    return new RuleSet((key) =>
      Object.prototype.hasOwnProperty.call(values, key)
        ? { present: true, value: values[key], revisionId }
        : { present: false },
    );
  }

  private get(key: string): ParamRef | null {
    if (!this.cache.has(key)) {
      const r = this.lookup(key);
      this.cache.set(key, r.present ? { key, value: r.value, revision_id: r.revisionId } : null);
    }
    return this.cache.get(key) ?? null;
  }

  has(key: string): boolean {
    return this.get(key) !== null;
  }

  /** Required parameter: blocks when absent or null. */
  param(key: string): ParamRef {
    const p = this.get(key);
    if (p === null || p.value === null || p.value === undefined)
      return blocked(`RULE_NOT_CONFIGURED:${key}`);
    return p;
  }

  /** Parameter that may be absent (returns undefined); a present null still blocks. */
  optional(key: string): ParamRef | undefined {
    if (!this.has(key)) return undefined;
    return this.param(key);
  }

  /** A parameter that may legitimately be unset (absent or null) without blocking, e.g. an optional cap. */
  configured(key: string): ParamRef | undefined {
    const p = this.get(key);
    return p === null || p.value === null || p.value === undefined ? undefined : p;
  }

  decimal(key: string): { value: Decimal; ref: ParamRef } {
    const ref = this.param(key);
    return { value: toDecimal(ref.value, key), ref };
  }

  option<K extends OptionKey>(key: K): { value: OptionValue<K>; ref: ParamRef } {
    const ref = this.param(key);
    return { value: assertOption(key, ref.value), ref };
  }

  /** The leap-day rule if configured; undefined lets date helpers block only when 29 Feb matters. */
  leapRule(): LeapDayRule | undefined {
    const ref = this.optional("leap_day_birthday_rule");
    return ref ? assertOption("leap_day_birthday_rule", ref.value) : undefined;
  }
}

export function toDecimal(v: unknown, key: string): Decimal {
  if (typeof v === "number" && Number.isFinite(v)) return new Decimal(String(v));
  if (typeof v === "string" && v.trim() !== "") {
    try {
      return new Decimal(v);
    } catch {
      return blocked(`INVALID_RULE_VALUE:${key}`);
    }
  }
  if (v instanceof Decimal) return v;
  return blocked(`INVALID_RULE_VALUE:${key}`);
}

/** Input amounts: numbers, numeric strings or Decimals. Floats are converted via their string form. */
export function toAmount(v: Decimal.Value | undefined | null, field: string): Decimal {
  if (v === undefined || v === null) return blocked(`INVALID_INPUT:${field}`);
  if (typeof v === "number" && !Number.isFinite(v)) return blocked(`INVALID_INPUT:${field}`);
  try {
    return new Decimal(typeof v === "number" ? String(v) : v);
  } catch {
    return blocked(`INVALID_INPUT:${field}`);
  }
}
