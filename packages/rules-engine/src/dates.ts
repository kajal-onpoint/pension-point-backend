import { blocked } from "./errors.js";

/**
 * Pure calendar arithmetic on ISO dates ("YYYY-MM-DD") and months ("YYYY-MM").
 * No Date objects, no clock, no time zones.
 */
export interface Ymd {
  y: number;
  m: number;
  d: number;
}

/** How a 29 Feb date maps onto a non-leap year (rule `leap_day_birthday_rule`, Q-22). */
export type LeapDayRule = "FEB_28" | "MAR_1";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MONTH_RE = /^(\d{4})-(\d{2})$/;

export function isLeapYear(y: number): boolean {
  return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
}

export function daysInMonth(y: number, m: number): number {
  if (m === 2) return isLeapYear(y) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

export function parseDate(s: string, field = "date"): Ymd {
  const r = DATE_RE.exec(s);
  if (!r) return blocked(`INVALID_INPUT:${field}`);
  const ymd = { y: Number(r[1]), m: Number(r[2]), d: Number(r[3]) };
  if (ymd.m < 1 || ymd.m > 12 || ymd.d < 1 || ymd.d > daysInMonth(ymd.y, ymd.m)) {
    return blocked(`INVALID_INPUT:${field}`);
  }
  return ymd;
}

/** Parses "YYYY-MM" into a date on the 1st of that month. */
export function parseMonth(s: string, field = "month"): Ymd {
  const r = MONTH_RE.exec(s);
  if (!r) return blocked(`INVALID_INPUT:${field}`);
  const m = Number(r[2]);
  if (m < 1 || m > 12) return blocked(`INVALID_INPUT:${field}`);
  return { y: Number(r[1]), m, d: 1 };
}

const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

export function formatDate(d: Ymd): string {
  return `${pad(d.y, 4)}-${pad(d.m)}-${pad(d.d)}`;
}

export function formatMonth(d: Ymd): string {
  return `${pad(d.y, 4)}-${pad(d.m)}`;
}

export function compareYmd(a: Ymd, b: Ymd): number {
  return a.y - b.y || a.m - b.m || a.d - b.d;
}

export function endOfMonth(d: Ymd): Ymd {
  return { y: d.y, m: d.m, d: daysInMonth(d.y, d.m) };
}

export function addDays(d: Ymd, n: number): Ymd {
  let { y, m, d: day } = d;
  day += n;
  while (day > daysInMonth(y, m)) {
    day -= daysInMonth(y, m);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  while (day < 1) {
    m -= 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    day += daysInMonth(y, m);
  }
  return { y, m, d: day };
}

/**
 * Adds whole months. A day that does not exist in the target month is clamped to its last day,
 * except 29 Feb landing in a non-leap year, which needs the configured leap-day rule.
 */
export function addMonths(d: Ymd, n: number, leap?: LeapDayRule): Ymd {
  const idx = d.y * 12 + (d.m - 1) + n;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  if (d.m === 2 && d.d === 29 && m === 2 && !isLeapYear(y)) {
    if (leap === undefined) return blocked("RULE_NOT_CONFIGURED:leap_day_birthday_rule");
    return leap === "FEB_28" ? { y, m: 2, d: 28 } : { y, m: 3, d: 1 };
  }
  return { y, m, d: Math.min(d.d, daysInMonth(y, m)) };
}

export function addYears(d: Ymd, n: number, leap?: LeapDayRule): Ymd {
  return addMonths(d, n * 12, leap);
}

/** Completed years of age on `on` (the birthday itself counts as attained). */
export function ageOn(dob: Ymd, on: Ymd, leap?: LeapDayRule): number {
  let age = on.y - dob.y;
  if (age <= 0) return Math.max(age, 0);
  const birthday = addYears(dob, age, leap);
  if (compareYmd(on, birthday) < 0) age -= 1;
  return age;
}

/** Days since 0000-03-01 (proleptic Gregorian); only differences are meaningful. */
export function dayNumber(d: Ymd): number {
  const y = d.m <= 2 ? d.y - 1 : d.y;
  const m = d.m <= 2 ? d.m + 9 : d.m - 3;
  return (
    365 * y +
    Math.floor(y / 4) -
    Math.floor(y / 100) +
    Math.floor(y / 400) +
    Math.floor((153 * m + 2) / 5) +
    d.d -
    1
  );
}

function addMonthsClamped(d: Ymd, n: number): Ymd {
  const idx = d.y * 12 + (d.m - 1) + n;
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return { y, m, d: Math.min(d.d, daysInMonth(y, m)) };
}

/**
 * Calendar difference from `from` (inclusive) to `toExclusive`: the most whole months that fit
 * (a day past the end of a shorter month clamps to its last day), then the remaining days.
 */
export function ymdBetween(
  from: Ymd,
  toExclusive: Ymd,
): { years: number; months: number; days: number } {
  if (compareYmd(toExclusive, from) < 0) return blocked("INVALID_INPUT:date_range");
  let total = (toExclusive.y - from.y) * 12 + (toExclusive.m - from.m);
  let anchor = addMonthsClamped(from, total);
  if (compareYmd(anchor, toExclusive) > 0) {
    total -= 1;
    anchor = addMonthsClamped(from, total);
  }
  return {
    years: Math.floor(total / 12),
    months: total % 12,
    days: dayNumber(toExclusive) - dayNumber(anchor),
  };
}
