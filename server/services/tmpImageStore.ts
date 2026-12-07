import crypto from 'node:crypto';

interface StoredTmpImage {
  buffer: Buffer;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  expiresAt: number;
}

const TTL_MS = 10 * 60 * 1000; // 10 minutes
const MAX_ENTRIES = 24;
const MAX_DECODED_BYTES = 4 * 1024 * 1024; // 4 MB cap per entry
const TOKEN_RE = /^[a-f0-9]{32}$/;

const store = new Map<string, StoredTmpImage>();

/**
 * Verifies real binary magic bytes so only genuine JPEG, PNG, or WEBP raster payloads are stored/served.
 */
export function detectVerifiedRasterMime(
  buf: Buffer
): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  if (buf.length < 16) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // WEBP: RIFF....WEBP
  if (
    buf.slice(0, 4).toString('ascii') === 'RIFF' &&
    buf.slice(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

function sweepExpired(now: number): void {
  for (const [token, entry] of store.entries()) {
    if (entry.expiresAt <= now) {
      store.delete(token);
    }
  }
}

export function saveTmpImageBase64(base64: string): {
  ok: true;
  token: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  expiresAt: number;
} | { ok: false; error: string } {
  const cleaned = base64.replace(/\s+/g, '');
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length < 32 || buf.length > MAX_DECODED_BYTES) {
    return {
      ok: false,
      error: 'Временное изображение пустое или превышает лимит 4 МБ.',
    };
  }

  const verifiedMime = detectVerifiedRasterMime(buf);
  if (!verifiedMime) {
    return {
      ok: false,
      error: 'Файл не является корректным JPG, PNG или WEBP изображением.',
    };
  }

  const now = Date.now();
  sweepExpired(now);

  // Evict oldest entry when capacity is reached
  while (store.size >= MAX_ENTRIES) {
    const oldestKey = store.keys().next().value;
    if (!oldestKey) break;
    store.delete(oldestKey);
  }

  const token = crypto.randomBytes(16).toString('hex');
  const expiresAt = now + TTL_MS;
  store.set(token, { buffer: buf, mimeType: verifiedMime, expiresAt });

  return { ok: true, token, mimeType: verifiedMime, expiresAt };
}

export function getTmpImage(token: string): StoredTmpImage | null {
  if (!TOKEN_RE.test(token)) return null;
  const entry = store.get(token);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    store.delete(token);
    return null;
  }
  return entry;
}
