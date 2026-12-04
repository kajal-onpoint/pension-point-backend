/**
 * Full intake for the synthetic demo cases (story 1.10): what a clerk copies from the service
 * book, the Last Pay Certificate, the pension papers and the no-dues certificates. Every name,
 * number and address is synthetic. Pay figures are illustrative, not from any GR table.
 */
import { monthsEnding, type CaseDetails, type CaseInput, type PayCommissionCode } from "@pp/shared";

export type DemoInput = Omit<CaseInput, "departmentId"> & { department: string };

/** Extra facts for a sample case beyond the generated defaults. */
export interface DemoExtras {
  employeeNo: string;
  group?: "A" | "B" | "C" | "D";
  payCommission?: PayCommissionCode;
  levelCode?: string;
  gradePay?: number;
  dearnessPay?: number;
  /** per-month pay in band / basic, oldest first, when it differs from the compact input */
  monthBasics?: number[];
  details?: Partial<CaseDetails>;
}

const BANKS: Record<string, string> = {
  SBIN: "State Bank of India",
  MAHB: "Bank of Maharashtra",
  BKID: "Bank of India",
  HDFC: "HDFC Bank",
  UBIN: "Union Bank of India",
  CNRB: "Canara Bank",
  BARB: "Bank of Baroda",
  TJSB: "TJSB Sahakari Bank",
};

const commissionFor = (date: string): PayCommissionCode =>
  date < "2006-01-01" ? "5PC" : date < "2016-01-01" ? "6PC" : "7PC";

const addYears = (iso: string, n: number) => `${Number(iso.slice(0, 4)) + n}${iso.slice(4)}`;

/** Document codes and whether each applies to a category (mirrors the baseline matrix). */
const DOCS: [string, (c: string) => boolean][] = [
  ["SERVICE_BOOK", () => true],
  ["PENSION_FORM", () => true],
  ["LPC", () => true],
  ["NO_DUES", () => true],
  ["NOMINATION", () => true],
  ["ID_PROOF", () => true],
  ["BANK_PASSBOOK", () => true],
  ["PHOTO", () => true],
  ["SIGNATURE", () => true],
  ["DOB_PROOF", () => true],
  ["FAMILY_DETAILS", () => true],
  ["UNDERTAKING_REFUND", () => true],
  ["PAN_CARD", (c) => c !== "FAMILY"],
  ["JOINT_PHOTO", (c) => c !== "FAMILY"],
  ["NO_INQUIRY", (c) => c !== "FAMILY"],
  ["MEDICAL_BOARD", (c) => c === "INVALID"],
  ["DEATH_CERT", (c) => c === "FAMILY"],
  ["LEGAL_HEIR", () => false],
  ["VRS_ACCEPTANCE", (c) => c === "RETIRING"],
  ["ACCOMMODATION_NOC", () => false],
  ["AADHAAR_MASKED", () => false],
  ["COURT_ORDER", () => false],
];

export function demoDetails(input: DemoInput, x: DemoExtras): CaseDetails {
  const pc = x.payCommission ?? commissionFor(input.eventDate);
  const family = input.category === "FAMILY";
  const surname = input.employeeName.split(" ").slice(-2, -1)[0] ?? "Patil";
  const spouseName =
    family && input.claimantName
      ? input.claimantName
      : `${input.gender === "F" ? "Suresh" : "Savita"} ${surname} (synthetic)`;
  const last = Number(input.lastPay);
  const gp = pc === "6PC" ? (x.gradePay ?? 4200) : null;
  const dp = pc === "5PC" ? (x.dearnessPay ?? Math.round(last / 2)) : null;
  const level =
    x.levelCode ??
    (pc === "7PC"
      ? last > 70000
        ? "S-15"
        : last > 50000
          ? "S-10"
          : "S-6"
      : pc === "6PC"
        ? `PB-2/${gp}`
        : "5500-175-9000");
  const months = monthsEnding(input.eventDate, 10);
  const firstOfMonth = `${input.eventDate.slice(0, 8)}01`;
  const basics = x.monthBasics ?? (input.monthlyPay ?? Array(10).fill(last)).map(Number);
  const payParts = (basic: number) => ({
    payCommissionCode: pc,
    levelCode: level,
    basicPay: basic,
    ...(gp ? { gradePay: gp } : {}),
    ...(dp ? { dearnessPay: Math.round(basic / 2) } : {}),
  });
  const bankCode = (input.bankIfsc ?? "SBIN").slice(0, 4);
  const pin = `4006${String(input.employeeName.length % 100).padStart(2, "0")}`;
  const address = {
    line1: `Flat ${input.employeeName.length}, Sample Society (synthetic)`,
    line2: "Naupada",
    city: "Thane",
    district: "Thane",
    pin,
  };
  const children = [
    {
      name: `${input.gender === "F" ? "Rohan" : "Pooja"} ${surname} (synthetic)`,
      relation: input.gender === "F" ? ("SON" as const) : ("DAUGHTER" as const),
      gender: input.gender === "F" ? ("M" as const) : ("F" as const),
      dateOfBirth: addYears(input.dateOfBirth, family ? 30 : 27),
      maritalStatus: "UNMARRIED" as const,
      isDependent: family,
      isGovtEmployeeOrPensioner: false,
      ...(family ? {} : { nominationPct: 40 }),
    },
  ];
  const base: CaseDetails = {
    header: {
      pensionerType: family ? "FAMILY" : "SELF",
      scheme: "OPS",
      payCommissionCode: pc,
      caseSource: family ? "DEATH_INTIMATION" : "RETIREMENT_LIST",
      inwardNo: `IN/${input.eventDate.slice(0, 4)}/${x.employeeNo.slice(-4)}`,
      inwardDate: firstOfMonth,
      applicationDate: firstOfMonth,
    },
    personal: {
      fatherOrHusbandName: `${input.gender === "F" ? "Ramchandra" : "Dnyaneshwar"} ${surname} (synthetic)`,
      dobProofType: "SCHOOL_LEAVING_CERTIFICATE",
      aadhaarLast4: x.employeeNo.slice(-4),
      heightCm: input.gender === "F" ? 156 : 168,
      identificationMark1: "Mole on the right cheek",
      identificationMark2: "Scar on the left forearm",
      mobile: `98${x.employeeNo.replace(/\D/g, "").padStart(8, "0").slice(-8)}`,
      presentAddress: address,
      postRetirementSameAsPresent: true,
    },
    service: {
      dateOfFirstAppointment: input.dateOfJoining,
      appointmentNature: "PERMANENT",
      confirmationDate: addYears(input.dateOfJoining, 2),
      group: x.group ?? "C",
      officeName: "Head Office (sample)",
      proceedingsPending: false,
      periods: [
        {
          fromDate: input.dateOfJoining,
          toDate: input.eventDate,
          post: input.designationName ?? null,
          bodyType: "THIS_BODY",
          qualifying: true,
          serviceBookRef: "SB vol. 1",
        },
      ],
      breaks: [],
      ...(family ? { placeOfDeath: "Civil Hospital, Thane" } : {}),
      ...(input.category === "INVALID"
        ? {
            medicalBoardCertNo: `MB/${input.eventDate.slice(0, 4)}/${x.employeeNo.slice(-3)}`,
            medicalBoardDate: firstOfMonth,
          }
        : {}),
      ...(input.category === "RETIRING" || input.category === "COMPULSORY"
        ? {
            exitOrderNo: `GAD/VRS/${input.eventDate.slice(0, 4)}/${x.employeeNo.slice(-3)}`,
            exitOrderDate: firstOfMonth,
          }
        : {}),
      ...(input.category === "RETIRING" ? { vrsNoticeDate: firstOfMonth } : {}),
    },
    pay: {
      ...payParts(last),
      daAmount: pc === "7PC" ? Math.round(last * 0.53) : null,
      lpcNo: `LPC/${input.eventDate.slice(0, 4)}/${x.employeeNo.slice(-4)}`,
      lpcDate: input.eventDate,
      fixations: [
        {
          effectiveDate: pc === "7PC" ? "2016-01-01" : pc === "6PC" ? "2006-01-01" : "1996-01-01",
          reason: "PAY_REVISION",
          orderNo: "Pay revision order (sample)",
          ...payParts(basics[0] ?? last),
        },
      ],
      months: months.map((m, i) => ({ month: m, ...payParts(basics[i] ?? last) })),
    },
    family: {
      ...(family ? { deathType: input.deathType ?? "IN_SERVICE" } : {}),
      members: [
        {
          name: spouseName,
          relation: "SPOUSE",
          gender: input.gender === "F" ? "M" : "F",
          dateOfBirth: addYears(input.dateOfBirth, 3),
          maritalStatus: family ? "WIDOWED" : "MARRIED",
          dateOfMarriage: addYears(input.dateOfBirth, 25),
          isDependent: true,
          isGovtEmployeeOrPensioner: false,
          ...(family ? { isClaimant: true } : { nominationPct: 60 }),
        },
        ...children,
      ],
    },
    bank: {
      bankName: BANKS[bankCode] ?? "Sample Bank",
      branch: "Thane Main (sample)",
      jointWithSpouse: !family,
    },
    commutation: family
      ? {}
      : {
          opted: !!input.commutationPct,
          ...(input.commutationPct ? { applicationDate: input.eventDate } : {}),
        },
    gratuity: {},
    recoveries: [],
    dues: [
      {
        certificateType: "NO_DUES_ACCOUNTS",
        status: "RECEIVED",
        issuingAuthority: "Chief Accounts Officer",
      },
      { certificateType: "NO_DUES_STORES", status: "RECEIVED", issuingAuthority: "Stores Officer" },
      { certificateType: "NO_INQUIRY_VIGILANCE", status: family ? "NOT_APPLICABLE" : "RECEIVED" },
    ],
    otherBenefits: family
      ? {}
      : { leaveEncashmentDays: 300, gisAmount: 41000, remarks: "Recorded only (sample)" },
    documents: DOCS.map(([code, applies]) => ({
      documentTypeCode: code,
      status: applies(input.category) ? "RECEIVED" : "NOT_APPLICABLE",
      ...(applies(input.category) ? { receivedOn: firstOfMonth } : {}),
    })),
  };
  return merge(base, x.details ?? {});
}

function merge(a: CaseDetails, b: Partial<CaseDetails>): CaseDetails {
  const out: Record<string, unknown> = { ...a };
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    out[k] =
      cur && v && typeof cur === "object" && typeof v === "object" && !Array.isArray(v)
        ? { ...cur, ...v }
        : v;
  }
  return out as CaseDetails;
}
