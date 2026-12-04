# 00 — Product Vision: Pension Point

## Vision statement
Every pension case in a Maharashtra municipal corporation moves from retirement papers to the first credit digitally and traceably, with no lost files. Every month's pension bill shows exactly what changed and why. Every pensioner can see their pension and give a life certificate from home.

## The product in one line
A configurable, multi-tenant pension platform: **"<Corporation> – Pension Point"**. One engine, many corporations, each with its own administrators, departments, users, approval chains, rule overrides, templates and branding.

## Why now / problem
- Pension cases move as paper files across 5–7 offices (Establishment, Department/Ward, HOD, AMC, Audit, CAFO/Accounts, Disbursing Cell). Files get delayed or lost, and nobody can see where a case is.
- Calculations (qualifying service, average pay, pension, gratuity, commutation, family pension) are done by hand. Errors cause rework and audit objections.
- The monthly pension bill is prepared manually. Arrears, recoveries, commutation restoration, age-80+ additional pension and life-certificate holds are tracked in registers, and verifying "what changed since last month" takes days.
- Elderly pensioners must visit offices for life certificates and status queries.
- Zilla Parishads already have a state system (Nivrutti Vetan Vahini, built by MahaIT, Rural Development Department). Municipal corporations have no equivalent product.

## Target market
1. **Primary:** Maharashtra's municipal corporations (Thane, Kolhapur, Pune, Pimpri-Chinchwad, Nashik, Nagpur, Navi Mumbai, Kalyan-Dombivli, Vasai-Virar, Solapur, Aurangabad/Chhatrapati Sambhajinagar and others). They share the MCS Pension Rules baseline, with local variations in designations, approval chains and resolutions.
2. **Secondary (later):** Municipal councils, other local bodies, boards and corporations, and Government of Maharashtra departments that run their own pension processing.

## Tenants at launch
| Tenant | Role |
|---|---|
| **TMC – Pension Point** (Thane Municipal Corporation) | Pilot tenant; requirements source |
| **KMC – Pension Point** (Kolhapur Municipal Corporation) | Second tenant; proves onboarding by configuration |

## Personas
| Persona | Needs |
|---|---|
| **Platform Super Admin** (onPoint Nexus) | Create tenants, apply the state rule baseline, onboard tenant admins, monitor health, support |
| **Tenant Admin** (corporation IT / Accounts, or onPoint acting on their behalf) | Configure departments, wards, designations, users, roles, workflows, rule overrides, templates, number series, integrations |
| **Establishment Clerk** | Open cases quickly, enter or import data once, see what is missing, fix returned cases |
| **Approvers** (Ward Officer / HOD, AMC, Audit Officer, CAFO / Accounts Officer, others as configured) | A clear queue; see only what they must verify; approve, return or reject with remarks; see the calculation lineage |
| **Pension Disbursing Cell** | Maintain pensioner master, life certificates, requests; prepare the monthly roll; enter arrears and recoveries; reconcile payments |
| **Auditor** (read-only) | See any case, snapshot, bill and audit trail; nothing editable |
| **Commissioner / leadership** | Pendency, ageing, liability and monthly outgo at a glance |
| **Pensioner / family pensioner** | Slips, life certificate from home, requests, grievances, in Marathi, with large text |
| **Retiring employee** | Track their case and see estimated benefits |

## Product principles
1. **Configure, don't customise.** A new corporation is onboarded by an admin in days, not by developers.
2. **Same offices, digital file.** We mirror the corporation's real approval chain. We do not reinvent their governance.
3. **Show the change.** At every stage of the monthly cycle, show what changed from last month and why.
4. **Rules are versioned evidence.** Every rupee can be traced to inputs, a rule revision and a GR reference.
5. **Human decides.** The system prepares, checks and flags; officers decide. No AI in the decision path.
6. **Built for seniors and clerks.** Simple screens, Marathi first-class, large touch targets, few steps.
7. **Secure and auditable by default.** Least privilege, masking, append-only audit.

## Success measures (baselines to be measured at pilot start; targets set with each tenant)
- Median days from case initiation to PPO issue.
- First-time-right submission rate; return rate by stage and reason.
- Monthly bill preparation time (roll open to bill signed).
- Percentage of pensioners giving life certificates digitally.
- Pensioner status queries handled without an office visit.
- Calculation corrections raised by Audit.
- Time to onboard a new tenant (target: under 10 working days of configuration, excluding data migration).

## Out of scope (v1)
- NPS and RNPS calculations (records only).
- Payroll and HRMS replacement.
- Direct treasury API integration (v1 uses file or manual hand-off with a mock; API comes later).
- AI and OCR features (Phase 4, assistive only).
- Aadhaar e-KYC and biometric (separate regulated workstream).
