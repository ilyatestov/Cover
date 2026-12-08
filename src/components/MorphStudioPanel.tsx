import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  BookmarkPlus,
  Check,
  Download,
  Loader2,
  Scale,
  Sparkles,
  Wand2,
} from 'lucide-react';
import type {
  CoverAsset,
  GenerationMode,
  PixelMorphStyle,
} from '../types/cover';
import {
  downloadCanvasAsJpg,
  downloadCanvasAsPng,
  formatBytes,
  imageToCompactBase64,
  loadImage,
} from '../utils/canvasEngine';
import {
  PIXEL_MORPH_STYLES,
  buildMorphStepFractions,
  renderPixelMorphFrame,
} from '../utils/fusionEngine';
import { NeuralBlendError, requestNeuralBlend } from '../utils/apiClient';
import { SafeImage } from './SafeImage';

interface MorphStudioPanelProps {
  covers: CoverAsset[];
  allCovers: CoverAsset[];
  aiConfigured: boolean;
  onSaveFrame: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
    sourceSize?: number;
    parentIds?: string[];
    generationMode?: GenerationMode | 'hybrid' | 'neural-blend';
  }) => Promise<string | void>;
  onSendToCompare?: (ids: string[]) => void;
  onNotify: (message: string) => void;
}

interface GeneratedMorphFrame {
  id: string;
  fraction: number;
  label: string;
  dataUrl: string;
  selected: boolean;
  provider: string;
  isAi: boolean;
  savedId?: string;
}

export function MorphStudioPanel({
  covers,
  allCovers,
  aiConfigured,
  onSaveFrame,
  onSendToCompare,
  onNotify,
}: MorphStudioPanelProps) {
  const pool = covers.length >= 2 ? covers : allCovers;
  const [sourceAId, setSourceAId] = useState<string>(() => pool[0]?.id ?? '');
  const [sourceBId, setSourceBId] = useState<string>(
    () => pool[1]?.id ?? pool[0]?.id ?? ''
  );
  const [engine, setEngine] = useState<'pixel' | 'ai'>('pixel');
  const [style, setStyle] = useState<PixelMorphStyle>('crossfade');
  const [stepCount, setStepCount] = useState<3 | 5 | 7>(5);
  const [scrubPct, setScrubPct] = useState<number>(50);
  const [aiGoal, setAiGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [savingBulk, setSavingBulk] = useState(false);
  const [exportFmt, setExportFmt] = useState<'jpg' | 'png'>('jpg');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [frames, setFrames] = useState<GeneratedMorphFrame[]>([]);

  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const imgCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());

  const coverMap = useMemo(() => {
    const m = new Map<string, CoverAsset>();
    for (const c of allCovers) m.set(c.id, c);
    for (const c of covers) m.set(c.id, c);
    return m;
  }, [allCovers, covers]);

  useEffect(() => {
    if (!coverMap.has(sourceAId) && pool[0]) setSourceAId(pool[0].id);
    if (!coverMap.has(sourceBId) && (pool[1] || pool[0])) {
      setSourceBId((pool[1] ?? pool[0]).id);
    }
  }, [coverMap, pool, sourceAId, sourceBId]);

  const coverA = coverMap.get(sourceAId) ?? null;
  const coverB = coverMap.get(sourceBId) ?? null;

  const loadCached = async (src: string): Promise<HTMLImageElement> => {
    const cached = imgCacheRef.current.get(src);
    if (cached) return cached;
    const img = await loadImage(src);
    imgCacheRef.current.set(src, img);
    return img;
  };

  // Live Pixel Morph preview scrubber canvas
  useEffect(() => {
    if (engine !== 'pixel' || !coverA || !coverB || !previewCanvasRef.current) {
      return;
    }
    let cancelled = false;
    void Promise.all([loadCached(coverA.src), loadCached(coverB.src)])
      .then(([imgA, imgB]) => {
        if (cancelled || !previewCanvasRef.current) return;
        renderPixelMorphFrame(
          previewCanvasRef.current,
          imgA,
          imgB,
          scrubPct / 100,
          style,
          480
        );
      })
      .catch(() => {
        // Ignore transient decode failure
      });
    return () => {
      cancelled = true;
    };
  }, [engine, coverA, coverB, scrubPct, style]);

  const handleSwap = () => {
    setSourceAId(sourceBId);
    setSourceBId(sourceAId);
  };

  const handleGenerateSeries = async () => {
    if (!coverA || !coverB) {
      onNotify('Выберите исходные обложки A и B.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);

    try {
      if (engine === 'pixel') {
        const [imgA, imgB] = await Promise.all([
          loadCached(coverA.src),
          loadCached(coverB.src),
        ]);
        const fracs = buildMorphStepFractions(stepCount);
        const off = document.createElement('canvas');
        off.width = 512;
        off.height = 512;
        const generated: GeneratedMorphFrame[] = [];
        try {
          for (const f of fracs) {
            renderPixelMorphFrame(off, imgA, imgB, f, style, 512);
            const pctB = Math.round(f * 100);
            generated.push({
              id: `px-${pctB}-${style}-${Date.now()}`,
              fraction: f,
              label: `${100 - pctB}% A → ${pctB}% B`,
              dataUrl: off.toDataURL('image/jpeg', 0.9),
              selected: pctB === 50 || pctB === 32 || pctB === 68 || fracs.length === 3,
              provider: 'Pixel Morph (локально)',
              isAi: false,
            });
          }
        } finally {
          off.width = 0;
          off.height = 0;
        }
        setFrames(generated);
        onNotify(`Создана серия Pixel Morph из ${generated.length} шагов.`);
      } else {
        const [cA, cB] = await Promise.all([
          imageToCompactBase64(coverA.src, 768),
          imageToCompactBase64(coverB.src, 768),
        ]);
        const resp = await requestNeuralBlend({
          images: [
            { id: coverA.id, name: coverA.name, base64: cA.base64, mimeType: cA.mimeType },
            { id: coverB.id, name: coverB.name, base64: cB.base64, mimeType: cB.mimeType },
          ],
          balance: 50,
          goal: aiGoal.trim() || 'Плавная эволюция формы, света и цвета от A к B',
          mode: 'series',
          transferMode: 'fuse',
        });
        setFrames(
          resp.items.map((item, i) => ({
            id: `ai-morph-${item.balance}-${i}`,
            fraction: item.balance / 100,
            label: item.label,
            dataUrl: item.dataUrl,
            selected: true,
            provider: item.provider,
            isAi: true,
          }))
        );
        onNotify(`Создано AI Morph кадров: ${resp.items.length}.`);
      }
    } catch (err) {
      if (err instanceof NeuralBlendError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(
          err instanceof Error ? err.message : 'Не удалось построить серию морфинга.'
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const renderHighResPixelFrame = async (fraction: number, targetSize: number) => {
    if (!coverA || !coverB) return null;
    const [imgA, imgB] = await Promise.all([
      loadCached(coverA.src),
      loadCached(coverB.src),
    ]);
    const c = document.createElement('canvas');
    try {
      renderPixelMorphFrame(c, imgA, imgB, fraction, style, targetSize);
      return c.toDataURL('image/jpeg', 0.94);
    } finally {
      c.width = 0;
      c.height = 0;
    }
  };

  const handleSaveSelected = async (sendToCompareAfter = false) => {
    const picked = frames.filter((f) => f.selected);
    if (picked.length === 0 || !coverA || !coverB) {
      onNotify('Отметьте хотя бы один кадр для сохранения.');
      return;
    }
    setSavingBulk(true);
    const savedIds: string[] = [];
    try {
      const nativeMin = Math.min(
        coverA.metrics?.width ?? 1024,
        coverB.metrics?.width ?? 1024
      );
      for (const frame of picked) {
        if (frame.savedId) {
          savedIds.push(frame.savedId);
          continue;
        }
        const pctB = Math.round(frame.fraction * 100);
        const hiUrl = frame.isAi
          ? frame.dataUrl
          : (await renderHighResPixelFrame(frame.fraction, 1500)) ?? frame.dataUrl;
        const id = await onSaveFrame({
          name: `${frame.isAi ? 'ai_morph' : 'morph'}_${100 - pctB}A_${pctB}B.jpg`,
          dataUrl: hiUrl,
          prompt: `${frame.provider}: ${coverA.name} (${100 - pctB}%) → ${coverB.name} (${pctB}%)`,
          coverText: '',
          textFree: true,
          sourceSize: frame.isAi ? 1024 : nativeMin,
          parentIds: [coverA.id, coverB.id],
          generationMode: frame.isAi ? 'neural-blend' : 'hybrid',
        });
        if (typeof id === 'string') {
          savedIds.push(id);
          setFrames((prev) =>
            prev.map((x) => (x.id === frame.id ? { ...x, savedId: id } : x))
          );
        }
      }
      onNotify(`Сохранено кадров морфинга в проект: ${savedIds.length}.`);
      if (sendToCompareAfter && onSendToCompare && savedIds.length > 0) {
        onSendToCompare(savedIds.slice(0, 6));
      }
    } finally {
      setSavingBulk(false);
    }
  };

  const handleExportCurrent3000 = async () => {
    if (!coverA || !coverB) return;
    const [imgA, imgB] = await Promise.all([
      loadCached(coverA.src),
      loadCached(coverB.src),
    ]);
    const c = document.createElement('canvas');
    try {
      renderPixelMorphFrame(c, imgA, imgB, scrubPct / 100, style, 3000);
      const base = `morph_${100 - scrubPct}A_${scrubPct}B`;
      const res =
        exportFmt === 'png'
          ? await downloadCanvasAsPng(c, base)
          : await downloadCanvasAsJpg(c, base, 0.94);
      onNotify(
        `Скачан кадр морфинга ${res.width}×${res.height} (${formatBytes(res.sizeBytes)}).`
      );
    } finally {
      c.width = 0;
      c.height = 0;
    }
  };

  const selectedCount = frames.filter((f) => f.selected).length;

  return (
    <div data-testid="morph-studio-panel" className="space-y-5">
      {/* Controls card */}
      <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[14px] font-semibold text-[#0F1419]">
              Morph Studio · Серия переходов A → B
            </h2>
            <p className="text-[12px] text-[#536471]">
              Получите линейку промежуточных обложек между двумя идеями и выберите лучший баланс.
            </p>
          </div>
          <div
            role="group"
            aria-label="Движок морфинга"
            className="inline-flex items-center p-0.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md"
          >
            <button
              type="button"
              data-testid="morph-engine-pixel"
              onClick={() => setEngine('pixel')}
              className={`h-7 px-3 text-[12px] font-medium rounded whitespace-nowrap cursor-pointer ${
                engine === 'pixel'
                  ? 'bg-[#0F1419] text-white'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              Pixel Morph (офлайн)
            </button>
            <button
              type="button"
              data-testid="morph-engine-ai"
              onClick={() => setEngine('ai')}
              className={`h-7 px-3 text-[12px] font-medium rounded whitespace-nowrap cursor-pointer ${
                engine === 'ai'
                  ? 'bg-[#1D4ED8] text-white'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              AI Morph (Gemini)
            </button>
          </div>
        </div>

        {/* Pair selectors */}
        <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-3 items-end">
          <div>
            <label
              htmlFor="morph-source-a"
              className="block text-[12px] font-medium text-[#536471] mb-1"
            >
              Исходник A (0%)
            </label>
            <div className="flex items-center gap-2">
              {coverA && (
                <div className="w-10 h-10 rounded overflow-hidden bg-[#14171C] shrink-0 border border-[#DFE3E8]">
                  <SafeImage
                    src={coverA.src}
                    alt={coverA.name}
                    className="w-full h-full object-cover"
                  />
                </div>
              )}
              <select
                id="morph-source-a"
                value={sourceAId}
                onChange={(e) => setSourceAId(e.target.value)}
                className="flex-1 min-w-0 h-10 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
              >
                {pool.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <button
            type="button"
            onClick={handleSwap}
            title="Поменять A и B местами"
            aria-label="Поменять A и B местами"
            className="h-10 px-3 inline-flex items-center justify-center text-[#536471] hover:text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
          >
            <ArrowLeftRight className="w-4 h-4" aria-hidden="true" />
          </button>

          <div>
            <label
              htmlFor="morph-source-b"
              className="block text-[12px] font-medium text-[#536471] mb-1"
            >
              Цель B (100%)
            </label>
            <div className="flex items-center gap-2">
              {coverB && (
                <div className="w-10 h-10 rounded overflow-hidden bg-[#14171C] shrink-0 border border-[#DFE3E8]">
                  <SafeImage
                    src={coverB.src}
                    alt={coverB.name}
                    className="w-full h-full object-cover"
                  />
                </div>
              )}
              <select
                id="morph-source-b"
                value={sourceBId}
                onChange={(e) => setSourceBId(e.target.value)}
                className="flex-1 min-w-0 h-10 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
              >
                {pool.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {engine === 'pixel' ? (
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#DFE3E8]">
            <div className="flex flex-wrap items-center gap-1.5">
              {PIXEL_MORPH_STYLES.map((st) => (
                <button
                  key={st.id}
                  type="button"
                  data-testid={`morph-style-${st.id}`}
                  onClick={() => setStyle(st.id)}
                  className={`h-8 px-2.5 text-[12px] font-medium rounded-md border whitespace-nowrap cursor-pointer ${
                    style === st.id
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                  }`}
                >
                  {st.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <div
                role="group"
                aria-label="Количество шагов"
                className="inline-flex items-center p-0.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md"
              >
                {([3, 5, 7] as const).map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    data-testid={`morph-steps-${cnt}`}
                    onClick={() => setStepCount(cnt)}
                    className={`h-7 px-2.5 text-[12px] font-medium rounded tabular-nums cursor-pointer ${
                      stepCount === cnt
                        ? 'bg-[#0F1419] text-white'
                        : 'text-[#536471] hover:text-[#0F1419]'
                    }`}
                  >
                    {cnt} шаг.
                  </button>
                ))}
              </div>
              <button
                type="button"
                data-testid="morph-generate-btn"
                onClick={() => void handleGenerateSeries()}
                disabled={busy || !coverA || !coverB}
                className="inline-flex items-center gap-1.5 h-9 px-4 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Создать серию ×{stepCount}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 pt-2 border-t border-[#DFE3E8]">
            {!aiConfigured && (
              <div className="flex items-start gap-2 text-[12px] text-[#B45309] bg-[#B45309]/6 border border-[#B45309]/25 rounded-md px-3 py-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>
                  GEMINI_API_KEY не задан на сервере — AI Morph вернёт ошибку 503. Переключитесь на «Pixel Morph (офлайн)» для мгновенной серии на Canvas.
                </span>
              </div>
            )}
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={aiGoal}
                onChange={(e) => setAiGoal(e.target.value)}
                placeholder="Подсказка для нейро-перехода (например: сохрани силуэт A, постепенно раствори в металле B)"
                className="flex-1 h-9 px-3 text-[13px] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419]"
              />
              <button
                type="button"
                data-testid="morph-generate-btn"
                onClick={() => void handleGenerateSeries()}
                disabled={busy || !coverA || !coverB}
                className="inline-flex items-center gap-1.5 h-9 px-4 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
              >
                {busy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Запустить AI Morph ×3</span>
              </button>
            </div>
          </div>
        )}

        {errorMsg && (
          <p className="text-[12px] text-[#DC2626] bg-[#DC2626]/6 border border-[#DC2626]/25 rounded-md px-3 py-2">
            {errorMsg}
          </p>
        )}
      </section>

      {/* Interactive live scrubber preview (Pixel Morph) */}
      {engine === 'pixel' && coverA && coverB && (
        <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 grid grid-cols-1 md:grid-cols-[320px_1fr] gap-5 items-center">
          <div className="aspect-square w-full max-w-[320px] mx-auto rounded-md overflow-hidden bg-[#0E1116] border border-[#DFE3E8]">
            <canvas
              ref={previewCanvasRef}
              width={480}
              height={480}
              className="w-full h-full block"
            />
          </div>
          <div className="space-y-4">
            <div>
              <div className="flex items-center justify-between text-[13px] font-medium text-[#0F1419] mb-1.5 tabular-nums">
                <span>Интерактивный баланс перехода</span>
                <span className="font-mono">
                  {100 - scrubPct}% A / {scrubPct}% B
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={100}
                value={scrubPct}
                onChange={(e) => setScrubPct(Number(e.target.value))}
                className="w-full accent-[#1D4ED8] cursor-pointer"
              />
              <div className="flex justify-between text-[11px] text-[#536471] mt-1">
                <span className="truncate max-w-[45%]">{coverA.name}</span>
                <span className="truncate max-w-[45%] text-right">{coverB.name}</span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex border border-[#DFE3E8] rounded-md overflow-hidden">
                <button
                  type="button"
                  onClick={() => setExportFmt('jpg')}
                  className={`h-8 px-2.5 text-[11px] font-medium cursor-pointer ${
                    exportFmt === 'jpg'
                      ? 'bg-[#0F1419] text-white'
                      : 'bg-[#FFFFFF] text-[#536471]'
                  }`}
                >
                  JPG
                </button>
                <button
                  type="button"
                  onClick={() => setExportFmt('png')}
                  className={`h-8 px-2.5 text-[11px] font-medium cursor-pointer ${
                    exportFmt === 'png'
                      ? 'bg-[#0F1419] text-white'
                      : 'bg-[#FFFFFF] text-[#536471]'
                  }`}
                >
                  PNG
                </button>
              </div>
              <button
                type="button"
                onClick={() => void handleExportCurrent3000()}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Скачать текущий 3000px</span>
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Generated Morph Strip */}
      {frames.length > 0 && (
        <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[14px] font-semibold text-[#0F1419] tabular-nums">
              Серия переходов · {frames.length}
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="morph-save-selected-btn"
                onClick={() => void handleSaveSelected(false)}
                disabled={savingBulk || selectedCount === 0}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium text-white bg-[#0F1419] hover:bg-[#1F2937] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
              >
                {savingBulk ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>В проект ({selectedCount})</span>
              </button>
              {onSendToCompare && (
                <button
                  type="button"
                  onClick={() => void handleSaveSelected(true)}
                  disabled={savingBulk || selectedCount === 0}
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
                >
                  <Scale className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Сохранить и сравнить</span>
                </button>
              )}
            </div>
          </div>

          <div
            data-testid="morph-strip-grid"
            className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3"
          >
            {frames.map((frame) => (
              <div
                key={frame.id}
                data-testid="morph-frame-card"
                className={`rounded-md overflow-hidden border transition-colors ${
                  frame.selected
                    ? 'border-[#1D4ED8]'
                    : 'border-[#DFE3E8]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setScrubPct(Math.round(frame.fraction * 100));
                    setFrames((prev) =>
                      prev.map((x) =>
                        x.id === frame.id ? { ...x, selected: !x.selected } : x
                      )
                    );
                  }}
                  className="block w-full aspect-square bg-[#14171C] cursor-pointer relative"
                >
                  <SafeImage
                    src={frame.dataUrl}
                    alt={frame.label}
                    className="w-full h-full object-cover"
                  />
                  {frame.savedId && (
                    <span className="absolute top-1.5 right-1.5 w-5 h-5 rounded-full bg-[#15803D] text-white flex items-center justify-center">
                      <Check className="w-3 h-3" aria-hidden="true" />
                    </span>
                  )}
                </button>
                <div className="px-2 py-1.5 bg-[#FFFFFF] flex items-center justify-between gap-1 text-[11px]">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={frame.selected}
                      onChange={() =>
                        setFrames((prev) =>
                          prev.map((x) =>
                            x.id === frame.id
                              ? { ...x, selected: !x.selected }
                              : x
                          )
                        )
                      }
                      className="accent-[#1D4ED8] rounded"
                    />
                    <span className="font-mono tabular-nums text-[#0F1419] truncate">
                      {frame.label}
                    </span>
                  </label>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
