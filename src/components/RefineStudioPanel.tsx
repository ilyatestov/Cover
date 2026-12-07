import { useCallback, useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  Brush,
  Check,
  Eraser,
  Loader2,
  MoveHorizontal,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { CoverAsset, RefineMode } from '../types/cover';
import { imageToCompactBase64 } from '../utils/canvasEngine';
import { requestRefineCover } from '../utils/apiClient';
import { SafeImage } from './SafeImage';

interface RefineStudioPanelProps {
  cover: CoverAsset;
  covers: CoverAsset[];
  onSaveAsNew: (params: {
    name: string;
    dataUrl: string;
    mimeType: string;
    prompt: string;
    parentIds: string[];
    sourceSize: number;
    generationMode: 'refine';
  }) => Promise<string | void>;
  onReplaceCurrent: (dataUrl: string, mimeType: string, note: string) => void;
  onClose: () => void;
  onNotify: (message: string) => void;
}

const REFINE_MODES: ReadonlyArray<{ id: RefineMode; label: string }> = [
  { id: 'refine', label: 'Доработка' },
  { id: 'style-transfer', label: 'Стиль с реф.' },
  { id: 'lighting', label: 'Свет и цвет' },
  { id: 'object-edit', label: 'Объекты' },
  { id: 'inpaint', label: 'По маске' },
];

const QUICK_PRESETS: ReadonlyArray<{ label: string; mode: RefineMode; text: string }> = [
  {
    label: 'Холодный свет',
    mode: 'lighting',
    text: 'Сделай освещение холоднее и кинематографичнее, добавь мягкий контровой свет и глубокие синие тени.',
  },
  {
    label: 'Драматичный контраст',
    mode: 'refine',
    text: 'Усиль светотеневой контраст, добавь объёма главному силуэту и благородное плёночное зерно 35мм.',
  },
  {
    label: 'Атмосферный туман',
    mode: 'lighting',
    text: 'Добавь плотный атмосферный туман на заднем плане, чтобы главный объект лучше читался на миниатюре 64×64.',
  },
  {
    label: 'Стиль референса',
    mode: 'style-transfer',
    text: 'Перенеси художественную технику, фактуру и палитру с выбранного референса, сохранив сюжет исходника.',
  },
  {
    label: 'Очистить участок',
    mode: 'inpaint',
    text: 'Аккуратно убери лишний объект внутри выделенной зоны и естественно восстанови фон и текстуру.',
  },
];

const MASK_SIZE = 512;

export function RefineStudioPanel({
  cover,
  covers,
  onSaveAsNew,
  onReplaceCurrent,
  onClose,
  onNotify,
}: RefineStudioPanelProps) {
  const [mode, setMode] = useState<RefineMode>('refine');
  const [instruction, setInstruction] = useState('');
  const [referenceId, setReferenceId] = useState<string>('');
  const [strength, setStrength] = useState(50);
  const [preserveComposition, setPreserveComposition] = useState(true);
  const [keepNoText, setKeepNoText] = useState(true);

  // Local region brush mask
  const [maskEnabled, setMaskEnabled] = useState(false);
  const [brushTool, setBrushTool] = useState<'draw' | 'erase'>('draw');
  const [brushSize, setBrushSize] = useState(44);
  const [hasMaskStrokes, setHasMaskStrokes] = useState(false);
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);

  // Request & result comparison state
  const [baseSrc, setBaseSrc] = useState(cover.src);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    dataUrl: string;
    mimeType: string;
    provider: string;
    width: number;
    instruction: string;
  } | null>(null);
  const [comparePos, setComparePos] = useState(50);
  const [isSaving, setIsSaving] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // Sync baseSrc when user switches active cover
  useEffect(() => {
    setBaseSrc(cover.src);
    setResult(null);
    setError(null);
    setHasMaskStrokes(false);
    const canvas = maskCanvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
  }, [cover.id, cover.src]);

  useEffect(() => {
    if (mode === 'inpaint') setMaskEnabled(true);
  }, [mode]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const otherCovers = covers.filter((c) => c.id !== cover.id);
  const activeRefCover = otherCovers.find((c) => c.id === referenceId) ?? null;

  const clearMask = useCallback(() => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx?.clearRect(0, 0, canvas.width, canvas.height);
    setHasMaskStrokes(false);
  }, []);

  const getMaskPoint = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = maskCanvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: ((e.clientX - rect.left) / rect.width) * MASK_SIZE,
      y: ((e.clientY - rect.top) / rect.height) * MASK_SIZE,
    };
  };

  const paintStroke = (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const canvas = maskCanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = brushSize;
    if (brushTool === 'erase') {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.strokeStyle = 'rgba(0,0,0,1)';
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = 'rgba(29, 78, 216, 0.72)';
    }
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.restore();
    if (brushTool === 'draw') setHasMaskStrokes(true);
  };

  const handleMaskPointerDown = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!maskEnabled || e.button !== 0) return;
    const pt = getMaskPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    lastPtRef.current = pt;
    paintStroke(pt, { x: pt.x + 0.1, y: pt.y + 0.1 });
  };

  const handleMaskPointerMove = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current || !lastPtRef.current) return;
    const pt = getMaskPoint(e);
    if (!pt) return;
    paintStroke(lastPtRef.current, pt);
    lastPtRef.current = pt;
  };

  const handleMaskPointerUp = (e: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPtRef.current = null;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore already released pointer
    }
  };

  /** Exports painted overlay as strict white-on-black PNG base64 for server AI inpainting */
  const exportBinaryMaskBase64 = (): string | undefined => {
    if (!maskEnabled || !hasMaskStrokes) return undefined;
    const srcCanvas = maskCanvasRef.current;
    if (!srcCanvas) return undefined;
    const out = document.createElement('canvas');
    out.width = MASK_SIZE;
    out.height = MASK_SIZE;
    const octx = out.getContext('2d');
    const sctx = srcCanvas.getContext('2d');
    if (!octx || !sctx) return undefined;
    const srcData = sctx.getImageData(0, 0, MASK_SIZE, MASK_SIZE).data;
    const dst = octx.createImageData(MASK_SIZE, MASK_SIZE);
    let anyWhite = false;
    for (let i = 0; i < srcData.length; i += 4) {
      const active = srcData[i + 3] > 20;
      if (active) anyWhite = true;
      const v = active ? 255 : 0;
      dst.data[i] = v;
      dst.data[i + 1] = v;
      dst.data[i + 2] = v;
      dst.data[i + 3] = 255;
    }
    if (!anyWhite) return undefined;
    octx.putImageData(dst, 0, 0);
    const dataUrl = out.toDataURL('image/png');
    out.width = 0;
    out.height = 0;
    return dataUrl.split(',')[1];
  };

  const handleRunRefine = async () => {
    const trimmed = instruction.trim();
    if (trimmed.length < 3) {
      setError('Опишите желаемую доработку (минимум 3 символа) или выберите готовый пресет.');
      return;
    }
    setError(null);
    setIsRunning(true);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const baseCompact = await imageToCompactBase64(baseSrc, 1024, 0.9);
      let refCompact: { base64: string; mimeType: string } | null = null;
      if (activeRefCover) {
        refCompact = await imageToCompactBase64(activeRefCover.src, 768, 0.85);
      }
      const maskBase64 = exportBinaryMaskBase64();

      const res = await requestRefineCover(
        {
          imageBase64: baseCompact.base64,
          mimeType: baseCompact.mimeType,
          ...(refCompact
            ? { referenceBase64: refCompact.base64, referenceMimeType: refCompact.mimeType }
            : {}),
          ...(maskBase64 ? { maskBase64 } : {}),
          instruction: trimmed,
          mode,
          strength,
          preserveComposition,
          keepNoText,
        },
        controller.signal
      );

      setResult({
        dataUrl: res.dataUrl,
        mimeType: res.mimeType,
        provider: res.provider,
        width: res.width ?? 1024,
        instruction: trimmed,
      });
      setComparePos(55);
      onNotify(`Доработка готова (${res.provider}). Сравните «До / После» и сохраните версию.`);
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        onNotify('ИИ-доработка отменена.');
      } else {
        setError(err instanceof Error ? err.message : 'Не удалось выполнить ИИ-доработку.');
      }
    } finally {
      setIsRunning(false);
      abortRef.current = null;
    }
  };

  const handleSaveNewVersion = async () => {
    if (!result) return;
    setIsSaving(true);
    try {
      const cleanName = cover.name.replace(/\.(jpg|jpeg|png|webp)$/i, '');
      const parentIds = activeRefCover ? [cover.id, activeRefCover.id] : [cover.id];
      await onSaveAsNew({
        name: `${cleanName}_refine.jpg`,
        dataUrl: result.dataUrl,
        mimeType: result.mimeType,
        prompt: `Refine (${mode}): ${result.instruction}`,
        parentIds,
        sourceSize: result.width,
        generationMode: 'refine',
      });
      onNotify('Новая доработанная версия сохранена в медиатеку (исходник сохранён).');
    } finally {
      setIsSaving(false);
    }
  };

  const handleContinueFromResult = () => {
    if (!result) return;
    setBaseSrc(result.dataUrl);
    setResult(null);
    clearMask();
    setInstruction('');
    onNotify('Результат принят за новую основу — введите следующий шаг доработки.');
  };

  return (
    <section
      data-testid="refine-studio-panel"
      className="bg-[#FFFFFF] border border-[#1D4ED8]/40 rounded-lg p-5 space-y-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-[#DFE3E8]">
        <div>
          <div className="flex items-center gap-2 text-[15px] font-semibold text-[#0F1419]">
            <Sparkles className="w-4 h-4 text-[#1D4ED8]" aria-hidden="true" />
            <span>ИИ-редактор и доработка (Refine / Inpaint)</span>
          </div>
          <p className="text-[12px] text-[#536471] mt-1">
            Улучшайте текущую обложку инструкцией, переносите стиль/свет/объект с референса или закрасьте область кистью для локальной правки.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Закрыть панель доработки"
          className="h-8 w-8 inline-flex items-center justify-center rounded-md border border-[#DFE3E8] text-[#536471] hover:text-[#0F1419] hover:bg-[#EFF1F4] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,320px)_1fr] gap-5 items-start">
        {/* Left: Interactive Mask Painter OR Before/After Curtain */}
        <div className="space-y-2.5">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-medium text-[#0F1419]">
              {result ? 'Сравнение: До / После' : maskEnabled ? 'Область правки (кисть)' : 'Исходная основа'}
            </span>
            {!result && (
              <button
                type="button"
                data-testid="refine-toggle-mask-btn"
                onClick={() => setMaskEnabled((v) => !v)}
                className={`inline-flex items-center gap-1 h-7 px-2 rounded border text-[11px] font-medium cursor-pointer ${
                  maskEnabled
                    ? 'bg-[#1D4ED8] text-white border-[#1D4ED8]'
                    : 'bg-[#F5F6F8] text-[#0F1419] border-[#DFE3E8] hover:bg-[#EFF1F4]'
                }`}
              >
                <Brush className="w-3 h-3" aria-hidden="true" />
                <span>{maskEnabled ? 'Маска вкл.' : 'Рисовать маску'}</span>
              </button>
            )}
          </div>

          <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8] select-none touch-none">
            {result ? (
              <>
                <SafeImage
                  src={result.dataUrl}
                  alt="После доработки"
                  className="w-full h-full object-cover"
                />
                <div
                  className="absolute inset-0 overflow-hidden"
                  style={{ clipPath: `inset(0 ${100 - comparePos}% 0 0)` }}
                >
                  <SafeImage
                    src={baseSrc}
                    alt="До доработки"
                    className="w-full h-full object-cover"
                  />
                </div>
                <div
                  aria-hidden="true"
                  className="absolute inset-y-0 -ml-3 w-6 flex items-center justify-center pointer-events-none"
                  style={{ left: `${comparePos}%` }}
                >
                  <div className="w-0.5 h-full bg-white shadow" />
                  <div className="absolute w-6 h-6 rounded-[4px] bg-white text-slate-900 shadow flex items-center justify-center">
                    <MoveHorizontal className="w-3 h-3" />
                  </div>
                </div>
                <span className="absolute top-2 left-2 text-[10px] font-mono text-white bg-black/65 px-1.5 py-0.5 rounded">
                  До
                </span>
                <span className="absolute top-2 right-2 text-[10px] font-mono text-white bg-black/65 px-1.5 py-0.5 rounded">
                  После
                </span>
              </>
            ) : (
              <>
                <SafeImage
                  src={baseSrc}
                  alt={cover.name}
                  className="w-full h-full object-cover pointer-events-none"
                />
                <canvas
                  ref={maskCanvasRef}
                  data-testid="refine-mask-canvas"
                  width={MASK_SIZE}
                  height={MASK_SIZE}
                  onPointerDown={handleMaskPointerDown}
                  onPointerMove={handleMaskPointerMove}
                  onPointerUp={handleMaskPointerUp}
                  onPointerCancel={handleMaskPointerUp}
                  className={`absolute inset-0 w-full h-full ${
                    maskEnabled ? 'cursor-crosshair' : 'pointer-events-none opacity-40'
                  }`}
                />
                {maskEnabled && !hasMaskStrokes && (
                  <span className="absolute bottom-2 left-2 right-2 text-[10px] text-center text-white bg-black/70 px-2 py-1 rounded pointer-events-none">
                    Закрасьте зону, которую нужно изменить
                  </span>
                )}
              </>
            )}
          </div>

          {result ? (
            <input
              type="range"
              aria-label="Сравнение до и после"
              min={0}
              max={100}
              value={comparePos}
              onChange={(e) => setComparePos(Number(e.target.value))}
              className="w-full"
            />
          ) : (
            maskEnabled && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setBrushTool('draw')}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 text-[11px] rounded border cursor-pointer ${
                    brushTool === 'draw'
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#FFFFFF] text-[#0F1419] border-[#DFE3E8]'
                  }`}
                >
                  <Brush className="w-3 h-3" />
                  <span>Кисть</span>
                </button>
                <button
                  type="button"
                  onClick={() => setBrushTool('erase')}
                  className={`inline-flex items-center gap-1 h-7 px-2.5 text-[11px] rounded border cursor-pointer ${
                    brushTool === 'erase'
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#FFFFFF] text-[#0F1419] border-[#DFE3E8]'
                  }`}
                >
                  <Eraser className="w-3 h-3" />
                  <span>Ластик</span>
                </button>
                <button
                  type="button"
                  onClick={clearMask}
                  disabled={!hasMaskStrokes}
                  className="inline-flex items-center gap-1 h-7 px-2 text-[11px] rounded border border-[#DFE3E8] text-[#536471] hover:text-[#DC2626] disabled:opacity-40 cursor-pointer ml-auto"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Сброс</span>
                </button>
                <div className="w-full flex items-center gap-2 text-[11px] text-[#536471]">
                  <span>Размер:</span>
                  <input
                    type="range"
                    aria-label="Размер кисти маски"
                    min={16}
                    max={96}
                    value={brushSize}
                    onChange={(e) => setBrushSize(Number(e.target.value))}
                    className="flex-1"
                  />
                  <span className="font-mono tabular-nums w-8 text-right">{brushSize}</span>
                </div>
              </div>
            )
          )}
        </div>

        {/* Right: Controls */}
        <div className="space-y-4 min-w-0">
          {/* Mode segmented buttons */}
          <div className="space-y-1.5">
            <div className="text-[12px] font-medium text-[#536471]">Задача доработки</div>
            <div className="flex flex-wrap gap-1.5">
              {REFINE_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={mode === m.id}
                  onClick={() => setMode(m.id)}
                  className={`h-8 px-3 text-[12px] font-medium rounded-md border cursor-pointer ${
                    mode === m.id
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-[#F5F6F8] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Prompt textarea */}
          <div className="space-y-1.5">
            <label htmlFor="refine-instruction" className="block text-[12px] font-medium text-[#0F1419]">
              Что изменить на обложке
            </label>
            <textarea
              id="refine-instruction"
              data-testid="refine-instruction-input"
              rows={3}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="Например: сделай свет более драматичным и холодным, добавь мягкое отражение и глубину тумана на фоне"
              className="w-full px-3 py-2 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-y"
            />
            <div className="flex flex-wrap gap-1.5">
              {QUICK_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => {
                    setMode(p.mode);
                    setInstruction(p.text);
                    if (p.mode === 'inpaint') setMaskEnabled(true);
                  }}
                  className="text-[11px] px-2 py-1 rounded border border-[#DFE3E8] bg-[#FFFFFF] hover:bg-[#EFF1F4] text-[#536471] hover:text-[#0F1419] cursor-pointer"
                >
                  {p.label}
                </button>
              ))}
            </div>
          </div>

          {/* Optional style/object reference selector + Strength */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[12px] font-medium text-[#536471]">
                Референс стиля / объекта (опц.)
              </span>
              <select
                value={referenceId}
                onChange={(e) => setReferenceId(e.target.value)}
                className="w-full h-9 px-2.5 text-[12px] text-[#0F1419] bg-[#FFFFFF] border border-[#DFE3E8] rounded-md cursor-pointer"
              >
                <option value="">Без референса</option>
                {otherCovers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-medium text-[#536471]">Сила изменений</span>
                <span className="font-mono tabular-nums text-[#0F1419]">{strength}%</span>
              </div>
              <input
                type="range"
                aria-label="Сила изменений"
                min={15}
                max={90}
                step={5}
                value={strength}
                onChange={(e) => setStrength(Number(e.target.value))}
                className="w-full mt-1.5"
              />
            </div>
          </div>

          {/* Checkboxes */}
          <div className="flex flex-wrap items-center gap-4 text-[12px] text-[#0F1419]">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={preserveComposition}
                onChange={(e) => setPreserveComposition(e.target.checked)}
                className="accent-[#1D4ED8]"
              />
              <span>Сохранить композицию</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={keepNoText}
                onChange={(e) => setKeepNoText(e.target.checked)}
                className="accent-[#1D4ED8]"
              />
              <span>Строго без текста и логотипов</span>
            </label>
          </div>

          {error && (
            <div
              role="alert"
              data-testid="refine-error-banner"
              className="p-3 rounded-md border border-[#DC2626]/40 bg-[#F5F6F8] text-[12px] text-[#DC2626]"
            >
              {error}
            </div>
          )}

          {/* Action buttons */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              data-testid="run-refine-btn"
              onClick={handleRunRefine}
              disabled={isRunning}
              className="inline-flex items-center gap-2 h-10 px-4 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[13px] font-medium rounded-md cursor-pointer"
            >
              {isRunning ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-4 h-4" aria-hidden="true" />
              )}
              <span>
                {isRunning
                  ? 'ИИ дорабатывает…'
                  : maskEnabled && hasMaskStrokes
                  ? 'Применить по маске'
                  : 'Запустить доработку'}
              </span>
            </button>

            {isRunning && (
              <button
                type="button"
                onClick={() => abortRef.current?.abort()}
                className="h-10 px-3 border border-[#DFE3E8] rounded-md text-[12px] font-medium text-[#536471] hover:text-[#0F1419] cursor-pointer"
              >
                Отмена
              </button>
            )}

            {result && !isRunning && (
              <>
                <button
                  type="button"
                  onClick={handleSaveNewVersion}
                  disabled={isSaving}
                  className="inline-flex items-center gap-1.5 h-10 px-3.5 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[12px] font-medium rounded-md cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Сохранить новой версией</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onReplaceCurrent(result.dataUrl, result.mimeType, result.provider);
                    setResult(null);
                  }}
                  className="h-10 px-3 border border-[#DFE3E8] bg-[#FFFFFF] hover:bg-[#EFF1F4] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
                >
                  Заменить текущую
                </button>
                <button
                  type="button"
                  onClick={handleContinueFromResult}
                  className="inline-flex items-center gap-1 h-10 px-3 border border-[#DFE3E8] bg-[#FFFFFF] hover:bg-[#EFF1F4] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Продолжить отсюда</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
