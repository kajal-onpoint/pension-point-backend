/**
 * Pure access evaluation (story 0.5 / PP-0-3): permission = role permissions ∩ data scope
 * ∩ (for workflow actions) stage eligibility. This file covers the first two; stage
 * eligibility belongs to packages/workflow-engine, which receives the same postings.
 *
 * No I/O and no clock: callers pass `today` as an ISO date (YYYY-MM-DD, Asia/Kolkata).
 * The API builds the inputs from postings/roles/delegations; the web uses the resulting
 * permission list only to hide what the user cannot do (the API stays the authority).
 */
import { isPermissionCode, permissionDef, type PermissionCode } from "./permissions.js";

export const SCOPE_TYPES = ["ALL", "DEPARTMENTS", "OFFICES"] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

/** A posting with its roles already expanded to permission codes. */
export interface PostingInput {
  readonly postingId: string;
  readonly designationId: string | null;
  readonly scopeType: ScopeType;
  readonly scopeIds: readonly string[];
  readonly fromDate: string;
  readonly toDate: string | null;
  readonly roleCodes: readonly string[];
  readonly permissions: readonly string[];
}

/** A delegation to this user: the delegator's posting, carried for a period. */
export interface DelegationInput {
  readonly delegationId: string;
  readonly fromDate: string;
  readonly toDate: string;
  readonly posting: PostingInput;
}

export type DataScope =
  | { readonly kind: "ALL" }
  | {
      readonly kind: "LIMITED";
      readonly departmentIds: readonly string[];
      readonly officeIds: readonly string[];
    };

export interface Grant {
  readonly permission: PermissionCode;
  readonly scope: DataScope;
  /** The posting the user acts under (their own, or the delegator's). */
  readonly postingId: string;
  /** Set when the grant comes from a delegation: the action is recorded "B for A". */
  readonly delegationId?: string;
}

export interface AccessSnapshot {
  readonly grants: readonly Grant[];
  /** Distinct permission codes, sorted. */
  readonly permissions: readonly PermissionCode[];
  /** Postings active today (own postings only, not delegated ones). */
  readonly activePostingIds: readonly string[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function assertIsoDate(d: string, what: string): void {
  if (!ISO_DATE.test(d)) throw new Error(`${what} must be an ISO date (YYYY-MM-DD)`);
}

/** Inclusive date range check on ISO date strings; `to = null` means open-ended. */
export function isActiveOn(from: string, to: string | null, today: string): boolean {
  return from <= today && (to === null || today <= to);
}

function postingScope(p: PostingInput): DataScope {
  switch (p.scopeType) {
    case "ALL":
      return { kind: "ALL" };
    case "DEPARTMENTS":
      return { kind: "LIMITED", departmentIds: [...p.scopeIds], officeIds: [] };
    case "OFFICES":
      return { kind: "LIMITED", departmentIds: [], officeIds: [...p.scopeIds] };
  }
}

function grantsFor(p: PostingInput, onlyDelegable: boolean, delegationId?: string): Grant[] {
  const out: Grant[] = [];
  const scope = postingScope(p);
  for (const code of new Set(p.permissions)) {
    // Unknown codes (e.g. a role edited before a catalogue change) grant nothing.
    if (!isPermissionCode(code)) continue;
    const def = permissionDef(code);
    if (onlyDelegable && !def.delegable) continue;
    out.push({
      permission: code,
      scope: def.scoped ? scope : { kind: "ALL" },
      postingId: p.postingId,
      ...(delegationId ? { delegationId } : {}),
    });
  }
  return out;
}

export function resolveAccess(input: {
  postings: readonly PostingInput[];
  delegations?: readonly DelegationInput[];
  today: string;
}): AccessSnapshot {
  assertIsoDate(input.today, "today");
  const grants: Grant[] = [];
  const active: string[] = [];
  for (const p of input.postings) {
    if (!isActiveOn(p.fromDate, p.toDate, input.today)) continue;
    active.push(p.postingId);
    grants.push(...grantsFor(p, false));
  }
  for (const d of input.delegations ?? []) {
    if (!isActiveOn(d.fromDate, d.toDate, input.today)) continue;
    // A delegation cannot outlive the delegator's own posting.
    if (!isActiveOn(d.posting.fromDate, d.posting.toDate, input.today)) continue;
    grants.push(...grantsFor(d.posting, true, d.delegationId));
  }
  const permissions = [...new Set(grants.map((g) => g.permission))].sort();
  return { grants, permissions, activePostingIds: active };
}

export function can(snapshot: AccessSnapshot, permission: PermissionCode): boolean {
  return snapshot.grants.some((g) => g.permission === permission);
}

/** Union of the data scopes under which the user holds `permission`; null if not held. */
export function scopeOf(snapshot: AccessSnapshot, permission: PermissionCode): DataScope | null {
  const gs = snapshot.grants.filter((g) => g.permission === permission);
  if (gs.length === 0) return null;
  const departments = new Set<string>();
  const offices = new Set<string>();
  for (const g of gs) {
    if (g.scope.kind === "ALL") return { kind: "ALL" };
    g.scope.departmentIds.forEach((x) => departments.add(x));
    g.scope.officeIds.forEach((x) => offices.add(x));
  }
  return { kind: "LIMITED", departmentIds: [...departments], officeIds: [...offices] };
}

export interface ScopedResource {
  readonly departmentId?: string | null;
  readonly officeId?: string | null;
}

/**
 * Grants that allow `permission` on this resource. A department-scoped posting matches a
 * resource in that department; an office-scoped posting matches a resource in that office.
 * Returns an empty list when access is denied. Callers that act use the first grant's
 * postingId / delegationId for the audit trail.
 */
export function grantsOn(
  snapshot: AccessSnapshot,
  permission: PermissionCode,
  resource: ScopedResource,
): Grant[] {
  return snapshot.grants.filter((g) => {
    if (g.permission !== permission) return false;
    if (g.scope.kind === "ALL") return true;
    return (
      (resource.departmentId != null && g.scope.departmentIds.includes(resource.departmentId)) ||
      (resource.officeId != null && g.scope.officeIds.includes(resource.officeId))
    );
  });
}

export function canOn(
  snapshot: AccessSnapshot,
  permission: PermissionCode,
  resource: ScopedResource,
): boolean {
  return grantsOn(snapshot, permission, resource).length > 0;
}
