# ADR-004 — Web UI foundation (design system, theming, i18n, motion)
Status: Accepted · Date: 30 Nov 2026

## Context
Staff are pension clerks, approvers and Disbursing Cell staff at many corporations. Screens are data-dense (queues, case forms, the monthly roll), must work in English and Marathi, must carry each tenant's branding without code changes, and must meet WCAG 2.1 AA. ADR-001 already picks Tailwind + shadcn/ui + next-intl; this ADR fixes the details.

## Decision
- **Components:** shadcn/ui patterns on Radix primitives (`radix-ui`), copied into `packages/ui` so we own the code. `class-variance-authority` for variants, `tailwind-merge` + `clsx` via `cn()`.
- **Styling:** Tailwind CSS v4, tokens as CSS variables in `packages/ui/src/styles.css`. Two layers: brandable `--brand-*` (set per request from tenant branding) and fixed neutrals/status colours. Status colours never change per tenant (docs/11 §5).
- **Tenant theming:** `brandingToCssVars()` turns the tenant's five colours into variables on `<html>`, deriving text-on-brand colours automatically. `validateBranding()` checks every palette against AA in the roles the shell uses it for; the admin portal must call it before saving branding.
- **Type:** Noto Sans + Noto Sans Devanagari (variable), self-hosted via Fontsource. Same family as the PDF orders; no runtime calls to Google (data residency). `:lang(mr)` gets a taller line height.
- **Tables:** TanStack Table v8 (headless) inside `DataTable`: sticky header, sortable columns with `aria-sort`, column chooser, roving-tabindex row navigation. Paging and filtering stay server-side.
- **Motion:** CSS transitions and `tw-animate-css` for overlays (150–280 ms, one easing curve). `motion` only where state changes need continuity (stage tracker fill, action panel swap). Everything is disabled under `prefers-reduced-motion`.
- **i18n:** next-intl without locale routing. The subdomain selects the tenant; the locale comes from the user's choice (cookie for now, user profile after story 0.4), else the tenant's default language.
- **Icons:** lucide-react. **Money/dates:** `Money` (decimal strings only, Indian grouping, optional words) and `DateText` (DD/MM/YYYY in `<time>`).

## Consequences
New tenants restyle by data. Components are plain React and can be reused by a future admin or mobile web surface. Marathi amount-in-words is not yet implemented (Q-26). Dark mode is not offered in v1; the token layering allows it later.
