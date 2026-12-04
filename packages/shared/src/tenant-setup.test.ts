import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BODY_TYPES,
  baselineSeedSchema,
  bodyTypePresetSchema,
  checkBaseline,
  checkTenantSetup,
  codeFromName,
  planBaselineRateTables,
  planBaselineRevisions,
  resetPolicyFor,
  resolveTenantSetup,
  tenantSeedSchema,
  type BodyTypePreset,
} from "./index.js";

const seedDir = join(import.meta.dirname, "..", "..", "..", "seed");
const readJson = (rel: string): unknown => JSON.parse(readFileSync(join(seedDir, rel), "utf8"));

const baseline = baselineSeedSchema.parse(readJson("rules/maharashtra-mcs-1982.v0.json"));
const presets = readdirSync(join(seedDir, "presets")).map((f) =>
  bodyTypePresetSchema.parse(readJson(`presets/${f}`)),
);
const presetFor = (t: string): BodyTypePreset => presets.find((p) => p.body_type === t)!;
const tmc = tenantSeedSchema.parse(readJson("tenants/tmc.json"));
const kmc = tenantSeedSchema.parse(readJson("tenants/kmc.json"));

describe("baseline seed", () => {
  it("parses and has no overlapping periods", () => {
    expect(checkBaseline(baseline)).toEqual([]);
  });

  it("flattens parameters and DR history into dated revisions", () => {
    const revs = planBaselineRevisions(baseline);
    expect(revs.length).toBeGreaterThanOrEqual(baseline.parameters.length);
    expect(revs.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.effective_from))).toBe(true);
    expect(revs.filter((r) => r.confidence === "TO_CONFIRM").every((r) => r.value === null)).toBe(
      true,
    );
    expect(revs.some((r) => r.rule_key === "dr_rate")).toBe(true);
  });

  it("keeps rate-table extras (note, applies_to) as meta", () => {
    const tables = planBaselineRateTables(baseline);
    expect(tables.map((t) => t.table_key)).toContain("COMMUTATION_FACTOR");
    for (const t of tables) expect(t.meta).not.toHaveProperty("rows");
  });

  it("rejects a TO_CONFIRM parameter that has a value", () => {
    const bad = structuredClone(readJson("rules/maharashtra-mcs-1982.v0.json")) as {
      parameters: { status: string; value: unknown }[];
    };
    bad.parameters[0] = { ...bad.parameters[0]!, status: "TO_CONFIRM", value: 1 };
    expect(baselineSeedSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an unknown status and another baseline code (D-16)", () => {
    const raw = readJson("rules/maharashtra-mcs-1982.v0.json") as Record<string, unknown>;
    expect(baselineSeedSchema.safeParse({ ...raw, baseline: "karnataka" }).success).toBe(false);
    const p = structuredClone(raw) as { parameters: { status: string }[] };
    p.parameters[0]!.status = "GUESS";
    expect(baselineSeedSchema.safeParse(p).success).toBe(false);
  });

  it("reports overlapping revisions of one key", () => {
    const b = structuredClone(baseline);
    b.parameters.push({
      ...b.parameters[0]!,
      revisions: undefined,
      effective_from: "2000-01-01",
      effective_to: null,
    });
    expect(checkBaseline(b).join()).toMatch(/overlap/);
  });
});

describe("body-type presets", () => {
  it("has exactly one preset per Maharashtra local-body type", () => {
    expect(presets.map((p) => p.body_type).sort()).toEqual([...BODY_TYPES].sort());
  });

  it("ZP pays through the treasury on MTR-44A; others pay from own fund", () => {
    expect(presetFor("ZILLA_PARISHAD").defaults.payment_route).toBe("TREASURY");
    expect(presetFor("ZILLA_PARISHAD").defaults.bill_template).toBe("MTR_44A");
    for (const t of ["MUNICIPAL_CORPORATION", "MUNICIPAL_COUNCIL", "NAGAR_PANCHAYAT"]) {
      expect(presetFor(t).defaults.payment_route).toBe("OWN_FUND_BANK");
    }
  });

  it("each preset makes a valid tenant on its own", () => {
    for (const p of presets) {
      const setup = resolveTenantSetup(
        {
          tenant: {
            code: "NEW",
            name_en: "New body",
            name_mr: "नवीन",
            type: p.body_type,
            district: "Pune",
            subdomain: "new",
            default_lang: "en",
            fy_start_month: 4,
            baseline: "maharashtra-mcs-1982",
            branding: {
              primary: "#000000",
              secondary: "#111111",
              accent: "#222222",
              accent2: "#333333",
              background: "#FFFFFF",
            },
          },
        },
        p,
      );
      expect(checkTenantSetup(setup, baseline)).toEqual([]);
      expect(setup.number_series.find((n) => n.doc_type === "PPO")!.pattern).toMatch(/^NEW\//);
    }
  });

  it("rejects a preset that carries rule values (ADR-005)", () => {
    const raw = structuredClone(readJson("presets/municipal-council.json")) as {
      defaults: Record<string, unknown>;
    };
    raw.defaults.rule_overrides = [];
    expect(bodyTypePresetSchema.safeParse(raw).success).toBe(false);
  });
});

describe("TMC and KMC setups", () => {
  it.each([
    ["TMC", tmc],
    ["KMC", kmc],
  ])("%s resolves with no cross-reference errors", (_code, seed) => {
    const setup = resolveTenantSetup(seed, presetFor(seed.tenant.type));
    expect(checkTenantSetup(setup, baseline)).toEqual([]);
  });

  it("tenant sections replace the preset's", () => {
    const setup = resolveTenantSetup(kmc, presetFor("MUNICIPAL_CORPORATION"));
    expect(setup.number_series.find((n) => n.doc_type === "PPO")!.pattern).toBe("KMC/{SEQ:6}");
    expect(setup.designations.map((d) => d.code)).toContain("CHIEF_ACCOUNTANT");
    expect(setup.offices.map((o) => o.code)).toContain("GANDHI_MAIDAN");
    expect(setup.profile.payment_route).toBe("OWN_FUND_BANK");
  });

  it("seeded rule overrides are DRAFT only", () => {
    const raw = structuredClone(readJson("tenants/kmc.json")) as {
      rule_overrides: { status: string }[];
    };
    raw.rule_overrides[0]!.status = "ACTIVE";
    expect(tenantSeedSchema.safeParse(raw).success).toBe(false);
  });

  it("catches a workflow that names a designation the tenant does not have", () => {
    const setup = resolveTenantSetup(tmc, presetFor("MUNICIPAL_CORPORATION"));
    setup.designations = setup.designations.filter((d) => d.code !== "CAFO");
    expect(checkTenantSetup(setup, baseline).join("\n")).toMatch(/unknown designation CAFO/);
  });

  it("refuses a preset of the wrong body type", () => {
    expect(() => resolveTenantSetup(tmc, presetFor("ZILLA_PARISHAD"))).toThrow(/preset/);
  });
});

describe("helpers", () => {
  it("infers reset policy from the pattern", () => {
    expect(resetPolicyFor("TMC/PB/{FY}/{MM}/{SEQ:2}")).toBe("MONTHLY");
    expect(resetPolicyFor("TMC/PEN/{FY}/{SEQ:5}")).toBe("FINANCIAL_YEAR");
    expect(resetPolicyFor("TMC/PPO/{YYYY}/{SEQ:4}")).toBe("YEARLY");
    expect(resetPolicyFor("KMC/{SEQ:6}")).toBe("NEVER");
  });

  it("derives office codes from names", () => {
    expect(codeFromName("Naupada-Kopri")).toBe("NAUPADA_KOPRI");
    expect(codeFromName("Lokmanya-Savarkar Nagar")).toBe("LOKMANYA_SAVARKAR_NAGAR");
    expect(codeFromName("1st Ward")).toBe("O_1ST_WARD");
  });
});
