// NPC callsigns are supplied by active NPC-names modules:
// - Default Mod 13 (`default_modules/13-npc-names-default`) provides 64 clean non-meme given names.
// - External Mod Ext1 (`external_modules/ext01-meme-npc-names`) can be enabled in the Mod List
//   in either Coexist (merge with #13) or Override (replace #13) mode.

import {
  getActiveGuaranteedNpcCallsigns,
  getActiveNpcCallsigns,
  modRegistry,
} from '../mods/registry';

export const NPC_NAMES_JSON_URL = './npc-names.json';

let activeCallsignPool: string[] = [...getActiveNpcCallsigns()];
let activeGuaranteedPool: string[] = [...getActiveGuaranteedNpcCallsigns()];

modRegistry.onChange((resolved) => {
  activeCallsignPool = [...resolved.npcCallsigns];
  activeGuaranteedPool = [...resolved.guaranteedNpcCallsigns];
});

/**
 * Parse NPC callsigns from JSON data.
 * Accepts either `{ "callsigns": ["..."] }` or a plain string array `["..."]`.
 * Trims whitespace, skips empty strings, and removes duplicates while preserving order.
 */
export function parseCallsignPool(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { callsigns?: unknown }).callsigns)
    ? (raw as { callsigns: unknown[] }).callsigns
    : [];

  const result: string[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (typeof item !== 'string') continue;
    const cleaned = item.trim();
    if (cleaned.length === 0 || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

export function getCallsignPool(): readonly string[] {
  return activeCallsignPool;
}

export function getGuaranteedCallsignPool(): readonly string[] {
  return activeGuaranteedPool;
}

export function setCallsignPool(raw: unknown): string[] {
  const parsed = parseCallsignPool(raw);
  if (parsed.length > 0) {
    activeCallsignPool = parsed;
    activeGuaranteedPool = [];
  }
  return activeCallsignPool;
}

export function setGuaranteedCallsignPool(raw: unknown): string[] {
  activeGuaranteedPool = parseCallsignPool(raw);
  return activeGuaranteedPool;
}

export function syncCallsignPoolFromMods(): string[] {
  activeCallsignPool = [...getActiveNpcCallsigns()];
  activeGuaranteedPool = [...getActiveGuaranteedNpcCallsigns()];
  return activeCallsignPool;
}

/**
 * Optional legacy fetch loader for external JSON URLs.
 */
export async function loadNpcCallsigns(url = NPC_NAMES_JSON_URL): Promise<string[]> {
  if (typeof fetch !== 'function') return activeCallsignPool;
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data: unknown = await res.json();
    const parsed = parseCallsignPool(data);
    if (parsed.length > 0) {
      activeCallsignPool = parsed;
      activeGuaranteedPool = [];
    }
  } catch (err) {
    console.warn(`[names] Failed to load NPC callsigns from ${url}:`, err);
  }
  return activeCallsignPool;
}

function shuffleInPlace<T>(arr: T[]): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export function pickUniqueCallsigns(count: number): string[] {
  if (count <= 0) return [];

  const poolSet = new Set(activeCallsignPool);
  const guaranteed = shuffleInPlace(
    activeGuaranteedPool.filter((name) => poolSet.has(name))
  );
  const guaranteedSet = new Set(guaranteed);
  const regular = shuffleInPlace(
    activeCallsignPool.filter((name) => !guaranteedSet.has(name))
  );

  const selected = [...guaranteed.slice(0, count)];
  if (selected.length < count) {
    selected.push(...regular.slice(0, count - selected.length));
  }
  shuffleInPlace(selected);
  while (selected.length < count) {
    selected.push(`PILOT_${selected.length + 1}`);
  }
  return selected;
}

export function formatTailNumber(indexInTeam: number): string {
  const num = indexInTeam + 1;
  return num < 10 ? `0${num}` : `${num}`;
}
