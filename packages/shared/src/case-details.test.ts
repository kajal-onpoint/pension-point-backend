import { describe, expect, it } from "vitest";
import {
  caseDetailsSchema,
  caseReadiness,
  intakeStructuralIssues,
  monthsEnding,
  payRowTotal,
  type CaseDetails,
  type ReadinessCore,
} from "./case-details.js";
import { INTAKE_FIELD_KEYS, intakeConfigSchema, mergeIntakeConfig } from "./intake-config.js";

const core: ReadinessCore = {
  category: "SUPERANNUATION",
  employeeNo: "E-1",
  dateOfBirth: "1968-05-15",
  dateOfJoining: "1994-06-01",
  eventDate: "2026-05-31",
  commutationPct: 0.4,
  bankIfsc: "SBIN0001234",
  bankAccountLast4: "4321",
};

const baseline = {
  fields: {
    "header.scheme": { requiredFor: ["*"] },
    "personal.heightCm": { requiredFor: ["SUPERANNUATION"] },
    "service.medicalBoardCertNo": { requiredFor: ["INVALID"] },
    "personal.sevaarthId": { visible: false, requiredFor: ["*"] },
    "pay.months": { requiredFor: ["*"] },
  },
  settings: { guardianBelowAge: 18, nominationMustTotal100: true, pendingDuesBlockSubmit: true },
};

const cfg = (over: Parameters<typeof mergeIntakeConfig>[1] = null, grs = [] as never[]) => ({
  intake: mergeIntakeConfig(baseline, over, grs),
  avgPayMonths: 10,
  breakTypes: ["EOL_NO_MC", "OTHER"],
  commutationMaxPct: 0.4,
  mandatoryDocuments: ["SERVICE_BOOK"],
});

const months = monthsEnding("2026-05-31", 10).map((m) => ({ month: m, basicPay: 60000 }));
const complete: CaseDetails = {
  header: { scheme: "OPS" },
  personal: { heightCm: 168 },
  pay: { months },
  documents: [{ documentTypeCode: "SERVICE_BOOK", status: "RECEIVED" }],
};
const errors = (d: CaseDetails, c = cfg(), k = core) =>
  caseReadiness(k, d, c)
    .filter((i) => i.severity === "error")
    .map((i) => `${i.field}:${i.code}`);

describe("intakeStructuralIssues", () => {
  it("flags cross-field date order on core and service fields", () => {
    const codes = intakeStructuralIssues(
      { ...core, dateOfJoining: "1968-05-15" },
      { service: { dateOfFirstAppointment: "1995-01-01" } },
    ).map((i) => i.code);
    expect(codes).toContain("dojAfterDob");
    expect(codes).toContain("firstAppointmentAfterJoining");
    expect(
      intakeStructuralIssues(core, { service: { dateOfFirstAppointment: "1994-06-01" } }).map(
        (i) => i.code,
      ),
    ).not.toContain("firstAppointmentAfterJoining");
  });
});

describe("intake helpers", () => {
  it("adds pay components and lists the averaging window", () => {
    expect(payRowTotal({ basicPay: 14870, gradePay: 4200 })).toBe(19070);
    expect(payRowTotal({ basicPay: 8300, dearnessPay: 4150, npa: null })).toBe(12450);
    expect(monthsEnding("2026-03-31", 3)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
    expect(monthsEnding("2026-01-15", 2)).toEqual(["2025-12-01", "2026-01-01"]);
  });
  it("accepts a partial draft and refuses a full Aadhaar number", () => {
    expect(caseDetailsSchema.safeParse({ personal: { mobile: "9876543210" } }).success).toBe(true);
    expect(
      caseDetailsSchema.safeParse({ personal: { aadhaarLast4: "123412341234" } }).success,
    ).toBe(false);
  });
  it("rejects unknown intake field keys in configuration", () => {
    expect(intakeConfigSchema.safeParse({ fields: { "personal.religion": {} } }).success).toBe(
      false,
    );
    expect(INTAKE_FIELD_KEYS).toContain("personal.sevaarthId");
  });
});

describe("configurable intake", () => {
  it("merges baseline, tenant override and GR requirements field by field", () => {
    const m = mergeIntakeConfig(
      baseline,
      { fields: { "personal.heightCm": { requiredFor: [] }, otherBenefits: { visible: false } } },
      [{ grNo: "GR-1", requiredFields: ["personal.pan"], categories: ["SUPERANNUATION"] }],
    );
    expect(m.fields["personal.heightCm"]!.requiredFor).toEqual([]);
    expect(m.fields["otherBenefits"]!.visible).toBe(false);
    expect(m.fields["header.scheme"]!.requiredFor).toEqual(["*"]);
    expect(m.fields["personal.pan"]).toMatchObject({
      visible: true,
      requiredFor: ["SUPERANNUATION"],
      requiredByGr: ["GR-1"],
    });
    expect(m.steps.at(-1)).toBe("review");
  });
  it("is ready when every configured field and document is present", () => {
    expect(errors(complete)).toEqual([]);
  });
  it("requires fields only for the configured categories, never hidden ones", () => {
    expect(errors({ ...complete, personal: {} })).toEqual(["personal.heightCm:required"]);
    expect(errors({ ...complete, personal: {} }, cfg(), { ...core, category: "INVALID" })).toEqual([
      "service.medicalBoardCertNo:required",
    ]);
    // a tenant that does not use height on its PPO
    expect(
      errors(
        { ...complete, personal: {} },
        cfg({ fields: { "personal.heightCm": { requiredFor: [] } } }),
      ),
    ).toEqual([]);
  });
  it("checks the averaging window, break types, nominations and documents", () => {
    const d: CaseDetails = {
      ...complete,
      pay: { months: months.slice(1) },
      service: {
        breaks: [{ fromDate: "2000-01-01", toDate: "2000-03-31", breakType: "STRIKE" }],
      },
      family: {
        members: [
          { name: "A", relation: "SPOUSE", nominationPct: 50, dateOfMarriage: "1995-01-01" },
          { name: "B", relation: "SON", dateOfBirth: "2015-01-01", nominationPct: 30 },
        ],
      },
      documents: [{ documentTypeCode: "SERVICE_BOOK", status: "PENDING" }],
    };
    expect(errors(d)).toEqual([
      "service.breaks.0.breakType:unknownBreakType",
      "pay.months:monthsCount",
      "family.members.1.guardianName:minorGuardian",
      "family.nomination:nominationTotal",
      "documents.SERVICE_BOOK:documentMissing",
    ]);
  });
  it("blocks NPS cases from calculation and the commutation maximum from the rule", () => {
    expect(
      errors({ ...complete, header: { scheme: "NPS" }, commutation: { opted: true } }, cfg(), {
        ...core,
        commutationPct: 0.5,
      }),
    ).toEqual(["header.scheme:schemeNotCalculated", "commutation.pct:commutationMax"]);
  });
});
