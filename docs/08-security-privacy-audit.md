# 08 — Security, Privacy and Audit

## 1. Baseline
- OWASP ASVS Level 2; OWASP Top 10 controls; CERT-In guidelines; VAPT by a CERT-In empanelled auditor before each tenant go-live.
- Applicable law and policy to respect: IT Act 2000 and the CERT-In directions (incident reporting, log retention), the Digital Personal Data Protection Act 2023 (purpose limitation, consent where applicable, security safeguards, breach notification), Aadhaar Act / UIDAI regulations (no full Aadhaar storage without an authorised arrangement), and state IT/data-hosting policy (data residency in India).

## 2. Authentication
- Staff: argon2id passwords; TOTP MFA required for approve, admin and platform roles; lockout after N failures; session idle timeout of 8 hours (config, per tenant `auth_policies`); absolute timeout of 8 hours.
- Build-phase exception (Praful, 2026-12-01): the single demo environment runs with `AUTH_MFA_DISABLED=true`, so nobody is asked for an authenticator code. Logins are still audited (`mfaDisabled: true` on `auth.login`). MFA must be switched back on (variable removed) before any tenant goes live.
- Pensioners: OTP to the registered mobile (rate-limited, 5-minute expiry), device binding, re-OTP for sensitive actions (bank change).
- Platform staff: MFA plus IP allowlist; support sessions time-boxed and reason-logged. Implemented in `apps/api/src/platform-auth`: TOTP is mandatory before any session (no recovery codes; `pnpm platform:user <username> --reset-mfa` resets), `PLATFORM_IP_ALLOWLIST` gates every `/platform` route, sessions are opaque httpOnly SameSite=Strict cookies (idle and absolute 8 h), and every attempt or denial is written to `platform_audit_events`.

## 3. Authorization
Permission catalogue (excerpt; the full, authoritative list lives in `packages/shared/permissions.ts`, created in story 0.5 and also covering e.g. `case.reassign`, `delegation.manage`, `config.export`, `support.session`, `pensioner.aadhaar.view`): `case.create`, `case.edit.own`, `case.view.scope`, `case.view.all`, `case.action.stage`, `calc.run`, `calc.override`, `doc.issue`, `doc.reissue`, `pensioner.view`, `pensioner.bank.unmask`, `pensioner.event.record`, `roll.prepare`, `roll.freeze`, `roll.verify`, `bill.approve`, `bill.sign`, `treasury.update`, `recon.import`, `adjustment.create`, `adjustment.approve`, `lc.record`, `request.resolve`, `report.view`, `report.export`, `config.*.edit`, `config.*.publish`, `rules.edit`, `rules.activate`, `users.manage`, `audit.view`, `platform.*`.
Each catalogue entry also says whether it forces MFA, whether a delegation carries it (stage work only; never config, rules, users or audit) and whether the posting's department/office scope narrows it. Checks = permission ∧ scope (department/ward) ∧ workflow stage eligibility. Enforced in API guards. The UI hides what you can't do, but the API is the authority.

## 4. Data protection
| Data | Rule |
|---|---|
| Aadhaar | Store last 4 digits plus an optional vault token only; never the full number; never in logs or prompts |
| Bank account | Encrypted column (AES-256-GCM via KMS); last 4 digits for display; unmask needs a permission and is audited |
| PAN | Encrypted; masked display |
| Documents | Private bucket, per-tenant prefix, SSE, signed URLs (≤5 minutes), antivirus scan on upload, MIME sniffing, size limits |
| Health (invalid pension medical certificate) | Restricted document type; view needs a specific permission |
| Religion, caste | Not collected by default |
- Encryption in transit (TLS 1.2+), at rest (DB, backups, object store).
- Data minimisation in exports: masked by default; the unmasked export permission is separate and audited.
- Retention: case files and pension records are kept for the life of the pension plus the statutory period (tenant to confirm). Audit logs are kept at least as long as CERT-In requires, and longer per tenant policy.

## 5. Audit (append-only)
Events: login/logout/failure; MFA changes; create/update/delete with diff; workflow actions; calc runs and overrides; document issue and reissue; bank unmask; exports; config publish; rule activation; roll freeze/close; bill sign; treasury and reconciliation updates; support sessions; permission changes.
Each event stores tenant, actor, posting/delegation, action, entity, before/after (PII-masked in the diff where appropriate), reason, IP, user agent and time. Tenant events go to `audit_events` (tenant_id NOT NULL, RLS); platform events go to `platform_audit_events`. DB grants prevent UPDATE and DELETE on both. The Auditor role has a viewer with filters and export.

## 6. Financial controls
- Maker-checker for rule activation, config publish, adjustments above a threshold, bank changes, bill sign.
- Separation of duties enforced by the workflow engine.
- Immutable snapshots for approved calculations, issued documents and closed months (hash stored, verified on read).
- Duplicate-payment guards (same PPO + month + component).
- Every override requires a reason and evidence and is shown on all downstream documents.

## 7. Application security
- Input validation with Zod on every DTO; output encoding; CSP; secure cookies (HttpOnly, Secure, SameSite=Lax); CSRF protection for cookie auth.
- Rate limiting per IP and per user; bot protection on OTP endpoints.
- Dependency scanning, SAST and container scanning in CI; secrets only in a vault / environment, never in the repo.
- Upload pipeline: type allowlist, ClamAV scan, image re-encoding, PDF sanitisation.
- No PII in URLs (use IDs); no PII in client-side analytics.

## 8. Backups and DR
Daily full backup and continuous WAL archiving; encrypted; restore tested monthly; target RPO 15 minutes, RTO 4 hours (confirm per tenant).

## 9. AI guardrails (Phase 4 onward; from the research AI governance doc)
- Shadow mode first; then assisted confirmation only.
- AI never calculates entitlements, approves, rejects, overrides or pays. There is no API path for it to do so.
- Per-field confidence, source image region, human confirm/edit/reject; critical mismatches (DOB, employee no., account, IFSC) block until resolved or formally overridden.
- No sensitive data to external models without an approved architecture and legal basis; no training on tenant documents without written authorisation.
