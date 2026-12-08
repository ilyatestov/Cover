import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  Copy,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FlipHorizontal2,
  FlipVertical2,
  GitCompare,
  Grid3X3,
  Layers,
  Loader2,
  Lock,
  Move,
  Paintbrush,
  Plus,
  Redo2,
  RotateCcw,
  Scale,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Unlock,
  Upload,
} from 'lucide-react';
import type {
  AiFusionReferenceWeight,
  CoverAsset,
  FusionBlendMode,
  FusionDocument,
  FusionLayer,
  FusionMaskPreset,
  FusionTextureId,
  GenerationMode,
  HybridConfig,
  ProjectHybridRecord,
  ProjectTypographySettings,
  ReleaseMetadata,
} from '../types/cover';
import { buildCompliantCoverLines } from '../utils/coverRules';
import {
  downloadCanvasAsJpg,
  downloadCanvasAsPng,
  formatBytes,
  loadImage,
} from '../utils/canvasEngine';
import {
  FUSION_BLEND_MODES,
  FUSION_LAYOUT_PRESETS,
  FUSION_MASK_PRESETS,
  FUSION_TEXTURE_PRESETS,
  MASK_CANVAS_SIZE,
  MAX_FUSION_LAYERS,
  addLayerToDoc,
  applyFusionLayoutPreset,
  clampNumber,
  createImageLayer,
  createInitialFusionDocument,
  createTextureLayer,
  duplicateLayerInDoc,
  fusionDocFromHybridConfig,
  fusionDocumentToCompatHybridConfig,
  moveLayerInDoc,
  normalizeAiFusionWeights,
  removeLayerFromDoc,
  renderFusionDocument,
  updateLayerInDoc,
} from '../utils/fusionEngine';
import type { FusionLayoutPresetId } from '../utils/fusionEngine';
import { cloneTypography } from '../utils/projects';
import {
  useHistoryState,
  useScopedUndoRedoShortcuts,
} from '../hooks/useHistoryState';
import { AiFusionPanel } from './AiFusionPanel';
import { MorphStudioPanel } from './MorphStudioPanel';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';
import { TypographyControls } from './TypographyControls';

type StudioMode = 'manual' | 'ai-fusion' | 'morph';
type InspectorTab = 'layers' | 'layer' | 'master';
type CanvasTool = 'move' | 'brush-hide' | 'brush-reveal';

interface HybridViewProps {
  projectId?: string;
  covers: CoverAsset[];
  allCovers?: CoverAsset[];
  metadata: ReleaseMetadata;
  projectTypography?: ProjectTypographySettings;
  onChangeProjectTypography?: (patch: Partial<ProjectTypographySettings>) => void;
  hybridRecipes?: ProjectHybridRecord[];
  aiConfigured?: boolean;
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

const PREVIEW_SIZE = 720;

const TEXTURE_SWATCH_CLASSES: Record<FusionTextureId, string> = {
  'film-grain': 'bg-gradient-to-br from-neutral-600 via-neutral-500 to-neutral-700',
  'dust-scratches': 'bg-gradient-to-br from-neutral-900 via-neutral-800 to-neutral-600',
  'warm-leak': 'bg-gradient-to-r from-amber-500 via-orange-600 to-neutral-900',
  'cool-prism': 'bg-gradient-to-br from-neutral-900 via-blue-500 to-indigo-400',
  'paper-fiber': 'bg-gradient-to-br from-stone-300 via-stone-400 to-stone-500',
  'halftone-dots': 'bg-gradient-to-br from-zinc-700 via-zinc-500 to-zinc-800',
};

function createSolidWhiteMaskCanvas(): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = MASK_CANVAS_SIZE;
  c.height = MASK_CANVAS_SIZE;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, MASK_CANVAS_SIZE, MASK_CANVAS_SIZE);
  }
  return c;
}

function invertMaskDataUrl(dataUrl: string): Promise<string> {
  return loadImage(dataUrl).then((img) => {
    const c = document.createElement('canvas');
    c.width = MASK_CANVAS_SIZE;
    c.height = MASK_CANVAS_SIZE;
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.drawImage(img, 0, 0, MASK_CANVAS_SIZE, MASK_CANVAS_SIZE);
      const id = ctx.getImageData(0, 0, MASK_CANVAS_SIZE, MASK_CANVAS_SIZE);
      const d = id.data;
      for (let i = 0; i < d.length; i += 4) {
        d[i] = 255;
        d[i + 1] = 255;
        d[i + 2] = 255;
        d[i + 3] = 255 - d[i + 3];
      }
      ctx.putImageData(id, 0, 0);
    }
    const out = c.toDataURL('image/png');
    c.width = 0;
    c.height = 0;
    return out;
  });
}

function SliderRow({
  label,
  valueText,
  min,
  max,
  step = 1,
  value,
  onChange,
  disabled,
  testId,
}: {
  label: string;
  valueText: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  onChange: (next: number) => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-[#536471] font-medium">{label}</span>
        <span className="font-mono tabular-nums text-[#0F1419]">{valueText}</span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        data-testid={testId}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full h-1.5 accent-[#1D4ED8] cursor-pointer disabled:opacity-40"
      />
    </div>
  );
}

export function HybridView({
  projectId = 'proj-default',
  covers,
  allCovers,
  metadata,
  projectTypography,
  onChangeProjectTypography,
  hybridRecipes = [],
  aiConfigured = false,
  launchRequest,
  onSaveHybrid,
  onSendToCompare,
  onTriggerUpload,
  onNotify,
}: HybridViewProps) {
  const sharedPool = allCovers && allCovers.length > 0 ? allCovers : covers;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const activeMaskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const dragStateRef = useRef<{
    active: boolean;
    mode: CanvasTool;
    layerId: string;
    startClientX: number;
    startClientY: number;
    startOffsetX: number;
    startOffsetY: number;
    lastMaskX: number;
    lastMaskY: number;
    didMutate: boolean;
  } | null>(null);
  const lastProjectIdRef = useRef<string>(projectId);
  const lastLaunchNonceRef = useRef<number | null>(null);
  const renderSeqRef = useRef<number>(0);

  const [studioMode, setStudioMode] = useState<StudioMode>('manual');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('layers');
  const [pickerScope, setPickerScope] = useState<'project' | 'all'>('project');
  const [tool, setTool] = useState<CanvasTool>('move');
  const [brushSize, setBrushSize] = useState<number>(64);
  const [brushSoftness, setBrushSoftness] = useState<number>(65);
  const [showSafeGrid, setShowSafeGrid] = useState<boolean>(false);
  const [exportFormat, setExportFormat] = useState<'jpg' | 'png'>('jpg');
  const [saveSize, setSaveSize] = useState<1500 | 3000>(1500);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [previewThumbUrl, setPreviewThumbUrl] = useState<string>('');
  const [lastSavedIds, setLastSavedIds] = useState<string[]>([]);

  const docHistory = useHistoryState<FusionDocument>(
    () =>
      createInitialFusionDocument(
        covers.length > 0 ? covers : sharedPool,
        projectTypography
      ),
    { maxEntries: 35, coalesceMs: 380 }
  );
  const doc = docHistory.value;

  const [activeLayerId, setActiveLayerId] = useState<string | null>(
    () => doc.layers[doc.layers.length - 1]?.id ?? null
  );

  useScopedUndoRedoShortcuts(
    rootRef,
    docHistory.undo,
    docHistory.redo,
    docHistory.canUndo,
    docHistory.canRedo
  );

  const coverMap = useMemo(() => {
    const m = new Map<string, CoverAsset>();
    for (const c of sharedPool) m.set(c.id, c);
    for (const c of covers) m.set(c.id, c);
    return m;
  }, [sharedPool, covers]);

  const coverSrcMap = useMemo(() => {
    const m = new Map<string, string>();
    coverMap.forEach((v, k) => m.set(k, v.src));
    return m;
  }, [coverMap]);

  // Reset compositor cleanly when switching active project
  useEffect(() => {
    if (lastProjectIdRef.current === projectId) return;
    lastProjectIdRef.current = projectId;
    const fresh = createInitialFusionDocument(covers, projectTypography);
    docHistory.reset(fresh);
    setActiveLayerId(fresh.layers[fresh.layers.length - 1]?.id ?? null);
    setLastSavedIds([]);
    setTool('move');
  }, [projectId, covers, projectTypography, docHistory]);

  // Auto-seed initial layers if project started empty and user just uploaded/generated covers
  useEffect(() => {
    if (doc.layers.length === 0 && covers.length > 0) {
      const fresh = createInitialFusionDocument(covers, projectTypography);
      docHistory.replaceSilent(fresh);
      setActiveLayerId(fresh.layers[fresh.layers.length - 1]?.id ?? null);
    }
  }, [covers, doc.layers.length, docHistory, projectTypography]);

  // Keep activeLayerId valid after undo/redo/delete
  useEffect(() => {
    if (doc.layers.length === 0) {
      if (activeLayerId !== null) setActiveLayerId(null);
      return;
    }
    if (!activeLayerId || !doc.layers.some((l) => l.id === activeLayerId)) {
      setActiveLayerId(doc.layers[doc.layers.length - 1].id);
    }
  }, [doc.layers, activeLayerId]);

  // Handle incoming launchRequest (e.g. CompareView "Скрестить пару" or Sidebar recipe restore)
  useEffect(() => {
    if (!launchRequest || launchRequest.nonce === lastLaunchNonceRef.current) return;
    lastLaunchNonceRef.current = launchRequest.nonce;
    const loaded = fusionDocFromHybridConfig(
      launchRequest.patch,
      sharedPool,
      projectTypography
    );
    docHistory.set(loaded);
    setActiveLayerId(loaded.layers[loaded.layers.length - 1]?.id ?? null);
    setStudioMode('manual');
    setInspectorTab('layers');
  }, [launchRequest, sharedPool, projectTypography, docHistory]);

  const activeLayer: FusionLayer | null = useMemo(
    () => doc.layers.find((l) => l.id === activeLayerId) ?? doc.layers[doc.layers.length - 1] ?? null,
    [doc.layers, activeLayerId]
  );

  // Sync live 720x720 sRGB preview canvas whenever document or metadata changes
  useEffect(() => {
    if (studioMode !== 'manual' || !stageCanvasRef.current) return;
    const seq = ++renderSeqRef.current;
    const canvas = stageCanvasRef.current;
    void renderFusionDocument(canvas, doc, coverSrcMap, metadata, PREVIEW_SIZE, {
      loadedImageCache: imageCacheRef.current,
    }).then(() => {
      if (seq !== renderSeqRef.current) return;
      try {
        setPreviewThumbUrl(canvas.toDataURL('image/jpeg', 0.78));
      } catch {
        // Ignore SecurityError if tainted
      }
    });
  }, [doc, coverSrcMap, metadata, studioMode]);

  // ── Layer mutations ────────────────────────────────────────────────────────

  const handleUpdateActiveLayer = useCallback(
    (patch: Partial<FusionLayer>) => {
      if (!activeLayer) return;
      docHistory.set((prev) => updateLayerInDoc(prev, activeLayer.id, patch));
    },
    [activeLayer, docHistory]
  );

  const handleAddImageLayer = (cover: CoverAsset) => {
    if (doc.layers.length >= MAX_FUSION_LAYERS) {
      onNotify(`Достигнут лимит: максимум ${MAX_FUSION_LAYERS} слоёв на холсте.`);
      return;
    }
    const isFirst = doc.layers.length === 0;
    const layer = createImageLayer(cover, {
      blendMode: isFirst ? 'source-over' : 'screen',
      opacity: isFirst ? 100 : 65,
    });
    docHistory.set((prev) => addLayerToDoc(prev, layer));
    setActiveLayerId(layer.id);
    onNotify(`Слой «${cover.name}» добавлен (${doc.layers.length + 1}/${MAX_FUSION_LAYERS}).`);
  };

  const handleAddTextureLayer = (textureId: FusionTextureId) => {
    if (doc.layers.length >= MAX_FUSION_LAYERS) {
      onNotify(`Достигнут лимит: максимум ${MAX_FUSION_LAYERS} слоёв.`);
      return;
    }
    const layer = createTextureLayer(textureId);
    docHistory.set((prev) => addLayerToDoc(prev, layer));
    setActiveLayerId(layer.id);
    onNotify(`Добавлена текстура «${layer.name}».`);
  };

  const handleRemoveLayer = (layerId: string) => {
    if (doc.layers.length <= 1) {
      onNotify('На холсте должен оставаться хотя бы 1 слой.');
      return;
    }
    docHistory.set((prev) => removeLayerFromDoc(prev, layerId));
  };

  const handleDuplicateLayer = (layerId: string) => {
    const res = duplicateLayerInDoc(doc, layerId);
    if (!res.duplicatedId) {
      onNotify(`Нельзя добавить больше ${MAX_FUSION_LAYERS} слоёв.`);
      return;
    }
    docHistory.set(res.doc);
    setActiveLayerId(res.duplicatedId);
  };

  const handleMoveLayer = (layerId: string, dir: 'up' | 'down') => {
    docHistory.set((prev) => moveLayerInDoc(prev, layerId, dir));
  };

  const handleApplyPreset = (presetId: FusionLayoutPresetId) => {
    const sourceCovers = covers.length >= 2 ? covers : sharedPool;
    if (sourceCovers.length === 0) return;
    const next = applyFusionLayoutPreset(presetId, sourceCovers, doc.typography);
    docHistory.set(next);
    setActiveLayerId(next.layers[next.layers.length - 1]?.id ?? null);
    setTool('move');
  };

  const handleTransferAiRefsToManual = (refs: AiFusionReferenceWeight[]) => {
    const normalized = normalizeAiFusionWeights(refs);
    const layers: FusionLayer[] = [];
    normalized.forEach((item, idx) => {
      const cov = coverMap.get(item.coverId);
      if (!cov) return;
      const blend: FusionBlendMode =
        idx === 0
          ? 'source-over'
          : item.role === 'color-light'
          ? 'soft-light'
          : item.role === 'style-texture'
          ? 'overlay'
          : item.role === 'atmosphere'
          ? 'screen'
          : 'source-over';
      layers.push(
        createImageLayer(cov, {
          blendMode: blend,
          opacity: idx === 0 ? 100 : clampNumber(Math.round(item.percent * 1.4), 20, 90),
          maskPreset:
            idx > 0 && item.role === 'subject' ? 'radial-in' : 'none',
          maskPosition: 48,
          maskFeather: 32,
        })
      );
    });
    if (layers.length === 0) return;
    docHistory.set((prev) => ({ ...prev, layers }));
    setActiveLayerId(layers[layers.length - 1].id);
    setStudioMode('manual');
    setInspectorTab('layers');
    onNotify(
      `Перенесено слоёв в Manual Fusion (локальный Canvas): ${layers.length}. Это ручная композиция, а не AI Fusion.`
    );
  };

  // ── Direct canvas interactions: Move drag & Soft Mask Brush painting ───────

  const stampBrushSegment = (
    maskCanvas: HTMLCanvasElement,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    mode: 'brush-hide' | 'brush-reveal'
  ) => {
    const ctx = maskCanvas.getContext('2d');
    if (!ctx) return;
    const radius = Math.max(4, (brushSize / PREVIEW_SIZE) * MASK_CANVAS_SIZE * 0.5);
    const soft = clampNumber(brushSoftness, 0, 100) / 100;
    const innerR = radius * (1 - soft * 0.85);
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / Math.max(2, radius * 0.25)));

    ctx.save();
    ctx.globalCompositeOperation =
      mode === 'brush-hide' ? 'destination-out' : 'source-over';
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      const x = x0 + (x1 - x0) * f;
      const y = y0 + (y1 - y0) * f;
      const g = ctx.createRadialGradient(x, y, innerR, x, y, radius);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  const handleStagePointerDown = async (
    e: ReactPointerEvent<HTMLCanvasElement>
  ) => {
    if (!activeLayer || activeLayer.locked || !stageCanvasRef.current) return;
    const canvas = stageCanvasRef.current;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    canvas.setPointerCapture(e.pointerId);

    if (tool === 'move') {
      dragStateRef.current = {
        active: true,
        mode: 'move',
        layerId: activeLayer.id,
        startClientX: e.clientX,
        startClientY: e.clientY,
        startOffsetX: activeLayer.offsetX,
        startOffsetY: activeLayer.offsetY,
        lastMaskX: 0,
        lastMaskY: 0,
        didMutate: false,
      };
      return;
    }

    // Prepare or hydrate 512x512 alpha mask canvas for brush painting
    const maskC = createSolidWhiteMaskCanvas();
    if (activeLayer.brushMaskDataUrl) {
      try {
        const img = await loadImage(activeLayer.brushMaskDataUrl);
        const mCtx = maskC.getContext('2d');
        if (mCtx) {
          mCtx.clearRect(0, 0, MASK_CANVAS_SIZE, MASK_CANVAS_SIZE);
          mCtx.drawImage(img, 0, 0, MASK_CANVAS_SIZE, MASK_CANVAS_SIZE);
        }
      } catch {
        // Start from opaque white mask
      }
    }
    activeMaskCanvasRef.current = maskC;
    const mx = ((e.clientX - rect.left) / rect.width) * MASK_CANVAS_SIZE;
    const my = ((e.clientY - rect.top) / rect.height) * MASK_CANVAS_SIZE;
    stampBrushSegment(maskC, mx, my, mx, my, tool);
    const dataUrl = maskC.toDataURL('image/png');
    docHistory.replaceSilent((prev) =>
      updateLayerInDoc(prev, activeLayer.id, { brushMaskDataUrl: dataUrl })
    );

    dragStateRef.current = {
      active: true,
      mode: tool,
      layerId: activeLayer.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startOffsetX: activeLayer.offsetX,
      startOffsetY: activeLayer.offsetY,
      lastMaskX: mx,
      lastMaskY: my,
      didMutate: true,
    };
  };

  const handleStagePointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const st = dragStateRef.current;
    if (!st || !st.active || !stageCanvasRef.current) return;
    const rect = stageCanvasRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    if (st.mode === 'move') {
      const dxPct = ((e.clientX - st.startClientX) / rect.width) * 100;
      const dyPct = ((e.clientY - st.startClientY) / rect.height) * 100;
      const nx = Math.round(clampNumber(st.startOffsetX + dxPct, -100, 100));
      const ny = Math.round(clampNumber(st.startOffsetY + dyPct, -100, 100));
      st.didMutate = true;
      docHistory.replaceSilent((prev) =>
        updateLayerInDoc(prev, st.layerId, { offsetX: nx, offsetY: ny })
      );
      return;
    }

    const maskC = activeMaskCanvasRef.current;
    if (!maskC) return;
    const mx = ((e.clientX - rect.left) / rect.width) * MASK_CANVAS_SIZE;
    const my = ((e.clientY - rect.top) / rect.height) * MASK_CANVAS_SIZE;
    stampBrushSegment(maskC, st.lastMaskX, st.lastMaskY, mx, my, st.mode);
    st.lastMaskX = mx;
    st.lastMaskY = my;
    st.didMutate = true;
    const dataUrl = maskC.toDataURL('image/png');
    docHistory.replaceSilent((prev) =>
      updateLayerInDoc(prev, st.layerId, { brushMaskDataUrl: dataUrl })
    );
  };

  const handleStagePointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const st = dragStateRef.current;
    if (!st) return;
    if (stageCanvasRef.current?.hasPointerCapture(e.pointerId)) {
      stageCanvasRef.current.releasePointerCapture(e.pointerId);
    }
    if (st.didMutate) {
      if (st.mode === 'move') {
        const current = doc.layers.find((l) => l.id === st.layerId);
        if (current) {
          docHistory.set((prev) =>
            updateLayerInDoc(prev, st.layerId, {
              offsetX: current.offsetX,
              offsetY: current.offsetY,
            })
          );
        }
      } else if (activeMaskCanvasRef.current) {
        const finalUrl = activeMaskCanvasRef.current.toDataURL('image/png');
        activeMaskCanvasRef.current.width = 0;
        activeMaskCanvasRef.current.height = 0;
        activeMaskCanvasRef.current = null;
        docHistory.set((prev) =>
          updateLayerInDoc(prev, st.layerId, { brushMaskDataUrl: finalUrl })
        );
      }
    }
    dragStateRef.current = null;
  };

  const handleInvertBrushMask = async () => {
    if (!activeLayer?.brushMaskDataUrl) return;
    try {
      const inverted = await invertMaskDataUrl(activeLayer.brushMaskDataUrl);
      handleUpdateActiveLayer({ brushMaskDataUrl: inverted });
      onNotify('Кисть-маска инвертирована.');
    } catch {
      onNotify('Не удалось инвертировать маску.');
    }
  };

  const handleClearBrushMask = () => {
    if (!activeLayer) return;
    handleUpdateActiveLayer({ brushMaskDataUrl: null });
    onNotify('Кисть-маска слоя очищена.');
  };

  // ── Save & Export 3000x3000 ────────────────────────────────────────────────

  const handleSaveManualToProject = async () => {
    if (doc.layers.length === 0) return;
    setIsSaving(true);
    const out = document.createElement('canvas');
    try {
      await renderFusionDocument(out, doc, coverSrcMap, metadata, saveSize, {
        loadedImageCache: imageCacheRef.current,
      });
      const dataUrl =
        exportFormat === 'png'
          ? out.toDataURL('image/png')
          : out.toDataURL('image/jpeg', 0.94);

      const usedCoverIds = Array.from(
        new Set(
          doc.layers
            .filter((l) => l.visible && l.kind === 'image' && l.coverId)
            .map((l) => l.coverId!)
        )
      );
      const nativeDims = usedCoverIds
        .map((id) => coverMap.get(id)?.metrics?.width ?? coverMap.get(id)?.sourceSize)
        .filter((n): n is number => typeof n === 'number' && n > 0);
      const sourceSize =
        nativeDims.length > 0 ? Math.min(...nativeDims) : saveSize;

      const lines = buildCompliantCoverLines(metadata);
      const hasText =
        doc.applyTypography && doc.typography.typographyPlacement !== 'none';
      const coverText = hasText
        ? [
            doc.typography.includeArtist ? lines.artistLine : '',
            doc.typography.includeTitle ? lines.titleLine : '',
          ]
            .filter(Boolean)
            .join(' — ')
        : '';

      const layerSummary = doc.layers
        .filter((l) => l.visible)
        .map((l) => `${l.name} (${l.blendMode}, ${l.opacity}%)`)
        .join(' + ');

      const compatCfg = fusionDocumentToCompatHybridConfig(doc);
      const ext = exportFormat === 'png' ? 'png' : 'jpg';
      const name = `fusion_${doc.layers.length}L_${saveSize}.${ext}`;
      const createdId = await onSaveHybrid({
        name,
        dataUrl,
        prompt: `Manual Fusion (${doc.layers.length} сл.): ${layerSummary}`,
        coverText,
        textFree: !hasText,
        letterSpacingPx: 0,
        sourceSize,
        parentIds: usedCoverIds,
        generationMode: 'hybrid',
        hybridConfig: compatCfg,
        hybridSnapshot: compatCfg,
      });
      if (typeof createdId === 'string') {
        setLastSavedIds((prev) => [createdId, ...prev].slice(0, 6));
      }
      onNotify(
        `Композиция «${name}» (${saveSize}×${saveSize} sRGB) сохранена в проект.`
      );
    } catch {
      onNotify('Не удалось сохранить многослойную композицию.');
    } finally {
      out.width = 0;
      out.height = 0;
      setIsSaving(false);
    }
  };

  const handleExportMaster3000 = async () => {
    if (doc.layers.length === 0) return;
    setIsExporting(true);
    const out = document.createElement('canvas');
    try {
      await renderFusionDocument(out, doc, coverSrcMap, metadata, 3000, {
        loadedImageCache: imageCacheRef.current,
      });
      const baseName =
        [metadata.mainArtists.split(',')[0], metadata.releaseTitle, 'fusion']
          .filter(Boolean)
          .join('_') || 'sleeve_fusion';
      const res =
        exportFormat === 'png'
          ? await downloadCanvasAsPng(out, baseName)
          : await downloadCanvasAsJpg(out, baseName, 0.94);
      onNotify(
        `Скачан мастер Fusion ${res.width}×${res.height} sRGB ${exportFormat.toUpperCase()} (${formatBytes(res.sizeBytes)}).`
      );
    } catch {
      onNotify('Ошибка при экспорте 3000×3000.');
    } finally {
      out.width = 0;
      out.height = 0;
      setIsExporting(false);
    }
  };

  const handleCompareLatest = () => {
    if (!onSendToCompare) return;
    const usedIds = doc.layers
      .filter((l) => l.kind === 'image' && l.coverId)
      .map((l) => l.coverId!);
    const list = Array.from(new Set([...lastSavedIds, ...usedIds])).slice(0, 4);
    if (list.length >= 2) {
      onSendToCompare(list);
    }
  };

  const pickerCovers = pickerScope === 'project' ? covers : sharedPool;
  const visibleLayersDesc = useMemo(
    () => [...doc.layers].reverse(),
    [doc.layers]
  );

  // Empty state if literally zero covers across project AND entire library
  if (sharedPool.length === 0) {
    return (
      <div className="max-w-[1160px] mx-auto py-14">
        <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-10 text-center space-y-4">
          <h1 className="text-[22px] font-bold text-[#0F1419]">Fusion Studio</h1>
          <p className="text-[13px] text-[#536471] max-w-md mx-auto">
            Загрузите минимум 2 изображения (или создайте концепции в «Генераторе»), чтобы объединять от 2 до 10 слоёв, запускать AI Fusion и строить серии переходов Morph.
          </p>
          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-2 h-10 px-5 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md cursor-pointer"
          >
            <Upload className="w-4 h-4" aria-hidden="true" />
            <span>Загрузить изображения</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div ref={rootRef} className="max-w-[1160px] mx-auto space-y-5">
      {/* Header row with inline 3-mode switcher & Undo/Redo */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Fusion Studio
          </h1>
          <p className="text-[13px] text-[#536471] mt-0.5">
            Многослойный композитор (2–10 слоёв с масками и кистями), реальный AI Fusion и Morph Studio.
          </p>
        </div>

        <div className="flex flex-wrap xl:flex-nowrap items-center gap-2 self-start md:self-end shrink-0">
          <div
            role="group"
            aria-label="Режим Fusion Studio"
            className="inline-flex items-center gap-1 p-1 bg-[#FFFFFF] border border-[#DFE3E8] rounded-md"
          >
            {(
              [
                { id: 'manual', label: 'Manual Fusion', icon: Layers },
                { id: 'ai-fusion', label: 'AI Fusion', icon: Sparkles },
                { id: 'morph', label: 'Morph Studio', icon: GitCompare },
              ] as const
            ).map((m) => {
              const Icon = m.icon;
              const active = studioMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`fusion-mode-${m.id}`}
                  aria-pressed={active}
                  onClick={() => setStudioMode(m.id)}
                  className={`inline-flex items-center gap-1.5 h-7 px-2.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                    active
                      ? m.id === 'ai-fusion'
                        ? 'bg-[#1D4ED8] text-white'
                        : 'bg-[#0F1419] text-white'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{m.label}</span>
                </button>
              );
            })}
          </div>

          {studioMode === 'manual' && (
            <div className="inline-flex items-center bg-[#FFFFFF] border border-[#DFE3E8] rounded-md overflow-hidden">
              <button
                type="button"
                data-testid="hybrid-undo-btn"
                onClick={docHistory.undo}
                disabled={!docHistory.canUndo}
                title="Отменить (Ctrl+Z)"
                aria-label="Отменить действие"
                className="w-9 h-9 inline-flex items-center justify-center text-[#536471] hover:text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer border-r border-[#DFE3E8]"
              >
                <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
              <button
                type="button"
                data-testid="hybrid-redo-btn"
                onClick={docHistory.redo}
                disabled={!docHistory.canRedo}
                title="Повторить (Ctrl+Shift+Z)"
                aria-label="Повторить действие"
                className="w-9 h-9 inline-flex items-center justify-center text-[#536471] hover:text-[#0F1419] hover:bg-[#F5F6F8] disabled:opacity-35 cursor-pointer"
              >
                <Redo2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Mode 2: AI Fusion */}
      {studioMode === 'ai-fusion' && (
        <AiFusionPanel
          projectCovers={covers}
          allCovers={sharedPool}
          metadata={metadata}
          aiConfigured={aiConfigured}
          onSaveResult={onSaveHybrid}
          onSendToCompare={onSendToCompare}
          onTransferToManual={handleTransferAiRefsToManual}
          onNotify={onNotify}
        />
      )}

      {/* Mode 3: Morph Studio */}
      {studioMode === 'morph' && (
        <MorphStudioPanel
          covers={covers}
          allCovers={sharedPool}
          aiConfigured={aiConfigured}
          onSaveFrame={onSaveHybrid}
          onSendToCompare={onSendToCompare}
          onNotify={onNotify}
        />
      )}

      {/* Mode 1: Manual Fusion (2–10 layer compositor) */}
      {studioMode === 'manual' && (
        <>
          {/* Quick Layout Presets strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-medium text-[#536471] mr-1 whitespace-nowrap">
                Быстрая схема:
              </span>
              {FUSION_LAYOUT_PRESETS.map((preset) => {
                const enabled =
                  (covers.length >= 2 ? covers.length : sharedPool.length) >=
                  Math.min(preset.minCovers, 2);
                return (
                  <button
                    key={preset.id}
                    type="button"
                    data-testid={`fusion-preset-${preset.id}`}
                    disabled={!enabled}
                    onClick={() => handleApplyPreset(preset.id)}
                    className="h-7 px-2.5 text-[11px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded whitespace-nowrap cursor-pointer disabled:opacity-40"
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              onClick={() => {
                const fresh = createInitialFusionDocument(
                  covers.length > 0 ? covers : sharedPool,
                  projectTypography
                );
                docHistory.set(fresh);
                setActiveLayerId(fresh.layers[fresh.layers.length - 1]?.id ?? null);
                setTool('move');
              }}
              className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-[#536471] hover:text-[#0F1419] cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3 h-3" aria-hidden="true" />
              <span>Сбросить</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_396px] gap-5 items-start">
            {/* Left: Interactive Canvas Stage */}
            <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 space-y-3.5 min-w-0">
              {/* Tool strip */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div
                  role="group"
                  aria-label="Инструмент холста"
                  className="inline-flex items-center gap-1 p-0.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md"
                >
                  {(
                    [
                      { id: 'move', label: 'Сдвиг', icon: Move },
                      { id: 'brush-hide', label: 'Стереть маской', icon: Eraser },
                      { id: 'brush-reveal', label: 'Вернуть', icon: Paintbrush },
                    ] as const
                  ).map((t) => {
                    const Icon = t.icon;
                    const active = tool === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        data-testid={`fusion-tool-${t.id}`}
                        aria-pressed={active}
                        onClick={() => setTool(t.id)}
                        className={`inline-flex items-center gap-1.5 h-7 px-2.5 text-[11px] font-medium rounded whitespace-nowrap cursor-pointer ${
                          active
                            ? 'bg-[#0F1419] text-white'
                            : 'text-[#536471] hover:text-[#0F1419]'
                        }`}
                      >
                        <Icon className="w-3 h-3" aria-hidden="true" />
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-[11px] text-[#536471] truncate max-w-[160px]">
                    {activeLayer ? `Слой: ${activeLayer.name}` : 'Нет слоя'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowSafeGrid((v) => !v)}
                    aria-pressed={showSafeGrid}
                    className={`inline-flex items-center gap-1 h-7 px-2 text-[11px] font-medium rounded border whitespace-nowrap cursor-pointer ${
                      showSafeGrid
                        ? 'bg-[#0F1419] text-white border-[#0F1419]'
                        : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                    }`}
                  >
                    <Grid3X3 className="w-3 h-3" aria-hidden="true" />
                    <span>10%</span>
                  </button>
                </div>
              </div>

              {/* Brush controls when mask painting */}
              {tool !== 'move' && (
                <div className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-3 items-center px-3 py-2 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md">
                  <SliderRow
                    label="Размер кисти"
                    valueText={`${brushSize} px`}
                    min={12}
                    max={220}
                    value={brushSize}
                    onChange={setBrushSize}
                  />
                  <SliderRow
                    label="Мягкость края"
                    valueText={`${brushSoftness}%`}
                    min={0}
                    max={100}
                    value={brushSoftness}
                    onChange={setBrushSoftness}
                  />
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleInvertBrushMask()}
                      disabled={!activeLayer?.brushMaskDataUrl}
                      className="h-7 px-2 text-[11px] font-medium text-[#0F1419] bg-[#FFFFFF] border border-[#DFE3E8] rounded hover:bg-[#EFF1F4] disabled:opacity-40 whitespace-nowrap cursor-pointer"
                    >
                      Инверт.
                    </button>
                    <button
                      type="button"
                      onClick={handleClearBrushMask}
                      disabled={!activeLayer?.brushMaskDataUrl}
                      className="h-7 px-2 text-[11px] font-medium text-[#DC2626] bg-[#FFFFFF] border border-[#DFE3E8] rounded hover:bg-[#DC2626]/10 disabled:opacity-40 whitespace-nowrap cursor-pointer"
                    >
                      Очистить
                    </button>
                  </div>
                </div>
              )}

              {/* Square 1:1 Interactive Canvas */}
              <div className="relative aspect-square w-full max-w-[640px] mx-auto rounded-md overflow-hidden bg-[#0E1116] border border-[#DFE3E8] select-none touch-none">
                <canvas
                  ref={stageCanvasRef}
                  data-testid="fusion-canvas"
                  width={PREVIEW_SIZE}
                  height={PREVIEW_SIZE}
                  onPointerDown={(e) => void handleStagePointerDown(e)}
                  onPointerMove={handleStagePointerMove}
                  onPointerUp={handleStagePointerUp}
                  onPointerCancel={handleStagePointerUp}
                  className={`w-full h-full block ${
                    activeLayer?.locked
                      ? 'cursor-not-allowed'
                      : tool === 'move'
                      ? 'cursor-grab active:cursor-grabbing'
                      : 'cursor-crosshair'
                  }`}
                />
                {showSafeGrid && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0"
                  >
                    <div className="absolute inset-[10%] border border-dashed border-white/70" />
                    <div className="absolute inset-x-0 top-1/2 h-px bg-white/30" />
                    <div className="absolute inset-y-0 left-1/2 w-px bg-white/30" />
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#536471]">
                <span>
                  {activeLayer?.locked
                    ? 'Слой заблокирован — снимите замок, чтобы двигать или рисовать маску.'
                    : tool === 'move'
                    ? 'Тяните прямо по холсту, чтобы переместить активный слой.'
                    : tool === 'brush-hide'
                    ? 'Ведите по холсту, чтобы мягко скрыть участки активного слоя.'
                    : 'Ведите по холсту, чтобы вернуть скрытые участки активного слоя.'}
                </span>
                <span className="font-mono tabular-nums">
                  1:1 sRGB · {doc.layers.length}/{MAX_FUSION_LAYERS} сл.
                </span>
              </div>

              {/* Save / Export Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#DFE3E8]">
                <div className="flex items-center gap-1.5">
                  <div className="inline-flex border border-[#DFE3E8] rounded-md overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setExportFormat('jpg')}
                      className={`h-9 px-2.5 text-[11px] font-medium cursor-pointer ${
                        exportFormat === 'jpg'
                          ? 'bg-[#0F1419] text-white'
                          : 'bg-[#FFFFFF] text-[#536471]'
                      }`}
                    >
                      JPG
                    </button>
                    <button
                      type="button"
                      onClick={() => setExportFormat('png')}
                      className={`h-9 px-2.5 text-[11px] font-medium cursor-pointer ${
                        exportFormat === 'png'
                          ? 'bg-[#0F1419] text-white'
                          : 'bg-[#FFFFFF] text-[#536471]'
                      }`}
                    >
                      PNG
                    </button>
                  </div>

                  <select
                    aria-label="Разрешение сохранения в проект"
                    value={saveSize}
                    onChange={(e) =>
                      setSaveSize(Number(e.target.value) === 3000 ? 3000 : 1500)
                    }
                    className="h-9 px-2 text-[11px] font-mono tabular-nums bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419] cursor-pointer"
                  >
                    <option value={1500}>1500px</option>
                    <option value={3000}>3000px</option>
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {onSendToCompare && (
                    <button
                      type="button"
                      onClick={handleCompareLatest}
                      disabled={doc.layers.filter((l) => l.kind === 'image').length < 2 && lastSavedIds.length === 0}
                      className="inline-flex items-center gap-1.5 h-9 px-3 text-[12px] font-medium text-[#0F1419] bg-[#FFFFFF] hover:bg-[#F5F6F8] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-40"
                    >
                      <Scale className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Сравнить</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleExportMaster3000()}
                    disabled={isExporting || doc.layers.length === 0}
                    className="inline-flex items-center gap-1.5 h-9 px-3 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
                  >
                    {isExporting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>3000px</span>
                  </button>

                  <button
                    type="button"
                    data-testid="fusion-save-btn"
                    onClick={() => void handleSaveManualToProject()}
                    disabled={isSaving || doc.layers.length === 0}
                    className="inline-flex items-center gap-1.5 h-9 px-4 text-[12px] font-medium text-white bg-[#0F1419] hover:bg-[#1F2937] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
                  >
                    {isSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>Сохранить в проект</span>
                  </button>
                </div>
              </div>

              {previewThumbUrl && (
                <div className="pt-2 border-t border-[#DFE3E8]">
                  <StreamingPreview
                    src={previewThumbUrl}
                    alt={metadata.releaseTitle || 'Превью Fusion Studio'}
                    metadata={metadata}
                  />
                </div>
              )}
            </div>

            {/* Right: 3-Tab Multi-Layer Inspector */}
            <aside className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg overflow-hidden">
              <div
                role="tablist"
                aria-label="Инспектор Fusion Studio"
                className="grid grid-cols-3 border-b border-[#DFE3E8]"
              >
                {(
                  [
                    {
                      id: 'layers',
                      label: `Слои (${doc.layers.length}/${MAX_FUSION_LAYERS})`,
                    },
                    { id: 'layer', label: 'Свойства' },
                    { id: 'master', label: 'Мастер' },
                  ] as const
                ).map((t) => {
                  const active = inspectorTab === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      data-testid={`fusion-tab-${t.id}`}
                      aria-selected={active}
                      onClick={() => setInspectorTab(t.id)}
                      className={`relative py-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer tabular-nums ${
                        active
                          ? 'text-[#0F1419] bg-[#F5F6F8]/60'
                          : 'text-[#536471] hover:text-[#0F1419]'
                      }`}
                    >
                      {t.label}
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute inset-x-0 bottom-0 h-[2px] bg-[#0F1419]"
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {/* TAB 1: Layers Stack + Add Image + Add Texture */}
              {inspectorTab === 'layers' && (
                <div className="p-4 space-y-4">
                  <div className="flex items-center justify-between">
                    <span
                      data-testid="fusion-layer-count"
                      className="text-[12px] font-semibold text-[#0F1419] tabular-nums"
                    >
                      Стек слоёв · {doc.layers.length} из {MAX_FUSION_LAYERS}
                    </span>
                    <span className="text-[11px] text-[#536471]">
                      Сверху вниз
                    </span>
                  </div>

                  {/* Layer list (topmost rendered first) */}
                  <ul className="space-y-1.5">
                    {visibleLayersDesc.map((layer) => {
                      const realIdx = doc.layers.findIndex((l) => l.id === layer.id);
                      const isTop = realIdx === doc.layers.length - 1;
                      const isBottom = realIdx === 0;
                      const isActive = activeLayer?.id === layer.id;
                      const cov = layer.coverId
                        ? coverMap.get(layer.coverId)
                        : undefined;
                      const hasMask =
                        layer.maskPreset !== 'none' ||
                        Boolean(layer.brushMaskDataUrl);

                      return (
                        <li
                          key={layer.id}
                          data-testid="fusion-layer-row"
                          className={`flex items-center gap-1.5 p-1.5 rounded-md border ${
                            isActive
                              ? 'bg-[#F5F6F8] border-[#0F1419]'
                              : 'border-[#DFE3E8]/70 hover:bg-[#F5F6F8]/60'
                          } ${layer.visible ? '' : 'opacity-55'}`}
                        >
                          <button
                            type="button"
                            onClick={() => setActiveLayerId(layer.id)}
                            onDoubleClick={() => {
                              setActiveLayerId(layer.id);
                              setInspectorTab('layer');
                            }}
                            className="flex items-center gap-2 flex-1 min-w-0 text-left cursor-pointer"
                          >
                            <div className="w-9 h-9 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C] border border-[#DFE3E8]">
                              {layer.kind === 'texture' && layer.textureId ? (
                                <div
                                  className={`w-full h-full ${
                                    TEXTURE_SWATCH_CLASSES[layer.textureId]
                                  }`}
                                />
                              ) : cov ? (
                                <SafeImage
                                  src={cov.src}
                                  alt={layer.name}
                                  className="w-full h-full object-cover"
                                />
                              ) : null}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="text-[12px] font-medium text-[#0F1419] truncate">
                                {layer.name}
                              </div>
                              <div className="text-[10px] text-[#536471] font-mono tabular-nums truncate">
                                {layer.blendMode === 'source-over'
                                  ? 'normal'
                                  : layer.blendMode}{' '}
                                · {layer.opacity}%{hasMask ? ' · маска' : ''}
                              </div>
                            </div>
                          </button>

                          <div className="flex items-center shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setActiveLayerId(layer.id);
                                setInspectorTab('layer');
                              }}
                              title="Настроить слой"
                              aria-label={`Настроить слой ${layer.name}`}
                              className="p-1 text-[#536471] hover:text-[#1D4ED8] cursor-pointer"
                            >
                              <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                docHistory.set((prev) =>
                                  updateLayerInDoc(prev, layer.id, {
                                    visible: !layer.visible,
                                  })
                                )
                              }
                              title={layer.visible ? 'Скрыть слой' : 'Показать слой'}
                              aria-label={
                                layer.visible
                                  ? `Скрыть ${layer.name}`
                                  : `Показать ${layer.name}`
                              }
                              className="p-1 text-[#536471] hover:text-[#0F1419] cursor-pointer"
                            >
                              {layer.visible ? (
                                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                              ) : (
                                <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveLayer(layer.id, 'up')}
                              disabled={isTop}
                              title="Поднять выше"
                              aria-label={`Поднять слой ${layer.name}`}
                              className="p-0.5 text-[#536471] hover:text-[#0F1419] disabled:opacity-25 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveLayer(layer.id, 'down')}
                              disabled={isBottom}
                              title="Опустить ниже"
                              aria-label={`Опустить слой ${layer.name}`}
                              className="p-0.5 text-[#536471] hover:text-[#0F1419] disabled:opacity-25 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDuplicateLayer(layer.id)}
                              disabled={doc.layers.length >= MAX_FUSION_LAYERS}
                              title="Дублировать слой"
                              aria-label={`Дублировать ${layer.name}`}
                              className="p-1 text-[#536471] hover:text-[#0F1419] disabled:opacity-25 cursor-pointer"
                            >
                              <Copy className="w-3 h-3" aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveLayer(layer.id)}
                              disabled={doc.layers.length <= 1}
                              title="Удалить слой"
                              aria-label={`Удалить слой ${layer.name}`}
                              className="p-1 text-[#536471] hover:text-[#DC2626] disabled:opacity-25 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  {/* Quick inline opacity & blend for selected layer */}
                  {activeLayer && (
                    <div className="pt-3 border-t border-[#DFE3E8] space-y-2.5">
                      <div className="grid grid-cols-[1fr_auto] gap-2 items-center">
                        <select
                          aria-label="Режим наложения активного слоя"
                          value={activeLayer.blendMode}
                          onChange={(e) =>
                            handleUpdateActiveLayer({
                              blendMode: e.target.value as FusionBlendMode,
                            })
                          }
                          className="h-8 px-2 text-[12px] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419] cursor-pointer"
                        >
                          {FUSION_BLEND_MODES.map((bm) => (
                            <option key={bm.id} value={bm.id}>
                              {bm.label}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateActiveLayer({ locked: !activeLayer.locked })
                          }
                          title={
                            activeLayer.locked
                              ? 'Разблокировать слой'
                              : 'Заблокировать слой'
                          }
                          className={`h-8 w-8 inline-flex items-center justify-center rounded-md border cursor-pointer ${
                            activeLayer.locked
                              ? 'bg-[#0F1419] text-white border-[#0F1419]'
                              : 'bg-[#F5F6F8] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                          }`}
                        >
                          {activeLayer.locked ? (
                            <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                          ) : (
                            <Unlock className="w-3.5 h-3.5" aria-hidden="true" />
                          )}
                        </button>
                      </div>
                      <SliderRow
                        label="Прозрачность слоя"
                        valueText={`${activeLayer.opacity}%`}
                        min={0}
                        max={100}
                        value={activeLayer.opacity}
                        onChange={(v) => handleUpdateActiveLayer({ opacity: v })}
                        testId="fusion-layer-opacity"
                      />
                    </div>
                  )}

                  {/* Add Image Layer Picker */}
                  <div className="pt-3 border-t border-[#DFE3E8] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] font-semibold text-[#0F1419]">
                        Добавить изображение
                      </span>
                      <div className="inline-flex p-0.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded">
                        <button
                          type="button"
                          onClick={() => setPickerScope('project')}
                          className={`h-5 px-2 text-[10px] font-medium rounded cursor-pointer ${
                            pickerScope === 'project'
                              ? 'bg-[#0F1419] text-white'
                              : 'text-[#536471]'
                          }`}
                        >
                          Проект ({covers.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => setPickerScope('all')}
                          className={`h-5 px-2 text-[10px] font-medium rounded cursor-pointer ${
                            pickerScope === 'all'
                              ? 'bg-[#0F1419] text-white'
                              : 'text-[#536471]'
                          }`}
                        >
                          Все ({sharedPool.length})
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-4 gap-1.5 max-h-[176px] overflow-y-auto pr-0.5">
                      {pickerCovers.map((cov) => (
                        <button
                          key={cov.id}
                          type="button"
                          data-testid={`fusion-add-image-${cov.id}`}
                          disabled={doc.layers.length >= MAX_FUSION_LAYERS}
                          onClick={() => handleAddImageLayer(cov)}
                          title={`Добавить «${cov.name}» как новый слой`}
                          className="group relative aspect-square rounded overflow-hidden border border-[#DFE3E8] hover:border-[#1D4ED8] bg-[#14171C] cursor-pointer disabled:opacity-35"
                        >
                          <SafeImage
                            src={cov.src}
                            alt={cov.name}
                            className="w-full h-full object-cover"
                          />
                          <span className="absolute inset-0 bg-[#0F1419]/0 group-hover:bg-[#0F1419]/40 flex items-center justify-center transition-colors">
                            <Plus
                              className="w-4 h-4 text-white opacity-0 group-hover:opacity-100"
                              aria-hidden="true"
                            />
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Add Procedural Texture Layer */}
                  <div className="pt-3 border-t border-[#DFE3E8] space-y-2">
                    <span className="block text-[12px] font-semibold text-[#0F1419]">
                      Добавить текстурный слой
                    </span>
                    <div className="grid grid-cols-2 gap-1.5">
                      {FUSION_TEXTURE_PRESETS.map((tex) => (
                        <button
                          key={tex.id}
                          type="button"
                          data-testid={`fusion-add-tex-${tex.id}`}
                          disabled={doc.layers.length >= MAX_FUSION_LAYERS}
                          onClick={() => handleAddTextureLayer(tex.id)}
                          title={tex.hint}
                          className="flex items-center gap-2 h-8 px-2 text-left text-[11px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded cursor-pointer disabled:opacity-35"
                        >
                          <span
                            className={`w-3.5 h-3.5 rounded-sm shrink-0 ${
                              TEXTURE_SWATCH_CLASSES[tex.id]
                            }`}
                          />
                          <span className="truncate">{tex.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* TAB 2: Detailed Active Layer Properties */}
              {inspectorTab === 'layer' && activeLayer && (
                <div className="p-4 space-y-4 max-h-[980px] overflow-y-auto">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#DFE3E8]">
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[#0F1419] truncate">
                        {activeLayer.name}
                      </div>
                      <div className="text-[11px] text-[#536471]">
                        {activeLayer.kind === 'texture'
                          ? 'Процедурная текстура'
                          : 'Растровый слой'}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleUpdateActiveLayer({
                          offsetX: 0,
                          offsetY: 0,
                          scale: 100,
                          rotate: 0,
                          flipH: false,
                          flipV: false,
                          cropTop: 0,
                          cropRight: 0,
                          cropBottom: 0,
                          cropLeft: 0,
                          blur: 0,
                          brightness: 100,
                          contrast: 100,
                          saturation: 100,
                          hue: 0,
                          warmth: 0,
                        })
                      }
                      className="text-[11px] text-[#536471] hover:text-[#0F1419] whitespace-nowrap cursor-pointer"
                    >
                      Сбросить слой
                    </button>
                  </div>

                  {/* Blend & Opacity */}
                  <div className="space-y-2.5">
                    <div>
                      <label className="block text-[11px] font-medium text-[#536471] mb-1">
                        Режим наложения
                      </label>
                      <select
                        value={activeLayer.blendMode}
                        onChange={(e) =>
                          handleUpdateActiveLayer({
                            blendMode: e.target.value as FusionBlendMode,
                          })
                        }
                        className="w-full h-8 px-2 text-[12px] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419] cursor-pointer"
                      >
                        {FUSION_BLEND_MODES.map((bm) => (
                          <option key={bm.id} value={bm.id}>
                            {bm.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <SliderRow
                      label="Прозрачность"
                      valueText={`${activeLayer.opacity}%`}
                      min={0}
                      max={100}
                      value={activeLayer.opacity}
                      onChange={(v) => handleUpdateActiveLayer({ opacity: v })}
                    />
                  </div>

                  {/* Transform */}
                  <div className="pt-3 border-t border-[#DFE3E8] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[#0F1419]">
                        Трансформация
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateActiveLayer({ flipH: !activeLayer.flipH })
                          }
                          title="Отразить по горизонтали"
                          className={`h-7 w-7 inline-flex items-center justify-center rounded border cursor-pointer ${
                            activeLayer.flipH
                              ? 'bg-[#0F1419] text-white border-[#0F1419]'
                              : 'bg-[#F5F6F8] text-[#536471] border-[#DFE3E8]'
                          }`}
                        >
                          <FlipHorizontal2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleUpdateActiveLayer({ flipV: !activeLayer.flipV })
                          }
                          title="Отразить по вертикали"
                          className={`h-7 w-7 inline-flex items-center justify-center rounded border cursor-pointer ${
                            activeLayer.flipV
                              ? 'bg-[#0F1419] text-white border-[#0F1419]'
                              : 'bg-[#F5F6F8] text-[#536471] border-[#DFE3E8]'
                          }`}
                        >
                          <FlipVertical2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <SliderRow
                      label="Масштаб"
                      valueText={`${activeLayer.scale}%`}
                      min={20}
                      max={300}
                      value={activeLayer.scale}
                      onChange={(v) => handleUpdateActiveLayer({ scale: v })}
                    />
                    <div className="grid grid-cols-2 gap-3">
                      <SliderRow
                        label="Сдвиг X"
                        valueText={`${activeLayer.offsetX}%`}
                        min={-100}
                        max={100}
                        value={activeLayer.offsetX}
                        onChange={(v) => handleUpdateActiveLayer({ offsetX: v })}
                      />
                      <SliderRow
                        label="Сдвиг Y"
                        valueText={`${activeLayer.offsetY}%`}
                        min={-100}
                        max={100}
                        value={activeLayer.offsetY}
                        onChange={(v) => handleUpdateActiveLayer({ offsetY: v })}
                      />
                    </div>
                    <SliderRow
                      label="Поворот"
                      valueText={`${activeLayer.rotate}°`}
                      min={-180}
                      max={180}
                      value={activeLayer.rotate}
                      onChange={(v) => handleUpdateActiveLayer({ rotate: v })}
                    />
                  </div>

                  {/* Mask preset + brush mask status */}
                  <div className="pt-3 border-t border-[#DFE3E8] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[12px] font-semibold text-[#0F1419]">
                        Маска слоя
                      </span>
                      <button
                        type="button"
                        onClick={() => setTool('brush-hide')}
                        className="text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        Рисовать кистью
                      </button>
                    </div>
                    <select
                      data-testid="fusion-mask-preset-select"
                      value={activeLayer.maskPreset}
                      onChange={(e) =>
                        handleUpdateActiveLayer({
                          maskPreset: e.target.value as FusionMaskPreset,
                        })
                      }
                      className="w-full h-8 px-2 text-[12px] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419] cursor-pointer"
                    >
                      {FUSION_MASK_PRESETS.map((mp) => (
                        <option key={mp.id} value={mp.id}>
                          {mp.label}
                        </option>
                      ))}
                    </select>
                    {activeLayer.maskPreset !== 'none' && (
                      <>
                        <SliderRow
                          label="Граница маски"
                          valueText={`${activeLayer.maskPosition}%`}
                          min={10}
                          max={90}
                          value={activeLayer.maskPosition}
                          onChange={(v) =>
                            handleUpdateActiveLayer({ maskPosition: v })
                          }
                        />
                        <SliderRow
                          label="Растушёвка"
                          valueText={`${activeLayer.maskFeather}%`}
                          min={0}
                          max={100}
                          value={activeLayer.maskFeather}
                          onChange={(v) =>
                            handleUpdateActiveLayer({ maskFeather: v })
                          }
                        />
                        {activeLayer.maskPreset === 'diagonal' && (
                          <SliderRow
                            label="Угол диагонали"
                            valueText={`${activeLayer.maskAngle}°`}
                            min={-180}
                            max={180}
                            value={activeLayer.maskAngle}
                            onChange={(v) =>
                              handleUpdateActiveLayer({ maskAngle: v })
                            }
                          />
                        )}
                        <label className="inline-flex items-center gap-2 text-[12px] text-[#0F1419] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={activeLayer.maskInvert}
                            onChange={(e) =>
                              handleUpdateActiveLayer({
                                maskInvert: e.target.checked,
                              })
                            }
                            className="accent-[#1D4ED8]"
                          />
                          <span>Инвертировать пресет-маску</span>
                        </label>
                      </>
                    )}
                    {activeLayer.brushMaskDataUrl && (
                      <div className="flex items-center justify-between gap-2 text-[11px] text-[#536471] pt-1">
                        <span>Активна ручная кисть-маска</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleInvertBrushMask()}
                            className="text-[#1D4ED8] hover:underline cursor-pointer"
                          >
                            Инверт.
                          </button>
                          <button
                            type="button"
                            onClick={handleClearBrushMask}
                            className="text-[#DC2626] hover:underline cursor-pointer"
                          >
                            Очистить
                          </button>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Layer Crop */}
                  <div className="pt-3 border-t border-[#DFE3E8] space-y-2.5">
                    <span className="block text-[12px] font-semibold text-[#0F1419]">
                      Обрезка краёв слоя (Crop)
                    </span>
                    <div className="grid grid-cols-2 gap-3">
                      <SliderRow
                        label="Сверху"
                        valueText={`${activeLayer.cropTop}%`}
                        min={0}
                        max={45}
                        value={activeLayer.cropTop}
                        onChange={(v) => handleUpdateActiveLayer({ cropTop: v })}
                      />
                      <SliderRow
                        label="Снизу"
                        valueText={`${activeLayer.cropBottom}%`}
                        min={0}
                        max={45}
                        value={activeLayer.cropBottom}
                        onChange={(v) => handleUpdateActiveLayer({ cropBottom: v })}
                      />
                      <SliderRow
                        label="Слева"
                        valueText={`${activeLayer.cropLeft}%`}
                        min={0}
                        max={45}
                        value={activeLayer.cropLeft}
                        onChange={(v) => handleUpdateActiveLayer({ cropLeft: v })}
                      />
                      <SliderRow
                        label="Справа"
                        valueText={`${activeLayer.cropRight}%`}
                        min={0}
                        max={45}
                        value={activeLayer.cropRight}
                        onChange={(v) => handleUpdateActiveLayer({ cropRight: v })}
                      />
                    </div>
                  </div>

                  {/* Blur & Color Correction */}
                  <div className="pt-3 border-t border-[#DFE3E8] space-y-2.5">
                    <span className="block text-[12px] font-semibold text-[#0F1419]">
                      Размытие и цветокоррекция
                    </span>
                    <SliderRow
                      label="Размытие (Blur)"
                      valueText={`${activeLayer.blur} px`}
                      min={0}
                      max={24}
                      value={activeLayer.blur}
                      onChange={(v) => handleUpdateActiveLayer({ blur: v })}
                    />
                    <SliderRow
                      label="Яркость"
                      valueText={`${activeLayer.brightness}%`}
                      min={40}
                      max={180}
                      value={activeLayer.brightness}
                      onChange={(v) => handleUpdateActiveLayer({ brightness: v })}
                    />
                    <SliderRow
                      label="Контраст"
                      valueText={`${activeLayer.contrast}%`}
                      min={40}
                      max={180}
                      value={activeLayer.contrast}
                      onChange={(v) => handleUpdateActiveLayer({ contrast: v })}
                    />
                    <SliderRow
                      label="Насыщенность"
                      valueText={`${activeLayer.saturation}%`}
                      min={0}
                      max={200}
                      value={activeLayer.saturation}
                      onChange={(v) => handleUpdateActiveLayer({ saturation: v })}
                    />
                    <SliderRow
                      label="Оттенок (Hue)"
                      valueText={`${activeLayer.hue}°`}
                      min={-180}
                      max={180}
                      value={activeLayer.hue}
                      onChange={(v) => handleUpdateActiveLayer({ hue: v })}
                    />
                    <SliderRow
                      label="Температура"
                      valueText={`${activeLayer.warmth > 0 ? '+' : ''}${activeLayer.warmth}`}
                      min={-50}
                      max={50}
                      value={activeLayer.warmth}
                      onChange={(v) => handleUpdateActiveLayer({ warmth: v })}
                    />
                  </div>
                </div>
              )}

              {/* TAB 3: Master Grade, Typography & Saved Hybrid Recipes */}
              {inspectorTab === 'master' && (
                <div className="p-4 space-y-4 max-h-[980px] overflow-y-auto">
                  <div className="space-y-3">
                    <span className="block text-[12px] font-semibold text-[#0F1419]">
                      Финальная обработка холста
                    </span>
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-[#536471]">Цвет подложки (без alpha)</span>
                      <label className="inline-flex items-center gap-2 font-mono text-[11px] text-[#0F1419] cursor-pointer">
                        <input
                          type="color"
                          value={doc.backgroundColor}
                          onChange={(e) =>
                            docHistory.set((prev) => ({
                              ...prev,
                              backgroundColor: e.target.value,
                            }))
                          }
                          className="w-6 h-6 rounded border border-[#DFE3E8] cursor-pointer"
                        />
                        {doc.backgroundColor.toUpperCase()}
                      </label>
                    </div>
                    <SliderRow
                      label="Общий контраст"
                      valueText={`${doc.masterContrast}%`}
                      min={75}
                      max={140}
                      value={doc.masterContrast}
                      onChange={(v) =>
                        docHistory.set((prev) => ({ ...prev, masterContrast: v }))
                      }
                    />
                    <SliderRow
                      label="Общая насыщенность"
                      valueText={`${doc.masterSaturation}%`}
                      min={60}
                      max={150}
                      value={doc.masterSaturation}
                      onChange={(v) =>
                        docHistory.set((prev) => ({
                          ...prev,
                          masterSaturation: v,
                        }))
                      }
                    />
                    <SliderRow
                      label="Зерно (anti-banding)"
                      valueText={`${doc.masterGrain}%`}
                      min={0}
                      max={60}
                      value={doc.masterGrain}
                      onChange={(v) =>
                        docHistory.set((prev) => ({ ...prev, masterGrain: v }))
                      }
                    />
                    <SliderRow
                      label="Виньетка"
                      valueText={`${doc.masterVignette}%`}
                      min={0}
                      max={75}
                      value={doc.masterVignette}
                      onChange={(v) =>
                        docHistory.set((prev) => ({ ...prev, masterVignette: v }))
                      }
                    />
                  </div>

                  {/* Safe Typography */}
                  <div className="pt-3 border-t border-[#DFE3E8] space-y-3">
                    <label className="flex items-center justify-between gap-2 text-[12px] font-semibold text-[#0F1419] cursor-pointer">
                      <span>Наложить типографику релиза</span>
                      <input
                        type="checkbox"
                        checked={doc.applyTypography}
                        onChange={(e) =>
                          docHistory.set((prev) => ({
                            ...prev,
                            applyTypography: e.target.checked,
                          }))
                        }
                        className="accent-[#1D4ED8]"
                      />
                    </label>
                    {doc.applyTypography && (
                      <>
                        <TypographyControls
                          idPrefix="fusion"
                          value={doc.typography}
                          onChange={(patch) => {
                            docHistory.set((prev) => ({
                              ...prev,
                              typography: cloneTypography({
                                ...prev.typography,
                                ...patch,
                              }),
                            }));
                            onChangeProjectTypography?.(patch);
                          }}
                        />
                      </>
                    )}
                  </div>

                  {/* Saved Project Hybrid Recipes */}
                  {hybridRecipes.length > 0 && (
                    <div className="pt-3 border-t border-[#DFE3E8] space-y-2">
                      <span className="block text-[12px] font-semibold text-[#0F1419] tabular-nums">
                        Сохранённые рецепты проекта · {hybridRecipes.length}
                      </span>
                      <div className="space-y-1.5">
                        {hybridRecipes.slice(0, 8).map((rec) => (
                          <button
                            key={rec.id}
                            type="button"
                            onClick={() => {
                              const loaded = fusionDocFromHybridConfig(
                                rec.config,
                                sharedPool,
                                projectTypography
                              );
                              docHistory.set(loaded);
                              setActiveLayerId(
                                loaded.layers[loaded.layers.length - 1]?.id ?? null
                              );
                              onNotify(`Рецепт «${rec.name}» восстановлен.`);
                            }}
                            className="w-full px-2.5 py-2 text-left bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md cursor-pointer"
                          >
                            <div className="text-[12px] font-medium text-[#0F1419] truncate">
                              {rec.name}
                            </div>
                            <div className="text-[10px] text-[#536471] font-mono tabular-nums">
                              {rec.config.layout} · {rec.config.blendMode} ·{' '}
                              {rec.config.balance}%
                            </div>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </aside>
          </div>
        </>
      )}
    </div>
  );
}
