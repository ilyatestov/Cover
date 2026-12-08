import type {
  AiArtDirectionResponse,
  AiComparisonVerdict,
  AiConceptExpansionResponse,
  AiFusionPlanResponse,
  AiFusionRole,
  AiHybridRecipeResponse,
  AiModerationResult,
  CleanCoverResponse,
  ConceptStyleId,
  FreeImageGenerationResponse,
  HealthResponse,
  NeuralBlendMode,
  NeuralBlendResponse,
  NeuralTransferMode,
  PhotoSizeOption,
  ProceduralStyle,
  RefineCoverResponse,
  RefineMode,
  ReleaseMetadata,
} from '../types/cover';

export type {
  AiArtDirectionResponse,
  AiHybridRecipeResponse,
  FreeImageGenerationResponse,
  HealthResponse,
};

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

export async function fetchApiHealth(): Promise<HealthResponse> {
  const res = await fetch('/api/health', { headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error('Сервер недоступен.');
  }
  return data as HealthResponse;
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

export async function requestAiConceptExpansion(payload: {
  prompt: string;
  styles: ConceptStyleId[];
  metadata: ReleaseMetadata;
  referenceHint?: string;
}): Promise<AiConceptExpansionResponse> {
  return postJson<AiConceptExpansionResponse>('/api/expand-concepts', payload);
}

export async function requestAiHybridRecipe(payload: {
  images: Array<{ id: string; name: string; base64: string; mimeType: string }>;
  goal: string;
  metadata: ReleaseMetadata;
}): Promise<AiHybridRecipeResponse> {
  return postJson<AiHybridRecipeResponse>('/api/hybrid-recipe', payload);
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
  size?: PhotoSizeOption;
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

/**
 * Optional external AI upscaler / Gemini detail-enhancement hook (/api/upscale).
 * Returns null cleanly when unconfigured (HTTP 501).
 */
export async function requestExternalUpscale(payload: {
  imageBase64: string;
  mimeType: string;
  targetSize: number;
  mode?: 'auto' | 'external' | 'gemini-enhance';
}): Promise<{ dataUrl: string; method: 'external-ai' | 'gemini-enhance'; provider?: string } | null> {
  const res = await requestAiUpscaleDetailed(payload);
  if (!res.ok) return null;
  return { dataUrl: res.dataUrl, method: res.method, provider: res.provider };
}

export async function requestAiUpscaleDetailed(payload: {
  imageBase64: string;
  mimeType: string;
  targetSize: number;
  mode?: 'auto' | 'external' | 'gemini-enhance';
}): Promise<
  | { ok: true; dataUrl: string; method: 'external-ai' | 'gemini-enhance'; provider?: string }
  | { ok: false; error: string; isNotConfigured: boolean }
> {
  try {
    const res = await fetch('/api/upscale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => null);
    if (res.status === 501) {
      return {
        ok: false,
        error:
          data?.error ||
          'Внешний AI-апскейлер не настроен. Используйте локальный многошаговый апскейл.',
        isNotConfigured: true,
      };
    }
    if (!res.ok || typeof data?.dataUrl !== 'string') {
      return {
        ok: false,
        error: data?.error || `AI-апскейл недоступен (${res.status}).`,
        isNotConfigured: false,
      };
    }
    const method: 'external-ai' | 'gemini-enhance' =
      data.method === 'gemini-enhance' ? 'gemini-enhance' : 'external-ai';
    return {
      ok: true,
      dataUrl: data.dataUrl,
      method,
      provider: typeof data.provider === 'string' ? data.provider : undefined,
    };
  } catch {
    return {
      ok: false,
      error: 'Нет связи с сервером AI-апскейла. Используйте локальный многошаговый апскейл.',
      isNotConfigured: false,
    };
  }
}

export class NeuralBlendError extends Error {
  retryAfterSec: number;
  fallbackToCanvas: boolean;
  constructor(message: string, retryAfterSec = 0, fallbackToCanvas = true) {
    super(message);
    this.name = 'NeuralBlendError';
    this.retryAfterSec = retryAfterSec;
    this.fallbackToCanvas = fallbackToCanvas;
  }
}

export async function requestAiFusionPlan(payload: {
  images: Array<{
    id?: string;
    name?: string;
    base64: string;
    mimeType: string;
    weight: number;
    role: AiFusionRole;
  }>;
  goal?: string;
  metadata: ReleaseMetadata;
}): Promise<AiFusionPlanResponse> {
  return postJson<AiFusionPlanResponse>('/api/ai-fusion-plan', payload);
}

export async function requestNeuralBlend(payload: {
  images: Array<{
    id?: string;
    name?: string;
    base64: string;
    mimeType: string;
    weight?: number;
    role?: AiFusionRole;
  }>;
  balance: number;
  goal?: string;
  mode: NeuralBlendMode;
  transferMode?: NeuralTransferMode;
  customPrompt?: string;
}): Promise<NeuralBlendResponse> {
  const res = await fetch('/api/blend-images', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ error: 'Некорректный ответ сервера.' }));
  if (!res.ok) {
    throw new NeuralBlendError(
      data?.error || `Ошибка нейрослияния (${res.status})`,
      Number(data?.retryAfterSec) || 0,
      data?.fallbackToCanvas !== false
    );
  }
  return data as NeuralBlendResponse;
}

export async function requestCleanCover(payload: {
  imageBase64: string;
  mimeType: string;
  instruction?: string;
}): Promise<CleanCoverResponse> {
  const res = await fetch('/api/clean-cover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({ error: 'Некорректный ответ сервера.' }));
  if (!res.ok) {
    const retry = Number(data?.retryAfterSec);
    const suffix = Number.isFinite(retry) && retry > 0 ? ` (повтор через ~${retry} сек)` : '';
    throw new Error(`${data?.error || `Ошибка очистки (${res.status})`}${suffix}`);
  }
  return data as CleanCoverResponse;
}

export async function requestRefineCover(
  payload: {
    imageBase64: string;
    mimeType: string;
    referenceBase64?: string;
    referenceMimeType?: string;
    maskBase64?: string;
    instruction: string;
    mode?: RefineMode;
    strength?: number;
    preserveComposition?: boolean;
    keepNoText?: boolean;
  },
  signal?: AbortSignal
): Promise<RefineCoverResponse> {
  const res = await fetch('/api/refine-cover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  const data = await res.json().catch(() => ({ error: 'Некорректный ответ сервера.' }));
  if (!res.ok) {
    const retry = Number(data?.retryAfterSec);
    const suffix = Number.isFinite(retry) && retry > 0 ? ` (повтор через ~${retry} сек)` : '';
    throw new Error(`${data?.error || `Ошибка доработки (${res.status})`}${suffix}`);
  }
  return data as RefineCoverResponse;
}
