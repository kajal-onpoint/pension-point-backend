# ADR-005 — One Maharashtra baseline, local-body presets, GR adoption and the option registry
Status: Accepted (GR register and adoption implemented in migration 0700, 1 Dec 2026) · Date: 30 Nov 2026

## Context
Pension Point serves Maharashtra local bodies only (D-16). Municipal corporations, municipal councils, nagar panchayats and zilla parishads all apply the Maharashtra Civil Services (Pension) Rules 1982 and the Commutation Rules 1984. They differ in how they apply them:

- **Payment route.** Corporations and councils pay pensions from their own fund through a bank. Zilla parishad staff are paid through the district treasury (the ZP bill is MTR-44A).
- **Audit and approvals.** Who audits (Local Fund Audit, a chief auditor), who signs the PPO, and the approval chain.
- **Adoption timing.** A local body often adopts a state DR or pay commission GR later than the state, by its own General Body resolution, with its own effective date and arrears.
- **TO_CONFIRM choices.** Pay basis, gratuity emoluments basis, part-month rule and similar choices are made per body.

ADR-003 already makes rules versioned data. This ADR decides how the differences between local bodies are expressed without forking code.

## Decision
1. **One baseline.** `maharashtra-mcs-1982` stays the single rule baseline. There are no other state baselines.
2. **Option registry.** Every place where a local body may choose between formula variants is a named option in `packages/rules-engine` with a stable code (for example `pensionable_pay_basis = LAST_PAY | AVG_10 | MAX_OF_BOTH`). Adding an option is a code change, released with a new `engine_version`. Choosing an option is a rule revision. The engine refuses an unknown code. The registry is exported so the rules workbench and the docs list every choice.
3. **Body-type presets.** The platform keeps one preset per local-body type (`MUNICIPAL_CORPORATION`, `MUNICIPAL_COUNCIL`, `NAGAR_PANCHAYAT`, `ZILLA_PARISHAD`). A preset carries defaults for workflows, payment route (`OWN_FUND_BANK | TREASURY`), bill template, payment file format, document checklist and number-series patterns. A new tenant starts from its preset, or clones a similar tenant (PP-2-14), then edits its own configuration. Presets hold no rule values; rule values come only from the baseline and tenant revisions.
4. **GRs are first-class records.** A `government_resolutions` record holds the GR number, date, subject, PDF and statewide effective date. Each baseline rule revision references the GR that created it. One GR may create several revisions.
5. **Per-tenant adoption.** When onPoint stages a GR in the baseline, each tenant records an adoption: adopted with its own effective date (default: the GR's date), or declined with a written reason. Resolution by statutory event date uses the tenant's adopted dates. Arrears follow the adopted date. Adoption goes through maker-checker with the Accounts role.
6. **Impact simulation before activation.** Before an adoption or a tenant revision is activated, the system runs a dry-run roll and lists the pensioners affected, the arrears total and the largest changes. The simulation writes nothing.
7. **Golden cases per preset.** Each preset ships golden cases. CI runs all of them, so a change that breaks the ZP treasury flow fails even if the TMC set passes.

## Consequences
- Onboarding a council or ZP is configuration on top of a preset, measured against the 10-day target in 03 §6.
- The resolver gains one step: baseline revision → tenant adoption (dates) → tenant override revision.
- New tables: `government_resolutions`, `body_type_presets` (platform), `gr_adoptions` (tenant). See 06.
- A genuinely new formula variant, or a new external system such as a treasury interface for ZP bills, still needs code (an option or an adapter).

## Implementation notes (1 Dec 2026)
- Adoption is applied by the pure `composeTenantRevisions` in `packages/rules-engine`: a GR-linked baseline revision is used only once its GR is adopted, starting on the later of its own date and the tenant's date; earlier revisions hand over to it. Revisions that cite no GR (the 1982 Rules themselves) always apply.
- A tenant override (from a GR the tenant recorded) wins only inside its own period; baseline history outside it is kept, so era resolution survives overrides.
- Besides adopting state GRs, a tenant records its own GRs (`tenant_resolutions`, D-19). Platform-side authoring of state GRs stays seed-managed for now.
