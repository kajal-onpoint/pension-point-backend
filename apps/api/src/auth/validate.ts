import type { ZodType, ZodTypeDef } from "zod";
import { badRequest } from "./errors";

/** Zod-validates a request body; a failure is a 400 with per-field i18n keys. */
export function parse<T>(schema: ZodType<T, ZodTypeDef, unknown>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) {
    throw badRequest("common.validation", {
      fields: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}
