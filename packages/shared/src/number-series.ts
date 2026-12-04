/**
 * Number series (PP-2-10, story 1.3). Pure: no clock, no I/O. The API supplies the date and the
 * sequence value; the admin screen uses the same functions for its live preview.
 *
 * Tokens: {TENANT} {FY} {YYYY} {MM} {SEQ} {SEQ:n} {DEPT} {BILLTYPE}.
 */
export const NUMBER_SERIES_RESET_POLICIES = [
  "NEVER",
  "YEARLY",
  "FINANCIAL_YEAR",
  "MONTHLY",
] as const;
export type NumberSeriesResetPolicy = (typeof NUMBER_SERIES_RESET_POLICIES)[number];

export const NUMBER_SERIES_TOKENS = [
  "TENANT",
  "FY",
  "YYYY",
  "MM",
  "SEQ",
  "DEPT",
  "BILLTYPE",
] as const;
export type NumberSeriesToken = (typeof NUMBER_SERIES_TOKENS)[number];

export interface NumberContext {
  tenantCode: string;
  /** The statutory or issue date, YYYY-MM-DD (IST). */
  date: string;
  /** First month of the tenant's financial year (1-12), usually 4 (April). */
  fyStartMonth: number;
  seq: number;
  dept?: string;
  /** R (regular) or S (supplementary) for bills. */
  billType?: string;
}

export type PatternIssueCode =
  | "config.numberSeries.empty"
  | "config.numberSeries.tooLong"
  | "config.numberSeries.unknownToken"
  | "config.numberSeries.missingSeq"
  | "config.numberSeries.badSeqWidth"
  | "config.numberSeries.resetNeedsYear"
  | "config.numberSeries.resetNeedsFy"
  | "config.numberSeries.resetNeedsMonth"
  | "config.numberSeries.badCharacters";

export interface PatternIssue {
  code: PatternIssueCode;
  token?: string;
}

const TOKEN_RE = /\{([A-Z]+)(?::(\d+))?\}/g;
const MAX_PATTERN = 80;

/** The tokens a pattern uses, in order. */
export function patternTokens(pattern: string): { name: string; width: number | null }[] {
  return [...pattern.matchAll(TOKEN_RE)].map((m) => ({
    name: m[1]!,
    width: m[2] === undefined ? null : Number(m[2]),
  }));
}

/**
 * Problems that would make the series unsafe to publish. A pattern without {SEQ}, or one whose
 * sequence resets in a period the pattern does not show, can issue the same number twice.
 */
export function validatePattern(pattern: string, reset: NumberSeriesResetPolicy): PatternIssue[] {
  const issues: PatternIssue[] = [];
  if (pattern.trim() === "") return [{ code: "config.numberSeries.empty" }];
  if (pattern.length > MAX_PATTERN) issues.push({ code: "config.numberSeries.tooLong" });
  const literal = pattern.replace(TOKEN_RE, "");
  if (/[{}]/.test(literal) || !/^[A-Za-z0-9/\-_. ]*$/.test(literal)) {
    issues.push({ code: "config.numberSeries.badCharacters" });
  }
  const tokens = patternTokens(pattern);
  for (const t of tokens) {
    if (!(NUMBER_SERIES_TOKENS as readonly string[]).includes(t.name)) {
      issues.push({ code: "config.numberSeries.unknownToken", token: t.name });
    } else if (t.width !== null && (t.name !== "SEQ" || t.width < 1 || t.width > 10)) {
      issues.push({ code: "config.numberSeries.badSeqWidth", token: t.name });
    }
  }
  const has = (n: NumberSeriesToken) => tokens.some((t) => t.name === n);
  if (!has("SEQ")) issues.push({ code: "config.numberSeries.missingSeq" });
  if (reset === "YEARLY" && !has("YYYY") && !has("FY")) {
    issues.push({ code: "config.numberSeries.resetNeedsYear" });
  }
  if (reset === "FINANCIAL_YEAR" && !has("FY")) {
    issues.push({ code: "config.numberSeries.resetNeedsFy" });
  }
  if (reset === "MONTHLY") {
    if (!has("YYYY") && !has("FY")) issues.push({ code: "config.numberSeries.resetNeedsYear" });
    if (!has("MM")) issues.push({ code: "config.numberSeries.resetNeedsMonth" });
  }
  return issues;
}

function parts(date: string): { y: number; m: number } {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(date);
  if (!match) throw new Error("number series: date must be YYYY-MM-DD");
  return { y: Number(match[1]), m: Number(match[2]) };
}

/** Financial year label such as 2026-27 for a date in the FY that starts in `fyStartMonth`. */
export function financialYear(date: string, fyStartMonth: number): string {
  const { y, m } = parts(date);
  const start = m >= fyStartMonth ? y : y - 1;
  if (fyStartMonth === 1) return String(start);
  return `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
}

/** The period the counter belongs to; when it changes, a resetting series starts again at 1. */
export function resetPeriodKey(
  reset: NumberSeriesResetPolicy,
  date: string,
  fyStartMonth: number,
): string {
  const { y, m } = parts(date);
  switch (reset) {
    case "NEVER":
      return "";
    case "YEARLY":
      return String(y);
    case "FINANCIAL_YEAR":
      return financialYear(date, fyStartMonth);
    case "MONTHLY":
      return `${y}-${String(m).padStart(2, "0")}`;
  }
}

/** Renders a number. Unknown tokens are left as written (validatePattern reports them). */
export function formatNumber(pattern: string, ctx: NumberContext): string {
  const { y, m } = parts(ctx.date);
  return pattern.replace(TOKEN_RE, (whole, name: string, width?: string) => {
    switch (name) {
      case "TENANT":
        return ctx.tenantCode;
      case "FY":
        return financialYear(ctx.date, ctx.fyStartMonth);
      case "YYYY":
        return String(y);
      case "MM":
        return String(m).padStart(2, "0");
      case "SEQ":
        return String(ctx.seq).padStart(width === undefined ? 1 : Number(width), "0");
      case "DEPT":
        return ctx.dept ?? "DEPT";
      case "BILLTYPE":
        return ctx.billType ?? "R";
      default:
        return whole;
    }
  });
}
