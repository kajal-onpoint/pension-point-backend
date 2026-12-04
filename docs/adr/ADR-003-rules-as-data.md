# ADR-003 — Pension rules as versioned data, evaluated by a pure engine
Status: Accepted · Date: 30 Nov 2026

## Context
Rates, caps and tables change by Government Resolution, differ between corporations by local resolution, and legacy pensioners need the rules that applied on their event date. Calculations must be reproducible years later for audit.

## Decision
- Parameters and tables live in `rule_revisions` / `rate_tables` (baseline + tenant overrides) with GR reference and effective dates, plus maker-checker activation.
- The resolver picks revisions by statutory event date (or payment month for monthly items).
- `packages/rules-engine` is pure: inputs + rule set → outputs + lineage steps. No DB, no clock.
- Approved runs are snapshotted with revision IDs and the engine version. A used revision becomes immutable.
- Formula *shape* changes (rare) are code changes in the engine, versioned by `engine_version`. Old snapshots remain valid as recorded.

## Consequences
New GRs are a configuration task. Each corporation's variations need no code. Audit can reproduce any number.
