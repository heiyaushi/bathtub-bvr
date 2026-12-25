import type { ReplayIndexEntry, ReplayResult } from './types';

export type HistorySortField = 'startedAt' | 'result' | 'players' | 'duration';
export type HistorySortDir = 'desc' | 'asc';
export type HistoryTimeFilter = 'LAST_1H' | 'TODAY' | 'LAST_7D' | 'LAST_30D';
export type HistoryDurationFilter =
  | 'UNDER_1M'
  | '1M_3M'
  | '3M_5M'
  | '5M_10M'
  | 'OVER_10M';

export interface HistoryQueryState {
  search: string;
  timeFilters: HistoryTimeFilter[];
  resultFilters: ReplayResult[];
  sizeFilters: string[]; // `${blue}v${red}`
  durationFilters: HistoryDurationFilter[];
  sortField: HistorySortField;
  sortDir: HistorySortDir;
}

export function createDefaultHistoryQuery(): HistoryQueryState {
  return {
    search: '',
    timeFilters: [],
    resultFilters: [],
    sizeFilters: [],
    durationFilters: [],
    sortField: 'startedAt',
    sortDir: 'desc',
  };
}

export function isHistoryQueryDefault(q: HistoryQueryState): boolean {
  return (
    q.search.trim() === '' &&
    q.timeFilters.length === 0 &&
    q.resultFilters.length === 0 &&
    q.sizeFilters.length === 0 &&
    q.durationFilters.length === 0 &&
    q.sortField === 'startedAt' &&
    q.sortDir === 'desc'
  );
}

export function formatTeamSizeKey(sizes: readonly [number, number]): string {
  return `${sizes[0]}v${sizes[1]}`;
}

export function collectDistinctTeamSizes(entries: readonly ReplayIndexEntry[]): string[] {
  const map = new Map<string, number>();
  for (let i = 0; i < entries.length; i++) {
    const [b, r] = entries[i].teamSizes;
    const key = formatTeamSizeKey([b, r]);
    if (!map.has(key)) {
      map.set(key, (b + r) * 100 + b);
    }
  }
  return [...map.entries()].sort((a, b) => a[1] - b[1]).map(([k]) => k);
}

const RESULT_SORT_RANK: Record<ReplayResult, number> = {
  BLUE_WIN: 0,
  RED_WIN: 1,
  DRAW: 2,
  ABORTED_RESTART: 3,
  ABORTED_EXIT: 4,
};

function matchesTimeFilter(startedAtMs: number, filter: HistoryTimeFilter, nowMs: number): boolean {
  if (filter === 'LAST_1H') {
    return startedAtMs >= nowMs - 60 * 60 * 1000;
  }
  if (filter === 'TODAY') {
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    return startedAtMs >= d.getTime();
  }
  if (filter === 'LAST_7D') {
    return startedAtMs >= nowMs - 7 * 24 * 60 * 60 * 1000;
  }
  if (filter === 'LAST_30D') {
    return startedAtMs >= nowMs - 30 * 24 * 60 * 60 * 1000;
  }
  return true;
}

function matchesDurationFilter(durSec: number, filter: HistoryDurationFilter): boolean {
  switch (filter) {
    case 'UNDER_1M':
      return durSec < 60;
    case '1M_3M':
      return durSec >= 60 && durSec < 180;
    case '3M_5M':
      return durSec >= 180 && durSec < 300;
    case '5M_10M':
      return durSec >= 300 && durSec < 600;
    case 'OVER_10M':
      return durSec >= 600;
  }
}

export function filterAndSortHistory(
  entries: readonly ReplayIndexEntry[],
  query: HistoryQueryState,
  nowMs = Date.now(),
  resolveTeamLabel?: (rawName: string, team: 0 | 1) => string
): ReplayIndexEntry[] {
  const needle = query.search.trim().toLowerCase();

  const filtered: ReplayIndexEntry[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];

    // 1. Start time range multi-filter (OR within dimension)
    if (
      query.timeFilters.length > 0 &&
      !query.timeFilters.some((tf) => matchesTimeFilter(e.startedAtMs, tf, nowMs))
    ) {
      continue;
    }

    // 2. Result multi-filter
    if (query.resultFilters.length > 0 && !query.resultFilters.includes(e.result)) {
      continue;
    }

    // 3. Team size multi-filter
    if (
      query.sizeFilters.length > 0 &&
      !query.sizeFilters.includes(formatTeamSizeKey(e.teamSizes))
    ) {
      continue;
    }

    // 4. Duration multi-filter
    if (query.durationFilters.length > 0) {
      const durSec = e.durationMs / 1000;
      if (!query.durationFilters.some((df) => matchesDurationFilter(durSec, df))) {
        continue;
      }
    }

    // 5. Team name search (matches raw team names AND localized display names)
    if (needle.length > 0) {
      const bRaw = e.teamNames[0].toLowerCase();
      const rRaw = e.teamNames[1].toLowerCase();
      const bDisp = resolveTeamLabel ? resolveTeamLabel(e.teamNames[0], 0).toLowerCase() : bRaw;
      const rDisp = resolveTeamLabel ? resolveTeamLabel(e.teamNames[1], 1).toLowerCase() : rRaw;
      if (
        !bRaw.includes(needle) &&
        !rRaw.includes(needle) &&
        !bDisp.includes(needle) &&
        !rDisp.includes(needle)
      ) {
        continue;
      }
    }

    filtered.push(e);
  }

  const dirMult = query.sortDir === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    let cmp = 0;
    switch (query.sortField) {
      case 'startedAt':
        cmp = a.startedAtMs - b.startedAtMs;
        break;
      case 'result':
        cmp = RESULT_SORT_RANK[a.result] - RESULT_SORT_RANK[b.result];
        break;
      case 'players': {
        const totalA = a.teamSizes[0] + a.teamSizes[1];
        const totalB = b.teamSizes[0] + b.teamSizes[1];
        cmp = totalA !== totalB ? totalA - totalB : a.teamSizes[0] - b.teamSizes[0];
        break;
      }
      case 'duration':
        cmp = a.durationMs - b.durationMs;
        break;
    }
    if (cmp !== 0) return cmp * dirMult;
    // Tie-breaker: newest first
    return b.startedAtMs - a.startedAtMs;
  });

  return filtered;
}

// ---------------------------------------------------------------------------
// Zero-dependency Store-mode ZIP archiver for clean single-download batch export
// (.mrrep files are already gzip-compressed, so STORE method has zero overhead!)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const utf8Encoder = new TextEncoder();

export interface ZipInputFile {
  name: string;
  data: Uint8Array;
  mtimeMs?: number;
}

function toDosTimeDate(epochMs: number): { time: number; date: number } {
  const d = new Date(epochMs);
  const year = Math.max(1980, Math.min(2107, d.getFullYear()));
  const dosDate = ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  return { time: dosTime & 0xffff, date: dosDate & 0xffff };
}

export function buildStoreZip(files: readonly ZipInputFile[]): Uint8Array {
  // Deduplicate filenames inside the archive cleanly
  const usedNames = new Set<string>();
  const prepared = files.map((f) => {
    let name = f.name;
    if (usedNames.has(name)) {
      const dot = name.lastIndexOf('.');
      const base = dot >= 0 ? name.slice(0, dot) : name;
      const ext = dot >= 0 ? name.slice(dot) : '';
      let n = 2;
      while (usedNames.has(`${base}_${n}${ext}`)) n++;
      name = `${base}_${n}${ext}`;
    }
    usedNames.add(name);
    const nameBytes = utf8Encoder.encode(name);
    const checksum = crc32(f.data);
    const dos = toDosTimeDate(f.mtimeMs ?? Date.now());
    return { nameBytes, data: f.data, checksum, dos };
  });

  let localTotal = 0;
  let centralTotal = 0;
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i];
    localTotal += 30 + p.nameBytes.length + p.data.length;
    centralTotal += 46 + p.nameBytes.length;
  }

  const totalSize = localTotal + centralTotal + 22;
  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);
  const localOffsets: number[] = [];

  // 1. Local file headers + file payloads
  let offset = 0;
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i];
    localOffsets.push(offset);

    dv.setUint32(offset + 0, 0x04034b50, true); // Local file header signature
    dv.setUint16(offset + 4, 20, true); // Version needed (2.0)
    dv.setUint16(offset + 6, 0x0800, true); // UTF-8 filename flag
    dv.setUint16(offset + 8, 0, true); // Compression: STORE (0)
    dv.setUint16(offset + 10, p.dos.time, true);
    dv.setUint16(offset + 12, p.dos.date, true);
    dv.setUint32(offset + 14, p.checksum, true);
    dv.setUint32(offset + 18, p.data.length, true);
    dv.setUint32(offset + 22, p.data.length, true);
    dv.setUint16(offset + 26, p.nameBytes.length, true);
    dv.setUint16(offset + 28, 0, true); // Extra length
    offset += 30;

    out.set(p.nameBytes, offset);
    offset += p.nameBytes.length;

    out.set(p.data, offset);
    offset += p.data.length;
  }

  // 2. Central directory records
  const cdOffset = offset;
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i];
    dv.setUint32(offset + 0, 0x02014b50, true); // Central dir signature
    dv.setUint16(offset + 4, 20, true); // Version made by
    dv.setUint16(offset + 6, 20, true); // Version needed
    dv.setUint16(offset + 8, 0x0800, true); // UTF-8 flag
    dv.setUint16(offset + 10, 0, true); // STORE
    dv.setUint16(offset + 12, p.dos.time, true);
    dv.setUint16(offset + 14, p.dos.date, true);
    dv.setUint32(offset + 16, p.checksum, true);
    dv.setUint32(offset + 20, p.data.length, true);
    dv.setUint32(offset + 24, p.data.length, true);
    dv.setUint16(offset + 28, p.nameBytes.length, true);
    dv.setUint16(offset + 30, 0, true); // Extra len
    dv.setUint16(offset + 32, 0, true); // Comment len
    dv.setUint16(offset + 34, 0, true); // Disk number
    dv.setUint16(offset + 36, 0, true); // Internal attrs
    dv.setUint32(offset + 38, 0, true); // External attrs
    dv.setUint32(offset + 42, localOffsets[i], true);
    offset += 46;

    out.set(p.nameBytes, offset);
    offset += p.nameBytes.length;
  }

  // 3. End of Central Directory (EOCD)
  dv.setUint32(offset + 0, 0x06054b50, true);
  dv.setUint16(offset + 4, 0, true);
  dv.setUint16(offset + 6, 0, true);
  dv.setUint16(offset + 8, prepared.length, true);
  dv.setUint16(offset + 10, prepared.length, true);
  dv.setUint32(offset + 12, centralTotal, true);
  dv.setUint32(offset + 16, cdOffset, true);
  dv.setUint16(offset + 20, 0, true);

  return out;
}
