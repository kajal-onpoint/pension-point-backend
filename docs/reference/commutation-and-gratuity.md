# Commutation (CVP) and gratuity (DCRG) — how amounts are worked out

Plain-language guide to what Pension Point calculates. **Authoritative rules and rule keys** live in [02-domain-pension-rules.md](../02-domain-pension-rules.md). The engine is in `packages/rules-engine` (`commutation.ts`, `gratuity.ts`). All rates, ceilings, factor tables and slabs are **tenant rules** resolved for the **statutory event date** (date of retirement or death), not the date you type the case.

See also [15-glossary.md](../15-glossary.md) for EN/MR terms (CVP, DCRG, commuted portion, restoration).

---

## 1. Commutation — “commutated value”

**Commutation** (Commuted Value of Pension, **CVP**) means giving up part of the **monthly basic pension** for a **one-time lump sum**. The lump sum is what people often call the **commutated value**.

| Output | Meaning |
|--------|---------|
| **Commuted portion** | Rupees per month of pension you give up |
| **Commutation lump sum** | One-time payment (CPO amount) |
| **Residual pension** | Monthly basic pension after commutation |

### 1.1 Formulas

```
applied_pct       = MIN(requested_pct, commutation_max_pct)    # typically max 40%
commuted_portion  = ROUND(basic_pension × applied_pct)
age               = age on next birthday after retirement / commutation date
factor            = commutation_factor_table[age]
lump_sum          = ROUND(commuted_portion × 12 × factor)
residual_pension  = basic_pension − commuted_portion
```

- **`12`** is the rule `commutation_months_multiplier` (months in the standard formula).
- **Age** uses rule `commutation_age_basis`; baseline is **age on the next birthday** after the reference date (retirement or commutation).
- **Factor** comes from the published commutation table for the active rule revision (e.g. GR annexure). If there is no factor for that age, the calculation **blocks**.

### 1.2 Restoration and when reduction starts

- **Restoration:** after `commutation_restoration_years` (baseline **15 years**) from the commutation payment date, the commuted portion may be added back to monthly pension (restoration date in the calc output).
- **When monthly pension drops:** rule `commutation_reduction_start_rule` (e.g. month after payment vs earlier of three months from order or payment). See docs/02 §7.

### 1.3 Worked example (golden fixture)

| Input | Value |
|-------|-------|
| Basic pension | ₹25,000 |
| Commutation requested | 40% |
| Factor at age | 9.073 |

| Result | Amount |
|--------|--------|
| Commuted portion | ₹10,000 / month |
| Lump sum | 10,000 × 12 × 9.073 = **₹10,88,760** |
| Residual pension | **₹15,000** / month |

In the case UI, open **How is this calculated?** — steps `commuted_portion`, `commutation_lump_sum`, and `residual_pension` show the same formulas with revision IDs.

### 1.4 Family / death cases

Family pension cases normally get **family pension + death gratuity**, not commutation, unless rules and category configuration allow otherwise. Retirement / superannuation intake asks for **commutation %**.

---

## 2. Gratuity (DCRG)

**Gratuity** is a **lump sum** (GPO). **Emoluments** for gratuity are usually **pensionable pay** (average emoluments from the case). Rule `gratuity_emoluments_basis`:

- **`BASIC`** — pensionable pay only (baseline).
- **`BASIC_PLUS_DA`** — pensionable pay plus DA where rules require it.

**Half-year units** used in retirement gratuity are the same qualifying-service half-years as pension (completed six-month periods).

### 2.1 Retirement / superannuation gratuity

When the employee has enough qualifying service for **pension** (subject to `minimum_qualifying_service_years` and category):

```
formula_amount = emoluments × gratuity_rate_per_half_year
                 × MIN(half_year_units, gratuity_max_half_years)

gratuity = MIN(
  formula_amount,
  emoluments × gratuity_multiplier_cap,
  gratuity_ceiling
)
```

**Baseline candidate values** (confirm per tenant GR):

| Rule | Typical value |
|------|----------------|
| `gratuity_rate_per_half_year` | 0.25 |
| `gratuity_max_half_years` | 66 |
| `gratuity_multiplier_cap` | 16.5 |
| `gratuity_ceiling` | ₹14,00,000 (revisions may apply ₹20 lakh etc.) |

**Example:** emoluments ₹50,000, 48 half-years → 50,000 × 0.25 × 48 = **₹6,00,000** (below 16.5× and ceiling).

### 2.2 Service gratuity (qualifying service below pension minimum)

If service is **too short for pension** (e.g. below 10 years unless category says otherwise):

```
gratuity = ½ × emoluments × half_year_units   (then gratuity_ceiling)
```

Rule key: `service_gratuity_rule` (baseline: `HALF_MONTH_EMOLUMENTS_PER_HALF_YEAR`).

### 2.3 Death gratuity (death in service)

Uses **`death_gratuity_slabs[]`** — multiples of emoluments by **years of qualifying service**, not the 0.25×half-year retirement formula.

**Baseline candidate pattern** (confirm Maharashtra slabs with the tenant):

| Qualifying service | Death gratuity |
|--------------------|----------------|
| &lt; 1 year | 2 × emoluments |
| 1 to &lt; 5 years | 6 × emoluments |
| 5 to &lt; 20 years | 12 × emoluments |
| ≥ 20 years | ½ × emoluments per half-year, subject to `max_multiple` (e.g. 33×) |

Then apply **`gratuity_ceiling`**.

**Example pattern:** 8.5 years QS, emoluments ₹29,600 → slab **5 to &lt; 20 years** → 12 × 29,600 = **₹3,55,200** (before recoveries and net).

### 2.4 Net gratuity paid

```
net_gratuity = gratuity
             − provisional_gratuity_paid
             − recoveries_from_gratuity
             − withheld_gratuity
```

Recoveries and nominee shares are configured on the case; withholdings follow orders and no-dues.

---

## 3. Commutation vs gratuity (quick comparison)

| | Commutation lump sum | Gratuity |
|---|----------------------|----------|
| **Purpose** | Trade part of monthly pension for cash now | Retirement benefit or death benefit lump sum |
| **Based on** | **Basic pension** × % × age **factor** × 12 | **Emoluments** and **service** (retirement) or **slabs** (death) |
| **Monthly effect** | Reduces pension until restoration | None on pension rate |
| **Typical document** | CPO | GPO |

Both lump sums may appear on the **first monthly bill** or a **separate bill**, per tenant `cycle_settings.lump_sum_routing`.

---

## 4. Where this is implemented

| Piece | Location |
|-------|----------|
| Rule definitions & golden cases | `docs/02-domain-pension-rules.md`, `seed/rules/`, `seed/calc-golden-cases.json` |
| Pure calculation | `packages/rules-engine/src/commutation.ts`, `gratuity.ts` |
| Case orchestration | `packages/rules-engine/src/case.ts` |
| UI calc steps | Case detail → **How is this calculated?** |

Tests: `packages/rules-engine/src/engine.test.ts` (gratuity, commutation, family/death scenarios).

---

## 5. Related open questions

Rates, slabs, emoluments basis for gratuity, commutation reduction start, and death slabs marked **[CANDIDATE]** in docs/02 must be confirmed with the corporation and published through **rule revisions** — never changed only in application code.

See [14-open-questions-and-decisions.md](../14-open-questions-and-decisions.md) (e.g. Q-04 gratuity emoluments, Q-25 commutation reduction start).