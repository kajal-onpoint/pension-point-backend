/**
 * SLA arithmetic (docs/04 §5). Pure: the caller passes "now" and the tenant calendar.
 * Dates are ISO strings; a due date is inclusive (the stage is overdue the day after).
 */
import type { Calendar, InstanceState, StageDef } from "./types.js";

const DAY = 86_400_000;

function toUtcDate(iso: string): Date {
  return new Date(`${iso.slice(0, 10)}T00:00:00Z`);
}

function fmt(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** The IST calendar date of an ISO timestamp (stages are dated in India). */
export function istDateOf(isoTimestamp: string): string {
  return fmt(new Date(new Date(isoTimestamp).getTime() + 330 * 60_000));
}

export function isWorkingDay(iso: string, cal: Calendar): boolean {
  const off = cal.weeklyOff ?? [0];
  const d = toUtcDate(iso);
  return !off.includes(d.getUTCDay()) && !cal.holidays.includes(iso);
}

/** Adds working days (or calendar days without a calendar) to a date. */
export function addWorkingDays(startIso: string, days: number, cal?: Calendar | null): string {
  let d = toUtcDate(startIso);
  if (!cal) return fmt(new Date(d.getTime() + days * DAY));
  let left = days;
  while (left > 0) {
    d = new Date(d.getTime() + DAY);
    if (isWorkingDay(fmt(d), cal)) left--;
  }
  return fmt(d);
}

/** Last valid date for `dueDay` in a month "YYYY-MM" (clamped to the month's length). */
export function dueDayDate(periodMonth: string, dueDay: number): string {
  const [y, m] = periodMonth.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${periodMonth}-${String(Math.min(dueDay, last)).padStart(2, "0")}`;
}

export function stageDueDate(
  stage: StageDef,
  enteredAt: string,
  periodMonth: string | null,
  cal?: Calendar | null,
): string | null {
  if (stage.dueDay && periodMonth) return dueDayDate(periodMonth, stage.dueDay);
  if (stage.slaDays && stage.slaDays > 0) {
    return addWorkingDays(istDateOf(enteredAt), stage.slaDays, cal);
  }
  return null;
}

export type SlaStatus = "NONE" | "PAUSED" | "ON_TRACK" | "DUE_SOON" | "OVERDUE";

/** Reminder at 80 % of the SLA, overdue after the due date (docs/04 §5). */
export function slaStatus(state: InstanceState, nowIso: string): SlaStatus {
  if (!state.slaDueAt || !state.currentStageKey) return "NONE";
  if (state.status === "ON_HOLD") return "PAUSED";
  const start = toUtcDate(istDateOf(state.stageEnteredAt)).getTime();
  const end = toUtcDate(state.slaDueAt).getTime() + DAY; // end of the due day
  const now = toUtcDate(istDateOf(nowIso)).getTime() + DAY / 2;
  if (now > end) return "OVERDUE";
  const span = Math.max(end - start, DAY);
  return (now - start) / span >= 0.8 ? "DUE_SOON" : "ON_TRACK";
}

/** Shifts a due date by the time spent on hold (whole calendar days, at least 0). */
export function extendDue(dueIso: string | null, heldAt: string, resumedAt: string): string | null {
  if (!dueIso) return null;
  const days = Math.max(
    0,
    Math.round(
      (toUtcDate(istDateOf(resumedAt)).getTime() - toUtcDate(istDateOf(heldAt)).getTime()) / DAY,
    ),
  );
  return fmt(new Date(toUtcDate(dueIso).getTime() + days * DAY));
}
