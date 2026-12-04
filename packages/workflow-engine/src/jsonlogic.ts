/**
 * A small JSONLogic evaluator with an operator allowlist (docs/04 §2.2, D-11). No eval, no
 * string parsing: an expression is plain JSON data. Unknown operators are rejected by
 * `checkCondition` (designer/publish) and throw at evaluation.
 */

export const CONDITION_OPERATORS = [
  "var",
  "==",
  "!=",
  ">",
  ">=",
  "<",
  "<=",
  "and",
  "or",
  "!",
  "in",
  "if",
] as const;
const OPS: ReadonlySet<string> = new Set(CONDITION_OPERATORS);

/** The roots a condition may read (docs/04 §2.2). */
export const CONDITION_ROOTS = ["case", "calc", "employee", "tenant", "bill"] as const;

function isOp(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x) && Object.keys(x).length === 1;
}

/** Returns problems with the expression, or [] when it is valid. */
export function checkCondition(expr: unknown, path = "condition"): string[] {
  if (expr === null || expr === undefined) return [];
  if (typeof expr !== "object") return [];
  if (Array.isArray(expr)) return expr.flatMap((e, i) => checkCondition(e, `${path}[${i}]`));
  if (!isOp(expr)) return [`${path}: an operation must have exactly one operator`];
  const [op, args] = Object.entries(expr)[0]!;
  if (!OPS.has(op)) return [`${path}: operator "${op}" is not allowed`];
  if (op === "var") {
    const name = Array.isArray(args) ? args[0] : args;
    if (typeof name !== "string" || name === "") return [`${path}: var needs a name`];
    const root = name.split(".")[0];
    if (!(CONDITION_ROOTS as readonly string[]).includes(root!)) {
      return [`${path}: var "${name}" must start with ${CONDITION_ROOTS.join(", ")}`];
    }
    return [];
  }
  return checkCondition(args, `${path}.${op}`);
}

function readVar(data: unknown, name: string): unknown {
  let cur: unknown = data;
  for (const part of name.split(".")) {
    if (cur === null || typeof cur !== "object") return null;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur === undefined ? null : cur;
}

/** Numbers and numeric strings (decimal amounts) compare as numbers; everything else as is. */
function num(x: unknown): number | null {
  if (typeof x === "number") return x;
  if (typeof x === "string" && x.trim() !== "" && !Number.isNaN(Number(x))) return Number(x);
  return null;
}

function looseEq(a: unknown, b: unknown): boolean {
  const na = num(a);
  const nb = num(b);
  if (na !== null && nb !== null) return na === nb;
  return a === b;
}

function truthy(x: unknown): boolean {
  if (Array.isArray(x)) return x.length > 0;
  return Boolean(x) && x !== "0";
}

function compare(op: string, a: unknown, b: unknown): boolean {
  const na = num(a);
  const nb = num(b);
  if (na === null || nb === null) return false;
  switch (op) {
    case ">":
      return na > nb;
    case ">=":
      return na >= nb;
    case "<":
      return na < nb;
    default:
      return na <= nb;
  }
}

export function evaluate(expr: unknown, data: unknown): unknown {
  if (expr === null || typeof expr !== "object") return expr;
  if (Array.isArray(expr)) return expr.map((e) => evaluate(e, data));
  if (!isOp(expr)) throw new Error("WF_CONDITION_INVALID");
  const [op, raw] = Object.entries(expr)[0]!;
  if (!OPS.has(op)) throw new Error(`WF_CONDITION_OPERATOR:${op}`);
  const args = Array.isArray(raw) ? raw : [raw];
  const ev = (i: number) => evaluate(args[i], data);
  switch (op) {
    case "var": {
      const v = readVar(data, String(ev(0)));
      return v === null && args.length > 1 ? ev(1) : v;
    }
    case "==":
      return looseEq(ev(0), ev(1));
    case "!=":
      return !looseEq(ev(0), ev(1));
    case ">":
    case ">=":
    case "<":
    case "<=":
      return compare(op, ev(0), ev(1));
    case "and": {
      let last: unknown = true;
      for (let i = 0; i < args.length; i++) {
        last = ev(i);
        if (!truthy(last)) return last;
      }
      return last;
    }
    case "or": {
      let last: unknown = false;
      for (let i = 0; i < args.length; i++) {
        last = ev(i);
        if (truthy(last)) return last;
      }
      return last;
    }
    case "!":
      return !truthy(ev(0));
    case "in": {
      const needle = ev(0);
      const hay = ev(1);
      if (Array.isArray(hay)) return hay.some((h) => looseEq(h, needle));
      if (typeof hay === "string") return typeof needle === "string" && hay.includes(needle);
      return false;
    }
    default: {
      // "if": [cond, then, cond2, then2, ..., else]
      let i = 0;
      for (; i + 1 < args.length; i += 2) {
        if (truthy(ev(i))) return ev(i + 1);
      }
      return i < args.length ? ev(i) : null;
    }
  }
}

/** A null/absent condition always applies. */
export function conditionHolds(expr: unknown, data: unknown): boolean {
  if (expr === null || expr === undefined) return true;
  return truthy(evaluate(expr, data));
}
