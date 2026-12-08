import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bookmark,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Dices,
  Download,
  GitBranch,
  GitMerge,
  Grid,
  History,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Redo2,
  RefreshCw,
  Scale,
  Sparkles,
  Square,
  Undo2,
  Unlock,
  Wand2,
} from 'lucide-react';
import type {
  AiConceptExpansionItem,
  ArtRecipe,
  BatchCountOption,
  ConceptStyleId,
  CoverAsset,
  GenerationHistoryEntry,
  GenerationMode,
  GenerationReproducibilityRecord,
  PhotoSizeOption,
  ProceduralStyle,
  ProjectTypographySettings,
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
} from '../utils/canvasEngine';
import { computeUpscaleSteps } from '../utils/upscaleEngine';
import {
  FreeImageRateLimitError,
  requestAiArtDirection,
  requestAiConceptExpansion,
  requestFreeImageGeneration,
} from '../utils/apiClient';
import {
  BATCH_COUNT_OPTIONS,
  CONCEPT_STYLES,
  buildConceptBatch,
  buildReproducibilityRecord,
  getConceptStyleById,
  pickBatchConceptStyles,
} from '../utils/conceptEngine';
import { crossoverRecipes } from '../utils/recipeMutations';
import {
  useHistoryState,
  useScopedUndoRedoShortcuts,
} from '../hooks/useHistoryState';
import { GenerationHistoryPanel } from './GenerationHistoryPanel';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';
import { TypographyControls } from './TypographyControls';
import { VariationStudioPanel } from './VariationStudioPanel';

type GeneratorSubMode = 'concepts' | 'variations' | 'history';

export interface GeneratorLaunchRequest {
  nonce: number;
  prompt?: string;
  recipe?: Partial<ArtRecipe>;
  autoVariations?: boolean;
  variationParentId?: string;
  replayEntry?: GenerationHistoryEntry;
  autoRunReplay?: boolean;
  conceptStyleId?: ConceptStyleId;
}

interface GeneratorViewProps {
  projectId: string;
  metadata: ReleaseMetadata;
  projectTypography: ProjectTypographySettings;
  onChangeProjectTypography: (patch: Partial<ProjectTypographySettings>) => void;
  covers: CoverAsset[];
  allCovers: CoverAsset[];
  projectReferences: CoverAsset[];
  generationHistory: GenerationHistoryEntry[];
  onRecordGenerationHistory: (entries: GenerationHistoryEntry[]) => void;
  aiConfigured?: boolean;
  launchRequest?: GeneratorLaunchRequest | null;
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
    generationMode?: GenerationMode | 'variation' | 'refine';
    recipe?: ArtRecipe;
    recipeSnapshot?: Partial<ArtRecipe>;
    generationRecord?: GenerationReproducibilityRecord;
  }) => Promise<string | void>;
  onSendToCompare?: (ids: string[]) => void;
  onOpenReferenceLibrary?: () => void;
  onNotify: (message: string) => void;
}

interface BatchSeriesItem {
  id: string;
  seed: number;
  styleId?: ConceptStyleId;
  styleLabel: string;
  refinedPromptRu: string;
  artDirectionNote?: string;
  mode: GenerationMode;
  prompt: string;
  thumbUrl: string;
  recipe: ArtRecipe;
  record: GenerationReproducibilityRecord;
  selected: boolean;
}

const MODE_OPTIONS: Array<{
  id: GenerationMode;
  label: string;
  hint: string;
}> = [
  {
    id: 'local',
    label: 'Мгновенный арт',
    hint: 'Без лимитов и ключа: 9 художественных интерпретаций, SVG-композиции и мастер 3000×3000',
  },
  {
    id: 'ai-vector',
    label: 'ИИ арт-слой',
    hint: 'Gemini создаёт уникальную композицию, палитру и векторный SVG-слой',
  },
  {
    id: 'photo',
    label: 'Нейро-фото',
    hint: 'Бесплатный Pollinations (пауза ~45 сек между кадрами в серии)',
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

function buildInitialRecipe(
  typography: ProjectTypographySettings,
  baseImageId: string | null
): ArtRecipe {
  return {
    ...parsePromptToRecipe(PROMPT_QUICK_IDEAS[0].prompt, 'atmosphere', 101),
    baseImageId,
    baseImageOpacity: 90,
    grain: 18,
    typographyPlacement: typography.typographyPlacement,
    includeArtist: typography.includeArtist,
    includeTitle: typography.includeTitle,
    textColor: typography.textColor,
    textScale: typography.textScale,
    textUppercase: typography.textUppercase,
    textFont: typography.textFont,
    textWeight: typography.textWeight,
    textBackdrop: typography.textBackdrop,
    textTrackingEm: typography.textTrackingEm,
  };
}

export function GeneratorView({
  projectId,
  metadata,
  projectTypography,
  onChangeProjectTypography,
  covers,
  allCovers,
  projectReferences,
  generationHistory,
  onRecordGenerationHistory,
  aiConfigured = false,
  launchRequest,
  onSaveGenerated,
  onSendToCompare,
  onOpenReferenceLibrary,
  onNotify,
}: GeneratorViewProps) {
  const [subMode, setSubMode] = useState<GeneratorSubMode>('concepts');
  const [variationParentId, setVariationParentId] = useState<string | null>(null);
  const [prompt, setPrompt] = useState(PROMPT_QUICK_IDEAS[0].prompt);
  const [mode, setMode] = useState<GenerationMode>('local');
  const [batchCount, setBatchCount] = useState<BatchCountOption>(4);
  const [selectedStyles, setSelectedStyles] = useState<ConceptStyleId[]>([]);
  const [expandWithAi, setExpandWithAi] = useState(false);
  const [attachedRefIds, setAttachedRefIds] = useState<string[]>(() =>
    projectReferences.slice(0, 2).map((r) => r.id)
  );
  const [photoSize, setPhotoSize] = useState<PhotoSizeOption>(1024);
  const [seedLocked, setSeedLocked] = useState(false);
  const [seedCounter, setSeedCounter] = useState(1);

  const recipeHistory = useHistoryState<ArtRecipe>(() =>
    buildInitialRecipe(projectTypography, covers[0]?.id ?? null)
  );
  const recipe = recipeHistory.value;
  const setRecipe = recipeHistory.set;

  const [stagedRecord, setStagedRecord] = useState<GenerationReproducibilityRecord | null>(null);
  const [seriesItems, setSeriesItems] = useState<BatchSeriesItem[]>([]);
  const [isSeriesRunning, setIsSeriesRunning] = useState(false);
  const [seriesStatus, setSeriesStatus] = useState('');
  const [isBulkSaving, setIsBulkSaving] = useState(false);
  const [exportFormat, setExportFormat] = useState<'jpeg' | 'png'>('jpeg');
  const [showGuides, setShowGuides] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [showExternal, setShowExternal] = useState(false);
  const [showAdvancedControls, setShowAdvancedControls] = useState(false);
  const [copiedLang, setCopiedLang] = useState<'ru' | 'en' | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const seriesCancelRef = useRef(false);
  const lastProjectIdRef = useRef<string>(projectId);
  const lastLaunchNonceRef = useRef<number | null>(launchRequest?.nonce ?? null);

  useScopedUndoRedoShortcuts(
    rootRef,
    recipeHistory.undo,
    recipeHistory.redo,
    recipeHistory.canUndo,
    recipeHistory.canRedo
  );

  // Strictly isolate Generator state when switching active project
  useEffect(() => {
    if (projectId === lastProjectIdRef.current) return;
    lastProjectIdRef.current = projectId;
    seriesCancelRef.current = true;
    setSeriesItems([]);
    setStagedRecord(null);
    setGenError(null);
    setPromptError(null);
    setAttachedRefIds(projectReferences.slice(0, 2).map((r) => r.id));
    setVariationParentId(covers[0]?.id ?? null);
    recipeHistory.reset(buildInitialRecipe(projectTypography, covers[0]?.id ?? null));
  }, [projectId, projectTypography, projectReferences, covers, recipeHistory]);

  // Keep attachedRefIds clean if references were unpinned
  useEffect(() => {
    const valid = new Set(projectReferences.map((r) => r.id));
    setAttachedRefIds((prev) => prev.filter((id) => valid.has(id)));
  }, [projectReferences]);

  // Lookup base cover across project + shared pool so variation lineage renders cleanly
  const baseCover = useMemo(() => {
    if (!recipe.baseImageId) return null;
    return (
      covers.find((c) => c.id === recipe.baseImageId) ??
      allCovers.find((c) => c.id === recipe.baseImageId) ??
      null
    );
  }, [covers, allCovers, recipe.baseImageId]);

  const attachedRefs = useMemo(
    () => projectReferences.filter((r) => attachedRefIds.includes(r.id)),
    [projectReferences, attachedRefIds]
  );

  const referencePalette = useMemo(() => {
    for (const ref of attachedRefs) {
      const rp = ref.recipe?.palette ?? ref.metrics?.palette;
      if (rp && rp.length >= 2) return rp;
    }
    return null;
  }, [attachedRefs]);

  const safeLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);
  const activeModeInfo = MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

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

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownSec]);

  // Live 1:1 canvas render
  useEffect(() => {
    let active = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderProceduralCover(canvas, recipe, metadata, baseCover?.src ?? null, 900)
      .then(() => {
        if (!active || !canvasRef.current) return;
        try {
          setPreviewUrl(canvasRef.current.toDataURL('image/jpeg', 0.8));
        } catch {
          // ignore tainted canvas
        }
      })
      .catch(() => {
        // keep previous frame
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
        ? allCovers.find((x) => x.id === itemRecipe.baseImageId)?.src ?? null
        : null;
      await renderProceduralCover(c, itemRecipe, metadata, thumbBase, dim);
      return c.toDataURL('image/jpeg', 0.78);
    } finally {
      c.width = 0;
      c.height = 0;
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

  const runConceptBatchGeneration = async (opts?: {
    overridePrompt?: string;
    overrideCount?: BatchCountOption;
    overrideStyles?: ConceptStyleId[];
    overrideSeed?: number;
    overrideMode?: GenerationMode;
    overrideRefIds?: string[];
  }) => {
    const targetPrompt = (opts?.overridePrompt ?? prompt).trim();
    if (!targetPrompt) {
      setPromptError('Введите описание идеи будущей обложки.');
      return;
    }
    setPromptError(null);
    setGenError(null);

    const targetCount: BatchCountOption = opts?.overrideCount ?? batchCount;
    const targetStyles = opts?.overrideStyles ?? selectedStyles;
    const targetMode: GenerationMode = opts?.overrideMode ?? mode;
    const targetRefIds = opts?.overrideRefIds ?? attachedRefIds;

    const nextCounter = seedCounter + 1;
    setSeedCounter(nextCounter);

    const baseSeed =
      typeof opts?.overrideSeed === 'number'
        ? Math.max(1, Math.round(opts.overrideSeed))
        : seedLocked
        ? recipe.seed
        : Math.floor(Math.random() * 750_000) + 1000 + nextCounter * 13;

    setIsSeriesRunning(true);
    seriesCancelRef.current = false;
    setSeriesItems([]);

    const pickedStyleIds = pickBatchConceptStyles(targetCount, targetStyles, baseSeed);
    let aiExpansions: AiConceptExpansionItem[] | null = null;
    let expansionModel: string | null = null;

    if (expandWithAi && aiConfigured) {
      setSeriesStatus(`Gemini придумывает ${targetCount} концепций…`);
      try {
        const refHint = attachedRefs.map((r) => r.name).join(', ');
        const exp = await requestAiConceptExpansion({
          prompt: targetPrompt,
          styles: pickedStyleIds,
          metadata,
          referenceHint: refHint || undefined,
        });
        aiExpansions = exp.concepts;
        expansionModel = exp.modelUsed;
      } catch {
        // Silent graceful fallback to deterministic local concept expansion
        aiExpansions = null;
      }
    }

    const specs = buildConceptBatch({
      originalPrompt: targetPrompt,
      count: targetCount,
      selectedStyles: pickedStyleIds,
      baseSeed,
      typography: {
        typographyPlacement: recipe.typographyPlacement,
        includeArtist: recipe.includeArtist,
        includeTitle: recipe.includeTitle,
        textColor: recipe.textColor,
        textScale: recipe.textScale,
        textUppercase: recipe.textUppercase,
        textFont: recipe.textFont ?? projectTypography.textFont,
        textWeight: recipe.textWeight ?? projectTypography.textWeight,
        textBackdrop: recipe.textBackdrop ?? projectTypography.textBackdrop,
        textTrackingEm: recipe.textTrackingEm ?? projectTypography.textTrackingEm,
      },
      aiExpansions,
      referencePalette,
    });

    const collected: BatchSeriesItem[] = [];
    const historyEntries: GenerationHistoryEntry[] = [];

    try {
      for (let i = 0; i < specs.length; i++) {
        if (seriesCancelRef.current) break;
        const spec = specs[i];

        if (targetMode === 'local') {
          setSeriesStatus(`Концепция ${i + 1} из ${specs.length}: ${spec.shortLabel}…`);
          const thumbUrl = await renderRecipeThumb(spec.recipe, 280);
          const record = buildReproducibilityRecord({
            originalPrompt: spec.originalPrompt,
            refinedPrompt: spec.refinedPromptRu,
            refinedPromptEn: spec.refinedPromptEn,
            model: expansionModel
              ? `SLEEVE Canvas v2 + ${expansionModel}`
              : 'SLEEVE Concept Engine v2',
            provider: expansionModel ? 'Локальный Canvas + Gemini' : 'Локальный движок (офлайн)',
            seed: spec.seed,
            conceptStyleId: spec.styleId,
            recipe: spec.recipe,
            referenceIds: targetRefIds,
            extraParams: {
              batchCount: targetCount,
              engine: 'local',
              aiExpanded: Boolean(expansionModel),
            },
          });
          const id = `cpt-${Date.now()}-${i}-${spec.seed}`;
          const item: BatchSeriesItem = {
            id,
            seed: spec.seed,
            styleId: spec.styleId,
            styleLabel: spec.styleLabel,
            refinedPromptRu: spec.refinedPromptRu,
            artDirectionNote: spec.artDirectionNote,
            mode: 'local',
            prompt: spec.originalPrompt,
            thumbUrl,
            recipe: spec.recipe,
            record,
            selected: true,
          };
          collected.push(item);
          setSeriesItems([...collected]);
          historyEntries.push({
            id: `h-${id}`,
            projectId,
            label: spec.styleLabel,
            mode: 'local',
            thumbUrl,
            record,
            recipe: spec.recipe,
          });
        } else if (targetMode === 'ai-vector') {
          setSeriesStatus(`ИИ арт-слой ${i + 1} из ${specs.length}: ${spec.shortLabel}…`);
          try {
            const result = await requestAiArtDirection({
              prompt: spec.refinedPromptRu,
              preferredStyle: spec.recipe.style,
              metadata,
            });
            const itemRecipe: ArtRecipe = {
              ...spec.recipe,
              style: result.style,
              palette: result.palette,
              moodLabel: `${spec.shortLabel} · ${result.moodLabel}`,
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
            const record = buildReproducibilityRecord({
              originalPrompt: spec.originalPrompt,
              refinedPrompt: result.externalPromptRu || spec.refinedPromptRu,
              refinedPromptEn: result.externalPromptEn || spec.refinedPromptEn,
              model: 'Gemini Art Direction + SVG',
              provider: 'server /api/generate-direction',
              seed: spec.seed,
              conceptStyleId: spec.styleId,
              recipe: itemRecipe,
              referenceIds: targetRefIds,
              extraParams: { batchCount: targetCount, engine: 'ai-vector' },
            });
            const id = `cpt-vec-${Date.now()}-${i}`;
            const item: BatchSeriesItem = {
              id,
              seed: spec.seed,
              styleId: spec.styleId,
              styleLabel: spec.styleLabel,
              refinedPromptRu: record.refinedPrompt,
              artDirectionNote: result.artDirectionNote,
              mode: 'ai-vector',
              prompt: spec.originalPrompt,
              thumbUrl,
              recipe: itemRecipe,
              record,
              selected: true,
            };
            collected.push(item);
            setSeriesItems([...collected]);
            historyEntries.push({
              id: `h-${id}`,
              projectId,
              label: `${spec.shortLabel} (ИИ SVG)`,
              mode: 'ai-vector',
              thumbUrl,
              record,
              recipe: itemRecipe,
            });
          } catch (err) {
            setGenError(
              err instanceof Error
                ? `Остановлено на ${i + 1}/${specs.length}: ${err.message}`
                : 'Не удалось получить ответ Gemini.'
            );
            break;
          }
        } else {
          // Photo mode (Pollinations) with cooldown
          if (i > 0) {
            const ok = await sleepWithCancel(45, `Фото ${i + 1}/${specs.length}`);
            if (!ok) break;
          }
          setSeriesStatus(`Нейро-фото ${i + 1} из ${specs.length}: ${spec.shortLabel}…`);
          try {
            const res = await requestFreeImageGeneration({
              prompt: spec.refinedPromptEn.slice(0, 880),
              styleHint: spec.recipe.style,
              seed: spec.seed,
              size: photoSize,
            });
            const actualDim = Math.min(res.width || photoSize, res.height || photoSize);
            const itemRecipe: ArtRecipe = {
              ...spec.recipe,
              generatedImageUrl: res.dataUrl,
              generatedSourceSize: actualDim,
              generatedProvider: res.provider,
              hasProviderBadge: res.hasProviderBadge,
              svgOverlay: null,
              baseImageId: null,
              grain: 12,
              vignette: 18,
              contrast: 104,
              moodLabel: `${spec.shortLabel} · ${actualDim}px`,
              externalPromptEn: res.englishPrompt,
            };
            const thumbUrl = await renderRecipeThumb(itemRecipe, 280);
            const record = buildReproducibilityRecord({
              originalPrompt: spec.originalPrompt,
              refinedPrompt: spec.refinedPromptRu,
              refinedPromptEn: res.englishPrompt || spec.refinedPromptEn,
              model: res.provider,
              provider: 'Pollinations (через сервер)',
              seed: spec.seed,
              conceptStyleId: spec.styleId,
              recipe: itemRecipe,
              referenceIds: targetRefIds,
              extraParams: {
                batchCount: targetCount,
                engine: 'photo',
                sourceSize: actualDim,
              },
            });
            const id = `cpt-ph-${Date.now()}-${i}`;
            const item: BatchSeriesItem = {
              id,
              seed: spec.seed,
              styleId: spec.styleId,
              styleLabel: `${spec.shortLabel} · ${actualDim}px`,
              refinedPromptRu: spec.refinedPromptRu,
              artDirectionNote: spec.artDirectionNote,
              mode: 'photo',
              prompt: spec.originalPrompt,
              thumbUrl,
              recipe: itemRecipe,
              record,
              selected: true,
            };
            collected.push(item);
            setSeriesItems([...collected]);
            historyEntries.push({
              id: `h-${id}`,
              projectId,
              label: `${spec.shortLabel} (Фото ${actualDim}px)`,
              mode: 'photo',
              thumbUrl,
              record,
              recipe: itemRecipe,
            });
          } catch (err) {
            if (err instanceof FreeImageRateLimitError && err.directUrl) {
              try {
                const directUrl = await fetchDirectImageAsDataUrl(err.directUrl);
                const itemRecipe: ArtRecipe = {
                  ...spec.recipe,
                  generatedImageUrl: directUrl,
                  generatedSourceSize: photoSize,
                  generatedProvider: 'Pollinations (браузер)',
                  hasProviderBadge: true,
                  svgOverlay: null,
                  baseImageId: null,
                  grain: 12,
                  vignette: 18,
                  contrast: 104,
                  moodLabel: `${spec.shortLabel} · ${photoSize}px`,
                  externalPromptEn: err.englishPrompt || spec.refinedPromptEn,
                };
                const thumbUrl = await renderRecipeThumb(itemRecipe, 280);
                const record = buildReproducibilityRecord({
                  originalPrompt: spec.originalPrompt,
                  refinedPrompt: spec.refinedPromptRu,
                  refinedPromptEn: err.englishPrompt || spec.refinedPromptEn,
                  model: 'Pollinations Direct',
                  provider: 'Pollinations (браузер)',
                  seed: spec.seed,
                  conceptStyleId: spec.styleId,
                  recipe: itemRecipe,
                  referenceIds: targetRefIds,
                  extraParams: { batchCount: targetCount, engine: 'photo', sourceSize: photoSize },
                });
                const id = `cpt-ph-${Date.now()}-${i}`;
                collected.push({
                  id,
                  seed: spec.seed,
                  styleId: spec.styleId,
                  styleLabel: `${spec.shortLabel} · ${photoSize}px`,
                  refinedPromptRu: spec.refinedPromptRu,
                  mode: 'photo',
                  prompt: spec.originalPrompt,
                  thumbUrl,
                  recipe: itemRecipe,
                  record,
                  selected: true,
                });
                setSeriesItems([...collected]);
                historyEntries.push({
                  id: `h-${id}`,
                  projectId,
                  label: `${spec.shortLabel} (Фото)`,
                  mode: 'photo',
                  thumbUrl,
                  record,
                  recipe: itemRecipe,
                });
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
                ? `Остановлено на ${i + 1}/${specs.length}: ${err.message}`
                : 'Ошибка генерации нейро-фото.'
            );
            break;
          }
        }
      }

      if (collected.length > 0) {
        setRecipe(collected[0].recipe);
        setStagedRecord(collected[0].record);
        onRecordGenerationHistory(historyEntries);
        if (seriesCancelRef.current) {
          onNotify(`Генерация остановлена — готово ${collected.length} из ${specs.length}.`);
        } else {
          onNotify(
            collected.length === 1
              ? `Создана концепция «${collected[0].styleLabel}» (seed #${collected[0].seed}).`
              : `Создан пакет из ${collected.length} разных художественных концепций.`
          );
        }
      }
    } finally {
      setIsSeriesRunning(false);
      setSeriesStatus('');
    }
  };

  // Handle incoming launch requests (Dashboard replay, Library variations, Sidebar restore, Analyzer)
  useEffect(() => {
    if (!launchRequest || launchRequest.nonce === lastLaunchNonceRef.current) return;
    lastLaunchNonceRef.current = launchRequest.nonce;

    if (launchRequest.variationParentId) {
      setVariationParentId(launchRequest.variationParentId);
      setSubMode('variations');
      return;
    }

    if (launchRequest.replayEntry) {
      const entry = launchRequest.replayEntry;
      setSubMode('concepts');
      setPrompt(entry.record.originalPrompt || prompt);
      const nextMode: GenerationMode =
        entry.mode === 'photo' || entry.mode === 'ai-vector' ? entry.mode : 'local';
      setMode(nextMode);
      if (entry.record.conceptStyleId) {
        setSelectedStyles([entry.record.conceptStyleId]);
      }
      if (entry.record.referenceIds.length > 0) {
        setAttachedRefIds(entry.record.referenceIds);
      }
      setRecipe({ ...entry.recipe });
      setStagedRecord(entry.record);
      setSeedLocked(true);
      if (launchRequest.autoRunReplay) {
        void runConceptBatchGeneration({
          overridePrompt: entry.record.originalPrompt,
          overrideCount: 1,
          overrideStyles: entry.record.conceptStyleId ? [entry.record.conceptStyleId] : [],
          overrideSeed: entry.record.seed ?? entry.recipe.seed,
          overrideMode: nextMode,
          overrideRefIds: entry.record.referenceIds,
        });
      }
      return;
    }

    setSubMode('concepts');
    const nextPrompt = launchRequest.prompt?.trim() || prompt;
    if (launchRequest.prompt) setPrompt(launchRequest.prompt);
    if (launchRequest.conceptStyleId) setSelectedStyles([launchRequest.conceptStyleId]);
    if (launchRequest.recipe) {
      const merged: ArtRecipe = {
        ...recipe,
        ...launchRequest.recipe,
        seed:
          typeof launchRequest.recipe.seed === 'number'
            ? launchRequest.recipe.seed
            : recipe.seed,
      };
      setRecipe(merged);
      setMode(merged.generatedImageUrl ? 'photo' : 'local');
      if (launchRequest.autoVariations) {
        void runConceptBatchGeneration({
          overridePrompt: nextPrompt,
          overrideCount: 4,
          overrideSeed: merged.seed,
          overrideMode: 'local',
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launchRequest]);

  const toggleConceptStyle = (id: ConceptStyleId) => {
    setSelectedStyles((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const toggleAttachedRef = (id: string) => {
    setAttachedRefIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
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

      for (const item of chosen) {
        const offscreen = document.createElement('canvas');
        try {
          await renderProceduralCover(offscreen, item.recipe, metadata, null, 1500);
          const dataUrl = offscreen.toDataURL('image/jpeg', 0.92);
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
          const kind = item.styleId ?? (item.recipe.generatedImageUrl ? 'ai' : item.recipe.style);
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
            generationRecord: item.record,
          });
          if (typeof createdId === 'string') savedIds.push(createdId);
        } finally {
          offscreen.width = 0;
          offscreen.height = 0;
        }
      }

      if (openCompareAfter && onSendToCompare && savedIds.length > 0) {
        onSendToCompare(savedIds);
      } else {
        onNotify(`Сохранено в проект: ${chosen.length} концепций.`);
      }
    } catch {
      onNotify('Не удалось сохранить часть концепций.');
    } finally {
      setIsBulkSaving(false);
    }
  };

  const handleSaveSingleItemAndOpenVariations = async (item: BatchSeriesItem) => {
    setIsSaving(true);
    try {
      const offscreen = document.createElement('canvas');
      let dataUrl = '';
      try {
        await renderProceduralCover(offscreen, item.recipe, metadata, null, 1500);
        dataUrl = offscreen.toDataURL('image/jpeg', 0.92);
      } finally {
        offscreen.width = 0;
        offscreen.height = 0;
      }
      const slug = (metadata.mainArtists || 'cover')
        .split(',')[0]
        .trim()
        .toLowerCase()
        .replace(/[^a-zа-яё0-9]+/gi, '_');
      const name = `${slug}_${item.styleId ?? item.recipe.style}_s${item.seed}.jpg`;
      const isTextFree =
        item.recipe.typographyPlacement === 'none' ||
        (!item.recipe.includeArtist && !item.recipe.includeTitle) ||
        !safeLines.combined;
      const createdId = await onSaveGenerated({
        name,
        dataUrl,
        prompt: item.prompt,
        coverText: isTextFree ? '' : safeLines.combined,
        textFree: isTextFree,
        seed: item.seed,
        generationMode: item.mode,
        recipe: { ...item.recipe },
        recipeSnapshot: { ...item.recipe },
        generationRecord: item.record,
      });
      if (typeof createdId === 'string') {
        setVariationParentId(createdId);
        setSubMode('variations');
        onNotify(`Концепция «${name}» сохранена и выбрана родителем для вариаций.`);
      }
    } finally {
      setIsSaving(false);
    }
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
      const historyEntries: GenerationHistoryEntry[] = [];
      for (let i = 0; i < children.length; i++) {
        if (seriesCancelRef.current) break;
        const child = children[i];
        const thumbUrl = await renderRecipeThumb(child, 280);
        const styleName =
          STYLE_OPTIONS.find((s) => s.id === child.style)?.label ?? child.style;
        const pctB = Math.round(((i + 1) / (children.length + 1)) * 100);
        const label = `${styleName} · ${100 - pctB}/${pctB}`;
        const origPrompt = picked[0].prompt || prompt.trim();
        const record = buildReproducibilityRecord({
          originalPrompt: origPrompt,
          refinedPrompt: `Скрещивание рецептов (${100 - pctB}% ${picked[0].styleLabel} / ${pctB}% ${picked[1].styleLabel}): ${origPrompt}`,
          model: 'SLEEVE Crossover v2',
          provider: 'Локальный движок (офлайн)',
          seed: child.seed,
          recipe: child,
          referenceIds: attachedRefIds,
          extraParams: { ratioA: 100 - pctB, ratioB: pctB },
        });
        const id = `cross-${Date.now()}-${i}-${child.seed}`;
        built.push({
          id,
          seed: child.seed,
          styleLabel: label,
          refinedPromptRu: record.refinedPrompt,
          mode: 'local',
          prompt: origPrompt,
          thumbUrl,
          recipe: child,
          record,
          selected: true,
        });
        historyEntries.push({
          id: `h-${id}`,
          projectId,
          label: `Кроссовер ${label}`,
          mode: 'local',
          thumbUrl,
          record,
          recipe: child,
        });
      }
      if (built.length > 0) {
        setSeriesItems(built);
        setRecipe(built[1]?.recipe ?? built[0].recipe);
        setStagedRecord(built[1]?.record ?? built[0].record);
        onRecordGenerationHistory(historyEntries);
        onNotify(`Скрещено 2 концепции → получено ${built.length} промежуточных вариантов.`);
      }
    } finally {
      setIsSeriesRunning(false);
      setSeriesStatus('');
    }
  };

  const handleSaveToLibrary = async () => {
    setIsSaving(true);
    try {
      const offscreen = document.createElement('canvas');
      let dataUrl = '';
      try {
        await renderProceduralCover(offscreen, recipe, metadata, baseCover?.src ?? null, 1500);
        dataUrl = offscreen.toDataURL('image/jpeg', 0.92);
      } finally {
        offscreen.width = 0;
        offscreen.height = 0;
      }
      const isTextFree =
        recipe.typographyPlacement === 'none' ||
        (!recipe.includeArtist && !recipe.includeTitle) ||
        !safeLines.combined;
      const lines: string[] = [];
      if (!isTextFree) {
        if (recipe.includeArtist && safeLines.artistLine) lines.push(safeLines.artistLine);
        if (recipe.includeTitle && safeLines.titleLine) lines.push(safeLines.titleLine);
      }
      const slug = (metadata.mainArtists || 'cover')
        .split(',')[0]
        .trim()
        .toLowerCase()
        .replace(/[^a-zа-яё0-9]+/gi, '_');
      const kind = recipe.generatedImageUrl ? 'ai' : recipe.style;
      const name = `${slug}_${kind}_s${recipe.seed}.jpg`;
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
        stagedRecord?.parentCoverId
          ? [stagedRecord.parentCoverId]
          : baseCover && !recipe.generatedImageUrl
          ? [baseCover.id]
          : undefined;
      const trackingPx =
        (recipe.textTrackingEm ?? 0) > 0.03
          ? Math.round((recipe.textTrackingEm ?? 0) * 100) / 10
          : 0;
      const finalRecord =
        stagedRecord ??
        buildReproducibilityRecord({
          originalPrompt: prompt.trim(),
          refinedPrompt: externalPrompts.ru,
          refinedPromptEn: externalPrompts.en,
          model: recipe.generatedProvider || 'SLEEVE Concept Engine v2',
          provider: recipe.generatedImageUrl ? 'Pollinations' : 'Локальный движок (офлайн)',
          seed: recipe.seed,
          recipe,
          referenceIds: attachedRefIds,
          parentCoverId: parentIds?.[0] ?? null,
          parentCoverName: baseCover?.name,
        });
      const createdId = await onSaveGenerated({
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
        generationMode: stagedRecord?.variationModeId ? 'variation' : mode,
        recipe: { ...recipe },
        recipeSnapshot: { ...recipe },
        generationRecord: finalRecord,
      });
      if (typeof createdId === 'string') {
        const thumbUrl = await renderRecipeThumb(recipe, 220);
        onRecordGenerationHistory([
          {
            id: `h-save-${Date.now()}-${recipe.seed}`,
            projectId,
            label: recipe.moodLabel,
            mode: stagedRecord?.variationModeId ? 'variation' : mode,
            thumbUrl,
            coverId: createdId,
            record: finalRecord,
            recipe: { ...recipe },
          },
        ]);
      }
      onNotify(`Обложка «${name}» сохранена в проект (seed #${recipe.seed}).`);
    } catch {
      onNotify('Не удалось сохранить обложку в проект.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportMaster = async () => {
    setIsExporting(true);
    try {
      const master = document.createElement('canvas');
      try {
        await renderProceduralCover(master, recipe, metadata, baseCover?.src ?? null, 3000);
        const baseName = [metadata.mainArtists.split(',')[0], metadata.releaseTitle]
          .filter(Boolean)
          .join('_');
        const exported =
          exportFormat === 'png'
            ? await downloadCanvasAsPng(master, baseName || 'sleeve_cover')
            : await downloadCanvasAsJpg(master, baseName || 'sleeve_cover', 0.94);
        onNotify(
          `Скачан мастер ${exported.width}×${exported.height} sRGB ${exportFormat.toUpperCase()} (${formatBytes(exported.sizeBytes)}).`
        );
      } finally {
        master.width = 0;
        master.height = 0;
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка при экспорте 3000×3000.');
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
      window.setTimeout(() => setCopiedLang(null), 1800);
    } catch {
      onNotify('Буфер обмена недоступен — скопируйте текст вручную.');
    }
  };

  const handleTypographyUpdate = (patch: Partial<ProjectTypographySettings>) => {
    setRecipe((prev) => ({ ...prev, ...patch }));
    onChangeProjectTypography(patch);
  };

  const updatePaletteColor = (index: number, hex: string) => {
    setRecipe((prev) => {
      const next = [...prev.palette] as [string, string, string, string];
      next[index] = hex;
      return { ...prev, palette: next };
    });
  };

  return (
    <div ref={rootRef} className="max-w-[1160px] mx-auto space-y-5">
      {/* Page Title & Sub-mode tabs */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Генератор концепций
          </h1>
          <p className="text-[13px] text-[#536471] mt-0.5">
            1 промпт → 1, 2, 4 или 8 художественных интерпретаций, 8 режимов вариаций и полная воспроизводимость по seed.
          </p>
        </div>

        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 self-start md:self-end shrink-0">
          <div
            role="group"
            aria-label="Режим студии генерации"
            className="inline-flex items-center gap-1 p-1 bg-[#FFFFFF] border border-[#DFE3E8] rounded-md"
          >
            {(
              [
                { id: 'concepts', label: 'Концепции', icon: LayoutGrid },
                { id: 'variations', label: 'Вариации', icon: GitBranch },
                {
                  id: 'history',
                  label: `История (${generationHistory.length})`,
                  icon: History,
                },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = subMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  data-testid={`gen-submode-${tab.id}`}
                  aria-pressed={active}
                  onClick={() => setSubMode(tab.id)}
                  className={`inline-flex items-center gap-1.5 h-7 px-2.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer tabular-nums ${
                    active
                      ? 'bg-[#0F1419] text-white'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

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
              className="inline-flex items-center justify-center w-8 h-8 text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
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
              className="inline-flex items-center justify-center w-8 h-8 text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      {/* Sub-mode: Image Variations (8 modes) */}
      {subMode === 'variations' && (
        <VariationStudioPanel
          projectId={projectId}
          projectCovers={covers}
          allCovers={allCovers}
          initialParentId={variationParentId}
          metadata={metadata}
          typography={projectTypography}
          aiConfigured={aiConfigured}
          onStageRecipe={(nextRecipe, nextPrompt, record) => {
            setRecipe(nextRecipe);
            setPrompt(nextPrompt);
            setStagedRecord(record);
            setSubMode('concepts');
            onNotify(`Вариация «${nextRecipe.moodLabel}» открыта на сцене.`);
          }}
          onSaveVariation={onSaveGenerated}
          onRecordHistory={onRecordGenerationHistory}
          onSendToCompare={onSendToCompare}
          onNotify={onNotify}
        />
      )}

      {/* Sub-mode: History & Seed Reproducibility */}
      {subMode === 'history' && (
        <GenerationHistoryPanel
          entries={generationHistory}
          allCovers={allCovers}
          onRestoreToStage={(entry) => {
            setPrompt(entry.record.originalPrompt || prompt);
            setRecipe({ ...entry.recipe });
            setStagedRecord(entry.record);
            setSeedLocked(true);
            setSubMode('concepts');
            onNotify(`Настройки «${entry.label}» (seed #${entry.record.seed ?? '—'}) возвращены на сцену.`);
          }}
          onReplayExact={(entry) => {
            const nextMode: GenerationMode =
              entry.mode === 'photo' || entry.mode === 'ai-vector' ? entry.mode : 'local';
            setMode(nextMode);
            setPrompt(entry.record.originalPrompt || prompt);
            setSeedLocked(true);
            setSubMode('concepts');
            void runConceptBatchGeneration({
              overridePrompt: entry.record.originalPrompt,
              overrideCount: 1,
              overrideStyles: entry.record.conceptStyleId ? [entry.record.conceptStyleId] : [],
              overrideSeed: entry.record.seed ?? entry.recipe.seed,
              overrideMode: nextMode,
              overrideRefIds: entry.record.referenceIds,
            });
          }}
          onOpenVariationsFromCover={(coverId) => {
            setVariationParentId(coverId);
            setSubMode('variations');
          }}
        />
      )}

      {/* Sub-mode: Concept Exploration Studio (default) */}
      <div className={subMode === 'concepts' ? 'space-y-5' : 'hidden'}>
        {/* TOP FULL-WIDTH PROMPT & CONCEPT COMPOSER */}
        <section
          aria-label="Поле ввода промпта и параметров генерации"
          className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3.5"
        >
          <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
            <label
              htmlFor="cover-prompt-input"
              className="text-[14px] font-semibold text-[#0F1419]"
            >
              Промпт — опишите идею обложки
            </label>

            <div className="flex flex-wrap items-center gap-2">
              {/* Engine switcher */}
              <div
                role="group"
                aria-label="Движок генерации"
                className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#F5F6F8] rounded-md"
              >
                {MODE_OPTIONS.map((opt) => {
                  const active = mode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`gen-engine-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => {
                        setMode(opt.id);
                        setGenError(null);
                      }}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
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

              {/* Batch count 1 | 2 | 4 | 8 */}
              <div
                role="group"
                aria-label="Количество концепций"
                className="inline-flex items-center border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]"
              >
                {BATCH_COUNT_OPTIONS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    data-testid={`batch-count-${n}`}
                    aria-pressed={batchCount === n}
                    onClick={() => setBatchCount(n)}
                    disabled={isSeriesRunning}
                    className={`h-8 px-2.5 text-[12px] font-mono tabular-nums cursor-pointer ${
                      batchCount === n
                        ? 'bg-[#0F1419] text-white'
                        : 'text-[#536471] hover:text-[#0F1419]'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Prompt textarea + Primary Generate CTA */}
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
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isSeriesRunning) {
                  e.preventDefault();
                  void runConceptBatchGeneration();
                }
              }}
              placeholder="Например: одинокий маяк в серебристом тумане, ночь, красный свет, зерно плёнки 35мм, без текста"
              className="flex-1 min-h-[76px] sm:min-h-[64px] p-3 text-[14px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-none leading-relaxed"
            />

            {isSeriesRunning ? (
              <button
                type="button"
                onClick={() => {
                  seriesCancelRef.current = true;
                }}
                className="inline-flex items-center justify-center gap-2 sm:w-[210px] h-11 sm:h-auto px-4 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[13px] font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                <span className="truncate">Стоп · {seriesStatus || '…'}</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="create-series-btn"
                onClick={() => void runConceptBatchGeneration()}
                disabled={mode === 'photo' && cooldownSec > 0}
                className="inline-flex items-center justify-center gap-2 sm:w-[210px] h-11 sm:h-auto px-5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[14px] font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" aria-hidden="true" />
                <span>
                  {mode === 'photo' && cooldownSec > 0
                    ? `Повтор через ${cooldownSec}с`
                    : batchCount === 1
                    ? 'Сгенерировать'
                    : `Создать ×${batchCount}`}
                </span>
              </button>
            )}
          </div>

          {/* 9 Artistic Interpretation Styles selector */}
          <div className="space-y-1.5 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-medium text-[#536471]">
                Художественные интерпретации (9 стилей):{' '}
                <strong className="text-[#0F1419] font-medium">
                  {selectedStyles.length === 0
                    ? 'Авто-микс разных стилей'
                    : `Выбрано ${selectedStyles.length}`}
                </strong>
              </span>
              <span className="text-[#536471]">{activeModeInfo.hint}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                data-testid="concept-style-auto"
                aria-pressed={selectedStyles.length === 0}
                onClick={() => setSelectedStyles([])}
                className={`h-7 px-2.5 text-[11px] font-medium rounded border whitespace-nowrap cursor-pointer ${
                  selectedStyles.length === 0
                    ? 'bg-[#0F1419] text-white border-[#0F1419]'
                    : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                }`}
              >
                Авто-микс
              </button>
              {CONCEPT_STYLES.map((st) => {
                const active = selectedStyles.includes(st.id);
                return (
                  <button
                    key={st.id}
                    type="button"
                    data-testid={`concept-style-${st.id}`}
                    aria-pressed={active}
                    title={st.description}
                    onClick={() => toggleConceptStyle(st.id)}
                    className={`h-7 px-2.5 text-[11px] font-medium rounded border whitespace-nowrap cursor-pointer ${
                      active
                        ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                        : 'bg-[#F5F6F8] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                    }`}
                  >
                    {st.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Quick ideas */}
          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
            <span className="text-[#536471] mr-0.5">Идеи:</span>
            {PROMPT_QUICK_IDEAS.map((idea) => (
              <button
                key={idea.label}
                type="button"
                onClick={() => {
                  setPrompt(idea.prompt);
                  setPromptError(null);
                  setGenError(null);
                }}
                className="px-2 py-0.5 text-[11px] text-[#536471] hover:text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] rounded-[4px] whitespace-nowrap cursor-pointer"
              >
                {idea.label}
              </button>
            ))}
          </div>

          {/* Seed, AI prompt expansion & Project references bar */}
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

              {mode === 'photo' && (
                <div className="inline-flex items-center gap-1 pl-2 border-l border-[#DFE3E8]">
                  <span className="text-[11px] text-[#536471]">Размер:</span>
                  {PHOTO_SIZE_OPTIONS.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setPhotoSize(sz)}
                      className={`h-7 px-2 font-mono tabular-nums text-[11px] rounded border cursor-pointer ${
                        photoSize === sz
                          ? 'bg-[#0F1419] text-white border-[#0F1419]'
                          : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8]'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              )}

              {aiConfigured && (
                <label className="inline-flex items-center gap-1.5 pl-2 border-l border-[#DFE3E8] text-[11px] text-[#0F1419] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={expandWithAi}
                    onChange={(e) => setExpandWithAi(e.target.checked)}
                    className="accent-[#1D4ED8]"
                  />
                  <span>Уточнять промпты через ИИ (Gemini)</span>
                </label>
              )}
            </div>

            {/* Project References quick bar */}
            <div className="flex items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] text-[#536471]">
                <Bookmark className="w-3 h-3" aria-hidden="true" />
                <span>Референсы:</span>
              </span>
              {projectReferences.length === 0 ? (
                onOpenReferenceLibrary ? (
                  <button
                    type="button"
                    onClick={onOpenReferenceLibrary}
                    className="text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    + Выбрать в библиотеке
                  </button>
                ) : (
                  <span className="text-[11px] text-[#536471]">нет</span>
                )
              ) : (
                <div className="flex items-center gap-1">
                  {projectReferences.slice(0, 5).map((ref) => {
                    const active = attachedRefIds.includes(ref.id);
                    return (
                      <button
                        key={ref.id}
                        type="button"
                        onClick={() => toggleAttachedRef(ref.id)}
                        title={`${active ? 'Открепить' : 'Использовать'} референс «${ref.name}»`}
                        className={`w-7 h-7 rounded-[3px] overflow-hidden border-2 cursor-pointer ${
                          active ? 'border-[#1D4ED8]' : 'border-transparent opacity-50 hover:opacity-100'
                        }`}
                      >
                        <SafeImage src={ref.src} alt={ref.name} className="w-full h-full object-cover" />
                      </button>
                    );
                  })}
                </div>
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
              <button
                type="button"
                onClick={() => {
                  setMode('local');
                  void runConceptBatchGeneration({ overrideMode: 'local' });
                }}
                className="h-8 px-3 text-[12px] font-medium text-white bg-[#0F1419] hover:bg-[#1F2937] rounded-md whitespace-nowrap cursor-pointer shrink-0"
              >
                Создать в «Мгновенном арте»
              </button>
            </div>
          )}
        </section>

        {/* Batch Concept Results Grid */}
        {seriesItems.length > 0 && (
          <section
            data-testid="batch-series-grid"
            aria-label="Сгенерированные концепции"
            className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold text-[#0F1419] tabular-nums">
                  Концепции · {seriesItems.length}
                </h2>
                <p className="text-[12px] text-[#536471]">
                  Каждая карточка — отдельная художественная интерпретация с собственным seed и уточнённым промптом.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const allSel = seriesItems.every((x) => x.selected);
                    setSeriesItems((prev) => prev.map((x) => ({ ...x, selected: !allSel })));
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
                  title="Выберите ровно 2 концепции, чтобы скрестить их в 4 промежуточных рецепта"
                  className="inline-flex items-center gap-1.5 h-8 px-2.5 border border-[#DFE3E8] bg-[#F5F6F8] hover:bg-[#EFF1F4] disabled:opacity-45 text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                >
                  <GitMerge className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Скрестить 2 (×4)</span>
                </button>
                <button
                  type="button"
                  data-testid="bulk-save-concepts-btn"
                  disabled={isBulkSaving || !seriesItems.some((x) => x.selected)}
                  onClick={() => void handleBulkSaveSeries(false)}
                  className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-50 text-white text-[12px] font-medium rounded-md cursor-pointer whitespace-nowrap"
                >
                  {isBulkSaving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>В проект ({seriesItems.filter((x) => x.selected).length})</span>
                </button>
                {onSendToCompare && (
                  <button
                    type="button"
                    disabled={isBulkSaving || seriesItems.filter((x) => x.selected).length < 2}
                    onClick={() => void handleBulkSaveSeries(true)}
                    className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12px] font-medium rounded-md cursor-pointer whitespace-nowrap"
                  >
                    <Scale className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Сравнить ({seriesItems.filter((x) => x.selected).length})</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {seriesItems.map((item) => (
                <article
                  key={item.id}
                  data-testid="concept-batch-card"
                  className={`rounded-md overflow-hidden border bg-[#FFFFFF] flex flex-col ${
                    item.selected ? 'border-[#1D4ED8]' : 'border-[#DFE3E8]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setRecipe(item.recipe);
                      setStagedRecord(item.record);
                    }}
                    className="block w-full aspect-square bg-[#11151C] overflow-hidden cursor-pointer"
                    aria-label={`Открыть концепцию ${item.styleLabel} seed ${item.seed}`}
                  >
                    <img
                      src={item.thumbUrl}
                      alt={`${item.styleLabel} seed ${item.seed}`}
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <div className="p-2.5 space-y-1 flex-1 flex flex-col">
                    <label className="flex items-start justify-between gap-1.5 text-[11px] cursor-pointer">
                      <span className="inline-flex items-start gap-1.5 min-w-0">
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
                          className="mt-0.5 accent-[#1D4ED8]"
                        />
                        <span className="font-semibold text-[#0F1419] leading-tight">
                          {item.styleLabel}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-[#536471] shrink-0">
                        #{item.seed}
                      </span>
                    </label>
                    <p className="text-[10px] text-[#536471] line-clamp-2 leading-snug">
                      {item.refinedPromptRu}
                    </p>
                    <div className="mt-auto pt-1.5 flex items-center justify-between text-[10px]">
                      <button
                        type="button"
                        onClick={() => {
                          setRecipe(item.recipe);
                          setStagedRecord(item.record);
                        }}
                        className="text-[#536471] hover:text-[#0F1419] cursor-pointer"
                      >
                        На сцену
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveSingleItemAndOpenVariations(item)}
                        disabled={isSaving}
                        className="inline-flex items-center gap-0.5 font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" aria-hidden="true" />
                        <span>Вариации</span>
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* 2-COLUMN LIVE STAGE & CONTROLS */}
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,380px)_1fr] xl:grid-cols-[minmax(0,470px)_1fr] gap-6 items-start">
          {/* Dominant 1:1 Stage */}
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2 text-[12px]">
              <span className="font-medium text-[#0F1419] truncate">
                {stagedRecord?.conceptStyleId
                  ? getConceptStyleById(stagedRecord.conceptStyleId).label
                  : recipe.moodLabel}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <span className="font-mono tabular-nums text-[11px] text-[#536471]">
                  #{recipe.seed}
                </span>
                <button
                  type="button"
                  onClick={() => setShowGuides((v) => !v)}
                  aria-pressed={showGuides}
                  title="Показать безопасную зону 10%"
                  className={`inline-flex items-center gap-1 h-7 px-2 text-[11px] rounded border cursor-pointer ${
                    showGuides
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8]'
                  }`}
                >
                  <Grid className="w-3 h-3" aria-hidden="true" />
                  <span>10%</span>
                </button>
              </div>
            </div>

            <div className="relative aspect-square w-full bg-[#11151C] rounded-[4px] overflow-hidden">
              <canvas
                ref={canvasRef}
                data-testid="generator-canvas"
                className="w-full h-full block"
                aria-label={`Предпросмотр обложки: ${recipe.moodLabel}`}
              />
              {showGuides && (
                <div aria-hidden="true" className="absolute inset-0 pointer-events-none">
                  <div className="absolute inset-[10%] border border-dashed border-white/75" />
                </div>
              )}
            </div>

            {recipe.artDirectionNote && (
              <p className="text-[12px] text-[#536471] leading-snug">
                {recipe.artDirectionNote}
              </p>
            )}

            {/* Save & Quick 3000x3000 export */}
            <div className="pt-2 border-t border-[#DFE3E8] flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="gen-save-cover-btn"
                onClick={() => void handleSaveToLibrary()}
                disabled={isSaving}
                className="flex-1 inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-50 text-white text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Сохранить в проект</span>
              </button>

              <div className="inline-flex items-center border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]">
                {(['jpeg', 'png'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setExportFormat(fmt)}
                    className={`h-9 px-2 text-[11px] font-mono uppercase cursor-pointer ${
                      exportFormat === fmt
                        ? 'bg-[#0F1419] text-white'
                        : 'text-[#536471] hover:text-[#0F1419]'
                    }`}
                  >
                    {fmt === 'jpeg' ? 'JPG' : 'PNG'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => void handleExportMaster()}
                disabled={isExporting}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] text-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                {isExporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>3000px</span>
              </button>
            </div>

            {previewUrl && (
              <div className="pt-2 border-t border-[#DFE3E8]">
                <StreamingPreview
                  src={previewUrl}
                  alt={metadata.releaseTitle || 'Превью обложки'}
                  metadata={metadata}
                />
              </div>
            )}
          </div>

          {/* Right column: Project Typography & Fine-tuning */}
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-5">
            {/* Reproducibility summary for staged variant */}
            {stagedRecord && (
              <div className="pb-4 border-b border-[#DFE3E8] space-y-1 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#0F1419]">
                    Паспорт активного варианта
                  </span>
                  <button
                    type="button"
                    onClick={() => setSubMode('history')}
                    className="text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    Вся история ({generationHistory.length}) →
                  </button>
                </div>
                <p className="text-[11px] text-[#536471] font-mono tabular-nums">
                  seed #{stagedRecord.seed ?? '—'} · {stagedRecord.model} · {stagedRecord.provider}
                </p>
                <p className="text-[11px] text-[#536471] line-clamp-2 leading-snug">
                  Уточнённый промпт: {stagedRecord.refinedPrompt}
                </p>
              </div>
            )}

            {/* Project-scoped Typography */}
            <div className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[13px] font-semibold text-[#0F1419]">
                  Типографика проекта
                </h2>
                <span className="text-[11px] text-[#536471] truncate">
                  {safeLines.artistLine || 'без артиста'}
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
                onChange={handleTypographyUpdate}
              />
            </div>

            {/* Fine-tuning local recipe (collapsible) */}
            {!recipe.generatedImageUrl && (
              <div className="pt-4 border-t border-[#DFE3E8] space-y-3">
                <button
                  type="button"
                  aria-expanded={showAdvancedControls}
                  onClick={() => setShowAdvancedControls((v) => !v)}
                  className="w-full flex items-center justify-between text-[13px] font-semibold text-[#0F1419] cursor-pointer"
                >
                  <span>Тонкая настройка стиля, силуэта и палитры</span>
                  {showAdvancedControls ? (
                    <ChevronUp className="w-4 h-4 text-[#536471]" aria-hidden="true" />
                  ) : (
                    <ChevronDown className="w-4 h-4 text-[#536471]" aria-hidden="true" />
                  )}
                </button>

                {showAdvancedControls && (
                  <div className="space-y-4 pt-1">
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
                            className={`px-2.5 py-1 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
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
                              }))
                            }
                            className={`px-2 py-1 text-[11px] rounded-[4px] border whitespace-nowrap cursor-pointer ${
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

                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-2">
                        <span className="text-[12px] text-[#536471]">Палитра</span>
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
                            <span className="block w-full h-full" style={{ backgroundColor: hex }} />
                          </label>
                        ))}
                      </div>

                      {recipe.svgOverlay && (
                        <button
                          type="button"
                          onClick={() =>
                            setRecipe((prev) => ({
                              ...prev,
                              svgOverlay: null,
                            }))
                          }
                          className="text-[11px] text-[#536471] hover:text-[#0F1419] cursor-pointer"
                        >
                          Снять SVG-слой
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-3">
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
                            setRecipe((prev) => ({ ...prev, grain: Number(e.target.value) }))
                          }
                          className="w-full accent-[#1D4ED8]"
                        />
                      </label>
                      <label className="block space-y-1">
                        <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                          <span>Контраст</span>
                          <span className="font-mono">{recipe.contrast}%</span>
                        </div>
                        <input
                          type="range"
                          min={75}
                          max={145}
                          value={recipe.contrast}
                          onChange={(e) =>
                            setRecipe((prev) => ({ ...prev, contrast: Number(e.target.value) }))
                          }
                          className="w-full accent-[#1D4ED8]"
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
                          max={80}
                          value={recipe.vignette}
                          onChange={(e) =>
                            setRecipe((prev) => ({ ...prev, vignette: Number(e.target.value) }))
                          }
                          className="w-full accent-[#1D4ED8]"
                        />
                      </label>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* External prompt export (collapsible) */}
            <div className="pt-4 border-t border-[#DFE3E8]">
              <button
                type="button"
                aria-expanded={showExternal}
                onClick={() => setShowExternal((v) => !v)}
                className="w-full flex items-center justify-between text-[12px] font-medium text-[#536471] hover:text-[#0F1419] cursor-pointer"
              >
                <span>Готовый промпт для внешних генераторов (RU / EN)</span>
                {showExternal ? (
                  <ChevronUp className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <ChevronDown className="w-4 h-4" aria-hidden="true" />
                )}
              </button>

              {showExternal && (
                <div className="mt-3 space-y-2.5 text-[12px]">
                  {(['ru', 'en'] as const).map((lang) => (
                    <div key={lang} className="space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[#0F1419]">
                          {lang === 'ru' ? 'На русском' : 'In English'}
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleCopyPrompt(lang)}
                          className="inline-flex items-center gap-1 text-[#1D4ED8] hover:underline cursor-pointer"
                        >
                          {copiedLang === lang ? (
                            <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                          <span>{copiedLang === lang ? 'Скопировано' : 'Копировать'}</span>
                        </button>
                      </div>
                      <p className="p-2.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419] text-[11px] leading-relaxed select-all">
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
    </div>
  );
}
