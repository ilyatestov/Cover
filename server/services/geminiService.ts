import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { GenerateContentParameters, Schema } from '@google/genai';
import { serverConfig } from '../config.ts';

export interface InlineImagePart {
  inlineData: {
    mimeType: string;
    data: string;
  };
}

export type GeminiContentPart = { text: string } | InlineImagePart;

export function getGeminiClient(): GoogleGenAI | null {
  const apiKey = serverConfig.gemini.getApiKey();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isAiConfigured(): boolean {
  return Boolean(serverConfig.gemini.getApiKey());
}

export function mapGeminiError(err: unknown): { status: number; message: string } {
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
        'Превышен лимит запросов Gemini API. Подождите минуту или используйте локальный режим без лимитов.',
    };
  }
  if (/503|UNAVAILABLE|high demand|overloaded|TIMEOUT/i.test(raw)) {
    return {
      status: 503,
      message:
        'ИИ-модель временно перегружена. Повторите запрос через несколько секунд — локальный генератор, гибрид и проверка правил работают мгновенно.',
    };
  }
  if (/404|NOT_FOUND/i.test(raw)) {
    return {
      status: 404,
      message: `Настроенная модель (${serverConfig.gemini.primaryModel}) временно недоступна.`,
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

function resolveThinkingConfig(model: string): { thinkingLevel: ThinkingLevel } | undefined {
  const lower = model.toLowerCase();
  if (lower.startsWith('gemini-4-')) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  if (lower.includes('flash-lite') && lower.startsWith('gemini-3')) {
    return { thinkingLevel: ThinkingLevel.MINIMAL };
  }
  if (lower.startsWith('gemini-3')) {
    return { thinkingLevel: ThinkingLevel.LOW };
  }
  return undefined;
}

function parseJsonSafe<T>(text: string | undefined): T {
  if (!text) throw new Error('Пустой ответ модели.');
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  return JSON.parse(cleaned) as T;
}

function buildModelChain(): string[] {
  const primary = serverConfig.gemini.primaryModel;
  const fallback = serverConfig.gemini.fallbackModel;
  if (!fallback || fallback === primary) return [primary];
  return [primary, fallback];
}

async function runWithModelFailover(
  ai: GoogleGenAI,
  buildParams: (model: string) => GenerateContentParameters,
  timeoutMs: number
) {
  const chain = buildModelChain();
  let lastErr: unknown;

  for (let i = 0; i < chain.length; i++) {
    const model = chain[i];
    try {
      return await withTimeout(ai.models.generateContent(buildParams(model)), timeoutMs);
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      const canFallback =
        /503|429|404|UNAVAILABLE|high demand|overloaded|TIMEOUT|ETIMEDOUT|ECONNRESET/i.test(msg);
      if (!canFallback || i === chain.length - 1) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  throw lastErr;
}

/**
 * Single shared helper for all structured JSON Gemini API calls across routes.
 * Applies strict responseSchema, per-model thinkingLevel, timeouts, and automatic failover.
 */
export async function generateStructuredGemini<T>(options: {
  ai: GoogleGenAI;
  contents: string | { parts: GeminiContentPart[] };
  responseSchema: Schema;
  systemInstruction?: string;
  timeoutMs?: number;
}): Promise<{ data: T; modelUsed: string }> {
  const timeoutMs = options.timeoutMs ?? serverConfig.gemini.timeoutMs;
  let modelUsed = serverConfig.gemini.primaryModel;

  const response = await runWithModelFailover(
    options.ai,
    (model) => {
      modelUsed = model;
      const thinkingConfig = resolveThinkingConfig(model);
      return {
        model,
        contents: options.contents,
        config: {
          ...(options.systemInstruction ? { systemInstruction: options.systemInstruction } : {}),
          ...(thinkingConfig ? { thinkingConfig } : {}),
          responseMimeType: 'application/json',
          responseSchema: options.responseSchema,
        },
      };
    },
    timeoutMs
  );

  return {
    data: parseJsonSafe<T>(response.text),
    modelUsed,
  };
}

export function sanitizeImagePart(base64: string, mimeType: string): InlineImagePart {
  const cleanedData = base64
    .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
    .replace(/\s+/g, '');
  const lowerMime = (mimeType || 'image/jpeg').trim().toLowerCase();
  const safeMime =
    lowerMime === 'image/png' || lowerMime === 'image/webp' || lowerMime === 'image/jpeg'
      ? lowerMime
      : 'image/jpeg';
  return {
    inlineData: {
      mimeType: safeMime,
      data: cleanedData,
    },
  };
}

/**
 * Shared plain-text Gemini call helper (used e.g. for fast prompt translation).
 */
export async function generateTextGemini(options: {
  ai: GoogleGenAI;
  prompt: string;
  timeoutMs?: number;
}): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 6500;
  const response = await runWithModelFailover(
    options.ai,
    (model) => {
      const thinkingConfig = resolveThinkingConfig(model);
      return {
        model,
        contents: options.prompt,
        config: thinkingConfig ? { thinkingConfig } : undefined,
      };
    },
    timeoutMs
  );
  return (response.text ?? '').trim();
}

export interface GeminiImageOutput {
  dataUrl: string;
  mimeType: string;
  textNote?: string;
  modelUsed: string;
}

/**
 * Calls the configured Gemini image editing/blending model (default GEMINI_IMAGE_MODEL)
 * passing 1-3 inline image parts + prompt, returning the first generated inlineData image part.
 */
export async function generateImageEditGemini(options: {
  ai: GoogleGenAI;
  images: Array<{ base64: string; mimeType: string }>;
  prompt: string;
  timeoutMs?: number;
}): Promise<GeminiImageOutput> {
  const model = serverConfig.gemini.imageModel;
  const timeoutMs = options.timeoutMs ?? serverConfig.gemini.imageTimeoutMs;
  const parts: GeminiContentPart[] = [
    ...options.images.map((img) => sanitizeImagePart(img.base64, img.mimeType)),
    { text: options.prompt },
  ];

  const response = await withTimeout(
    options.ai.models.generateContent({
      model,
      contents: { parts },
      config: {
        responseModalities: ['IMAGE', 'TEXT'],
        imageConfig: {
          aspectRatio: '1:1',
        },
      },
    }),
    timeoutMs
  );

  let imageData: string | null = null;
  let imageMime = 'image/png';
  let textNote = '';

  const candidateParts = response.candidates?.[0]?.content?.parts ?? [];
  for (const part of candidateParts) {
    if (part.inlineData?.data && !imageData) {
      imageData = part.inlineData.data;
      imageMime = part.inlineData.mimeType || 'image/png';
    } else if (part.text) {
      textNote += `${part.text} `;
    }
  }

  if (!imageData) {
    throw new Error('MODEL_NO_IMAGE: Модель не вернула изображение в ответе.');
  }

  return {
    dataUrl: `data:${imageMime};base64,${imageData}`,
    mimeType: imageMime,
    textNote: textNote.trim() || undefined,
    modelUsed: model,
  };
}

