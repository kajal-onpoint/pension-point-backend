/**
 * Human-facing numbers (case no., PPO, GPO, CPO, bill no.) for the case and roll modules.
 * A thin adapter over the config module's ConfigService.issueNumber (story 1.3), which owns
 * number_series: patterns, reset policies and the issued-number register (never reused).
 */
import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "../config/config.service";

export interface NumberContext {
  /** the document's date (ISO), drives {YYYY}, {MM}, {FY} and the reset period */
  date: string;
  billType?: string;
  dept?: string;
  entityType?: string;
  entityId?: string;
  by?: string | null;
}

@Injectable()
export class DocNumbers {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async next(docType: string, ctx: NumberContext): Promise<string> {
    const r = await this.config.issueNumber(docType, ctx);
    return r.number;
  }
}
