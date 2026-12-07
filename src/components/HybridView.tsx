import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowLeftRight,
  BookmarkPlus,
  Download,
  Eraser,
  Grid3X3,
  Layers,
  Loader2,
  Paintbrush,
  Redo2,
  RotateCcw,
  Scale,
  Shuffle,
  Sparkles,
  Undo2,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  CoverAsset,
  GenerationMode,
  HybridConfig,
  HybridLayout,
  NeuralBlendMode,
  NeuralBlendResponse,
  NeuralBlendResultItem,
  NeuralTransferMode,
  ReleaseMetadata,
  SafeBlendMode,
} from '../types/cover';
import { buildCompliantCoverLines } from '../utils/coverRules';
import {
  buildInterpolationSteps,
  normalizeReferenceWeights,
} from '../utils/lineage';
import {
  downloadCanvasAsJpg,
  downloadCanvasAsPng,
  formatBytes,
  imageToCompactBase64,
  renderHybridCover,
} from '../utils/canvasEngine';
import {
  NeuralBlendError,
  requestAiHybridRecipe,
  requestNeuralBlend,
} from '../utils/apiClient';
import { suggestHybridPairs } from '../utils/pairMatcher';
import {
  generateCanvasMorphSamples,
  type MorphSample,
} from '../utils/morphStrip';
import {
  useHistoryState,
  useScopedUndoRedoShortcuts,
} from '../hooks/useHistoryState';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';
import { TypographyControls } from './TypographyControls';

interface HybridViewProps {
  covers: CoverAsset[];
  metadata: ReleaseMetadata;
  launchRequest?: { nonce: number; patch: Partial<HybridConfig> } | null;
  onSaveHybrid: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
    letterSpacingPx?: number;
    sourceSize?: number;
    parentIds?: string[];
    generationMode?: GenerationMode | 'hybrid' | 'neural-blend';
    hybridConfig?: HybridConfig;
    hybridSnapshot?: HybridConfig;
  }) => Promise<string | void>;
  onSendToCompare?: (ids: string[]) => void;
  onTriggerUpload: () => void;
  onNotify: (message: string) => void;
}

const LAYOUT_OPTIONS: Array<{ id: HybridLayout; label: string }> = [
  { id: 'double-exposure', label: 'Двойная экспозиция' },
  { id: 'luma-matte', label: 'Маска яркости (Luma)' },
  { id: 'frequency-split', label: 'Свет A + детали B' },
  { id: 'noise-dissolve', label: 'Шумовой переход' },
  { id: 'diagonal-split', label: 'Диагональ' },
  { id: 'portal-circle', label: 'Круг-портал' },
  { id: 'portal-arch', label: 'Арка-портал' },
  { id: 'radial-morph', label: 'Радиальный морф' },
  { id: 'color-transfer', label: 'Перенос палитры' },
  { id: 'vertical-split', label: 'Вертикаль' },
  { id: 'horizontal-split', label: 'Горизонталь' },
  { id: 'triptych', label: 'Триптих' },
  { id: 'grid-quad', label: 'Коллаж 2×2' },
  { id: 'brush-mask', label: 'Кисть-маска' },
];

const TRANSFER_MODE_OPTIONS: ReadonlyArray<{
  id: NeuralTransferMode;
  label: string;
  hint: string;
}> = [
  { id: 'fuse', label: 'Цельное слияние', hint: 'Сюжет A + атмосфера B' },
  { id: 'style', label: 'Стиль B → A', hint: 'Художественная техника и фактура' },
  { id: 'lighting', label: 'Свет и цвет B → A', hint: 'Палитра, контраст и настроение' },
  { id: 'object', label: 'Объект B → сцена A', hint: 'Вписать силуэт B в сцену A' },
];

const BLEND_OPTIONS: Array<{ id: SafeBlendMode; label: string }> = [
  { id: 'screen', label: 'Экран (Screen)' },
  { id: 'soft-light', label: 'Мягкий свет (Soft Light)' },
  { id: 'overlay', label: 'Перекрытие (Overlay)' },
  { id: 'lighten', label: 'Замена светлым (Lighten)' },
  { id: 'multiply', label: 'Умножение (Multiply)' },
  { id: 'hard-light', label: 'Жёсткий свет (Hard Light)' },
  { id: 'difference', label: 'Разница (Difference)' },
];



export function HybridView({
  covers,
  metadata,
  launchRequest,
  onSaveHybrid,
  onSendToCompare,
  onTriggerUpload,
  onNotify,
}: HybridViewProps) {
  const configHistory = useHistoryState<HybridConfig>(() => ({
    primaryId: covers[0]?.id ?? '',
    secondaryId: covers[1]?.id ?? covers[0]?.id ?? '',
    accentId: null,
    layout: 'double-exposure',
    blendMode: 'screen',
    balance: 50,
    colorWeight: 0,
    accentOpacity: 24,
    feather: 36,
    splitAngle: -24,
    portalSize: 54,
    invertMask: false,
    layerBScale: 100,
    layerBOffsetX: 0,
    layerBOffsetY: 0,
    maskDataUrl: null,
    grain: 20,
    contrast: 108,
    saturation: 104,
    vignette: 26,
    chromaticShift: 0,
    typographyPlacement: 'none',
    includeArtist: true,
    includeTitle: true,
    textColor: 'auto',
    textScale: 100,
    textUppercase: true,
    textFont: 'Manrope',
    textWeight: 700,
    textBackdrop: 'scrim',
    textTrackingEm: 0,
    ...(launchRequest?.patch ?? {}),
  }));
  const config = configHistory.value;
  const setConfig = configHistory.set;
  const rootRef = useRef<HTMLDivElement | null>(null);
  useScopedUndoRedoShortcuts(
    rootRef,
    configHistory.undo,
    configHistory.redo,
    configHistory.canUndo,
    configHistory.canRedo
  );

  const pairSuggestions = useMemo(() => suggestHybridPairs(covers, 3), [covers]);

  const [studioMode, setStudioMode] = useState<'canvas' | 'neural'>('canvas');
  const [neuralMode, setNeuralMode] = useState<NeuralBlendMode>('single');
  const [neuralTransferMode, setNeuralTransferMode] = useState<NeuralTransferMode>('fuse');
  const [morphMatrix, setMorphMatrix] = useState<MorphSample[]>([]);
  const [morphLoading, setMorphLoading] = useState(false);
  const [morphSaving, setMorphSaving] = useState(false);
  const [neuralGoal, setNeuralGoal] = useState(
    'Цельная музыкальная обложка 1:1, единый свет, композиция без швов и без текста'
  );
  const [neuralLoading, setNeuralLoading] = useState(false);
  const [neuralError, setNeuralError] = useState<string | null>(null);
  const [neuralCooldownSec, setNeuralCooldownSec] = useState(0);
  const [neuralResult, setNeuralResult] = useState<NeuralBlendResponse | null>(null);
  const [savingNeuralIdx, setSavingNeuralIdx] = useState<number | null>(null);
  const [exportFormat, setExportFormat] = useState<'jpeg' | 'png'>('jpeg');

  const [goal, setGoal] = useState(
    'Кинематографичный контрастный гибрид, сильный силуэт в миниатюре'
  );
  const [previewUrl, setPreviewUrl] = useState('');
  const [spectrumThumbs, setSpectrumThumbs] = useState<Array<{ label: string; url: string; config: HybridConfig }>>([]);
  const [brushMode, setBrushMode] = useState<'paint' | 'erase'>('paint');
  const [brushSize, setBrushSize] = useState(14);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const paintingRef = useRef(false);
  const lastLaunchNonceRef = useRef<number | null>(launchRequest?.nonce ?? null);

  useEffect(() => {
    if (neuralCooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setNeuralCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [neuralCooldownSec]);

  // Sync incoming pair/snapshot launch requests from CompareView or AnalyzerView
  useEffect(() => {
    if (!launchRequest || launchRequest.nonce === lastLaunchNonceRef.current) return;
    lastLaunchNonceRef.current = launchRequest.nonce;
    setConfig((prev) => ({
      ...prev,
      ...launchRequest.patch,
    }));
  }, [launchRequest]);

  // Keep selected layer IDs valid if user deletes covers
  const primary = useMemo(
    () => covers.find((c) => c.id === config.primaryId) ?? covers[0] ?? null,
    [covers, config.primaryId]
  );
  const secondary = useMemo(
    () =>
      covers.find((c) => c.id === config.secondaryId) ??
      covers[1] ??
      covers[0] ??
      null,
    [covers, config.secondaryId]
  );
  const accent = useMemo(
    () => (config.accentId ? covers.find((c) => c.id === config.accentId) ?? null : null),
    [covers, config.accentId]
  );

  const safeLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);
  const weights = useMemo(
    () => normalizeReferenceWeights(config.balance, config.accentOpacity, Boolean(accent)),
    [config.balance, config.accentOpacity, accent]
  );

  // Ensure offscreen 256x256 brush mask buffer exists
  const ensureMaskCanvas = useCallback(() => {
    if (!maskCanvasRef.current) {
      const c = document.createElement('canvas');
      c.width = 256;
      c.height = 256;
      maskCanvasRef.current = c;
    }
    return maskCanvasRef.current;
  }, []);

  const stampBrushAtEvent = useCallback(
    (e: ReactPointerEvent<HTMLCanvasElement>) => {
      const view = canvasRef.current;
      if (!view) return;
      const rect = view.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const mc = ensureMaskCanvas();
      const mctx = mc.getContext('2d');
      if (!mctx) return;

      const x = nx * mc.width;
      const y = ny * mc.height;
      const r = Math.max(6, (brushSize / 100) * mc.width);

      mctx.save();
      mctx.globalCompositeOperation = brushMode === 'erase' ? 'destination-out' : 'source-over';
      const grad = mctx.createRadialGradient(x, y, r * 0.25, x, y, r);
      grad.addColorStop(0, 'rgba(0,0,0,0.95)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      mctx.fillStyle = grad;
      mctx.beginPath();
      mctx.arc(x, y, r, 0, Math.PI * 2);
      mctx.fill();
      mctx.restore();

      const nextMaskUrl = mc.toDataURL('image/png');
      setConfig((prev) => ({ ...prev, maskDataUrl: nextMaskUrl }));
    },
    [brushMode, brushSize, ensureMaskCanvas]
  );

  const handleClearMask = () => {
    const mc = ensureMaskCanvas();
    const mctx = mc.getContext('2d');
    mctx?.clearRect(0, 0, mc.width, mc.height);
    setConfig((prev) => ({ ...prev, maskDataUrl: null }));
  };

  // Throttled live 1:1 preview render via requestAnimationFrame (avoids jank while dragging sliders)
  useEffect(() => {
    if (!primary || !secondary || !canvasRef.current) return;
    let active = true;
    const rafId = window.requestAnimationFrame(() => {
      if (!active || !canvasRef.current) return;
      renderHybridCover(
        canvasRef.current,
        {
          primary: primary.src,
          secondary: secondary.src,
          accent: accent?.src ?? null,
        },
        config,
        metadata,
        820
      )
        .then(() => {
          if (!active || !canvasRef.current) return;
          try {
            setPreviewUrl(canvasRef.current.toDataURL('image/jpeg', 0.78));
          } catch {
            // Ignore tainted canvas
          }
        })
        .catch(() => {
          // Keep last frame
        });
    });
    return () => {
      active = false;
      window.cancelAnimationFrame(rafId);
    };
  }, [primary, secondary, accent, config, metadata]);

  // Render 5-step intermediate "between A and B" live mini-thumbnails (debounced)
  useEffect(() => {
    if (!primary || !secondary) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      const steps = buildInterpolationSteps(
        {
          ...config,
          typographyPlacement: 'none',
          grain: 0,
        },
        5
      );
      const mini = document.createElement('canvas');
      mini.width = 128;
      mini.height = 128;
      const results: Array<{ label: string; url: string; config: HybridConfig }> = [];
      try {
        for (const step of steps) {
          if (!active) return;
          await renderHybridCover(
            mini,
            { primary: primary.src, secondary: secondary.src, accent: accent?.src ?? null },
            step.config,
            metadata,
            128
          );
          results.push({
            label: step.label,
            url: mini.toDataURL('image/jpeg', 0.72),
            config: {
              ...step.config,
              typographyPlacement: config.typographyPlacement,
              grain: config.grain,
            },
          });
        }
        if (active) setSpectrumThumbs(results);
      } catch {
        // Ignore transient decode error
      } finally {
        mini.width = 0;
        mini.height = 0;
      }
    }, 180);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [
    primary,
    secondary,
    accent,
    config.layout,
    config.blendMode,
    config.feather,
    config.splitAngle,
    config.invertMask,
    config.contrast,
    config.saturation,
    config.colorWeight,
    config.accentOpacity,
    config.layerBScale,
    config.layerBOffsetX,
    config.layerBOffsetY,
    config.maskDataUrl,
    metadata,
  ]);

  if (covers.length < 2 || !primary || !secondary) {
    return (
      <div className="max-w-[640px] mx-auto py-16 text-center space-y-4">
        <h1 className="text-[24px] font-bold text-[#0F1419]">
          Для гибрида нужно минимум 2 изображения
        </h1>
        <p className="text-[14px] text-[#536471]">
          Загрузите ещё хотя бы одну картинку или создайте вариант во вкладке «Генератор»,
          чтобы смешивать слои, делать коллажи и перенос цвета.
        </p>
        <button
          type="button"
          onClick={onTriggerUpload}
          className="inline-flex items-center gap-2 h-10 px-5 bg-[#0F1419] text-white text-[13px] font-medium rounded-md hover:bg-[#1F2937] cursor-pointer"
        >
          <Upload className="w-4 h-4" aria-hidden="true" />
          <span>Загрузить изображения</span>
        </button>
      </div>
    );
  }

  const handleSwap = () => {
    setConfig((prev) => ({
      ...prev,
      primaryId: secondary.id,
      secondaryId: primary.id,
    }));
  };

  const handleRandomMix = () => {
    const layouts = LAYOUT_OPTIONS.map((o) => o.id);
    const blends = BLEND_OPTIONS.map((o) => o.id);
    const nextLayout = layouts[Math.floor(Math.random() * layouts.length)];
    const nextBlend = blends[Math.floor(Math.random() * blends.length)];
    setConfig((prev) => ({
      ...prev,
      layout: nextLayout,
      blendMode: nextBlend,
      balance: 35 + Math.floor(Math.random() * 45),
      feather: Math.floor(Math.random() * 75),
      splitAngle: -45 + Math.floor(Math.random() * 90),
      portalSize: 38 + Math.floor(Math.random() * 32),
      aiNote: undefined,
    }));
  };

  const handleAiRecipe = async () => {
    setAiError(null);
    setIsAiLoading(true);
    try {
      const selected = [primary, secondary, ...(accent ? [accent] : [])];
      const payloadImages = await Promise.all(
        selected.map(async (item) => {
          const compact = await imageToCompactBase64(item.src, 1024, 0.82);
          return {
            id: item.id,
            name: item.name,
            base64: compact.base64,
            mimeType: compact.mimeType,
          };
        })
      );
      const result = await requestAiHybridRecipe({
        images: payloadImages,
        goal: goal.trim(),
        metadata,
      });
      setConfig((prev) => ({
        ...prev,
        layout: result.layout,
        blendMode: result.blendMode,
        balance: result.balance,
        feather: result.feather,
        splitAngle: result.splitAngle,
        portalSize: result.portalSize,
        grain: result.grain,
        contrast: result.contrast,
        saturation: result.saturation,
        vignette: result.vignette,
        typographyPlacement:
          prev.typographyPlacement === 'none' ? 'none' : result.typographyPlacement,
        aiNote: result.aiNote,
      }));
      onNotify('ИИ подобрал оптимальный рецепт гибридной обложки.');
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : 'Не удалось подобрать рецепт ИИ.'
      );
    } finally {
      setIsAiLoading(false);
    }
  };

  const handleSave = async () => {
    setIsSaving(true);
    try {
      const offscreen = document.createElement('canvas');
      await renderHybridCover(
        offscreen,
        { primary: primary.src, secondary: secondary.src, accent: accent?.src ?? null },
        config,
        metadata,
        1500
      );
      const dataUrl = offscreen.toDataURL('image/jpeg', 0.92);
      const isTextFree =
        config.typographyPlacement === 'none' ||
        (!config.includeArtist && !config.includeTitle) ||
        !safeLines.combined;
      const lines: string[] = [];
      if (!isTextFree) {
        if (config.includeArtist && safeLines.artistLine) lines.push(safeLines.artistLine);
        if (config.includeTitle && safeLines.titleLine) lines.push(safeLines.titleLine);
      }
      const name = `hybrid_${config.layout}_${Date.now().toString().slice(-4)}.jpg`;
      const parentIds = [primary.id, secondary.id, ...(accent ? [accent.id] : [])];
      const weightLabel = accent
        ? `A ${weights.a}% / B ${weights.b}% / C ${weights.c}%`
        : `A ${weights.a}% / B ${weights.b}%`;
      const snapshot: HybridConfig = {
        ...config,
        primaryId: primary.id,
        secondaryId: secondary.id,
        accentId: accent?.id ?? null,
      };
      const trackingPx =
        (config.textTrackingEm ?? 0) > 0.03
          ? Math.round((config.textTrackingEm ?? 0) * 100) / 10
          : 0;
      const minLayerDim = Math.min(
        primary.upscaledFrom?.sourceWidth ?? primary.sourceSize ?? primary.metrics?.width ?? 1500,
        secondary.upscaledFrom?.sourceWidth ?? secondary.sourceSize ?? secondary.metrics?.width ?? 1500
      );
      await onSaveHybrid({
        name,
        dataUrl,
        prompt: `Гибрид (${config.layout}, ${weightLabel}): ${primary.name} + ${secondary.name}${accent ? ` + ${accent.name}` : ''}`,
        coverText: lines.join('\n'),
        textFree: isTextFree,
        letterSpacingPx: trackingPx,
        sourceSize: minLayerDim < 1500 ? minLayerDim : undefined,
        parentIds,
        generationMode: 'hybrid',
        hybridConfig: snapshot,
        hybridSnapshot: snapshot,
      });
      onNotify(`Гибрид «${name}» добавлен в медиатеку с рецептом и историей родителей.`);
    } catch {
      onNotify('Ошибка при сохранении гибридной обложки.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRunNeuralBlend = async () => {
    setNeuralError(null);
    setNeuralLoading(true);
    try {
      const chosen = [primary, secondary, ...(accent ? [accent] : [])];
      const payloadImages = await Promise.all(
        chosen.map(async (item) => {
          const compact = await imageToCompactBase64(item.src, 1024, 0.85);
          return {
            id: item.id,
            name: item.name,
            base64: compact.base64,
            mimeType: compact.mimeType,
          };
        })
      );
      const res = await requestNeuralBlend({
        images: payloadImages,
        balance: config.balance,
        goal: neuralGoal.trim(),
        mode: neuralMode,
        transferMode: neuralTransferMode,
      });
      setNeuralResult(res);
      onNotify(
        `Нейрослияние готово (${res.items.length} вар., провайдер: ${res.provider}).`
      );
    } catch (err) {
      if (err instanceof NeuralBlendError) {
        if (err.retryAfterSec > 0) setNeuralCooldownSec(err.retryAfterSec);
        setNeuralError(err.message);
      } else {
        setNeuralError(
          err instanceof Error ? err.message : 'Не удалось выполнить нейрослияние.'
        );
      }
    } finally {
      setNeuralLoading(false);
    }
  };

  const handleSaveNeuralItem = async (item: NeuralBlendResultItem, idx: number) => {
    setSavingNeuralIdx(idx);
    try {
      const parentIds = [primary.id, secondary.id, ...(accent ? [accent.id] : [])];
      const nativeDim = Math.min(item.width || 1024, item.height || 1024);
      const name = `neural_${item.balance}pct_${Date.now().toString().slice(-4)}.jpg`;
      await onSaveHybrid({
        name,
        dataUrl: item.dataUrl,
        prompt: `Нейрослияние (${item.label}, ${item.provider}): ${primary.name} + ${secondary.name}${accent ? ` + ${accent.name}` : ''}. ${neuralGoal.trim()}`,
        coverText: '',
        textFree: true,
        sourceSize: nativeDim,
        parentIds,
        generationMode: 'neural-blend',
        hybridConfig: {
          ...config,
          primaryId: primary.id,
          secondaryId: secondary.id,
          accentId: accent?.id ?? null,
          balance: item.balance,
        },
      });
      onNotify(`Нейрослияние «${name}» сохранено в медиатеку и проверено локально.`);
    } catch {
      onNotify('Не удалось сохранить результат нейрослияния.');
    } finally {
      setSavingNeuralIdx(null);
    }
  };

  const handleExport = async () => {
    setIsExporting(true);
    try {
      const master = document.createElement('canvas');
      await renderHybridCover(
        master,
        { primary: primary.src, secondary: secondary.src, accent: accent?.src ?? null },
        config,
        metadata,
        3000
      );
      const baseName = [metadata.mainArtists.split(',')[0], metadata.releaseTitle, 'hybrid']
        .filter(Boolean)
        .join('_');
      const res =
        exportFormat === 'png'
          ? await downloadCanvasAsPng(master, baseName)
          : await downloadCanvasAsJpg(master, baseName, 0.94);
      const minLayerSize = Math.min(
        primary.metrics?.width ?? 3000,
        primary.metrics?.height ?? 3000,
        secondary.metrics?.width ?? 3000,
        secondary.metrics?.height ?? 3000
      );
      const upscaleSuffix =
        minLayerSize < 3000 ? ` · апскейл со слоя ${minLayerSize}px` : '';
      onNotify(
        `Экспортирован гибрид ${res.width}×${res.height} RGB ${exportFormat.toUpperCase()} (${formatBytes(res.sizeBytes)}${upscaleSuffix}).`
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Ошибка экспорта 3000×3000.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleToggleMorphMatrix = async () => {
    if (morphMatrix.length > 0) {
      setMorphMatrix([]);
      return;
    }
    setMorphLoading(true);
    try {
      const samples = await generateCanvasMorphSamples(
        { primary: primary.src, secondary: secondary.src, accent: accent?.src ?? null },
        config,
        metadata,
        'matrix-3x3',
        200
      );
      setMorphMatrix(samples);
    } catch {
      onNotify('Не удалось построить 3×3 матрицу морфинга.');
    } finally {
      setMorphLoading(false);
    }
  };

  const handleSaveMorphCornerCompare = async () => {
    if (morphMatrix.length < 3 || !onSendToCompare) return;
    setMorphSaving(true);
    try {
      // Save 3 diagonal steps (20/20, 50/50, 80/80) cleanly into library and send to Compare
      const picks = [morphMatrix[0], morphMatrix[4], morphMatrix[8]].filter(Boolean);
      const savedIds: string[] = [];
      const tempCanvas = document.createElement('canvas');
      for (const p of picks) {
        const stepCfg: HybridConfig = {
          ...config,
          balance: p.balance,
          colorWeight: p.colorWeight,
        };
        await renderHybridCover(
          tempCanvas,
          { primary: primary.src, secondary: secondary.src, accent: accent?.src ?? null },
          stepCfg,
          metadata,
          1024
        );
        const dataUrl = tempCanvas.toDataURL('image/jpeg', 0.92);
        const createdId = await onSaveHybrid({
          name: `morph_${p.balance}_${p.colorWeight}.jpg`,
          dataUrl,
          prompt: `Morph ${config.layout} (${p.label}): ${primary.name} + ${secondary.name}`,
          coverText: '',
          textFree: config.typographyPlacement === 'none',
          sourceSize: 1024,
          parentIds: [primary.id, secondary.id, ...(accent ? [accent.id] : [])],
          generationMode: 'hybrid',
          hybridConfig: stepCfg,
          hybridSnapshot: stepCfg,
        });
        if (typeof createdId === 'string') savedIds.push(createdId);
      }
      tempCanvas.width = 0;
      tempCanvas.height = 0;
      if (savedIds.length >= 2) {
        onSendToCompare(savedIds);
        onNotify(`Сохранены ${savedIds.length} шага морфинга и открыты в «Выборе».`);
      }
    } finally {
      setMorphSaving(false);
    }
  };

  return (
    <div ref={rootRef} className="max-w-[1160px] mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Гибридная студия
          </h1>
          <p className="text-[14px] text-[#536471] mt-1">
            Объединяйте 2–3 картинки в цельную обложку 1:1 full-bleed: маски яркости, частоты, шумовой переход, кисть и ИИ-нейрослияние.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {studioMode === 'canvas' && (
            <div className="inline-flex items-center rounded-md border border-[#DFE3E8] bg-[#FFFFFF] overflow-hidden">
              <button
                type="button"
                data-testid="hybrid-undo-btn"
                onClick={configHistory.undo}
                disabled={!configHistory.canUndo}
                title="Отменить (Ctrl+Z)"
                aria-label="Отменить изменение гибрида"
                className="h-9 w-8 inline-flex items-center justify-center text-[#0F1419] hover:bg-[#EFF1F4] disabled:opacity-35 cursor-pointer"
              >
                <Undo2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                data-testid="hybrid-redo-btn"
                onClick={configHistory.redo}
                disabled={!configHistory.canRedo}
                title="Повторить (Ctrl+Shift+Z)"
                aria-label="Повторить изменение гибрида"
                className="h-9 w-8 inline-flex items-center justify-center border-l border-[#DFE3E8] text-[#0F1419] hover:bg-[#EFF1F4] disabled:opacity-35 cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div
            role="group"
            aria-label="Режим гибридной студии"
            className="inline-flex items-center gap-1 p-1 bg-[#FFFFFF] border border-[#DFE3E8] rounded-md"
          >
            <button
              type="button"
              aria-pressed={studioMode === 'canvas'}
              onClick={() => setStudioMode('canvas')}
              className={`inline-flex items-center gap-1.5 h-7 px-2.5 text-[12px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                studioMode === 'canvas'
                  ? 'bg-[#0F1419] text-white'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              <Layers className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Canvas-гибрид</span>
            </button>
            <button
              type="button"
              data-testid="hybrid-neural-tab"
              aria-pressed={studioMode === 'neural'}
              onClick={() => setStudioMode('neural')}
              className={`inline-flex items-center gap-1.5 h-7 px-2.5 text-[12px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                studioMode === 'neural'
                  ? 'bg-[#1D4ED8] text-white'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Нейрослияние</span>
            </button>
          </div>

          <button
            type="button"
            onClick={handleSwap}
            className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[12px] font-medium text-[#0F1419] rounded-md whitespace-nowrap cursor-pointer"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" />
            <span>A ↔ B</span>
          </button>
          {studioMode === 'canvas' && (
            <button
              type="button"
              onClick={handleRandomMix}
              className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[12px] font-medium text-[#0F1419] rounded-md whitespace-nowrap cursor-pointer"
            >
              <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Случайный микс</span>
            </button>
          )}
        </div>
      </div>

      {/* Offline smart pair recommendations */}
      {pairSuggestions.length > 0 && (
        <div
          data-testid="pair-suggestions-bar"
          className="flex flex-wrap items-center gap-2 text-[12px]"
        >
          <span className="text-[#536471] font-medium whitespace-nowrap">
            Лучшие пары:
          </span>
          {pairSuggestions.map((s) => {
            const cA = covers.find((x) => x.id === s.primaryId);
            const cB = covers.find((x) => x.id === s.secondaryId);
            if (!cA || !cB) return null;
            const active = primary.id === cA.id && secondary.id === cB.id;
            return (
              <button
                key={`${s.primaryId}-${s.secondaryId}`}
                type="button"
                title={s.reason}
                onClick={() => {
                  setConfig((prev) => ({
                    ...prev,
                    primaryId: cA.id,
                    secondaryId: cB.id,
                    layout: s.recommendedLayout,
                    blendMode: s.recommendedBlendMode,
                    balance: s.recommendedBalance,
                  }));
                  setMorphMatrix([]);
                  onNotify(`Пара «${cA.name}» + «${cB.name}»: ${s.reason}.`);
                }}
                className={`inline-flex items-center gap-1.5 h-8 px-2.5 rounded-md border text-[11px] cursor-pointer ${
                  active
                    ? 'bg-[#FFFFFF] border-[#0F1419] text-[#0F1419] font-medium'
                    : 'bg-[#FFFFFF] border-[#DFE3E8] text-[#536471] hover:text-[#0F1419] hover:border-[#0F1419]/50'
                }`}
              >
                <span className="truncate max-w-[96px]">{cA.name.replace(/\.\w+$/, '')}</span>
                <span aria-hidden="true">+</span>
                <span className="truncate max-w-[96px]">{cB.name.replace(/\.\w+$/, '')}</span>
                <span className="font-mono text-[10px] text-[#1D4ED8] tabular-nums">
                  {s.score}%
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Neural Blend Mode */}
      {studioMode === 'neural' && (
        <section
          data-testid="neural-blend-panel"
          className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 sm:p-6 space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-4 border-b border-[#DFE3E8]">
            <div>
              <h2 className="text-[16px] font-semibold text-[#0F1419]">
                Нейрослияние (генерация варианта «между» референсами)
              </h2>
              <p className="text-[13px] text-[#536471] mt-0.5 leading-relaxed">
                ИИ объединяет сюжет, свет и палитру выбранных обложек в новую цельную картинку 1:1.
                Основной канал — серверный Gemini image, резерв — Pollinations Kontext (при публичном APP_URL).
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 bg-[#F5F6F8] rounded-md shrink-0">
              <button
                type="button"
                aria-pressed={neuralMode === 'single'}
                onClick={() => setNeuralMode('single')}
                className={`h-7 px-2.5 text-[12px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                  neuralMode === 'single'
                    ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                    : 'text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                Одиночное
              </button>
              <button
                type="button"
                aria-pressed={neuralMode === 'series'}
                onClick={() => setNeuralMode('series')}
                className={`h-7 px-2.5 text-[12px] font-medium rounded-[4px] cursor-pointer whitespace-nowrap ${
                  neuralMode === 'series'
                    ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                    : 'text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                Серия 25 / 50 / 75%
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label htmlFor="neural-layer-a" className="text-[12px] font-medium text-[#536471] block">
                Референс A
              </label>
              <div className="flex items-center gap-2">
                <div className="w-11 h-11 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C]">
                  <SafeImage src={primary.src} alt={primary.name} className="w-full h-full object-cover" />
                </div>
                <select
                  id="neural-layer-a"
                  value={primary.id}
                  onChange={(e) => setConfig((prev) => ({ ...prev, primaryId: e.target.value }))}
                  className="flex-1 min-w-0 h-10 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                >
                  {covers.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="neural-layer-b" className="text-[12px] font-medium text-[#536471] block">
                Референс B
              </label>
              <div className="flex items-center gap-2">
                <div className="w-11 h-11 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C]">
                  <SafeImage src={secondary.src} alt={secondary.name} className="w-full h-full object-cover" />
                </div>
                <select
                  id="neural-layer-b"
                  value={secondary.id}
                  onChange={(e) => setConfig((prev) => ({ ...prev, secondaryId: e.target.value }))}
                  className="flex-1 min-w-0 h-10 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                >
                  {covers.map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="neural-layer-c" className="text-[12px] font-medium text-[#536471] block">
                Референс C (опционально)
              </label>
              <select
                id="neural-layer-c"
                value={accent?.id ?? ''}
                onChange={(e) => setConfig((prev) => ({ ...prev, accentId: e.target.value || null }))}
                className="w-full h-10 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
              >
                <option value="">Только A и B</option>
                {covers.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Neural transfer direction presets */}
          <div className="space-y-1.5">
            <span className="text-[12px] font-medium text-[#536471] block">
              Тип переноса между референсами
            </span>
            <div className="flex flex-wrap gap-1.5">
              {TRANSFER_MODE_OPTIONS.map((tm) => (
                <button
                  key={tm.id}
                  type="button"
                  data-testid={`neural-transfer-${tm.id}`}
                  aria-pressed={neuralTransferMode === tm.id}
                  title={tm.hint}
                  onClick={() => setNeuralTransferMode(tm.id)}
                  className={`h-8 px-3 text-[12px] font-medium rounded-md border cursor-pointer ${
                    neuralTransferMode === tm.id
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#F5F6F8] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                  }`}
                >
                  {tm.label}
                </button>
              ))}
            </div>
          </div>

          {neuralMode === 'single' && (
            <label className="block space-y-1 max-w-md">
              <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                <span>Баланс A ↔ B (влияние B)</span>
                <span className="font-mono text-[#0F1419]">
                  A {100 - config.balance}% / B {config.balance}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={config.balance}
                onChange={(e) => setConfig((prev) => ({ ...prev, balance: Number(e.target.value) }))}
                className="w-full accent-[#1D4ED8]"
              />
            </label>
          )}

          <div className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              aria-label="Задача для нейрослияния"
              value={neuralGoal}
              onChange={(e) => setNeuralGoal(e.target.value)}
              placeholder="Опишите, что взять от A, а что от B (например: силуэт от A, закатный свет от B)"
              className="flex-1 h-10 px-3 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
            />
            <button
              type="button"
              data-testid="run-neural-blend-btn"
              onClick={() => void handleRunNeuralBlend()}
              disabled={neuralLoading || neuralCooldownSec > 0}
              className="inline-flex items-center justify-center gap-2 h-10 px-5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[13px] font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              {neuralLoading ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {neuralLoading
                  ? 'Сливаем референсы…'
                  : neuralCooldownSec > 0
                  ? `Повтор через ${neuralCooldownSec}с`
                  : neuralMode === 'series'
                  ? 'Создать 25 / 50 / 75%'
                  : 'Запустить нейрослияние'}
              </span>
            </button>
          </div>

          {neuralError && (
            <div
              role="alert"
              data-testid="neural-blend-error"
              className="p-4 bg-[#F5F6F8] border border-[#DC2626]/35 rounded-md flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="space-y-1 text-[13px]">
                <p className="font-medium text-[#DC2626]">{neuralError}</p>
                <p className="text-[12px] text-[#536471]">
                  Выбранная пара A / B и баланс ({config.balance}%) сохранены — можно сразу собрать гибрид локально без ключа и без сети.
                </p>
              </div>
              <button
                type="button"
                data-testid="fallback-to-canvas-btn"
                onClick={() => setStudioMode('canvas')}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[12px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Открыть в canvas-гибриде</span>
              </button>
            </div>
          )}

          {neuralResult && neuralResult.items.length > 0 && (
            <div className="space-y-3 pt-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#536471]">
                <span className="font-semibold text-[#0F1419]">
                  Результат · {neuralResult.provider}
                  {neuralResult.usedFallback ? ' (резервный канал)' : ''}
                </span>
                <span>При сохранении запишутся parentIds и запустится локальный анализ правил</span>
              </div>
              <div
                className={`grid gap-4 ${
                  neuralResult.items.length === 1
                    ? 'grid-cols-1 max-w-[440px]'
                    : 'grid-cols-1 sm:grid-cols-3'
                }`}
              >
                {neuralResult.items.map((item, idx) => (
                  <div
                    key={`${item.balance}-${idx}`}
                    className="border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8] flex flex-col"
                  >
                    <div className="aspect-square bg-[#11151C] overflow-hidden">
                      <SafeImage
                        src={item.dataUrl}
                        alt={`Нейрослияние ${item.label}`}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="p-3 bg-[#FFFFFF] space-y-2 flex-1 flex flex-col justify-between">
                      <div className="flex items-baseline justify-between gap-2 text-[12px]">
                        <span className="font-semibold text-[#0F1419]">{item.label}</span>
                        <span className="font-mono tabular-nums text-[#536471]">
                          исходник {item.width}×{item.height}
                        </span>
                      </div>
                      {item.hasProviderBadge && (
                        <p className="text-[11px] text-[#B45309]">
                          Проверьте нижний правый угол на подпись бесплатного сервиса (при необходимости обрежьте в «Анализе»).
                        </p>
                      )}
                      <button
                        type="button"
                        disabled={savingNeuralIdx === idx}
                        onClick={() => void handleSaveNeuralItem(item, idx)}
                        className="w-full inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-50 text-white text-[12px] font-medium rounded-md cursor-pointer"
                      >
                        <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{savingNeuralIdx === idx ? 'Сохранение…' : 'В медиатеку'}</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      <div className={studioMode === 'canvas' ? 'grid grid-cols-1 md:grid-cols-[minmax(0,310px)_1fr] xl:grid-cols-[minmax(0,470px)_1fr] gap-6 xl:gap-8 items-start' : 'hidden'}>
        {/* Left: Live 1:1 Hybrid Stage */}
        <div className="space-y-4">
          <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8]">
            <canvas
              ref={canvasRef}
              data-testid="hybrid-canvas"
              onPointerDown={(e) => {
                if (config.layout !== 'brush-mask') return;
                paintingRef.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                stampBrushAtEvent(e);
              }}
              onPointerMove={(e) => {
                if (!paintingRef.current || config.layout !== 'brush-mask') return;
                stampBrushAtEvent(e);
              }}
              onPointerUp={() => {
                paintingRef.current = false;
              }}
              onPointerCancel={() => {
                paintingRef.current = false;
              }}
              className={`w-full h-full block ${
                config.layout === 'brush-mask' ? 'cursor-crosshair touch-none' : ''
              }`}
              aria-label={`Гибрид из ${primary.name} и ${secondary.name}`}
            />
            {config.layout === 'brush-mask' && (
              <div className="pointer-events-none absolute bottom-2.5 left-2.5 right-2.5 text-[11px] text-white bg-black/65 px-2.5 py-1 rounded text-center">
                {brushMode === 'paint'
                  ? 'Проведите по обложке, чтобы проявить слой B'
                  : 'Ластик: проведите, чтобы вернуть слой A'}
              </div>
            )}
          </div>

          {/* 5-step intermediate "between A and B" spectrum strip + 3x3 Morph Matrix toggle */}
          {spectrumThumbs.length > 0 && (
            <div data-testid="hybrid-between-strip" className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#536471]">
                <span className="font-medium text-[#0F1419]">
                  Варианты «между» A и B
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-mono tabular-nums">
                    A {weights.a}% · B {weights.b}%{accent ? ` · C ${weights.c}%` : ''}
                  </span>
                  <button
                    type="button"
                    data-testid="toggle-morph-matrix-btn"
                    onClick={() => void handleToggleMorphMatrix()}
                    disabled={morphLoading}
                    className={`inline-flex items-center gap-1 h-6 px-2 rounded border text-[10px] font-medium cursor-pointer ${
                      morphMatrix.length > 0
                        ? 'bg-[#0F1419] text-white border-[#0F1419]'
                        : 'bg-[#FFFFFF] text-[#0F1419] border-[#DFE3E8] hover:bg-[#EFF1F4]'
                    }`}
                  >
                    {morphLoading ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Grid3X3 className="w-3 h-3" />
                    )}
                    <span>{morphMatrix.length > 0 ? 'Скрыть 3×3' : 'Матрица 3×3'}</span>
                  </button>
                </div>
              </div>
              {morphMatrix.length > 0 && (
                <div
                  data-testid="morph-matrix-grid"
                  className="p-2.5 bg-[#FFFFFF] border border-[#DFE3E8] rounded-md space-y-2"
                >
                  <div className="flex items-center justify-between text-[10px] text-[#536471]">
                    <span>Ось X: форма (20/50/80%) · Ось Y: цвет (20/50/80%)</span>
                    {onSendToCompare && (
                      <button
                        type="button"
                        onClick={() => void handleSaveMorphCornerCompare()}
                        disabled={morphSaving}
                        className="inline-flex items-center gap-1 text-[#1D4ED8] hover:underline font-medium cursor-pointer"
                      >
                        <Scale className="w-3 h-3" />
                        <span>{morphSaving ? 'Сохраняем…' : '3 шага в сравнение'}</span>
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {morphMatrix.map((cell) => (
                      <button
                        key={cell.id}
                        type="button"
                        onClick={() =>
                          setConfig((prev) => ({
                            ...prev,
                            balance: cell.balance,
                            colorWeight: cell.colorWeight,
                          }))
                        }
                        className="rounded-[4px] overflow-hidden border border-[#DFE3E8] hover:border-[#0F1419] bg-[#F5F6F8] cursor-pointer text-center"
                      >
                        <div className="aspect-square w-full bg-[#14171C]">
                          <img
                            src={cell.dataUrl}
                            alt={cell.label}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="py-0.5 text-[9px] font-mono tabular-nums text-[#536471]">
                          {cell.label}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="grid grid-cols-5 gap-1.5">
                {spectrumThumbs.map((step, i) => {
                  const isNear = Math.abs(config.balance - step.config.balance) <= 10;
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() =>
                        setConfig((prev) => ({
                          ...prev,
                          balance: step.config.balance,
                          colorWeight: step.config.colorWeight,
                          portalSize: step.config.portalSize,
                        }))
                      }
                      aria-label={`Промежуточный вариант ${step.label}`}
                      className={`group rounded-[4px] overflow-hidden border text-center cursor-pointer bg-[#FFFFFF] ${
                        isNear
                          ? 'border-[#0F1419] ring-1 ring-[#0F1419]/20'
                          : 'border-[#DFE3E8] hover:border-[#0F1419]/60'
                      }`}
                    >
                      <div className="aspect-square w-full bg-[#14171C] overflow-hidden">
                        <img
                          src={step.url}
                          alt={`Смешивание ${step.label}`}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="py-0.5 text-[10px] font-mono tabular-nums text-[#536471] group-hover:text-[#0F1419]">
                        {step.label}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExport}
              disabled={isExporting}
              className="inline-flex items-center gap-2 h-10 px-4 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-60 text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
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
              onClick={handleSave}
              disabled={isSaving}
              className="inline-flex items-center gap-2 h-10 px-4 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-60 text-[#0F1419] border border-[#DFE3E8] text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
            >
              <BookmarkPlus className="w-4 h-4" aria-hidden="true" />
              <span>{isSaving ? 'Сохранение…' : 'Сохранить гибрид'}</span>
            </button>
          </div>

          {config.aiNote && (
            <p className="text-[13px] text-[#536471] leading-relaxed">
              <strong className="font-semibold text-[#0F1419]">Совет ИИ:</strong>{' '}
              {config.aiNote}
            </p>
          )}

          {previewUrl && (
            <StreamingPreview
              src={previewUrl}
              alt="Превью гибрида"
              metadata={metadata}
            />
          )}
        </div>

        {/* Right: Source Pickers & Compositor Controls */}
        <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 sm:p-6 space-y-6">
          {/* Source Layer Selection */}
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Исходные изображения
              </h2>
              <button
                type="button"
                onClick={onTriggerUpload}
                className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
              >
                + Загрузить своё
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Layer A */}
              <div className="space-y-1.5">
                <label
                  htmlFor="hybrid-layer-a"
                  className="text-[12px] font-medium text-[#536471] block"
                >
                  Слой A (основа)
                </label>
                <div className="flex items-center gap-2">
                  <div className="w-10 h-10 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C]">
                    <SafeImage
                      src={primary.src}
                      alt={primary.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <select
                    id="hybrid-layer-a"
                    value={primary.id}
                    onChange={(e) =>
                      setConfig((prev) => ({ ...prev, primaryId: e.target.value }))
                    }
                    className="flex-1 min-w-0 h-10 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                  >
                    {covers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Layer B */}
              <div className="space-y-1.5">
                <label
                  htmlFor="hybrid-layer-b"
                  className="text-[12px] font-medium text-[#536471] block"
                >
                  Слой B (наложение)
                </label>
                <div className="flex items-center gap-2">
                  <div className="w-10 h-10 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C]">
                    <SafeImage
                      src={secondary.src}
                      alt={secondary.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <select
                    id="hybrid-layer-b"
                    value={secondary.id}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        secondaryId: e.target.value,
                      }))
                    }
                    className="flex-1 min-w-0 h-10 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                  >
                    {covers.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Layer C Accent */}
              <div className="sm:col-span-2 flex flex-col sm:flex-row sm:items-center gap-2">
                <label
                  htmlFor="hybrid-layer-c"
                  className="text-[12px] font-medium text-[#536471] whitespace-nowrap shrink-0"
                >
                  Слой C (текстура, опционально)
                </label>
                <select
                  id="hybrid-layer-c"
                  value={accent?.id ?? ''}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      accentId: e.target.value || null,
                    }))
                  }
                  className="flex-1 h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                >
                  <option value="">Не использовать</option>
                  {covers.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Free AI hybrid suggestion */}
            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <input
                type="text"
                aria-label="Пожелание к гибридной обложке"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="Опишите, какое настроение нужно от гибрида"
                className="flex-1 h-9 px-3 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
              <button
                type="button"
                onClick={handleAiRecipe}
                disabled={isAiLoading}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[12px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isAiLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>{isAiLoading ? 'Анализ…' : 'ИИ-рецепт (бесплатно)'}</span>
              </button>
            </div>
            {aiError && (
              <p role="alert" className="text-[12px] text-[#DC2626]">
                {aiError}
              </p>
            )}
          </div>

          {/* Layout selector */}
          <div className="pt-5 border-t border-[#DFE3E8] space-y-3">
            <h2 className="text-[13px] font-semibold text-[#0F1419]">
              Схема объединения
            </h2>
            <div className="flex flex-wrap gap-1 p-1 bg-[#F5F6F8] rounded-md">
              {LAYOUT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setConfig((prev) => ({ ...prev, layout: opt.id }))
                  }
                  className={`px-2.5 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                    config.layout === opt.id
                      ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {config.layout === 'double-exposure' && (
              <div className="pt-1">
                <label
                  htmlFor="hybrid-blend-mode"
                  className="block text-[12px] text-[#536471] mb-1"
                >
                  Режим наложения
                </label>
                <select
                  id="hybrid-blend-mode"
                  value={config.blendMode}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      blendMode: e.target.value as SafeBlendMode,
                    }))
                  }
                  className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                >
                  {BLEND_OPTIONS.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="flex items-center justify-between gap-2 pt-1">
              <label className="inline-flex items-center gap-2 text-[12px] text-[#536471] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(config.invertMask)}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, invertMask: e.target.checked }))
                  }
                  className="rounded border-[#DFE3E8]"
                />
                <span>Инвертировать маску / порядок</span>
              </label>

              {config.layout === 'brush-mask' && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={brushMode === 'paint'}
                    onClick={() => setBrushMode('paint')}
                    className={`inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium rounded border cursor-pointer ${
                      brushMode === 'paint'
                        ? 'bg-[#0F1419] text-white border-[#0F1419]'
                        : 'bg-[#FFFFFF] text-[#0F1419] border-[#DFE3E8]'
                    }`}
                  >
                    <Paintbrush className="w-3 h-3" aria-hidden="true" />
                    <span>Проявить B</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={brushMode === 'erase'}
                    onClick={() => setBrushMode('erase')}
                    className={`inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium rounded border cursor-pointer ${
                      brushMode === 'erase'
                        ? 'bg-[#0F1419] text-white border-[#0F1419]'
                        : 'bg-[#FFFFFF] text-[#0F1419] border-[#DFE3E8]'
                    }`}
                  >
                    <Eraser className="w-3 h-3" aria-hidden="true" />
                    <span>Стереть</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleClearMask}
                    aria-label="Очистить нарисованную маску"
                    className="inline-flex items-center gap-1 h-7 px-2 text-[11px] text-[#536471] hover:text-[#DC2626] border border-[#DFE3E8] rounded cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                    <span>Сброс</span>
                  </button>
                </div>
              )}
            </div>

            {config.layout === 'brush-mask' && (
              <label className="block space-y-1">
                <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                  <span>Размер кисти-маски</span>
                  <span className="font-mono">{brushSize}%</span>
                </div>
                <input
                  type="range"
                  min={4}
                  max={32}
                  value={brushSize}
                  onChange={(e) => setBrushSize(Number(e.target.value))}
                  className="w-full"
                />
              </label>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <label className="block space-y-1">
                <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                  <span>
                    {config.layout === 'color-transfer'
                      ? 'Сила текстуры B'
                      : 'Вес структуры (A ↔ B)'}
                  </span>
                  <span className="font-mono">{config.balance}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={config.balance}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      balance: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                  <span>Вес палитры / цвета B</span>
                  <span className="font-mono">{config.colorWeight ?? 0}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={config.colorWeight ?? 0}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      colorWeight: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>

              {config.layout !== 'double-exposure' && config.layout !== 'grid-quad' && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                    <span>Мягкость перехода</span>
                    <span className="font-mono">{config.feather}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={config.feather}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        feather: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              )}

              {config.layout === 'diagonal-split' && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                    <span>Угол разреза</span>
                    <span className="font-mono">{config.splitAngle}°</span>
                  </div>
                  <input
                    type="range"
                    min={-60}
                    max={60}
                    value={config.splitAngle}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        splitAngle: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              )}

              {(config.layout === 'portal-circle' ||
                config.layout === 'portal-arch') && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                    <span>Размер портала</span>
                    <span className="font-mono">{config.portalSize}%</span>
                  </div>
                  <input
                    type="range"
                    min={28}
                    max={76}
                    value={config.portalSize}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        portalSize: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              )}

              {accent && (
                <label className="block space-y-1">
                  <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                    <span>Плотность слоя C</span>
                    <span className="font-mono">{config.accentOpacity}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={60}
                    value={config.accentOpacity}
                    onChange={(e) =>
                      setConfig((prev) => ({
                        ...prev,
                        accentOpacity: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              )}
            </div>

            {/* Layer B position & scale for accurate collage/mask alignment */}
            <div className="grid grid-cols-3 gap-3 pt-1">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                  <span>Масштаб B</span>
                  <span className="font-mono">{config.layerBScale ?? 100}%</span>
                </div>
                <input
                  type="range"
                  min={80}
                  max={160}
                  value={config.layerBScale ?? 100}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, layerBScale: Number(e.target.value) }))
                  }
                  className="w-full"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                  <span>Сдвиг X</span>
                  <span className="font-mono">{config.layerBOffsetX ?? 0}%</span>
                </div>
                <input
                  type="range"
                  min={-30}
                  max={30}
                  value={config.layerBOffsetX ?? 0}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, layerBOffsetX: Number(e.target.value) }))
                  }
                  className="w-full"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                  <span>Сдвиг Y</span>
                  <span className="font-mono">{config.layerBOffsetY ?? 0}%</span>
                </div>
                <input
                  type="range"
                  min={-30}
                  max={30}
                  value={config.layerBOffsetY ?? 0}
                  onChange={(e) =>
                    setConfig((prev) => ({ ...prev, layerBOffsetY: Number(e.target.value) }))
                  }
                  className="w-full"
                />
              </label>
            </div>
          </div>

          {/* Grading & texture */}
          <div className="pt-5 border-t border-[#DFE3E8] space-y-3">
            <h2 className="text-[13px] font-semibold text-[#0F1419]">
              Тон и фактура
            </h2>
            <div className="grid grid-cols-2 xl:grid-cols-5 gap-3.5">
              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                  <span>Контраст</span>
                  <span className="font-mono">{config.contrast}%</span>
                </div>
                <input
                  type="range"
                  min={75}
                  max={145}
                  value={config.contrast}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      contrast: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                  <span>Насыщ.</span>
                  <span className="font-mono">{config.saturation}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={160}
                  value={config.saturation}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      saturation: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                  <span>Зерно</span>
                  <span className="font-mono">{config.grain}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={70}
                  value={config.grain}
                  onChange={(e) =>
                    setConfig((prev) => ({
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
                  <span className="font-mono">{config.vignette}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={75}
                  value={config.vignette}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      vignette: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>

              <label className="block space-y-1">
                <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                  <span>RGB-сдвиг</span>
                  <span className="font-mono">{config.chromaticShift}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={10}
                  value={config.chromaticShift}
                  onChange={(e) =>
                    setConfig((prev) => ({
                      ...prev,
                      chromaticShift: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>
            </div>
          </div>

          {/* Safe typography overlay with full fine-tuning */}
          <div className="pt-5 border-t border-[#DFE3E8] space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-[#0F1419]">
                Наложение текста из формы
              </h2>
              <span className="text-[11px] text-[#536471] truncate">
                {safeLines.artistLine || 'Артист'}
                {safeLines.titleLine ? ` · ${safeLines.titleLine}` : ''}
              </span>
            </div>
            <TypographyControls
              idPrefix="hyb"
              value={{
                typographyPlacement: config.typographyPlacement,
                includeArtist: config.includeArtist,
                includeTitle: config.includeTitle,
                textColor: config.textColor,
                textScale: config.textScale,
                textUppercase: config.textUppercase,
                textFont: config.textFont,
                textWeight: config.textWeight,
                textBackdrop: config.textBackdrop,
                textTrackingEm: config.textTrackingEm,
              }}
              onChange={(patch) => setConfig((prev) => ({ ...prev, ...patch }))}
            />
          </div>
        </div>
      </div>
    </div>
  );
}
