# 04 — Workflow Engine

One generic, configurable engine (`packages/workflow-engine`) drives every approval process. The engine is **pure**: given a workflow definition (JSON), the current instance state, an actor (postings, roles) and an action, it returns the next state, the events to record and the notifications to send. The API persists the result.

## 1. Process types (each tenant configures a definition per type)
| Code | Subject entity | Typical stages (TMC baseline, illustrative) |
|---|---|---|
| `PENSION_CASE_NEW` | Pension case | Clerk (initiate) → Department/Ward verification → HOD → AMC sanction (conditional) → Audit → CAFO/Accounts authorization (PPO) → Disbursing Cell setup |
| `PENSION_CASE_FAMILY` | Pension case | Clerk → HOD → Audit → CAFO → Disbursing |
| `PENSION_REVISION` | Pension case (revision) | Clerk → Accounts → Audit → CAFO |
| `MONTHLY_BILL` | Monthly roll / bill | Prepare (Disbursing) → Verify changes (Accounts Officer) → Approve & generate bill (CAFO) → Sign & send (CAFO) → Treasury (system) → Reconcile (Disbursing) → Closed |
| `ADJUSTMENT_APPROVAL` | Adjustment entry (arrears/recovery above a threshold) | Disbursing (enter) → Accounts Officer (approve) |
| `PENSIONER_REQUEST_BANK` | Request | Disbursing (verify) → Accounts (approve) |
| `PENSIONER_REQUEST_GENERIC` | Request | Helpdesk/Disbursing (resolve) |
| `RULE_REVISION` | Rule revision | Maker (Tenant Admin/Accounts) → Checker (CAFO) |
| `CONFIG_PUBLISH` | Workflow/template/series | Maker → Checker |
| `DEATH_STOP` | Pensioner event | Disbursing (record) → Accounts (confirm stop + recovery) |

The ZP system's chain, for comparison (from the recordings and login IDs): **CLK (clerk) → AST (assistant) → JAO-PS → BDO → DyCEO → … → DyCAFO (approves)**. Same concept, different designations. This is exactly why chains must be configuration.

## 2. Definition schema (JSON, stored in `workflow_definitions`, versioned)
```jsonc
{
  "processType": "PENSION_CASE_NEW",
  "version": 3,
  "name": {"en": "New pension case", "mr": "नवीन निवृत्तीवेतन प्रकरण"},
  "stages": [
    {
      "key": "INITIATE",
      "name": {"en": "Case initiation", "mr": "प्रकरण सुरू करणे"},
      "assignee": {"type": "DESIGNATION", "designations": ["EST_CLERK"], "scope": "SAME_DEPARTMENT_AS_CASE"},
      "actions": ["SUBMIT"],
      "isInitiator": true
    },
    {
      "key": "DEPT_VERIFY",
      "name": {"en": "Department verification", "mr": "विभागीय पडताळणी"},
      "assignee": {"type": "DESIGNATION", "designations": ["WARD_OFFICER", "HOD"], "scope": "SAME_DEPARTMENT_AS_CASE"},
      "actions": ["APPROVE", "RETURN", "HOLD"],
      "returnTargets": ["INITIATE"],
      "checklist": [
        {"key": "svc_book_checked", "label": {"en": "Service record checked against service book", "mr": "[MR translation]"}},
        {"key": "no_dues", "label": {"en": "No-dues received from all departments", "mr": "[MR translation]"}}
      ],
      "requiredDocuments": ["SERVICE_BOOK", "NO_DUES"],
      "slaDays": 7,
      "escalateTo": {"type": "DESIGNATION", "designations": ["DY_COMMISSIONER_GAD"], "scope": "ALL"}
    },
    {
      "key": "AMC_SANCTION",
      "condition": {"or": [{"in": [{"var": "case.category"}, ["COMPASSIONATE", "INVALID"]]}, {">": [{"var": "calc.gratuity"}, 1500000]}]},
      "assignee": {"type": "DESIGNATION", "designations": ["ADDL_COMMISSIONER"], "scope": "ALL"},
      "actions": ["APPROVE", "RETURN", "REJECT"],
      "returnTargets": ["INITIATE", "DEPT_VERIFY"],
      "slaDays": 5
    },
    { "key": "AUDIT", "...": "..." },
    { "key": "AUTHORIZE", "actions": ["APPROVE", "RETURN"], "onApprove": ["SNAPSHOT_CALC", "ISSUE_PPO", "ISSUE_GPO", "ISSUE_CPO"] },
    { "key": "SETUP", "onApprove": ["CREATE_PENSIONER", "ADD_TO_ROLL"] }
  ],
  "terminal": {"approved": "ACTIVE", "rejected": "REJECTED"}
}
```

### 2.1 Assignee rules
- `DESIGNATION` + scope: `ALL` | `SAME_DEPARTMENT_AS_CASE` | `SAME_WARD_AS_CASE` | `LIST` (explicit departments).
- `ROLE` + scope.
- `USER` (named user; discouraged except for small tenants).
- `SYSTEM`: no human assignee; the stage advances only through system events (e.g. treasury status updates). Allowed actions: `STATUS_UPDATE`.
- `escalateTo` uses the same shape as `assignee`, and `type` is required.
- Resolution: active postings on today's date (including delegations) that match. If none match, the case goes to the **unassigned queue** with an admin alert. The item is visible to all eligible users; it is **claimed** on open or acted on by any of them (config: `claimMode = SHARED | CLAIM`).

### 2.2 Conditions
- Conditions are **JSONLogic** (decision D-11) over a read-only context: `case.*`, `calc.*`, `employee.*`, `tenant.*`. JSONLogic is data, so it is safe to store, diff and build with the admin expression builder. Use a vetted evaluator with operators restricted to an allowlist. **No `eval`, no string expression parsers.**
- A stage whose condition is false is **skipped** and recorded as "Skipped (condition)" in the timeline.

### 2.3 Actions
| Action | Effect | Remark |
|---|---|---|
| `SUBMIT` | Initiator sends to the next stage; validation must pass | optional |
| `APPROVE` | Moves to the next applicable stage; runs `onApprove` hooks | optional |
| `RETURN` | To one of `returnTargets`; case status `RETURNED`; the target sees remarks | **required** |
| `REJECT` | Terminal rejected (only where allowed) | **required** |
| `HOLD` / `RESUME` | Pauses the SLA clock | **required** |
| `REASSIGN` | Supervisor or admin moves to another eligible user | **required** |
| `WITHDRAW` | Initiator pulls back before the first action by the next stage | **required** |
| `STATUS_UPDATE` | System-only, on `SYSTEM` stages: records an external status (e.g. treasury Submitted → Paid) and advances when the terminal status arrives | system |

Stage fields: `key`, `name {en, mr}`, `assignee`, `actions`, `returnTargets`, `checklist [{key, label {en, mr}}]`, `requiredDocuments`, `slaDays` (working days) **or** `dueDay` (day of the month, for monthly processes such as `MONTHLY_BILL`), `escalateTo`, `condition` (JSONLogic), `onApprove`, `allowSameActor`.

- On **resubmit after return**: `resubmitTo = RETURNING_STAGE` (default) or `NEXT_STAGE_FROM_TARGET`. Configurable per definition.
- The checklist must be fully ticked before `APPROVE` (if the stage defines a checklist).
- **Separation of duties:** a user cannot act on two consecutive stages of the same instance unless `allowSameActor` is set (default false). The maker and checker of config must be different users.

### 2.4 Hooks (system actions at stage transitions)
`SNAPSHOT_CALC`, `ISSUE_PPO`, `ISSUE_GPO`, `ISSUE_CPO`, `CREATE_PENSIONER`, `ADD_TO_ROLL`, `FREEZE_ROLL`, `GENERATE_BILL`, `GENERATE_PAYMENT_FILE`, `SUBMIT_TREASURY`, `CLOSE_MONTH`, `APPLY_BANK_CHANGE`, `ACTIVATE_RULE_REVISION`, `PUBLISH_CONFIG`, `NOTIFY(template)`.
Hooks are idempotent and run in the same transaction as the transition, or as an outbox job for PDFs and notifications.

## 3. Instance state (persisted)
`workflow_instances`: id, tenant_id, process_type, definition_id + version, subject_type + subject_id, current_stage_key, status (IN_PROGRESS, RETURNED, ON_HOLD, APPROVED, REJECTED, WITHDRAWN), assigned_to (nullable), stage_entered_at, sla_due_at.
`workflow_events`: append-only; instance_id, from_stage, to_stage, action, actor_user_id, on_behalf_of_posting_id, remarks, checklist_json, attachments, created_at.

## 4. Case status (user-facing) mapping
Draft → Submitted → Under review (stage name) → Returned for correction → Resubmitted → Authorized (PPO issued) → Pension active. Exceptions: Rejected, On hold, Withdrawn, Reopened.

## 5. SLA and escalation
- `slaDays` per stage (working days by the tenant holiday calendar; calendar days if no holidays are configured).
- Job runs hourly: reminder at 80% of the SLA, escalation at 100% (notify the escalation target; optionally reassign). The overdue badge shows in queues and dashboards.

## 6. Versioning and migration
- In-flight instances keep their definition version.
- The admin may migrate instances to a new version where the current stage key exists in the new version; otherwise the migration is blocked for that instance.

## 7. Simulation (designer)
The designer can run a sample subject (pick an existing draft case, or enter attributes) and show which stages apply, who is eligible at each, and SLA totals. This is a must-have for corporations validating their delegation of powers.

## 8. Tests (must exist; see 13)
- Linear happy path; return to initiator and resubmit; return to a middle stage; conditional skip; no eligible assignee; delegation; separation-of-duties violation; reject only where allowed; checklist enforcement; version pinning.
