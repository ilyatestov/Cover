import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookmarkPlus,
  Check,
  FlipHorizontal2,
  FlipVertical2,
  Grid,
  Loader2,
  MoveHorizontal,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import type {
  CoverAsset,
  CoverTextStatus,
  ProjectTypographySettings,
  ReleaseMetadata,
} from '../types/cover';
import {
  detectCoverBorderPercent,
  drawSafeTypography,
  ensureCanvasFontLoaded,
  loadImage,
} from '../utils/canvasEngine';
import { buildCompliantCoverLines } from '../utils/coverRules';
import { cloneTypography } from '../utils/projects';
import {
  useHistoryState,
  useScopedUndoRedoShortcuts,
} from '../hooks/useHistoryState';
import { RefineStudioPanel } from './RefineStudioPanel';
import { SafeImage } from './SafeImage';
import { TypographyControls } from './TypographyControls';
import type { TypographyValues } from './TypographyControls';

type EditorTab = 'adjust' | 'typography' | 'retouch';

interface EditorAdjustments {
  brightness: number; // 60..140
  contrast: number; // 60..150
  saturation: number; // 0..180
  warmth: number; // -50..50
  hue: number; // -180..180
  fade: number; // 0..45 (lifted blacks)
  vignette: number; // 0..80
  grain: number; // 0..60
  sharpness: number; // 0..60
  zoom: number; // 100..200
  panX: number; // -50..50
  panY: number; // -50..50
  rotate: number; // -45..45
  rotate90: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  trimPercent: number; // 0..12
  applyTypography: boolean;
  typography: ProjectTypographySettings;
}

interface LookPreset {
  id: string;
  label: string;
  patch: Partial<
    Pick<
      EditorAdjustments,
      'brightness' | 'contrast' | 'saturation' | 'warmth' | 'hue' | 'fade' | 'vignette' | 'grain' | 'sharpness'
    >
  >;
}

const LOOK_PRESETS: readonly LookPreset[] = [
  {
    id: 'original',
    label: 'Оригинал',
    patch: {
      brightness: 100,
      contrast: 100,
      saturation: 100,
      warmth: 0,
      hue: 0,
      fade: 0,
      vignette: 0,
      grain: 0,
      sharpness: 0,
    },
  },
  {
    id: 'film-35',
    label: 'Плёнка 35мм',
    patch: {
      brightness: 101,
      contrast: 108,
      saturation: 92,
      warmth: 10,
      hue: 0,
      fade: 14,
      vignette: 24,
      grain: 26,
      sharpness: 12,
    },
  },
  {
    id: 'noir',
    label: 'Нуар ч/б',
    patch: {
      brightness: 98,
      contrast: 130,
      saturation: 0,
      warmth: 0,
      hue: 0,
      fade: 6,
      vignette: 38,
      grain: 22,
      sharpness: 18,
    },
  },
  {
    id: 'cold-mist',
    label: 'Холодный туман',
    patch: {
      brightness: 102,
      contrast: 96,
      saturation: 84,
      warmth: -22,
      hue: -6,
      fade: 18,
      vignette: 20,
      grain: 12,
      sharpness: 6,
    },
  },
  {
    id: 'warm-vintage',
    label: 'Тёплый винтаж',
    patch: {
      brightness: 103,
      contrast: 104,
      saturation: 88,
      warmth: 24,
      hue: 4,
      fade: 20,
      vignette: 30,
      grain: 28,
      sharpness: 0,
    },
  },
  {
    id: 'high-punch',
    label: 'Высокий контраст',
    patch: {
      brightness: 100,
      contrast: 128,
      saturation: 118,
      warmth: 4,
      hue: 0,
      fade: 0,
      vignette: 22,
      grain: 8,
      sharpness: 28,
    },
  },
  {
    id: 'chrome',
    label: 'Хром',
    patch: {
      brightness: 104,
      contrast: 124,
      saturation: 42,
      warmth: -14,
      hue: 0,
      fade: 4,
      vignette: 28,
      grain: 10,
      sharpness: 32,
    },
  },
];

function createDefaultAdjustments(
  typography: ProjectTypographySettings
): EditorAdjustments {
  return {
    brightness: 100,
    contrast: 100,
    saturation: 100,
    warmth: 0,
    hue: 0,
    fade: 0,
    vignette: 0,
    grain: 0,
    sharpness: 0,
    zoom: 100,
    panX: 0,
    panY: 0,
    rotate: 0,
    rotate90: 0,
    flipH: false,
    flipV: false,
    trimPercent: 0,
    applyTypography: false,
    typography: cloneTypography(typography),
  };
}

function applySharpenPass(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  amount: number
): void {
  if (amount <= 0 || width < 4 || height < 4) return;
  const strength = Math.min(1.1, (amount / 60) * 0.85);
  const src = new Uint8ClampedArray(data);
  const rowStride = width * 4;
  for (let y = 1; y < height - 1; y++) {
    const row = y * rowStride;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x * 4;
      for (let c = 0; c < 3; c++) {
        const center = src[i + c];
        const avg =
          (src[i - 4 + c] +
            src[i + 4 + c] +
            src[i - rowStride + c] +
            src[i + rowStride + c]) *
          0.25;
        const v = center + (center - avg) * strength * 1.4;
        data[i + c] = v < 0 ? 0 : v > 255 ? 255 : v;
      }
    }
  }
}

async function renderEditedCover(
  canvas: HTMLCanvasElement,
  img: HTMLImageElement,
  adj: EditorAdjustments,
  metadata: ReleaseMetadata,
  size: number
): Promise<void> {
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', {
      alpha: false,
      colorSpace: 'srgb',
      willReadFrequently: true,
    } as CanvasRenderingContext2DSettings);
  } catch {
    ctx = null;
  }
  ctx = ctx ?? canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  ctx.fillStyle = '#0F1419';
  ctx.fillRect(0, 0, size, size);

  const iw = img.naturalWidth || img.width || size;
  const ih = img.naturalHeight || img.height || size;
  const trimFrac = Math.max(0, Math.min(0.18, adj.trimPercent / 100));
  const minSide = Math.min(iw, ih);
  const cropSide = Math.max(16, minSide * (1 - trimFrac * 2));
  const sx = (iw - cropSide) * 0.5;
  const sy = (ih - cropSide) * 0.5;

  const totalAngleRad = ((adj.rotate + adj.rotate90) * Math.PI) / 180;
  // Auto-compensate scale on free-angle tilt so corners never reveal empty gaps
  const tiltRad = Math.abs((adj.rotate * Math.PI) / 180);
  const autoCoverScale = tiltRad > 0.0005 ? Math.cos(tiltRad) + Math.sin(tiltRad) : 1;
  const userScale = (adj.zoom / 100) * autoCoverScale;
  const shiftX = (adj.panX / 100) * size * 0.45;
  const shiftY = (adj.panY / 100) * size * 0.45;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.filter = `brightness(${adj.brightness}%) contrast(${adj.contrast}%) saturate(${adj.saturation}%) hue-rotate(${adj.hue}deg)`;
  ctx.translate(size * 0.5 + shiftX, size * 0.5 + shiftY);
  ctx.rotate(totalAngleRad);
  ctx.scale(
    userScale * (adj.flipH ? -1 : 1),
    userScale * (adj.flipV ? -1 : 1)
  );
  ctx.drawImage(img, sx, sy, cropSide, cropSide, -size * 0.5, -size * 0.5, size, size);
  ctx.restore();
  ctx.filter = 'none';

  const needPixelPass =
    adj.warmth !== 0 || adj.fade > 0 || adj.grain > 0 || adj.sharpness > 0;
  if (needPixelPass) {
    const imgData = ctx.getImageData(0, 0, size, size);
    const d = imgData.data;

    if (adj.sharpness > 0) {
      applySharpenPass(d, size, size, adj.sharpness);
    }

    const warmR = adj.warmth * 0.58;
    const warmG = adj.warmth * 0.12;
    const warmB = -adj.warmth * 0.58;
    const fadeLift = (adj.fade / 100) * 84;
    const fadeScale = 1 - fadeLift / 255;
    const grainAmp = (adj.grain / 100) * 44;
    let seed = 7919;

    for (let i = 0; i < d.length; i += 4) {
      let r = d[i] + warmR;
      let g = d[i + 1] + warmG;
      let b = d[i + 2] + warmB;

      if (fadeLift > 0) {
        r = r * fadeScale + fadeLift;
        g = g * fadeScale + fadeLift;
        b = b * fadeScale + fadeLift;
      }

      if (grainAmp > 0) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const n = ((seed & 255) / 127.5 - 1) * grainAmp;
        r += n;
        g += n;
        b += n;
      }

      d[i] = r < 0 ? 0 : r > 255 ? 255 : r;
      d[i + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      d[i + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      d[i + 3] = 255;
    }

    ctx.putImageData(imgData, 0, 0);
  }

  if (adj.vignette > 0) {
    const strength = Math.min(0.86, (adj.vignette / 100) * 0.95);
    const g = ctx.createRadialGradient(
      size * 0.5,
      size * 0.5,
      size * 0.24,
      size * 0.5,
      size * 0.5,
      size * 0.72
    );
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(5,7,10,${strength.toFixed(3)})`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
  }

  if (adj.applyTypography && adj.typography.typographyPlacement !== 'none') {
    await ensureCanvasFontLoaded(
      adj.typography.textFont,
      adj.typography.textWeight ?? 700
    );
    drawSafeTypography(ctx, size, metadata, {
      placement: adj.typography.typographyPlacement,
      includeArtist: adj.typography.includeArtist,
      includeTitle: adj.typography.includeTitle,
      textColor: adj.typography.textColor,
      textScale: adj.typography.textScale,
      textUppercase: adj.typography.textUppercase,
      textFont: adj.typography.textFont,
      textWeight: adj.typography.textWeight,
      textBackdrop: adj.typography.textBackdrop,
      textTrackingEm: adj.typography.textTrackingEm,
    });
  }
}

interface EditorViewProps {
  projectId: string;
  cover: CoverAsset | null;
  projectCovers: CoverAsset[];
  referencePool: CoverAsset[];
  metadata: ReleaseMetadata;
  projectTypography: ProjectTypographySettings;
  onUpdateProjectTypography: (patch: Partial<ProjectTypographySettings>) => void;
  onSelectCover: (id: string) => void;
  onSaveAsNew: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
    textStatus?: CoverTextStatus;
    letterSpacingPx?: number;
    parentIds?: string[];
    sourceSize?: number;
    generationMode?: 'editor' | 'refine';
  }) => Promise<string | void>;
  onReplaceCurrent: (id: string, patch: Partial<CoverAsset>) => void;
  onOpenExport: (coverId: string) => void;
  onOpenGenerator: () => void;
  onTriggerUpload: () => void;
  onNotify: (message: string) => void;
}

export function EditorView({
  projectId,
  cover,
  projectCovers,
  referencePool,
  metadata,
  projectTypography,
  onUpdateProjectTypography,
  onSelectCover,
  onSaveAsNew,
  onReplaceCurrent,
  onOpenExport,
  onOpenGenerator,
  onTriggerUpload,
  onNotify,
}: EditorViewProps) {
  const [activeTab, setActiveTab] = useState<EditorTab>('adjust');
  const [activePreset, setActivePreset] = useState<string>('original');
  const [showGuides, setShowGuides] = useState(false);
  const [compareBeforeAfter, setCompareBeforeAfter] = useState(false);
  const [comparePos, setComparePos] = useState(50);
  const [saveFormat, setSaveFormat] = useState<'jpeg' | 'png'>('jpeg');
  const [isSaving, setIsSaving] = useState(false);
  const [isDetectingBorder, setIsDetectingBorder] = useState(false);
  const [imgLoaded, setImgLoaded] = useState<HTMLImageElement | null>(null);
  const [typoSavedFlash, setTypoSavedFlash] = useState(false);

  const history = useHistoryState<EditorAdjustments>(() =>
    createDefaultAdjustments(projectTypography)
  );
  const adj = history.value;
  const setAdj = history.set;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const lastCoverKeyRef = useRef<string>(`${projectId}:${cover?.id ?? ''}`);

  useScopedUndoRedoShortcuts(
    rootRef,
    history.undo,
    history.redo,
    history.canUndo,
    history.canRedo
  );

  // Reset adjustments cleanly when switching project or target cover (ensures project isolation)
  useEffect(() => {
    const key = `${projectId}:${cover?.id ?? ''}`;
    if (key === lastCoverKeyRef.current) return;
    lastCoverKeyRef.current = key;
    history.reset(createDefaultAdjustments(projectTypography));
    setActivePreset('original');
    setCompareBeforeAfter(false);
    setComparePos(50);
  }, [projectId, cover?.id, projectTypography, history]);

  // Decode selected cover image into memory once per src change
  useEffect(() => {
    if (!cover?.src) {
      setImgLoaded(null);
      return;
    }
    let active = true;
    loadImage(cover.src)
      .then((img) => {
        if (active) setImgLoaded(img);
      })
      .catch(() => {
        if (active) setImgLoaded(null);
      });
    return () => {
      active = false;
    };
  }, [cover?.src]);

  // Render live 1:1 preview canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !imgLoaded) return;
    let active = true;
    const raf = window.requestAnimationFrame(() => {
      if (!active || !canvasRef.current) return;
      void renderEditedCover(canvasRef.current, imgLoaded, adj, metadata, 760);
    });
    return () => {
      active = false;
      window.cancelAnimationFrame(raf);
    };
  }, [imgLoaded, adj, metadata]);

  const safeLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);

  const isDirty = useMemo(() => {
    return (
      adj.brightness !== 100 ||
      adj.contrast !== 100 ||
      adj.saturation !== 100 ||
      adj.warmth !== 0 ||
      adj.hue !== 0 ||
      adj.fade !== 0 ||
      adj.vignette !== 0 ||
      adj.grain !== 0 ||
      adj.sharpness !== 0 ||
      adj.zoom !== 100 ||
      adj.panX !== 0 ||
      adj.panY !== 0 ||
      adj.rotate !== 0 ||
      adj.rotate90 !== 0 ||
      adj.flipH ||
      adj.flipV ||
      adj.trimPercent > 0 ||
      (adj.applyTypography && adj.typography.typographyPlacement !== 'none')
    );
  }, [adj]);

  const patchAdj = useCallback(
    (patch: Partial<EditorAdjustments>) => {
      setAdj((prev) => ({ ...prev, ...patch }));
    },
    [setAdj]
  );

  const handleApplyPreset = (preset: LookPreset) => {
    setActivePreset(preset.id);
    setAdj((prev) => ({ ...prev, ...preset.patch }));
  };

  const handleReset = () => {
    setActivePreset('original');
    setAdj(createDefaultAdjustments(projectTypography));
    onNotify('Правки редактора сброшены.');
  };

  const handleAutoTrim = async () => {
    if (!cover) return;
    setIsDetectingBorder(true);
    try {
      const res = await detectCoverBorderPercent(cover.src);
      if (res.recommendedTrimPercent > 0) {
        patchAdj({ trimPercent: Math.min(12, res.recommendedTrimPercent) });
        onNotify(`Найдена рамка — установлена обрезка ${res.recommendedTrimPercent}%.`);
      } else {
        onNotify('Однотонная внешняя рамка не обнаружена.');
      }
    } catch {
      onNotify('Не удалось проверить края изображения.');
    } finally {
      setIsDetectingBorder(false);
    }
  };

  const handleTypographyChange = (patch: Partial<TypographyValues>) => {
    setAdj((prev) => ({
      ...prev,
      applyTypography: patch.typographyPlacement === 'none' ? false : true,
      typography: {
        ...prev.typography,
        ...patch,
      },
    }));
  };

  const handleSaveTypographyToProject = () => {
    onUpdateProjectTypography(cloneTypography(adj.typography));
    setTypoSavedFlash(true);
    window.setTimeout(() => setTypoSavedFlash(false), 1800);
    onNotify('Настройки типографики сохранены для текущего проекта.');
  };

  const buildOutputMeta = () => {
    const hasAddedText =
      adj.applyTypography &&
      adj.typography.typographyPlacement !== 'none' &&
      (adj.typography.includeArtist || adj.typography.includeTitle) &&
      Boolean(safeLines.combined);
    const lines: string[] = [];
    if (hasAddedText) {
      if (adj.typography.includeArtist && safeLines.artistLine) lines.push(safeLines.artistLine);
      if (adj.typography.includeTitle && safeLines.titleLine) lines.push(safeLines.titleLine);
    }
    const textStatus: CoverTextStatus = hasAddedText
      ? 'has-text'
      : cover?.textStatus ?? (cover?.textFree ? 'no-text' : 'unknown');
    const coverText = hasAddedText ? lines.join('\n') : cover?.coverText ?? '';
    const trackingPx =
      hasAddedText && (adj.typography.textTrackingEm ?? 0) > 0.03
        ? Math.round((adj.typography.textTrackingEm ?? 0) * 100) / 10
        : cover?.letterSpacingPx ?? 0;
    return {
      coverText,
      textFree: textStatus === 'no-text',
      textStatus,
      letterSpacingPx: trackingPx,
    };
  };

  const renderSaveDataUrl = async (targetDim = 1500): Promise<string> => {
    if (!imgLoaded) throw new Error('Изображение ещё не загружено.');
    const out = document.createElement('canvas');
    try {
      await renderEditedCover(out, imgLoaded, adj, metadata, targetDim);
      return saveFormat === 'png'
        ? out.toDataURL('image/png')
        : out.toDataURL('image/jpeg', 0.93);
    } finally {
      out.width = 0;
      out.height = 0;
    }
  };

  const handleSaveNewVersion = async () => {
    if (!cover || !imgLoaded) return;
    setIsSaving(true);
    try {
      const nativeSide = Math.min(
        imgLoaded.naturalWidth || 1500,
        imgLoaded.naturalHeight || 1500
      );
      const outputDim = Math.max(1500, Math.min(3000, nativeSide >= 2400 ? 3000 : 1500));
      const dataUrl = await renderSaveDataUrl(outputDim);
      const base = cover.name.replace(/\.[^.]+$/, '');
      const ext = saveFormat === 'png' ? 'png' : 'jpg';
      const name = `${base}_edit.${ext}`;
      const textMeta = buildOutputMeta();
      await onSaveAsNew({
        name,
        dataUrl,
        prompt: cover.prompt || `Редактирование «${cover.name}»`,
        coverText: textMeta.coverText,
        textFree: textMeta.textFree,
        textStatus: textMeta.textStatus,
        letterSpacingPx: textMeta.letterSpacingPx,
        parentIds: [cover.id],
        sourceSize: cover.sourceSize ?? nativeSide,
        generationMode: 'editor',
      });
      onNotify(`Сохранена новая версия «${name}» (${outputDim}×${outputDim} px).`);
    } catch {
      onNotify('Не удалось сохранить отредактированную версию.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleReplace = async () => {
    if (!cover || !imgLoaded) return;
    setIsSaving(true);
    try {
      const nativeSide = Math.min(
        imgLoaded.naturalWidth || 1500,
        imgLoaded.naturalHeight || 1500
      );
      const outputDim = Math.max(1500, Math.min(3000, nativeSide >= 2400 ? 3000 : 1500));
      const dataUrl = await renderSaveDataUrl(outputDim);
      const approxBytes = Math.round(((dataUrl.split(',')[1]?.length ?? 0) * 3) / 4);
      const textMeta = buildOutputMeta();
      onReplaceCurrent(cover.id, {
        src: dataUrl,
        mimeType: saveFormat === 'png' ? 'image/png' : 'image/jpeg',
        fileSizeBytes: approxBytes,
        coverText: textMeta.coverText,
        textFree: textMeta.textFree,
        textStatus: textMeta.textStatus,
        letterSpacingPx: textMeta.letterSpacingPx,
        metrics: null, // trigger fresh pixel metrics measurement
        aiAudit: null,
      });
      history.reset(createDefaultAdjustments(adj.typography));
      setActivePreset('original');
      onNotify(`Обложка «${cover.name}» обновлена.`);
    } catch {
      onNotify('Не удалось обновить текущую обложку.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!cover) {
    return (
      <div className="max-w-[1160px] mx-auto space-y-6">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Редактор обложки
          </h1>
          <p className="text-[14px] text-[#536471] mt-0.5">
            Цветокоррекция, кадрирование, типографика проекта и точечная ИИ-ретушь по маске.
          </p>
        </div>
        <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-10 text-center space-y-4">
          <p className="text-[14px] text-[#536471]">
            В текущем проекте пока нет обложек для редактирования.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onOpenGenerator}
              className="inline-flex items-center gap-2 h-9 px-4 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Открыть Генератор</span>
            </button>
            <button
              type="button"
              onClick={onTriggerUpload}
              className="inline-flex items-center gap-2 h-9 px-4 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] text-[#0F1419] text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Загрузить файл</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="max-w-[1160px] mx-auto space-y-5">
      {/* Header row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Редактор
          </h1>
          <p className="text-[13px] text-[#536471] mt-0.5 tabular-nums">
            {cover.name}
            {cover.metrics ? ` · ${cover.metrics.width}×${cover.metrics.height} px` : ''}
            {isDirty ? ' · есть несохранённые правки' : ' · оригинал'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="История правок редактора"
            className="inline-flex items-center border border-[#DFE3E8] rounded-md bg-[#FFFFFF] overflow-hidden"
          >
            <button
              type="button"
              data-testid="editor-undo-btn"
              onClick={history.undo}
              disabled={!history.canUndo}
              title="Отменить (Ctrl+Z)"
              aria-label="Отменить"
              className="inline-flex items-center justify-center w-8 h-8 text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <span className="w-px h-4 bg-[#DFE3E8]" aria-hidden="true" />
            <button
              type="button"
              data-testid="editor-redo-btn"
              onClick={history.redo}
              disabled={!history.canRedo}
              title="Повторить (Ctrl+Y)"
              aria-label="Повторить"
              className="inline-flex items-center justify-center w-8 h-8 text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer disabled:cursor-not-allowed"
            >
              <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <button
            type="button"
            onClick={handleReset}
            disabled={!isDirty}
            className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] disabled:opacity-40 text-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Сбросить</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenExport(cover.id)}
            className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] text-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
          >
            <span>Мастер-экспорт</span>
            <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Inline project cover switcher strip */}
      {projectCovers.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {projectCovers.map((c) => {
            const active = c.id === cover.id;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCover(c.id)}
                className={`inline-flex items-center gap-2 pr-2.5 pl-1 py-1 rounded-md border shrink-0 cursor-pointer transition-colors ${
                  active
                    ? 'bg-[#FFFFFF] border-[#0F1419] text-[#0F1419]'
                    : 'bg-[#FFFFFF] border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                <div className="w-7 h-7 rounded-[3px] overflow-hidden bg-[#14171C] shrink-0">
                  <SafeImage src={c.src} alt={c.name} className="w-full h-full object-cover" />
                </div>
                <span className="text-[12px] font-medium max-w-[120px] truncate whitespace-nowrap">
                  {c.name}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Embedded Retouch mode expands nicely */}
      {activeTab === 'retouch' ? (
        <div className="space-y-4">
          <div className="inline-flex items-center gap-1 p-1 bg-[#FFFFFF] border border-[#DFE3E8] rounded-md">
            {(
              [
                { id: 'adjust', label: 'Цвет и кадр', icon: SlidersHorizontal },
                { id: 'typography', label: 'Типографика', icon: Type },
                { id: 'retouch', label: 'ИИ-ретушь / Маска', icon: Sparkles },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`editor-tab-${t.id}`}
                  onClick={() => setActiveTab(t.id)}
                  className={`inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[#0F1419] text-white'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          <RefineStudioPanel
            cover={cover}
            covers={referencePool}
            onSaveAsNew={async (params) =>
              onSaveAsNew({
                name: params.name,
                dataUrl: params.dataUrl,
                prompt: params.prompt,
                coverText: cover.coverText,
                textFree: cover.textFree,
                textStatus: cover.textStatus,
                parentIds: params.parentIds,
                sourceSize: params.sourceSize,
                generationMode: 'refine',
              })
            }
            onReplaceCurrent={(dataUrl, mimeType, note) => {
              const approxBytes = Math.round(((dataUrl.split(',')[1]?.length ?? 0) * 3) / 4);
              onReplaceCurrent(cover.id, {
                src: dataUrl,
                mimeType,
                fileSizeBytes: approxBytes,
                metrics: null,
                aiAudit: null,
              });
              onNotify(note || `Обложка «${cover.name}» обновлена после ретуши.`);
            }}
            onClose={() => setActiveTab('adjust')}
            onNotify={onNotify}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_390px] gap-6 items-start">
          {/* Left: Live 1:1 Stage */}
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[12px] text-[#536471] tabular-nums">
                1:1 sRGB · предпросмотр 760×760 px
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCompareBeforeAfter((v) => !v)}
                  className={`inline-flex items-center gap-1.5 h-7 px-2.5 text-[11px] font-medium rounded border whitespace-nowrap cursor-pointer ${
                    compareBeforeAfter
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                  }`}
                >
                  <MoveHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>До / После</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowGuides((v) => !v)}
                  className={`inline-flex items-center gap-1.5 h-7 px-2.5 text-[11px] font-medium rounded border whitespace-nowrap cursor-pointer ${
                    showGuides
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                  }`}
                >
                  <Grid className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Сетка 10%</span>
                </button>
              </div>
            </div>

            {/* Square Stage */}
            <div className="relative w-full max-w-[560px] mx-auto aspect-square rounded-[4px] overflow-hidden bg-[#14171C] select-none">
              <canvas
                ref={canvasRef}
                data-testid="editor-canvas"
                className="w-full h-full block object-cover"
              />

              {compareBeforeAfter && (
                <>
                  <div
                    className="absolute inset-0 overflow-hidden pointer-events-none"
                    style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }}
                  >
                    <SafeImage
                      src={cover.src}
                      alt="Исходник до правок"
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div
                    className="absolute inset-y-0 w-[2px] bg-white shadow pointer-events-none"
                    style={{ left: `${comparePos}%` }}
                  />
                  <span className="absolute top-2.5 left-2.5 px-1.5 py-0.5 text-[10px] font-medium bg-black/65 text-white rounded pointer-events-none">
                    До
                  </span>
                  <span className="absolute top-2.5 right-2.5 px-1.5 py-0.5 text-[10px] font-medium bg-black/65 text-white rounded pointer-events-none">
                    После
                  </span>
                </>
              )}

              {showGuides && (
                <div
                  aria-hidden="true"
                  className="absolute inset-0 pointer-events-none"
                >
                  <div className="absolute inset-[10%] border border-dashed border-white/75" />
                  <div className="absolute inset-x-0 top-1/2 h-px bg-white/30" />
                  <div className="absolute inset-y-0 left-1/2 w-px bg-white/30" />
                </div>
              )}
            </div>

            {compareBeforeAfter && (
              <div className="max-w-[560px] mx-auto flex items-center gap-3">
                <span className="text-[11px] text-[#536471] whitespace-nowrap">До</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={comparePos}
                  onChange={(e) => setComparePos(Number(e.target.value))}
                  aria-label="Ползунок сравнения до и после"
                  className="flex-1 accent-[#1D4ED8]"
                />
                <span className="text-[11px] text-[#536471] whitespace-nowrap">После</span>
              </div>
            )}

            {/* Save actions */}
            <div className="pt-3 border-t border-[#DFE3E8] flex flex-wrap items-center justify-between gap-2.5">
              <div className="inline-flex items-center border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]">
                {(['jpeg', 'png'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setSaveFormat(fmt)}
                    className={`h-8 px-2.5 text-[11px] font-mono uppercase cursor-pointer ${
                      saveFormat === fmt
                        ? 'bg-[#0F1419] text-white'
                        : 'text-[#536471] hover:text-[#0F1419]'
                    }`}
                  >
                    {fmt === 'jpeg' ? 'JPG' : 'PNG'}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleReplace()}
                  disabled={isSaving || !isDirty}
                  className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] disabled:opacity-40 text-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                >
                  <Save className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Обновить текущую</span>
                </button>
                <button
                  type="button"
                  data-testid="editor-save-new-btn"
                  onClick={() => void handleSaveNewVersion()}
                  disabled={isSaving}
                  className="inline-flex items-center gap-1.5 h-9 px-4 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-50 text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
                >
                  {isSaving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>Сохранить как новую версию</span>
                </button>
              </div>
            </div>
          </div>

          {/* Right: Control panel */}
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg overflow-hidden">
            {/* 3 Tabs */}
            <div className="grid grid-cols-3 border-b border-[#DFE3E8] bg-[#F5F6F8]">
              {(
                [
                  { id: 'adjust', label: 'Цвет и кадр' },
                  { id: 'typography', label: 'Типографика' },
                  { id: 'retouch', label: 'ИИ-ретушь' },
                ] as const
              ).map((t) => {
                const active = activeTab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`editor-tab-${t.id}`}
                    onClick={() => setActiveTab(t.id)}
                    className={`h-10 px-2 text-[12px] font-medium whitespace-nowrap cursor-pointer border-b-2 transition-colors ${
                      active
                        ? 'bg-[#FFFFFF] text-[#0F1419] border-[#0F1419]'
                        : 'text-[#536471] border-transparent hover:text-[#0F1419]'
                    }`}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>

            {activeTab === 'adjust' && (
              <div className="p-4 space-y-5">
                {/* Look presets */}
                <div>
                  <h2 className="text-[12px] font-semibold text-[#0F1419] mb-2">
                    Цветовые пресеты
                  </h2>
                  <div className="flex flex-wrap gap-1.5">
                    {LOOK_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handleApplyPreset(p)}
                        className={`h-7 px-2.5 text-[11px] font-medium rounded border whitespace-nowrap cursor-pointer ${
                          activePreset === p.id
                            ? 'bg-[#0F1419] text-white border-[#0F1419]'
                            : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                        }`}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Tone & color sliders */}
                <div className="pt-4 border-t border-[#DFE3E8] space-y-3">
                  <h2 className="text-[12px] font-semibold text-[#0F1419]">
                    Свет, цвет и фактура
                  </h2>
                  {(
                    [
                      { key: 'brightness', label: 'Яркость', min: 60, max: 140, unit: '%' },
                      { key: 'contrast', label: 'Контраст', min: 60, max: 150, unit: '%' },
                      { key: 'saturation', label: 'Насыщенность', min: 0, max: 180, unit: '%' },
                      { key: 'warmth', label: 'Температура', min: -50, max: 50, unit: '' },
                      { key: 'hue', label: 'Сдвиг оттенка', min: -180, max: 180, unit: '°' },
                      { key: 'fade', label: 'Мягкие тени (fade)', min: 0, max: 45, unit: '%' },
                      { key: 'vignette', label: 'Виньетка', min: 0, max: 80, unit: '%' },
                      { key: 'grain', label: 'Плёночное зерно', min: 0, max: 60, unit: '%' },
                      { key: 'sharpness', label: 'Резкость', min: 0, max: 60, unit: '%' },
                    ] as const
                  ).map((s) => (
                    <label key={s.key} className="block">
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-[#536471]">{s.label}</span>
                        <span className="font-mono tabular-nums text-[#0F1419]">
                          {adj[s.key] > 0 && (s.key === 'warmth' || s.key === 'hue') ? '+' : ''}
                          {adj[s.key]}
                          {s.unit}
                        </span>
                      </div>
                      <input
                        type="range"
                        data-testid={`editor-slider-${s.key}`}
                        min={s.min}
                        max={s.max}
                        value={adj[s.key]}
                        onChange={(e) => {
                          setActivePreset('custom');
                          patchAdj({ [s.key]: Number(e.target.value) });
                        }}
                        className="w-full accent-[#1D4ED8]"
                      />
                    </label>
                  ))}
                </div>

                {/* Geometry & crop */}
                <div className="pt-4 border-t border-[#DFE3E8] space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-[12px] font-semibold text-[#0F1419]">
                      Кадрирование и поворот
                    </h2>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          patchAdj({
                            rotate90: ((adj.rotate90 + 90) % 360) as 0 | 90 | 180 | 270,
                          })
                        }
                        title="Повернуть на 90°"
                        aria-label="Повернуть на 90 градусов"
                        className="w-7 h-7 inline-flex items-center justify-center border border-[#DFE3E8] rounded text-[#536471] hover:text-[#0F1419] hover:bg-[#F5F6F8] cursor-pointer"
                      >
                        <RotateCw className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => patchAdj({ flipH: !adj.flipH })}
                        title="Отразить по горизонтали"
                        aria-label="Отразить по горизонтали"
                        className={`w-7 h-7 inline-flex items-center justify-center border rounded cursor-pointer ${
                          adj.flipH
                            ? 'bg-[#0F1419] text-white border-[#0F1419]'
                            : 'border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                        }`}
                      >
                        <FlipHorizontal2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => patchAdj({ flipV: !adj.flipV })}
                        title="Отразить по вертикали"
                        aria-label="Отразить по вертикали"
                        className={`w-7 h-7 inline-flex items-center justify-center border rounded cursor-pointer ${
                          adj.flipV
                            ? 'bg-[#0F1419] text-white border-[#0F1419]'
                            : 'border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                        }`}
                      >
                        <FlipVertical2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  {(
                    [
                      { key: 'zoom', label: 'Масштаб', min: 100, max: 200, unit: '%' },
                      { key: 'panX', label: 'Сдвиг X', min: -50, max: 50, unit: '%' },
                      { key: 'panY', label: 'Сдвиг Y', min: -50, max: 50, unit: '%' },
                      { key: 'rotate', label: 'Наклон (авто-заполнение)', min: -45, max: 45, unit: '°' },
                      { key: 'trimPercent', label: 'Обрезка краёв / рамки', min: 0, max: 12, unit: '%' },
                    ] as const
                  ).map((s) => (
                    <label key={s.key} className="block">
                      <div className="flex justify-between text-[11px] mb-1">
                        <span className="text-[#536471]">{s.label}</span>
                        <span className="font-mono tabular-nums text-[#0F1419]">
                          {adj[s.key]}
                          {s.unit}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={s.min}
                        max={s.max}
                        value={adj[s.key]}
                        onChange={(e) => patchAdj({ [s.key]: Number(e.target.value) })}
                        className="w-full accent-[#1D4ED8]"
                      />
                    </label>
                  ))}

                  <button
                    type="button"
                    onClick={() => void handleAutoTrim()}
                    disabled={isDetectingBorder}
                    className="w-full inline-flex items-center justify-center gap-1.5 h-8 px-3 bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
                  >
                    {isDetectingBorder ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>Автопоиск внешней рамки</span>
                  </button>
                </div>
              </div>
            )}

            {activeTab === 'typography' && (
              <div className="p-4 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-[13px] font-medium text-[#0F1419] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={adj.applyTypography}
                      onChange={(e) =>
                        patchAdj({
                          applyTypography: e.target.checked,
                          typography:
                            e.target.checked && adj.typography.typographyPlacement === 'none'
                              ? { ...adj.typography, typographyPlacement: 'bottom-left' }
                              : adj.typography,
                        })
                      }
                      className="accent-[#1D4ED8]"
                    />
                    <span>Наложить текст релиза поверх</span>
                  </label>
                </div>

                <p className="text-[12px] text-[#536471] leading-relaxed">
                  Текст берётся из карточки текущего проекта ({safeLines.artistLine || 'артист не указан'}
                  {safeLines.titleLine ? ` · ${safeLines.titleLine}` : ''}). Отступ от краёв ≥ 10%
                  соблюдается автоматически.
                </p>

                <TypographyControls
                  idPrefix="editor-typo"
                  value={
                    adj.applyTypography
                      ? adj.typography
                      : { ...adj.typography, typographyPlacement: 'none' }
                  }
                  onChange={handleTypographyChange}
                />

                <div className="pt-3 border-t border-[#DFE3E8]">
                  <button
                    type="button"
                    onClick={handleSaveTypographyToProject}
                    className="w-full inline-flex items-center justify-center gap-1.5 h-8 px-3 bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
                  >
                    {typoSavedFlash ? (
                      <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                    ) : (
                      <Save className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>
                      {typoSavedFlash
                        ? 'Стиль сохранён в проект'
                        : 'Сохранить стиль типографики в проект'}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
