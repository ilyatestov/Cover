import type {
  CoverAsset,
  CoverTextStatus,
  ReleaseMetadata,
  ReleaseProject,
} from '../types/cover';
import { DEFAULT_RELEASE_METADATA, SEED_COVERS } from '../data/seedCovers';
import { sanitizeSvgMarkup } from '../../shared/svgSanitizer';
import {
  DEFAULT_PROJECT_ID,
  createDefaultStarterProject,
  sanitizeProjectRecord,
} from './projects';

const DB_NAME = 'sleeve_cover_studio_db';
const DB_VERSION = 2;
const STORE_LEGACY_COVERS = 'covers';
const STORE_META = 'covers_meta';
const STORE_BLOBS = 'cover_blobs';

const KEY_METADATA = 'sleeve_release_metadata_v1';
const KEY_WINNER = 'sleeve_winner_cover_id_v1';
const KEY_INITIALIZED = 'sleeve_db_seeded_v1';
const KEY_PROJECTS = 'sleeve_projects_v2';
const KEY_ACTIVE_PROJECT = 'sleeve_active_project_v2';

interface StoredCoverMeta extends Omit<CoverAsset, 'src' | 'previewSrc'> {
  /** Direct relative/static asset URL for seed covers; empty when backed by `cover_blobs`. */
  staticSrc?: string;
  hasBlob: boolean;
  hasPreviewBlob?: boolean;
}

interface StoredCoverBlob {
  id: string;
  blob: Blob;
  mimeType: string;
  byteLength: number;
  previewBlob?: Blob;
  blobSig: string;
}

interface ActiveBlobEntry {
  url: string;
  blob: Blob;
  byteLength: number;
  blobSig: string;
  previewUrl?: string;
}

const activeBlobs = new Map<string, ActiveBlobEntry>();
const lastMetaSignatures = new Map<string, string>();
const lastBlobSignatures = new Map<string, string>();

function canUseObjectUrls(): boolean {
  return (
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    typeof URL.revokeObjectURL === 'function'
  );
}

/**
 * Pure synchronous data-URL to binary Blob conversion (no `fetch(data:)` CSP dependency).
 */
export function dataUrlToBlob(dataUrl: string): Blob | null {
  const match = dataUrl.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return null;
  const rawMime = match[1].toLowerCase();
  const mime = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const b64 = match[2].replace(/\s+/g, '');
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new Error('FileReader did not return string'));
      };
      reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
      reader.readAsDataURL(blob);
      return;
    }
    blob
      .arrayBuffer()
      .then((ab) => {
        const bytes = new Uint8Array(ab);
        let bin = '';
        for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        const mime = blob.type || 'image/jpeg';
        resolve(`data:${mime};base64,${btoa(bin)}`);
      })
      .catch(reject);
  });
}

function revokeCoverUrls(id: string): void {
  const existing = activeBlobs.get(id);
  if (!existing) return;
  if (canUseObjectUrls()) {
    try {
      URL.revokeObjectURL(existing.url);
      if (existing.previewUrl) URL.revokeObjectURL(existing.previewUrl);
    } catch {
      // Ignore already-revoked object URLs
    }
  }
  activeBlobs.delete(id);
}

function registerBlobUrl(id: string, record: StoredCoverBlob): { url: string; previewUrl?: string } {
  const existing = activeBlobs.get(id);
  if (existing && existing.blobSig === record.blobSig) {
    return { url: existing.url, previewUrl: existing.previewUrl };
  }
  revokeCoverUrls(id);
  if (!canUseObjectUrls()) {
    return { url: '' };
  }
  const url = URL.createObjectURL(record.blob);
  const previewUrl = record.previewBlob ? URL.createObjectURL(record.previewBlob) : undefined;
  activeBlobs.set(id, {
    url,
    blob: record.blob,
    byteLength: record.byteLength,
    blobSig: record.blobSig,
    previewUrl,
  });
  return { url, previewUrl };
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Preserve legacy `covers` store if present so we can migrate records losslessly after open
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function blobSignature(item: CoverAsset): string {
  const active = activeBlobs.get(item.id);
  if (active && item.src === active.url) {
    return active.blobSig;
  }
  const src = item.src ?? '';
  const prev = item.previewSrc ?? '';
  return `${src.length}:${src.slice(0, 40)}:${src.slice(-24)}|${prev.length}:${prev.slice(0, 24)}`;
}

function metaSignature(item: CoverAsset): string {
  return [
    item.name,
    item.source,
    item.mimeType,
    item.fileSizeBytes ?? 0,
    item.prompt ?? '',
    item.coverText,
    item.textFree ? '1' : '0',
    item.textStatus ?? '',
    item.ocrRawText ?? '',
    item.letterSpacingPx ?? 0,
    item.metrics?.width ?? 0,
    item.metrics?.height ?? 0,
    item.metrics?.qrDetected ? '1' : '0',
    item.metrics?.hasAlpha ? '1' : '0',
    item.metrics?.colorSpace ?? '',
    item.metrics?.colorProfileName ?? '',
    item.metrics?.colorSpaceVerified ? '1' : '0',
    item.metrics?.isWideGamut ? '1' : '0',
    item.attestation.ownsRights ? '1' : '0',
    item.attestation.noPlagiarism ? '1' : '0',
    item.attestation.personConsent ? '1' : '0',
    item.aiAudit?.checkedAt ?? 0,
    item.upscaledFrom?.targetWidth ?? 0,
    item.upscaledFrom?.method ?? '',
    item.resolutionInfo?.nativeWidth ?? 0,
    item.resolutionInfo?.workingWidth ?? 0,
    item.resolutionInfo?.upscaleFactor ?? 1,
    item.sourceSize ?? 0,
    item.parentIds?.join(',') ?? '',
    item.seed ?? '',
    item.note ?? '',
    item.projectId ?? '',
    item.isFavorite ? '1' : '0',
    item.isReference ? '1' : '0',
    item.referenceTags?.join(',') ?? '',
    item.generationRecord?.createdAt ?? 0,
    item.generationRecord?.conceptStyleId ?? '',
    item.generationRecord?.variationModeId ?? '',
  ].join('|');
}

function toMetaRecord(item: CoverAsset, hasBlob: boolean, hasPreviewBlob: boolean): StoredCoverMeta {
  const { src, previewSrc: _preview, ...rest } = item;
  return {
    ...rest,
    ...(hasBlob ? {} : { staticSrc: src }),
    hasBlob,
    hasPreviewBlob,
  };
}

async function resolveBlobFromSrc(src: string, fallbackMime: string): Promise<Blob | null> {
  if (src.startsWith('data:image/')) {
    return dataUrlToBlob(src);
  }
  if (src.startsWith('blob:')) {
    try {
      const res = await fetch(src);
      if (!res.ok) return null;
      const b = await res.blob();
      return b.type ? b : new Blob([b], { type: fallbackMime || 'image/jpeg' });
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Lossless one-time migration from DB v1 (`covers` inline base64 store) into
 * DB v2 (`covers_meta` + `cover_blobs`). Legacy store is cleared ONLY after the v2
 * write transaction commits cleanly.
 */
async function migrateLegacyV1StoreIfNeeded(db: IDBDatabase): Promise<void> {
  if (!db.objectStoreNames.contains(STORE_LEGACY_COVERS)) return;

  const legacyItems = await new Promise<CoverAsset[]>((resolve, reject) => {
    const tx = db.transaction(STORE_LEGACY_COVERS, 'readonly');
    const req = tx.objectStore(STORE_LEGACY_COVERS).getAll();
    req.onsuccess = () => resolve((req.result as CoverAsset[]) ?? []);
    req.onerror = () => reject(req.error);
  });

  if (legacyItems.length === 0) return;

  const metaRecords: StoredCoverMeta[] = [];
  const blobRecords: StoredCoverBlob[] = [];

  for (const item of legacyItems) {
    if (!item || typeof item.id !== 'string' || typeof item.src !== 'string') continue;
    const blob = item.src.startsWith('data:image/') ? dataUrlToBlob(item.src) : null;
    if (blob) {
      const bSig = blobSignature(item);
      blobRecords.push({
        id: item.id,
        blob,
        mimeType: blob.type || item.mimeType || 'image/jpeg',
        byteLength: blob.size,
        blobSig: bSig,
      });
      metaRecords.push(
        toMetaRecord(
          { ...item, fileSizeBytes: item.fileSizeBytes ?? blob.size },
          true,
          false
        )
      );
    } else {
      metaRecords.push(toMetaRecord(item, false, false));
    }
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_META, STORE_BLOBS], 'readwrite');
    const mStore = tx.objectStore(STORE_META);
    const bStore = tx.objectStore(STORE_BLOBS);
    for (const m of metaRecords) mStore.put(m);
    for (const b of blobRecords) bStore.put(b);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('Migration aborted'));
  });

  // Safe to clear legacy store strictly after v2 write committed
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_LEGACY_COVERS, 'readwrite');
      tx.objectStore(STORE_LEGACY_COVERS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadSavedCovers(): Promise<CoverAsset[]> {
  try {
    const db = await openDb();
    await migrateLegacyV1StoreIfNeeded(db);

    const [metas, blobs] = await Promise.all([
      new Promise<StoredCoverMeta[]>((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const req = tx.objectStore(STORE_META).getAll();
        req.onsuccess = () => resolve((req.result as StoredCoverMeta[]) ?? []);
        req.onerror = () => reject(req.error);
      }),
      new Promise<StoredCoverBlob[]>((resolve, reject) => {
        const tx = db.transaction(STORE_BLOBS, 'readonly');
        const req = tx.objectStore(STORE_BLOBS).getAll();
        req.onsuccess = () => resolve((req.result as StoredCoverBlob[]) ?? []);
        req.onerror = () => reject(req.error);
      }),
    ]);
    db.close();

    const blobMap = new Map<string, StoredCoverBlob>();
    for (const b of blobs) blobMap.set(b.id, b);

    const hydrated: CoverAsset[] = [];
    const hydratedIds = new Set<string>();

    for (const meta of metas) {
      const { staticSrc, hasBlob, hasPreviewBlob: _hp, ...rest } = meta;
      if (hasBlob) {
        const rec = blobMap.get(meta.id);
        if (!rec) continue;
        const urls = registerBlobUrl(meta.id, rec);
        const src = urls.url || (await blobToDataUrl(rec.blob));
        const asset: CoverAsset = {
          ...rest,
          src,
          ...(urls.previewUrl ? { previewSrc: urls.previewUrl } : {}),
          fileSizeBytes: rest.fileSizeBytes ?? rec.byteLength,
        };
        hydrated.push(asset);
        hydratedIds.add(asset.id);
        lastMetaSignatures.set(asset.id, metaSignature(asset));
        lastBlobSignatures.set(asset.id, rec.blobSig);
      } else if (staticSrc) {
        const asset: CoverAsset = {
          ...rest,
          src: staticSrc,
        };
        hydrated.push(asset);
        hydratedIds.add(asset.id);
        lastMetaSignatures.set(asset.id, metaSignature(asset));
        lastBlobSignatures.set(asset.id, blobSignature(asset));
      }
    }

    // Revoke any stale object URLs not present in DB
    for (const id of Array.from(activeBlobs.keys())) {
      if (!hydratedIds.has(id)) revokeCoverUrls(id);
    }

    const wasSeeded = localStorage.getItem(KEY_INITIALIZED) === '1';
    if (hydrated.length === 0 && !wasSeeded) {
      await persistCovers(SEED_COVERS);
      localStorage.setItem(KEY_INITIALIZED, '1');
      return SEED_COVERS;
    }
    return hydrated.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return SEED_COVERS;
  }
}

export interface PersistResult {
  ok: boolean;
  quotaExceeded: boolean;
  errorMessage?: string;
}

export async function persistCovers(covers: CoverAsset[]): Promise<PersistResult> {
  try {
    const db = await openDb();
    const nextIds = new Set(covers.map((c) => c.id));
    const metaToWrite: StoredCoverMeta[] = [];
    const blobsToWrite: StoredCoverBlob[] = [];
    const blobsToDelete: string[] = [];

    const nextMetaSigs = new Map<string, string>();
    const nextBlobSigs = new Map<string, string>();

    for (const item of covers) {
      const mSig = metaSignature(item);
      const bSig = blobSignature(item);
      nextMetaSigs.set(item.id, mSig);
      nextBlobSigs.set(item.id, bSig);

      const active = activeBlobs.get(item.id);
      const isBlobBackedSrc = item.src.startsWith('data:image/') || item.src.startsWith('blob:');
      const blobDirty = lastBlobSignatures.get(item.id) !== bSig;
      const metaDirty = lastMetaSignatures.get(item.id) !== mSig;

      if (blobDirty) {
        if (isBlobBackedSrc) {
          // Avoid re-decoding when item.src is already the active object URL for the same blob
          if (active && item.src === active.url) {
            blobsToWrite.push({
              id: item.id,
              blob: active.blob,
              mimeType: active.blob.type || item.mimeType || 'image/jpeg',
              byteLength: active.byteLength,
              blobSig: bSig,
            });
          } else {
            const blob = await resolveBlobFromSrc(item.src, item.mimeType);
            if (blob) {
              const previewBlob = item.previewSrc
                ? await resolveBlobFromSrc(item.previewSrc, 'image/jpeg')
                : null;
              const record: StoredCoverBlob = {
                id: item.id,
                blob,
                mimeType: blob.type || item.mimeType || 'image/jpeg',
                byteLength: blob.size,
                ...(previewBlob ? { previewBlob } : {}),
                blobSig: bSig,
              };
              blobsToWrite.push(record);
              // Keep activeBlobs in sync so revoke logic & byte estimates remain accurate
              if (active && item.src !== active.url) {
                revokeCoverUrls(item.id);
              }
            }
          }
        } else {
          // Switched to static path — clean up any old blob record
          blobsToDelete.push(item.id);
          revokeCoverUrls(item.id);
        }
      }

      if (metaDirty || blobDirty) {
        const hasBlob = isBlobBackedSrc;
        const hasPreviewBlob = Boolean(
          item.previewSrc &&
            (item.previewSrc.startsWith('data:image/') || item.previewSrc.startsWith('blob:'))
        );
        metaToWrite.push(toMetaRecord(item, hasBlob, hasPreviewBlob));
      }
    }

    const idsToDelete: string[] = [];
    for (const oldId of lastMetaSignatures.keys()) {
      if (!nextIds.has(oldId)) idsToDelete.push(oldId);
    }

    // Reconcile orphaned keys on first sync of a session
    if (lastMetaSignatures.size === 0) {
      const existingKeys = await new Promise<IDBValidKey[]>((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const req = tx.objectStore(STORE_META).getAllKeys();
        req.onsuccess = () => resolve(req.result ?? []);
        req.onerror = () => reject(req.error);
      });
      for (const k of existingKeys) {
        const strKey = String(k);
        if (!nextIds.has(strKey) && !idsToDelete.includes(strKey)) {
          idsToDelete.push(strKey);
        }
      }
    }

    if (
      metaToWrite.length > 0 ||
      blobsToWrite.length > 0 ||
      idsToDelete.length > 0 ||
      blobsToDelete.length > 0
    ) {
      await new Promise<void>((resolve, reject) => {
        const stores =
          blobsToWrite.length > 0 || idsToDelete.length > 0 || blobsToDelete.length > 0
            ? [STORE_META, STORE_BLOBS]
            : [STORE_META];
        const tx = db.transaction(stores, 'readwrite');
        const mStore = tx.objectStore(STORE_META);
        const bStore = stores.includes(STORE_BLOBS) ? tx.objectStore(STORE_BLOBS) : null;

        for (const id of idsToDelete) {
          mStore.delete(id);
          bStore?.delete(id);
        }
        for (const id of blobsToDelete) {
          bStore?.delete(id);
        }
        for (const m of metaToWrite) {
          mStore.put(m);
        }
        if (bStore) {
          for (const b of blobsToWrite) {
            bStore.put(b);
          }
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('Transaction aborted'));
      });
    }

    db.close();

    // Revoke object URLs for deleted covers
    for (const id of idsToDelete) {
      revokeCoverUrls(id);
    }

    lastMetaSignatures.clear();
    for (const [k, v] of nextMetaSigs) lastMetaSignatures.set(k, v);
    lastBlobSignatures.clear();
    for (const [k, v] of nextBlobSigs) lastBlobSignatures.set(k, v);

    localStorage.setItem(KEY_INITIALIZED, '1');
    return { ok: true, quotaExceeded: false };
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    const msg = err instanceof Error ? err.message : '';
    const quotaExceeded = /QuotaExceeded|NS_ERROR_DOM_QUOTA_REACHED|quota/i.test(`${name} ${msg}`);
    return {
      ok: false,
      quotaExceeded,
      errorMessage: quotaExceeded
        ? 'Недостаточно места в IndexedDB браузера. Удалите лишние 3000×3000 копии или сохраните JSON-бэкап.'
        : 'Не удалось сохранить библиотеку в IndexedDB.',
    };
  }
}

export async function resetDemoLibrary(): Promise<CoverAsset[]> {
  for (const id of Array.from(activeBlobs.keys())) {
    revokeCoverUrls(id);
  }
  await persistCovers(SEED_COVERS);
  return SEED_COVERS;
}

export function loadMetadata(): ReleaseMetadata {
  try {
    const raw = localStorage.getItem(KEY_METADATA);
    if (!raw) return DEFAULT_RELEASE_METADATA;
    const parsed = JSON.parse(raw) as Partial<ReleaseMetadata>;
    return {
      mainArtists:
        typeof parsed.mainArtists === 'string'
          ? parsed.mainArtists
          : DEFAULT_RELEASE_METADATA.mainArtists,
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
      profileId:
        parsed.profileId === 'standard' ||
        parsed.profileId === 'apple-music' ||
        parsed.profileId === 'spotify' ||
        parsed.profileId === 'yandex-vk'
          ? parsed.profileId
          : 'standard',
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

export interface StorageUsageInfo {
  libraryBytes: number;
  originUsageBytes: number | null;
  originQuotaBytes: number | null;
  percentUsed: number | null;
}

/**
 * Estimates real byte footprint of saved covers (binary Blob sizes + inline data URLs + metadata).
 */
export function estimateLibraryBytes(covers: readonly CoverAsset[]): number {
  let total = 0;
  for (const c of covers) {
    const active = activeBlobs.get(c.id);
    const imgBytes = active
      ? active.byteLength
      : c.src?.startsWith('data:image/')
      ? Math.round((c.src.length * 3) / 4)
      : c.fileSizeBytes ?? (c.src?.length ?? 0);
    total += imgBytes + (c.prompt?.length ?? 0) + (c.coverText?.length ?? 0) + 600;
    if (c.recipe?.generatedImageUrl?.startsWith('data:image/')) {
      total += Math.round((c.recipe.generatedImageUrl.length * 3) / 4);
    }
    if (c.hybridConfig?.maskDataUrl?.startsWith('data:image/')) {
      total += Math.round((c.hybridConfig.maskDataUrl.length * 3) / 4);
    }
  }
  return total;
}

export async function getStorageUsageInfo(
  covers: readonly CoverAsset[]
): Promise<StorageUsageInfo> {
  const libraryBytes = estimateLibraryBytes(covers);
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      const usage = typeof est.usage === 'number' ? est.usage : null;
      const quota = typeof est.quota === 'number' && est.quota > 0 ? est.quota : null;
      const percentUsed =
        usage !== null && quota !== null
          ? Math.min(100, Math.round((usage / quota) * 1000) / 10)
          : null;
      return { libraryBytes, originUsageBytes: usage, originQuotaBytes: quota, percentUsed };
    }
  } catch {
    // Fallback to library-only byte estimate
  }
  return { libraryBytes, originUsageBytes: null, originQuotaBytes: null, percentUsed: null };
}

export interface LibraryBackupPayload {
  version: 1 | 2;
  exportedAt: string;
  metadata: ReleaseMetadata;
  winnerId: string | null;
  covers: CoverAsset[];
  projects?: ReleaseProject[];
  activeProjectId?: string;
}

const SAFE_BACKUP_SRC_RE =
  /^(?:data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+|\/[A-Za-z0-9._/-]+\.(?:jpg|jpeg|png|webp))$/i;

/**
 * Synchronous backup serializer (for inline data:/static URLs and unit tests).
 */
export function serializeLibraryBackup(
  covers: readonly CoverAsset[],
  metadata: ReleaseMetadata,
  winnerId: string | null,
  projects?: readonly ReleaseProject[],
  activeProjectId?: string
): string {
  const payload: LibraryBackupPayload = {
    version: projects && projects.length > 0 ? 2 : 1,
    exportedAt: new Date().toISOString(),
    metadata,
    winnerId,
    covers: [...covers],
    ...(projects && projects.length > 0 ? { projects: [...projects] } : {}),
    ...(activeProjectId ? { activeProjectId } : {}),
  };
  return JSON.stringify(payload);
}

/**
 * Portable async backup serializer: converts transient `blob:` object URLs
 * back into self-contained `data:image/...;base64,...` strings and omits preview URLs.
 */
export async function serializeLibraryBackupAsync(
  covers: readonly CoverAsset[],
  metadata: ReleaseMetadata,
  winnerId: string | null,
  projects?: readonly ReleaseProject[],
  activeProjectId?: string
): Promise<string> {
  const portableCovers: CoverAsset[] = [];
  for (const c of covers) {
    const { previewSrc: _dropPreview, ...rest } = c;
    let portableSrc = c.src;
    if (c.src.startsWith('blob:')) {
      const active = activeBlobs.get(c.id);
      if (active) {
        portableSrc = await blobToDataUrl(active.blob);
      } else {
        const fetched = await resolveBlobFromSrc(c.src, c.mimeType);
        if (fetched) portableSrc = await blobToDataUrl(fetched);
      }
    }
    portableCovers.push({ ...rest, src: portableSrc });
  }
  return serializeLibraryBackup(portableCovers, metadata, winnerId, projects, activeProjectId);
}

function sanitizeRecipeSvg<T extends { svgOverlay?: string | null }>(
  recipe: T | undefined
): T | undefined {
  if (!recipe || typeof recipe !== 'object') return recipe;
  if (typeof recipe.svgOverlay !== 'string' || !recipe.svgOverlay.trim()) return recipe;
  const cleaned = sanitizeSvgMarkup(recipe.svgOverlay);
  return {
    ...recipe,
    svgOverlay: cleaned ?? null,
  } as T;
}

function sanitizeBackupMetadata(raw: unknown): ReleaseMetadata | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Partial<ReleaseMetadata>;
  return {
    mainArtists: typeof m.mainArtists === 'string' ? m.mainArtists.slice(0, 200) : '',
    featuredArtists: typeof m.featuredArtists === 'string' ? m.featuredArtists.slice(0, 200) : '',
    featPrefix:
      m.featPrefix === 'Feat' ||
      m.featPrefix === 'feat' ||
      m.featPrefix === 'feat.' ||
      m.featPrefix === 'ft'
        ? m.featPrefix
        : 'feat.',
    releaseTitle: typeof m.releaseTitle === 'string' ? m.releaseTitle.slice(0, 200) : '',
    profileId:
      m.profileId === 'standard' ||
      m.profileId === 'apple-music' ||
      m.profileId === 'spotify' ||
      m.profileId === 'yandex-vk'
        ? m.profileId
        : 'standard',
  };
}

export function parseLibraryBackup(raw: string):
  | {
      ok: true;
      covers: CoverAsset[];
      metadata?: ReleaseMetadata;
      winnerId?: string | null;
      projects?: ReleaseProject[];
      activeProjectId?: string;
    }
  | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(raw) as Partial<LibraryBackupPayload>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.covers)) {
      return { ok: false, error: 'Файл бэкапа повреждён: отсутствует массив covers.' };
    }
    const safeCovers: CoverAsset[] = [];
    for (const item of parsed.covers.slice(0, 60)) {
      if (!item || typeof item !== 'object') continue;
      const c = item as Partial<CoverAsset>;
      if (typeof c.id !== 'string' || !c.id.trim() || typeof c.name !== 'string') continue;
      if (typeof c.src !== 'string' || !SAFE_BACKUP_SRC_RE.test(c.src.trim())) continue;
      const parents = Array.isArray(c.parentIds)
        ? c.parentIds.filter((p): p is string => typeof p === 'string')
        : Array.isArray(c.parents)
        ? c.parents.filter((p): p is string => typeof p === 'string')
        : undefined;
      const safeCoverText = typeof c.coverText === 'string' ? c.coverText.slice(0, 400) : '';
      const resolvedTextStatus: CoverTextStatus =
        c.textStatus === 'unknown' || c.textStatus === 'has-text' || c.textStatus === 'no-text'
          ? c.textStatus
          : typeof c.textFree === 'boolean'
          ? c.textFree
            ? 'no-text'
            : safeCoverText.trim().length > 0
            ? 'has-text'
            : 'unknown'
          : safeCoverText.trim().length > 0
          ? 'has-text'
          : 'unknown';
      const safeTextFree = resolvedTextStatus === 'no-text';

      safeCovers.push({
        id: c.id.slice(0, 120),
        name: c.name.slice(0, 160),
        src: c.src.trim(),
        source:
          c.source === 'seed' ||
          c.source === 'upload' ||
          c.source === 'generated' ||
          c.source === 'hybrid'
            ? c.source
            : 'upload',
        createdAt: typeof c.createdAt === 'number' ? c.createdAt : Date.now(),
        mimeType:
          c.mimeType === 'image/png' || c.mimeType === 'image/webp'
            ? c.mimeType
            : 'image/jpeg',
        fileSizeBytes: typeof c.fileSizeBytes === 'number' ? c.fileSizeBytes : null,
        prompt: typeof c.prompt === 'string' ? c.prompt.slice(0, 1200) : undefined,
        coverText: safeCoverText,
        textFree: safeTextFree,
        textStatus: resolvedTextStatus,
        ocrRawText: typeof c.ocrRawText === 'string' ? c.ocrRawText.slice(0, 800) : undefined,
        letterSpacingPx: typeof c.letterSpacingPx === 'number' ? c.letterSpacingPx : 0,
        metrics: c.metrics ?? null,
        attestation: {
          ownsRights: Boolean(c.attestation?.ownsRights),
          noPlagiarism: Boolean(c.attestation?.noPlagiarism),
          personConsent: Boolean(c.attestation?.personConsent),
        },
        aiAudit: c.aiAudit ?? null,
        upscaledFrom: c.upscaledFrom ?? null,
        resolutionInfo: c.resolutionInfo ?? undefined,
        sourceSize: typeof c.sourceSize === 'number' ? c.sourceSize : undefined,
        parentIds: parents,
        parents,
        seed: typeof c.seed === 'number' ? c.seed : undefined,
        generationMode: c.generationMode,
        recipe: sanitizeRecipeSvg(c.recipe),
        hybridConfig: c.hybridConfig,
        recipeSnapshot: sanitizeRecipeSvg(c.recipeSnapshot),
        hybridSnapshot: c.hybridSnapshot,
        note: typeof c.note === 'string' ? c.note.slice(0, 400) : undefined,
        projectId: typeof c.projectId === 'string' && c.projectId.trim() ? c.projectId.slice(0, 120) : undefined,
        isFavorite: typeof c.isFavorite === 'boolean' ? c.isFavorite : undefined,
        isReference: typeof c.isReference === 'boolean' ? c.isReference : undefined,
        referenceTags: Array.isArray(c.referenceTags)
          ? c.referenceTags.filter((t): t is string => typeof t === 'string').slice(0, 12)
          : undefined,
        generationRecord:
          c.generationRecord && typeof c.generationRecord === 'object'
            ? c.generationRecord
            : undefined,
      });
    }

    if (safeCovers.length === 0) {
      return { ok: false, error: 'В файле бэкапа не найдено ни одной корректной обложки.' };
    }

    const safeProjects: ReleaseProject[] = [];
    if (Array.isArray(parsed.projects)) {
      for (const rawProj of parsed.projects.slice(0, 40)) {
        const sanitized = sanitizeProjectRecord(rawProj);
        if (sanitized) {
          sanitized.generationHistory = sanitized.generationHistory.map((h) => ({
            ...h,
            recipe: sanitizeRecipeSvg(h.recipe) ?? h.recipe,
          }));
          safeProjects.push(sanitized);
        }
      }
    }

    return {
      ok: true,
      covers: safeCovers,
      metadata: sanitizeBackupMetadata(parsed.metadata),
      winnerId: typeof parsed.winnerId === 'string' ? parsed.winnerId.slice(0, 120) : null,
      ...(safeProjects.length > 0 ? { projects: safeProjects } : {}),
      ...(typeof parsed.activeProjectId === 'string'
        ? { activeProjectId: parsed.activeProjectId.slice(0, 120) }
        : {}),
    };
  } catch {
    return { ok: false, error: 'Не удалось разобрать JSON-файл бэкапа.' };
  }
}

function compactProjectsForStorage(
  projects: readonly ReleaseProject[],
  stripThumbs = false
): ReleaseProject[] {
  return projects.map((p) => ({
    ...p,
    generationHistory: p.generationHistory.slice(0, 30).map((entry, idx) => ({
      ...entry,
      thumbUrl: stripThumbs || idx >= 12 ? undefined : entry.thumbUrl,
      recipe: {
        ...entry.recipe,
        // Never duplicate multi-MB raster data URLs inside localStorage history
        generatedImageUrl:
          entry.recipe.generatedImageUrl && entry.recipe.generatedImageUrl.length < 4000
            ? entry.recipe.generatedImageUrl
            : null,
      },
    })),
    hybridRecipes: p.hybridRecipes.slice(0, 20).map((h) => ({
      ...h,
      config: {
        ...h.config,
        maskDataUrl: null,
      },
    })),
  }));
}

export function loadProjects(): ReleaseProject[] {
  try {
    const raw = localStorage.getItem(KEY_PROJECTS);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed
          .map((item) => sanitizeProjectRecord(item))
          .filter((x): x is ReleaseProject => x !== null);
        if (valid.length > 0) return valid;
      }
    }
  } catch {
    // Fall back to starter migration
  }
  const starter = createDefaultStarterProject(loadMetadata(), loadWinnerId());
  return [starter];
}

export function saveProjects(projects: readonly ReleaseProject[]): void {
  if (projects.length === 0) return;
  try {
    localStorage.setItem(KEY_PROJECTS, JSON.stringify(compactProjectsForStorage(projects, false)));
  } catch {
    try {
      // Fallback: strip history thumbs to guarantee project metadata/settings always persist
      localStorage.setItem(KEY_PROJECTS, JSON.stringify(compactProjectsForStorage(projects, true)));
    } catch {
      // Ignore quota failure
    }
  }
}

export function loadActiveProjectId(projects: readonly ReleaseProject[]): string {
  try {
    const saved = localStorage.getItem(KEY_ACTIVE_PROJECT);
    if (saved && projects.some((p) => p.id === saved)) return saved;
  } catch {
    // Ignore storage error
  }
  return projects[0]?.id ?? DEFAULT_PROJECT_ID;
}

export function saveActiveProjectId(id: string): void {
  try {
    localStorage.setItem(KEY_ACTIVE_PROJECT, id);
  } catch {
    // Ignore storage error
  }
}

const KEY_THEME = 'sleeve_theme_v1';
export type StudioTheme = 'light' | 'dark';

export function loadThemePreference(): StudioTheme {
  try {
    const saved = localStorage.getItem(KEY_THEME);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage error
  }
  return 'light';
}

export function saveThemePreference(theme: StudioTheme): void {
  try {
    localStorage.setItem(KEY_THEME, theme);
  } catch {
    // Ignore storage error
  }
}
