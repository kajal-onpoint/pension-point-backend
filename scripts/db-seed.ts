import "./load-env.js";
/**
 * Seed loader (story 0.7). Loads, in one run:
 *   1. the Maharashtra rule baseline   seed/rules/maharashtra-mcs-1982.v0.json
 *   2. the body-type presets           seed/presets/*.json          (ADR-005)
 *   3. the tenants                     seed/tenants/*.json          (TMC, KMC)
 *   4. the pay-commission master       seed/pay/maharashtra-pay-commissions.v0.json
 *   5. CPC concordance reference       seed/pay/cpc-concordance-reference.v0.json
 *
 *   pnpm db:seed            validate everything, then load (owner role, DATABASE_URL)
 *   pnpm db:seed --check    validate only; touches no database (used in CI)
 *
 * Safe to re-run. Baseline rows are platform data and follow the file, except that a revision a
 * calculation has used is never edited (CLAUDE.md §2.2): the run fails instead. Tenant rows are
 * created when missing and otherwise left alone (pp_apply_tenant_setup), so a re-run never
 * overwrites configuration a tenant has edited and never resets a number series.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import {
  SAMPLE_PLATFORM_USER,
  seedPlatformUser,
  seedUsers,
  type CustomRoleSeed,
  type SampleUser,
} from "./seed-users.js";
import {
  baselineSeedSchema,
  bodyTypePresetSchema,
  payMasterSeedSchema,
  payConcordanceSeedSchema,
  checkBaseline,
  checkTenantSetup,
  planBaselineRateTables,
  planBaselineRevisions,
  resolveTenantSetup,
  tenantSeedSchema,
  type BaselineSeed,
  type BodyTypePreset,
  type GrAdoptionSeed,
  type PayConcordanceSeed,
  type PayMasterSeed,
  type TenantSetup,
} from "../packages/shared/src/index.js";

const root = join(import.meta.dirname, "..", "seed");
const checkOnly = process.argv.includes("--check");

/** `mandatory_for` of a baseline document type: categories, '*' for all, null when not given. */
function mandatoryFor(d: unknown): string[] | null {
  const v = (d as { mandatory_for?: unknown }).mandatory_for;
  return Array.isArray(v) && v.every((x) => typeof x === "string") ? v : null;
}

async function readJson(rel: string): Promise<unknown> {
  return JSON.parse(await readFile(join(root, rel), "utf8"));
}

function parse<T>(
  schema: {
    safeParse(
      x: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: { path: (string | number)[]; message: string }[] } };
  },
  raw: unknown,
  file: string,
  errors: string[],
): T | undefined {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  for (const i of r.error.issues)
    errors.push(`seed/${file}: ${i.path.join(".") || "(root)"}: ${i.message}`);
  return undefined;
}

// ------------------------------------------------------------------ 1. read and validate
const errors: string[] = [];
const baselineFile = "rules/maharashtra-mcs-1982.v0.json";
const baseline = parse<BaselineSeed>(
  baselineSeedSchema,
  await readJson(baselineFile),
  baselineFile,
  errors,
);
if (baseline) errors.push(...checkBaseline(baseline).map((e) => `seed/${baselineFile}: ${e}`));

const payFile = "pay/maharashtra-pay-commissions.v0.json";
const payMaster = parse<PayMasterSeed>(
  payMasterSeedSchema,
  await readJson(payFile),
  payFile,
  errors,
);
if (payMaster && baseline) {
  const grNos = new Set((baseline.government_resolutions ?? []).map((g) => g.gr_no));
  for (const p of payMaster.pay_commissions)
    if (p.gr_no && !grNos.has(p.gr_no))
      errors.push(`seed/${payFile}: ${p.code}: unknown gr_no ${p.gr_no}`);
}

const concordanceFile = "pay/cpc-concordance-reference.v0.json";
const payConcordance = parse<PayConcordanceSeed>(
  payConcordanceSeedSchema,
  await readJson(concordanceFile),
  concordanceFile,
  errors,
);

const presets: BodyTypePreset[] = [];
for (const f of (await readdir(join(root, "presets"))).filter((x) => x.endsWith(".json")).sort()) {
  const p = parse<BodyTypePreset>(
    bodyTypePresetSchema,
    await readJson(`presets/${f}`),
    `presets/${f}`,
    errors,
  );
  if (p) presets.push(p);
}
const presetTypes = presets.map((p) => p.body_type);
for (const t of new Set(presetTypes.filter((x, i) => presetTypes.indexOf(x) !== i))) {
  errors.push(`seed/presets: more than one preset for ${t}`);
}

const setups: TenantSetup[] = [];
const usersByTenant = new Map<string, SampleUser[]>();
const customRolesByTenant = new Map<string, CustomRoleSeed[]>();
const adoptionsByTenant = new Map<string, GrAdoptionSeed>();
for (const f of (await readdir(join(root, "tenants"))).filter((x) => x.endsWith(".json")).sort()) {
  const seed = parse(tenantSeedSchema, await readJson(`tenants/${f}`), `tenants/${f}`, errors);
  if (!seed || !baseline) continue;
  const preset = presets.find((p) => p.body_type === seed.tenant.type);
  if (!preset) {
    errors.push(`seed/tenants/${f}: no preset for body type ${seed.tenant.type}`);
    continue;
  }
  const setup = resolveTenantSetup(seed, preset);
  errors.push(...checkTenantSetup(setup, baseline).map((e) => `seed/tenants/${f}: ${e}`));
  setups.push(setup);
  usersByTenant.set(setup.identity.code, (seed.users_sample ?? []) as unknown as SampleUser[]);
  customRolesByTenant.set(
    setup.identity.code,
    (seed.roles_custom ?? []) as unknown as CustomRoleSeed[],
  );
  if (seed.gr_adoptions) {
    adoptionsByTenant.set(setup.identity.code, seed.gr_adoptions);
    const known = new Set((baseline.government_resolutions ?? []).map((g) => g.gr_no));
    for (const x of seed.gr_adoptions.except ?? [])
      if (!known.has(x.gr_no))
        errors.push(`seed/tenants/${f}: gr_adoptions names unknown GR ${x.gr_no}`);
  }
}
for (const p of presets) {
  if (!baseline) break;
  // A preset must produce a valid tenant on its own (it is the starting point in story 0.8).
  const probe = resolveTenantSetup(
    {
      tenant: {
        ...setups[0]?.identity,
        code: "PROBE",
        type: p.body_type,
      } as TenantSetup["identity"],
    },
    p,
  );
  errors.push(
    ...checkTenantSetup(probe, baseline).map(
      (e) => `seed/presets ${p.body_type}: ${e.replace("PROBE: ", "")}`,
    ),
  );
}
const codes = setups.map((s) => s.identity.code);
for (const c of new Set(codes.filter((x, i) => codes.indexOf(x) !== i)))
  errors.push(`seed/tenants: duplicate tenant ${c}`);

if (errors.length > 0 || !baseline) {
  for (const e of errors) console.error(`FAIL ${e}`);
  process.exit(1);
}
console.log(
  `ok   baseline ${baseline.version}, ${presets.length} presets, tenants ${codes.join(", ")}`,
);
if (checkOnly) process.exit(0);

// ------------------------------------------------------------------ 2. load
const url =
  process.env.DATABASE_URL ?? "postgres://app_owner:app_owner_dev@localhost:5432/pension_point";
const client = new pg.Client({ connectionString: url });
await client.connect();

/** Key-order-independent JSON equality (jsonb does not keep key order). */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    return Object.fromEntries(
      Object.keys(v as object)
        .sort()
        .map((k) => [k, canonical((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}
const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const json = (v: unknown): string | null =>
  v === null || v === undefined ? null : JSON.stringify(v);

async function inTx<T>(fn: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    const r = await fn();
    await client.query("COMMIT");
    return r;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

async function platformAudit(
  ownerTenantId: string | null,
  action: string,
  entityType: string,
  entityId: string,
  after: unknown,
): Promise<void> {
  await client.query(
    `SELECT pp_platform_audit_write($1, 'SYSTEM', NULL, NULL, $2, $3, $4, NULL, $5::jsonb, 'pnpm db:seed', NULL, NULL, NULL)`,
    [ownerTenantId, action, entityType, entityId, JSON.stringify(after)],
  );
}

/**
 * Sample adoptions (source SEED): create-missing only, so an adoption the tenant decided in the app
 * is never overwritten. GRs with no rule revisions (not yet staged) are skipped.
 */
async function seedAdoptions(tenantId: string, a: GrAdoptionSeed): Promise<number> {
  if (a.mode === "NONE") return 0;
  const grs = (
    await client.query<{ id: string; gr_no: string; eff: string | null; gr_date: string }>(
      `SELECT g.id, g.gr_no, to_char(g.statewide_effective_from, 'YYYY-MM-DD') AS eff,
              to_char(g.gr_date, 'YYYY-MM-DD') AS gr_date
         FROM government_resolutions g
        WHERE EXISTS (SELECT 1 FROM baseline_rule_revisions r WHERE r.government_resolution_id = g.id)
           OR EXISTS (SELECT 1 FROM baseline_rate_tables r WHERE r.government_resolution_id = g.id)
           OR EXISTS (SELECT 1 FROM pay_commissions p WHERE p.government_resolution_id = g.id)`,
    )
  ).rows;
  let n = 0;
  for (const g of grs) {
    const x = a.except?.find((e) => e.gr_no === g.gr_no);
    if (x?.decision === "NOT_YET") continue;
    const decision = x?.decision ?? "ADOPTED";
    const eff = decision === "ADOPTED" ? (x?.effective_from ?? g.eff ?? g.gr_date) : null;
    const r = await client.query(
      `INSERT INTO gr_adoptions (tenant_id, government_resolution_id, decision, effective_from,
         resolution_ref, reason, status, source, decided_at)
       SELECT $1, $2, $3, $4, $5, $6, 'ACTIVE', 'SEED', now()
        WHERE NOT EXISTS (SELECT 1 FROM gr_adoptions WHERE tenant_id = $1 AND government_resolution_id = $2)`,
      [
        tenantId,
        g.id,
        decision,
        eff,
        x?.resolution_ref ?? a.resolution_ref ?? null,
        x?.reason ??
          (decision === "DECLINED" ? "Declined (sample)" : "Sample adoption loaded by the seed"),
      ],
    );
    n += r.rowCount ?? 0;
  }
  return n;
}

try {
  const b = baseline;
  const baselineId = await inTx(async () => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO baselines (code, version, description) VALUES ($1, $2, $3)
       ON CONFLICT (code) DO UPDATE SET version = EXCLUDED.version, description = EXCLUDED.description,
         updated_at = now()
       RETURNING id`,
      [b.baseline, b.version, b.warning ?? null],
    );
    const id = rows[0]!.id;

    const grIds = new Map<string, string>();
    for (const g of b.government_resolutions ?? []) {
      const r = await client.query<{ id: string }>(
        `INSERT INTO government_resolutions (gr_no, gr_date, subject_en, subject_mr, issuing_department,
           statewide_effective_from, gr_type, pay_commission, confidence, summary_en, summary_mr, note, source_url)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (gr_no, gr_date) DO UPDATE SET subject_en = EXCLUDED.subject_en,
           subject_mr = EXCLUDED.subject_mr, issuing_department = EXCLUDED.issuing_department,
           statewide_effective_from = EXCLUDED.statewide_effective_from, gr_type = EXCLUDED.gr_type,
           pay_commission = EXCLUDED.pay_commission, confidence = EXCLUDED.confidence,
           summary_en = EXCLUDED.summary_en, summary_mr = EXCLUDED.summary_mr, note = EXCLUDED.note,
           source_url = EXCLUDED.source_url, updated_at = now()
         RETURNING id`,
        [
          g.gr_no,
          g.gr_date,
          g.subject_en,
          g.subject_mr ?? null,
          g.issuing_department ?? null,
          g.statewide_effective_from ?? null,
          g.gr_type ?? "OTHER",
          g.pay_commission ?? null,
          g.confidence ?? "VERIFY",
          g.summary_en ?? null,
          g.summary_mr ?? null,
          g.note ?? null,
          g.source_url ?? null,
        ],
      );
      grIds.set(g.gr_no, r.rows[0]!.id);
    }

    const stats = { inserted: 0, updated: 0, superseded: 0, unchanged: 0 };
    // Rule revisions, grouped by key so stale periods of a key can be superseded first.
    const planned = planBaselineRevisions(b);
    const groups = new Map<string, typeof planned>();
    for (const r of planned) {
      const k = `${r.rule_key}|${r.category ?? "*"}`;
      groups.set(k, [...(groups.get(k) ?? []), r]);
    }
    for (const revs of groups.values()) {
      const { rule_key, category } = revs[0]!;
      const existing = (
        await client.query<{
          id: string;
          effective_from: string;
          used: boolean;
          value: unknown;
          confidence: string;
          gr_ref: string;
          gr_date: string | null;
          effective_to: string | null;
          unit: string | null;
          note: string | null;
          status: string;
        }>(
          `SELECT id, to_char(effective_from, 'YYYY-MM-DD') AS effective_from, used, value, confidence, gr_ref,
                  to_char(gr_date, 'YYYY-MM-DD') AS gr_date, to_char(effective_to, 'YYYY-MM-DD') AS effective_to,
                  unit, note, status
             FROM baseline_rule_revisions
            WHERE baseline_id = $1 AND rule_key = $2 AND coalesce(category, '*') = coalesce($3, '*')`,
          [id, rule_key, category],
        )
      ).rows;
      const wanted = new Set(revs.map((r) => r.effective_from));
      for (const e of existing.filter(
        (x) => !wanted.has(x.effective_from) && x.status === "ACTIVE",
      )) {
        if (e.used)
          throw new Error(
            `Baseline ${rule_key} from ${e.effective_from} is used by a calculation and cannot be removed; add a new dated revision instead`,
          );
        await client.query(
          `UPDATE baseline_rule_revisions SET status = 'SUPERSEDED', updated_at = now() WHERE id = $1`,
          [e.id],
        );
        stats.superseded++;
      }
      for (const r of revs) {
        const e = existing.find((x) => x.effective_from === r.effective_from);
        const grId = grIds.get(r.gr_ref) ?? null;
        if (!e) {
          await client.query(
            `INSERT INTO baseline_rule_revisions (baseline_id, rule_key, category, value, confidence, unit, note,
               government_resolution_id, gr_ref, gr_date, effective_from, effective_to, status, source_version)
             VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9,$10,$11,$12,'ACTIVE',$13)`,
            [
              id,
              r.rule_key,
              r.category,
              json(r.value),
              r.confidence,
              r.unit,
              r.note,
              grId,
              r.gr_ref,
              r.gr_date,
              r.effective_from,
              r.effective_to,
              b.version,
            ],
          );
          stats.inserted++;
          continue;
        }
        const changed =
          !same(e.value ?? null, r.value ?? null) ||
          e.confidence !== r.confidence ||
          e.gr_ref !== r.gr_ref ||
          e.gr_date !== r.gr_date ||
          e.effective_to !== r.effective_to ||
          e.unit !== r.unit ||
          e.note !== r.note ||
          e.status !== "ACTIVE";
        if (!changed) {
          stats.unchanged++;
          continue;
        }
        if (e.used)
          throw new Error(
            `Baseline ${rule_key} from ${r.effective_from} is used by a calculation and cannot be edited; add a new dated revision instead`,
          );
        await client.query(
          `UPDATE baseline_rule_revisions SET value = $2::jsonb, confidence = $3, unit = $4, note = $5,
             government_resolution_id = $6, gr_ref = $7, gr_date = $8, effective_to = $9, status = 'ACTIVE',
             source_version = $10, updated_at = now()
           WHERE id = $1`,
          [
            e.id,
            json(r.value),
            r.confidence,
            r.unit,
            r.note,
            grId,
            r.gr_ref,
            r.gr_date,
            r.effective_to,
            b.version,
          ],
        );
        stats.updated++;
      }
    }

    // A table now dated differently (e.g. COMMUTATION_FACTOR from 2019 only) leaves its old period behind.
    const plannedTables = planBaselineRateTables(b);
    for (const t of plannedTables) {
      const stale = (
        await client.query<{ id: string; used: boolean; effective_from: string }>(
          `SELECT id, used, to_char(effective_from, 'YYYY-MM-DD') AS effective_from FROM baseline_rate_tables
            WHERE baseline_id = $1 AND table_key = $2 AND effective_from <> $3 AND status = 'ACTIVE'`,
          [id, t.table_key, t.effective_from],
        )
      ).rows;
      for (const e of stale) {
        if (e.used)
          throw new Error(
            `Rate table ${t.table_key} from ${e.effective_from} is used by a calculation and cannot be removed`,
          );
        await client.query(
          `UPDATE baseline_rate_tables SET status = 'SUPERSEDED', updated_at = now() WHERE id = $1`,
          [e.id],
        );
        stats.superseded++;
      }
    }
    for (const t of plannedTables) {
      const e = (
        await client.query<{
          id: string;
          used: boolean;
          rows: unknown;
          meta: unknown;
          confidence: string;
          gr_ref: string;
        }>(
          `SELECT id, used, rows, meta, confidence, gr_ref FROM baseline_rate_tables
            WHERE baseline_id = $1 AND table_key = $2 AND effective_from = $3`,
          [id, t.table_key, t.effective_from],
        )
      ).rows[0];
      const grId = grIds.get(t.gr_ref) ?? null;
      if (!e) {
        await client.query(
          `INSERT INTO baseline_rate_tables (baseline_id, table_key, confidence, rows, meta, government_resolution_id,
             gr_ref, gr_date, effective_from, effective_to, status, source_version)
           VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8,$9,$10,'ACTIVE',$11)`,
          [
            id,
            t.table_key,
            t.confidence,
            JSON.stringify(t.rows),
            JSON.stringify(t.meta),
            grId,
            t.gr_ref,
            t.gr_date,
            t.effective_from,
            t.effective_to,
            b.version,
          ],
        );
        stats.inserted++;
      } else if (
        !same(e.rows, t.rows) ||
        !same(e.meta, t.meta) ||
        e.confidence !== t.confidence ||
        e.gr_ref !== t.gr_ref
      ) {
        if (e.used)
          throw new Error(
            `Rate table ${t.table_key} is used by a calculation and cannot be edited`,
          );
        await client.query(
          `UPDATE baseline_rate_tables SET confidence = $2, rows = $3::jsonb, meta = $4::jsonb,
             government_resolution_id = $5, gr_ref = $6, gr_date = $7, source_version = $8, updated_at = now()
           WHERE id = $1`,
          [
            e.id,
            t.confidence,
            JSON.stringify(t.rows),
            JSON.stringify(t.meta),
            grId,
            t.gr_ref,
            t.gr_date,
            b.version,
          ],
        );
        stats.updated++;
      } else stats.unchanged++;
    }

    for (const c of b.categories) {
      await client.query(
        `INSERT INTO baseline_categories (baseline_id, code, label_en, label_mr, rule_ref) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (baseline_id, code) DO UPDATE SET label_en = EXCLUDED.label_en, label_mr = EXCLUDED.label_mr,
           rule_ref = EXCLUDED.rule_ref`,
        [id, c.code, c.label_en, c.label_mr ?? null, c.rule_ref ?? null],
      );
    }
    // Default case intake configuration (story 1.10, D-19); `note` is documentation only.
    const intake = (b as { intake_config?: Record<string, unknown> }).intake_config;
    if (intake) {
      const { note: _note, ...config } = intake;
      void _note;
      await client.query(
        `INSERT INTO baseline_intake_configs (baseline_id, config) VALUES ($1, $2::jsonb)
         ON CONFLICT (baseline_id) DO UPDATE SET config = EXCLUDED.config, updated_at = now()`,
        [id, JSON.stringify(config)],
      );
    }
    for (const d of b.document_types) {
      await client.query(
        `INSERT INTO baseline_document_types (baseline_id, code, label_en, label_mr, mandatory_for)
         VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (baseline_id, code) DO UPDATE SET label_en = EXCLUDED.label_en, label_mr = EXCLUDED.label_mr,
           mandatory_for = EXCLUDED.mandatory_for`,
        [id, d.code, d.label_en, d.label_mr ?? null, mandatoryFor(d)],
      );
    }

    for (const p of presets) {
      const e = (
        await client.query<{ defaults: unknown }>(
          `SELECT defaults FROM body_type_presets WHERE body_type = $1 AND version = $2`,
          [p.body_type, p.version],
        )
      ).rows[0];
      if (!e) {
        await client.query(
          `INSERT INTO body_type_presets (body_type, version, label_en, label_mr, defaults) VALUES ($1,$2,$3,$4,$5::jsonb)`,
          [p.body_type, p.version, p.label_en, p.label_mr ?? null, JSON.stringify(p.defaults)],
        );
        await platformAudit(
          null,
          "platform.preset_loaded",
          "body_type_preset",
          `${p.body_type}@${p.version}`,
          { version: p.version },
        );
      } else if (!same(e.defaults, p.defaults)) {
        // Presets are versioned: tenants record the preset_version they started from.
        throw new Error(
          `Preset ${p.body_type} v${p.version} changed; give it a new version number`,
        );
      }
    }

    // Pay-commission master: platform data, follows the file (keyed by code).
    let payChanged = 0;
    for (const p of payMaster?.pay_commissions ?? []) {
      const r = await client.query(
        `INSERT INTO pay_commissions (code, name_en, name_mr, structure_type, effective_from, effective_to,
           government_resolution_id, confidence, note, fitment, concordance_from, concordance, levels, meta)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb,$13::jsonb,$14::jsonb)
         ON CONFLICT (code) DO UPDATE SET name_en = EXCLUDED.name_en, name_mr = EXCLUDED.name_mr,
           structure_type = EXCLUDED.structure_type, effective_from = EXCLUDED.effective_from,
           effective_to = EXCLUDED.effective_to, government_resolution_id = EXCLUDED.government_resolution_id,
           confidence = EXCLUDED.confidence, note = EXCLUDED.note, fitment = EXCLUDED.fitment,
           concordance_from = EXCLUDED.concordance_from, concordance = EXCLUDED.concordance,
           levels = EXCLUDED.levels, meta = EXCLUDED.meta, updated_at = now()
         WHERE (pay_commissions.levels, pay_commissions.concordance, pay_commissions.effective_from,
                pay_commissions.note, pay_commissions.fitment)
               IS DISTINCT FROM (EXCLUDED.levels, EXCLUDED.concordance, EXCLUDED.effective_from,
                EXCLUDED.note, EXCLUDED.fitment)`,
        [
          p.code,
          p.name_en,
          p.name_mr ?? null,
          p.structure_type,
          p.effective_from,
          p.effective_to ?? null,
          p.gr_no ? (grIds.get(p.gr_no) ?? null) : null,
          p.confidence,
          p.note ?? null,
          json(p.fitment ?? null),
          p.concordance_from ?? null,
          JSON.stringify(p.concordance ?? []),
          JSON.stringify(p.levels),
          JSON.stringify({
            master_version: payMaster!.version,
            matrix_rule: p.matrix_rule ?? null,
          }),
        ],
      );
      payChanged += r.rowCount ?? 0;
    }
    if (payChanged > 0)
      await platformAudit(
        null,
        "platform.pay_master_loaded",
        "pay_commission",
        payMaster!.version,
        {
          version: payMaster!.version,
          changed: payChanged,
        },
      );
    console.log(`ok   pay master ${payMaster?.version}: ${payChanged} loaded or changed`);

    if (payConcordance) {
      await client.query(`DELETE FROM pay_concordance_reference`);
      for (const row of payConcordance.rows) {
        await client.query(
          `INSERT INTO pay_concordance_reference (
             sn, pc4_scale, pc5_grade, pc5_scale, pc6_pay_band, pc6_band_range, pc6_grade_pay,
             pc7_level, pc7_pay_range, level_by_commission, master_version, confidence, source_note
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13)`,
          [
            row.sn,
            row.pc4Scale,
            row.pc5Grade,
            row.pc5Scale,
            row.pc6PayBand,
            row.pc6BandRange,
            row.pc6GradePay,
            row.pc7Level,
            row.pc7PayRange,
            JSON.stringify(row.levelByCommission),
            payConcordance.version,
            payConcordance.confidence,
            payConcordance.source ?? null,
          ],
        );
      }
      await platformAudit(
        null,
        "platform.pay_concordance_loaded",
        "pay_concordance_reference",
        payConcordance.version,
        { version: payConcordance.version, rows: payConcordance.rows.length },
      );
      console.log(
        `ok   CPC concordance ${payConcordance.version}: ${payConcordance.rows.length} rows`,
      );
    }

    if (stats.inserted + stats.updated + stats.superseded > 0) {
      await platformAudit(null, "platform.baseline_loaded", "baseline", id, {
        version: b.version,
        ...stats,
      });
    }
    console.log(
      `ok   baseline ${b.version}: ${stats.inserted} new, ${stats.updated} updated, ${stats.superseded} superseded, ${stats.unchanged} unchanged`,
    );
    return id;
  });

  for (const s of setups) {
    await inTx(async () => {
      const t = s.identity;
      const ins = await client.query<{ id: string }>(
        `INSERT INTO tenants (code, name_en, name_mr, type, preset_version, district, baseline_id, default_lang, branding)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT (code) DO NOTHING RETURNING id`,
        [
          t.code,
          t.name_en,
          t.name_mr,
          t.type,
          s.preset_version,
          t.district,
          baselineId,
          t.default_lang,
          JSON.stringify(t.branding),
        ],
      );
      let tenantId = ins.rows[0]?.id;
      if (tenantId) {
        await platformAudit(tenantId, "tenant.created", "tenant", tenantId, {
          code: t.code,
          type: t.type,
          preset_version: s.preset_version,
        });
      } else {
        tenantId = (
          await client.query<{ id: string }>(`SELECT id FROM tenants WHERE code = $1`, [t.code])
        ).rows[0]!.id;
      }
      const r = await client.query<{ counts: Record<string, number> }>(
        `SELECT pp_apply_tenant_setup($1, $2::jsonb, 'SYSTEM', NULL, 'pnpm db:seed') AS counts`,
        [tenantId, JSON.stringify(s)],
      );
      const counts = r.rows[0]!.counts;
      // Document checklist matrix (story 1.10): fill tenant rows never configured, from the baseline.
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      const dm = await client.query(
        `UPDATE document_types d SET mandatory_for = b.mandatory_for
           FROM baseline_document_types b JOIN tenants t ON t.baseline_id = b.baseline_id
          WHERE t.id = $1 AND d.tenant_id = $1 AND d.code = b.code
            AND d.mandatory_for IS NULL AND b.mandatory_for IS NOT NULL`,
        [tenantId],
      );
      if (dm.rowCount) counts.document_rules = dm.rowCount;
      // Synthetic sample users (local dev and build-phase staging only, D-10). Skipped unless
      // SEED_DEV_PASSWORD is set; there is no default password.
      const password = process.env.SEED_DEV_PASSWORD;
      const sample = usersByTenant.get(t.code) ?? [];
      if (password && sample.length > 0) {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        const u = await seedUsers(
          client,
          tenantId,
          sample,
          password,
          customRolesByTenant.get(t.code) ?? [],
        );
        if (u.created > 0) counts.users = u.created;
      }
      const adoptions = adoptionsByTenant.get(t.code);
      if (adoptions) {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
        const n = await seedAdoptions(tenantId, adoptions);
        if (n > 0) counts.gr_adoptions = n;
      }
      const made = Object.entries(counts)
        .filter(([, n]) => n > 0)
        .map(([k, n]) => `${n} ${k}`);
      console.log(
        `ok   tenant ${t.code}${ins.rowCount ? " created" : ""}: ${made.length ? made.join(", ") : "nothing new"}`,
      );
    });
  }
  // Sample onPoint platform admin for the demo console, under the same switch as users_sample.
  if (process.env.SEED_DEV_PASSWORD) {
    const made = await seedPlatformUser(client, process.env.SEED_DEV_PASSWORD);
    console.log(
      `${made ? "ok  " : "skip"} platform user ${SAMPLE_PLATFORM_USER.username}${made ? " created" : " exists"}`,
    );
  }
  console.log("seed complete");
} finally {
  await client.end();
}
