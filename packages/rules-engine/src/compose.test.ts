import { describe, expect, it } from "vitest";
import { composeTenantRevisions, type BaselineRevisionInput } from "./compose.js";
import { RuleSet } from "./rules.js";

const dr = (id: string, value: number, from: string, to: string | null, gr: string | null) =>
  ({
    id,
    rule_key: "dr_rate",
    value,
    effective_from: from,
    effective_to: to,
    gr_id: gr,
  }) as BaselineRevisionInput;

const chain = [
  dr("d1", 0.5, "2024-01-01", "2024-06-30", "GR-50"),
  dr("d2", 0.53, "2024-07-01", "2024-12-31", "GR-53"),
  dr("d3", 0.55, "2025-01-01", null, "GR-55"),
];

const valueOn = (revs: ReturnType<typeof composeTenantRevisions>, date: string) =>
  RuleSet.fromRevisions(revs, { eventDate: date }).configured("dr_rate")?.value;

describe("composeTenantRevisions (ADR-005 §5, D-18)", () => {
  it("uses every revision at the state dates when all GRs are adopted at their own dates", () => {
    const out = composeTenantRevisions(chain, [
      { gr_id: "GR-50", effective_from: "2024-01-01" },
      { gr_id: "GR-53", effective_from: "2024-07-01" },
      { gr_id: "GR-55", effective_from: "2025-01-01" },
    ]);
    expect(valueOn(out, "2024-03-01")).toBe(0.5);
    expect(valueOn(out, "2024-07-01")).toBe(0.53);
    expect(valueOn(out, "2030-01-01")).toBe(0.55);
  });

  it("keeps the previous rate in force until the tenant's own adoption date", () => {
    const out = composeTenantRevisions(chain, [
      { gr_id: "GR-50", effective_from: "2024-01-01" },
      { gr_id: "GR-53", effective_from: "2024-10-01" },
      { gr_id: "GR-55", effective_from: "2025-01-01" },
    ]);
    expect(valueOn(out, "2024-09-30")).toBe(0.5);
    expect(valueOn(out, "2024-10-01")).toBe(0.53);
    const d1 = out.find((r) => r.id === "d1")!;
    expect(d1.effective_to).toBe("2024-09-30");
  });

  it("leaves out a GR that is not adopted, so the earlier revision continues", () => {
    const out = composeTenantRevisions(chain, [
      { gr_id: "GR-50", effective_from: "2024-01-01" },
      { gr_id: "GR-53", effective_from: "2024-07-01" },
    ]);
    expect(valueOn(out, "2026-01-01")).toBe(0.53);
    expect(out.map((r) => r.id)).toEqual(["d1", "d2"]);
  });

  it("drops a revision overtaken before the tenant adopted it", () => {
    const out = composeTenantRevisions(chain, [
      { gr_id: "GR-50", effective_from: "2024-01-01" },
      { gr_id: "GR-53", effective_from: "2025-01-01" },
      { gr_id: "GR-55", effective_from: "2025-01-01" },
    ]);
    expect(out.map((r) => r.id)).toEqual(["d1", "d3"]);
    expect(valueOn(out, "2024-12-31")).toBe(0.5);
  });

  it("always includes statutory base revisions that cite no GR", () => {
    const out = composeTenantRevisions(
      [
        {
          id: "p",
          rule_key: "pension_rate",
          value: 0.5,
          effective_from: "1982-01-01",
          gr_id: null,
        },
      ],
      [],
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.source).toBe("BASELINE");
  });

  it("keeps a genuine end date (a rule that lapsed) instead of extending it", () => {
    const out = composeTenantRevisions(
      [
        {
          id: "a",
          rule_key: "x",
          value: 1,
          effective_from: "2000-01-01",
          effective_to: "2001-12-31",
          gr_id: null,
        },
        { id: "b", rule_key: "x", value: 2, effective_from: "2005-01-01", gr_id: null },
      ],
      [],
    );
    expect(out.find((r) => r.id === "a")!.effective_to).toBe("2001-12-31");
  });

  it("lets a tenant override win inside its period and keeps baseline history around it", () => {
    const out = composeTenantRevisions(
      chain,
      [
        { gr_id: "GR-50", effective_from: "2024-01-01" },
        { gr_id: "GR-53", effective_from: "2024-07-01" },
        { gr_id: "GR-55", effective_from: "2025-01-01" },
      ],
      [
        {
          id: "t1",
          rule_key: "dr_rate",
          value: 0.56,
          effective_from: "2025-04-01",
          effective_to: "2025-06-30",
        },
      ],
    );
    expect(valueOn(out, "2024-03-01")).toBe(0.5);
    expect(valueOn(out, "2025-03-31")).toBe(0.55);
    expect(valueOn(out, "2025-05-01")).toBe(0.56);
    expect(valueOn(out, "2025-07-01")).toBe(0.55);
    const d3 = out.filter((r) => r.id === "d3");
    expect(d3.map((r) => [r.effective_from, r.effective_to])).toEqual([
      ["2025-01-01", "2025-03-31"],
      ["2025-07-01", null],
    ]);
    expect(out.find((r) => r.id === "t1")!.source).toBe("TENANT");
  });

  it("keeps categories apart", () => {
    const out = composeTenantRevisions(
      [
        { id: "all", rule_key: "x", value: 1, effective_from: "2000-01-01", gr_id: null },
        {
          id: "fam",
          rule_key: "x",
          category: "FAMILY",
          value: 2,
          effective_from: "2000-01-01",
          gr_id: null,
        },
      ],
      [],
      [{ id: "o", rule_key: "x", category: "FAMILY", value: 3, effective_from: "2010-01-01" }],
    );
    expect(RuleSet.fromRevisions(out, { eventDate: "2011-01-01" }).param("x").value).toBe(1);
    expect(
      RuleSet.fromRevisions(out, { eventDate: "2011-01-01", category: "FAMILY" }).param("x").value,
    ).toBe(3);
    expect(
      RuleSet.fromRevisions(out, { eventDate: "2001-01-01", category: "FAMILY" }).param("x").value,
    ).toBe(2);
  });
});
