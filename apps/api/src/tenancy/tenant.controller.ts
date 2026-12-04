import { Controller, Get, Inject, Req } from "@nestjs/common";
import type { Request } from "express";
import { Public } from "../auth/decorators";
import { TenantDb } from "./tenant-db.service";

export interface TenantShell {
  code: string;
  nameEn: string;
  nameMr: string;
  productNameEn: string;
  productNameMr: string | null;
  status: string;
  defaultLang: string;
  branding: Record<string, unknown>;
}

/** Public shell data for the resolved tenant (used by the web header and login page). */
@Public()
@Controller("tenant")
export class TenantController {
  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  @Get()
  async current(@Req() req: Request): Promise<TenantShell> {
    // TenantGuard guarantees req.tenant on tenant-scoped routes.
    const t = req.tenant!;
    const rows = await this.db.query<{
      product_name_en: string | null;
      product_name_mr: string | null;
    }>("SELECT product_name_en, product_name_mr FROM tenant_profile LIMIT 1");
    const p = rows[0];
    return {
      code: t.code,
      nameEn: t.nameEn,
      nameMr: t.nameMr,
      productNameEn: p?.product_name_en ?? `${t.code} – Pension Point`,
      productNameMr: p?.product_name_mr ?? null,
      status: t.status,
      defaultLang: t.defaultLang,
      branding: t.branding,
    };
  }
}
