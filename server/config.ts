import 'dotenv/config';

const DEFAULT_PRIMARY_MODEL = 'gemini-4-hydrogen';
const DEFAULT_FALLBACK_MODEL = 'gemini-3.1-flash-lite';
const DEFAULT_IMAGE_MODEL = 'gemini-2.5-flash-image';

function parsePositiveInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min) return fallback;
  return Math.min(max, Math.floor(n));
}

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase();
  if (!lower) return true;
  const bare = lower.replace(/^\[|\]$/g, '');

  if (
    bare === 'localhost' ||
    bare === 'metadata' ||
    bare === '127.0.0.1' ||
    bare === '0.0.0.0' ||
    bare === '::1' ||
    bare === '::' ||
    bare === '0:0:0:0:0:0:0:1' ||
    bare === '0:0:0:0:0:0:0:0' ||
    bare.endsWith('.local') ||
    bare.endsWith('.localhost') ||
    bare.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (bare.startsWith('::ffff:')) {
    const mapped = bare.slice(7);
    if (mapped.includes('.')) {
      return isPrivateOrLocalHostname(mapped);
    }
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrLocalHostname(dotted);
    }
    return true;
  }

  // IPv6 link-local (fe80::/10) and unique-local (fc00::/7 -> fc../fd..)
  if (/^fe[89ab][0-9a-f]:/.test(bare) || /^f[cd][0-9a-f]{2}:/.test(bare) || bare.startsWith('ff')) {
    return true;
  }

  const ipv4 = bare.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b, c, d] = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
    if (a > 255 || b > 255 || c > 255 || d > 255) return true;
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a >= 224) return true; // Multicast & reserved
  }
  return false;
}

export function parseOptionalExternalUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function parseModelName(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  if (!trimmed || !/^(models\/)?[a-z][a-z0-9._-]{3,}$/i.test(trimmed)) {
    return fallback;
  }
  return trimmed;
}

export const serverConfig = {
  port: parsePositiveInt(process.env.PORT, 3000, 1, 65535),
  isProd: process.env.NODE_ENV === 'production',
  getPublicAppUrl(): string | null {
    const raw = process.env.APP_URL?.trim();
    if (!raw || raw === 'MY_APP_URL') return null;
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
      if (isPrivateOrLocalHostname(parsed.hostname)) return null;
      return parsed.origin;
    } catch {
      return null;
    }
  },
  gemini: {
    getApiKey(): string | null {
      const key = process.env.GEMINI_API_KEY?.trim();
      if (!key || key === 'MY_GEMINI_API_KEY') return null;
      return key;
    },
    primaryModel: parseModelName(process.env.GEMINI_MODEL_PRIMARY, DEFAULT_PRIMARY_MODEL),
    fallbackModel: parseModelName(process.env.GEMINI_MODEL_FALLBACK, DEFAULT_FALLBACK_MODEL),
    imageModel: parseModelName(process.env.GEMINI_IMAGE_MODEL, DEFAULT_IMAGE_MODEL),
    timeoutMs: parsePositiveInt(process.env.GEMINI_TIMEOUT_MS, 12_000, 3_000, 60_000),
    imageTimeoutMs: parsePositiveInt(process.env.GEMINI_IMAGE_TIMEOUT_MS, 35_000, 8_000, 90_000),
  },
  pollinations: {
    baseUrl: 'https://image.pollinations.ai',
    timeoutMs: parsePositiveInt(process.env.POLLINATIONS_TIMEOUT_MS, 24_000, 5_000, 60_000),
    defaultSize: 1024,
  },
  rateLimit: {
    windowMs: parsePositiveInt(process.env.RATE_LIMIT_WINDOW_MS, 60_000, 10_000, 3_600_000),
    maxApiPerWindow: parsePositiveInt(process.env.RATE_LIMIT_MAX_API, 90, 10, 1000),
    maxAiPerWindow: parsePositiveInt(process.env.RATE_LIMIT_MAX_AI, 24, 2, 300),
    maxImageGenPerWindow: parsePositiveInt(process.env.RATE_LIMIT_MAX_IMAGE_GEN, 12, 1, 120),
  },
  externalUpscaler: {
    url: parseOptionalExternalUrl(process.env.EXTERNAL_UPSCALER_URL),
    token: process.env.EXTERNAL_UPSCALER_TOKEN?.trim() || null,
    timeoutMs: parsePositiveInt(process.env.EXTERNAL_UPSCALER_TIMEOUT_MS, 45_000, 5_000, 120_000),
  },
  getAllowedOrigins(): Set<string> {
    const origins = new Set<string>([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]);
    const appOrigin = normalizeOrigin(process.env.APP_URL ?? '');
    if (appOrigin) origins.add(appOrigin);

    const extra = (process.env.ALLOWED_ORIGINS ?? '').split(',');
    for (const item of extra) {
      const parsed = normalizeOrigin(item);
      if (parsed) origins.add(parsed);
    }
    return origins;
  },
};

export function isOriginAllowed(origin: string | undefined, requestHost?: string): boolean {
  // Same-origin navigations, curl, and server-side checks omit Origin header
  if (!origin) return true;

  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;

  if (serverConfig.getAllowedOrigins().has(normalized)) {
    return true;
  }

  // Allow requests whose Origin host matches the exact incoming Host / X-Forwarded-Host header
  if (requestHost) {
    try {
      const originHost = new URL(normalized).host.toLowerCase();
      const firstHost = requestHost.split(',')[0].trim().toLowerCase();
      if (originHost === firstHost) {
        return true;
      }
    } catch {
      return false;
    }
  }

  return false;
}
