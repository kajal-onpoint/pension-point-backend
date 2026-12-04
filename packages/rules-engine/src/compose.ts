import { addDays, compareYmd, formatDate, parseDate } from "./dates.js";
import type { RuleRevision } from "./rules.js";

/**
 * ADR-005 §5 / D-18: the revision set one tenant may use, built from
 *   1. the platform baseline (every revision, with the GR that created it),
 *   2. the tenant's GR adoptions (which GRs it adopted, and from which date),
 *   3. the tenant's own ACTIVE override revisions.
 *
 * Pure: the API loads the rows and the engine resolves by statutory event date afterwards.
 */
export interface BaselineRevisionInput extends RuleRevision {
  /** platform GR that created the revision; null = statutory base rule, always in force */
  gr_id?: string | null;
}

export interface GrAdoptionInput {
  gr_id: string;
  /** the tenant's own effective date for the GR (default: the GR's statewide date) */
  effective_from: string;
}

export type RevisionSource = "BASELINE" | "TENANT";

export interface ComposedRevision extends RuleRevision {
  source: RevisionSource;
  gr_id?: string | null;
}

const groupKey = (r: RuleRevision) => `${r.rule_key}|${r.category ?? "*"}`;
const cmp = (a: string, b: string) => compareYmd(parseDate(a), parseDate(b));
const dayBefore = (s: string) => formatDate(addDays(parseDate(s), -1));
const dayAfter = (s: string) => formatDate(addDays(parseDate(s), 1));
const maxDate = (a: string, b: string) => (cmp(a, b) >= 0 ? a : b);

/**
 * Applies adoptions to one key's chain of baseline revisions.
 *
 * - A revision whose GR the tenant has not adopted (or declined) is left out, so the previous
 *   revision stays in force for this tenant.
 * - An adopted revision starts on the later of its own date and the tenant's adoption date.
 * - The revisions of a chain hand over to each other: a revision whose end date is the day
 *   before another revision's start (or open) ends the day before the next included one starts.
 *   A genuine end date (a rule that lapsed) is kept.
 */
function adoptChain(
  chain: BaselineRevisionInput[],
  adopted: ReadonlyMap<string, string>,
): ComposedRevision[] {
  const sorted = [...chain].sort((a, b) => cmp(a.effective_from, b.effective_from));
  const starts = new Set(sorted.map((r) => r.effective_from));
  const handsOver = (r: BaselineRevisionInput) =>
    r.effective_to == null || starts.has(dayAfter(r.effective_to));

  const included: { r: BaselineRevisionInput; from: string }[] = [];
  for (const r of sorted) {
    if (r.gr_id == null) {
      included.push({ r, from: r.effective_from });
      continue;
    }
    const at = adopted.get(r.gr_id);
    if (at === undefined) continue;
    included.push({ r, from: maxDate(r.effective_from, at) });
  }
  included.sort((a, b) => cmp(a.from, b.from));
  // Two revisions starting on the same day for this tenant: the later GR wins.
  const dedup: typeof included = [];
  for (const x of included) {
    const last = dedup[dedup.length - 1];
    if (last && last.from === x.from) dedup[dedup.length - 1] = x;
    else dedup.push(x);
  }

  const out: ComposedRevision[] = [];
  for (let i = 0; i < dedup.length; i++) {
    const { r, from } = dedup[i]!;
    const next = dedup[i + 1];
    let to: string | null;
    if (handsOver(r)) to = next ? dayBefore(next.from) : null;
    else
      to =
        next && cmp(dayBefore(next.from), r.effective_to!) < 0
          ? dayBefore(next.from)
          : r.effective_to!;
    if (to !== null && cmp(to, from) < 0) continue;
    out.push({
      id: r.id,
      rule_key: r.rule_key,
      category: r.category ?? null,
      value: r.value,
      effective_from: from,
      effective_to: to,
      source: "BASELINE",
      gr_id: r.gr_id ?? null,
    });
  }
  return out;
}

/** Removes the period [from, to] (to null = open) from a revision, leaving 0, 1 or 2 pieces. */
function clip(r: ComposedRevision, from: string, to: string | null): ComposedRevision[] {
  const pieces: ComposedRevision[] = [];
  if (cmp(r.effective_from, from) < 0) {
    const end = dayBefore(from);
    pieces.push({
      ...r,
      effective_to: r.effective_to != null && cmp(r.effective_to, end) < 0 ? r.effective_to : end,
    });
  }
  if (to !== null && (r.effective_to == null || cmp(r.effective_to, to) > 0)) {
    const start = dayAfter(to);
    pieces.push({ ...r, effective_from: maxDate(start, r.effective_from) });
  }
  return pieces.filter((p) => p.effective_to == null || cmp(p.effective_to, p.effective_from) >= 0);
}

export function composeTenantRevisions(
  baseline: readonly BaselineRevisionInput[],
  adoptions: readonly GrAdoptionInput[],
  overrides: readonly RuleRevision[] = [],
): ComposedRevision[] {
  const adopted = new Map(adoptions.map((a) => [a.gr_id, a.effective_from]));
  const chains = new Map<string, BaselineRevisionInput[]>();
  for (const r of baseline) chains.set(groupKey(r), [...(chains.get(groupKey(r)) ?? []), r]);

  const byKey = new Map<string, RuleRevision[]>();
  for (const o of overrides) byKey.set(groupKey(o), [...(byKey.get(groupKey(o)) ?? []), o]);

  const out: ComposedRevision[] = [];
  for (const [k, chain] of chains) {
    let pieces = adoptChain(chain, adopted);
    // A tenant override wins inside its own period; the baseline still applies outside it.
    for (const o of byKey.get(k) ?? []) {
      pieces = pieces.flatMap((p) => clip(p, o.effective_from, o.effective_to ?? null));
    }
    out.push(...pieces);
  }
  for (const o of overrides) out.push({ ...o, category: o.category ?? null, source: "TENANT" });
  return out;
}
