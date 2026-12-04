/**
 * Stage eligibility (docs/04 §2.1): which of the actor's postings may act on a stage for this
 * subject. Permission checks (role → permission codes) stay in the API; this is the third
 * part of "permission = role ∩ data scope ∩ stage eligibility".
 */
import type { Actor, ActorPosting, Assignee, Subject } from "./types.js";

function covers(posting: ActorPosting, kind: "DEPT" | "OFFICE", subject: Subject): boolean {
  if (posting.scope.kind === "ALL") return true;
  if (kind === "DEPT") {
    return [subject.departmentId, subject.departmentCode].some(
      (d) =>
        d != null && posting.scope.kind === "LIMITED" && posting.scope.departmentIds.includes(d),
    );
  }
  return subject.officeId != null && posting.scope.officeIds.includes(subject.officeId);
}

function inScope(
  posting: ActorPosting,
  scope: string | undefined,
  departments: readonly string[] | undefined,
  subject: Subject,
): boolean {
  switch (scope ?? "ALL") {
    case "SAME_DEPARTMENT_AS_CASE":
      return covers(posting, "DEPT", subject);
    case "SAME_WARD_AS_CASE":
      return covers(posting, "OFFICE", subject);
    case "LIST": {
      const list = departments ?? [];
      const inList = [subject.departmentId, subject.departmentCode].some(
        (d) => d != null && list.includes(d),
      );
      return inList && covers(posting, "DEPT", subject);
    }
    default:
      return true;
  }
}

/** The postings under which the actor may act; [] when not eligible. */
export function eligiblePostings(
  assignee: Assignee,
  actor: Actor,
  subject: Subject,
): ActorPosting[] {
  if (actor.kind !== "USER" || assignee.type === "SYSTEM") return [];
  if (assignee.type === "USER") {
    return assignee.userIds.includes(actor.userId) ? actor.postings.slice(0, 1) : [];
  }
  const matches = actor.postings.filter((p) => {
    if (assignee.type === "DESIGNATION") {
      if (!p.designationCode || !assignee.designations.includes(p.designationCode)) return false;
    } else if (!p.roleCodes.some((r) => assignee.roles.includes(r))) {
      return false;
    }
    return inScope(p, assignee.scope, assignee.departments, subject);
  });
  // Act under one's own posting before a delegated one.
  return [...matches.filter((p) => !p.delegationId), ...matches.filter((p) => p.delegationId)];
}

export function isEligible(assignee: Assignee, actor: Actor, subject: Subject): boolean {
  if (assignee.type === "USER" && actor.kind === "USER") {
    return assignee.userIds.includes(actor.userId);
  }
  return eligiblePostings(assignee, actor, subject).length > 0;
}

/** A directory entry for queue resolution and simulation. */
export interface DirectoryUser {
  userId: string;
  name: string;
  postings: readonly ActorPosting[];
}

/** Users who could act on a stage; [] means the item goes to the unassigned queue. */
export function eligibleUsers(
  assignee: Assignee,
  directory: readonly DirectoryUser[],
  subject: Subject,
): DirectoryUser[] {
  if (assignee.type === "SYSTEM") return [];
  return directory.filter((u) =>
    isEligible(assignee, { kind: "USER", userId: u.userId, postings: u.postings }, subject),
  );
}
