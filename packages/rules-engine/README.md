# @pp/rules-engine

Pure, deterministic pension calculations (CLAUDE.md §2.3, ADR-003, ADR-005). No I/O, no clock, no randomness; money in `decimal.js`.

## Shape
- **Rules in, numbers out.** Every function takes inputs plus a `RuleSet`. Build one with `RuleSet.fromRevisions(revisions, { eventDate, category })` (resolves each key by statutory event date; a category-specific revision beats an all-category one; two candidates at the same level are `RULE_REVISION_OVERLAP`) or `RuleSet.fromValues(map)` for fixtures. The caller chooses which revisions are eligible (ACTIVE, or CANDIDATE for a what-if run).
- **Blocking, not guessing.** A missing or null rule, an unknown option code, a suspect commutation factor row or bad input yields `status: "BLOCKED"` with a stable code (`RULE_NOT_CONFIGURED:<key>`, `COMMUTATION_FACTOR_MISSING:<age>`, `COMMUTATION_FACTOR_UNCONFIRMED:<age>`, …) plus the steps and partial outputs computed so far.
- **Lineage.** Every result carries `steps` (inputs, parameters with revision IDs, formula text, result), `flags`, `rule_revision_ids` and `engine_version`, ready to store on `calc_runs`.
- **Option registry.** `OPTION_REGISTRY` lists every formula choice and its codes. Adding a code is a code change (bump `ENGINE_VERSION`); choosing one is a rule revision.
- **Rate tables** are read as rule keys: see `RATE_TABLE_RULE_KEYS` (`COMMUTATION_FACTOR` → `commutation_factor_table`, etc.).

## Entry points
`calculateCase` (QS → pay → pension or family pension → gratuity → commutation), `calculateServicePension`, `calculateFamilyPension`, `calculateRetirementGratuity`, `calculateServiceGratuity`, `calculateDeathGratuity`, `calculateNetGratuity`, `calculateCommutation`, `calculateQualifyingService`, `calculateSuperannuationDate`, `calculatePensionablePay`, `calculateAveragePay`, `calculateRollLine`, `calculateDrArrears`.

## Absent vs null keys
A key the calculation needs blocks when it is absent or null. Exceptions:
- `fp_enhanced_years_death_in_service`: absent → the older rule (fp_enhanced_years / fp_enhanced_until_age), for deaths before the 2019 GR's effective date; null → blocks.
- `minimum_family_pension`: absent → no floor; null → blocks.
- `max_recovery_pct_of_pension`: absent or null → no cap, shown in lineage as `NOT_CONFIGURED` (docs/02 §9).
- `leap_day_birthday_rule`: only needed when a 29 Feb date must be moved into a non-leap year; then it blocks if unset.

## Tests
`pnpm test` runs the golden contract (`seed/calc-golden-cases.json`: GC-01..GC-15, RL-01..RL-09), a cross-check against the real baseline seed, and unit tests, with a 90% coverage gate.
