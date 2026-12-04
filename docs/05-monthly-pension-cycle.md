# 05 — Monthly Pension Cycle (Roll → Change Statement → Bill → Treasury → Reconciliation)

This is the work the Pension Disbursing Cell and Accounts do **every month for every pensioner**. It matters as much as the new-case workflow. The design mirrors what the ZP system produces (pension bill, change statement, MTR-44A, LC status) and what TMC described: *each month the pension department sends a consolidated bill to the treasury. Later the treasury will credit each pensioner directly.*

## 1. Calendar (configurable per tenant; illustrative)
| When | Stage | Owner |
|---|---|---|
| 1st | Month opens: system builds the draft roll from last month's closed roll plus events | System |
| 1st–15th | Prepare: adjustments, LC updates, deaths, bank changes, new pensioners | Pension Disbursing Cell |
| by 18th | Verify changes (change statement review) | Accounts Officer |
| by 20th | Approve roll, generate and sign the consolidated bill and payment file | CAFO / DDO |
| 20th – month end | Treasury / bank processing | Treasury (manual, file or API) |
| 1st of next month | Credit date; reconcile; carry failures as pending; close month | Disbursing Cell |

## 2. Roll generation algorithm (job `roll.open(tenant, month)`)
```
input: closed roll of M-1 (snapshot), pensioner master, events with effective date ≤ end of M,
       active rule revisions for M, adjustments targeting M
for each pensioner in master where status in (ACTIVE, DETACHED, SUSPENDED) or has an event in M:
  base         = current basic / family pension (after any revision effective ≤ M)
  cvp          = Σ commutations where reduction_start ≤ M < restoration_month
  addl         = additional pension slab for the age attained by the end of M (whole birthday month, per additional_pension_effective_rule)
  dr           = ROUND(dr_rate(M) × (base + addl))                  // see 02 §8
  arrears      = Σ adjustments(kind=ARREAR, M) + system arrears (DR retro, held-month release, first-month)
  lumps        = gratuity / CVP lump sums due in M (if lump_sum_routing = MONTHLY_BILL)
  deductions   = Σ adjustments(kind=RECOVERY|TDS, M) (recurring + one-time; respect instalment counts and caps)
  hold?        = status DETACHED/SUSPENDED → line marked HELD, amount accrues to pending_held
  part-month   = pro-rata for start/stop in M (rule)
  line         = components {...}, net, held flag, reasons[]
diff each line vs M-1 line component-by-component → change reasons
```
- **Reasons are generated, not typed:** NEW_PENSIONER, STOPPED_DEATH, FAMILY_PENSION_STARTED, COMMUTATION_RESTORED, COMMUTATION_STARTED, ADDITIONAL_PENSION_SLAB (80/85/…), DR_RATE_CHANGE, DA_ARREAR, PENSION_ARREAR, ARREAR_ENDED, RECOVERY_STARTED/ENDED/INSTALMENT_CHANGE, TDS_CHANGE, LC_DETACHED, LC_REATTACHED_ARREARS, BANK_CHANGED (amount unchanged but must be verified), REVISION, MANUAL_DUES (non-computational entry).
- The roll is regenerated (idempotently) whenever an input changes while in **Prepare**. After **Freeze**, inputs for M are locked; new entries target M+1.

## 3. Components (line columns)
Matches the ZP pension bill so a tenant can produce the same format:
`full_basic`, `additional_80`, `additional_85`, `additional_90`, `additional_95`, `additional_100`, `dr`, `pension_arrear`, `da_arrear`, `other_arrear`, `commutation_paid`, `gratuity_paid`, `gross`, `cvp1`, `cvp2`, `cvp3`, `commutation_deduction_total`, `income_tax`, `recovery_1`, `recovery_2`, `recovery_3`, `allowance_recovery`, `deduction_recovery`, `other_recovery`, `total_deductions`, `net`, plus `bank_name`, `branch`, `ifsc`, `account_masked`.
Internally store components as rows (`roll_line_components`: line_id, component_code, amount, source_ref) so new components can be added by config. Bill templates pick and order the columns.

## 4. Change statement (PP-8-4)
Modelled on the ZP "Forms Showing Employee-Wise Changes in Pay":
- Per PPO, per component that changed: **last month amount, current month amount, difference, reason**.
- Totals of changed components (last vs current), and **net pay of the whole roll: last month vs this month, difference**.
- The DDO verification statement (tenant text), e.g. *"I verify that I have checked the payments issued for the last month and all pensioner-wise recovery amounts shown, and the payments made accordingly are accurate."*, plus the verification timestamp and user.
- Default UI view: **changed pensioners only**, with a count of unchanged ones. One click shows all.
- Every stage screen of the monthly workflow shows the "Changes from last month" panel at the top (count and amount by reason).

## 5. Monthly bill workflow (process type `MONTHLY_BILL`)
| Stage | Who (TMC example) | What they do | Hooks |
|---|---|---|---|
| PREPARE | Pension Disbursing Cell | Enter adjustments, LC updates, deaths; checklist (new pensioners included, stoppages updated, arrears/recoveries entered, bank changes applied); **Freeze** | `FREEZE_ROLL` |
| VERIFY | Accounts Officer (Cash) | Review every change; checklist; approve or **send back** with remark | — |
| APPROVE_BILL | CAFO | Approve roll; **generate bill no.** and bill document | `GENERATE_BILL` |
| SIGN_SEND | CAFO / DDO | Sign (e-sign later) and send to treasury; generates the payment file | `GENERATE_PAYMENT_FILE`, `SUBMIT_TREASURY` |
| TREASURY | System / Treasury | Status: Submitted → Token issued → Passed → Paid | (status updates) |
| RECONCILE | Disbursing Cell | Import the bank response; mark failures; carry failed amounts to M+1 as pending; **Close month** | `CLOSE_MONTH` |

Send-back returns to PREPARE with the remark shown as a banner. Re-freeze is required.

## 6. Consolidated bill document (PP-9-1)
- Header: tenant letterhead, bill no., month, DDO code/designation, treasury, head of account.
- Summary: no. of pensioners, gross, each deduction head, net; amount in words (Indian system).
- Bank-wise breakup (count, amount).
- Certificates (tenant-configured text; ZP MTR-44A has five certificates a–e plus an unconditional-grant certificate; TMC will have its own).
- Annexure: pensioner-wise schedule (all components), or a pointer to the payment file.
- Signatories (prepared by, checked by, approved/DDO).
- **Template is tenant-configurable.** `seed` provides a generic layout and an MTR-44A-style reference.

## 7. Treasury hand-off (PP-9-3)
- **Today (v1):** manual. Download the bill PDF and payment file; record the treasury token no./date; update statuses by hand or by uploading the response file.
- **Later:** API integration with the treasury application, so the treasury credits each pensioner directly from the pensioner-wise file (as TMC described). Design the `TreasuryAdapter` interface now (see 10-integrations) with `submitBill`, `getStatus`, `fetchPaymentResults`.
- A mock adapter simulates statuses for demos and tests.

## 8. Reconciliation (PP-9-4)
- Import the response (CSV/XLSX/bank format) → match by PPO + account + amount.
- Each line: CREDITED or FAILED (reason: account closed, dormant, invalid IFSC, name mismatch, other).
- Failed → pensioner flagged; amount booked as `pending_failed_credit`. After the bank details are corrected (request workflow), it is released as a `PENDING_RELEASED` arrear in the next open roll.
- Month close: locks the roll, bill and statuses; snapshot stored (all components, rule revision IDs, totals, hash).

## 9. Holds and pending amounts
- **LC hold (Detached):** the line is excluded from the bill; the amount accumulates month by month. On re-attach, the system creates arrears for the held months (respecting each month's DR rate).
- **Court/administrative suspension:** same mechanics, with an order reference.
- **Withheld gratuity:** stays outside the roll until the release order; released as `gratuity_paid` in a roll or as a separate payment.

## 10. Supplementary bills
For lump sums or corrections after the main bill is signed: bill type `SUPPLEMENTARY`, same workflow (configurable), referencing the month. Duplicate protection checks PPO + component + month across main and supplementary bills.

## 11. Reports from the cycle
Pension bill (pensioner-wise), change statement, bank-wise summary, held/detached list, failed credits, recovery schedule and balances, TDS register, LC status (Attached/Detached, last paid month), month-on-month outgo trend.

## 12. Acceptance tests (summary)
1. Opening M from M-1 with no events gives identical lines and an empty change statement.
2. A new authorized pensioner joins with first-month arrears from the commencement date (and lump sums if routed via the bill).
3. Death on the 18th stops the pension; part-month per rule; overpayment, if any, becomes a recovery.
4. A pensioner turns 80 in M: the additional pension appears, DR increases, and the reason is shown.
5. Commutation restoration month: CVP removed; the reason is shown.
6. A retrospective DR GR creates DA arrears for each affected month.
7. LC detach then re-attach: held months are paid as arrears.
8. Send-back from VERIFY returns to PREPARE with the remark; the roll stays editable.
9. After freeze, a new adjustment targets M+1.
10. A failed credit is carried to M+1 as pending and released after a bank change.
11. Duplicate bill for the same month is blocked.
12. Totals: Σ lines = bill summary = payment file total.
