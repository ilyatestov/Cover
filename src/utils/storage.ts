import type { CoverAsset, ReleaseMetadata } from '../types/cover';
import { DEFAULT_RELEASE_METADATA, SEED_COVERS } from '../data/seedCovers';

const DB_NAME = 'sleeve_cover_studio_db';
const DB_VERSION = 1;
const STORE_COVERS = 'covers';

const KEY_METADATA = 'sleeve_release_metadata_v1';
const KEY_WINNER = 'sleeve_winner_cover_id_v1';
const KEY_INITIALIZED = 'sleeve_db_seeded_v1';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_COVERS)) {
        db.createObjectStore(STORE_COVERS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadSavedCovers(): Promise<CoverAsset[]> {
  try {
    const db = await openDb();
    const covers = await new Promise<CoverAsset[]>((resolve, reject) => {
      const tx = db.transaction(STORE_COVERS, 'readonly');
      const store = tx.objectStore(STORE_COVERS);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as CoverAsset[]) ?? []);
      req.onerror = () => reject(req.error);
    });
    db.close();

    const wasSeeded = localStorage.getItem(KEY_INITIALIZED) === '1';
    if (covers.length === 0 && !wasSeeded) {
      await persistCovers(SEED_COVERS);
      localStorage.setItem(KEY_INITIALIZED, '1');
      return SEED_COVERS;
    }
    return covers.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return SEED_COVERS;
  }
}

export async function persistCovers(covers: CoverAsset[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_COVERS, 'readwrite');
      const store = tx.objectStore(STORE_COVERS);
      store.clear();
      for (const item of covers) {
        store.put(item);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    db.close();
    localStorage.setItem(KEY_INITIALIZED, '1');
  } catch {
    // Graceful degradation if storage quota is exceeded
  }
}

export async function resetDemoLibrary(): Promise<CoverAsset[]> {
  await persistCovers(SEED_COVERS);
  return SEED_COVERS;
}

export function loadMetadata(): ReleaseMetadata {
  try {
    const raw = localStorage.getItem(KEY_METADATA);
    if (!raw) return DEFAULT_RELEASE_METADATA;
    const parsed = JSON.parse(raw) as Partial<ReleaseMetadata>;
    return {
      mainArtists: typeof parsed.mainArtists === 'string' ? parsed.mainArtists : DEFAULT_RELEASE_METADATA.mainArtists,
      featuredArtists: typeof parsed.featuredArtists === 'string' ? parsed.featuredArtists : '',
      featPrefix:
        parsed.featPrefix === 'Feat' ||
        parsed.featPrefix === 'feat' ||
        parsed.featPrefix === 'feat.' ||
        parsed.featPrefix === 'ft'
          ? parsed.featPrefix
          : 'feat.',
      releaseTitle:
        typeof parsed.releaseTitle === 'string'
          ? parsed.releaseTitle
          : DEFAULT_RELEASE_METADATA.releaseTitle,
    };
  } catch {
    return DEFAULT_RELEASE_METADATA;
  }
}

export function saveMetadata(meta: ReleaseMetadata): void {
  try {
    localStorage.setItem(KEY_METADATA, JSON.stringify(meta));
  } catch {
    // Ignore storage error
  }
}

export function loadWinnerId(): string | null {
  try {
    return localStorage.getItem(KEY_WINNER);
  } catch {
    return null;
  }
}

export function saveWinnerId(id: string | null): void {
  try {
    if (id) localStorage.setItem(KEY_WINNER, id);
    else localStorage.removeItem(KEY_WINNER);
  } catch {
    // Ignore storage error
  }
}
