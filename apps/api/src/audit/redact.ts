/**
 * Removes secrets and PII from before/after diffs before they are written to the audit trail
 * (CLAUDE.md §2.8, docs/08 §5). Pure; unit-tested.
 *   - secrets (password, otp, token, secret, totp, recovery codes): replaced by "[REDACTED]"
 *   - full Aadhaar or vault tokens: "[REDACTED]" (only aadhaar_last4 survives)
 *   - bank account numbers: masked to ••1234
 */
const SECRET =
  /(passw(or)?d|otp|token|secret|totp|recovery_?codes?|^pin$|_pin$|cookie|authorization|private_?key)/i;
const AADHAAR = /aadhaa?r/i;
const AADHAAR_ALLOWED = /aadhaa?r_?last_?4/i;
const ACCOUNT = /(account_?(no|num|number)|bank_?account|acct_?no)/i;
const ACCOUNT_ALLOWED = /(last_?4|masked)/i;

export const REDACTED = "[REDACTED]";

export function maskAccount(value: unknown): string {
  const digits = String(value ?? "").replace(/\D/g, "");
  return digits.length >= 4 ? `••${digits.slice(-4)}` : "••";
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 20) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value === null || typeof value !== "object") return value;
  if (value instanceof Date) return value.toISOString();
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (AADHAAR.test(key) && !AADHAAR_ALLOWED.test(key)) out[key] = REDACTED;
    else if (ACCOUNT.test(key) && !ACCOUNT_ALLOWED.test(key))
      out[key] = v == null ? v : maskAccount(v);
    else if (SECRET.test(key)) out[key] = REDACTED;
    else out[key] = redact(v, depth + 1);
  }
  return out;
}

/**
 * Actions that need a written reason (CLAUDE.md §2.7): returns, rejections, overrides,
 * reopens and unmasks. Matched on the last segment of the action name.
 */
const REASON_VERBS = /^(return|reject|override|reopen|unmask|revoke|suspend|cancel)(ed|led)?$/;

export function actionNeedsReason(action: string): boolean {
  const verb = action.split(".").pop() ?? "";
  return REASON_VERBS.test(verb);
}
