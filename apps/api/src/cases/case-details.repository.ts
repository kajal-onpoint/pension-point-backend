/**
 * SQL for the full case intake (story 1.10, migration 0600): the 1:1 `case_profile` row and the
 * child tables. Child rows are written as a set (delete + insert) inside the request
 * transaction; the service only calls this while the case is with the initiator.
 */
import { Inject, Injectable } from "@nestjs/common";
import type { CaseDetails } from "@pp/shared";
import { TenantDb } from "../tenancy/tenant-db.service";

const snake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Child tables: details key → table and the camelCase fields stored as columns. */
const CHILDREN = {
  periods: {
    table: "case_service_periods",
    fields: [
      "fromDate",
      "toDate",
      "post",
      "bodyType",
      "bodyName",
      "payCommissionCode",
      "qualifying",
      "pensionContributionReceived",
      "serviceBookRef",
      "remarks",
    ],
  },
  breaks: {
    table: "case_service_breaks",
    fields: [
      "fromDate",
      "toDate",
      "breakType",
      "orderRef",
      "condoned",
      "condonationOrderRef",
      "condonationDate",
      "remarks",
    ],
  },
  fixations: {
    table: "case_pay_fixations",
    fields: [
      "effectiveDate",
      "reason",
      "orderNo",
      "orderDate",
      "payCommissionCode",
      "levelCode",
      "payCell",
      "basicPay",
      "gradePay",
      "dearnessPay",
      "npa",
      "specialPay",
      "otherPensionable",
    ],
  },
  months: {
    table: "case_pay_months",
    fields: [
      "month",
      "payCommissionCode",
      "levelCode",
      "payCell",
      "basicPay",
      "gradePay",
      "dearnessPay",
      "npa",
      "specialPay",
      "otherPensionable",
      "eolDays",
      "remarks",
    ],
  },
  members: {
    table: "case_family_members",
    fields: [
      "name",
      "relation",
      "gender",
      "dateOfBirth",
      "maritalStatus",
      "dateOfMarriage",
      "isDisabled",
      "disabilityCertRef",
      "isDependent",
      "isGovtEmployeeOrPensioner",
      "guardianName",
      "guardianRelation",
      "dateOfDeath",
      "divorcedOrSeparated",
      "isClaimant",
      "nominationPct",
    ],
  },
  recoveries: {
    table: "case_recoveries",
    fields: [
      "type",
      "fromSource",
      "sanctionAmount",
      "fromDate",
      "toDate",
      "instalmentsTotal",
      "instalmentsPaid",
      "instalmentAmount",
      "balanceAmount",
      "orderRef",
      "remarks",
    ],
  },
  dues: {
    table: "case_dues_certificates",
    fields: [
      "certificateType",
      "status",
      "issuingAuthority",
      "certificateNo",
      "issuedOn",
      "quartersVacatedOn",
      "remarks",
    ],
  },
  documents: {
    table: "case_document_checklist",
    fields: ["documentTypeCode", "status", "receivedOn", "remarks"],
  },
} as const;
type ChildKey = keyof typeof CHILDREN;

const META = new Set([
  "id",
  "tenant_id",
  "case_id",
  "seq",
  "created_at",
  "created_by",
  "updated_at",
  "updated_by",
  "version",
]);

/** jsonb row → camelCase object without bookkeeping columns or nulls. */
function fromRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (META.has(k) || v === null) continue;
    out[camel(k)] = v;
  }
  return out;
}

const strip = (o: object | undefined): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o ?? {})) if (v !== undefined) out[k] = v;
  return out;
};

export interface DocumentTypeRow {
  code: string;
  name_en: string;
  name_mr: string | null;
  mandatory_for: string[] | null;
}

@Injectable()
export class CaseDetailsRepository {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  private get t(): string {
    return this.db.tenantId;
  }

  async load(caseId: string): Promise<CaseDetails> {
    const prof = await this.db.query<Record<string, Record<string, unknown>>>(
      `SELECT header, personal, service, pay, family, bank, commutation, gratuity, other_benefits
         FROM case_profile WHERE tenant_id = $1 AND case_id = $2`,
      [this.t, caseId],
    );
    const child: Partial<Record<ChildKey, Record<string, unknown>[]>> = {};
    for (const [key, def] of Object.entries(CHILDREN) as [
      ChildKey,
      (typeof CHILDREN)[ChildKey],
    ][]) {
      const rows = await this.db.query<{ r: Record<string, unknown> }>(
        `SELECT to_jsonb(x) AS r FROM ${def.table} x WHERE x.tenant_id = $1 AND x.case_id = $2 ORDER BY x.seq`,
        [this.t, caseId],
      );
      child[key] = rows.map((x) => fromRow(x.r));
    }
    const p = prof[0];
    if (!p && Object.values(child).every((v) => !v?.length)) return {};
    const d: Record<string, unknown> = {
      header: p?.header ?? {},
      personal: p?.personal ?? {},
      service: { ...(p?.service ?? {}), periods: child.periods, breaks: child.breaks },
      pay: { ...(p?.pay ?? {}), fixations: child.fixations, months: child.months },
      family: { ...(p?.family ?? {}), members: child.members },
      bank: p?.bank ?? {},
      commutation: p?.commutation ?? {},
      gratuity: p?.gratuity ?? {},
      otherBenefits: p?.other_benefits ?? {},
      recoveries: child.recoveries,
      dues: child.dues,
      documents: child.documents,
    };
    return d as CaseDetails;
  }

  /** Replaces the case's details with `d`. Sections absent from `d` are cleared. */
  async save(caseId: string, d: CaseDetails, by: string): Promise<void> {
    const { periods, breaks, ...service } = d.service ?? {};
    const { fixations, months, ...pay } = d.pay ?? {};
    const { members, ...family } = d.family ?? {};
    await this.db.query(
      `INSERT INTO case_profile (tenant_id, case_id, scheme, pensioner_type, pay_commission_code,
              proceedings_pending, header, personal, service, pay, family, bank, commutation, gratuity,
              other_benefits, created_by, updated_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$16)
       ON CONFLICT (tenant_id, case_id) DO UPDATE SET scheme = EXCLUDED.scheme,
              pensioner_type = EXCLUDED.pensioner_type, pay_commission_code = EXCLUDED.pay_commission_code,
              proceedings_pending = EXCLUDED.proceedings_pending, header = EXCLUDED.header,
              personal = EXCLUDED.personal, service = EXCLUDED.service, pay = EXCLUDED.pay,
              family = EXCLUDED.family, bank = EXCLUDED.bank, commutation = EXCLUDED.commutation,
              gratuity = EXCLUDED.gratuity, other_benefits = EXCLUDED.other_benefits,
              updated_by = EXCLUDED.updated_by, version = case_profile.version + 1`,
      [
        this.t,
        caseId,
        d.header?.scheme ?? null,
        d.header?.pensionerType ?? null,
        d.header?.payCommissionCode ?? null,
        service.proceedingsPending === true,
        strip(d.header),
        strip(d.personal),
        strip(service),
        strip(pay),
        strip(family),
        strip(d.bank),
        strip(d.commutation),
        strip(d.gratuity),
        strip(d.otherBenefits),
        by,
      ],
    );
    const sets: Record<ChildKey, readonly object[] | undefined> = {
      periods,
      breaks,
      fixations,
      months,
      members,
      recoveries: d.recoveries,
      dues: d.dues,
      documents: d.documents,
    };
    for (const [key, rows] of Object.entries(sets) as [ChildKey, readonly object[] | undefined][]) {
      const def = CHILDREN[key];
      await this.db.query(`DELETE FROM ${def.table} WHERE tenant_id = $1 AND case_id = $2`, [
        this.t,
        caseId,
      ]);
      for (const [i, row] of (rows ?? []).entries()) {
        const r = row as Record<string, unknown>;
        const cols = [
          "tenant_id",
          "case_id",
          "seq",
          ...def.fields.map(snake),
          "created_by",
          "updated_by",
        ];
        const vals = [this.t, caseId, i + 1, ...def.fields.map((f) => r[f] ?? null), by, by];
        await this.db.query(
          `INSERT INTO ${def.table} (${cols.join(", ")}) VALUES (${cols.map((_, j) => `$${j + 1}`).join(", ")})`,
          vals,
        );
      }
    }
  }

  documentTypes(): Promise<DocumentTypeRow[]> {
    return this.db.query<DocumentTypeRow>(
      `SELECT code, name_en, name_mr, mandatory_for FROM document_types
        WHERE tenant_id = $1 AND active ORDER BY name_en`,
      [this.t],
    );
  }

  /** Another open case for the same employee number (PP-4-7 duplicate check). */
  async openDuplicate(caseId: string | null, employeeNo: string): Promise<string | null> {
    const r = await this.db.query<{ case_no: string }>(
      `SELECT case_no FROM cases
        WHERE tenant_id = $1 AND ($2::uuid IS NULL OR id <> $2) AND employee_no = $3
          AND status NOT IN ('REJECTED', 'WITHDRAWN', 'PENSION_ACTIVE') LIMIT 1`,
      [this.t, caseId, employeeNo],
    );
    return r[0]?.case_no ?? null;
  }
}

/** Mandatory document codes for a category from the tenant's checklist matrix. */
export function mandatoryDocuments(types: readonly DocumentTypeRow[], category: string): string[] {
  return types
    .filter((t) => (t.mandatory_for ?? []).some((c) => c === "*" || c === category))
    .map((t) => t.code);
}
