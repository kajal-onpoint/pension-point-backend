import { z } from "zod";
import { PAY_COMMISSION_CODE_RE } from "./enums.js";

const pcCode = z.string().regex(PAY_COMMISSION_CODE_RE);

export const payConcordanceRowSchema = z
  .object({
    sn: z.number().int().positive(),
    pc4Scale: z.string().nullable(),
    pc5Grade: z.string().nullable(),
    pc5Scale: z.string().nullable(),
    pc6PayBand: z.string().nullable(),
    pc6BandRange: z.string().nullable(),
    pc6GradePay: z.number().int().nullable(),
    pc7Level: z.string().nullable(),
    pc7PayRange: z.string().nullable(),
    levelByCommission: z.record(pcCode, z.string()),
  })
  .strict();

export const payConcordanceSeedSchema = z
  .object({
    master: z.literal("cpc-concordance-reference"),
    version: z.string().min(1),
    source: z.string().optional(),
    confidence: z.enum(["READ", "VERIFY"]),
    rows: z.array(payConcordanceRowSchema).min(1),
  })
  .strict();

export type PayConcordanceSeed = z.infer<typeof payConcordanceSeedSchema>;
export type PayConcordanceRowInput = z.infer<typeof payConcordanceRowSchema>;
export type PayConcordanceRowView = PayConcordanceRowInput;