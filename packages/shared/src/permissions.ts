/**
 * The authoritative permission catalogue (docs/08 §3, story 0.5 / PP-0-3).
 *
 * Roles are bundles of these codes. Tenants clone and adjust roles, but never invent codes:
 * the API only checks codes that exist here. Each permission says:
 *  - `mfa`: holding it makes TOTP MFA mandatory for the user (approve, sign, publish, admin).
 *  - `delegable`: whether a temporary delegation (posting A → user B) carries it. Delegation
 *    hands over stage work only (docs/03 §4.3), never administration of users, rules or config.
 *  - `scoped`: whether the posting's data scope (department / office) narrows it. Unscoped
 *    permissions (config, rules, the monthly roll) act on the whole tenant.
 *
 * Labels are i18n keys `permissions.<code>` in the web app; this file holds no UI text.
 */

export const PERMISSION_GROUPS = [
  "case",
  "calc",
  "doc",
  "pensioner",
  "roll",
  "bill",
  "adjustment",
  "lifecert",
  "request",
  "import",
  "report",
  "config",
  "rules",
  "access",
  "audit",
] as const;
export type PermissionGroup = (typeof PERMISSION_GROUPS)[number];

export interface PermissionDef {
  readonly code: string;
  readonly group: PermissionGroup;
  readonly mfa: boolean;
  readonly delegable: boolean;
  readonly scoped: boolean;
}

function p(
  code: string,
  group: PermissionGroup,
  flags: { mfa?: boolean; delegable?: boolean; scoped?: boolean } = {},
): PermissionDef {
  return {
    code,
    group,
    mfa: flags.mfa ?? false,
    delegable: flags.delegable ?? false,
    scoped: flags.scoped ?? false,
  };
}

/** Stage work: delegable and narrowed by the posting's department/office scope. */
const STAGE = { delegable: true, scoped: true } as const;

export const PERMISSION_CATALOGUE = [
  // Pension cases
  p("case.create", "case", STAGE),
  p("case.edit.own", "case", STAGE),
  p("case.view.scope", "case", STAGE),
  p("case.view.all", "case", { delegable: true }),
  p("case.action.stage", "case", STAGE),
  p("case.approve", "case", { ...STAGE, mfa: true }),
  p("case.reject", "case", { ...STAGE, mfa: true }),
  p("case.reassign", "case", { scoped: true }),
  p("case.reopen", "case", { mfa: true, scoped: true }),
  p("case.discard", "case", { mfa: true }),
  // Calculation
  p("calc.run", "calc", STAGE),
  p("calc.override", "calc", { ...STAGE, mfa: true }),
  // Issued documents
  p("doc.issue", "doc", { ...STAGE, mfa: true }),
  p("doc.reissue", "doc", { mfa: true, scoped: true }),
  // Pensioners
  p("pensioner.view", "pensioner", { delegable: true }),
  p("pensioner.edit", "pensioner", { delegable: true }),
  p("pensioner.bank.unmask", "pensioner", { mfa: true }),
  p("pensioner.aadhaar.view", "pensioner", { mfa: true }),
  p("pensioner.event.record", "pensioner", { delegable: true }),
  p("pensioner.medical.view", "pensioner", { mfa: true }),
  // Monthly roll and bill
  p("roll.view", "roll", { delegable: true }),
  p("roll.prepare", "roll", { delegable: true }),
  p("roll.freeze", "roll", { mfa: true, delegable: true }),
  p("roll.verify", "roll", { mfa: true, delegable: true }),
  p("roll.close", "roll", { mfa: true }),
  p("bill.approve", "bill", { mfa: true, delegable: true }),
  p("bill.sign", "bill", { mfa: true, delegable: true }),
  p("treasury.update", "bill", { delegable: true }),
  p("recon.import", "bill", { delegable: true }),
  // Arrears, recoveries, manual dues
  p("adjustment.view", "adjustment", { delegable: true }),
  p("adjustment.create", "adjustment", { delegable: true }),
  p("adjustment.approve", "adjustment", { mfa: true, delegable: true }),
  // Life certificates and pensioner requests
  p("lc.record", "lifecert", { delegable: true }),
  p("request.view", "request", { delegable: true }),
  p("request.resolve", "request", { delegable: true }),
  // Imports
  p("import.run", "import", {}),
  // Reports
  p("report.view", "report", { scoped: true, delegable: true }),
  p("report.export", "report", { scoped: true }),
  p("report.export.unmasked", "report", { mfa: true }),
  // Tenant configuration (maker = edit, checker = publish)
  p("config.view", "config"),
  p("config.profile.edit", "config", { mfa: true }),
  p("config.org.edit", "config", { mfa: true }),
  p("config.workflow.edit", "config", { mfa: true }),
  p("config.workflow.publish", "config", { mfa: true }),
  p("config.template.edit", "config", { mfa: true }),
  p("config.template.publish", "config", { mfa: true }),
  p("config.number_series.edit", "config", { mfa: true }),
  p("config.number_series.publish", "config", { mfa: true }),
  p("config.checklist.edit", "config", { mfa: true }),
  p("config.cycle.edit", "config", { mfa: true }),
  p("config.integration.edit", "config", { mfa: true }),
  p("config.export", "config", { mfa: true }),
  p("config.import", "config", { mfa: true }),
  // Rules as data (maker-checker)
  p("rules.view", "rules"),
  p("rules.edit", "rules", { mfa: true }),
  p("rules.activate", "rules", { mfa: true }),
  // Users, roles, postings, delegation
  p("users.view", "access"),
  p("users.manage", "access", { mfa: true }),
  p("roles.manage", "access", { mfa: true }),
  p("delegation.manage", "access", { mfa: true }),
  // Audit
  p("audit.view", "audit", { mfa: true }),
  p("audit.export", "audit", { mfa: true }),
] as const satisfies readonly PermissionDef[];

export type PermissionCode = (typeof PERMISSION_CATALOGUE)[number]["code"];

export const PERMISSION_CODES: readonly PermissionCode[] = PERMISSION_CATALOGUE.map((d) => d.code);

const BY_CODE: ReadonlyMap<string, PermissionDef> = new Map(
  PERMISSION_CATALOGUE.map((d) => [d.code, d]),
);

export function isPermissionCode(code: string): code is PermissionCode {
  return BY_CODE.has(code);
}

export function permissionDef(code: PermissionCode): PermissionDef {
  const def = BY_CODE.get(code);
  if (!def) throw new Error(`Unknown permission ${code}`);
  return def;
}

/** True when any of the permissions makes TOTP MFA mandatory (PP-0-2). */
export function requiresMfa(codes: Iterable<string>): boolean {
  for (const c of codes) if (BY_CODE.get(c)?.mfa) return true;
  return false;
}

/**
 * Built-in role templates (docs/03 §4.3). They are starting bundles copied into each tenant
 * as editable roles with `is_builtin = true`; a tenant may clone and adjust them. Which
 * designation holds which role, and the approval chain, stay in tenant config (CLAUDE.md §2.5).
 */
export const BUILTIN_ROLE_CODES = [
  "TENANT_ADMIN",
  "CLERK",
  "VERIFIER",
  "APPROVER",
  "ACCOUNTS",
  "AUDIT",
  "SANCTIONING_AUTHORITY",
  "DISBURSING",
  "AUDITOR_READONLY",
  "LEADERSHIP_READONLY",
  "HELPDESK",
] as const;
export type BuiltinRoleCode = (typeof BUILTIN_ROLE_CODES)[number];

const STAGE_REVIEW: PermissionCode[] = [
  "case.view.scope",
  "case.action.stage",
  "calc.run",
  "report.view",
];

export const BUILTIN_ROLE_TEMPLATES: Readonly<Record<BuiltinRoleCode, readonly PermissionCode[]>> =
  {
    TENANT_ADMIN: [
      "config.view",
      "config.profile.edit",
      "config.org.edit",
      "config.workflow.edit",
      "config.template.edit",
      "config.number_series.edit",
      "config.checklist.edit",
      "config.cycle.edit",
      "config.integration.edit",
      "config.export",
      "config.import",
      "rules.view",
      "rules.edit",
      "users.view",
      "users.manage",
      "roles.manage",
      "delegation.manage",
      "case.reassign",
      "case.discard",
      "import.run",
      "report.view",
    ],
    CLERK: [
      "case.create",
      "case.edit.own",
      "case.view.scope",
      "case.action.stage",
      "calc.run",
      "pensioner.view",
      "import.run",
      "report.view",
    ],
    VERIFIER: [...STAGE_REVIEW, "pensioner.view"],
    APPROVER: [...STAGE_REVIEW, "case.approve", "case.reject", "pensioner.view"],
    ACCOUNTS: [
      ...STAGE_REVIEW,
      "case.view.all",
      "case.approve",
      "calc.override",
      "doc.issue",
      "pensioner.view",
      "roll.view",
      "roll.verify",
      "bill.approve",
      "bill.sign",
      "adjustment.view",
      "adjustment.approve",
      "rules.view",
      "rules.activate",
      "config.view",
      "config.workflow.publish",
      "config.template.publish",
      "config.number_series.publish",
      "report.export",
    ],
    AUDIT: [...STAGE_REVIEW, "case.view.all", "case.approve", "pensioner.view", "roll.view"],
    SANCTIONING_AUTHORITY: [...STAGE_REVIEW, "case.view.all", "case.approve", "case.reject"],
    DISBURSING: [
      "case.view.all",
      "case.action.stage",
      "doc.issue",
      "pensioner.view",
      "pensioner.edit",
      "pensioner.event.record",
      "pensioner.bank.unmask",
      "roll.view",
      "roll.prepare",
      "roll.freeze",
      "treasury.update",
      "recon.import",
      "adjustment.view",
      "adjustment.create",
      "lc.record",
      "request.view",
      "request.resolve",
      "report.view",
      "report.export",
    ],
    AUDITOR_READONLY: [
      "case.view.all",
      "pensioner.view",
      "roll.view",
      "adjustment.view",
      "rules.view",
      "config.view",
      "report.view",
      "audit.view",
      "audit.export",
    ],
    LEADERSHIP_READONLY: ["case.view.all", "roll.view", "report.view"],
    HELPDESK: ["pensioner.view", "request.view", "request.resolve", "lc.record"],
  };
