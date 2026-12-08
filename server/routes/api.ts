import { Router } from 'express';
import type { Request, Response } from 'express';
import rateLimit from 'express-rate-limit';
import { Type } from '@google/genai';
import {
  aiFusionPlanBodySchema,
  analyzeCoverBodySchema,
  blendImagesBodySchema,
  cleanCoverBodySchema,
  compareCoversBodySchema,
  expandConceptsBodySchema,
  formatZodError,
  generateDirectionBodySchema,
  generateImageBodySchema,
  hybridRecipeBodySchema,
  refineCoverBodySchema,
  tmpImageBodySchema,
  upscaleBodySchema,
} from '../../shared/schemas.ts';
import { sanitizeSvgMarkup } from '../../shared/svgSanitizer.ts';
import type {
  AiComparisonItem,
  AiConceptExpansionItem,
  AiConceptExpansionResponse,
  AiFusionPlanResponse,
  ConceptStyleId,
  HealthResponse,
  NeuralBlendResponse,
  NeuralBlendResultItem,
  RefineCoverResponse,
} from '../../shared/types.ts';
import { serverConfig } from '../config.ts';
import {
  generateImageEditGemini,
  generateStructuredGemini,
  getGeminiClient,
  isAiConfigured,
  mapGeminiError,
  sanitizeImagePart,
} from '../services/geminiService.ts';
import type { GeminiContentPart } from '../services/geminiService.ts';
import {
  detectVerifiedRasterMime,
  getTmpImage,
  saveTmpImageBase64,
} from '../services/tmpImageStore.ts';
import {
  blendWithPollinationsKontext,
  buildCleanEnglishImagePrompt,
  generateWithPollinations,
} from '../providers/pollinationsProvider.ts';

function createRateLimiter(max: number, message: string) {
  return rateLimit({
    windowMs: serverConfig.rateLimit.windowMs,
    max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: message },
  });
}

function safeHex(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value.trim())
    ? value.trim()
    : fallback;
}

export function createApiRouter(): Router {
  const router = Router();

  const generalLimiter = createRateLimiter(
    serverConfig.rateLimit.maxApiPerWindow,
    'Слишком много запросов к API. Подождите минуту и повторите.'
  );
  const aiLimiter = createRateLimiter(
    serverConfig.rateLimit.maxAiPerWindow,
    'Превышен лимит ИИ-запросов в минуту. Подождите немного — локальные инструменты работают без ограничений.'
  );
  const imageGenLimiter = createRateLimiter(
    serverConfig.rateLimit.maxImageGenPerWindow,
    'Слишком частые запросы генерации изображений. Подождите минуту или используйте «Мгновенный арт».'
  );

  router.use(generalLimiter);

  /**
   * GET /api/health
   * Reports active model configuration (without exposing secrets).
   */
  router.get('/health', (_req: Request, res: Response) => {
    const payload: HealthResponse = {
      ok: true,
      model: serverConfig.gemini.primaryModel,
      fallbackModel: serverConfig.gemini.fallbackModel,
      imageModel: serverConfig.gemini.imageModel,
      models: {
        primary: serverConfig.gemini.primaryModel,
        fallback: serverConfig.gemini.fallbackModel,
        image: serverConfig.gemini.imageModel,
      },
      aiConfigured: isAiConfigured(),
      externalUpscalerConfigured: Boolean(serverConfig.externalUpscaler.url),
      publicAppUrlConfigured: Boolean(serverConfig.getPublicAppUrl()),
    };
    res.json(payload);
  });

  /**
   * POST /api/generate-image
   * Free server-side text-to-image proxy (Pollinations).
   */
  router.post('/generate-image', imageGenLimiter, async (req: Request, res: Response) => {
    const parsed = generateImageBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const result = await generateWithPollinations(parsed.data);
    if (!result.ok) {
      res.status(result.status).json({
        error: result.error,
        retryAfterSec: result.retryAfterSec,
        directUrl: result.directUrl,
        englishPrompt: result.englishPrompt,
      });
      return;
    }

    res.json(result.data);
  });

  /**
   * POST /api/analyze-cover
   * Multimodal visual audit focused on fuzzy checks that cannot be checked deterministically:
   * brand logos, movie/cartoon frames & characters, audio format badges, prohibited content.
   * (Technical size/ratio/alpha/format, borders, sharpness, QR-codes, and text rules run locally!)
   */
  router.post('/analyze-cover', aiLimiter, async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY не задан. Локальная проверка технических параметров, QR-кодов, рамок, резкости и текста работает без ключа.',
      });
      return;
    }

    const parsed = analyzeCoverBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { imageBase64, mimeType, metadata, manualCoverText } = parsed.data;
    const prompt = `Ты — модератор музыкальной дистрибуции.
Технические параметры (размер, 1:1, RGB/alpha, JPG, рамки, дисперсия лапласиана, QR-коды) и строгий синтаксис текста уже проверяются локально без LLM.
Сосредоточься на НЕЧЁТКИХ визуальных проверках:
1. Бренды, товарные знаки, логотипы музыкальных магазинов и стриминговых сервисов.
2. Кадры или узнаваемые персонажи из фильмов, сериалов, аниме и мультфильмов, а также фрагменты чужих известных обложек.
3. Визуальные значки/надписи форматов аудиофайлов (Dolby Atmos, lossless, Hi-Res, 24 bit, Spatial Audio и т.д.), рекламные стикеры и ссылки.
4. Запрещённый контент (порнография, нацистская символика, экстремизм).
5. Художественная оценка: отличи намеренную стилизацию (туман, плёночный расфокус) от брака сжатия/случайного размытия.
6. Справочно считай видимый текст в detectedTextExact (если есть, сохраняя точные пробелы между буквами вроде "S H A M O N X E", не исправляй его).

Контекст релиза (для справки):
- Основные артисты: ${metadata.mainArtists || '(не указано)'}
- Приглашённые артисты: ${metadata.featuredArtists || '(нет)'}
- Название релиза: ${metadata.releaseTitle || '(не указано)'}
- Текст, указанный пользователем: ${manualCoverText || '(нет)'}

Отвечай строго на русском языке, кратко и по делу.`;

    try {
      const { data } = await generateStructuredGemini<Record<string, unknown>>({
        ai,
        contents: {
          parts: [
            sanitizeImagePart(imageBase64, mimeType),
            { text: prompt },
          ],
        },
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            detectedTextExact: {
              type: Type.STRING,
              description: 'Optional reference transcript of visible text preserving exact letter spacing, or empty string.',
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
      });

      res.json({
        ...data,
        checkedAt: Date.now(),
      });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  /**
   * POST /api/expand-concepts
   * Turns a single user prompt into N genuinely distinct artistic interpretations
   * (unique visual metaphor, lens/medium, lighting, palette, RU + EN prompts).
   */
  router.post('/expand-concepts', aiLimiter, async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY не задан. Локальный движок концепций всё равно создаст разные художественные интерпретации без ключа.',
      });
      return;
    }

    const parsed = expandConceptsBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { prompt, styles, metadata, referenceHint } = parsed.data;
    const styleDescriptions: Record<ConceptStyleId, string> = {
      'realistic-photo': 'Реалистичная документальная фотография (50мм оптика, естественный свет)',
      cinematic: 'Кинематографическая стилистика (анаморфный кадр, драматичный свет, дымка)',
      'abstract-minimal': 'Абстрактный минимализм (ECM, чистое пространство, одна форма)',
      surrealism: 'Сюрреализм (невозможная архитектура, сновидческая метафора, порталы)',
      'cgi-3d': '3D и CGI (скульптурный жидкий хром, стекло, студийный рендер)',
      'digital-painting': 'Цифровая живопись (фактурные мазки масла и гуаши, богатый пигмент)',
      'analog-photo': 'Аналоговая фотография (35мм плёнка, зерно, мягкая галяция)',
      'geometric-design': 'Геометрический дизайн (швейцарский плакат, баухаус-плоскости)',
      'ai-auteur': 'Авторская интерпретация AI (смелый визуальный эксперимент, новая метафора)',
    };

    const styleListText = styles
      .map((s, idx) => `${idx + 1}. styleId="${s}" — ${styleDescriptions[s]}`)
      .join('\n');

    const instruction = `Ты — креативный директор музыкального лейбла.
Пользователь дал ОДИН исходный промпт для квадратной обложки 1:1 full-bleed:
"${prompt}"
Артист: ${metadata.mainArtists || 'не указан'}
Релиз: ${metadata.releaseTitle || 'не указан'}
${referenceHint ? `Референсы проекта: ${referenceHint}\n` : ''}
Нужно создать ровно ${styles.length} РАДИКАЛЬНО РАЗНЫХ художественных концепций (НЕ перекрашивай одну и ту же сцену — меняй визуальную метафору, ракурс, композицию, освещение, фактуру и палитру!):
${styleListText}

Требования к каждой концепции:
- Строго без текста, букв, логотипов, водяных знаков и внешних рамок (full-bleed 1:1).
- refinedPromptRu: подробный художественный промпт на русском (1–2 предложения).
- refinedPromptEn: готовый выразительный промпт на английском для генератора изображений (включая medium, lens/lighting, composition, ending with "full-bleed square 1:1 album cover, strictly no text, no frame, no logos").
- palette: ровно 4 валидных HEX-цвета (#RRGGBB), уникальных по настроению для каждой концепции.
- titleRu: короткое поэтичное название концепции (2–4 слова).
- moodLabel: короткий ярлык настроения (2–3 слова).
- artDirectionNote: 1 предложение на русском, чем эта интерпретация отличается от остальных.`;

    try {
      const { data, modelUsed } = await generateStructuredGemini<{
        concepts?: Array<Record<string, unknown>>;
      }>({
        ai,
        contents: instruction,
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            concepts: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  styleId: {
                    type: Type.STRING,
                    enum: [
                      'realistic-photo',
                      'cinematic',
                      'abstract-minimal',
                      'surrealism',
                      'cgi-3d',
                      'digital-painting',
                      'analog-photo',
                      'geometric-design',
                      'ai-auteur',
                    ],
                  },
                  titleRu: { type: Type.STRING },
                  refinedPromptRu: { type: Type.STRING },
                  refinedPromptEn: { type: Type.STRING },
                  palette: { type: Type.ARRAY, items: { type: Type.STRING } },
                  moodLabel: { type: Type.STRING },
                  artDirectionNote: { type: Type.STRING },
                },
                required: [
                  'styleId',
                  'titleRu',
                  'refinedPromptRu',
                  'refinedPromptEn',
                  'palette',
                  'moodLabel',
                  'artDirectionNote',
                ],
              },
            },
          },
          required: ['concepts'],
        },
      });

      const rawList = Array.isArray(data.concepts) ? data.concepts : [];
      const concepts: AiConceptExpansionItem[] = styles.map((styleId, idx) => {
        const match =
          rawList.find((item) => item && item.styleId === styleId) ?? rawList[idx] ?? {};
        const pal = Array.isArray(match.palette) ? match.palette : [];
        return {
          styleId,
          titleRu:
            typeof match.titleRu === 'string' && match.titleRu.trim()
              ? match.titleRu.trim().slice(0, 80)
              : styleDescriptions[styleId].split('(')[0].trim(),
          refinedPromptRu:
            typeof match.refinedPromptRu === 'string' && match.refinedPromptRu.trim()
              ? match.refinedPromptRu.trim().slice(0, 500)
              : `${prompt} — ${styleDescriptions[styleId]}`,
          refinedPromptEn:
            typeof match.refinedPromptEn === 'string' && match.refinedPromptEn.trim()
              ? match.refinedPromptEn.trim().slice(0, 600)
              : `${prompt}, ${styleId} style, full-bleed square 1:1 album cover, strictly no text, no frame`,
          palette: [
            safeHex(pal[0], '#11151C'),
            safeHex(pal[1], '#243040'),
            safeHex(pal[2], '#1D4ED8'),
            safeHex(pal[3], '#E6ECF2'),
          ],
          moodLabel:
            typeof match.moodLabel === 'string' && match.moodLabel.trim()
              ? match.moodLabel.trim().slice(0, 60)
              : styleDescriptions[styleId].split('(')[0].trim(),
          artDirectionNote:
            typeof match.artDirectionNote === 'string' && match.artDirectionNote.trim()
              ? match.artDirectionNote.trim().slice(0, 220)
              : styleDescriptions[styleId],
        };
      });

      const payload: AiConceptExpansionResponse = {
        concepts,
        modelUsed,
      };
      res.json(payload);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  /**
   * POST /api/generate-direction
   * Generates a procedural art recipe + strictly sanitized vector SVG overlay.
   */
  router.post('/generate-direction', aiLimiter, async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY не задан. Переключитесь на «Мгновенный арт» — локальный генератор 3000×3000 работает без ключа.',
      });
      return;
    }

    const parsed = generateDirectionBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { prompt, preferredStyle, metadata } = parsed.data;
    const instruction = `Ты — арт-директор независимого музыкального лейбла (уровня Warp, 4AD, ECM).
По промпту пользователя создай точную художественную спецификацию для квадратной 1:1 full-bleed обложки (без рамок, без текста, без логотипов) и оригинальную векторную SVG-композицию.

Промпт пользователя: "${prompt}"
Желаемый стиль (если указан): ${preferredStyle || 'подбери лучший'}
Артист: ${metadata.mainArtists || 'не указан'}
Релиз: ${metadata.releaseTitle || 'не указан'}

Требования к svgOverlay:
- Валидный <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">...</svg>
- ТОЛЬКО художественная графика: <defs>, <linearGradient>, <radialGradient>, <path>, <circle>, <ellipse>, <rect>, <polygon>, <line>, <g> с плавной прозрачностью и выразительным силуэтом по теме промпта.
- ЗАПРЕЩЕНО: <text>, <script>, <foreignObject>, <image>, on*-атрибуты, внешние ссылки, логотипы, и любые внешние рамки по краям квадрата.
- Прозрачный фон (не заливай весь 1000×1000 непрозрачным прямоугольником).
- Компактно (8–22 выразительных элемента).

Цвета palette: ровно 4 валидных HEX-цвета [глубокий фон, вторичный тон, акцент, светлый блик].
focalX и focalY: числа от 0.25 до 0.75.
Также верни готовые промпты externalPromptRu и externalPromptEn для сторонних бесплатных фото-генераторов (с пометками 1:1, full-bleed, без рамок, без логотипов и лишнего текста).`;

    try {
      const { data } = await generateStructuredGemini<Record<string, unknown>>({
        ai,
        contents: instruction,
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
      });

      const rawPalette = Array.isArray(data.palette) ? data.palette : [];
      // Strictly sanitize AI-returned SVG markup on the server before sending to the client
      const sanitizedSvg = sanitizeSvgMarkup(
        typeof data.svgOverlay === 'string' ? data.svgOverlay : ''
      );

      res.json({
        ...data,
        svgOverlay: sanitizedSvg ?? '',
        palette: [
          safeHex(rawPalette[0], '#11151C'),
          safeHex(rawPalette[1], '#243040'),
          safeHex(rawPalette[2], '#1D4ED8'),
          safeHex(rawPalette[3], '#E6ECF2'),
        ],
        grain: Math.max(0, Math.min(80, Number(data.grain) || 28)),
        contrast: Math.max(85, Math.min(138, Number(data.contrast) || 108)),
        complexity: Math.max(2, Math.min(10, Number(data.complexity) || 6)),
        focalX: Math.max(0.22, Math.min(0.78, Number(data.focalX) || 0.5)),
        focalY: Math.max(0.22, Math.min(0.78, Number(data.focalY) || 0.45)),
        vignette: Math.max(0, Math.min(75, Number(data.vignette) || 32)),
        svgOpacity: Math.max(25, Math.min(100, Number(data.svgOpacity) || 80)),
      });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  /**
   * POST /api/hybrid-recipe
   * Suggests optimal pixel-hybrid blending parameters for 2-3 images.
   */
  router.post('/hybrid-recipe', aiLimiter, async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY не задан. Все режимы гибридного смешивания работают локально вручную без ключа.',
      });
      return;
    }

    const parsed = hybridRecipeBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { images, goal } = parsed.data;
    const instruction = `Ты — опытный дизайнер музыкальных обложек. Перед тобой ${images.length} исходных изображения (1 — основной слой A, 2 — второй слой B${images.length === 3 ? ', 3 — текстурный акцент C' : ''}).
Цель пользователя: "${goal}".
Оцени свет, композицию и цвета этих кадров и подбери лучшие параметры их гибридного объединения (строго full-bleed, без рамок, с хорошей читаемостью в миниатюре 64×64 px).
Кратко (2–3 предложения) объясни решение в aiNote на русском языке.`;

    const parts: GeminiContentPart[] = [
      ...images.map((img) => sanitizeImagePart(img.base64, img.mimeType)),
      { text: instruction },
    ];

    try {
      const { data } = await generateStructuredGemini<Record<string, unknown>>({
        ai,
        contents: { parts },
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
      });

      res.json({
        ...data,
        balance: Math.max(15, Math.min(90, Number(data.balance) || 55)),
        feather: Math.max(0, Math.min(100, Number(data.feather) || 35)),
        splitAngle: Math.max(-55, Math.min(55, Number(data.splitAngle) || -22)),
        portalSize: Math.max(30, Math.min(74, Number(data.portalSize) || 54)),
        grain: Math.max(0, Math.min(60, Number(data.grain) || 20)),
        contrast: Math.max(85, Math.min(138, Number(data.contrast) || 108)),
        saturation: Math.max(0, Math.min(145, Number(data.saturation) || 105)),
        vignette: Math.max(0, Math.min(65, Number(data.vignette) || 24)),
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
  router.post('/compare-covers', aiLimiter, async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY не задан. В таблице выше уже доступен автоматический локальный рейтинг по правилам модерации.',
      });
      return;
    }

    const parsed = compareCoversBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { covers, metadata } = parsed.data;
    const parts: GeminiContentPart[] = [];
    const validIds: string[] = [];

    for (let i = 0; i < covers.length; i++) {
      const item = covers[i];
      validIds.push(item.id);
      parts.push({
        text: `Кандидат #${i + 1}: id="${item.id}", файл="${item.name}", размер=${item.width}×${item.height}, локальных ошибок правил=${item.ruleFailCount}, заявленный текст="${item.coverText || 'нет'}"`,
      });
      parts.push(sanitizeImagePart(item.base64, item.mimeType));
    }

    parts.push({
      text: `Сравни кандидатов на финальную обложку релиза "${metadata.mainArtists || 'Артист'} — ${metadata.releaseTitle || 'Релиз'}".
Оцени каждого по 4 критериям:
1) Безопасность модерации (нет рамок, логотипов, QR, разрядки текста вроде S H A M O N X E вместо SHAMONXE, запрещённых символов &, «», -, X, ()).
2) Читаемость и сила силуэта в маленькой миниатюре 64×64 px (плейлисты).
3) Художественная оригинальность и цельность композиции.
4) Техническая резкость и качество.

Верни winnerId (строго один из id: ${validIds.join(', ')}), общий вывод summary и рейтинг всех кандидатов от 1 до ${validIds.length}. Язык: русский.`,
    });

    try {
      const { data } = await generateStructuredGemini<{
        winnerId: string;
        summary: string;
        items: Array<Record<string, unknown>>;
      }>({
        ai,
        contents: { parts },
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
      });

      const safeWinner = validIds.includes(data.winnerId) ? data.winnerId : validIds[0];
      const rawItems = Array.isArray(data.items) ? data.items : [];
      const seenIds = new Set<string>();
      const normalizedItems: AiComparisonItem[] = [];
      for (let idx = 0; idx < rawItems.length; idx++) {
        const raw = rawItems[idx];
        if (!raw || typeof raw !== 'object') continue;
        const item = raw as Record<string, unknown>;
        const cid = typeof item.coverId === 'string' ? item.coverId : '';
        const matchedId = validIds.includes(cid) ? cid : validIds[idx] ?? '';
        if (!matchedId || seenIds.has(matchedId)) continue;
        seenIds.add(matchedId);
        const risk = item.moderationRisk;
        const moderationRisk: AiComparisonItem['moderationRisk'] =
          risk === 'low' || risk === 'medium' || risk === 'high' ? risk : 'medium';
        normalizedItems.push({
          coverId: matchedId,
          rank:
            typeof item.rank === 'number' && Number.isFinite(item.rank)
              ? Math.max(1, Math.round(item.rank))
              : normalizedItems.length + 1,
          score:
            typeof item.score === 'number' && Number.isFinite(item.score)
              ? Math.max(0, Math.min(100, Math.round(item.score)))
              : 50,
          moderationRisk,
          strengths: Array.isArray(item.strengths)
            ? item.strengths.filter((s): s is string => typeof s === 'string')
            : [],
          risks: Array.isArray(item.risks)
            ? item.risks.filter((s): s is string => typeof s === 'string')
            : [],
          thumbnailNote:
            typeof item.thumbnailNote === 'string'
              ? item.thumbnailNote
              : 'Оцените вручную в тесте 64×64 px.',
        });
      }
      // Guarantee every submitted candidate appears even if the model omitted one
      for (const vid of validIds) {
        if (!seenIds.has(vid)) {
          normalizedItems.push({
            coverId: vid,
            rank: normalizedItems.length + 1,
            score: 50,
            moderationRisk: 'medium',
            strengths: [],
            risks: ['Модель не вернула подробный комментарий по этому варианту.'],
            thumbnailNote: 'Оцените вручную в тесте 64×64 px.',
          });
        }
      }
      res.json({
        checkedAt: Date.now(),
        winnerId: safeWinner,
        summary: data.summary,
        items: normalizedItems,
      });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  /**
   * POST /api/upscale
   * Supports:
   * - External AI upscaler hook configured via EXTERNAL_UPSCALER_URL (SSRF-checked, no redirects, binary magic-byte verified)
   * - Optional `mode: 'gemini-enhance'` detail-enhancement pass when GEMINI_API_KEY is configured
   * When unconfigured, returns 501 so the client cleanly uses its built-in multi-step + unsharp pipeline.
   */
  router.post('/upscale', imageGenLimiter, async (req: Request, res: Response) => {
    const parsed = upscaleBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const MAX_UPSCALED_BYTES = 24 * 1024 * 1024;
    const { imageBase64, mimeType, targetSize, mode } = parsed.data;
    const upscalerUrl = serverConfig.externalUpscaler.url;

    // Optional explicit Gemini detail-enhancement pass (works whenever GEMINI_API_KEY has image access)
    if (mode === 'gemini-enhance') {
      const ai = getGeminiClient();
      if (!ai) {
        res.status(501).json({
          error:
            'GEMINI_API_KEY не задан. Для офлайн-масштабирования используется локальный многошаговый апскейл + unsharp mask.',
          fallback: 'local',
        });
        return;
      }

      const enhancePrompt =
        'Выполни аккуратную реставрацию и повышение микродетализации этой квадратной музыкальной обложки 1:1 full-bleed. ' +
        'Убери артефакты сжатия, лесенки и мыло, восстанови чёткие текстуры и естественную резкость краёв. ' +
        'Строго сохрани исходную композицию, объекты, пропорции, освещение и цветовую палитру без выдумывания новых элементов. ' +
        'НЕ добавляй текст, буквы, рамки, поля, логотипы или водяные знаки.';
      try {
        const out = await generateImageEditGemini({
          ai,
          images: [{ base64: imageBase64, mimeType }],
          prompt: enhancePrompt,
        });
        const rawB64 = out.dataUrl.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
        const decoded = Buffer.from(rawB64, 'base64');
        const verifiedMime = detectVerifiedRasterMime(decoded);
        if (!verifiedMime || decoded.length > MAX_UPSCALED_BYTES) {
          res.status(502).json({
            error: 'ИИ-модель вернула неподдерживаемый формат файла. Выполните локальный многошаговый апскейл.',
            fallback: 'local',
          });
          return;
        }
        res.json({
          dataUrl: `data:${verifiedMime};base64,${decoded.toString('base64')}`,
          method: 'gemini-enhance',
          provider: `Gemini (${out.modelUsed})`,
          note: out.textNote,
        });
        return;
      } catch (err) {
        const mapped = mapGeminiError(err);
        res.status(mapped.status === 404 || mapped.status === 403 ? 503 : mapped.status).json({
          error: `ИИ-детализация временно недоступна: ${mapped.message}`,
          fallback: 'local',
        });
        return;
      }
    }

    if (!upscalerUrl) {
      res.status(501).json({
        error:
          'Внешний AI-апскейлер не настроен (EXTERNAL_UPSCALER_URL). Используется локальный многошаговый апскейл + unsharp mask.',
        fallback: 'local',
      });
      return;
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), serverConfig.externalUpscaler.timeoutMs);
      let upstream: globalThis.Response;
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Accept: 'application/json, image/jpeg, image/png, image/webp',
        };
        if (serverConfig.externalUpscaler.token) {
          headers.Authorization = `Bearer ${serverConfig.externalUpscaler.token}`;
        }
        upstream = await fetch(upscalerUrl, {
          method: 'POST',
          headers,
          redirect: 'error',
          signal: controller.signal,
          body: JSON.stringify({ imageBase64, mimeType, targetSize }),
        });
      } finally {
        clearTimeout(timer);
      }

      if (!upstream.ok) {
        res.status(502).json({
          error: `Внешний апскейлер вернул ошибку (${upstream.status}). Выполните локальный многошаговый апскейл.`,
          fallback: 'local',
        });
        return;
      }

      const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
      if (contentType.startsWith('image/') && !contentType.includes('svg')) {
        const contentLen = Number(upstream.headers.get('content-length'));
        if (Number.isFinite(contentLen) && contentLen > MAX_UPSCALED_BYTES) {
          res.status(502).json({
            error: 'Внешний апскейлер вернул файл больше 24 МБ. Используйте локальный апскейл.',
            fallback: 'local',
          });
          return;
        }
        const buf = Buffer.from(await upstream.arrayBuffer());
        if (buf.length < 32 || buf.length > MAX_UPSCALED_BYTES) {
          res.status(502).json({
            error: 'Внешний апскейлер вернул некорректный файл. Используйте локальный апскейл.',
            fallback: 'local',
          });
          return;
        }
        const verifiedMime = detectVerifiedRasterMime(buf);
        if (!verifiedMime) {
          res.status(502).json({
            error: 'Внешний апскейлер вернул неподдерживаемый формат (допустимы только JPG, PNG, WEBP).',
            fallback: 'local',
          });
          return;
        }
        res.json({
          dataUrl: `data:${verifiedMime};base64,${buf.toString('base64')}`,
          method: 'external-ai',
        });
        return;
      }

      const json = (await upstream.json()) as { dataUrl?: unknown; imageBase64?: unknown };
      let candidateB64: string | null = null;
      if (typeof json.dataUrl === 'string') {
        const match = json.dataUrl
          .trim()
          .match(/^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
        if (match) candidateB64 = match[1].replace(/\s+/g, '');
      } else if (typeof json.imageBase64 === 'string' && json.imageBase64.length > 32) {
        const cleaned = json.imageBase64.replace(/\s+/g, '');
        if (/^[A-Za-z0-9+/=]+$/.test(cleaned)) candidateB64 = cleaned;
      }

      if (candidateB64 && candidateB64.length <= Math.ceil((MAX_UPSCALED_BYTES * 4) / 3) + 16) {
        const buf = Buffer.from(candidateB64, 'base64');
        const verifiedMime = detectVerifiedRasterMime(buf);
        if (verifiedMime && buf.length <= MAX_UPSCALED_BYTES) {
          res.json({
            dataUrl: `data:${verifiedMime};base64,${buf.toString('base64')}`,
            method: 'external-ai',
          });
          return;
        }
      }

      res.status(502).json({
        error: 'Внешний апскейлер вернул неожиданный или небезопасный формат ответа.',
        fallback: 'local',
      });
    } catch {
      res.status(503).json({
        error: 'Не удалось связаться с внешним AI-апскейлером. Используйте локальный апскейл.',
        fallback: 'local',
      });
    }
  });

  /**
   * POST /api/tmp-image & GET /api/tmp-image/:token
   * Short-lived (10 min TTL) raster image hosting used exclusively when passing
   * local cover images to external img2img fallbacks via public APP_URL.
   */
  router.post('/tmp-image', imageGenLimiter, (req: Request, res: Response) => {
    const parsed = tmpImageBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }
    const saved = saveTmpImageBase64(parsed.data.base64);
    if (!saved.ok) {
      res.status(400).json({ error: saved.error });
      return;
    }
    const publicOrigin = serverConfig.getPublicAppUrl();
    const relPath = `/api/tmp-image/${saved.token}`;
    res.json({
      token: saved.token,
      url: publicOrigin ? `${publicOrigin}${relPath}` : relPath,
      isPublic: Boolean(publicOrigin),
      expiresAt: saved.expiresAt,
      mimeType: saved.mimeType,
    });
  });

  router.get('/tmp-image/:token', (req: Request, res: Response) => {
    const token = String(req.params.token ?? '');
    const entry = getTmpImage(token);
    if (!entry) {
      res.status(404).json({ error: 'Временное изображение не найдено или срок действия (10 мин) истёк.' });
      return;
    }
    res.setHeader('Content-Type', entry.mimeType);
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', 'inline');
    res.send(entry.buffer);
  });

  /**
   * POST /api/blend-images
   * True neural blending of 2-3 album covers into one cohesive 1:1 full-bleed cover.
   * Primary: configured Gemini image model (default gemini-2.5-flash-image).
   * Fallback: Pollinations img2img (model=kontext) via short-lived APP_URL tmp-image tokens.
   */
  /**
   * POST /api/ai-fusion-plan
   * Real multimodal Gemini analysis of 2–6 weighted, role-assigned reference images.
   * Strictly separated from Canvas overlay; returns HTTP 503 if GEMINI_API_KEY is unset.
   */
  router.post('/ai-fusion-plan', aiLimiter, async (req: Request, res: Response) => {
    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'GEMINI_API_KEY не задан на сервере. Для AI Fusion анализа требуется серверный ключ Gemini (Manual Fusion и Pixel Morph работают офлайн).',
      });
      return;
    }

    const parsed = aiFusionPlanBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { images, goal, metadata } = parsed.data;
    const roleLabels: Record<string, string> = {
      composition: 'композиция и ракурс',
      subject: 'главный объект и силуэт',
      'color-light': 'цвет, палитра и свет',
      'style-texture': 'художественный стиль и фактура',
      atmosphere: 'атмосфера и глубина',
    };
    const totalW = images.reduce((acc, im) => acc + Math.max(0, im.weight), 0) || 1;
    const letters = 'ABCDEF';
    const refLines = images
      .map((im, idx) => {
        const pct = Math.round((Math.max(0, im.weight) / totalW) * 100);
        const rLabel = roleLabels[im.role] ?? 'общий референс';
        return `- Изображение ${letters[idx] ?? idx + 1} («${im.name || `Реф ${idx + 1}`}»): вес ${pct}%, роль — ${rLabel}`;
      })
      .join('\n');

    const prompt = `Ты — старший арт-директор музыкальных обложек (формат 1:1 full-bleed, без текста и рамок).
Проанализируй ${images.length} приложенных референсных изображений с учётом их ролей и весов влияния:
${refLines}

Релиз: ${metadata.mainArtists || '(не указан)'} — ${metadata.releaseTitle || '(без названия)'}.
Пожелание автора: ${goal || 'цельное, дорогое, бесшовное слияние без ощущения коллажа'}.

Верни структурированный план AI Fusion:
- summaryRu: 2–3 предложения, как объединятся референсы в единый художественный образ.
- compositionPlan: конкретный план композиции, перспективы и расположения главного объекта.
- lightingPlan: единый источник света, контраст, температура и глубина.
- palette: ровно 4 HEX-цвета (#RRGGBB) от тёмного фона к светлому акценту.
- unifiedPromptRu: готовый подробный промпт на русском для image-to-image слияния (строго без текста, букв, рамок, логотипов).
- unifiedPromptEn: точный английский промпт для image-to-image генерации (strictly 1:1 full-bleed, no text, no letters, no borders, no logos, no collage seams).
- warnings: 0–3 коротких предупреждения о возможных конфликтах (например, разная перспектива, конфликтующие цвета, риск муара или артефактов текста на исходнике).`;

    const parts: GeminiContentPart[] = images.map((im) =>
      sanitizeImagePart(im.base64, im.mimeType)
    );
    parts.push({ text: prompt });

    try {
      const { data, modelUsed } = await generateStructuredGemini<
        Omit<AiFusionPlanResponse, 'modelUsed'>
      >({
        ai,
        contents: { parts },
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summaryRu: { type: Type.STRING },
            compositionPlan: { type: Type.STRING },
            lightingPlan: { type: Type.STRING },
            palette: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            unifiedPromptRu: { type: Type.STRING },
            unifiedPromptEn: { type: Type.STRING },
            warnings: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
          },
          required: [
            'summaryRu',
            'compositionPlan',
            'lightingPlan',
            'palette',
            'unifiedPromptRu',
            'unifiedPromptEn',
            'warnings',
          ],
        },
      });

      const rawPal = Array.isArray(data.palette) ? data.palette : [];
      const palette: [string, string, string, string] = [
        safeHex(rawPal[0], '#0E121A'),
        safeHex(rawPal[1], '#243447'),
        safeHex(rawPal[2], '#5A7FA3'),
        safeHex(rawPal[3], '#EAEFF5'),
      ];

      const responsePayload: AiFusionPlanResponse = {
        summaryRu: String(data.summaryRu ?? '').trim(),
        compositionPlan: String(data.compositionPlan ?? '').trim(),
        lightingPlan: String(data.lightingPlan ?? '').trim(),
        palette,
        unifiedPromptRu: String(data.unifiedPromptRu ?? '').trim(),
        unifiedPromptEn: String(data.unifiedPromptEn ?? '').trim(),
        warnings: Array.isArray(data.warnings)
          ? data.warnings.map((w) => String(w)).filter(Boolean).slice(0, 4)
          : [],
        modelUsed,
      };
      res.json(responsePayload);
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status).json({ error: mapped.message });
    }
  });

  router.post('/blend-images', imageGenLimiter, async (req: Request, res: Response) => {
    const parsed = blendImagesBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const { images, balance, goal, mode, transferMode, customPrompt } = parsed.data;
    const balances = mode === 'series' ? [25, 50, 75] : [Math.round(balance)];
    const goalText = goal.trim();
    const hasCustomWeights = images.some(
      (im) => typeof im.weight === 'number' || typeof im.role === 'string'
    );
    const roleRu: Record<string, string> = {
      composition: 'композиция и ракурс',
      subject: 'главный объект и силуэт',
      'color-light': 'цвет и освещение',
      'style-texture': 'стиль и фактура',
      atmosphere: 'атмосфера и фон',
    };

    const buildRuBlendPrompt = (bWeight: number) => {
      if (customPrompt.trim() && mode === 'single') {
        return (
          `${customPrompt.trim()} ` +
          `Строго квадрат 1:1 full-bleed, цельная бесшовная работа без текста, букв, рамок, белых полей, логотипов и водяных знаков.`
        );
      }
      if (hasCustomWeights && (images.length > 2 || mode === 'single')) {
        const letters = 'ABCDEF';
        const total =
          images.reduce((acc, im) => acc + Math.max(0, im.weight ?? 50), 0) || 1;
        const spec = images
          .map((im, i) => {
            const pct = Math.round((Math.max(0, im.weight ?? 50) / total) * 100);
            const r = im.role ? roleRu[im.role] ?? im.role : 'визуальный вклад';
            return `${letters[i] ?? i + 1} (${pct}% — ${r})`;
          })
          .join('; ');
        const goalPart = goalText ? ` Пожелание автора: ${goalText}.` : '';
        return (
          `Объедини ${images.length} изображений в ОДНУ квадратную музыкальную обложку 1:1 full-bleed с весами влияния: ${spec}.${goalPart} ` +
          `Сделай цельную бесшовную работу с единым светом и перспективой, без видимых швов коллажа. ` +
          `Строго без текста, букв, рамок, белых полей, логотипов и водяных знаков.`
        );
      }
      const aWeight = 100 - bWeight;
      const thirdPart =
        images.length >= 3
          ? ' Остальные изображения используй как деликатную вторичную фактуру и атмосферный акцент.'
          : '';
      const goalPart = goalText ? ` Пожелание автора: ${goalText}.` : '';
      const transferDirective =
        transferMode === 'style'
          ? `Сохрани главный сюжет, ракурс и композицию изображения A (${aWeight}%), но полностью перенеси художественный стиль, манеру, зерно и фактуру с изображения B (интенсивность ${bWeight}%).`
          : transferMode === 'lighting'
          ? `Сохрани геометрию и объекты изображения A, но перенеси освещение, цветовую палитру, контраст и атмосферу с изображения B (интенсивность ${bWeight}%).`
          : transferMode === 'object'
          ? `Интегрируй ключевой объект/силуэт с изображения B в сцену, свет и перспективу изображения A (влияние B = ${bWeight}%), выровняв тени и цветокоррекцию.`
          : `композиция и главный силуэт от A (вес ${aWeight}%), палитра, свет и фактура от B (влияние B = ${bWeight}%).`;
      return (
        `Объедини изображения в ОДНУ квадратную музыкальную обложку 1:1 full-bleed: ` +
        `${transferDirective}` +
        `${thirdPart}${goalPart} ` +
        `Сделай цельную бесшовную работу без видимых швов коллажа. ` +
        `Строго без текста, букв, рамок, белых полей, логотипов и водяных знаков.`
      );
    };

    const items: NeuralBlendResultItem[] = [];
    const partialErrors: Array<{ balance: number; error: string }> = [];
    let geminiFailReason: string | null = null;
    let geminiStatus = 0;

    // 1. Primary path: Gemini image model
    const ai = getGeminiClient();
    if (ai) {
      for (const bWeight of balances) {
        try {
          const out = await generateImageEditGemini({
            ai,
            images: images.map((im) => ({ base64: im.base64, mimeType: im.mimeType })),
            prompt: buildRuBlendPrompt(bWeight),
          });
          items.push({
            balance: bWeight,
            label: `${100 - bWeight}% A / ${bWeight}% B`,
            dataUrl: out.dataUrl,
            mimeType: out.mimeType,
            width: 1024,
            height: 1024,
            provider: `Gemini (${out.modelUsed})`,
            hasProviderBadge: false,
            note: out.textNote,
          });
        } catch (err) {
          const mapped = mapGeminiError(err);
          geminiStatus = mapped.status;
          geminiFailReason =
            err instanceof Error && err.message.startsWith('MODEL_NO_IMAGE')
              ? `Модель ${serverConfig.gemini.imageModel} не вернула картинку для этого ключа.`
              : mapped.message;
          partialErrors.push({ balance: bWeight, error: geminiFailReason });
          // Stop looping Gemini immediately on hard unavailability / quota / permission errors
          if (items.length === 0 && (mapped.status === 403 || mapped.status === 404 || mapped.status === 429)) {
            break;
          }
        }
      }

      if (items.length > 0) {
        const payload: NeuralBlendResponse = {
          mode,
          provider: `Gemini (${serverConfig.gemini.imageModel})`,
          usedFallback: false,
          items,
          ...(partialErrors.length > 0 ? { partialErrors } : {}),
        };
        res.json(payload);
        return;
      }
    } else {
      geminiFailReason = 'GEMINI_API_KEY не задан на сервере.';
    }

    // 2. Fallback path: Pollinations img2img (model=kontext) via temporary public APP_URL images
    const publicOrigin = serverConfig.getPublicAppUrl();
    if (publicOrigin) {
      const tmpUrls: string[] = [];
      for (const img of images) {
        const saved = saveTmpImageBase64(img.base64);
        if (saved.ok) {
          tmpUrls.push(`${publicOrigin}/api/tmp-image/${saved.token}`);
        }
      }

      if (tmpUrls.length >= 2) {
        const enGoal = goalText
          ? await buildCleanEnglishImagePrompt(goalText, null)
          : 'cinematic cohesive fine-art album cover blend';
        // Free Pollinations enforces ~45s cooldown per call, so try primary target balance first
        const tryBalances = mode === 'series' ? [50] : balances;
        let lastPollErr: { status: 429 | 503; error: string; retryAfterSec: number } | null = null;

        for (const bWeight of tryBalances) {
          const kontextPrompt =
            `Seamlessly fuse the reference images into ONE unified square 1:1 full-bleed album cover. ` +
            `Composition and silhouette from first image (${100 - bWeight}%), color palette, mood and texture from second image (${bWeight}%). ` +
            `${enGoal}. Strictly no text, no letters, no border, no frame, no logos, no watermark.`;
          const pollRes = await blendWithPollinationsKontext({
            imageUrls: tmpUrls,
            prompt: kontextPrompt,
          });
          if (pollRes.ok) {
            items.push({
              balance: bWeight,
              label: `${100 - bWeight}% A / ${bWeight}% B`,
              dataUrl: pollRes.dataUrl,
              mimeType: pollRes.mimeType,
              width: pollRes.width,
              height: pollRes.height,
              provider: 'Pollinations Kontext (fallback)',
              hasProviderBadge: true,
              note:
                mode === 'series'
                  ? 'Бесплатный резервный канал ограничил серию 1 кадром (50/50) из-за лимита ~45 сек.'
                  : undefined,
            });
          } else {
            lastPollErr = pollRes;
          }
        }

        if (items.length > 0) {
          const payload: NeuralBlendResponse = {
            mode,
            provider: 'Pollinations Kontext (fallback)',
            usedFallback: true,
            items,
            ...(mode === 'series'
              ? {
                  partialErrors: [
                    {
                      balance: 25,
                      error: 'В резервном канале Pollinations серия ограничена лимитом 1 кадр / 45 сек.',
                    },
                  ],
                }
              : {}),
          };
          res.json(payload);
          return;
        }

        const retrySec = lastPollErr?.retryAfterSec ?? 45;
        res.status(lastPollErr?.status ?? 503).json({
          error:
            `Нейрослияние временно недоступно. ` +
            `${geminiFailReason ? `Gemini: ${geminiFailReason} ` : ''}` +
            `Резервный Pollinations Kontext: ${lastPollErr?.error ?? 'не ответил'}. ` +
            `Вы можете мгновенно объединить обложки в Canvas-гибриде.`,
          retryAfterSec: retrySec,
          fallbackToCanvas: true,
        });
        return;
      }
    }

    // 3. Honest fallback response directing user to local Canvas hybrid studio
    const httpStatus = geminiStatus === 429 ? 429 : 503;
    res.status(httpStatus).json({
      error:
        `Нейрослияние недоступно: ${geminiFailReason || 'image-модель не отвечает'}` +
        (!publicOrigin
          ? ' Резервный Pollinations Kontext требует публичный APP_URL.'
          : '') +
        ' Используйте мгновенный Canvas-гибрид (работает без ключа и сети).',
      retryAfterSec: geminiStatus === 429 ? 45 : 15,
      fallbackToCanvas: true,
    });
  });

  /**
   * POST /api/clean-cover
   * Optional AI cleanup removing extraneous text, watermarks, or logos from a cover image.
   */
  router.post('/clean-cover', imageGenLimiter, async (req: Request, res: Response) => {
    const parsed = cleanCoverBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Для ИИ-удаления текста и логотипов нужен GEMINI_API_KEY с доступом к image-модели. Вы можете обрезать подпись у края ползунком «Срез внешней рамки».',
        retryAfterSec: 0,
      });
      return;
    }

    const extra = parsed.data.instruction ? ` Дополнительно: ${parsed.data.instruction}.` : '';
    const prompt =
      `Аккуратно удали с этой квадратной музыкальной обложки весь лишний текст, надписи, логотипы, ` +
      `водяные знаки, значки аудиоформатов, QR-коды и ссылки. Восстанови фон и фактуру максимально естественно, ` +
      `сохраняя исходную композицию, цвета и освещение 1:1 full-bleed без рамок.${extra}`;

    try {
      const out = await generateImageEditGemini({
        ai,
        images: [{ base64: parsed.data.imageBase64, mimeType: parsed.data.mimeType }],
        prompt,
      });
      res.json({
        dataUrl: out.dataUrl,
        mimeType: out.mimeType,
        provider: `Gemini (${out.modelUsed})`,
        note: out.textNote,
      });
    } catch (err) {
      const mapped = mapGeminiError(err);
      res.status(mapped.status === 404 || mapped.status === 403 ? 503 : mapped.status).json({
        error:
          `Не удалось очистить обложку через image-модель (${serverConfig.gemini.imageModel}): ${mapped.message} ` +
          `Если логотип находится у края, используйте «Срез внешней рамки» (работает офлайн).`,
        retryAfterSec: mapped.status === 429 ? 45 : 15,
      });
    }
  });

  /**
   * POST /api/refine-cover
   * AI-driven iterative refinement, style/lighting/object reference transfer, and optional masked regional editing.
   * Primary: server-side Gemini image model. Fallback (when no mask & public APP_URL): Pollinations Kontext.
   */
  router.post('/refine-cover', imageGenLimiter, async (req: Request, res: Response) => {
    const parsed = refineCoverBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({ error: formatZodError(parsed.error) });
      return;
    }

    const {
      imageBase64,
      mimeType,
      referenceBase64,
      referenceMimeType,
      maskBase64,
      instruction,
      mode,
      strength,
      preserveComposition,
      keepNoText,
    } = parsed.data;

    const inputImages: Array<{ base64: string; mimeType: string }> = [
      { base64: imageBase64, mimeType },
    ];
    let refIndexNote = '';
    if (referenceBase64) {
      inputImages.push({ base64: referenceBase64, mimeType: referenceMimeType });
      refIndexNote = ' Второе изображение — референс стиля, цвета, освещения или объекта.';
    }
    let maskIndexNote = '';
    if (maskBase64) {
      inputImages.push({ base64: maskBase64, mimeType: 'image/png' });
      const posLabel = referenceBase64 ? 'Третье' : 'Второе';
      maskIndexNote = ` ${posLabel} изображение — маска редактирования: вноси основные изменения ТОЛЬКО в области, закрашенные белым; чёрные области оставь нетронутыми и плавно сведи края.`;
    }

    const modeHint =
      mode === 'style-transfer'
        ? 'Перенеси художественный стиль и фактуру с референса на исходную обложку.'
        : mode === 'lighting'
        ? 'Переработай освещение, цветовую температуру, тени и атмосферу кадра.'
        : mode === 'object-edit'
        ? 'Аккуратно добавь, замени или скорректируй объект с естественными тенями и перспективой.'
        : mode === 'inpaint'
        ? 'Локально перерисуй выделенный маской участок, гармонично вписав его в фон.'
        : 'Улучши художественную выразительность, свет, глубину и детализацию исходной обложки.';

    const ruPrompt =
      `Доработай первое изображение — квадратную музыкальную обложку 1:1 full-bleed. ` +
      `${modeHint}${refIndexNote}${maskIndexNote} ` +
      `${
        preserveComposition
          ? 'Сохрани узнаваемую композицию и главный силуэт исходника.'
          : 'Допустимо смело переосмыслить композицию.'
      } ` +
      `Сила изменений: ${Math.round(strength)}% (15% — деликатная полировка, 90% — глубокая переработка). ` +
      `Задание автора: ${instruction}. ` +
      `${
        keepNoText
          ? 'Строго НЕ добавляй текст, буквы, логотипы, рамки, белые поля, стикеры или водяные знаки.'
          : 'Без рамок, белых полей и водяных знаков.'
      }`;

    let geminiFailReason: string | null = null;
    let geminiStatus = 0;

    // 1. Primary path: Gemini image model
    const ai = getGeminiClient();
    if (ai) {
      try {
        const out = await generateImageEditGemini({
          ai,
          images: inputImages,
          prompt: ruPrompt,
        });
        const payload: RefineCoverResponse = {
          dataUrl: out.dataUrl,
          mimeType: out.mimeType,
          width: 1024,
          height: 1024,
          provider: `Gemini (${out.modelUsed})`,
          usedFallback: false,
          hasProviderBadge: false,
          note: out.textNote,
        };
        res.json(payload);
        return;
      } catch (err) {
        const mapped = mapGeminiError(err);
        geminiStatus = mapped.status;
        geminiFailReason = mapped.message;
      }
    } else {
      geminiFailReason = 'GEMINI_API_KEY не задан на сервере.';
    }

    // 2. Fallback path: Pollinations Kontext (only without pixel mask, requires public APP_URL)
    const publicOrigin = serverConfig.getPublicAppUrl();
    if (publicOrigin && !maskBase64) {
      const savedBase = saveTmpImageBase64(imageBase64);
      const urls: string[] = [];
      if (savedBase.ok) urls.push(`${publicOrigin}/api/tmp-image/${savedBase.token}`);
      if (referenceBase64) {
        const savedRef = saveTmpImageBase64(referenceBase64);
        if (savedRef.ok) urls.push(`${publicOrigin}/api/tmp-image/${savedRef.token}`);
      }

      if (urls.length >= 1) {
        const enInstruction = await buildCleanEnglishImagePrompt(instruction, null);
        const kontextPrompt =
          `Refine this 1:1 full-bleed music album cover. ${enInstruction}. ` +
          `${preserveComposition ? 'Preserve main framing and silhouette.' : ''} ` +
          `Change strength ${Math.round(strength)}%. ` +
          `${keepNoText ? 'Strictly no text, no letters, no logos, no border, no watermark.' : 'No borders or watermark.'}`;

        const pollRes = await blendWithPollinationsKontext({
          imageUrls: urls,
          prompt: kontextPrompt,
        });
        if (pollRes.ok) {
          const payload: RefineCoverResponse = {
            dataUrl: pollRes.dataUrl,
            mimeType: pollRes.mimeType,
            width: pollRes.width,
            height: pollRes.height,
            provider: 'Pollinations Kontext (fallback)',
            usedFallback: true,
            hasProviderBadge: true,
          };
          res.json(payload);
          return;
        }

        res.status(pollRes.status).json({
          error:
            `ИИ-доработка временно недоступна. Gemini: ${geminiFailReason}. ` +
            `Резервный Pollinations Kontext: ${pollRes.error}`,
          retryAfterSec: pollRes.retryAfterSec,
        });
        return;
      }
    }

    res.status(geminiStatus === 429 ? 429 : 503).json({
      error:
        `Не удалось выполнить ИИ-доработку (${serverConfig.gemini.imageModel}): ${geminiFailReason || 'модель не ответила'}. ` +
        `${maskBase64 ? 'Локальная правка по маске требует активной image-модели Gemini.' : 'Попробуйте позже или используйте офлайн-инструменты «Гибрида».'}`,
      retryAfterSec: geminiStatus === 429 ? 45 : 15,
    });
  });

  return router;
}
