/** Shared types and small providers for the auth and access modules. */
import type { AccessSnapshot } from "@pp/shared";
import type { Request } from "express";
import type { RequestPrincipal } from "../tenancy/request-context";
import { unauthorized } from "./errors";

export const CLOCK = Symbol("CLOCK");

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

/**
 * What AuthGuard puts on `req.principal`. Extends the tenancy module's RequestPrincipal (which
 * the audit writer reads) with the resolved access snapshot.
 */
export interface Principal extends RequestPrincipal {
  sessionId: string;
  username: string;
  postingIds: string[];
  mfaVerified: boolean;
  /** Must change the password before doing anything else. */
  mustChangePassword: boolean;
  access: AccessSnapshot;
}

/** The authenticated principal of a request that passed AuthGuard. */
export function principalOf(req: Request): Principal {
  const p = req.principal as Principal | undefined;
  if (!p?.access) throw unauthorized();
  return p;
}
