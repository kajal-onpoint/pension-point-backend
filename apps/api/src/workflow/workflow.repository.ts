/**
 * SQL for workflow_definitions, workflow_instances and workflow_events, plus the read-only
 * lookups the engine needs (who holds which designation, department codes). Postings and
 * designations belong to the access/config modules; this file only reads them.
 */
import { Inject, Injectable } from "@nestjs/common";
import type {
  ActorPosting,
  DirectoryUser,
  InstanceState,
  WorkflowDefinition,
  WorkflowEvent,
} from "@pp/workflow-engine";
import { TenantDb } from "../tenancy/tenant-db.service";

export interface DefinitionRow {
  id: string;
  process_type: string;
  def_version: number;
  definition: WorkflowDefinition;
  status: "DRAFT" | "PUBLISHED" | "RETIRED";
  maker_id: string | null;
  checker_id: string | null;
  maker_name: string | null;
  checker_name: string | null;
  updated_at: Date;
  version: number;
}

export interface InstanceRow {
  id: string;
  process_type: string;
  definition_id: string;
  definition_version: number;
  subject_type: "case" | "roll_month";
  subject_id: string;
  status: string;
  current_stage_key: string | null;
  sla_due_at: string | null;
  state: InstanceState;
  version: number;
}

export interface EventRow {
  id: string;
  from_stage: string | null;
  to_stage: string | null;
  action: string;
  actor_user_id: string | null;
  actor_name: string | null;
  on_behalf_posting_id: string | null;
  remarks: string | null;
  checklist: Record<string, boolean> | null;
  skipped: string[];
  external_status: string | null;
  hooks: string[];
  created_at: Date;
}

interface PostingLookupRow {
  user_id: string;
  user_name: string;
  posting_id: string;
  designation_code: string | null;
  scope_type: "ALL" | "DEPARTMENTS" | "OFFICES";
  scope_ids: string[];
  role_codes: string[];
  delegation_id: string | null;
}

const DEF_SELECT = `
  SELECT w.id, w.process_type, w.def_version, w.definition, w.status, w.maker_id, w.checker_id,
         mk.name AS maker_name, ck.name AS checker_name, w.updated_at, w.version
    FROM workflow_definitions w
    LEFT JOIN users mk ON mk.id = w.maker_id AND mk.tenant_id = w.tenant_id
    LEFT JOIN users ck ON ck.id = w.checker_id AND ck.tenant_id = w.tenant_id`;

const INSTANCE_COLS = `id, process_type, definition_id, definition_version, subject_type, subject_id,
  status, current_stage_key, sla_due_at::text AS sla_due_at, state, version`;

function toPosting(r: PostingLookupRow): ActorPosting {
  return {
    postingId: r.posting_id,
    designationCode: r.designation_code,
    roleCodes: r.role_codes ?? [],
    scope:
      r.scope_type === "ALL"
        ? { kind: "ALL" }
        : {
            kind: "LIMITED",
            departmentIds: r.scope_type === "DEPARTMENTS" ? r.scope_ids : [],
            officeIds: r.scope_type === "OFFICES" ? r.scope_ids : [],
          },
    ...(r.delegation_id ? { delegationId: r.delegation_id } : {}),
  };
}

@Injectable()
export class WorkflowRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  // ---- definitions

  listDefinitions(): Promise<DefinitionRow[]> {
    return this.db.query<DefinitionRow>(
      `${DEF_SELECT} WHERE w.tenant_id = $1 ORDER BY w.process_type, w.def_version DESC`,
      [this.t],
    );
  }

  async findDefinition(id: string): Promise<DefinitionRow | undefined> {
    const r = await this.db.query<DefinitionRow>(
      `${DEF_SELECT} WHERE w.tenant_id = $1 AND w.id = $2`,
      [this.t, id],
    );
    return r[0];
  }

  async published(processType: string): Promise<DefinitionRow | undefined> {
    const r = await this.db.query<DefinitionRow>(
      `${DEF_SELECT} WHERE w.tenant_id = $1 AND w.process_type = $2 AND w.status = 'PUBLISHED'`,
      [this.t, processType],
    );
    return r[0];
  }

  async draftOf(processType: string): Promise<DefinitionRow | undefined> {
    const r = await this.db.query<DefinitionRow>(
      `${DEF_SELECT} WHERE w.tenant_id = $1 AND w.process_type = $2 AND w.status = 'DRAFT'`,
      [this.t, processType],
    );
    return r[0];
  }

  async insertDraft(
    processType: string,
    definition: WorkflowDefinition,
    by: string,
  ): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO workflow_definitions (tenant_id, process_type, def_version, definition, status, maker_id, created_by, updated_by)
       SELECT $1, $2, coalesce(max(def_version), 0) + 1, $3::jsonb, 'DRAFT', $4, $4, $4
         FROM workflow_definitions WHERE tenant_id = $1 AND process_type = $2
       RETURNING id`,
      [this.t, processType, JSON.stringify(definition), by],
    );
    return r[0]!.id;
  }

  /** Only drafts change; the editor becomes the maker. False on a stale version. */
  async updateDraft(
    id: string,
    definition: WorkflowDefinition,
    expectedVersion: number,
    by: string,
  ): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE workflow_definitions SET definition = $3::jsonb, maker_id = $4, updated_by = $4,
              updated_at = now(), version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'DRAFT' AND version = $5 RETURNING id`,
      [this.t, id, JSON.stringify(definition), by, expectedVersion],
    );
    return r.length === 1;
  }

  /** Retires the published version and publishes the draft, in this transaction. */
  async publish(id: string, processType: string, checker: string): Promise<boolean> {
    await this.db.query(
      `UPDATE workflow_definitions SET status = 'RETIRED', updated_by = $3, updated_at = now(), version = version + 1
        WHERE tenant_id = $1 AND process_type = $2 AND status = 'PUBLISHED'`,
      [this.t, processType, checker],
    );
    const r = await this.db.query(
      `UPDATE workflow_definitions SET status = 'PUBLISHED', checker_id = $3, updated_by = $3,
              updated_at = now(), version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'DRAFT' AND maker_id IS DISTINCT FROM $3 RETURNING id`,
      [this.t, id, checker],
    );
    return r.length === 1;
  }

  async discardDraft(id: string, by: string): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE workflow_definitions SET status = 'RETIRED', updated_by = $3, updated_at = now(), version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND status = 'DRAFT' RETURNING id`,
      [this.t, id, by],
    );
    return r.length === 1;
  }

  async definitionVersion(id: string): Promise<DefinitionRow | undefined> {
    return this.findDefinition(id);
  }

  // ---- instances and events

  async insertInstance(i: {
    processType: string;
    definitionId: string;
    definitionVersion: number;
    subjectType: "case" | "roll_month";
    subjectId: string;
    state: InstanceState;
    by: string | null;
  }): Promise<string> {
    const r = await this.db.query<{ id: string }>(
      `INSERT INTO workflow_instances (tenant_id, process_type, definition_id, definition_version, subject_type,
              subject_id, current_stage_key, status, assigned_user_id, stage_entered_at, sla_due_at, state,
              created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$13) RETURNING id`,
      [
        this.t,
        i.processType,
        i.definitionId,
        i.definitionVersion,
        i.subjectType,
        i.subjectId,
        i.state.currentStageKey,
        i.state.status,
        i.state.assignedUserId,
        i.state.stageEnteredAt,
        i.state.slaDueAt,
        JSON.stringify(i.state),
        i.by,
      ],
    );
    return r[0]!.id;
  }

  async findInstance(id: string): Promise<InstanceRow | undefined> {
    const r = await this.db.query<InstanceRow>(
      `SELECT ${INSTANCE_COLS} FROM workflow_instances WHERE tenant_id = $1 AND id = $2`,
      [this.t, id],
    );
    return r[0];
  }

  /** Locks the row for the duration of the transaction (one action at a time per instance). */
  async lockInstance(id: string): Promise<InstanceRow | undefined> {
    const r = await this.db.query<InstanceRow>(
      `SELECT ${INSTANCE_COLS} FROM workflow_instances WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [this.t, id],
    );
    return r[0];
  }

  async saveState(
    id: string,
    state: InstanceState,
    expectedVersion: number,
    by: string | null,
  ): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE workflow_instances SET current_stage_key = $3, status = $4, assigned_user_id = $5,
              stage_entered_at = $6, sla_due_at = $7, state = $8::jsonb, updated_by = $9, version = version + 1
        WHERE tenant_id = $1 AND id = $2 AND version = $10 RETURNING id`,
      [
        this.t,
        id,
        state.currentStageKey,
        state.status,
        state.assignedUserId,
        state.stageEnteredAt,
        state.slaDueAt,
        JSON.stringify(state),
        by,
        expectedVersion,
      ],
    );
    return r.length === 1;
  }

  /** Open instances of a process type, for queues. */
  openInstances(processType: string): Promise<InstanceRow[]> {
    return this.db.query<InstanceRow>(
      `SELECT ${INSTANCE_COLS} FROM workflow_instances
        WHERE tenant_id = $1 AND process_type = $2 AND status NOT IN ('APPROVED', 'REJECTED')`,
      [this.t, processType],
    );
  }

  async appendEvent(
    instanceId: string,
    e: WorkflowEvent | (Omit<WorkflowEvent, "action"> & { action: "START" }),
    hooks: string[],
  ) {
    await this.db.query(
      `INSERT INTO workflow_events (tenant_id, instance_id, from_stage, to_stage, action, actor_user_id,
              on_behalf_posting_id, delegation_id, remarks, checklist, skipped, external_status, hooks)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13)`,
      [
        this.t,
        instanceId,
        e.fromStage,
        e.toStage,
        e.action,
        e.actorUserId,
        e.onBehalfOfPostingId,
        e.delegationId,
        e.remarks,
        e.checklist ? JSON.stringify(e.checklist) : null,
        e.skipped,
        e.externalStatus,
        hooks,
      ],
    );
  }

  events(instanceId: string): Promise<EventRow[]> {
    return this.db.query<EventRow>(
      `SELECT e.id, e.from_stage, e.to_stage, e.action, e.actor_user_id, u.name AS actor_name,
              e.on_behalf_posting_id, e.remarks, e.checklist, e.skipped, e.external_status, e.hooks, e.created_at
         FROM workflow_events e
         LEFT JOIN users u ON u.id = e.actor_user_id AND u.tenant_id = e.tenant_id
        WHERE e.tenant_id = $1 AND e.instance_id = $2 ORDER BY e.created_at, e.id`,
      [this.t, instanceId],
    );
  }

  async userDisplayName(userId: string | null): Promise<string | null> {
    if (!userId) return null;
    const r = await this.db.query<{ name: string }>(
      `SELECT name FROM users WHERE tenant_id = $1 AND id = $2`,
      [this.t, userId],
    );
    return r[0]?.name ?? null;
  }

  // ---- people (read-only lookups)

  private async postingRows(today: string, userId?: string): Promise<PostingLookupRow[]> {
    const own = await this.db.query<PostingLookupRow>(
      `SELECT u.id AS user_id, u.name AS user_name, p.id AS posting_id, d.code AS designation_code,
              p.scope_type, p.scope_ids::text[] AS scope_ids,
              array_remove(array_agg(DISTINCT r.code), NULL) AS role_codes, NULL::uuid AS delegation_id
         FROM postings p
         JOIN users u ON u.id = p.user_id AND u.tenant_id = p.tenant_id AND u.status = 'ACTIVE'
         LEFT JOIN designations d ON d.id = p.designation_id AND d.tenant_id = p.tenant_id
         LEFT JOIN posting_roles pr ON pr.posting_id = p.id AND pr.tenant_id = p.tenant_id
         LEFT JOIN roles r ON r.id = pr.role_id AND r.tenant_id = p.tenant_id AND r.active
        WHERE p.tenant_id = $1 AND p.from_date <= $2::date AND (p.to_date IS NULL OR p.to_date >= $2::date)
          AND ($3::uuid IS NULL OR p.user_id = $3)
        GROUP BY u.id, u.name, p.id, d.code`,
      [this.t, today, userId ?? null],
    );
    const delegated = await this.db.query<PostingLookupRow>(
      `SELECT u.id AS user_id, u.name AS user_name, p.id AS posting_id, d.code AS designation_code,
              p.scope_type, p.scope_ids::text[] AS scope_ids,
              array_remove(array_agg(DISTINCT r.code), NULL) AS role_codes, dl.id AS delegation_id
         FROM delegations dl
         JOIN users u ON u.id = dl.to_user_id AND u.tenant_id = dl.tenant_id AND u.status = 'ACTIVE'
         JOIN postings p ON p.id = dl.from_posting_id AND p.tenant_id = dl.tenant_id
         LEFT JOIN designations d ON d.id = p.designation_id AND d.tenant_id = p.tenant_id
         LEFT JOIN posting_roles pr ON pr.posting_id = p.id AND pr.tenant_id = p.tenant_id
         LEFT JOIN roles r ON r.id = pr.role_id AND r.tenant_id = p.tenant_id AND r.active
        WHERE dl.tenant_id = $1 AND dl.revoked_at IS NULL
          AND dl.from_date <= $2::date AND dl.to_date >= $2::date
          AND p.from_date <= $2::date AND (p.to_date IS NULL OR p.to_date >= $2::date)
          AND ($3::uuid IS NULL OR dl.to_user_id = $3)
        GROUP BY u.id, u.name, p.id, d.code, dl.id`,
      [this.t, today, userId ?? null],
    );
    return [...own, ...delegated];
  }

  async actorPostings(userId: string, today: string): Promise<ActorPosting[]> {
    return (await this.postingRows(today, userId)).map(toPosting);
  }

  /** Every active user with their postings today (queues, simulation, reassign targets). */
  async directory(today: string): Promise<DirectoryUser[]> {
    const byUser = new Map<string, DirectoryUser & { postings: ActorPosting[] }>();
    for (const r of await this.postingRows(today)) {
      const u = byUser.get(r.user_id) ?? { userId: r.user_id, name: r.user_name, postings: [] };
      u.postings.push(toPosting(r));
      byUser.set(r.user_id, u);
    }
    return [...byUser.values()];
  }

  /** Master data for the designer dropdowns and definition checks. */
  async masterData() {
    // One connection per request transaction: queries run one after another.
    const designations = await this.db.query<{ code: string; name_en: string }>(
      `SELECT code, name_en FROM designations WHERE tenant_id = $1 ORDER BY name_en`,
      [this.t],
    );
    const roles = await this.db.query<{ code: string; name_en: string }>(
      `SELECT code, name_en FROM roles WHERE tenant_id = $1 AND active ORDER BY name_en`,
      [this.t],
    );
    const departments = await this.db.query<{ id: string; code: string; name_en: string }>(
      `SELECT id, code, name_en FROM departments WHERE tenant_id = $1 ORDER BY name_en`,
      [this.t],
    );
    return { designations, roles, departments };
  }
}
