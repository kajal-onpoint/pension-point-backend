# 09 — Official Documents and Reports

All templates are tenant-configurable (EN/MR), versioned and approved before use. Create original designs per tenant. **Do not copy ZP letterheads, logos, form numbers or statutory wording** unless the tenant formally adopts them. Field lists below come from the ZP reference reports plus the research field map.

## 1. Case documents (issued at authorization)

### 1.1 Summary / Calculation Sheet
Employee & pensioner: name (EN/MR), PPO no./date, pension commencement date, family pensioner name, office/department, DOB, DOR/date of death, DOJ, retirement type, last pay level/scale, confirmation date, last/average pay.
Service: total qualifying, non-qualifying, added, net qualifying (Y-M-D), half-year units.
Entitlements: pension (formula shown: `pay × 50% × QS/20`, from date), enhanced family pension (amount, period), ordinary family pension, gratuity (formula `pay × units / 4`), 40% commutable portion, age next birthday, factor, commutation lump sum (`portion × factor × 12`), residual pension, recovery from gratuity.
Lineage: rule revision IDs and GR references for each line. Signatories (Accounts Officer, Deputy CAFO, or as configured). Outward no. and date.

### 1.2 PPO — Office / Disbursing copy
PPO no. and date; addressee (disbursing authority); pensioner identity block (name, category, sanction date, age, height, identification marks, DOB, department, residence); monthly pension amount in figures and words; commencement date; instruction to pay with DR, less income tax, after a receipt; family pension clause (enhanced amount until date X, then ordinary amount until death or remarriage of the named family pensioner); gratuity amount; recovery amount; commutation amount; commuted portion ("pension sold"); residual pension; statutory notes (e.g. pension not attachable for debts — tenant to confirm wording); **month-wise payment acknowledgement grid** (configurable on/off: month × date of payment × disbursing officer initials, multi-year); identification notes; signatory.

### 1.3 PPO — Pensioner copy
Same core facts, written for the pensioner, with instructions, contact details and a QR verification code. Space for the pensioner's signature at first payment.

### 1.4 GPO (Gratuity Payment Order)
Reference to the PPO; subject; sanction text; gratuity amount (figures and words); identification particulars; instruction to deduct any previously paid gratuity and pay the net; recovery amount; head of account; copies to (as configured); receipt on the reverse.

### 1.5 CPO (Commutation Payment Order)
Reference to the PPO; original pension; commuted portion; lump-sum amount; instruction to record against the PPO; residual pension effective from the earlier of 3 months from the order date or the date of payment (rule-driven text); restoration date; copies to.

### 1.6 Covering letter (forwarding PPO/GPO/CPO)
To the disbursing authority with the list of enclosures and the instruction to obtain the pensioner's signature at first payment.

## 2. Monthly documents
| Document | Content |
|---|---|
| **Pension bill (pensioner-wise schedule)** | Columns per 05 §3, grouped and subtotalled; bank details masked to last 4 on screen and full in the treasury file only |
| **Change statement** | Per 05 §4: per PPO per changed component, last vs current, totals, net-pay difference, DDO verification text, verification timestamp |
| **Consolidated bill** | Per 05 §6: tenant format; MTR-44A-style reference layout available (head of account, gross, recoveries, net, amount in words, certificates, beneficiary/bank, DDO and controlling officer blocks, "for treasury use" and "for audit office use" sections) |
| **Payment file** | PPO, name, IFSC, account, amount, narration; format per bank/treasury |
| **Bank-wise summary** | Bank, count, amount |
| **Held / detached list** | LC detached, suspended, with months held and amounts |
| **Failed credits** | From reconciliation, with reason and action |
| **Pension slip** (pensioner) | Month, components, net, credit date |

## 3. Registers and MIS
Inward register; pendency by stage with ageing buckets (0–7, 8–15, 16–30, 30+ days); returned cases with reasons; approvals log; PPO/GPO/CPO registers; active pensioner register by category; LC status (Attached/Detached, last paid month, source); recovery register and balances; TDS register / Form 16 data; requests and grievances register; audit export; leadership dashboard (outgo trend, retirements forecast, liability).

## 4. Rendering rules
- A4 portrait (bills may be landscape). Margins for punching. Page X of Y. Running header with the tenant name, document number and date.
- Marathi typography: Noto Sans Devanagari / Mukta; test conjuncts.
- Amounts: ₹ with Indian grouping; amounts in words EN ("Eleven Crore Fifty One Lakh …") and MR.
- Dates DD/MM/YYYY.
- DRAFT watermark until tenant go-live; "REISSUED – supersedes No. X" on reissues.
- Each document footer: generated-by system text, document hash (short) and a verification QR.
