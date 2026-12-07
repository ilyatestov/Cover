import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BookmarkPlus,
  Download,
  Loader2,
  Shuffle,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  CoverAsset,
  HybridConfig,
  HybridLayout,
  ReleaseMetadata,
  SafeBlendMode,
  TypographyPlacement,
} from '../types/cover';
import { buildCompliantCoverLines } from '../utils/coverRules';
import {
  downloadCanvasAsJpg,
  formatBytes,
  imageToCompactBase64,
  renderHybridCover,
} from '../utils/canvasEngine';
import { requestAiHybridRecipe } from '../utils/apiClient';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';

interface HybridViewProps {
  covers: CoverAsset[];
  metadata: ReleaseMetadata;
  onSaveHybrid: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
  }) => Promise<void>;
  onTriggerUpload: () => void;
  onNotify: (message: string) => void;
}

const LAYOUT_OPTIONS: Array<{ id: HybridLayout; label: string }> = [
  { id: 'double-exposure', label: 'Двойная экспозиция' },
  { id: 'diagonal-split', label: 'Диагональ' },
  { id: 'portal-circle', label: 'Круг-портал' },
  { id: 'portal-arch', label: 'Арка-портал' },
  { id: 'radial-morph', label: 'Радиальный морф' },
  { id: 'color-transfer', label: 'Перенос палитры' },
  { id: 'vertical-split', label: 'Вертикаль' },
  { id: 'horizontal-split', label: 'Горизонталь' },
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

const PLACEMENT_OPTIONS: Array<{ id: TypographyPlacement; label: string }> = [
  { id: 'none', label: 'Без текста' },
  { id: 'bottom-left', label: 'Снизу слева' },
  { id: 'bottom-center', label: 'Снизу центр' },
  { id: 'top-left', label: 'Сверху слева' },
  { id: 'center', label: 'По центру' },
];

export function HybridView({
  covers,
  metadata,
  onSaveHybrid,
  onTriggerUpload,
  onNotify,
}: HybridViewProps) {
  const [config, setConfig] = useState<HybridConfig>(() => ({
    primaryId: covers[0]?.id ?? '',
    secondaryId: covers[1]?.id ?? covers[0]?.id ?? '',
    accentId: null,
    layout: 'double-exposure',
    blendMode: 'screen',
    balance: 58,
    accentOpacity: 24,
    feather: 36,
    splitAngle: -24,
    portalSize: 54,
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
  }));

  const [goal, setGoal] = useState(
    'Кинематографичный контрастный гибрид, сильный силуэт в миниатюре'
  );
  const [previewUrl, setPreviewUrl] = useState('');
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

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

  useEffect(() => {
    if (!primary || !secondary || !canvasRef.current) return;
    let active = true;
    renderHybridCover(
      canvasRef.current,
      {
        primary: primary.src,
        secondary: secondary.src,
        accent: accent?.src ?? null,
      },
      config,
      metadata,
      860
    )
      .then(() => {
        if (!active || !canvasRef.current) return;
        try {
          setPreviewUrl(canvasRef.current.toDataURL('image/jpeg', 0.8));
        } catch {
          // Ignore tainted canvas
        }
      })
      .catch(() => {
        // Keep last frame
      });
    return () => {
      active = false;
    };
  }, [primary, secondary, accent, config, metadata]);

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
          const compact = await imageToCompactBase64(item.src, 640);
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
      await onSaveHybrid({
        name,
        dataUrl,
        prompt: `Гибрид (${config.layout}): ${primary.name} + ${secondary.name}${accent ? ` + ${accent.name}` : ''}`,
        coverText: lines.join('\n'),
        textFree: isTextFree,
      });
      onNotify(`Гибрид «${name}» добавлен в медиатеку.`);
    } catch {
      onNotify('Ошибка при сохранении гибридной обложки.');
    } finally {
      setIsSaving(false);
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
      const res = await downloadCanvasAsJpg(master, baseName, 0.94);
      onNotify(
        `Экспортирован гибрид ${res.width}×${res.height} RGB JPG (${formatBytes(res.sizeBytes)}).`
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Ошибка экспорта 3000×3000 JPG.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="max-w-[1160px] mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Гибридная студия
          </h1>
          <p className="text-[14px] text-[#536471] mt-1">
            Объединяйте 2–3 загруженные картинки в оригинальную обложку 1:1 full-bleed: двойная экспозиция, коллажи, порталы и перенос палитры.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleSwap}
            className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[12px] font-medium text-[#0F1419] rounded-md whitespace-nowrap cursor-pointer"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Поменять A ↔ B</span>
          </button>
          <button
            type="button"
            onClick={handleRandomMix}
            className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[12px] font-medium text-[#0F1419] rounded-md whitespace-nowrap cursor-pointer"
          >
            <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Случайный микс</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,310px)_1fr] xl:grid-cols-[minmax(0,470px)_1fr] gap-6 xl:gap-8 items-start">
        {/* Left: Live 1:1 Hybrid Stage */}
        <div className="space-y-4">
          <div className="aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8]">
            <canvas
              ref={canvasRef}
              data-testid="hybrid-canvas"
              className="w-full h-full block"
              aria-label={`Гибрид из ${primary.name} и ${secondary.name}`}
            />
          </div>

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
              <span>{isExporting ? 'Рендер 3000px…' : 'Экспорт 3000×3000 JPG'}</span>
            </button>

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

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <label className="block space-y-1">
                <div className="flex justify-between text-[12px] text-[#536471] tabular-nums">
                  <span>
                    {config.layout === 'color-transfer'
                      ? 'Сила палитры B'
                      : 'Баланс A / B'}
                  </span>
                  <span className="font-mono">{config.balance}%</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={95}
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

              {config.layout !== 'double-exposure' && (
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
          </div>

          {/* Grading & texture */}
          <div className="pt-5 border-t border-[#DFE3E8] space-y-3">
            <h2 className="text-[13px] font-semibold text-[#0F1419]">
              Тон и фактура
            </h2>
            <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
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
            </div>
          </div>

          {/* Safe typography overlay */}
          <div className="pt-5 border-t border-[#DFE3E8] space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[13px] font-semibold text-[#0F1419]">
                Наложение текста из формы
              </h2>
              <span className="text-[11px] text-[#536471]">
                {safeLines.artistLine || 'без артиста'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1 p-1 bg-[#F5F6F8] rounded-md">
              {PLACEMENT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setConfig((prev) => ({ ...prev, typographyPlacement: opt.id }))
                  }
                  className={`px-2.5 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                    config.typographyPlacement === opt.id
                      ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
