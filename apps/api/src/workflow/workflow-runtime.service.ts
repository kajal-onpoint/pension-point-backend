/**
 * Runs workflow instances for the owning modules (cases, roll). It loads the instance's
 * pinned definition, builds the engine actor from the user's postings, calls the pure engine,
 * persists the new state + timeline event and records the audit event, all in the caller's
 * request transaction. Subject-specific side effects (hooks) are the caller's job: they get
 * the hook list back and run it in the same transaction.
 */
import { Inject, Injectable } from "@nestjs/common";
import {
  act,
  availableActions,
  slaStatus,
  stageOf,
  stageProgress,
  start,
  type Actor,
  type EvalContext,
  type InstanceState,
  type Subject,
  type WorkflowAction,
  type WorkflowDefinition,
} from "@pp/workflow-engine";
import { AuditService } from "../audit/audit.service";
import { badRequest, conflict, forbidden, istDate, notFound } from "../auth/errors";
import { CLOCK, type Clock } from "../auth/ports";
import { WorkflowRepository, type InstanceRow } from "./workflow.repository";

export interface ActRequest {
  instanceId: string;
  expectedVersion: number;
  action: WorkflowAction;
  actor: Actor;
  /** the user taking the action (also for a SYSTEM actor recorded on someone's behalf) */
  userId: string;
  subject: Subject;
  context?: EvalContext;
  remarks?: string | null;
  checklist?: Record<string, boolean> | null;
  returnTo?: string | null;
  reassignToUserId?: string | null;
  status?: string | null;
  /** audit entity of the subject, e.g. case / roll_month */
  entityType: string;
  entityId: string;
}

/** Audit verbs per action (CLAUDE.md §2.6). */
const AUDIT_VERB: Record<WorkflowAction, string> = {
  SUBMIT: "submitted",
  APPROVE: "approved",
  RETURN: "returned",
  REJECT: "rejected",
  HOLD: "held",
  RESUME: "resumed",
  REASSIGN: "reassigned",
  WITHDRAW: "withdrawn",
  STATUS_UPDATE: "status_updated",
};

@Injectable()
export class WorkflowRuntime {
  constructor(
    @Inject(WorkflowRepository) private readonly repo: WorkflowRepository,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  now(): string {
    return this.clock.now().toISOString();
  }

  today(): string {
    return istDate(this.clock.now());
  }

  async userActor(userId: string, canReassign = false): Promise<Actor & { kind: "USER" }> {
    return {
      kind: "USER",
      userId,
      postings: await this.repo.actorPostings(userId, this.today()),
      canReassign,
    };
  }

  /** Published definition for a process type; 409 when the tenant has none. */
  async publishedDefinition(processType: string) {
    const d = await this.repo.published(processType);
    if (!d) throw conflict("workflow.notConfigured");
    return d;
  }

  async definitionOf(instance: InstanceRow): Promise<WorkflowDefinition> {
    const d = await this.repo.findDefinition(instance.definition_id);
    if (!d) throw notFound();
    return d.definition;
  }

  /** Creates the instance at its first stage and records a START event. */
  async startInstance(input: {
    processType: string;
    subjectType: "case" | "roll_month";
    subjectId: string;
    subject: Subject;
    periodMonth?: string | null;
    userId: string | null;
  }): Promise<{ id: string; state: InstanceState }> {
    const def = await this.publishedDefinition(input.processType);
    const state = start(def.definition, {
      at: this.now(),
      subject: input.subject,
      periodMonth: input.periodMonth ?? null,
    });
    const id = await this.repo.insertInstance({
      processType: input.processType,
      definitionId: def.id,
      definitionVersion: def.def_version,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      state,
      by: input.userId,
    });
    await this.repo.appendEvent(
      id,
      {
        action: "START",
        fromStage: null,
        toStage: state.currentStageKey,
        actorUserId: input.userId,
        onBehalfOfPostingId: null,
        delegationId: null,
        remarks: null,
        checklist: null,
        skipped: [],
        externalStatus: null,
      },
      [],
    );
    return { id, state };
  }

  /**
   * Applies an action. Throws 400 with the engine's code when the engine refuses, 409 on a
   * stale version. Returns the new state and the hooks the caller must run.
   */
  async act(req: ActRequest) {
    const inst = await this.repo.lockInstance(req.instanceId);
    if (!inst) throw notFound();
    if (inst.version !== req.expectedVersion) throw conflict("common.staleVersion");
    const def = await this.definitionOf(inst);
    let reassignTo = null;
    if (req.action === "REASSIGN" && req.reassignToUserId) {
      reassignTo = {
        userId: req.reassignToUserId,
        postings: await this.repo.actorPostings(req.reassignToUserId, this.today()),
      };
    }
    const result = act(def, inst.state, {
      action: req.action,
      actor: req.actor,
      at: this.now(),
      subject: req.subject,
      context: req.context ?? {},
      remarks: req.remarks ?? null,
      checklist: req.checklist ?? null,
      returnTo: req.returnTo ?? null,
      reassignTo,
      status: req.status ?? null,
    });
    if (!result.ok) {
      if (result.code === "WF_NOT_ELIGIBLE" || result.code === "WF_CLAIMED_BY_OTHER") {
        throw forbidden(`workflow.${result.code}`, result.details);
      }
      throw badRequest(`workflow.${result.code}`, result.details);
    }
    if (!(await this.repo.saveState(inst.id, result.state, inst.version, req.userId))) {
      throw conflict("common.staleVersion");
    }
    await this.repo.appendEvent(inst.id, result.event, result.hooks);
    const stage = stageOf(def, inst.state.currentStageKey);
    await this.audit.record({
      action: `${req.entityType}.${AUDIT_VERB[req.action]}`,
      entityType: req.entityType,
      entityId: req.entityId,
      before: { stage: inst.state.currentStageKey, status: inst.state.status },
      after: {
        stage: result.state.currentStageKey,
        status: result.state.status,
        stageName: stage?.name.en,
        skipped: result.event.skipped,
        hooks: result.hooks,
        externalStatus: result.event.externalStatus,
      },
      reason: result.event.remarks,
    });
    return {
      def,
      before: inst.state,
      state: result.state,
      hooks: result.hooks,
      event: result.event,
    };
  }

  /** Everything a screen needs about an instance for one viewer. */
  async view(instanceId: string, actor: Actor, subject: Subject, context: EvalContext = {}) {
    const inst = await this.repo.findInstance(instanceId);
    if (!inst) throw notFound();
    const def = await this.definitionOf(inst);
    const stage = stageOf(def, inst.state.currentStageKey);
    const events = await this.repo.events(inst.id);
    const stageName = (k: string | null) => (k ? (stageOf(def, k)?.name.en ?? k) : null);
    const currentKey = inst.state.currentStageKey;
    const entry = [...events].reverse().find((e) => e.to_stage === currentKey);
    const lastMove = [...events].reverse().find((e) =>
      ["SUBMIT", "APPROVE", "RETURN", "REASSIGN"].includes(e.action),
    );
    const pendingWith = await this.repo.userDisplayName(inst.state.assignedUserId);
    return {
      instanceId: inst.id,
      version: inst.version,
      processType: inst.process_type,
      definitionVersion: inst.definition_version,
      status: inst.state.status,
      currentStage: stage
        ? {
            key: stage.key,
            name: stage.name,
            actions: stage.actions,
            returnTargets: (stage.returnTargets ?? []).map((k) => ({ key: k, name: stageName(k) })),
            checklist: stage.checklist ?? [],
            requiredDocuments: stage.requiredDocuments ?? [],
            slaDays: stage.slaDays ?? null,
            dueDay: stage.dueDay ?? null,
            system: stage.assignee.type === "SYSTEM",
            assignee: stage.assignee,
          }
        : null,
      stageEnteredAt: inst.state.stageEnteredAt,
      slaDueAt: inst.state.slaDueAt,
      sla: slaStatus(inst.state, this.now()),
      externalStatus: inst.state.externalStatus,
      progress: stageProgress(def, inst.state, context),
      availableActions: availableActions(def, inst.state, actor, subject),
      timeline: events.map((e) => ({
        id: e.id,
        action: e.action,
        fromStage: e.from_stage,
        fromStageName: stageName(e.from_stage),
        toStage: e.to_stage,
        toStageName: stageName(e.to_stage),
        actorName: e.actor_name,
        onBehalf: e.on_behalf_posting_id !== null,
        remarks: e.remarks,
        skipped: e.skipped.map((k) => stageName(k)),
        externalStatus: e.external_status,
        hooks: e.hooks,
        at: e.created_at,
      })),
      routing: {
        workflowStatus: inst.state.status,
        pendingAt: stage ? stage.name : null,
        pendingFrom: entry?.from_stage
          ? { key: entry.from_stage, name: stageName(entry.from_stage) }
          : null,
        pendingWith,
        stageEnteredAt: inst.state.stageEnteredAt,
        lastForward: lastMove
          ? {
              action: lastMove.action,
              fromName: stageName(lastMove.from_stage),
              toName: stageName(lastMove.to_stage),
              actorName: lastMove.actor_name,
              at: lastMove.created_at,
            }
          : null,
      },
    };
  }

  /** Open instances where this actor has something to do, for "My queue". */
  async queue(
    processType: string,
    actor: Actor,
    subjectOf: (subjectId: string) => Subject | undefined,
  ) {
    const out: { instance: InstanceRow; actions: WorkflowAction[]; stageName: string | null }[] =
      [];
    const defs = new Map<string, WorkflowDefinition>();
    for (const inst of await this.repo.openInstances(processType)) {
      const subject = subjectOf(inst.subject_id);
      if (!subject) continue;
      let def = defs.get(inst.definition_id);
      if (!def) {
        def = await this.definitionOf(inst);
        defs.set(inst.definition_id, def);
      }
      const actions = availableActions(def, inst.state, actor, subject).filter(
        (a) => a !== "WITHDRAW" && a !== "REASSIGN",
      );
      if (actions.length) {
        out.push({
          instance: inst,
          actions,
          stageName: stageOf(def, inst.state.currentStageKey)?.name.en ?? null,
        });
      }
    }
    return out;
  }

  /** Stage, SLA and status of instances, for list screens. */
  async describe(instanceIds: string[]) {
    const out = new Map<
      string,
      {
        stageKey: string | null;
        stageName: string | null;
        pendingFromStageName: string | null;
        slaDueAt: string | null;
        sla: string;
        status: string;
        version: number;
      }
    >();
    const defs = new Map<string, WorkflowDefinition>();
    for (const id of instanceIds) {
      const inst = await this.repo.findInstance(id);
      if (!inst) continue;
      let def = defs.get(inst.definition_id);
      if (!def) {
        def = await this.definitionOf(inst);
        defs.set(inst.definition_id, def);
      }
      const events = await this.repo.events(inst.id);
      const entry = [...events].reverse().find((e) => e.to_stage === inst.state.currentStageKey);
      out.set(id, {
        stageKey: inst.state.currentStageKey,
        stageName: this.stageNameOf(def, inst.state.currentStageKey),
        pendingFromStageName: entry?.from_stage ? this.stageNameOf(def, entry.from_stage) : null,
        slaDueAt: inst.state.slaDueAt,
        sla: slaStatus(inst.state, this.now()),
        status: inst.state.status,
        version: inst.version,
      });
    }
    return out;
  }

  stageNameOf(def: WorkflowDefinition, key: string | null): string | null {
    return key ? (stageOf(def, key)?.name.en ?? key) : null;
  }

  repoFor(): WorkflowRepository {
    return this.repo;
  }
}
