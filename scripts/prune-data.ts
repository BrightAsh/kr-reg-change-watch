/**
 * 용량 한도를 넘으면 가장 오래된 날짜의 수집 자료부터 지웁니다.
 *
 * 왜 필요한가
 *  - GitHub는 100MB(104,857,600바이트)가 넘는 파일을 받지 않습니다. data/items.json이 이 한도에 닿아
 *    2026-10월부터 수집 결과를 올리지 못했습니다.
 *  - GitHub Pages 사이트는 1GB를 넘을 수 없습니다. 첫 화면이 전체 자료를, 상세 페이지가 자료마다
 *    만들어지므로 자료가 늘수록 사이트도 커집니다.
 *
 * 기준 (환경변수 또는 --이름=값 으로 바꿀 수 있음)
 *  - RETENTION_MAX_FILE_MB   (기본 80)  : items.json 등 파일 하나의 최대 크기
 *  - RETENTION_MAX_SITE_MB   (기본 900) : 배포 사이트 예상 크기
 *  - RETENTION_MAX_DATA_MB   (기본 500) : data 폴더 전체 크기
 *  - RETENTION_KEEP_MIN_DAYS (기본 30)  : 가장 최근 날짜부터 이 일수 안의 자료는 어떤 경우에도 지우지 않음
 *
 * 지우는 것: 기준일 이전 날짜의 data/daily·snapshots·logs/failed-날짜 파일, items.json의 해당 날짜 항목
 *           (기본 자료 data/ 와 데이터 분야 data/data/ 둘 다, 같은 기준일로)
 * 남기는 것: data/retention.json 에 기준일과 지운 날짜 수를 기록 → 수집 현황은 기준일부터 표시
 *
 * 사용: npm run data:prune            (실제 정리)
 *       npm run data:prune -- --dry-run   (지울 날짜만 출력)
 *       npm run data:prune -- --site-bytes=123456789  (빌드한 out/ 실제 크기로 예상치를 보정)
 */
import fs from "node:fs/promises";
import path from "node:path";
import type { CollectedItem } from "../lib/types";
import { readRetentionState, retentionPath, type RetentionState } from "../lib/retention";
import { parseArgs, readJson, rootDir, writeJson } from "./common";

const MB = 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const FAILED_FILE_RE = /^failed-(\d{4}-\d{2}-\d{2})\.json$/;

// 사이트 크기 예상식 (2026-06 빌드로 맞춤: 예상 626MB / 실제 623MB)
//  - 첫 화면 index.html·index.txt에 전체 자료가 한 번씩 → 자료 JSON × 2
//  - 상세 페이지(자료마다 index.html·index.txt)에 그 자료가 한 번씩 + 화면 틀 약 44KB → 자료 JSON × 2 + 44KB × 건수
const SITE_PER_ITEM_BYTES = 44 * 1024;
const SITE_ITEM_JSON_FACTOR = 4;
const SITE_BASE_BYTES = 3 * MB;

const args = parseArgs();
const dryRun = Boolean(args["dry-run"]);
const actualSiteBytes = Number(args["site-bytes"] || 0);

/** 기준값: --max-file-mb=70 같은 인자 → 같은 이름의 환경변수(RETENTION_MAX_FILE_MB) → 기본값 순서 */
function setting(name: string, fallback: number): number {
  const cliName = name.replace(/^RETENTION_/, "").toLowerCase().replace(/_/g, "-");
  const raw = args[cliName] ?? args[name] ?? process.env[name];
  const value = Number(raw);
  return raw !== undefined && raw !== "" && Number.isFinite(value) && value > 0 ? value : fallback;
}

const limits = {
  maxFileBytes: setting("RETENTION_MAX_FILE_MB", 80) * MB,
  maxSiteBytes: setting("RETENTION_MAX_SITE_MB", 900) * MB,
  maxDataBytes: setting("RETENTION_MAX_DATA_MB", 500) * MB,
  keepMinDays: Math.floor(setting("RETENTION_KEEP_MIN_DAYS", 30))
};

interface Store {
  name: string;
  dir: string;
  itemsPath: string;
  items: CollectedItem[];
  /** 날짜별 items.json 안의 바이트 수·건수 */
  itemBytes: Map<string, number>;
  itemCount: Map<string, number>;
  /** 날짜가 없는 항목 (지우지 않음) */
  undatedBytes: number;
  undatedCount: number;
  /** 날짜별 파일(daily·snapshots·failed 로그) 경로와 크기 */
  dateFiles: Map<string, Array<{ file: string; bytes: number }>>;
}

function itemDate(item: CollectedItem): string | null {
  const value = item.collection_date || item.publish_date || "";
  return DATE_RE.test(value) ? value : null;
}

/** writeJson(JSON.stringify(items, null, 2))로 쓸 때 배열 안 한 항목이 차지하는 바이트 (들여쓰기 2칸 + ",\n") */
function serializedItemBytes(item: CollectedItem): number {
  const text = JSON.stringify(item, null, 2);
  const lines = text.split("\n").length;
  return Buffer.byteLength(text, "utf8") + lines * 2 + 2;
}

async function fileSize(file: string): Promise<number> {
  try {
    return (await fs.stat(file)).size;
  } catch {
    return 0;
  }
}

async function folderSize(dir: string): Promise<number> {
  let total = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    total += entry.isDirectory() ? await folderSize(full) : await fileSize(full);
  }
  return total;
}

async function loadStore(name: string, dir: string): Promise<Store> {
  const itemsPath = path.join(dir, "items.json");
  const items = await readJson<CollectedItem[]>(itemsPath, []);
  const store: Store = {
    name,
    dir,
    itemsPath,
    items,
    itemBytes: new Map(),
    itemCount: new Map(),
    undatedBytes: 0,
    undatedCount: 0,
    dateFiles: new Map()
  };
  for (const item of items) {
    const date = itemDate(item);
    const bytes = serializedItemBytes(item);
    if (!date) {
      store.undatedBytes += bytes;
      store.undatedCount += 1;
      continue;
    }
    store.itemBytes.set(date, (store.itemBytes.get(date) || 0) + bytes);
    store.itemCount.set(date, (store.itemCount.get(date) || 0) + 1);
  }
  for (const [sub, pattern] of [
    ["daily", DATE_FILE_RE],
    ["snapshots", DATE_FILE_RE],
    ["logs", FAILED_FILE_RE]
  ] as const) {
    const folder = path.join(dir, sub);
    const files = await fs.readdir(folder).catch(() => [] as string[]);
    for (const file of files) {
      const match = pattern.exec(file);
      if (!match) continue;
      const full = path.join(folder, file);
      const list = store.dateFiles.get(match[1]) || [];
      list.push({ file: full, bytes: await fileSize(full) });
      store.dateFiles.set(match[1], list);
    }
  }
  return store;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function toMb(bytes: number): number {
  return Math.round((bytes / MB) * 10) / 10;
}

async function main() {
  const stores = [await loadStore("기본", path.join(rootDir, "data")), await loadStore("데이터", path.join(rootDir, "data", "data"))];

  const allDates = new Set<string>();
  for (const store of stores) {
    for (const date of store.itemBytes.keys()) allDates.add(date);
    for (const date of store.dateFiles.keys()) allDates.add(date);
  }
  const dates = [...allDates].sort();
  if (!dates.length) {
    console.log("정리할 날짜별 자료가 없습니다.");
    return;
  }

  // 현재 크기
  const itemsFileBytes = new Map(stores.map((s) => [s, sum(s.itemBytes.values()) + s.undatedBytes + 4]));
  let totalItemJson = sum(itemsFileBytes.values());
  let totalItemCount = stores.reduce((n, s) => n + sum(s.itemCount.values()) + s.undatedCount, 0);
  const dataFolderBytes = await folderSize(path.join(rootDir, "data"));
  let dataBytes = dataFolderBytes;
  const estimate = (jsonBytes: number, count: number) =>
    SITE_BASE_BYTES + jsonBytes * SITE_ITEM_JSON_FACTOR + count * SITE_PER_ITEM_BYTES;
  // 빌드한 사이트의 실제 크기를 받으면 예상식을 그 비율로 보정
  const siteFactor = actualSiteBytes > 0 ? actualSiteBytes / estimate(totalItemJson, totalItemCount) : 1;
  const siteBytes = () => estimate(totalItemJson, totalItemCount) * siteFactor;
  const largestFile = () => Math.max(...itemsFileBytes.values());

  const before = {
    largest: largestFile(),
    site: siteBytes(),
    data: dataBytes,
    count: totalItemCount
  };
  const over = () =>
    largestFile() > limits.maxFileBytes || siteBytes() > limits.maxSiteBytes || dataBytes > limits.maxDataBytes;

  const newest = dates[dates.length - 1];
  const protectFrom = addDays(newest, -(limits.keepMinDays - 1));
  const removed: string[] = [];

  for (const date of dates) {
    if (!over()) break;
    if (date >= protectFrom) break;
    for (const store of stores) {
      const bytes = store.itemBytes.get(date) || 0;
      const count = store.itemCount.get(date) || 0;
      itemsFileBytes.set(store, (itemsFileBytes.get(store) || 0) - bytes);
      totalItemJson -= bytes;
      totalItemCount -= count;
      const fileBytes = sum((store.dateFiles.get(date) || []).map((f) => f.bytes));
      dataBytes -= bytes + fileBytes;
    }
    removed.push(date);
  }

  const report = (label: string, v: { largest: number; site: number; data: number; count: number }) =>
    `${label}: 가장 큰 파일 ${toMb(v.largest)}MB / 사이트 예상 ${toMb(v.site)}MB / data 폴더 ${toMb(v.data)}MB / 자료 ${v.count.toLocaleString()}건`;
  console.log(
    `용량 기준: 파일 ${toMb(limits.maxFileBytes)}MB · 사이트 ${toMb(limits.maxSiteBytes)}MB · data ${toMb(limits.maxDataBytes)}MB · ` +
      `최근 ${limits.keepMinDays}일(${protectFrom} 이후)은 보호${actualSiteBytes ? ` · 실제 사이트 ${toMb(actualSiteBytes)}MB로 보정(×${siteFactor.toFixed(2)})` : ""}`
  );
  console.log(report("현재", before));

  const after = { largest: largestFile(), site: siteBytes(), data: dataBytes, count: totalItemCount };
  if (!removed.length) {
    console.log(over() ? "⚠️ 한도를 넘었지만 보호 기간 안의 자료뿐이라 지우지 않았습니다. 한도나 보호 일수를 조정하세요." : "한도 안이라 지울 자료가 없습니다.");
    return;
  }

  const cutoff = dates.find((d) => !removed.includes(d)) || protectFrom;
  console.log(report("정리 후", after));
  console.log(`가장 오래된 ${removed.length}일치(${removed[0]} ~ ${removed[removed.length - 1]}) 삭제 → ${cutoff}부터 보관`);
  if (over()) console.log("⚠️ 보호 기간 때문에 아직 한도를 넘습니다. 한도나 보호 일수를 조정하세요.");
  if (dryRun) {
    console.log("(--dry-run: 실제로 지우지 않음)");
    return;
  }

  const removedSet = new Set(removed);
  for (const store of stores) {
    const kept = store.items.filter((item) => {
      const date = itemDate(item);
      return !date || !removedSet.has(date);
    });
    if (kept.length !== store.items.length) await writeJson(store.itemsPath, kept);
    for (const date of removed) {
      for (const { file } of store.dateFiles.get(date) || []) await fs.rm(file, { force: true });
    }
    // run.json의 날짜 목록도 맞춤
    const runPath = path.join(store.dir, "run.json");
    const run = await readJson<{ available_dates?: string[]; item_count?: number } | null>(runPath, null);
    if (run && Array.isArray(run.available_dates)) {
      run.available_dates = run.available_dates.filter((d) => !removedSet.has(d));
      run.item_count = kept.length;
      await writeJson(runPath, run);
    }
    console.log(`  · ${store.name}: 자료 ${store.items.length - kept.length}건, 날짜 파일 ${removed.reduce((n, d) => n + (store.dateFiles.get(d)?.length || 0), 0)}개 삭제`);
  }

  const previous = await readRetentionState();
  const state: RetentionState = {
    cutoff_date: previous?.cutoff_date && previous.cutoff_date > cutoff ? previous.cutoff_date : cutoff,
    updated_at: new Date().toISOString(),
    limits: {
      max_file_mb: toMb(limits.maxFileBytes),
      max_site_mb: toMb(limits.maxSiteBytes),
      max_data_mb: toMb(limits.maxDataBytes),
      keep_min_days: limits.keepMinDays
    },
    last_removed: { from: removed[0], to: removed[removed.length - 1], days: removed.length },
    total_removed_dates: (previous?.total_removed_dates || 0) + removed.length,
    metrics: {
      largest_file_mb: toMb(after.largest),
      site_estimate_mb: toMb(after.site),
      data_mb: toMb(after.data),
      item_count: after.count
    }
  };
  await writeJson(retentionPath, state);
}

function sum(values: Iterable<number>): number {
  let total = 0;
  for (const value of values) total += value;
  return total;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
