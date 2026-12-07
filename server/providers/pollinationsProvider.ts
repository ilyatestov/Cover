import type {
  FreeImageGenerationResponse,
  PhotoSizeOption,
  ProceduralStyle,
} from '../../shared/types.ts';
import { serverConfig } from '../config.ts';
import { generateTextGemini, getGeminiClient } from '../services/geminiService.ts';
import { detectVerifiedRasterMime } from '../services/tmpImageStore.ts';

const MAX_BYTES = 18 * 1024 * 1024;

const STYLE_HINTS_EN: Record<ProceduralStyle, string> = {
  atmosphere: 'atmospheric fine-art moody photography, volumetric fog, 35mm film grain',
  eclipse: 'dramatic chiaroscuro lighting, cosmic eclipse contrast, deep dark tones',
  chrome: 'sculptural liquid chrome metal reflection, studio rim lighting, sleek abstract 3d art',
  bauhaus: 'clean Swiss modernist bauhaus graphic design, crisp geometric forms, editorial poster art',
  topography: 'minimalist topographic contour art, acoustic elevation lines, monochrome gallery aesthetic',
  prism: 'optical glass prism light refraction, sharp spectral beams, dark studio photography',
  risograph: 'tactile risograph print aesthetic, organic botanical shadows, textured matte paper',
};

/**
 * Lightweight binary header dimension parser for PNG & JPEG so reported width/height reflect
 * the real raster returned by the upstream provider (Pollinations may snap requested dimensions).
 */
function sniffImageDimensions(buf: Buffer, fallback: number): { width: number; height: number } {
  try {
    // PNG IHDR at bytes 16..24
    if (
      buf.length >= 24 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      const w = buf.readUInt32BE(16);
      const h = buf.readUInt32BE(20);
      if (w >= 64 && w <= 8192 && h >= 64 && h <= 8192) return { width: w, height: h };
    }
    // JPEG SOF0/SOF2
    if (buf.length >= 16 && buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) {
          offset++;
          continue;
        }
        const marker = buf[offset + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const segLen = buf.readUInt16BE(offset + 2);
        if (segLen < 2) break;
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3
        ) {
          const h = buf.readUInt16BE(offset + 5);
          const w = buf.readUInt16BE(offset + 7);
          if (w >= 64 && w <= 8192 && h >= 64 && h <= 8192) return { width: w, height: h };
          break;
        }
        offset += 2 + segLen;
      }
    }
  } catch {
    // Fall back gracefully
  }
  return { width: fallback, height: fallback };
}

export async function buildCleanEnglishImagePrompt(
  rawPrompt: string,
  styleHint: ProceduralStyle | null | undefined
): Promise<string> {
  const ai = getGeminiClient();
  const hasCyrillic = /[а-яё]/i.test(rawPrompt);
  const styleSuffix = styleHint && STYLE_HINTS_EN[styleHint] ? `, ${STYLE_HINTS_EN[styleHint]}` : '';

  if (ai && hasCyrillic) {
    try {
      const translated = (
        await generateTextGemini({
          ai,
          prompt: `Translate and refine this album cover prompt into ONE concise vivid English image-generation prompt (max 38 words). Describe only the visual subject, setting, lighting, color palette, and texture. Do NOT include any text, letters, artist names, borders, frames, logos, or watermarks. Output plain English text only.\n\nPrompt: "${rawPrompt}"`,
          timeoutMs: 6500,
        })
      ).replace(/^["'`]+|["'`]+$/g, '');

      if (translated.length >= 6 && !/[а-яё]/i.test(translated)) {
        return `${translated}${styleSuffix}, square 1:1 album cover art, full bleed edge to edge, strictly no text, no letters, no border, no frame, no logos`;
      }
    } catch {
      // Fall through cleanly if Gemini translator is busy or unconfigured
    }
  }

  return `${rawPrompt}${styleSuffix}, artistic square 1:1 album cover illustration, full bleed edge to edge, sharp focus, strictly no text, no letters, no border, no frame, no logos`;
}

export type PollinationsResult =
  | { ok: true; data: FreeImageGenerationResponse }
  | {
      ok: false;
      status: 429 | 503;
      error: string;
      retryAfterSec: number;
      directUrl: string;
      englishPrompt: string;
    };

async function fetchPollinationsOnce(
  targetUrl: string,
  fallbackSize: number
): Promise<
  | { ok: true; dataUrl: string; mimeType: string; width: number; height: number }
  | { ok: false; status: 429 | 503; error: string; retryAfterSec: number; isRateLimit: boolean }
> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), serverConfig.pollinations.timeoutMs);
    let upstream: globalThis.Response;
    try {
      upstream = await fetch(targetUrl, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'image/jpeg,image/png,image/webp,image/*,*/*',
          'User-Agent': 'SLEEVE-Cover-Studio/1.0',
        },
      });
    } finally {
      clearTimeout(timer);
    }

    const contentType = (upstream.headers.get('content-type') || '').toLowerCase();

    if (upstream.ok && contentType.startsWith('image/') && !contentType.includes('svg')) {
      const contentLen = Number(upstream.headers.get('content-length'));
      if (Number.isFinite(contentLen) && contentLen > MAX_BYTES) {
        return {
          ok: false,
          status: 503,
          error: 'Сервис генерации вернул слишком большой файл. Попробуйте другой промпт.',
          retryAfterSec: 10,
          isRateLimit: false,
        };
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length < 1500 || buf.length > MAX_BYTES) {
        return {
          ok: false,
          status: 503,
          error: 'Сервис генерации вернул некорректное изображение. Попробуйте повторить через 10 секунд.',
          retryAfterSec: 10,
          isRateLimit: false,
        };
      }
      const verifiedMime = detectVerifiedRasterMime(buf);
      if (!verifiedMime) {
        return {
          ok: false,
          status: 503,
          error: 'Сервис генерации вернул неподдерживаемый формат файла (ожидался JPG, PNG или WEBP).',
          retryAfterSec: 10,
          isRateLimit: false,
        };
      }
      const dims = sniffImageDimensions(buf, fallbackSize);
      return {
        ok: true,
        dataUrl: `data:${verifiedMime};base64,${buf.toString('base64')}`,
        mimeType: verifiedMime,
        width: dims.width,
        height: dims.height,
      };
    }

    const bodyText = await upstream.text().catch(() => '');
    const retryHeader = Number(upstream.headers.get('retry-after'));
    const matchRetry = bodyText.match(/retry\s+after\s+(\d+)\s*s/i);
    const retryAfterSec = Math.max(
      5,
      Math.min(
        60,
        Number.isFinite(retryHeader) && retryHeader > 0
          ? retryHeader
          : Number(matchRetry?.[1]) || 25
      )
    );

    if (upstream.status === 402 || upstream.status === 429 || /FREE_LIMIT/i.test(bodyText)) {
      return {
        ok: false,
        status: 429,
        error: `Бесплатный лимит фото-генерации: 1 картинка каждые 45 сек. Повторите через ${retryAfterSec} сек или выберите режим «ИИ арт-слой» / «Мгновенный арт».`,
        retryAfterSec,
        isRateLimit: true,
      };
    }

    return {
      ok: false,
      status: 503,
      error: `Бесплатный сервер фото-генерации временно перегружен. Повторите через ${retryAfterSec} сек или переключитесь на «ИИ арт-слой» / «Мгновенный арт».`,
      retryAfterSec,
      isRateLimit: false,
    };
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      status: 503,
      error: isAbort
        ? 'Бесплатный фото-генератор отвечал слишком долго (>24 сек). Попробуйте ещё раз или используйте «Мгновенный арт».'
        : 'Не удалось связаться с бесплатным фото-генератором. Попробуйте ещё раз или используйте «Мгновенный арт».',
      retryAfterSec: 12,
      isRateLimit: false,
    };
  }
}

/**
 * Free open text-to-image proxy backed by image.pollinations.ai (no API key required).
 * Supports 768 / 1024 / 1280 px with automatic fallback to 768 px if larger size fails (non-429).
 */
export async function generateWithPollinations(params: {
  prompt: string;
  styleHint?: ProceduralStyle | null;
  seed?: number;
  size?: PhotoSizeOption;
}): Promise<PollinationsResult> {
  const requestedSize: PhotoSizeOption =
    params.size === 768 || params.size === 1024 || params.size === 1280 ? params.size : 1024;
  const seed = params.seed ?? Math.floor(Math.random() * 9_000_000) + 1;
  const englishPrompt = await buildCleanEnglishImagePrompt(params.prompt, params.styleHint);
  const encodedPrompt = encodeURIComponent(englishPrompt);

  const buildUrl = (s: number) =>
    `${serverConfig.pollinations.baseUrl}/prompt/${encodedPrompt}?width=${s}&height=${s}&seed=${seed}&nologo=true`;

  const primaryUrl = buildUrl(requestedSize);
  const first = await fetchPollinationsOnce(primaryUrl, requestedSize);

  if (first.ok) {
    return {
      ok: true,
      data: {
        dataUrl: first.dataUrl,
        mimeType: first.mimeType,
        width: first.width,
        height: first.height,
        requestedSize,
        fellBackTo768: false,
        seed,
        englishPrompt,
        provider: 'Pollinations (бесплатный)',
        hasProviderBadge: true,
      },
    };
  }

  // Automatic fallback to 768px if a larger dimension failed for non-rate-limit reasons
  if (requestedSize > 768 && !first.isRateLimit) {
    const fallbackUrl = buildUrl(768);
    const second = await fetchPollinationsOnce(fallbackUrl, 768);
    if (second.ok) {
      return {
        ok: true,
        data: {
          dataUrl: second.dataUrl,
          mimeType: second.mimeType,
          width: second.width,
          height: second.height,
          requestedSize,
          fellBackTo768: true,
          seed,
          englishPrompt,
          provider: 'Pollinations (бесплатный, fallback 768px)',
          hasProviderBadge: true,
        },
      };
    }
    return {
      ok: false,
      status: second.status,
      error: second.error,
      retryAfterSec: second.retryAfterSec,
      directUrl: fallbackUrl,
      englishPrompt,
    };
  }

  return {
    ok: false,
    status: first.status,
    error: first.error,
    retryAfterSec: first.retryAfterSec,
    directUrl: primaryUrl,
    englishPrompt,
  };
}

/**
 * Pollinations img2img fallback using model=kontext & public temporary image URLs.
 */
export async function blendWithPollinationsKontext(params: {
  imageUrls: string[];
  prompt: string;
  seed?: number;
}): Promise<
  | { ok: true; dataUrl: string; mimeType: string; width: number; height: number }
  | { ok: false; status: 429 | 503; error: string; retryAfterSec: number }
> {
  const seed = params.seed ?? Math.floor(Math.random() * 9_000_000) + 1;
  const encodedPrompt = encodeURIComponent(params.prompt);
  const encodedImage = encodeURIComponent(params.imageUrls.join(','));
  const targetUrl =
    `${serverConfig.pollinations.baseUrl}/prompt/${encodedPrompt}` +
    `?model=kontext&image=${encodedImage}&width=1024&height=1024&seed=${seed}&nologo=true`;

  const res = await fetchPollinationsOnce(targetUrl, 1024);
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      error: res.error,
      retryAfterSec: res.retryAfterSec,
    };
  }
  return res;
}
