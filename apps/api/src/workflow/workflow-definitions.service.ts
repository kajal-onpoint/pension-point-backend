/**
 * Workflow designer back end (story 1.5 / PP-2-5): list, draft, edit, simulate, publish with
 * maker-checker. A published definition is never edited: editing starts a new draft version,
 * in-flight instances keep the version they started on (docs/04 §6).
 */
import { Inject, Injectable } from "@nestjs/common";
import { WORKFLOW_PROCESS_LABELS } from "@pp/shared";
import {
  STAGE_ACTIONS,
  WORKFLOW_HOOKS,
  simulate,
  validateDefinition,
  type WorkflowDefinition,
} from "@pp/workflow-engine";
import { AuditService } from "../audit/audit.service";
import { badRequest, conflict, forbidden, notFound } from "../auth/errors";
import { WorkflowRepository, type DefinitionRow } from "./workflow.repository";
import { WorkflowRuntime } from "./workflow-runtime.service";

function summary(d: DefinitionRow) {
  return {
    id: d.id,
    processType: d.process_type,
    defVersion: d.def_version,
    status: d.status,
    stageCount: d.definition.stages.length,
    makerName: d.maker_name,
    checkerName: d.checker_name,
    makerId: d.maker_id,
    updatedAt: d.updated_at,
    version: d.version,
  };
}

@Injectable()
export class WorkflowDefinitionsService {
  constructor(
    @Inject(WorkflowRepository) private readonly repo: WorkflowRepository,
    @Inject(WorkflowRuntime) private readonly runtime: WorkflowRuntime,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** One row per process type: the published version and any open draft. */
  async list() {
    const rows = await this.repo.listDefinitions();
    const types = [...new Set(rows.map((r) => r.process_type))];
    return types.map((processType) => {
      const published = rows.find(
        (r) => r.process_type === processType && r.status === "PUBLISHED",
      );
      const draft = rows.find((r) => r.process_type === processType && r.status === "DRAFT");
      return {
        processType,
        label: WORKFLOW_PROCESS_LABELS[processType] ?? processType,
        published: published ? summary(published) : null,
        draft: draft ? summary(draft) : null,
        history: rows.filter((r) => r.process_type === processType).map(summary),
      };
    });
  }

  async get(id: string) {
    const d = await this.repo.findDefinition(id);
    if (!d) throw notFound();
    const master = await this.repo.masterData();
    return {
      ...summary(d),
      definition: d.definition,
      issues: validateDefinition(d.definition, {
        designations: master.designations.map((x) => x.code),
        roles: master.roles.map((x) => x.code),
      }),
    };
  }

  async meta() {
    const master = await this.repo.masterData();
    return {
      ...master,
      actions: STAGE_ACTIONS,
      hooks: WORKFLOW_HOOKS,
      processLabels: WORKFLOW_PROCESS_LABELS,
    };
  }

  /** Opens a draft copied from the published version (or another version). One draft at a time. */
  async createDraft(by: string, processType: string, fromId?: string) {
    if (await this.repo.draftOf(processType)) throw conflict("workflow.draftExists");
    const source = fromId
      ? await this.repo.findDefinition(fromId)
      : await this.repo.published(processType);
    if (!source || source.process_type !== processType) throw notFound();
    const def: WorkflowDefinition = { ...source.definition, processType };
    const id = await this.repo.insertDraft(processType, def, by);
    const created = await this.repo.findDefinition(id);
    await this.audit.record({
      action: "workflow.draft_created",
      entityType: "workflow_definition",
      entityId: id,
      after: { processType, defVersion: created?.def_version, from: source.def_version },
    });
    return this.get(id);
  }

  private async checked(def: WorkflowDefinition, processType: string) {
    if (def.processType !== processType) throw badRequest("workflow.processTypeMismatch");
    const master = await this.repo.masterData();
    return validateDefinition(def, {
      designations: master.designations.map((x) => x.code),
      roles: master.roles.map((x) => x.code),
    });
  }

  /** Saves a draft. Issues come back with the draft; publishing refuses while any remain. */
  async updateDraft(by: string, id: string, def: WorkflowDefinition, expectedVersion: number) {
    const before = await this.repo.findDefinition(id);
    if (!before) throw notFound();
    if (before.status !== "DRAFT") throw conflict("workflow.notDraft");
    await this.checked(def, before.process_type);
    const version = { ...def, version: before.def_version };
    if (!(await this.repo.updateDraft(id, version, expectedVersion, by)))
      throw conflict("common.staleVersion");
    await this.audit.record({
      action: "workflow.draft_updated",
      entityType: "workflow_definition",
      entityId: id,
      before: { stages: before.definition.stages.map((s) => s.key) },
      after: { stages: def.stages.map((s) => s.key) },
    });
    return this.get(id);
  }

  /** Checker publishes; the maker cannot publish their own draft (CLAUDE.md §2.5, docs/04 §2.3). */
  async publish(by: string, id: string, reason: string) {
    const d = await this.repo.findDefinition(id);
    if (!d) throw notFound();
    if (d.status !== "DRAFT") throw conflict("workflow.notDraft");
    if (d.maker_id === by) throw forbidden("workflow.makerCannotPublish");
    const issues = await this.checked(d.definition, d.process_type);
    if (issues.length) throw badRequest("workflow.invalidDefinition", { issues });
    const previous = await this.repo.published(d.process_type);
    if (!(await this.repo.publish(id, d.process_type, by))) throw conflict("common.staleVersion");
    await this.audit.record({
      action: "workflow.published",
      entityType: "workflow_definition",
      entityId: id,
      before: previous ? { defVersion: previous.def_version } : null,
      after: { processType: d.process_type, defVersion: d.def_version },
      reason,
    });
    return this.get(id);
  }

  async discard(by: string, id: string) {
    if (!(await this.repo.discardDraft(id, by))) throw conflict("workflow.notDraft");
    await this.audit.record({
      action: "workflow.draft_discarded",
      entityType: "workflow_definition",
      entityId: id,
    });
  }

  /** Designer simulation on an unsaved definition (docs/04 §7). */
  async simulate(
    def: WorkflowDefinition,
    departmentId: string | null | undefined,
    context: Record<string, Record<string, unknown> | undefined> | undefined,
  ) {
    const master = await this.repo.masterData();
    const issues = validateDefinition(def, {
      designations: master.designations.map((x) => x.code),
      roles: master.roles.map((x) => x.code),
    });
    const dept = departmentId ? master.departments.find((d) => d.id === departmentId) : undefined;
    const directory = await this.repo.directory(this.runtime.today());
    const result = simulate(def, {
      subject: { departmentId: departmentId ?? null, departmentCode: dept?.code ?? null },
      context: context ?? {},
      directory,
    });
    return { ...result, issues };
  }
}
