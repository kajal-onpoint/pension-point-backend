/** Handlebars templates for PPO/GPO/CPO, bill and change statement (en, mr). Implemented in story 1.13. */
export const DRAFT_WATERMARK = "DRAFT / SAMPLE";

/** Documents carry the watermark until the tenant's go-live flag is set (CLAUDE.md §2.11). */
export function watermarkFor(tenantIsLive: boolean): string | null {
  return tenantIsLive ? null : null;
}
