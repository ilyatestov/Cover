import type {
  AiComparisonVerdict,
  AiModerationResult,
  HybridLayout,
  ProceduralStyle,
  ReleaseMetadata,
  SafeBlendMode,
  TypographyPlacement,
} from '../types/cover';

export interface AiArtDirectionResponse {
  style: ProceduralStyle;
  palette: [string, string, string, string];
  moodLabel: string;
  grain: number;
  contrast: number;
  complexity: number;
  focalX: number;
  focalY: number;
  vignette: number;
  svgOverlay: string;
  svgBlendMode: 'screen' | 'overlay' | 'soft-light' | 'lighten' | 'multiply';
  svgOpacity: number;
  typographyPlacement: TypographyPlacement;
  artDirectionNote: string;
  externalPromptEn: string;
  externalPromptRu: string;
}

export interface AiHybridRecipeResponse {
  layout: HybridLayout;
  blendMode: SafeBlendMode;
  balance: number;
  feather: number;
  splitAngle: number;
  portalSize: number;
  grain: number;
  contrast: number;
  saturation: number;
  vignette: number;
  typographyPlacement: TypographyPlacement;
  aiNote: string;
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: 'Некорректный ответ сервера.' }));
  if (!res.ok) {
    throw new Error(data?.error || `Ошибка сервера (${res.status})`);
  }
  return data as T;
}

export async function requestAiModeration(payload: {
  imageBase64: string;
  mimeType: string;
  metadata: ReleaseMetadata;
  manualCoverText: string;
}): Promise<AiModerationResult> {
  return postJson<AiModerationResult>('/api/analyze-cover', payload);
}

export async function requestAiArtDirection(payload: {
  prompt: string;
  preferredStyle?: ProceduralStyle | null;
  metadata: ReleaseMetadata;
}): Promise<AiArtDirectionResponse> {
  return postJson<AiArtDirectionResponse>('/api/generate-direction', payload);
}

export async function requestAiHybridRecipe(payload: {
  images: Array<{ id: string; name: string; base64: string; mimeType: string }>;
  goal: string;
  metadata: ReleaseMetadata;
}): Promise<AiHybridRecipeResponse> {
  return postJson<AiHybridRecipeResponse>('/api/hybrid-recipe', payload);
}

export interface FreeImageGenerationResponse {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  seed: number;
  englishPrompt: string;
  provider: string;
  hasProviderBadge: boolean;
}

export class FreeImageRateLimitError extends Error {
  retryAfterSec: number;
  directUrl?: string;
  englishPrompt?: string;
  constructor(
    message: string,
    retryAfterSec: number,
    directUrl?: string,
    englishPrompt?: string
  ) {
    super(message);
    this.name = 'FreeImageRateLimitError';
    this.retryAfterSec = retryAfterSec;
    this.directUrl = directUrl;
    this.englishPrompt = englishPrompt;
  }
}

export async function requestFreeImageGeneration(payload: {
  prompt: string;
  styleHint?: ProceduralStyle | null;
  seed?: number;
}): Promise<FreeImageGenerationResponse> {
  const res = await fetch('/api/generate-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ error: 'Некорректный ответ сервера.' }));
  if (!res.ok) {
    if (res.status === 429 || res.status === 503) {
      throw new FreeImageRateLimitError(
        data?.error || 'Бесплатный генератор временно занят. Попробуйте чуть позже.',
        Number(data?.retryAfterSec) || 15,
        typeof data?.directUrl === 'string' ? data.directUrl : undefined,
        typeof data?.englishPrompt === 'string' ? data.englishPrompt : undefined
      );
    }
    throw new Error(data?.error || `Ошибка генерации (${res.status})`);
  }
  return data as FreeImageGenerationResponse;
}

export async function requestAiCompareCovers(payload: {
  covers: Array<{
    id: string;
    name: string;
    base64: string;
    mimeType: string;
    width: number;
    height: number;
    ruleFailCount: number;
    coverText: string;
  }>;
  metadata: ReleaseMetadata;
}): Promise<AiComparisonVerdict> {
  return postJson<AiComparisonVerdict>('/api/compare-covers', payload);
}
