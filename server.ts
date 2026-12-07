import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const FREE_MODEL_PRIMARY = 'gemini-4-hydrogen';
const FREE_MODEL_FALLBACK = 'gemini-3.1-flash-lite';
const ALLOWED_MIMES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function mapGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (/403|PERMISSION_DENIED|API_KEY_INVALID|API key not valid/i.test(raw)) {
    return {
      status: 403,
      message:
        'Ключ Gemini API не настроен или отклонён. Проверьте GEMINI_API_KEY в Settings > Secrets. Локальные инструменты генерации, гибридов и проверки правил работают без ключа.',
    };
  }
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(raw)) {
    return {
      status: 429,
      message:
        'Превышен лимит бесплатных запросов Gemini API. Подождите минуту или используйте локальный режим без лимитов.',
    };
  }
  if (/503|UNAVAILABLE|high demand|overloaded|TIMEOUT/i.test(raw)) {
    return {
      status: 503,
      message:
        'Бесплатная ИИ-модель временно перегружена. Повторите запрос через несколько секунд — локальный генератор, гибрид и проверка правил работают мгновенно.',
    };
  }
  if (/404|NOT_FOUND/i.test(raw)) {
    return {
      status: 404,
      message: `Модель ${FREE_MODEL_PRIMARY} временно недоступна.`,
    };
  }
  return {
    status: 500,
    message: 'Не удалось выполнить ИИ-запрос. Попробуйте повторить позже.',
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`TIMEOUT after ${ms}ms`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Calls free-tier Gemini with automatic failover between gemini-4-hydrogen and
 * gemini-3.1-flash-lite plus strict timeouts so requests never hang indefinitely.
 */
async function callFreeGemini(
  ai: GoogleGenAI,
  buildParams: (model: string, thinkingLevel: ThinkingLevel) => Parameters<GoogleGenAI['models']['generateContent']>[0],
  timeoutMs = 11000
) {
  const attempts: Array<{ model: string; level: ThinkingLevel }> = [
    { model: FREE_MODEL_PRIMARY, level: ThinkingLevel.LOW },
    { model: FREE_MODEL_FALLBACK, level: ThinkingLevel.MINIMAL },
  ];
  let lastErr: unknown;
  for (let i = 0; i < attempts.length; i++) {
    const { model, level } = attempts[i];
    try {
      return await withTimeout(ai.models.generateContent(buildParams(model, level)), timeoutMs);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback = /503|429|404|UNAVAILABLE|high demand|overloaded|TIMEOUT|ETIMEDOUT|ECONNRESET/i.test(msg);
      if (!canFallback || i === attempts.length - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
  }
  throw lastErr;
}

function parseJsonSafe<T>(text: string | undefined): T {
  if (!text) throw new Error('Пустой ответ модели.');
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  return JSON.parse(cleaned) as T;
}

function sanitizeImagePart(base64: unknown, mimeType: unknown) {
  if (typeof base64 !== 'string' || base64.length < 32) {
    return null;
  }
  const normalizedMime =
    typeof mimeType === 'string' && ALLOWED_MIMES.has(mimeType.toLowerCase())
      ? mimeType.toLowerCase() === 'image/jpg'
        ? 'image/jpeg'
        : mimeType.toLowerCase()
      : 'image/jpeg';
  return {
    inlineData: {
      mimeType: normalizedMime,
      data: base64,
    },
  };
}

const app = express();
app.use(express.json({ limit: '25mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    model: FREE_MODEL_PRIMARY,
    fallbackModel: FREE_MODEL_FALLBACK,
    aiConfigured: Boolean(getGeminiClient()),
  });
});

const STYLE_HINTS_EN: Record<string, string> = {
  atmosphere: 'atmospheric fine-art moody photography, volumetric fog, 35mm film grain',
  eclipse: 'dramatic chiaroscuro lighting, cosmic eclipse contrast, deep dark tones',
  chrome: 'sculptural liquid chrome metal reflection, studio rim lighting, sleek abstract 3d art',
  bauhaus: 'clean Swiss modernist bauhaus graphic design, crisp geometric forms, editorial poster art',
  topography: 'minimalist topographic contour art, acoustic elevation lines, monochrome gallery aesthetic',
  prism: 'optical glass prism light refraction, sharp spectral beams, dark studio photography',
  risograph: 'tactile risograph print aesthetic, organic botanical shadows, textured matte paper',
};

async function buildCleanEnglishImagePrompt(
  rawPrompt: string,
  styleHint: string | null
): Promise<string> {
  const ai = getGeminiClient();
  const hasCyrillic = /[а-яё]/i.test(rawPrompt);
  const styleSuffix = styleHint && STYLE_HINTS_EN[styleHint] ? `, ${STYLE_HINTS_EN[styleHint]}` : '';

  if (ai && hasCyrillic) {
    try {
      const resp = await callFreeGemini(
        ai,
        (model, level) => ({
          model,
          contents: `Translate and refine this album cover prompt into ONE concise vivid English image-generation prompt (max 38 words). Describe only the visual subject, setting, lighting, color palette, and texture. Do NOT include any text, letters, artist names, borders, frames, logos, or watermarks. Output plain English text only.\n\nPrompt: "${rawPrompt}"`,
          config: { thinkingConfig: { thinkingLevel: level } },
        }),
        6500
      );
      const translated = (resp.text ?? '').replace(/^["'`]+|["'`]+$/g, '').trim();
      if (translated.length >= 6 && !/[а-яё]/i.test(translated)) {
        return `${translated}${styleSuffix}, square 1:1 album cover art, full bleed edge to edge, strictly no text, no letters, no border, no frame, no logos`;
      }
    } catch {
      // Proceed immediately with original prompt when free Gemini translator is busy
    }
  }

  return `${rawPrompt}${styleSuffix}, artistic square 1:1 album cover illustration, full bleed edge to edge, sharp focus, strictly no text, no letters, no border, no frame, no logos`;
}

/**
 * POST /api/generate-image
 * Free server-side text-to-image proxy using Pollinations open endpoint (no API key required).
 * Translates Russian prompts via free Gemini when available and propagates cooldowns transparently.
 */
app.post('/api/generate-image', async (req: Request, res: Response) => {
  const rawPrompt = String(req.body?.prompt ?? '').trim().slice(0, 500);
  if (!rawPrompt) {
    res.status(400).json({ error: 'Введите описание (промпт) будущей обложки.' });
    return;
  }

  const styleHint =
    typeof req.body?.styleHint === 'string' && req.body.styleHint in STYLE_HINTS_EN
      ? req.body.styleHint
      : null;
  const seed = Math.max(
    1,
    Math.min(999_999_999, Number(req.body?.seed) || Math.floor(Math.random() * 9_000_000) + 1)
  );
  const size = 768;

  const englishPrompt = await buildCleanEnglishImagePrompt(rawPrompt, styleHint);
  const encodedPrompt = encodeURIComponent(englishPrompt);
  const targetUrl = `https://image.pollinations.ai/prompt/${encodedPrompt}?width=${size}&height=${size}&seed=${seed}&nologo=true`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 24000);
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

    if (upstream.ok && contentType.startsWith('image/')) {
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.length < 1500) {
        res.status(503).json({
          error: 'Сервис генерации вернул пустое изображение. Попробуйте повторить через 10 секунд.',
          retryAfterSec: 10,
          directUrl: targetUrl,
          englishPrompt,
        });
        return;
      }
      const mime = contentType.split(';')[0] || 'image/jpeg';
      res.json({
        dataUrl: `data:${mime};base64,${buf.toString('base64')}`,
        mimeType: mime,
        width: size,
        height: size,
        seed,
        englishPrompt,
        provider: 'Pollinations (бесплатный)',
        hasProviderBadge: true,
      });
      return;
    }

    const bodyText = await upstream.text().catch(() => '');
    const retryHeader = Number(upstream.headers.get('retry-after'));
    const matchRetry = bodyText.match(/retry\s+after\s+(\d+)\s*s/i);
    const retryAfterSec = Math.max(
      5,
      Math.min(60, Number.isFinite(retryHeader) && retryHeader > 0 ? retryHeader : Number(matchRetry?.[1]) || 20)
    );

    if (upstream.status === 402 || upstream.status === 429 || /FREE_LIMIT/i.test(bodyText)) {
      res.status(429).json({
        error: `Бесплатный лимит фото-генерации: 1 картинка каждые 45 сек. Повторите через ${retryAfterSec} сек или выберите режим «ИИ вектор-арт» / «Локальный арт».`,
        retryAfterSec,
        directUrl: targetUrl,
        englishPrompt,
      });
      return;
    }

    res.status(503).json({
      error: `Бесплатный сервер фото-генерации временно перегружен. Повторите через ${retryAfterSec} сек или переключитесь на «ИИ вектор-арт» / «Локальный арт».`,
      retryAfterSec,
      directUrl: targetUrl,
      englishPrompt,
    });
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    res.status(503).json({
      error: isAbort
        ? 'Бесплатный фото-генератор отвечал слишком долго (>24 сек). Попробуйте ещё раз или используйте «Локальный арт».'
        : 'Не удалось связаться с бесплатным фото-генератором. Попробуйте ещё раз или используйте «Локальный арт».',
      retryAfterSec: 12,
      directUrl: targetUrl,
      englishPrompt,
    });
  }
});

/**
 * POST /api/analyze-cover
 * Free multimodal moderation inspection against all distributor cover rules.
 */
app.post('/api/analyze-cover', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'GEMINI_API_KEY не задан. Локальная проверка технических параметров и текста работает сразу, а для ИИ-осмотра картинки подключите бесплатный ключ в Settings > Secrets.',
    });
    return;
  }

  const { imageBase64, mimeType, metadata, manualCoverText } = req.body ?? {};
  const imagePart = sanitizeImagePart(imageBase64, mimeType);
  if (!imagePart) {
    res.status(400).json({ error: 'Передайте корректное изображение (JPG, PNG или WEBP).' });
    return;
  }

  const mainArtists = String(metadata?.mainArtists ?? '').slice(0, 200);
  const featuredArtists = String(metadata?.featuredArtists ?? '').slice(0, 200);
  const releaseTitle = String(metadata?.releaseTitle ?? '').slice(0, 200);
  const userTextNote = String(manualCoverText ?? '').slice(0, 300);

  const prompt = `Ты — строгий модератор музыкальной дистрибуции. Осмотри эту обложку и проверь её по правилам:
1. Качество: нет ли размытия, пикселизации, искажений, случайного поворота (отличай от намеренной художественной стилизации).
2. Рамки: строго запрещены любые белые, чёрные и декоративные рамки по краям.
3. Текст на обложке:
   - Перепиши ВЕСЬ видимый текст БУКВА В БУКВУ в поле detectedTextExact.
   - КРИТИЧЕСКИ ВАЖНО: если между буквами стоят заметные пробелы/разрядка (например, "S H A M O N X E" вместо "SHAMONXE"), обязательно сохрани эти пробелы!
   - Разрешены только имя исполнителя и название релиза.
   - Если в релизе несколько артистов и на обложке есть имя артиста, должны быть указаны ВСЕ артисты.
   - Приглашённый артист оформляется строго через Feat, feat, feat. или ft (без кавычек).
   - Запрещены символы &, «», -, X (как разделитель между артистами), (). Буква X внутри самого имени (как SHAMONXE) разрешена.
4. Запрещённый контент:
   - бренды, товарные знаки, логотипы музыкальных магазинов/стримингов;
   - любые ссылки и QR-коды;
   - реклама, промо-надписи;
   - кадры или персонажи из фильмов и мультфильмов;
   - названия/логотипы форматов аудио (Dolby Atmos, lossless, 24 бита, Hi-Res и т.д.);
   - порнографический контент, нацистская символика.

Данные формы релиза:
- Основные артисты: ${mainArtists || '(не указано)'}
- Приглашённые артисты (feat): ${featuredArtists || '(нет)'}
- Название релиза: ${releaseTitle || '(не указано)'}
- Текст, указанный пользователем: ${userTextNote || '(нет)'}

Отвечай строго на русском языке, кратко и по делу.`;

  try {
    const response = await callFreeGemini(ai, (model, level) => ({
      model,
      contents: {
        parts: [imagePart, { text: prompt }],
      },
      config: {
        thinkingConfig: { thinkingLevel: level },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detectedTextExact: {
              type: Type.STRING,
              description: 'Exact text visible on cover preserving any letter spacing, or empty string if no text.',
            },
            hasTextOnCover: { type: Type.BOOLEAN },
            hasBorderOrFrame: { type: Type.BOOLEAN },
            hasBlurOrArtifacts: { type: Type.BOOLEAN },
            isStylizedIntentional: { type: Type.BOOLEAN },
            hasLogosOrBrands: { type: Type.BOOLEAN },
            hasLinksOrQr: { type: Type.BOOLEAN },
            hasAudioFormatTags: { type: Type.BOOLEAN },
            hasMovieOrCartoon: { type: Type.BOOLEAN },
            hasProhibitedContent: { type: Type.BOOLEAN },
            verdict: { type: Type.STRING, enum: ['pass', 'warn', 'fail'] },
            summary: { type: Type.STRING },
            artisticNote: { type: Type.STRING },
            recommendations: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            findings: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  category: {
                    type: Type.STRING,
                    enum: ['technical', 'quality', 'text', 'restrictions', 'legal', 'artistic'],
                  },
                  title: { type: Type.STRING },
                  status: { type: Type.STRING, enum: ['pass', 'warn', 'fail'] },
                  detail: { type: Type.STRING },
                },
                required: ['id', 'category', 'title', 'status', 'detail'],
              },
            },
          },
          required: [
            'detectedTextExact',
            'hasTextOnCover',
            'hasBorderOrFrame',
            'hasBlurOrArtifacts',
            'isStylizedIntentional',
            'hasLogosOrBrands',
            'hasLinksOrQr',
            'hasAudioFormatTags',
            'hasMovieOrCartoon',
            'hasProhibitedContent',
            'verdict',
            'summary',
            'artisticNote',
            'recommendations',
            'findings',
          ],
        },
      },
    }));

    const parsed = parseJsonSafe<Record<string, unknown>>(response.text);
    res.json({
      ...parsed,
      checkedAt: Date.now(),
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/**
 * POST /api/generate-direction
 * Uses free gemini-4-hydrogen to craft an editorial procedural art recipe + custom vector SVG layer
 * + rule-safe external photographic prompts.
 */
app.post('/api/generate-direction', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'GEMINI_API_KEY не задан. Нажмите «Создать локально» — бесплатный генератор 3000×3000 работает прямо в браузере без ключа.',
    });
    return;
  }

  const prompt = String(req.body?.prompt ?? '').trim().slice(0, 800);
  if (!prompt) {
    res.status(400).json({ error: 'Введите описание (промпт) будущей обложки.' });
    return;
  }
  const preferredStyle = req.body?.preferredStyle ? String(req.body.preferredStyle) : '';
  const mainArtists = String(req.body?.metadata?.mainArtists ?? '').slice(0, 120);
  const releaseTitle = String(req.body?.metadata?.releaseTitle ?? '').slice(0, 120);

  const instruction = `Ты — арт-директор независимого музыкального лейбла (уровня Warp, 4AD, ECM).
По промпту пользователя создай точную художественную спецификацию для квадратной 1:1 full-bleed обложки (без рамок, без текста, без логотипов) и оригинальную векторную SVG-композицию.

Промпт пользователя: "${prompt}"
Желаемый стиль (если указан): ${preferredStyle || 'подбери лучший'}
Артист: ${mainArtists || 'не указан'}
Релиз: ${releaseTitle || 'не указан'}

Требования к svgOverlay:
- Валидный <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">...</svg>
- ТОЛЬКО художественная графика: <defs>, <linearGradient>, <radialGradient>, <path>, <circle>, <ellipse>, <rect>, <polygon>, <line>, <g> с плавной прозрачностью и выразительным силуэтом по теме промпта.
- ЗАПРЕЩЕНО: <text>, <script>, <image>, внешние ссылки, логотипы, и любые внешние рамки по краям квадрата.
- Сделай svgOverlay прозрачным фоном (не заливай весь 1000×1000 непрозрачным прямоугольником), чтобы он красиво смешивался с процедурным фоном и зерном плёнки.
- Компактно (8–22 выразительных элемента).

Цвета palette: ровно 4 валидных HEX-цвета [глубокий фон, вторичный тон, акцент, светлый блик].
focalX и focalY: числа от 0.25 до 0.75.
Также верни готовые промпты externalPromptRu и externalPromptEn для сторонних бесплатных фото-генераторов (с пометками 1:1, full-bleed, без рамок, без логотипов и лишнего текста).`;

  try {
    const response = await callFreeGemini(ai, (model, level) => ({
      model,
      contents: instruction,
      config: {
        thinkingConfig: { thinkingLevel: level },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            style: {
              type: Type.STRING,
              enum: ['atmosphere', 'chrome', 'eclipse', 'bauhaus', 'topography', 'prism', 'risograph'],
            },
            palette: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            moodLabel: { type: Type.STRING },
            grain: { type: Type.INTEGER },
            contrast: { type: Type.INTEGER },
            complexity: { type: Type.INTEGER },
            focalX: { type: Type.NUMBER },
            focalY: { type: Type.NUMBER },
            vignette: { type: Type.INTEGER },
            svgOverlay: { type: Type.STRING },
            svgBlendMode: {
              type: Type.STRING,
              enum: ['screen', 'overlay', 'soft-light', 'lighten', 'multiply'],
            },
            svgOpacity: { type: Type.INTEGER },
            typographyPlacement: {
              type: Type.STRING,
              enum: ['bottom-left', 'bottom-center', 'top-left', 'top-center', 'center', 'none'],
            },
            artDirectionNote: { type: Type.STRING },
            externalPromptRu: { type: Type.STRING },
            externalPromptEn: { type: Type.STRING },
          },
          required: [
            'style',
            'palette',
            'moodLabel',
            'grain',
            'contrast',
            'complexity',
            'focalX',
            'focalY',
            'vignette',
            'svgOverlay',
            'svgBlendMode',
            'svgOpacity',
            'typographyPlacement',
            'artDirectionNote',
            'externalPromptRu',
            'externalPromptEn',
          ],
        },
      },
    }));

    const parsed = parseJsonSafe<Record<string, unknown>>(response.text);
    const rawPalette = Array.isArray(parsed.palette) ? parsed.palette : [];
    const safeHex = (v: unknown, fb: string) =>
      typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim()) ? v.trim() : fb;

    res.json({
      ...parsed,
      palette: [
        safeHex(rawPalette[0], '#11151C'),
        safeHex(rawPalette[1], '#243040'),
        safeHex(rawPalette[2], '#1D4ED8'),
        safeHex(rawPalette[3], '#E6ECF2'),
      ],
      grain: Math.max(0, Math.min(80, Number(parsed.grain) || 28)),
      contrast: Math.max(85, Math.min(138, Number(parsed.contrast) || 108)),
      complexity: Math.max(2, Math.min(10, Number(parsed.complexity) || 6)),
      focalX: Math.max(0.22, Math.min(0.78, Number(parsed.focalX) || 0.5)),
      focalY: Math.max(0.22, Math.min(0.78, Number(parsed.focalY) || 0.45)),
      vignette: Math.max(0, Math.min(75, Number(parsed.vignette) || 32)),
      svgOpacity: Math.max(25, Math.min(100, Number(parsed.svgOpacity) || 80)),
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/**
 * POST /api/hybrid-recipe
 * Analyzes 2-3 source images and suggests optimal hybrid composition parameters.
 */
app.post('/api/hybrid-recipe', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'GEMINI_API_KEY не задан. Вы можете настраивать все режимы гибридного смешивания вручную без ограничений.',
    });
    return;
  }

  const rawImages = Array.isArray(req.body?.images) ? req.body.images.slice(0, 3) : [];
  const imageParts = rawImages
    .map((item: { base64?: unknown; mimeType?: unknown }) =>
      sanitizeImagePart(item?.base64, item?.mimeType)
    )
    .filter(Boolean);

  if (imageParts.length < 2) {
    res.status(400).json({ error: 'Выберите минимум 2 изображения для подбора гибрида.' });
    return;
  }

  const goal = String(req.body?.goal ?? 'Стильная выразительная музыкальная обложка').slice(0, 300);

  const instruction = `Ты — опытный дизайнер музыкальных обложек. Перед тобой ${imageParts.length} исходных изображения (1 — основной слой A, 2 — второй слой B${imageParts.length === 3 ? ', 3 — текстурный акцент C' : ''}).
Цель пользователя: "${goal}".
Оцени свет, композицию и цвета этих кадров и подбери лучшие параметры их гибридного объединения (строго full-bleed, без рамок, с хорошей читаемостью в миниатюре 64×64 px).
Кратко (2–3 предложения) объясни решение в aiNote на русском языке.`;

  try {
    const response = await callFreeGemini(ai, (model, level) => ({
      model,
      contents: {
        parts: [...(imageParts as Array<{ inlineData: { mimeType: string; data: string } }>), { text: instruction }],
      },
      config: {
        thinkingConfig: { thinkingLevel: level },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            layout: {
              type: Type.STRING,
              enum: [
                'double-exposure',
                'diagonal-split',
                'vertical-split',
                'horizontal-split',
                'portal-circle',
                'portal-arch',
                'radial-morph',
                'color-transfer',
              ],
            },
            blendMode: {
              type: Type.STRING,
              enum: ['screen', 'overlay', 'soft-light', 'lighten', 'multiply', 'hard-light', 'difference'],
            },
            balance: { type: Type.INTEGER },
            feather: { type: Type.INTEGER },
            splitAngle: { type: Type.INTEGER },
            portalSize: { type: Type.INTEGER },
            grain: { type: Type.INTEGER },
            contrast: { type: Type.INTEGER },
            saturation: { type: Type.INTEGER },
            vignette: { type: Type.INTEGER },
            typographyPlacement: {
              type: Type.STRING,
              enum: ['bottom-left', 'bottom-center', 'top-left', 'top-center', 'center', 'none'],
            },
            aiNote: { type: Type.STRING },
          },
          required: [
            'layout',
            'blendMode',
            'balance',
            'feather',
            'splitAngle',
            'portalSize',
            'grain',
            'contrast',
            'saturation',
            'vignette',
            'typographyPlacement',
            'aiNote',
          ],
        },
      },
    }));

    const parsed = parseJsonSafe<Record<string, unknown>>(response.text);
    res.json({
      ...parsed,
      balance: Math.max(15, Math.min(90, Number(parsed.balance) || 55)),
      feather: Math.max(0, Math.min(100, Number(parsed.feather) || 35)),
      splitAngle: Math.max(-55, Math.min(55, Number(parsed.splitAngle) || -22)),
      portalSize: Math.max(30, Math.min(74, Number(parsed.portalSize) || 54)),
      grain: Math.max(0, Math.min(60, Number(parsed.grain) || 20)),
      contrast: Math.max(85, Math.min(138, Number(parsed.contrast) || 108)),
      saturation: Math.max(0, Math.min(145, Number(parsed.saturation) || 105)),
      vignette: Math.max(0, Math.min(65, Number(parsed.vignette) || 24)),
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

/**
 * POST /api/compare-covers
 * Compares 2-6 cover candidates and recommends the strongest release-ready option.
 */
app.post('/api/compare-covers', async (req: Request, res: Response) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error:
        'GEMINI_API_KEY не задан. В таблице выше уже доступен автоматический локальный рейтинг по правилам модерации.',
    });
    return;
  }

  const rawCovers = Array.isArray(req.body?.covers) ? req.body.covers.slice(0, 6) : [];
  if (rawCovers.length < 2) {
    res.status(400).json({ error: 'Выберите минимум 2 обложки для сравнения.' });
    return;
  }

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  const validIds: string[] = [];

  for (let i = 0; i < rawCovers.length; i++) {
    const item = rawCovers[i];
    const imgPart = sanitizeImagePart(item?.base64, item?.mimeType);
    if (!imgPart) continue;
    const id = String(item.id || `cover-${i}`);
    validIds.push(id);
    parts.push({
      text: `Кандидат #${i + 1}: id="${id}", файл="${String(item.name ?? '')}", размер=${Number(item.width) || 0}×${Number(item.height) || 0}, локальных ошибок правил=${Number(item.ruleFailCount) || 0}, заявленный текст="${String(item.coverText ?? 'нет')}"`,
    });
    parts.push(imgPart);
  }

  if (validIds.length < 2) {
    res.status(400).json({ error: 'Не удалось прочитать минимум 2 изображения для сравнения.' });
    return;
  }

  const mainArtists = String(req.body?.metadata?.mainArtists ?? '').slice(0, 120);
  const releaseTitle = String(req.body?.metadata?.releaseTitle ?? '').slice(0, 120);

  parts.push({
    text: `Сравни кандидатов на финальную обложку релиза "${mainArtists || 'Артист'} — ${releaseTitle || 'Релиз'}".
Оцени каждого по 4 критериям:
1) Безопасность модерации (нет рамок, логотипов, QR, разрядки текста вроде S H A M O N X E вместо SHAMONXE, запрещённых символов &, «», -, X, ()).
2) Читаемость и сила силуэта в маленькой миниатюре 64×64 px (плейлисты).
3) Художественная оригинальность и цельность композиции.
4) Техническая резкость и качество.

Верни winnerId (строго один из id: ${validIds.join(', ')}), общий вывод summary и рейтинг всех кандидатов от 1 до ${validIds.length}. Язык: русский.`,
  });

  try {
    const response = await callFreeGemini(ai, (model, level) => ({
      model,
      contents: { parts },
      config: {
        thinkingConfig: { thinkingLevel: level },
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            winnerId: { type: Type.STRING },
            summary: { type: Type.STRING },
            items: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  coverId: { type: Type.STRING },
                  rank: { type: Type.INTEGER },
                  score: { type: Type.INTEGER },
                  moderationRisk: { type: Type.STRING, enum: ['low', 'medium', 'high'] },
                  strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
                  risks: { type: Type.ARRAY, items: { type: Type.STRING } },
                  thumbnailNote: { type: Type.STRING },
                },
                required: [
                  'coverId',
                  'rank',
                  'score',
                  'moderationRisk',
                  'strengths',
                  'risks',
                  'thumbnailNote',
                ],
              },
            },
          },
          required: ['winnerId', 'summary', 'items'],
        },
      },
    }));

    const parsed = parseJsonSafe<{
      winnerId: string;
      summary: string;
      items: Array<Record<string, unknown>>;
    }>(response.text);
    const safeWinner = validIds.includes(parsed.winnerId) ? parsed.winnerId : validIds[0];

    res.json({
      checkedAt: Date.now(),
      winnerId: safeWinner,
      summary: parsed.summary,
      items: parsed.items,
    });
  } catch (err) {
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(__dirname, 'dist');
  const httpServer = http.createServer(app);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        // Disable Vite's WebSocket transport (port 24678 is unreachable behind
        // Cloud Run's HTTPS proxy and HMR is disabled in this environment).
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed?.code) {
          next();
          return;
        }
        const safeCode = transformed.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR WebSocket disabled */'
        );
        res.type('application/javascript').send(safeCode);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`SLEEVE server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start SLEEVE server:', err);
  process.exit(1);
});
