# 02 — Domain: Maharashtra Pension Rules and Calculations

> **Status legend.** **[CONFIRMED-OBS]** = verified by arithmetic on real ZP output (amounts reconcile exactly). **[CANDIDATE]** = from the MCS rules / briefing / research PRD, believed correct, but must be confirmed by the tenant's Accounts and Legal before activation. **[TO CONFIRM]** = value unknown; the engine must block until it is configured.
>
> Each parameter has exactly one status, the same as its `status` in `seed/rules/maharashtra-mcs-1982.v0.json`; evidence goes in the note. A `TO_CONFIRM` parameter always has `value: null`.
>
> Nothing in this file is a code constant. Each parameter below has a `key` that exists in `seed/rules/maharashtra-mcs-1982.v0.json`. The engine reads it from the active rule revision for the tenant and event date.

## 1. Legal framework
- **Scope: Maharashtra only (D-16).** Every tenant is a Maharashtra local body on the single baseline `maharashtra-mcs-1982`. Differences between local bodies are tenant choices, adoption dates and resolutions, never a second baseline (ADR-005).
- **Maharashtra Civil Services (Pension) Rules, 1982** (MCS Pension Rules), as adopted by each municipal corporation, sometimes with local General Body resolutions.
- **Maharashtra Civil Services (Commutation of Pension) Rules, 1984.**
- Government Resolutions (GRs) revise DR, ceilings, commutation tables and pay commission fixation. Each revision is a `rule_revision` with its GR number and date.
- **GR configuration (D-19).** Any GR, old or new, is entered in the app with the rules it changes; a tenant adopts state GRs from its own date. The calculation for an event uses only the GRs the tenant adopted or recorded, in force on the statutory event date. Baseline 0.4.0 carries era values for the 5th PC (1996–2005), 6th PC (2006–2015) and 7th PC (2016–) and DR history from 1996; every value not read from the 1 Mar 2019 GR is CANDIDATE and its GR is marked VERIFY.
- **Pay commissions as data.** Each commission (4th to 7th seeded, VERIFY) is a dated pay structure: scales, pay band + grade pay, or matrix, with a fitment factor and a concordance from the previous commission. It is in force for a tenant from the date the tenant adopts its GR. The intake checks the pay entered against the level, and fitment fixes pay into the next commission (old pay × factor, level by concordance, first cell not below). A new commission is a record, not code.
- Every key the engine reads is listed in the rule catalogue (`packages/rules-engine/src/catalogue.ts`) with its value shape, so a GR can set any of them. New option keys: `notional_increment_rule` (+ `notional_increment_rate`), `pension_revision_method` (+ `pension_revision_multiplier`).
- Employees joining on or after 1 Nov 2005 are under **NPS** (and the state's **RNPS** option). v1 records the scheme but does not calculate it.
- A pensioner draws only one service pension for the same service (Rule 21). Family pension is separate.

## 2. Pension categories (tenant can enable/disable and rename)
| Code | Category | Rule ref | Notes |
|---|---|---|---|
| `SUPERANNUATION` | Superannuation pension | R63 | Retirement at the prescribed age |
| `RETIRING` | Retiring / voluntary pension | R64–66 | Voluntary after 20 (VRS) or 30 years of qualifying service |
| `INVALID` | Invalid pension | R68–80 | Medical board certificate required |
| `COMPENSATION` | Compensation pension | R81–84 | Post abolished |
| `COMPULSORY` | Compulsory retirement pension | (tenant) | Seen in ZP LC report; confirm the rule mapping |
| `COMPASSIONATE` | Compassionate allowance | R100–103 | ≤ ⅔ of the invalid pension otherwise admissible; discretionary |
| `FAMILY` | Family pension | R116 | Death in service or death of a pensioner |
| `PROVISIONAL` | Provisional pension | (tenant) | Paid while the final case is pending; adjusted later |

## 3. Common inputs and derivations

### 3.1 Dates
- `superannuation_age_years` **[CANDIDATE]**: 58 for most posts, 60 for Group D / Class IV (by designation group). Configurable by designation group.
- Date of superannuation = **last day of the month** in which the employee reaches the age (rule `superannuation_date_rule = END_OF_MONTH`) **[CANDIDATE]**. If the birthday is the 1st, it is the last day of the previous month (`birthday_on_first_rule = PREVIOUS_MONTH_END`) **[CANDIDATE]**.
- Pension commencement = the day after retirement, or the day after death (family pension).

### 3.2 Qualifying service (QS)
```
gross_service       = DOR − DOJ (Y-M-D, inclusive per rule `service_end_inclusive`)
non_qualifying      = Σ periods with a break type marked non-qualifying (EOL without MC, suspension treated as non-duty, unauthorised absence, etc.)
added_service       = any weightage/added years allowed by rule (rare; default 0)
qualifying_service  = gross − non_qualifying + added
```
- The break types and whether each is qualifying are configuration (`break_types[]`).
- `half_year_units` = completed six-month periods of QS **[CANDIDATE]**. Rounding of a fractional period is `qs_fraction_rule = THREE_MONTHS_OR_MORE_AS_HALF_YEAR` **[CANDIDATE, low confidence]**.
- Store QS as years, months and days, plus the derived half-year units.

### 3.3 Pensionable pay
- `pensionable_pay_basis` = `MAX_OF_BOTH` **[CANDIDATE, Q-03]**: 50% of last basic pay or of the 10-month average, whichever is more beneficial (GR PEN-2019/C.R.58/SER-4 of 1 Mar 2019, para 5.1). Confirm that the tenant adopted the GR.
- The ZP form includes a 10-month average calculator (pay in pay band + grade pay per month, averaged). We provide the same calculator: month rows, auto-sum and average, with source evidence.
- 7th Pay Commission: "basic pay" = pay in the pay matrix level. Grade pay is only for pre-7th PC cases.

## 4. Service pension (superannuation, retiring, invalid, compensation)
```
qs_used        = MIN(qualifying_service_years, full_pension_service_years)        // full_pension_service_years = 20 [CANDIDATE]
basic_pension  = pensionable_pay × pension_rate × qs_used / full_pension_service_years   // pension_rate = 0.50 [CANDIDATE]
basic_pension  = MAX(basic_pension, minimum_pension)                               // minimum_pension = 7,500 [CONFIRMED-OBS: many ZP bill rows sit at exactly 7,500; verify the GR]
```
- `minimum_qualifying_service_years` = 10 **[CANDIDATE]**. Below it: gratuity only (service gratuity), no monthly pension, unless the category rule says otherwise (invalid pension may differ).
- **Briefing example (golden case GC-01):** QS 24 years, pensionable pay ₹50,000 → basic pension ₹25,000.
- **Compassionate allowance:** ≤ `compassionate_max_fraction` (⅔) × the invalid pension that would be admissible. The amount is entered by the sanctioning authority within that cap.

## 5. Family pension
```
enhanced_fp  = last_pay × fp_enhanced_rate                 // 0.50 [CANDIDATE] (rate seen in ZP PPO text; not verified by arithmetic)
ordinary_fp  = last_pay × fp_ordinary_rate                 // 0.30 [CONFIRMED-OBS] (ZP summary shows 30%)
enhanced_fp  = MIN(enhanced_fp, service_pension_that_would_be_admissible)  // cap [CANDIDATE]
// death in service (on or after 1 Jan 2016):
enhanced_end = death_date + fp_enhanced_years_death_in_service      // 10 years, no age limit [CANDIDATE: 2019 GR para 7.1]
// death after retirement:
enhanced_end = EARLIER( death_date + fp_enhanced_years, date pensioner would have turned fp_enhanced_until_age )
               // fp_enhanced_years = 7, fp_enhanced_until_age = 65 [CONFIRMED-OBS in ZP PPO wording; unchanged by 2019 GR para 7.2]
```
- After `enhanced_end`, the ordinary rate applies for life of the eligible member, or until remarriage or other ineligibility (per family member rules).
- Minimum family pension floor `minimum_family_pension` = 7,500 **[CANDIDATE]** (assumed equal to the minimum pension).
- Eligibility order and conditions (spouse, then minor children, disabled children, dependent parents, unmarried/divorced/widowed daughters, etc.) are configured as `family_eligibility_rules` **[CANDIDATE: spouse, son, daughter, disabled child, dependent parent; confirm daughter and remarriage rules with the tenant]**. Store each member's eligibility start/end and the reason.
- Death of a pensioner → a family pension conversion case, pre-filled from the PPO (the PPO already names the family pensioner and both amounts, as in the ZP PPO).

## 6. Gratuity (DCRG)
### 6.1 Retirement gratuity
```
retirement_gratuity = MIN( pensionable_pay × gratuity_rate_per_half_year × MIN(half_year_units, gratuity_max_half_years),
                           pensionable_pay × gratuity_multiplier_cap,
                           gratuity_ceiling )
// gratuity_rate_per_half_year = 0.25, gratuity_max_half_years = 66, gratuity_multiplier_cap = 16.5 [CANDIDATE]
// gratuity_ceiling = 14,00,000 [CANDIDATE: 2019 GR para 6, from 1 Jan 2016; ₹20 lakh approved Oct 2024, add a revision when its GR is known]
```
- "Emoluments" for gratuity may include DA in some rules (`gratuity_emoluments_basis = BASIC | BASIC_PLUS_DA`) **[CANDIDATE, Q-04]**: baseline value `BASIC`, as in the research workbook; low confidence.
- **Golden case GC-02:** pay ₹50,000, 48 half-years → ₹6,00,000 (below the 16.5× cap of ₹8,25,000).

### 6.2 Death gratuity (death in service)
Slab-based by length of service **[CANDIDATE: central pattern; confirm the Maharashtra slabs]**:
| QS | Death gratuity |
|---|---|
| < 1 year | 2 × emoluments |
| 1 to < 5 years | 6 × emoluments |
| 5 to < 20 years | 12 × emoluments |
| ≥ 20 years | ½ × emoluments per half-year, max 33 × emoluments |
Stored as `death_gratuity_slabs[]`. Subject to `gratuity_ceiling`.

### 6.3 Net gratuity
`net_gratuity = gratuity − provisional_gratuity_paid − recoveries_from_gratuity − withheld_gratuity`. Withheld gratuity is held pending no-dues or inquiry and is released by an order later. Nominee shares split the gratuity when it is payable to nominees.

## 7. Commutation (CVP)
```
commuted_portion = ROUND( basic_pension × MIN(requested_pct, commutation_max_pct) )     // commutation_max_pct = 0.40 [CONFIRMED-OBS] (ZP shows "40%")
factor           = commutation_table[age_next_birthday]                                 // [CANDIDATE: 2019 GR Annexure I, retirements from 1 Jan 2019; ages 52 and 76 look misprinted]
lump_sum         = ROUND( commuted_portion × 12 × factor )
residual_pension = basic_pension − commuted_portion
restoration_date = commutation_payment_date + commutation_restoration_years             // 15 years [CANDIDATE]
```
- Age is taken **on the next birthday** after the date of retirement or of commutation, per the rule `commutation_age_basis` **[CANDIDATE]**.
- **The ZP CPO wording** says the reduced pension applies from the earlier of (3 months from the order date) or (the date the lump sum is paid). Stored as `commutation_reduction_start_rule` **[CANDIDATE, Q-25]**. ZP bill row ZP-E (golden RL-05) pays the lump sum with no CVP deduction in that month, which suggests the reduction starts the month *after* payment in practice. Allowed values: `EARLIER_OF_3_MONTHS_FROM_ORDER_OR_PAYMENT_DATE` | `FROM_MONTH_AFTER_PAYMENT`. Baseline value is now `FROM_MONTH_AFTER_PAYMENT` (matches observed practice; the 2019 GR is silent).
- Multiple commutations / CVP portions exist in practice: the ZP bill has **CVP1, CVP2, CVP3** columns (e.g. a second commutation after a revision). Model `commutations[]` per pensioner, each with portion, lump sum, payment date and restoration date.
- **Golden case GC-03:** basic ₹25,000, 40%, factor 9.073 (test fixture only) → portion ₹10,000; lump sum ₹10,88,760; residual ₹15,000.
- If no factor is configured for the age, the engine **blocks** (TC-07).

## 8. Monthly entitlement (what goes in the roll)
All verified exactly against ZP pension bill rows. **[CONFIRMED-OBS]**
```
full_basic          = basic pension (or family pension) before commutation
additional_pension  = ROUND( full_basic × additional_pension_rate(age_attained_by_end_of_month(M)) )   // slabs below; the slab applies for the whole month in which the birthday falls (additional_pension_effective_rule)
dr                  = ROUND( (full_basic + additional_pension) × dr_rate(month) )          // DR on UNCOMMUTED basic + additional
cvp_total           = Σ active commuted portions (CVP1 + CVP2 + CVP3)
pension_payable     = full_basic − cvp_total + additional_pension + dr
gross               = pension_payable + pension_arrears + da_arrears + other_arrears + commutation_lump_sum + gratuity_lump_sum
deductions          = income_tax + recovery1 + recovery2 + recovery3 + allowance_recovery + deduction_recovery + other_recovery
net                 = gross − deductions
```
Evidence (anonymised ZP rows):
| Row | Full basic | CVP | Additional | DR | Gross/Net | Check |
|---|---|---|---|---|---|---|
| ZP-A | 8,109 | 0 | 1,622 (20%) | 5,839 | 15,570 | 0.6×(8109+1622)=5838.6→5839 ✔ |
| ZP-B | 7,500 | 0 | 1,500 (20%) | 5,400 | 14,400 | ✔ (also shows the 7,500 floor) |
| ZP-C | 31,050 | 12,420 | 0 | 18,630 | 37,260 | DR on 31,050 not on 18,630 ✔ |
| ZP-D | 12,203 | 1,035 | 0 | 7,322 | 18,490 | 11,168+7,322 ✔ |
| ZP-E (new) | 19,500 | 0 | 0 | 11,700 | 14,74,808 | + arrear 62,400 + CVP lump sum 7,66,958 + gratuity 6,14,250 ✔ |

### 8.1 Additional pension for old age
| Age reached | Additional % of basic | Status |
|---|---|---|
| 80 to < 85 | 20% | **[CONFIRMED-OBS]** |
| 85 to < 90 | 30% | [CANDIDATE] |
| 90 to < 95 | 40% | [CANDIDATE] |
| 95 to < 100 | 50% | [CANDIDATE] |
| 100+ | 100% | [CANDIDATE] |
- The slab applies from the first day of the month in which the pensioner (or family pensioner) attains the age `additional_pension_effective_rule = FROM_FIRST_OF_MONTH_OF_BIRTHDAY` **[CANDIDATE]**. The ZP change statement shows "Eighty" appearing in the month of the birthday.
- The roll engine must detect slab changes automatically from DOB, and the change statement must show them.

### 8.2 Dearness Relief (DR)
- DR is the rule key `dr_rate`: **one revision per GR**, holding a single rate; the revision's `effective_from/to` is the rate's period. The DR "schedule" is simply the list of `dr_rate` revisions. Table-shaped rules (commutation factors, slabs) are replaced whole by a new revision. 60% from Jan 2026 **[CONFIRMED-OBS: DR = 60% in ZP bill rows; confirm the latest GR]**.
- When a GR is issued retrospectively, the roll generates **DA arrears** for the months between `effective_from` and the current month: Σ (new rate − old rate) × base for each month. These show as the `da_arrears` component and in the change statement.

### 8.3 Rounding
- `rounding_rule` = `HALF_UP_RUPEE` per component **[CONFIRMED-OBS]** (5838.6→5839, 1621.8→1622).
- Each component is rounded separately, then summed (observed). Configurable.

### 8.4 Part-month payments
- First month (commencement mid-month) and last month (death mid-month): `part_month_rule` = `PRO_RATA_CALENDAR_DAYS` **[CANDIDATE]**. Arrears for months between commencement and the first roll are paid as `pension_arrears` (observed: new pensioners in the ZP change statement show "Pension Arrear" plus "Gratuity" in the first bill).

### 8.5 Lump sums through the monthly bill
- ZP pays **gratuity** and the **commutation lump sum** through the monthly pension bill in the pensioner's first month (columns "Gratuity" and "Commu. Paid"). The tenant chooses `cycle_settings.lump_sum_routing = MONTHLY_BILL | SEPARATE_BILL`.

## 9. Recoveries and deductions
- Types (config): excess payment, government dues, advance balance (festival / vehicle / house building), court-ordered, accommodation dues, other; plus income tax (TDS).
- Each recovery has: source order, total, instalment amount, from/to month, number of instalments, paid count, balance, and "from pension" or "from gratuity".
- `max_recovery_pct_of_pension` **[TO CONFIRM]**: caps the monthly recovery so net pension is not driven below a threshold. If no rule is configured, no cap is applied, but the cap check is shown as "not configured".
- The ZP bill has three pension recovery slots plus allowance, deduction and other recovery. We model recoveries as a list, and the bill template maps them into whatever columns the tenant's bill format needs.

## 10. Life certificate (LC)
- Annual cycle, typically due in **November** (`lc_due_month = 11`) **[CANDIDATE]**. LC and lump-sum settings are operational, not statutory: they live in the tenant's `cycle_settings` (06 §2), not in rule revisions. Sources: provider (Jeevan Pramaan-type), bank, office, app.
- If no LC is received by `lc_due_month + lc_grace_months`, the pensioner is **Detached** (excluded from the bill). The ZP LC report shows Attached/Detached plus the last bill-paid date. On receipt, they are re-attached and the held months are paid as arrears.
- First-year pensioners are exempt (`lc_exempt_first_months`) **[TO CONFIRM]**.

## 11. Income tax
- TDS is computed outside v1. The Disbursing Cell enters a monthly TDS amount per pensioner (recurring) from the declaration. Form 16 generation is a Phase 2 report (sum of TDS and gross).

## 12. Status and event model (pensioner)
`ACTIVE → DETACHED (LC) → ACTIVE` · `ACTIVE → SUSPENDED (order) → ACTIVE` · `ACTIVE → STOPPED (death) → [family pension case → new FAMILY pensioner ACTIVE under the same PPO, next beneficiary_seq]` · `ACTIVE → TRANSFERRED_OUT`.
Each transition has an effective date, a reason and a document. The roll engine applies transitions by effective date.

## 13. Parameters the tenant must confirm before go-live (checklist)
1. Superannuation ages by group; the end-of-month rule; the birthday-on-the-1st rule.
2. Pensionable pay basis (LAST / AVG10 / MAX).
3. Full pension service years and pension rate; minimum QS; minimum pension.
4. Family pension rates, enhanced period and age, eligibility order, minimum family pension.
5. Gratuity: rate, max half-years, multiplier cap, monetary ceiling, emoluments basis, death gratuity slabs.
6. Commutation: max %, factor table (by GR), age basis, restoration years, reduction start rule.
7. DR schedule (all GRs from the earliest legacy pensioner's relevance onward, for arrears).
8. Additional pension slabs and effective rule.
9. Rounding; part-month rule; recovery cap.
10. LC cycle month, grace period, exemptions.
11. Lump-sum routing; bill format; head of account; treasury mode.

## 14. Rule areas not yet in the baseline (from the domain brainstorm, 30 Nov 2026)
These are known to exist in Maharashtra practice but have no key in `seed/rules/maharashtra-mcs-1982.v0.json` yet. Each needs confirmation (doc 14, Q-27 onward) and then a key added through `/rule-change`, with value null and status TO_CONFIRM until confirmed. Until then the engine must not compute them; staff handle them as manual adjustments with a reason.

| Area | What must be modelled | Proposed key or entity | Question |
|---|---|---|---|
| Interest on delayed gratuity or pension | Rate schedule, grace period from the due date, who bears it | `delay_interest_rate` (schedule), `delay_interest_grace_days` | Q-31 |
| Departmental or judicial proceedings | Provisional pension, gratuity withheld until conclusion, pension cut or withholding by order | `departmental_proceedings` entity linked to the case | Q-32 |
| More than one eligible spouse | Family pension split in equal shares; a share passes on when a spouse dies or becomes ineligible | `fp_share_rule` + beneficiary `share_fraction` | Q-07 |
| Death before commutation becomes absolute | No commutation; family gets the full pension; lump sum not paid | `commutation_absolute_rule` | Q-33 |
| Missing employee or pensioner | Waiting period after a police report, indemnity bond, then family pension and gratuity | Category `MISSING` + `missing_waiting_months` | Q-30 |
| Service in another local body or state government | Qualifying service counted; liability shared with the other body | `liability_shares` entity | Q-29 |
| Leap-day birth (29 Feb) | Which date is the birthday in non-leap years | `leap_day_birthday_rule` | Q-22 |
| Regularised temporary or daily-wage service | Counted fully, half or not at all | `regularised_service_rule` | Q-34 |
| Bulk revision (pay commission, minimum pension GR) | Concordance table or multiplier applied to every existing pension, with arrears | `revision_batches` + concordance `rate_tables` | Q-35 |

