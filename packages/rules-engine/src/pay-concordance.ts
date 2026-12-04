import type { PayCommission, PayLevel } from "./pay.js";

/** One row of the CPC concordance table (5th PC scale as the anchor row). */
export interface CpcConcordanceRow {
  sn: number;
  pc4Scale: string | null;
  pc5Grade: string | null;
  pc5Scale: string | null;
  pc6PayBand: string | null;
  pc6BandRange: string | null;
  pc6GradePay: number | null;
  pc6LevelCode: string | null;
  pc7Level: string | null;
  pc7PayRange: string | null;
  /** Level code to store on the case when that commission is selected. */
  levelByCommission: Partial<Record<string, string>>;
}

function byCode(commissions: PayCommission[]): Map<string, PayCommission> {
  return new Map(commissions.map((c) => [c.code, c]));
}

function levelMap(commission: PayCommission | undefined): Map<string, PayLevel> {
  const m = new Map<string, PayLevel>();
  for (const l of commission?.levels ?? []) m.set(l.code, l);
  return m;
}

function payRange(cells: number[] | null | undefined): string | null {
  if (!cells?.length) return null;
  return `${cells[0]}–${cells[cells.length - 1]}`;
}

function bandRange(level: PayLevel | undefined): string | null {
  if (!level?.band_min || !level?.band_max) return level?.scale ?? null;
  return `${level.band_min}–${level.band_max}`;
}

/**
 * Builds the multi-CPC concordance grid from tenant-composed pay commissions (seed + admin).
 * Rows follow 5th PC scales; 4th PC is matched by identical scale string when present.
 */
export function buildCpcConcordanceMatrix(commissions: PayCommission[]): CpcConcordanceRow[] {
  const map = byCode(commissions);
  const pc4 = map.get("4PC");
  const pc5 = map.get("5PC");
  const pc6 = map.get("6PC");
  const pc7 = map.get("7PC");
  if (!pc5) return [];

  const l4 = levelMap(pc4);
  const l6 = levelMap(pc6);
  const l7 = levelMap(pc7);
  const c56 = new Map((pc6?.concordance ?? []).map((r) => [r.from_level, r.to_level]));
  const c67 = new Map((pc7?.concordance ?? []).map((r) => [r.from_level, r.to_level]));

  const out: CpcConcordanceRow[] = [];
  pc5.levels.forEach((lv5, i) => {
    const pc6Code = c56.get(lv5.code) ?? null;
    const lv6 = pc6Code ? l6.get(pc6Code) : undefined;
    const pc7Code = pc6Code ? (c67.get(pc6Code) ?? null) : null;
    const lv7 = pc7Code ? l7.get(pc7Code) : undefined;
    const scaleKey = lv5.scale ?? lv5.code;
    const pc4Level = [...l4.values()].find((l) => l.scale === scaleKey || l.code === scaleKey);

    const row: CpcConcordanceRow = {
      sn: i + 1,
      pc4Scale: pc4Level?.scale ?? pc4Level?.code ?? null,
      pc5Grade: lv5.label ?? null,
      pc5Scale: lv5.scale ?? lv5.code,
      pc6PayBand: lv6?.band ?? lv6?.code?.split("/")[0] ?? null,
      pc6BandRange: bandRange(lv6),
      pc6GradePay: lv6?.grade_pay ?? null,
      pc6LevelCode: pc6Code,
      pc7Level: pc7Code,
      pc7PayRange: lv7 ? payRange(lv7.cells) : null,
      levelByCommission: {
        "4PC": pc4Level?.code ?? pc4Level?.scale ?? undefined,
        "5PC": lv5.code,
        ...(pc6Code ? { "6PC": pc6Code } : {}),
        ...(pc7Code ? { "7PC": pc7Code } : {}),
      },
    };
    out.push(row);
  });
  return out;
}