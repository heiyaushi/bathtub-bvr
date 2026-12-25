import { decodeReplayFile, encodeReplayFile } from './codec';
import {
  REPLAY_FILE_EXT,
  type DecodedReplay,
  type ReplayIndexEntry,
} from './types';

export const RECORD_ENABLED_STORAGE_KEY = 'missile-rush-record-enabled-v1';
const OPFS_DIR_NAME = 'replays';
const OPFS_INDEX_FILE = 'index.json';
const IDB_NAME = 'missile-rush-replays-v1';
const IDB_STORE_INDEX = 'index';
const IDB_STORE_FILES = 'files';

export interface ReplayStorageBackend {
  list(): Promise<ReplayIndexEntry[]>;
  save(entry: ReplayIndexEntry, bytes: Uint8Array): Promise<void>;
  loadBytes(id: string): Promise<Uint8Array | null>;
  remove(id: string): Promise<void>;
}

export function loadRecordEnabledPref(storage?: Pick<Storage, 'getItem'>): boolean {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return false;
    return store.getItem(RECORD_ENABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveRecordEnabledPref(
  enabled: boolean,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined);
    if (!store) return;
    store.setItem(RECORD_ENABLED_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Ignore storage unavailable errors
  }
}

export function formatReplayFileName(startedAtMs: number, teamSizes: [number, number]): string {
  const d = new Date(startedAtMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(
    d.getHours()
  )}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `battle_${stamp}_${teamSizes[0]}v${teamSizes[1]}${REPLAY_FILE_EXT}`;
}

export function createReplayId(startedAtMs: number): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `rep_${startedAtMs}_${rand}`;
}

// ---------------------------------------------------------------------------
// Backend 1: OPFS (Origin Private File System) — stores real binary .mrrep files
// ---------------------------------------------------------------------------

class OpfsReplayBackend implements ReplayStorageBackend {
  private dirPromise: Promise<FileSystemDirectoryHandle> | null = null;

  private async getDir(): Promise<FileSystemDirectoryHandle> {
    if (!this.dirPromise) {
      this.dirPromise = (async () => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
      })();
    }
    return this.dirPromise;
  }

  private async readIndex(): Promise<ReplayIndexEntry[]> {
    const dir = await this.getDir();
    try {
      const fh = await dir.getFileHandle(OPFS_INDEX_FILE);
      const file = await fh.getFile();
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (Array.isArray(parsed)) return parsed as ReplayIndexEntry[];
    } catch {
      // Index doesn't exist yet
    }
    return [];
  }

  private async writeIndex(entries: ReplayIndexEntry[]): Promise<void> {
    const dir = await this.getDir();
    const fh = await dir.getFileHandle(OPFS_INDEX_FILE, { create: true });
    const writable = await fh.createWritable();
    await writable.write(JSON.stringify(entries));
    await writable.close();
  }

  public async list(): Promise<ReplayIndexEntry[]> {
    const entries = await this.readIndex();
    return entries.sort((a, b) => b.startedAtMs - a.startedAtMs);
  }

  public async save(entry: ReplayIndexEntry, bytes: Uint8Array): Promise<void> {
    const dir = await this.getDir();
    const fh = await dir.getFileHandle(`${entry.id}${REPLAY_FILE_EXT}`, { create: true });
    const writable = await fh.createWritable();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    await writable.write(copy);
    await writable.close();

    const entries = await this.readIndex();
    const filtered = entries.filter((e) => e.id !== entry.id);
    filtered.unshift(entry);
    await this.writeIndex(filtered);
  }

  public async loadBytes(id: string): Promise<Uint8Array | null> {
    const dir = await this.getDir();
    try {
      const fh = await dir.getFileHandle(`${id}${REPLAY_FILE_EXT}`);
      const file = await fh.getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      return null;
    }
  }

  public async remove(id: string): Promise<void> {
    const dir = await this.getDir();
    try {
      await dir.removeEntry(`${id}${REPLAY_FILE_EXT}`);
    } catch {
      // File may already be missing
    }
    const entries = await this.readIndex();
    await this.writeIndex(entries.filter((e) => e.id !== id));
  }
}

// ---------------------------------------------------------------------------
// Backend 2: IndexedDB fallback
// ---------------------------------------------------------------------------

class IdbReplayBackend implements ReplayStorageBackend {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private openDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(IDB_STORE_INDEX)) {
            db.createObjectStore(IDB_STORE_INDEX, { keyPath: 'id' });
          }
          if (!db.objectStoreNames.contains(IDB_STORE_FILES)) {
            db.createObjectStore(IDB_STORE_FILES);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
      });
    }
    return this.dbPromise;
  }

  public async list(): Promise<ReplayIndexEntry[]> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_INDEX, 'readonly');
      const req = tx.objectStore(IDB_STORE_INDEX).getAll();
      req.onsuccess = () => {
        const items = (req.result as ReplayIndexEntry[]) ?? [];
        items.sort((a, b) => b.startedAtMs - a.startedAtMs);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  }

  public async save(entry: ReplayIndexEntry, bytes: Uint8Array): Promise<void> {
    const db = await this.openDb();
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return new Promise((resolve, reject) => {
      const tx = db.transaction([IDB_STORE_INDEX, IDB_STORE_FILES], 'readwrite');
      tx.objectStore(IDB_STORE_INDEX).put(entry);
      tx.objectStore(IDB_STORE_FILES).put(copy.buffer, entry.id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  public async loadBytes(id: string): Promise<Uint8Array | null> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE_FILES, 'readonly');
      const req = tx.objectStore(IDB_STORE_FILES).get(id);
      req.onsuccess = () => {
        const res = req.result;
        if (res instanceof ArrayBuffer) resolve(new Uint8Array(res));
        else if (res instanceof Uint8Array) resolve(res);
        else resolve(null);
      };
      req.onerror = () => reject(req.error);
    });
  }

  public async remove(id: string): Promise<void> {
    const db = await this.openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([IDB_STORE_INDEX, IDB_STORE_FILES], 'readwrite');
      tx.objectStore(IDB_STORE_INDEX).delete(id);
      tx.objectStore(IDB_STORE_FILES).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
}

// ---------------------------------------------------------------------------
// Backend 3: In-memory fallback (for headless / test environments)
// ---------------------------------------------------------------------------

export class MemoryReplayBackend implements ReplayStorageBackend {
  private entries = new Map<string, ReplayIndexEntry>();
  private files = new Map<string, Uint8Array>();

  public async list(): Promise<ReplayIndexEntry[]> {
    return [...this.entries.values()].sort((a, b) => b.startedAtMs - a.startedAtMs);
  }

  public async save(entry: ReplayIndexEntry, bytes: Uint8Array): Promise<void> {
    this.entries.set(entry.id, { ...entry });
    this.files.set(entry.id, new Uint8Array(bytes));
  }

  public async loadBytes(id: string): Promise<Uint8Array | null> {
    const b = this.files.get(id);
    return b ? new Uint8Array(b) : null;
  }

  public async remove(id: string): Promise<void> {
    this.entries.delete(id);
    this.files.delete(id);
  }
}

// ---------------------------------------------------------------------------
// Unified ReplayStore facade (auto-selects OPFS -> IndexedDB -> Memory)
// ---------------------------------------------------------------------------

export class ReplayStore {
  private backendPromise: Promise<ReplayStorageBackend>;

  constructor(customBackend?: ReplayStorageBackend) {
    if (customBackend) {
      this.backendPromise = Promise.resolve(customBackend);
    } else {
      this.backendPromise = ReplayStore.detectBestBackend();
    }
  }

  private static async detectBestBackend(): Promise<ReplayStorageBackend> {
    // Prefer OPFS so replays are persisted as actual binary .mrrep files
    if (
      typeof navigator !== 'undefined' &&
      navigator.storage &&
      typeof navigator.storage.getDirectory === 'function'
    ) {
      try {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle(OPFS_DIR_NAME, { create: true });
        // Verify createWritable exists (Safari/WebKit older versions lacked it on main thread)
        const probe = await dir.getFileHandle('.probe', { create: true });
        if (typeof probe.createWritable === 'function') {
          await dir.removeEntry('.probe').catch(() => {});
          return new OpfsReplayBackend();
        }
        await dir.removeEntry('.probe').catch(() => {});
      } catch {
        // Fall through to IndexedDB
      }
    }
    if (typeof indexedDB !== 'undefined') {
      return new IdbReplayBackend();
    }
    return new MemoryReplayBackend();
  }

  public async list(): Promise<ReplayIndexEntry[]> {
    const b = await this.backendPromise;
    return b.list();
  }

  public async saveReplay(replay: DecodedReplay): Promise<ReplayIndexEntry> {
    const bytes = await encodeReplayFile(replay);
    const id = createReplayId(replay.header.startedAtMs);
    const entry: ReplayIndexEntry = {
      id,
      fileName: formatReplayFileName(replay.header.startedAtMs, replay.header.teamSizes),
      startedAtMs: replay.header.startedAtMs,
      durationMs: replay.header.durationMs,
      result: replay.header.result,
      teamNames: [replay.header.teamNames[0], replay.header.teamNames[1]],
      teamSizes: [replay.header.teamSizes[0], replay.header.teamSizes[1]],
      spectatorMode: replay.header.spectatorMode,
      byteSize: bytes.byteLength,
    };
    const b = await this.backendPromise;
    await b.save(entry, bytes);
    return entry;
  }

  public async importReplayBytes(
    bytes: Uint8Array,
    originalFileName?: string
  ): Promise<{ entry: ReplayIndexEntry; replay: DecodedReplay }> {
    const replay = await decodeReplayFile(bytes);
    const id = createReplayId(replay.header.startedAtMs);
    const entry: ReplayIndexEntry = {
      id,
      fileName:
        originalFileName && originalFileName.endsWith(REPLAY_FILE_EXT)
          ? originalFileName
          : formatReplayFileName(replay.header.startedAtMs, replay.header.teamSizes),
      startedAtMs: replay.header.startedAtMs,
      durationMs: replay.header.durationMs,
      result: replay.header.result,
      teamNames: [replay.header.teamNames[0], replay.header.teamNames[1]],
      teamSizes: [replay.header.teamSizes[0], replay.header.teamSizes[1]],
      spectatorMode: replay.header.spectatorMode,
      byteSize: bytes.byteLength,
    };
    const b = await this.backendPromise;
    await b.save(entry, bytes);
    return { entry, replay };
  }

  public async loadReplay(id: string): Promise<DecodedReplay | null> {
    const b = await this.backendPromise;
    const bytes = await b.loadBytes(id);
    if (!bytes) return null;
    return decodeReplayFile(bytes);
  }

  public async loadRawBytes(id: string): Promise<Uint8Array | null> {
    const b = await this.backendPromise;
    return b.loadBytes(id);
  }

  public async remove(id: string): Promise<void> {
    const b = await this.backendPromise;
    await b.remove(id);
  }
}

export function triggerDownloadBytes(bytes: Uint8Array, fileName: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
