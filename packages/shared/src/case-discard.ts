import { z } from "zod";
import { reasonSchema } from "./access-dto.js";

export const caseDiscardSchema = z.object({ reason: reasonSchema }).strict();
export type CaseDiscardInput = z.infer<typeof caseDiscardSchema>;

export interface DiscardableCaseView {
  id: string;
  caseNo: string;
  employeeName: string;
  category: string;
  status: string;
  departmentName: string;
  createdAt: string;
}