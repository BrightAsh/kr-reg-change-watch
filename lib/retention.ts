import fs from "node:fs/promises";
import path from "node:path";

/**
 * 용량 한도 때문에 오래된 날짜를 정리한 기록 (scripts/prune-data.ts가 씀).
 * cutoff_date 이전 날짜는 지워졌으므로 수집 현황은 이 날짜부터 보여줍니다.
 */
export interface RetentionState {
  cutoff_date: string | null;
  updated_at: string;
  limits: {
    max_file_mb: number;
    max_site_mb: number;
    max_data_mb: number;
    keep_min_days: number;
  };
  /** 마지막 정리에서 지운 날짜 범위 */
  last_removed: { from: string; to: string; days: number } | null;
  total_removed_dates: number;
  metrics: {
    largest_file_mb: number;
    site_estimate_mb: number;
    data_mb: number;
    item_count: number;
  };
}

export const retentionPath = path.join(process.cwd(), "data", "retention.json");

export async function readRetentionState(): Promise<RetentionState | null> {
  try {
    return JSON.parse(await fs.readFile(retentionPath, "utf8")) as RetentionState;
  } catch {
    return null;
  }
}

/** 정리 기준일(이 날짜부터 보관 중). 정리한 적이 없으면 null */
export async function readRetentionCutoff(): Promise<string | null> {
  const state = await readRetentionState();
  return state?.cutoff_date && /^\d{4}-\d{2}-\d{2}$/.test(state.cutoff_date) ? state.cutoff_date : null;
}

/** 두 날짜 중 늦은 날짜 (YYYY-MM-DD 문자열 비교) */
export function laterDate(a: string, b: string | null | undefined): string {
  return b && b > a ? b : a;
}
