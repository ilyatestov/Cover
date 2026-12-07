import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Dices,
  Download,
  GitMerge,
  Grid,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Redo2,
  RefreshCw,
  Scale,
  Scissors,
  Sparkles,
  Square,
  Undo2,
  Unlock,
  Wand2,
} from 'lucide-react';
import type {
  ArtRecipe,
  CoverAsset,
  GenerationMode,
  PhotoSizeOption,
  ProceduralStyle,
  PromptMotif,
  ReleaseMetadata,
  UpscaleMetadata,
} from '../types/cover';
import { PROMPT_QUICK_IDEAS } from '../data/seedCovers';
import {
  buildCompliantCoverLines,
  buildExternalPrompts,
  parsePromptToRecipe,
} from '../utils/coverRules';
import {
  downloadCanvasAsJpg,
  downloadCanvasAsPng,
  formatBytes,
  renderProceduralCover,
  svgToDataUrl,
} from '../utils/canvasEngine';
import { computeUpscaleSteps } from '../utils/upscaleEngine';
import {
  FreeImageRateLimitError,
  requestAiArtDirection,
  requestFreeImageGeneration,
} from '../utils/apiClient';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';
import { TypographyControls } from './TypographyControls';
import {
  SERIES_STRATEGY_OPTIONS,
  buildSeriesRecipes,
  crossoverRecipes,
  type SeriesStrategy,
} from '../utils/recipeMutations';
import {
  useHistoryState,
  useScopedUndoRedoShortcuts,
} from '../hooks/useHistoryState';

interface GeneratorViewProps {
  metadata: ReleaseMetadata;
  covers: CoverAsset[];
  launchRequest?: {
    nonce: number;
    prompt?: string;
    recipe: Partial<ArtRecipe>;
    autoVariations?: boolean;
  } | null;
  onSaveGenerated: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
    letterSpacingPx?: number;
    upscaledFrom?: UpscaleMetadata | null;
    sourceSize?: number;
    parentIds?: string[];
    seed?: number;
    generationMode?: GenerationMode;
    recipe?: ArtRecipe;
    recipeSnapshot?: Partial<ArtRecipe>;
  }) => Promise<string | void>;
  onSendToCompare?: (ids: string[]) => void;
  onNotify: (message: string) => void;
}

interface BatchSeriesItem {
  id: string;
  seed: number;
  styleLabel: string;
  mode: GenerationMode;
  prompt: string;
  thumbUrl: string;
  recipe: ArtRecipe;
  selected: boolean;
}

interface GeneratedHistoryItem {
  id: string;
  label: string;
  prompt: string;
  mode: GenerationMode;
  thumbUrl: string;
  recipe: ArtRecipe;
}

const MODE_OPTIONS: Array<{
  id: GenerationMode;
  label: string;
  hint: string;
}> = [
  {
    id: 'photo',
    label: 'Нейро-фото',
    hint: 'Реальная генерация картинки по промпту (бесплатно, 1 раз в 45 сек)',
  },
  {
    id: 'ai-vector',
    label: 'ИИ арт-слой',
    hint: 'Бесплатный Gemini рисует SVG-силуэт и палитру без водяного знака',
  },
  {
    id: 'local',
    label: 'Мгновенный арт',
    hint: 'Без лимитов и ожидания: 3000×3000 процедурный фон и сюжетные силуэты',
  },
];

const STYLE_OPTIONS: Array<{ id: ProceduralStyle; label: string }> = [
  { id: 'atmosphere', label: 'Туман' },
  { id: 'eclipse', label: 'Затмение' },
  { id: 'chrome', label: 'Хром' },
  { id: 'bauhaus', label: 'Баухаус' },
  { id: 'topography', label: 'Топография' },
  { id: 'prism', label: 'Призма' },
  { id: 'risograph', label: 'Ризограф' },
];

const MOTIF_OPTIONS: Array<{ id: PromptMotif; label: string }> = [
  { id: 'auto', label: 'Без фигуры' },
  { id: 'lighthouse', label: 'Маяк' },
  { id: 'mountains', label: 'Горы' },
  { id: 'moon', label: 'Луна' },
  { id: 'city', label: 'Город' },
  { id: 'forest', label: 'Лес' },
  { id: 'waves', label: 'Волны' },
  { id: 'eye', label: 'Глаз' },
  { id: 'pyramid', label: 'Пирамида' },
];

const PHOTO_SIZE_OPTIONS: PhotoSizeOption[] = [768, 1024, 1280];
const SERIES_COUNT_OPTIONS = [4, 6, 8] as const;

const ALLOWED_DIRECT_RASTER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

async function fetchDirectImageAsDataUrl(url: string): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Некорректный URL изображения');
  }
  if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'image.pollinations.ai') {
    throw new Error('Недопустимый источник изображения');
  }

  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(parsed.toString(), { mode: 'cors', signal: controller.signal });
    const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!res.ok || !ALLOWED_DIRECT_RASTER_MIMES.has(ct)) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    if (blob.size < 1500 || blob.size > 18 * 1024 * 1024) throw new Error('Invalid image size');
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('Read error'));
      reader.readAsDataURL(blob);
    });
  } finally {
    window.clearTimeout(timer);
  }
}

export function GeneratorView({
  metadata,
  covers,
  launchRequest,
  onSaveGenerated,
  onSendToCompare,
  onNotify,
}: GeneratorViewProps) {
  const [prompt, setPrompt] = useState(PROMPT_QUICK_IDEAS[0].prompt);
  const [mode, setMode] = useState<GenerationMode>('photo');
  const [photoSize, setPhotoSize] = useState<PhotoSizeOption>(1024);
  const [seedLocked, setSeedLocked] = useState(false);
  const [seedCounter, setSeedCounter] = useState(1);
  const recipeHistory = useHistoryState<ArtRecipe>(() => ({
    ...parsePromptToRecipe(PROMPT_QUICK_IDEAS[0].prompt, 'atmosphere', 1),
    baseImageId: covers[0]?.id ?? null,
    baseImageOpacity: 90,
    grain: 18,
    typographyPlacement: 'bottom-left',
    textFont: 'Manrope',
    textWeight: 700,
    textBackdrop: 'scrim',
    textTrackingEm: 0,
  }));
  const recipe = recipeHistory.value;
  const setRecipe = recipeHistory.set;
  const [history, setHistory] = useState<GeneratedHistoryItem[]>([]);
  const [seriesCount, setSeriesCount] = useState<4 | 6 | 8>(4);
  const [seriesStrategy, setSeriesStrategy] = useState<SeriesStrategy>('style-matrix');
  const [seriesItems, setSeriesItems] = useState<BatchSeriesItem[]>([]);
  const [isSeriesRunning, setIsSeriesRunning] = useState(false);
  const [seriesStatus, setSeriesStatus] = useState('');
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [exportFormat, setExportFormat] = useState<'jpeg' | 'png'>('jpeg');
  const [showGuides, setShowGuides] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingStatus, setGeneratingStatus] = useState<string>('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [showExternal, setShowExternal] = useState(false);
  const [copiedLang, setCopiedLang] = useState<'ru' | 'en' | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const seriesCancelRef = useRef(false);
  useScopedUndoRedoShortcuts(
    rootRef,
    recipeHistory.undo,
    recipeHistory.redo,
    recipeHistory.canUndo,
    recipeHistory.canRedo
  );
  const lastLaunchNonceRef = useRef<number | null>(launchRequest?.nonce ?? null);
  const pendingHistoryMetaRef = useRef<{
    prompt: string;
    mode: GenerationMode;
    label: string;
  } | null>(null);

  const baseCover = useMemo(
    () => covers.find((c) => c.id === recipe.baseImageId) ?? null,
    [covers, recipe.baseImageId]
  );

  const safeLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);

  const activeModeInfo =
    MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  const externalPrompts = useMemo(() => {
    const built = buildExternalPrompts(
      prompt,
      metadata,
      recipe.typographyPlacement !== 'none'
    );
    return {
      ru: recipe.externalPromptRu || built.ru,
      en: recipe.externalPromptEn || built.en,
    };
  }, [
    prompt,
    metadata,
    recipe.typographyPlacement,
    recipe.externalPromptRu,
    recipe.externalPromptEn,
  ]);

  // Countdown timer when free photo endpoint reports a rate limit
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownSec]);

  // Render live 1:1 square cover whenever recipe, metadata, or base image updates
  useEffect(() => {
    let active = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderProceduralCover(canvas, recipe, metadata, baseCover?.src ?? null, 900)
      .then(() => {
        if (!active || !canvasRef.current) return;
        try {
          const url = canvasRef.current.toDataURL('image/jpeg', 0.8);
          setPreviewUrl(url);
          const pending = pendingHistoryMetaRef.current;
          if (pending) {
            pendingHistoryMetaRef.current = null;
            const thumbCanvas = document.createElement('canvas');
            thumbCanvas.width = 160;
            thumbCanvas.height = 160;
            const tctx = thumbCanvas.getContext('2d');
            if (tctx) {
              tctx.drawImage(canvasRef.current, 0, 0, 160, 160);
              const thumbUrl = thumbCanvas.toDataURL('image/jpeg', 0.72);
              setHistory((prev) => [
                {
                  id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                  label: pending.label,
                  prompt: pending.prompt,
                  mode: pending.mode,
                  thumbUrl,
                  recipe: { ...recipe },
                },
                ...prev.slice(0, 5),
              ]);
            }
          }
        } catch {
          // Ignore tainted canvas edge case
        }
      })
      .catch(() => {
        // Keep previous frame
      });
    return () => {
      active = false;
    };
  }, [recipe, metadata, baseCover?.src]);

  const renderRecipeThumb = async (itemRecipe: ArtRecipe, dim = 280): Promise<string> => {
    const c = document.createElement('canvas');
    c.width = dim;
    c.height = dim;
    try {
      const thumbBase = itemRecipe.baseImageId
        ? covers.find((x) => x.id === itemRecipe.baseImageId)?.src ?? null
        : null;
      await renderProceduralCover(c, itemRecipe, metadata, thumbBase, dim);
      return c.toDataURL('image/jpeg', 0.78);
    } finally {
      c.width = 0;
      c.height = 0;
    }
  };

  const runLocalVariationsAroundSeed = async (
    baseSeed: number,
    targetPrompt: string,
    baseRecipe: ArtRecipe,
    count = 4,
    varyStyles = false
  ) => {
    const cleanPrompt = targetPrompt.trim() || prompt.trim() || PROMPT_QUICK_IDEAS[0].prompt;
    setIsSeriesRunning(true);
    seriesCancelRef.current = false;
    setSeriesStatus(`Создаём ${count} вариантов…`);
    const deltas = [-13, -5, 3, 11, 23, 37, 53, 71];
    const stylesList = STYLE_OPTIONS.map((s) => s.id);
    const startStyleIdx = Math.max(0, stylesList.indexOf(baseRecipe.style));
    const built: BatchSeriesItem[] = [];

    try {
      for (let i = 0; i < count; i++) {
        if (seriesCancelRef.current) break;
        const variantSeed = Math.max(1, baseSeed + deltas[i % deltas.length] + Math.floor(i / deltas.length) * 97);
        const variantStyle = varyStyles
          ? stylesList[(startStyleIdx + i) % stylesList.length]
          : baseRecipe.style;
        const parsed = parsePromptToRecipe(cleanPrompt, variantStyle, variantSeed, baseRecipe, false);
        const itemRecipe: ArtRecipe = {
          ...parsed,
          seed: variantSeed,
          baseImageId: null,
          generatedImageUrl: null,
          hasProviderBadge: false,
          typographyPlacement: baseRecipe.typographyPlacement,
          includeArtist: baseRecipe.includeArtist,
          includeTitle: baseRecipe.includeTitle,
          textColor: baseRecipe.textColor,
          textScale: baseRecipe.textScale,
          textUppercase: baseRecipe.textUppercase,
          textFont: baseRecipe.textFont,
          textWeight: baseRecipe.textWeight,
          textBackdrop: baseRecipe.textBackdrop,
          textTrackingEm: baseRecipe.textTrackingEm,
        };
        const thumbUrl = await renderRecipeThumb(itemRecipe, 280);
        const styleName =
          STYLE_OPTIONS.find((s) => s.id === itemRecipe.style)?.label ?? itemRecipe.style;
        built.push({
          id: `ser-${Date.now()}-${i}-${variantSeed}`,
          seed: variantSeed,
          styleLabel: styleName,
          mode: 'local',
          prompt: cleanPrompt,
          thumbUrl,
          recipe: itemRecipe,
          selected: true,
        });
        setSeriesItems([...built]);
        setSeriesStatus(`Готово ${i + 1} из ${count}`);
      }
      if (built.length > 0 && !seriesCancelRef.current) {
        onNotify(
          varyStyles
            ? `Создана серия из ${built.length} вариантов.`
            : `Созданы ${built.length} вариации вокруг seed #${baseSeed}.`
        );
      }
    } finally {
      setIsSeriesRunning(false);
      setSeriesStatus('');
    }
  };

  // Restore saved recipe when opened from AnalyzerView or Sidebar
  useEffect(() => {
    if (!launchRequest || launchRequest.nonce === lastLaunchNonceRef.current) return;
    lastLaunchNonceRef.current = launchRequest.nonce;
    const nextPrompt = launchRequest.prompt?.trim() || prompt;
    if (launchRequest.prompt) setPrompt(launchRequest.prompt);
    const merged: ArtRecipe = {
      ...recipe,
      ...launchRequest.recipe,
      seed: typeof launchRequest.recipe.seed === 'number' ? launchRequest.recipe.seed : recipe.seed,
    };
    setRecipe(merged);
    setMode(merged.generatedImageUrl ? 'photo' : 'local');
    if (launchRequest.autoVariations) {
      setMode('local');
      void runLocalVariationsAroundSeed(merged.seed, nextPrompt, merged, 4, false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchRequest]);

  const runLocalGenerate = (
    customPrompt?: string,
    forceStyle?: ProceduralStyle | null,
    explicitSeed?: number
  ) => {
    const targetPrompt = (customPrompt ?? prompt).trim();
    if (!targetPrompt) {
      setPromptError('Введите описание будущей обложки, чтобы создать вариант.');
      return;
    }
    setPromptError(null);
    setGenError(null);
    const nextCounter = seedCounter + 1;
    setSeedCounter(nextCounter);
    const targetSeed =
      typeof explicitSeed === 'number'
        ? Math.max(1, Math.round(explicitSeed))
        : seedLocked
        ? recipe.seed
        : Math.max(1, recipe.seed + 37 + nextCounter * 7);
    const nextRecipe = {
      ...parsePromptToRecipe(
        targetPrompt,
        forceStyle ?? null,
        targetSeed,
        recipe,
        false
      ),
      seed: targetSeed,
      textFont: recipe.textFont,
      textWeight: recipe.textWeight,
      textBackdrop: recipe.textBackdrop,
      textTrackingEm: recipe.textTrackingEm,
    };
    pendingHistoryMetaRef.current = {
      prompt: targetPrompt,
      mode: 'local',
      label: nextRecipe.moodLabel,
    };
    setRecipe(nextRecipe);
    onNotify(
      `Создан вариант «${nextRecipe.moodLabel}» (seed #${targetSeed}${seedLocked ? ', зафиксирован' : ''}).`
    );
  };

  const runAiVectorGenerate = async (customPrompt?: string) => {
    const targetPrompt = (customPrompt ?? prompt).trim();
    if (!targetPrompt) {
      setPromptError('Введите описание будущей обложки для ИИ арт-слоя.');
      return;
    }
    setPromptError(null);
    setGenError(null);
    setIsGenerating(true);
    setGeneratingStatus('ИИ рисует векторную композицию…');
    try {
      const result = await requestAiArtDirection({
        prompt: targetPrompt,
        metadata,
      });
      const nextSeed = seedCounter + 1;
      setSeedCounter(nextSeed);
      pendingHistoryMetaRef.current = {
        prompt: targetPrompt,
        mode: 'ai-vector',
        label: result.moodLabel,
      };
      setRecipe((prev) => ({
        ...prev,
        generatedImageUrl: null,
        generatedProvider: undefined,
        hasProviderBadge: false,
        imageTrimPercent: 0,
        baseImageId: null,
        style: result.style,
        palette: result.palette,
        moodLabel: result.moodLabel,
        motif: 'auto',
        grain: result.grain,
        contrast: result.contrast,
        complexity: result.complexity,
        focalX: result.focalX,
        focalY: result.focalY,
        vignette: result.vignette,
        svgOverlay: result.svgOverlay,
        svgBlendMode: result.svgBlendMode,
        svgOpacity: result.svgOpacity,
        typographyPlacement:
          prev.typographyPlacement === 'none'
            ? 'none'
            : result.typographyPlacement,
        artDirectionNote: result.artDirectionNote,
        externalPromptEn: result.externalPromptEn,
        externalPromptRu: result.externalPromptRu,
        seed: prev.seed + 17,
      }));
      onNotify(`ИИ создал композицию «${result.moodLabel}» и векторный слой.`);
    } catch (err) {
      setGenError(
        err instanceof Error ? err.message : 'Не удалось получить ответ ИИ.'
      );
    } finally {
      setIsGenerating(false);
      setGeneratingStatus('');
    }
  };

  const runFreePhotoGenerate = async (customPrompt?: string, explicitSeed?: number) => {
    const targetPrompt = (customPrompt ?? prompt).trim();
    if (!targetPrompt) {
      setPromptError('Введите описание того, что должно быть на обложке.');
      return;
    }
    setPromptError(null);
    setGenError(null);
    setIsGenerating(true);
    setGeneratingStatus(`Генерируем фото ${photoSize}×${photoSize} px…`);

    const nextSeed =
      typeof explicitSeed === 'number'
        ? Math.max(1, Math.round(explicitSeed))
        : seedLocked
        ? recipe.seed
        : Math.floor(Math.random() * 900_000) + 1000 + seedCounter;
    setSeedCounter((s) => s + 1);

    try {
      const res = await requestFreeImageGeneration({
        prompt: targetPrompt,
        seed: nextSeed,
        size: photoSize,
      });
      const parsedMeta = parsePromptToRecipe(targetPrompt, null, nextSeed, recipe, false);
      const actualDim = Math.min(res.width || photoSize, res.height || photoSize);
      pendingHistoryMetaRef.current = {
        prompt: targetPrompt,
        mode: 'photo',
        label: `Фото ${actualDim}px`,
      };
      setRecipe((prev) => ({
        ...parsedMeta,
        seed: nextSeed,
        generatedImageUrl: res.dataUrl,
        generatedSourceSize: actualDim,
        generatedProvider: res.provider,
        hasProviderBadge: res.hasProviderBadge,
        imageTrimPercent: 0,
        baseImageId: null,
        svgOverlay: null,
        grain: 12,
        vignette: 18,
        contrast: 104,
        moodLabel: 'Нейро-фото по промпту',
        externalPromptEn: res.englishPrompt,
        typographyPlacement: prev.typographyPlacement,
        includeArtist: prev.includeArtist,
        includeTitle: prev.includeTitle,
        textColor: prev.textColor,
        textScale: prev.textScale,
        textUppercase: prev.textUppercase,
        textFont: prev.textFont,
        textWeight: prev.textWeight,
        textBackdrop: prev.textBackdrop,
        textTrackingEm: prev.textTrackingEm,
      }));
      if (res.fellBackTo768) {
        onNotify(
          `Провайдер не выдал ${res.requestedSize ?? photoSize}px — автоматически получено ${actualDim}×${actualDim} px (seed #${nextSeed}).`
        );
      } else {
        onNotify(`Сгенерировано нейро-фото ${actualDim}×${actualDim} px (seed #${nextSeed}).`);
      }
    } catch (err) {
      if (err instanceof FreeImageRateLimitError) {
        if (err.directUrl) {
          setGeneratingStatus('Пробуем прямой канал браузера…');
          try {
            const directDataUrl = await fetchDirectImageAsDataUrl(err.directUrl);
            const parsedMeta = parsePromptToRecipe(
              targetPrompt,
              null,
              nextSeed,
              recipe,
              false
            );
            pendingHistoryMetaRef.current = {
              prompt: targetPrompt,
              mode: 'photo',
              label: `Фото ${photoSize}px`,
            };
            setRecipe((prev) => ({
              ...parsedMeta,
              seed: nextSeed,
              generatedImageUrl: directDataUrl,
              generatedSourceSize: photoSize,
              generatedProvider: 'Pollinations (бесплатный)',
              hasProviderBadge: true,
              imageTrimPercent: 0,
              baseImageId: null,
              svgOverlay: null,
              grain: 12,
              vignette: 18,
              contrast: 104,
              moodLabel: 'Нейро-фото по промпту',
              externalPromptEn: err.englishPrompt || prev.externalPromptEn,
              typographyPlacement: prev.typographyPlacement,
              includeArtist: prev.includeArtist,
              includeTitle: prev.includeTitle,
              textColor: prev.textColor,
              textScale: prev.textScale,
              textUppercase: prev.textUppercase,
              textFont: prev.textFont,
              textWeight: prev.textWeight,
              textBackdrop: prev.textBackdrop,
              textTrackingEm: prev.textTrackingEm,
            }));
            onNotify(`Изображение сгенерировано через браузер (seed #${nextSeed}).`);
            return;
          } catch {
            // Fall through to honest rate-limit message below
          }
        }
        setCooldownSec(err.retryAfterSec);
        setGenError(err.message);
      } else {
        setGenError(
          err instanceof Error ? err.message : 'Не удалось сгенерировать изображение.'
        );
      }
    } finally {
      setIsGenerating(false);
      setGeneratingStatus('');
    }
  };

  const handleSeedVariation = () => {
    if (mode === 'local') {
      void runLocalVariationsAroundSeed(recipe.seed, prompt, recipe, 4, false);
    } else if (mode === 'photo') {
      const delta = (Math.random() > 0.5 ? 1 : -1) * (1 + Math.floor(Math.random() * 12));
      const nearSeed = Math.max(1, recipe.seed + delta);
      void runFreePhotoGenerate(prompt, nearSeed);
    } else {
      void runAiVectorGenerate(prompt);
    }
  };

  const sleepWithCancel = async (totalSec: number, labelPrefix: string) => {
    for (let left = totalSec; left > 0; left--) {
      if (seriesCancelRef.current) return false;
      setSeriesStatus(`${labelPrefix} — пауза ${left}с (лимит Pollinations)…`);
      setCooldownSec(left);
      await new Promise((r) => window.setTimeout(r, 1000));
    }
    setCooldownSec(0);
    return !seriesCancelRef.current;
  };

  const handleRunBatchSeries = async () => {
    const targetPrompt = prompt.trim();
    if (!targetPrompt) {
      setPromptError('Введите описание будущей обложки для создания серии.');
      return;
    }
    setPromptError(null);
    setGenError(null);

    if (mode === 'local') {
      setIsSeriesRunning(true);
      seriesCancelRef.current = false;
      setSeriesItems([]);
      const parsedBase: ArtRecipe = {
        ...parsePromptToRecipe(targetPrompt, recipe.style, recipe.seed, recipe, false),
        seed: recipe.seed,
        style: recipe.style,
        palette: [...recipe.palette] as [string, string, string, string],
        motif: recipe.motif,
        grain: recipe.grain,
        contrast: recipe.contrast,
        complexity: recipe.complexity,
        focalX: recipe.focalX,
        focalY: recipe.focalY,
        vignette: recipe.vignette,
        baseImageId: null,
        generatedImageUrl: null,
        hasProviderBadge: false,
        svgOverlay: null,
        typographyPlacement: recipe.typographyPlacement,
        includeArtist: recipe.includeArtist,
        includeTitle: recipe.includeTitle,
        textColor: recipe.textColor,
        textScale: recipe.textScale,
        textUppercase: recipe.textUppercase,
        textFont: recipe.textFont,
        textWeight: recipe.textWeight,
        textBackdrop: recipe.textBackdrop,
        textTrackingEm: recipe.textTrackingEm,
      };
      const variants = buildSeriesRecipes(parsedBase, seriesCount, seriesStrategy, recipe.seed);
      const strategyMeta = SERIES_STRATEGY_OPTIONS.find((s) => s.id === seriesStrategy);
      const built: BatchSeriesItem[] = [];
      try {
        for (let i = 0; i < variants.length; i++) {
          if (seriesCancelRef.current) break;
          const itemRecipe = variants[i];
          const thumbUrl = await renderRecipeThumb(itemRecipe, 280);
          const styleName =
            STYLE_OPTIONS.find((s) => s.id === itemRecipe.style)?.label ?? itemRecipe.style;
          built.push({
            id: `ser-${Date.now()}-${i}-${itemRecipe.seed}`,
            seed: itemRecipe.seed,
            styleLabel:
              seriesStrategy === 'palette-shift' ? `${styleName} · тон ${i + 1}` : styleName,
            mode: 'local',
            prompt: targetPrompt,
            thumbUrl,
            recipe: itemRecipe,
            selected: true,
          });
          setSeriesItems([...built]);
          setSeriesStatus(`Готово ${i + 1} из ${variants.length}`);
        }
        if (built.length > 0 && !seriesCancelRef.current) {
          onNotify(
            `Создана серия (${strategyMeta?.label ?? seriesStrategy}): ${built.length} вариантов.`
          );
        }
      } finally {
        setIsSeriesRunning(false);
        setSeriesStatus('');
      }
      return;
    }

    setIsSeriesRunning(true);
    seriesCancelRef.current = false;
    setSeriesItems([]);
    const collected: BatchSeriesItem[] = [];

    try {
      for (let i = 0; i < seriesCount; i++) {
        if (seriesCancelRef.current) break;
        const itemSeed = Math.max(1, recipe.seed + (i + 1) * 19);

        if (mode === 'ai-vector') {
          setSeriesStatus(`ИИ арт-слой ${i + 1} из ${seriesCount}…`);
          try {
            const result = await requestAiArtDirection({
              prompt: targetPrompt,
              metadata,
            });
            const itemRecipe: ArtRecipe = {
              ...recipe,
              seed: itemSeed,
              generatedImageUrl: null,
              hasProviderBadge: false,
              baseImageId: null,
              style: result.style,
              palette: result.palette,
              moodLabel: result.moodLabel,
              motif: 'auto',
              grain: result.grain,
              contrast: result.contrast,
              complexity: result.complexity,
              focalX: result.focalX,
              focalY: result.focalY,
              vignette: result.vignette,
              svgOverlay: result.svgOverlay,
              svgBlendMode: result.svgBlendMode,
              svgOpacity: result.svgOpacity,
              artDirectionNote: result.artDirectionNote,
              externalPromptEn: result.externalPromptEn,
              externalPromptRu: result.externalPromptRu,
            };
            const thumbUrl = await renderRecipeThumb(itemRecipe, 280);
            collected.push({
              id: `ser-vec-${Date.now()}-${i}`,
              seed: itemSeed,
              styleLabel: result.moodLabel,
              mode: 'ai-vector',
              prompt: targetPrompt,
              thumbUrl,
              recipe: itemRecipe,
              selected: true,
            });
            setSeriesItems([...collected]);
          } catch (err) {
            setGenError(
              err instanceof Error
                ? `Серия остановлена на ${i + 1}/${seriesCount}: ${err.message}`
                : 'Серия остановлена из-за ошибки ИИ.'
            );
            break;
          }
        } else {
          // Photo mode: respect 45s Pollinations cooldown between items
          if (i > 0) {
            const ok = await sleepWithCancel(45, `Фото ${i + 1}/${seriesCount}`);
            if (!ok) break;
          }
          setSeriesStatus(`Нейро-фото ${i + 1} из ${seriesCount} (${photoSize}px)…`);
          try {
            const res = await requestFreeImageGeneration({
              prompt: targetPrompt,
              seed: itemSeed,
              size: photoSize,
            });
            const parsed = parsePromptToRecipe(targetPrompt, null, itemSeed, recipe, false);
            const actualDim = Math.min(res.width || photoSize, res.height || photoSize);
            const itemRecipe: ArtRecipe = {
              ...parsed,
              seed: itemSeed,
              generatedImageUrl: res.dataUrl,
              generatedSourceSize: actualDim,
              generatedProvider: res.provider,
              hasProviderBadge: res.hasProviderBadge,
              baseImageId: null,
              svgOverlay: null,
              grain: 12,
              vignette: 18,
              contrast: 104,
              moodLabel: `Фото ${actualDim}px`,
              externalPromptEn: res.englishPrompt,
              typographyPlacement: recipe.typographyPlacement,
              includeArtist: recipe.includeArtist,
              includeTitle: recipe.includeTitle,
              textColor: recipe.textColor,
              textScale: recipe.textScale,
              textUppercase: recipe.textUppercase,
              textFont: recipe.textFont,
              textWeight: recipe.textWeight,
              textBackdrop: recipe.textBackdrop,
              textTrackingEm: recipe.textTrackingEm,
            };
            const thumbUrl = await renderRecipeThumb(itemRecipe, 280);
            collected.push({
              id: `ser-photo-${Date.now()}-${i}`,
              seed: itemSeed,
              styleLabel: `${actualDim}px`,
              mode: 'photo',
              prompt: targetPrompt,
              thumbUrl,
              recipe: itemRecipe,
              selected: true,
            });
            setSeriesItems([...collected]);
          } catch (err) {
            if (err instanceof FreeImageRateLimitError && err.directUrl) {
              try {
                const directUrl = await fetchDirectImageAsDataUrl(err.directUrl);
                const parsed = parsePromptToRecipe(targetPrompt, null, itemSeed, recipe, false);
                const itemRecipe: ArtRecipe = {
                  ...parsed,
                  seed: itemSeed,
                  generatedImageUrl: directUrl,
                  generatedSourceSize: photoSize,
                  generatedProvider: 'Pollinations (браузер)',
                  hasProviderBadge: true,
                  baseImageId: null,
                  svgOverlay: null,
                  grain: 12,
                  vignette: 18,
                  contrast: 104,
                  moodLabel: `Фото ${photoSize}px`,
                  typographyPlacement: recipe.typographyPlacement,
                  includeArtist: recipe.includeArtist,
                  includeTitle: recipe.includeTitle,
                  textColor: recipe.textColor,
                  textScale: recipe.textScale,
                  textUppercase: recipe.textUppercase,
                  textFont: recipe.textFont,
                  textWeight: recipe.textWeight,
                  textBackdrop: recipe.textBackdrop,
                  textTrackingEm: recipe.textTrackingEm,
                };
                const thumbUrl = await renderRecipeThumb(itemRecipe, 280);
                collected.push({
                  id: `ser-photo-${Date.now()}-${i}`,
                  seed: itemSeed,
                  styleLabel: `${photoSize}px`,
                  mode: 'photo',
                  prompt: targetPrompt,
                  thumbUrl,
                  recipe: itemRecipe,
                  selected: true,
                });
                setSeriesItems([...collected]);
                continue;
              } catch {
                // fall through
              }
            }
            if (err instanceof FreeImageRateLimitError) {
              setCooldownSec(err.retryAfterSec);
            }
            setGenError(
              err instanceof Error
                ? `Серия остановлена на ${i + 1}/${seriesCount}: ${err.message}`
                : 'Ошибка генерации серии.'
            );
            break;
          }
        }
      }
      if (seriesCancelRef.current) {
        onNotify(`Серия остановлена — сохранено превью: ${collected.length}.`);
      } else if (collected.length > 0) {
        onNotify(`Серия готова: ${collected.length} вариантов.`);
      }
    } finally {
      setIsSeriesRunning(false);
      setSeriesStatus('');
    }
  };

  const handleBulkSaveSeries = async (openCompareAfter: boolean) => {
    const chosen = seriesItems.filter((item) => item.selected);
    if (chosen.length === 0) return;
    setIsBulkSaving(true);
    const savedIds: string[] = [];
    try {
      const slug = (metadata.mainArtists || 'cover')
        .split(',')[0]
        .trim()
        .toLowerCase()
        .replace(/[^a-zа-яё0-9]+/gi, '_');

      for (let i = 0; i < chosen.length; i++) {
        const item = chosen[i];
        const offscreen = document.createElement('canvas');
        await renderProceduralCover(offscreen, item.recipe, metadata, null, 1500);
        const dataUrl = offscreen.toDataURL('image/jpeg', 0.92);
        offscreen.width = 0;
        offscreen.height = 0;

        const isTextFree =
          item.recipe.typographyPlacement === 'none' ||
          (!item.recipe.includeArtist && !item.recipe.includeTitle) ||
          !safeLines.combined;
        const lines: string[] = [];
        if (!isTextFree) {
          if (item.recipe.includeArtist && safeLines.artistLine) lines.push(safeLines.artistLine);
          if (item.recipe.includeTitle && safeLines.titleLine) lines.push(safeLines.titleLine);
        }
        const srcDim = item.recipe.generatedImageUrl
          ? item.recipe.generatedSourceSize ?? 768
          : undefined;
        const upscaledFrom: UpscaleMetadata | null =
          srcDim && srcDim < 1500
            ? {
                sourceWidth: srcDim,
                sourceHeight: srcDim,
                targetWidth: 1500,
                targetHeight: 1500,
                method: 'multi-step-unsharp',
                steps: computeUpscaleSteps(srcDim, 1500).length,
                unsharpAmount: 0.35,
                grainAppliedAfter: item.recipe.grain > 0,
              }
            : null;
        const trackingPx =
          (item.recipe.textTrackingEm ?? 0) > 0.03
            ? Math.round((item.recipe.textTrackingEm ?? 0) * 100) / 10
            : 0;
        const kind = item.recipe.generatedImageUrl ? 'ai' : item.recipe.style;
        const name = `${slug}_${kind}_s${item.seed}.jpg`;
        const createdId = await onSaveGenerated({
          name,
          dataUrl,
          prompt: item.prompt,
          coverText: lines.join('\n'),
          textFree: isTextFree,
          letterSpacingPx: trackingPx,
          upscaledFrom,
          sourceSize: srcDim,
          seed: item.seed,
          generationMode: item.mode,
          recipe: { ...item.recipe },
          recipeSnapshot: { ...item.recipe },
        });
        if (typeof createdId === 'string') savedIds.push(createdId);
      }

      if (openCompareAfter && onSendToCompare && savedIds.length > 0) {
        onSendToCompare(savedIds);
      } else {
        onNotify(`Сохранено в медиатеку: ${chosen.length} вариантов.`);
      }
    } catch {
      onNotify('Не удалось сохранить часть вариантов серии.');
    } finally {
      setIsBulkSaving(false);
    }
  };

  const handlePrimaryGenerate = (customPrompt?: string) => {
    if (mode === 'photo') {
      void runFreePhotoGenerate(customPrompt);
    } else if (mode === 'ai-vector') {
      void runAiVectorGenerate(customPrompt);
    } else {
      runLocalGenerate(customPrompt);
    }
  };

  const handleSaveToLibrary = async () => {
    setIsSaving(true);
    try {
      const offscreen = document.createElement('canvas');
      await renderProceduralCover(
        offscreen,
        recipe,
        metadata,
        baseCover?.src ?? null,
        1500
      );
      const dataUrl = offscreen.toDataURL('image/jpeg', 0.92);
      const isTextFree =
        recipe.typographyPlacement === 'none' ||
        (!recipe.includeArtist && !recipe.includeTitle) ||
        !safeLines.combined;
      const lines: string[] = [];
      if (!isTextFree) {
        if (recipe.includeArtist && safeLines.artistLine)
          lines.push(safeLines.artistLine);
        if (recipe.includeTitle && safeLines.titleLine)
          lines.push(safeLines.titleLine);
      }
      const slug = (metadata.mainArtists || 'cover')
        .split(',')[0]
        .trim()
        .toLowerCase()
        .replace(/[^a-zа-яё0-9]+/gi, '_');
      const kind = recipe.generatedImageUrl ? 'ai' : recipe.style;
      const name = `${slug}_${kind}_${String(seedCounter).padStart(2, '0')}.jpg`;
      const sourceDim = recipe.generatedImageUrl
        ? recipe.generatedSourceSize ?? 768
        : baseCover?.metrics
        ? Math.min(baseCover.metrics.width, baseCover.metrics.height)
        : null;
      const upscaledFrom: UpscaleMetadata | null =
        sourceDim && sourceDim < 1500
          ? {
              sourceWidth: sourceDim,
              sourceHeight: sourceDim,
              targetWidth: 1500,
              targetHeight: 1500,
              method: 'multi-step-unsharp',
              steps: computeUpscaleSteps(sourceDim, 1500).length,
              unsharpAmount: 0.35,
              grainAppliedAfter: recipe.grain > 0,
            }
          : null;
      const parentIds =
        baseCover && !recipe.generatedImageUrl ? [baseCover.id] : undefined;
      const trackingPx =
        (recipe.textTrackingEm ?? 0) > 0.03
          ? Math.round((recipe.textTrackingEm ?? 0) * 100) / 10
          : 0;
      await onSaveGenerated({
        name,
        dataUrl,
        prompt: prompt.trim(),
        coverText: lines.join('\n'),
        textFree: isTextFree,
        letterSpacingPx: trackingPx,
        upscaledFrom,
        sourceSize: sourceDim ?? undefined,
        parentIds,
        seed: recipe.seed,
        generationMode: mode,
        recipe: { ...recipe },
        recipeSnapshot: {
          style: recipe.style,
          seed: recipe.seed,
          palette: recipe.palette,
          motif: recipe.motif,
          grain: recipe.grain,
          contrast: recipe.contrast,
          vignette: recipe.vignette,
          typographyPlacement: recipe.typographyPlacement,
          textFont: recipe.textFont,
          textWeight: recipe.textWeight,
          textBackdrop: recipe.textBackdrop,
          textTrackingEm: recipe.textTrackingEm,
        },
      });
      onNotify(`Обложка «${name}» сохранена в медиатеку с рецептом (seed #${recipe.seed}).`);
    } catch {
      onNotify('Не удалось сохранить обложку в медиатеку.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportMaster = async () => {
    setIsExporting(true);
    try {
      const master = document.createElement('canvas');
      await renderProceduralCover(
        master,
        recipe,
        metadata,
        baseCover?.src ?? null,
        3000
      );
      const baseName = [
        metadata.mainArtists.split(',')[0],
        metadata.releaseTitle,
      ]
        .filter(Boolean)
        .join('_');
      const exported =
        exportFormat === 'png'
          ? await downloadCanvasAsPng(master, baseName || 'sleeve_cover')
          : await downloadCanvasAsJpg(master, baseName || 'sleeve_cover', 0.94);
      const srcDim = recipe.generatedImageUrl
        ? recipe.generatedSourceSize ?? 768
        : null;
      const upscaleSuffix =
        srcDim && srcDim < 3000
          ? ` · апскейл с ${srcDim}×${srcDim} px + unsharp mask`
          : '';
      onNotify(
        `Скачан мастер ${exported.width}×${exported.height} RGB ${exportFormat.toUpperCase()} (${formatBytes(exported.sizeBytes)}${upscaleSuffix}).`
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Ошибка при экспорте 3000×3000.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyPrompt = async (lang: 'ru' | 'en') => {
    try {
      await navigator.clipboard.writeText(
        lang === 'ru' ? externalPrompts.ru : externalPrompts.en
      );
      setCopiedLang(lang);
      setTimeout(() => setCopiedLang(null), 1800);
    } catch {
      onNotify('Буфер обмена недоступен — выделите текст вручную.');
    }
  };

  const updatePaletteColor = (index: number, hex: string) => {
    setRecipe((prev) => {
      const next = [...prev.palette] as [string, string, string, string];
      next[index] = hex;
      return { ...prev, palette: next };
    });
  };

  const handleCrossoverSelected = async () => {
    const picked = seriesItems.filter((x) => x.selected);
    if (picked.length !== 2 || isSeriesRunning) return;
    setIsSeriesRunning(true);
    seriesCancelRef.current = false;
    setSeriesStatus('Скрещивание рецептов…');
    try {
      const children = crossoverRecipes(picked[0].recipe, picked[1].recipe, 4);
      const built: BatchSeriesItem[] = [];
      for (let i = 0; i < children.length; i++) {
        if (seriesCancelRef.current) break;
        const child = children[i];
        const thumbUrl = await renderRecipeThumb(child, 280);
        const styleName =
          STYLE_OPTIONS.find((s) => s.id === child.style)?.label ?? child.style;
        const pctB = Math.round(((i + 1) / (children.length + 1)) * 100);
        built.push({
          id: `cross-${Date.now()}-${i}-${child.seed}`,
          seed: child.seed,
          styleLabel: `${styleName} · ${100 - pctB}/${pctB}`,
          mode: 'local',
          prompt: picked[0].prompt || prompt.trim(),
          thumbUrl,
          recipe: child,
          selected: true,
        });
        setSeriesStatus(`Эволюция ${i + 1} из ${children.length}`);
      }
      if (built.length > 0) {
        setSeriesItems(built);
        setRecipe(built[1]?.recipe ?? built[0].recipe);
        const noun =
          built.length === 1
            ? 'новая концепция'
            : built.length >= 2 && built.length <= 4
            ? 'новые концепции'
            : 'новых концепций';
        onNotify(`Скрещено 2 варианта → получено ${built.length} ${noun}.`);
      }
    } finally {
      setIsSeriesRunning(false);
      setSeriesStatus('');
    }
  };

  return (
    <div ref={rootRef} className="max-w-[1160px] mx-auto space-y-6">
      {/* Page Title */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Генератор обложек
          </h1>
          <p className="text-[14px] text-[#536471] mt-0.5">
            Введите описание идеи, сгенерируйте обложку и скачайте готовый мастер 3000×3000 RGB JPG.
          </p>
        </div>
        <div className="flex items-center gap-2.5 self-start sm:self-end">
          <div
            role="group"
            aria-label="История изменений рецепта"
            className="inline-flex items-center border border-[#DFE3E8] rounded-md bg-[#FFFFFF] overflow-hidden"
          >
            <button
              type="button"
              data-testid="gen-undo-btn"
              onClick={recipeHistory.undo}
              disabled={!recipeHistory.canUndo}
              title="Отменить (Ctrl+Z)"
              aria-label="Отменить изменение рецепта"
              className="inline-flex items-center justify-center w-8 h-7 text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <span className="w-px h-4 bg-[#DFE3E8]" aria-hidden="true" />
            <button
              type="button"
              data-testid="gen-redo-btn"
              onClick={recipeHistory.redo}
              disabled={!recipeHistory.canRedo}
              title="Повторить (Ctrl+Shift+Z)"
              aria-label="Повторить изменение рецепта"
              className="inline-flex items-center justify-center w-8 h-7 text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
          <div className="text-[12px] font-mono tabular-nums text-[#536471] whitespace-nowrap">
            1:1 · 3000×3000 · sRGB · JPG
          </div>
        </div>
      </div>

      {/* TOP FULL-WIDTH PROMPT COMPOSER (always visible above the fold on every screen size) */}
      <section
        aria-label="Поле ввода промпта для генерации"
        className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3"
      >
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
          <label
            htmlFor="cover-prompt-input"
            className="text-[14px] font-semibold text-[#0F1419]"
          >
            Промпт — опишите будущую обложку
          </label>

          {/* Segmented mode switcher */}
          <div
            role="group"
            aria-label="Режим генерации"
            className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#F5F6F8] rounded-md self-start xl:self-auto"
          >
            {MODE_OPTIONS.map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setMode(opt.id);
                    setGenError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  {opt.id === 'photo' ? (
                    <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : opt.id === 'ai-vector' ? (
                    <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 items-stretch">
          <textarea
            id="cover-prompt-input"
            rows={2}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (promptError) setPromptError(null);
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isGenerating) {
                e.preventDefault();
                handlePrimaryGenerate();
              }
            }}
            placeholder="Например: одинокий маяк в серебристом тумане, ночь, красный свет, зерно плёнки 35мм, без текста"
            className="flex-1 min-h-[88px] sm:min-h-[68px] p-3 text-[14px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-none leading-relaxed"
          />

          <button
            type="button"
            onClick={() => handlePrimaryGenerate()}
            disabled={isGenerating || (mode === 'photo' && cooldownSec > 0)}
            className="inline-flex items-center justify-center gap-2 sm:w-[196px] h-11 sm:h-auto px-5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[14px] font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isGenerating ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : mode === 'photo' ? (
              <ImageIcon className="w-4 h-4" aria-hidden="true" />
            ) : mode === 'ai-vector' ? (
              <Wand2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {isGenerating
                ? 'Генерация…'
                : mode === 'photo' && cooldownSec > 0
                ? `Повтор через ${cooldownSec}с`
                : 'Сгенерировать'}
            </span>
          </button>
        </div>

        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[#536471] mr-0.5">Идеи:</span>
            {PROMPT_QUICK_IDEAS.map((idea) => (
              <button
                key={idea.label}
                type="button"
                onClick={() => {
                  setPrompt(idea.prompt);
                  setPromptError(null);
                  setGenError(null);
                  if (mode === 'local') {
                    runLocalGenerate(idea.prompt);
                  }
                }}
                className="px-2 py-1 text-[12px] text-[#536471] hover:text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] rounded-[4px] whitespace-nowrap cursor-pointer"
              >
                {idea.label}
              </button>
            ))}
          </div>
          <span className="text-[#536471] shrink-0">
            {activeModeInfo.hint}
          </span>
        </div>

        {/* Seed lock, photo resolution picker & batch series toolbar */}
        <div className="pt-2.5 border-t border-[#DFE3E8] flex flex-wrap items-center justify-between gap-2.5 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="generator-seed-input"
              className="inline-flex items-center gap-1.5 text-[#536471]"
            >
              <span>Seed:</span>
              <input
                id="generator-seed-input"
                type="number"
                min={1}
                max={99999999}
                value={recipe.seed}
                onChange={(e) => {
                  const v = Math.max(1, Number(e.target.value) || 1);
                  setRecipe((prev) => ({ ...prev, seed: v }));
                }}
                className="w-24 h-7 px-2 font-mono tabular-nums text-[12px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded"
              />
            </label>

            <button
              type="button"
              aria-pressed={seedLocked}
              data-testid="seed-lock-btn"
              onClick={() => setSeedLocked((v) => !v)}
              title={seedLocked ? 'Seed зафиксирован (повторяемый результат)' : 'Зафиксировать seed'}
              className={`inline-flex items-center gap-1 h-7 px-2 rounded border text-[11px] font-medium cursor-pointer ${
                seedLocked
                  ? 'bg-[#0F1419] text-white border-[#0F1419]'
                  : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
              }`}
            >
              {seedLocked ? (
                <Lock className="w-3 h-3" aria-hidden="true" />
              ) : (
                <Unlock className="w-3 h-3" aria-hidden="true" />
              )}
              <span>{seedLocked ? 'Зафиксирован' : 'Замок'}</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setRecipe((prev) => ({
                  ...prev,
                  seed: Math.floor(Math.random() * 900_000) + 1000,
                }))
              }
              title="Случайный seed"
              aria-label="Случайный seed"
              className="inline-flex items-center justify-center w-7 h-7 rounded border border-[#DFE3E8] text-[#536471] hover:text-[#0F1419] hover:bg-[#F5F6F8] cursor-pointer"
            >
              <Dices className="w-3.5 h-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleSeedVariation}
              disabled={isGenerating || isSeriesRunning || (mode === 'photo' && cooldownSec > 0)}
              className="inline-flex items-center gap-1 h-7 px-2.5 rounded border border-[#DFE3E8] bg-[#F5F6F8] hover:bg-[#EFF1F4] disabled:opacity-50 text-[#0F1419] text-[11px] font-medium cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="w-3 h-3" aria-hidden="true" />
              <span>Вариации вокруг seed</span>
            </button>

            {mode === 'photo' && (
              <div
                role="group"
                aria-label="Разрешение исходника нейро-фото"
                className="inline-flex items-center gap-1 pl-2 border-l border-[#DFE3E8]"
              >
                <span className="text-[11px] text-[#536471] mr-0.5">Исходник:</span>
                {PHOTO_SIZE_OPTIONS.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    aria-pressed={photoSize === sz}
                    onClick={() => setPhotoSize(sz)}
                    className={`h-7 px-2 font-mono tabular-nums text-[11px] rounded border cursor-pointer ${
                      photoSize === sz
                        ? 'bg-[#0F1419] text-white border-[#0F1419]'
                        : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {mode === 'local' && (
              <select
                data-testid="series-strategy-select"
                aria-label="Стратегия генерации серии"
                value={seriesStrategy}
                onChange={(e) => setSeriesStrategy(e.target.value as SeriesStrategy)}
                disabled={isSeriesRunning}
                title={
                  SERIES_STRATEGY_OPTIONS.find((s) => s.id === seriesStrategy)?.hint
                }
                className="h-7 px-2 text-[11px] font-medium text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded cursor-pointer"
              >
                {SERIES_STRATEGY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            )}
            <select
              aria-label="Количество вариантов в серии"
              value={seriesCount}
              onChange={(e) => setSeriesCount(Number(e.target.value) as 4 | 6 | 8)}
              disabled={isSeriesRunning}
              className="h-7 px-2 text-[11px] font-mono tabular-nums text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded cursor-pointer"
            >
              {SERIES_COUNT_OPTIONS.map((n) => (
                <option key={n} value={n}>
                  {n} шт.
                </option>
              ))}
            </select>

            {isSeriesRunning ? (
              <button
                type="button"
                onClick={() => {
                  seriesCancelRef.current = true;
                }}
                className="inline-flex items-center gap-1.5 h-7 px-3 rounded bg-[#DC2626] text-white text-[11px] font-medium cursor-pointer whitespace-nowrap"
              >
                <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                <span>Отменить ({seriesStatus || '…'})</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="create-series-btn"
                onClick={() => void handleRunBatchSeries()}
                disabled={isGenerating || (mode === 'photo' && cooldownSec > 0)}
                className="inline-flex items-center gap-1.5 h-7 px-3 rounded border border-[#0F1419] bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-50 text-[#0F1419] text-[11px] font-medium cursor-pointer whitespace-nowrap"
              >
                <LayoutGrid className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Создать серию</span>
              </button>
            )}
          </div>
        </div>

        {promptError && (
          <p role="alert" className="text-[12px] font-medium text-[#DC2626]">
            {promptError}
          </p>
        )}

        {genError && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2.5 border-t border-[#DFE3E8] text-[12px]"
          >
            <p className="text-[#DC2626] leading-snug">{genError}</p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMode('ai-vector');
                  void runAiVectorGenerate();
                }}
                disabled={isGenerating}
                className="h-8 px-3 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer"
              >
                Попробовать ИИ арт-слой
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('local');
                  runLocalGenerate();
                }}
                className="h-8 px-3 text-[12px] font-medium text-white bg-[#0F1419] hover:bg-[#1F2937] rounded-md whitespace-nowrap cursor-pointer"
              >
                Создать мгновенный арт
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Batch Series Grid */}
      {seriesItems.length > 0 && (
        <section
          data-testid="batch-series-grid"
          aria-label="Серия сгенерированных вариантов"
          className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Серия вариантов ({seriesItems.length})
              </h2>
              <p className="text-[12px] text-[#536471]">
                Отметьте удачные кадры, чтобы добавить их в медиатеку или сразу сравнить. Клик по превью открывает вариант на сцене.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const allSelected = seriesItems.every((x) => x.selected);
                  setSeriesItems((prev) =>
                    prev.map((x) => ({ ...x, selected: !allSelected }))
                  );
                }}
                className="h-8 px-2.5 text-[12px] text-[#536471] hover:text-[#0F1419] border border-[#DFE3E8] rounded-md cursor-pointer"
              >
                {seriesItems.every((x) => x.selected) ? 'Снять все' : 'Выбрать все'}
              </button>
              <button
                type="button"
                data-testid="crossover-series-btn"
                disabled={
                  isSeriesRunning ||
                  isBulkSaving ||
                  seriesItems.filter((x) => x.selected).length !== 2
                }
                onClick={() => void handleCrossoverSelected()}
                title="Выберите ровно 2 варианта, чтобы сгенерировать 4 промежуточных рецепта"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 border border-[#DFE3E8] bg-[#F5F6F8] hover:bg-[#EFF1F4] disabled:opacity-45 text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
              >
                <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Скрестить 2 (×4)</span>
              </button>
              <button
                type="button"
                disabled={isBulkSaving || !seriesItems.some((x) => x.selected)}
                onClick={() => void handleBulkSaveSeries(false)}
                className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-50 text-white text-[12px] font-medium rounded-md cursor-pointer whitespace-nowrap"
              >
                <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>
                  В медиатеку ({seriesItems.filter((x) => x.selected).length})
                </span>
              </button>
              {onSendToCompare && (
                <button
                  type="button"
                  disabled={isBulkSaving || seriesItems.filter((x) => x.selected).length < 2}
                  onClick={() => void handleBulkSaveSeries(true)}
                  className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12px] font-medium rounded-md cursor-pointer whitespace-nowrap"
                >
                  <Scale className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    В сравнение ({seriesItems.filter((x) => x.selected).length})
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setSeriesItems([])}
                className="h-8 px-2 text-[12px] text-[#536471] hover:text-[#DC2626] cursor-pointer"
              >
                Скрыть
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {seriesItems.map((item) => (
              <div
                key={item.id}
                className={`rounded-md overflow-hidden border bg-[#F5F6F8] ${
                  item.selected ? 'border-[#1D4ED8] ring-1 ring-[#1D4ED8]/25' : 'border-[#DFE3E8]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setRecipe(item.recipe)}
                  className="block w-full aspect-square bg-[#11151C] overflow-hidden cursor-pointer"
                  aria-label={`Открыть вариант seed ${item.seed}`}
                >
                  <img
                    src={item.thumbUrl}
                    alt={`${item.styleLabel} seed ${item.seed}`}
                    className="w-full h-full object-cover"
                  />
                </button>
                <label className="flex items-center justify-between gap-2 px-2 py-1.5 text-[11px] cursor-pointer bg-[#FFFFFF]">
                  <span className="inline-flex items-center gap-1.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={item.selected}
                      onChange={(e) =>
                        setSeriesItems((prev) =>
                          prev.map((x) =>
                            x.id === item.id ? { ...x, selected: e.target.checked } : x
                          )
                        )
                      }
                      className="accent-[#1D4ED8]"
                    />
                    <span className="font-medium text-[#0F1419] truncate">
                      {item.styleLabel}
                    </span>
                  </span>
                  <span className="font-mono tabular-nums text-[#536471] shrink-0">
                    #{item.seed}
                  </span>
                </label>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 2-COLUMN WORKSPACE (side-by-side already from md/lg so preview pane shows both!) */}
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,360px)_1fr] xl:grid-cols-[minmax(0,470px)_1fr] gap-6 xl:gap-8 items-start">
        {/* Dominant visual anchor: Live 1:1 square artwork stage */}
        <div className="space-y-4">
          <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8]">
            <canvas
              ref={canvasRef}
              data-testid="generator-canvas"
              className="w-full h-full block"
              aria-label={`Предпросмотр обложки: ${recipe.moodLabel}`}
            />

            {isGenerating && (
              <div className="absolute inset-0 bg-[#0F1419]/65 flex flex-col items-center justify-center gap-2.5 text-white p-4 text-center">
                <Loader2 className="w-7 h-7 animate-spin" aria-hidden="true" />
                <span className="text-[13px] font-medium">
                  {generatingStatus || 'Создаём обложку…'}
                </span>
              </div>
            )}

            {showGuides && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
              >
                <div className="absolute inset-[7.2%] border border-dashed border-white/65" />
                <div className="absolute left-1/2 inset-y-0 w-px bg-white/30" />
                <div className="absolute top-1/2 inset-x-0 h-px bg-white/30" />
                <div className="absolute top-2.5 left-3 text-[11px] font-mono text-white bg-black/55 px-1.5 py-0.5 rounded">
                  Зона текста · без внешней рамки
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportMaster}
                disabled={isExporting}
                className="inline-flex items-center gap-2 h-10 px-4 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-60 text-white text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                <span>
                  {isExporting
                    ? 'Рендер 3000px…'
                    : `Экспорт 3000×3000 ${exportFormat.toUpperCase()}`}
                </span>
              </button>

              <div className="inline-flex rounded-md border border-[#DFE3E8] overflow-hidden bg-[#FFFFFF]">
                {(['jpeg', 'png'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    aria-pressed={exportFormat === fmt}
                    onClick={() => setExportFormat(fmt)}
                    className={`h-10 px-2 text-[11px] font-mono uppercase cursor-pointer ${
                      exportFormat === fmt
                        ? 'bg-[#EFF1F4] text-[#0F1419] font-semibold'
                        : 'text-[#536471] hover:text-[#0F1419]'
                    }`}
                  >
                    {fmt === 'jpeg' ? 'JPG' : 'PNG'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleSaveToLibrary}
                disabled={isSaving}
                className="inline-flex items-center gap-2 h-10 px-3.5 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-60 text-[#0F1419] border border-[#DFE3E8] text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BookmarkPlus className="w-4 h-4" aria-hidden="true" />
                <span>{isSaving ? 'Сохранение…' : 'В медиатеку'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowGuides((v) => !v)}
              aria-pressed={showGuides}
              className={`inline-flex items-center gap-1.5 h-10 px-3 text-[12px] font-medium rounded-md border whitespace-nowrap shrink-0 cursor-pointer ${
                showGuides
                  ? 'bg-[#EFF1F4] border-[#0F1419] text-[#0F1419]'
                  : 'bg-[#FFFFFF] border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              <Grid className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Сетка</span>
            </button>
          </div>

          {recipe.hasProviderBadge && recipe.generatedImageUrl && (
            <p className="text-[12px] text-[#B45309] leading-relaxed">
              Бесплатное нейро-фото может содержать подпись сервиса в правом нижнем углу —
              правила дистрибуции запрещают чужие логотипы. Проверьте край и при необходимости
              подрежьте его ползунком «Кадрирование краёв» справа (обычно 6–8%).
            </p>
          )}

          {recipe.generatedImageUrl && (() => {
            const srcDim = recipe.generatedSourceSize ?? 768;
            const factor = 3000 / Math.max(1, srcDim);
            return (
              <p
                className={`text-[12px] leading-relaxed ${
                  factor > 2.01 ? 'text-[#B45309]' : 'text-[#536471]'
                }`}
              >
                Исходник {srcDim}×{srcDim} px
                {factor > 2.01 ? ` (увеличение ${factor.toFixed(1)}× до 3000 px — проверьте мелкие детали)` : ''} —
                при экспорте выполняется многошаговый апскейл до 3000×3000 px с unsharp mask,
                а плёночное зерно накладывается после увеличения.
              </p>
            );
          })()}

          {recipe.svgOverlay && svgToDataUrl(recipe.svgOverlay) && (
            <div className="flex items-center gap-3 text-[12px] text-[#536471]">
              <img
                src={svgToDataUrl(recipe.svgOverlay)!}
                alt="Векторный арт-слой"
                className="w-10 h-10 rounded-[4px] border border-[#DFE3E8] bg-[#14171C] object-contain shrink-0"
              />
              <span className="leading-snug">
                Векторный ИИ-слой очищен на сервере и отображается как безопасное изображение SVG.
              </span>
            </div>
          )}

          {recipe.artDirectionNote && (
            <p className="text-[13px] text-[#536471] leading-relaxed">
              <strong className="font-semibold text-[#0F1419]">
                ИИ арт-дирекшн:
              </strong>{' '}
              {recipe.artDirectionNote}
            </p>
          )}

          {/* Recent generated variants strip */}
          {history.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="flex items-baseline justify-between text-[12px] text-[#536471]">
                <span className="font-medium text-[#0F1419]">
                  Недавние варианты
                </span>
                <span className="font-mono tabular-nums">{history.length}</span>
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {history.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setPrompt(item.prompt);
                      setRecipe(item.recipe);
                    }}
                    title={`${item.label}: ${item.prompt}`}
                    aria-label={`Вернуть вариант: ${item.label}`}
                    className="w-14 h-14 rounded-[4px] overflow-hidden border border-[#DFE3E8] hover:border-[#0F1419] shrink-0 cursor-pointer bg-[#14171C]"
                  >
                    <img
                      src={item.thumbUrl}
                      alt={item.label}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}

          {previewUrl && (
            <StreamingPreview
              src={previewUrl}
              alt="Предпросмотр обложки"
              metadata={metadata}
            />
          )}
        </div>

        {/* Right Column: Fine-tuning & rule-safe typography */}
        <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-5 min-w-0">
          {/* Generated photo controls if raster AI image is active */}
          {recipe.generatedImageUrl && (
            <div className="pb-5 border-b border-[#DFE3E8] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[#0F1419]">
                  Сгенерированное фото ({recipe.generatedProvider || 'ИИ'})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setRecipe((prev) => ({
                      ...prev,
                      generatedImageUrl: null,
                      generatedProvider: undefined,
                      hasProviderBadge: false,
                      imageTrimPercent: 0,
                    }))
                  }
                  className="text-[12px] text-[#536471] hover:text-[#DC2626] cursor-pointer whitespace-nowrap"
                >
                  Убрать фото
                </button>
              </div>

              <label className="block space-y-1">
                <div className="flex items-center justify-between text-[12px] text-[#536471] tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Кадрирование краёв (срез рамок/угла)</span>
                  </span>
                  <span className="font-mono">{recipe.imageTrimPercent ?? 0}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={12}
                  step={0.5}
                  value={recipe.imageTrimPercent ?? 0}
                  onChange={(e) =>
                    setRecipe((prev) => ({
                      ...prev,
                      imageTrimPercent: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>

              <div className="grid grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                    <span>Контраст</span>
                    <span className="font-mono">{recipe.contrast}%</span>
                  </div>
                  <input
                    type="range"
                    min={80}
                    max={140}
                    value={recipe.contrast}
                    onChange={(e) =>
                      setRecipe((prev) => ({
                        ...prev,
                        contrast: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                    <span>Зерно</span>
                    <span className="font-mono">{recipe.grain}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={65}
                    value={recipe.grain}
                    onChange={(e) =>
                      setRecipe((prev) => ({
                        ...prev,
                        grain: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                    <span>Виньетка</span>
                    <span className="font-mono">{recipe.vignette}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={65}
                    value={recipe.vignette}
                    onChange={(e) =>
                      setRecipe((prev) => ({
                        ...prev,
                        vignette: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Rule-safe typography */}
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-[#0F1419]">
                Типографика по правилам
              </h2>
              <span className="text-[11px] text-[#536471] truncate">
                {safeLines.artistLine || 'Артист'}
                {safeLines.titleLine ? ` · ${safeLines.titleLine}` : ''}
              </span>
            </div>

            <TypographyControls
              idPrefix="gen"
              value={{
                typographyPlacement: recipe.typographyPlacement,
                includeArtist: recipe.includeArtist,
                includeTitle: recipe.includeTitle,
                textColor: recipe.textColor,
                textScale: recipe.textScale,
                textUppercase: recipe.textUppercase,
                textFont: recipe.textFont,
                textWeight: recipe.textWeight,
                textBackdrop: recipe.textBackdrop,
                textTrackingEm: recipe.textTrackingEm,
              }}
              onChange={(patch) => setRecipe((prev) => ({ ...prev, ...patch }))}
            />
          </div>

          {/* Style, Motif & Palette (for Instant Art / AI Vector modes) */}
          {!recipe.generatedImageUrl && (
            <div className="pt-5 border-t border-[#DFE3E8] space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[13px] font-semibold text-[#0F1419]">
                  Стиль и сюжет (локальный арт)
                </h2>
                <div className="flex items-center gap-3">
                  {recipe.svgOverlay && (
                    <button
                      type="button"
                      onClick={() =>
                        setRecipe((prev) => ({
                          ...prev,
                          svgOverlay: null,
                          artDirectionNote: undefined,
                        }))
                      }
                      className="text-[12px] text-[#536471] hover:text-[#0F1419] cursor-pointer whitespace-nowrap"
                    >
                      Снять SVG
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setRecipe((prev) => ({
                        ...prev,
                        baseImageId: null,
                        seed: prev.seed + 31,
                      }))
                    }
                    className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
                  >
                    Новый вариант
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1 p-1 bg-[#F5F6F8] rounded-md">
                {STYLE_OPTIONS.map((opt) => {
                  const active = recipe.style === opt.id && !recipe.baseImageId;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setRecipe((prev) => ({
                          ...prev,
                          style: opt.id,
                          baseImageId: null,
                        }))
                      }
                      className={`px-2.5 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                          : 'text-[#536471] hover:text-[#0F1419]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <span className="text-[12px] text-[#536471] block">
                  Силуэт в кадре
                </span>
                <div className="flex flex-wrap gap-1">
                  {MOTIF_OPTIONS.map((opt) => {
                    const active = (recipe.motif ?? 'auto') === opt.id && !recipe.baseImageId;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setRecipe((prev) => ({
                            ...prev,
                            motif: opt.id,
                            baseImageId: null,
                            svgOverlay: null,
                          }))
                        }
                        className={`px-2 py-1 text-[12px] rounded-[4px] border whitespace-nowrap cursor-pointer ${
                          active
                            ? 'border-[#0F1419] bg-[#F5F6F8] text-[#0F1419] font-medium'
                            : 'border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-[#536471] mr-1">
                    Палитра
                  </span>
                  {recipe.palette.map((hex, i) => (
                    <label
                      key={i}
                      className="relative w-7 h-7 rounded-[4px] border border-[#DFE3E8] overflow-hidden cursor-pointer block"
                      title={`Цвет ${i + 1}: ${hex}`}
                    >
                      <input
                        type="color"
                        aria-label={`Цвет палитры ${i + 1}`}
                        value={hex}
                        onChange={(e) => updatePaletteColor(i, e.target.value)}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                      <span
                        className="block w-full h-full"
                        style={{ backgroundColor: hex }}
                      />
                    </label>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-4 flex-1 min-w-[180px]">
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                      <span>Зерно</span>
                      <span className="font-mono">{recipe.grain}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={80}
                      value={recipe.grain}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          grain: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                      <span>Сложность</span>
                      <span className="font-mono">{recipe.complexity}/10</span>
                    </div>
                    <input
                      type="range"
                      min={2}
                      max={10}
                      value={recipe.complexity}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          complexity: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* Optional photographic base texture from library */}
          <div className="pt-5 border-t border-[#DFE3E8] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-[#0F1419]">
                Фото-подложка из медиатеки
              </h2>
              {baseCover && !recipe.generatedImageUrl && (
                <span className="text-[11px] font-mono tabular-nums text-[#536471]">
                  Слой {recipe.baseImageOpacity}%
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() =>
                  setRecipe((prev) => ({
                    ...prev,
                    baseImageId: null,
                    generatedImageUrl: null,
                    hasProviderBadge: false,
                  }))
                }
                className={`h-12 px-3 rounded-[4px] border text-[12px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  recipe.baseImageId === null && !recipe.generatedImageUrl
                    ? 'border-[#0F1419] bg-[#F5F6F8] text-[#0F1419]'
                    : 'border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                Чистый арт
              </button>

              {covers.map((item) => {
                const active =
                  recipe.baseImageId === item.id && !recipe.generatedImageUrl;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      setRecipe((prev) => ({
                        ...prev,
                        generatedImageUrl: null,
                        hasProviderBadge: false,
                        baseImageId: item.id,
                        baseImageOpacity:
                          prev.baseImageId === null ? 88 : prev.baseImageOpacity,
                      }))
                    }
                    aria-label={`Использовать ${item.name} как фото-подложку`}
                    className={`relative w-12 h-12 rounded-[4px] overflow-hidden border-2 shrink-0 cursor-pointer ${
                      active
                        ? 'border-[#0F1419]'
                        : 'border-transparent opacity-80 hover:opacity-100'
                    }`}
                  >
                    <SafeImage
                      src={item.src}
                      alt={item.name}
                      className="w-full h-full object-cover"
                    />
                  </button>
                );
              })}
            </div>

            {baseCover && !recipe.generatedImageUrl && (
              <input
                type="range"
                aria-label="Плотность фото-подложки"
                min={15}
                max={100}
                value={recipe.baseImageOpacity}
                onChange={(e) =>
                  setRecipe((prev) => ({
                    ...prev,
                    baseImageOpacity: Number(e.target.value),
                  }))
                }
                className="w-full"
              />
            )}
          </div>

          {/* Collapsible external prompt exporter */}
          <div className="pt-4 border-t border-[#DFE3E8]">
            <button
              type="button"
              aria-expanded={showExternal}
              onClick={() => setShowExternal((v) => !v)}
              className="w-full flex items-center justify-between text-[13px] font-medium text-[#536471] hover:text-[#0F1419] cursor-pointer"
            >
              <span>Готовый промпт для внешних генераторов (RU / EN)</span>
              {showExternal ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            {showExternal && (
              <div className="mt-3 space-y-3 text-[12px]">
                <p className="text-[#536471] leading-relaxed">
                  Скопируйте промпт с запретом рамок, логотипов и лишнего текста для
                  любого стороннего фото-генератора, затем загрузите файл сюда для
                  проверки, гибрида и экспорта 3000×3000 JPG.
                </p>

                {(['ru', 'en'] as const).map((lang) => (
                  <div key={lang} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[#0F1419]">
                        {lang === 'ru' ? 'На русском' : 'In English'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyPrompt(lang)}
                        className="inline-flex items-center gap-1 text-[#1D4ED8] hover:text-[#1E40AF] font-medium cursor-pointer"
                      >
                        {copiedLang === lang ? (
                          <Check
                            className="w-3.5 h-3.5 text-[#15803D]"
                            aria-hidden="true"
                          />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {copiedLang === lang ? 'Скопировано' : 'Копировать'}
                        </span>
                      </button>
                    </div>
                    <p className="p-2.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419] leading-relaxed select-all">
                      {lang === 'ru' ? externalPrompts.ru : externalPrompts.en}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
