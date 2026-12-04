/**
 * Tenant lifecycle (PP-1-2): SETUP -> UAT -> LIVE -> SUSPENDED. The database function
 * pp_platform_set_tenant_status enforces the same table; this copy drives the platform UI and
 * the API's early validation. tenant-lifecycle.test.ts pins both to one list.
 */
import { z } from "zod";
import type { TenantStatus } from "./enums.js";
import { usernameSchema } from "./auth.js";
import { tenantIdentitySchema } from "./seed.js";

export const TENANT_TRANSITIONS: Readonly<Record<TenantStatus, readonly TenantStatus[]>> = {
  SETUP: ["UAT", "SUSPENDED"],
  UAT: ["SETUP", "LIVE", "SUSPENDED"],
  LIVE: ["SUSPENDED"],
  SUSPENDED: ["SETUP", "UAT", "LIVE"],
};

/** Moves that need a written reason (CLAUDE.md §2.7): going back a step or suspending. */
export function transitionNeedsReason(from: TenantStatus, to: TenantStatus): boolean {
  return to === "SUSPENDED" || (from === "UAT" && to === "SETUP") || from === "SUSPENDED";
}

export function canTransition(from: TenantStatus, to: TenantStatus): boolean {
  return TENANT_TRANSITIONS[from].includes(to);
}

/** Items that must all be true before a tenant goes LIVE (PP-1-2). Codes match the SQL checklist. */
export const LIVE_CHECKLIST = [
  "SIGNATORIES",
  "TEMPLATES_APPROVED",
  "RULES_APPROVED",
  "WORKFLOWS_PUBLISHED",
  "NUMBER_SERIES_SET",
] as const;
export type LiveChecklistItem = (typeof LIVE_CHECKLIST)[number];

/**
 * Platform "create tenant" request (PP-1-1). The tenant code doubles as the subdomain; the
 * client never sends a tenant_id. The first Tenant Admin is invited by email.
 */
export const createTenantRequestSchema = z.object({
  // subdomain is always the lower-cased code (tenancy resolves hosts that way), so it is not sent.
  tenant: tenantIdentitySchema.omit({ baseline: true, subdomain: true }),
  // The first Tenant Admin (PP-1-1): created INVITED with the TENANT_ADMIN role; the
  // response carries the one-time invite link.
  firstAdmin: z.object({
    name: z.string().trim().min(2).max(120),
    username: usernameSchema,
    email: z.string().trim().email().max(254),
  }),
});
export type CreateTenantRequest = z.infer<typeof createTenantRequestSchema>;

export const changeTenantStatusRequestSchema = z.object({
  status: z.enum(["SETUP", "UAT", "LIVE", "SUSPENDED"]),
  reason: z.string().trim().min(5).max(500).optional(),
});
export type ChangeTenantStatusRequest = z.infer<typeof changeTenantStatusRequestSchema>;

const colour = z.string().regex(/^#[0-9A-Fa-f]{6}$/, "Expected #RRGGBB");

/** Platform console: replace a tenant's five brand colours (optimistic lock on version). */
export const updateTenantBrandingRequestSchema = z
  .object({
    branding: z
      .object({
        primary: colour,
        secondary: colour,
        accent: colour,
        accent2: colour,
        background: colour,
      })
      .strict(),
    version: z.number().int().min(1),
  })
  .strict();
export type UpdateTenantBrandingRequest = z.infer<typeof updateTenantBrandingRequestSchema>;

/** Platform console: invite another Tenant Admin to an existing tenant (e.g. a lost link). */
export const tenantAdminInviteRequestSchema = createTenantRequestSchema.shape.firstAdmin.strict();
export type TenantAdminInviteRequest = z.infer<typeof tenantAdminInviteRequestSchema>;

/** One tenant as the platform console shows it (GET /platform/tenants and /:id). */
export interface PlatformTenantSummary {
  id: string;
  code: string;
  nameEn: string;
  nameMr: string;
  type: string;
  district: string | null;
  status: TenantStatus;
  presetVersion: number | null;
  goLiveDate: string | null;
}

export interface PlatformTenantDetail extends PlatformTenantSummary {
  liveChecklist: Record<string, boolean>;
  branding: Record<string, string>;
  version: number;
}

/** A Tenant Admin invite: the link path is shown once (only its hash is stored). */
export interface PlatformTenantInvite {
  userId: string;
  link: string;
  expiresAt: string;
}
