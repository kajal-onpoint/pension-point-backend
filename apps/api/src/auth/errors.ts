/** API errors in the {code, message, details} shape; messages are i18n keys (CLAUDE.md §7). */
import { HttpException, HttpStatus } from "@nestjs/common";

export class ApiError extends HttpException {
  constructor(status: HttpStatus, code: string, details?: unknown) {
    super(
      { code, message: `errors.${code}`, ...(details === undefined ? {} : { details }) },
      status,
    );
  }
}

export const unauthorized = (code = "auth.unauthenticated") =>
  new ApiError(HttpStatus.UNAUTHORIZED, code);
export const forbidden = (code = "access.forbidden", details?: unknown) =>
  new ApiError(HttpStatus.FORBIDDEN, code, details);
export const badRequest = (code: string, details?: unknown) =>
  new ApiError(HttpStatus.BAD_REQUEST, code, details);
export const notFound = (code = "common.notFound") => new ApiError(HttpStatus.NOT_FOUND, code);
export const conflict = (code: string) => new ApiError(HttpStatus.CONFLICT, code);

/** Postgres FK violation → the referenced thing does not exist in this tenant. */
export function isFkViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23503";
}
export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

/** Today's date in India (YYYY-MM-DD); postings and delegations are dated in IST. */
export function istDate(now: Date): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
