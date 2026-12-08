import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookmarkPlus,
  Check,
  Copy,
  Layers,
  Loader2,
  Plus,
  Scale,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import type {
  AiFusionPlanResponse,
  AiFusionReferenceWeight,
  AiFusionRole,
  CoverAsset,
  GenerationMode,
  NeuralBlendResultItem,
  ReleaseMetadata,
} from '../types/cover';
import { imageToCompactBase64 } from '../utils/canvasEngine';
import {
  AI_FUSION_ROLES,
  MAX_AI_FUSION_REFS,
  buildLocalAiFusionPrompts,
  normalizeAiFusionWeights,
} from '../utils/fusionEngine';
import {
  NeuralBlendError,
  requestAiFusionPlan,
  requestNeuralBlend,
} from '../utils/apiClient';
import { SafeImage } from './SafeImage';

interface AiFusionPanelProps {
  projectCovers: CoverAsset[];
  allCovers: CoverAsset[];
  metadata: ReleaseMetadata;
  aiConfigured: boolean;
  onSaveResult: (params: {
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
  onTransferToManual: (refs: AiFusionReferenceWeight[]) => void;
  onNotify: (message: string) => void;
}

const DEFAULT_ROLES: AiFusionRole[] = [
  'composition',
  'color-light',
  'style-texture',
  'subject',
  'atmosphere',
  'atmosphere',
];

const BAR_COLORS = [
  'bg-[#1D4ED8]',
  'bg-[#0F766E]',
  'bg-[#B45309]',
  'bg-[#6D28D9]',
  'bg-[#BE123C]',
  'bg-[#475569]',
];

export function AiFusionPanel({
  projectCovers,
  allCovers,
  metadata,
  aiConfigured,
  onSaveResult,
  onSendToCompare,
  onTransferToManual,
  onNotify,
}: AiFusionPanelProps) {
  const [poolScope, setPoolScope] = useState<'project' | 'all'>('project');
  const [refs, setRefs] = useState<AiFusionReferenceWeight[]>(() => {
    const src = projectCovers.length >= 2 ? projectCovers : allCovers;
    return src.slice(0, 2).map((c, idx) => ({
      coverId: c.id,
      weight: idx === 0 ? 55 : 45,
      role: DEFAULT_ROLES[idx] ?? 'atmosphere',
    }));
  });
  const [goal, setGoal] = useState('');
  const [blendMode, setBlendMode] = useState<'single' | 'series'>('single');
  const [planLoading, setPlanLoading] = useState(false);
  const [plan, setPlan] = useState<AiFusionPlanResponse | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  const [customPromptRu, setCustomPromptRu] = useState('');

  const [genLoading, setGenLoading] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [results, setResults] = useState<
    Array<NeuralBlendResultItem & { savedId?: string }>
  >([]);
  const [copiedKey, setCopiedKey] = useState<'ru' | 'en' | null>(null);

  const coverMap = useMemo(() => {
    const m = new Map<string, CoverAsset>();
    for (const c of allCovers) m.set(c.id, c);
    for (const c of projectCovers) m.set(c.id, c);
    return m;
  }, [allCovers, projectCovers]);

  const coverNameMap = useMemo(() => {
    const m = new Map<string, string>();
    coverMap.forEach((v, k) => m.set(k, v.name));
    return m;
  }, [coverMap]);

  // Keep refs pointing to existing covers when switching projects
  useEffect(() => {
    setRefs((prev) => {
      const valid = prev.filter((r) => coverMap.has(r.coverId));
      if (valid.length >= 2) return valid;
      const src = projectCovers.length >= 2 ? projectCovers : allCovers;
      const next = [...valid];
      for (const c of src) {
        if (next.length >= 2) break;
        if (!next.some((r) => r.coverId === c.id)) {
          next.push({
            coverId: c.id,
            weight: 50,
            role: DEFAULT_ROLES[next.length] ?? 'atmosphere',
          });
        }
      }
      return next;
    });
  }, [coverMap, projectCovers, allCovers]);

  const normalized = useMemo(() => normalizeAiFusionWeights(refs), [refs]);
  const localPrompts = useMemo(
    () => buildLocalAiFusionPrompts(refs, coverNameMap, goal),
    [refs, coverNameMap, goal]
  );

  const displayedPool = poolScope === 'project' ? projectCovers : allCovers;
  const selectedIds = useMemo(() => new Set(refs.map((r) => r.coverId)), [refs]);

  const handleToggleRef = (coverId: string) => {
    const exists = refs.some((r) => r.coverId === coverId);
    if (exists) {
      if (refs.length <= 2) {
        onNotify('Для AI Fusion нужно минимум 2 референсных изображения.');
        return;
      }
      setRefs((prev) => prev.filter((r) => r.coverId !== coverId));
      return;
    }
    if (refs.length >= MAX_AI_FUSION_REFS) {
      onNotify(`Максимум ${MAX_AI_FUSION_REFS} референсов за один AI Fusion запуск.`);
      return;
    }
    setRefs((prev) => {
      if (prev.some((r) => r.coverId === coverId) || prev.length >= MAX_AI_FUSION_REFS) {
        return prev;
      }
      return [
        ...prev,
        {
          coverId,
          weight: 35,
          role: DEFAULT_ROLES[prev.length] ?? 'atmosphere',
        },
      ];
    });
  };

  const handleEqualizeWeights = () => {
    setRefs((prev) => prev.map((r) => ({ ...r, weight: 50 })));
  };

  const handleCopyPrompt = async (lang: 'ru' | 'en') => {
    const text =
      lang === 'ru'
        ? customPromptRu.trim() || plan?.unifiedPromptRu || localPrompts.ru
        : plan?.unifiedPromptEn || localPrompts.en;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(lang);
      window.setTimeout(() => setCopiedKey(null), 1800);
      onNotify(`Промпт AI Fusion (${lang.toUpperCase()}) скопирован.`);
    } catch {
      onNotify('Не удалось скопировать промпт в буфер обмена.');
    }
  };

  const prepareBase64Images = async () => {
    const encoded: Array<{
      id: string;
      name: string;
      base64: string;
      mimeType: string;
      weight: number;
      role: AiFusionRole;
    }> = [];
    for (const item of normalized) {
      const cov = coverMap.get(item.coverId);
      if (!cov) continue;
      const compact = await imageToCompactBase64(cov.src, 768);
      encoded.push({
        id: cov.id,
        name: cov.name,
        base64: compact.base64,
        mimeType: compact.mimeType,
        weight: item.percent,
        role: item.role,
      });
    }
    return encoded;
  };

  const handleAnalyzePlan = async () => {
    if (normalized.length < 2) {
      onNotify('Выберите минимум 2 изображения.');
      return;
    }
    setPlanLoading(true);
    setPlanError(null);
    try {
      const images = await prepareBase64Images();
      const resp = await requestAiFusionPlan({
        images,
        goal,
        metadata,
      });
      setPlan(resp);
      setCustomPromptRu(resp.unifiedPromptRu);
      onNotify(`Анализ AI Fusion готов (${resp.modelUsed}).`);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Не удалось выполнить AI Fusion анализ.';
      setPlanError(msg);
    } finally {
      setPlanLoading(false);
    }
  };

  const handleGenerateAiFusion = async () => {
    if (normalized.length < 2) {
      onNotify('Выберите минимум 2 изображения.');
      return;
    }
    setGenLoading(true);
    setGenError(null);
    try {
      const images = await prepareBase64Images();
      const effectiveMode = normalized.length === 2 ? blendMode : 'single';
      const balanceB = normalized[1]?.percent ?? 50;
      const resp = await requestNeuralBlend({
        images,
        balance: balanceB,
        goal,
        mode: effectiveMode,
        transferMode: 'fuse',
        customPrompt: customPromptRu.trim() || plan?.unifiedPromptRu || '',
      });
      setResults(resp.items.map((item) => ({ ...item })));
      onNotify(`Создано вариантов AI Fusion: ${resp.items.length} (${resp.provider}).`);
    } catch (err) {
      if (err instanceof NeuralBlendError) {
        setGenError(err.message);
      } else {
        setGenError(
          err instanceof Error ? err.message : 'Нейро-слияние временно недоступно.'
        );
      }
    } finally {
      setGenLoading(false);
    }
  };

  const handleSaveOne = async (idx: number) => {
    const item = results[idx];
    if (!item || item.savedId) return;
    const parentIds = normalized.map((r) => r.coverId);
    const id = await onSaveResult({
      name: `ai_fusion_${normalized.length}refs_${idx + 1}.jpg`,
      dataUrl: item.dataUrl,
      prompt: customPromptRu.trim() || plan?.unifiedPromptRu || localPrompts.ru,
      coverText: '',
      textFree: true,
      sourceSize: Math.min(item.width || 1024, item.height || 1024),
      parentIds,
      generationMode: 'neural-blend',
    });
    if (typeof id === 'string') {
      setResults((prev) =>
        prev.map((r, i) => (i === idx ? { ...r, savedId: id } : r))
      );
      onNotify('Результат AI Fusion сохранён в проект со связью ко всем родителям.');
    }
  };

  const handleCompareSaved = () => {
    if (!onSendToCompare) return;
    const ids = results
      .map((r) => r.savedId)
      .filter((x): x is string => Boolean(x));
    const withParents = Array.from(
      new Set([...ids, ...normalized.slice(0, 2).map((r) => r.coverId)])
    );
    if (withParents.length >= 2) {
      onSendToCompare(withParents.slice(0, 4));
    }
  };

  const letters = 'ABCDEF';

  return (
    <div data-testid="ai-fusion-panel" className="space-y-5">
      {/* Honest separation banner */}
      <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[#0F1419]">
            <Sparkles className="w-4 h-4 text-[#1D4ED8] shrink-0" aria-hidden="true" />
            <span>Реальное AI Fusion слияние (отдельно от Canvas-слоёв)</span>
          </div>
          <p className="text-[12px] text-[#536471] leading-relaxed">
            Отправляет от 2 до 6 выбранных референсов с их ролями и весами влияния на серверную мультимодальную модель для создания нового цельного изображения. Мы никогда не выдаём локальное наложение Canvas за AI Fusion.
          </p>
        </div>
        <button
          type="button"
          data-testid="ai-fusion-transfer-manual-btn"
          onClick={() => onTransferToManual(refs)}
          disabled={refs.length < 2}
          className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
        >
          <Layers className="w-3.5 h-3.5" aria-hidden="true" />
          <span>В Manual Fusion</span>
          <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>

      {!aiConfigured && (
        <div className="bg-[#FFFFFF] border border-[#B45309]/40 rounded-lg px-4 py-3 flex items-start gap-2.5 text-[12px] text-[#B45309]">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-0.5 leading-relaxed">
            <div className="font-semibold">
              Серверный ключ GEMINI_API_KEY сейчас не настроен
            </div>
            <p className="text-[#536471]">
              Вы можете настроить веса и роли референсов, скопировать собранный RU/EN промпт для внешнего image-to-image генератора или перенести стек в офлайн-режим «Manual Fusion». Для запуска серверного анализа и генерации задайте переменную окружения <code className="font-mono text-[#0F1419]">GEMINI_API_KEY</code> на сервере.
            </p>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_400px] gap-5 items-start">
        {/* Left column: Active references + weights + roles + prompt + results */}
        <div className="space-y-5 min-w-0">
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold text-[#0F1419] tabular-nums">
                  Активные референсы · {normalized.length} / {MAX_AI_FUSION_REFS}
                </h2>
                <p className="text-[12px] text-[#536471]">
                  Укажите роль и силу визуального влияния каждого изображения — веса автоматически нормализуются к 100%.
                </p>
              </div>
              <button
                type="button"
                onClick={handleEqualizeWeights}
                className="h-8 px-2.5 text-[12px] font-medium text-[#536471] hover:text-[#0F1419] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer"
              >
                Выровнять веса
              </button>
            </div>

            {/* Proportional stacked influence bar */}
            {normalized.length > 0 && (
              <div className="space-y-1.5">
                <div className="w-full h-2.5 rounded-full overflow-hidden flex bg-[#EFF1F4]">
                  {normalized.map((item, idx) => (
                    <div
                      key={item.coverId}
                      style={{ width: `${item.percent}%` }}
                      className={`${BAR_COLORS[idx % BAR_COLORS.length]} transition-all`}
                      title={`${letters[idx] ?? idx + 1}: ${item.percent}%`}
                    />
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#536471] font-mono tabular-nums">
                  {normalized.map((item, idx) => (
                    <span key={item.coverId}>
                      {letters[idx] ?? idx + 1}: {item.percent}%
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Reference rows */}
            <div className="divide-y divide-[#DFE3E8]">
              {normalized.map((item, idx) => {
                const cov = coverMap.get(item.coverId);
                if (!cov) return null;
                return (
                  <div
                    key={item.coverId}
                    data-testid="ai-fusion-ref-row"
                    className="py-3 first:pt-1 last:pb-0 flex flex-col sm:flex-row sm:items-center gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0 sm:w-[210px] shrink-0">
                      <span className="w-6 h-6 rounded bg-[#0F1419] text-white text-[11px] font-bold flex items-center justify-center shrink-0 font-mono">
                        {letters[idx] ?? idx + 1}
                      </span>
                      <div className="w-11 h-11 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
                        <SafeImage
                          src={cov.src}
                          alt={cov.name}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-[#0F1419] truncate">
                          {cov.name}
                        </div>
                        <div className="text-[11px] text-[#536471] font-mono tabular-nums">
                          Влияние: {item.percent}%
                        </div>
                      </div>
                    </div>

                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-[165px_1fr] gap-2.5 items-center">
                      <select
                        data-testid={`ai-fusion-role-${idx}`}
                        aria-label={`Роль референса ${letters[idx] ?? idx + 1}`}
                        value={item.role}
                        onChange={(e) => {
                          const nextRole = e.target.value as AiFusionRole;
                          setRefs((prev) =>
                            prev.map((r) =>
                              r.coverId === item.coverId
                                ? { ...r, role: nextRole }
                                : r
                            )
                          );
                        }}
                        className="h-8 px-2 text-[12px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                      >
                        {AI_FUSION_ROLES.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label}
                          </option>
                        ))}
                      </select>

                      <input
                        type="range"
                        min={5}
                        max={100}
                        value={item.weight}
                        data-testid={`ai-fusion-weight-${idx}`}
                        aria-label={`Вес референса ${letters[idx] ?? idx + 1}`}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setRefs((prev) =>
                            prev.map((r) =>
                              r.coverId === item.coverId
                                ? { ...r, weight: val }
                                : r
                            )
                          );
                        }}
                        className="w-full accent-[#1D4ED8] cursor-pointer"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => handleToggleRef(item.coverId)}
                      disabled={refs.length <= 2}
                      title="Убрать референс"
                      aria-label={`Убрать ${cov.name}`}
                      className="self-end sm:self-center p-1.5 text-[#536471] hover:text-[#DC2626] disabled:opacity-30 cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>

            {/* Creative goal & actions */}
            <div className="pt-3 border-t border-[#DFE3E8] space-y-3">
              <div>
                <label
                  htmlFor="ai-fusion-goal"
                  className="block text-[12px] font-medium text-[#536471] mb-1"
                >
                  Художественная задача слияния (необязательно)
                </label>
                <textarea
                  id="ai-fusion-goal"
                  rows={2}
                  value={goal}
                  onChange={(e) => setGoal(e.target.value)}
                  placeholder="Например: объедини архитектуру из A со свечением и холодным хромом из B, мягкий утренний туман, без мелкого мусора"
                  className="w-full px-3 py-2 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-y"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2.5">
                {normalized.length === 2 ? (
                  <div
                    role="group"
                    aria-label="Количество вариантов AI Fusion"
                    className="inline-flex items-center p-0.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md"
                  >
                    <button
                      type="button"
                      onClick={() => setBlendMode('single')}
                      className={`h-7 px-2.5 text-[12px] font-medium rounded whitespace-nowrap cursor-pointer ${
                        blendMode === 'single'
                          ? 'bg-[#0F1419] text-white'
                          : 'text-[#536471] hover:text-[#0F1419]'
                      }`}
                    >
                      1 вариант
                    </button>
                    <button
                      type="button"
                      onClick={() => setBlendMode('series')}
                      className={`h-7 px-2.5 text-[12px] font-medium rounded whitespace-nowrap cursor-pointer ${
                        blendMode === 'series'
                          ? 'bg-[#0F1419] text-white'
                          : 'text-[#536471] hover:text-[#0F1419]'
                      }`}
                    >
                      Серия ×3 (25/50/75%)
                    </button>
                  </div>
                ) : (
                  <span className="text-[12px] text-[#536471]">
                    Мульти-референс: создаётся 1 цельная композиция по весам
                  </span>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="ai-fusion-plan-btn"
                    onClick={() => void handleAnalyzePlan()}
                    disabled={planLoading || normalized.length < 2}
                    className="inline-flex items-center gap-1.5 h-9 px-3.5 text-[12px] font-medium text-[#0F1419] bg-[#FFFFFF] hover:bg-[#F5F6F8] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
                  >
                    {planLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>Анализ референсов (AI)</span>
                  </button>

                  <button
                    type="button"
                    data-testid="ai-fusion-generate-btn"
                    onClick={() => void handleGenerateAiFusion()}
                    disabled={genLoading || normalized.length < 2}
                    className="inline-flex items-center gap-1.5 h-9 px-4 text-[13px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md whitespace-nowrap cursor-pointer disabled:opacity-45"
                  >
                    {genLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                    )}
                    <span>Запустить AI Fusion</span>
                  </button>
                </div>
              </div>

              {planError && (
                <p className="text-[12px] text-[#DC2626] bg-[#DC2626]/6 border border-[#DC2626]/25 rounded-md px-3 py-2">
                  {planError}
                </p>
              )}
              {genError && (
                <div className="text-[12px] text-[#DC2626] bg-[#DC2626]/6 border border-[#DC2626]/25 rounded-md px-3 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <span>{genError}</span>
                  <button
                    type="button"
                    onClick={() => onTransferToManual(refs)}
                    className="text-[12px] font-medium text-[#0F1419] underline whitespace-nowrap self-start sm:self-center cursor-pointer"
                  >
                    Собрать вручную в Manual Fusion →
                  </button>
                </div>
              )}
            </div>
          </section>

          {/* AI Plan Output (if run) OR Synthesized Offline Prompts */}
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-[#0F1419]">
                {plan
                  ? `План AI Fusion · ${plan.modelUsed}`
                  : 'Синтезированный промпт слияния (готов к запуску или копированию)'}
              </h3>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyPrompt('ru')}
                  className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded hover:bg-[#EFF1F4] cursor-pointer"
                >
                  {copiedKey === 'ru' ? (
                    <Check className="w-3 h-3 text-[#15803D]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>RU</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopyPrompt('en')}
                  className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded hover:bg-[#EFF1F4] cursor-pointer"
                >
                  {copiedKey === 'en' ? (
                    <Check className="w-3 h-3 text-[#15803D]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>EN</span>
                </button>
              </div>
            </div>

            {plan && (
              <div className="space-y-2.5 pb-3 border-b border-[#DFE3E8] text-[12px]">
                <p className="text-[#0F1419] leading-relaxed">{plan.summaryRu}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[#536471]">
                  <div>
                    <div className="font-semibold text-[#0F1419] mb-0.5">
                      Композиция
                    </div>
                    <p className="leading-relaxed">{plan.compositionPlan}</p>
                  </div>
                  <div>
                    <div className="font-semibold text-[#0F1419] mb-0.5">
                      Свет и атмосфера
                    </div>
                    <p className="leading-relaxed">{plan.lightingPlan}</p>
                  </div>
                </div>
                <div className="flex items-center gap-2 pt-1">
                  <span className="text-[11px] text-[#536471]">
                    Единая палитра:
                  </span>
                  {plan.palette.map((hex) => (
                    <span
                      key={hex}
                      className="inline-flex items-center gap-1 font-mono text-[11px] text-[#0F1419]"
                    >
                      <span
                        className="w-4 h-4 rounded-sm border border-[#DFE3E8]"
                        style={{ backgroundColor: hex }}
                      />
                      {hex}
                    </span>
                  ))}
                </div>
                {plan.warnings.length > 0 && (
                  <div className="text-[#B45309] space-y-0.5">
                    {plan.warnings.map((w, i) => (
                      <div key={i}>• {w}</div>
                    ))}
                  </div>
                )}
              </div>
            )}

            <textarea
              rows={4}
              value={customPromptRu || localPrompts.ru}
              onChange={(e) => setCustomPromptRu(e.target.value)}
              aria-label="Редактируемый промпт AI Fusion"
              className="w-full px-3 py-2 text-[12px] leading-relaxed text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-y"
            />
            {customPromptRu && (
              <button
                type="button"
                onClick={() => setCustomPromptRu('')}
                className="text-[11px] text-[#536471] hover:text-[#0F1419] cursor-pointer"
              >
                Сбросить к авто-промпту по весам
              </button>
            )}
          </section>

          {/* Generated AI Fusion Results */}
          {results.length > 0 && (
            <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#0F1419] tabular-nums">
                  Результаты AI Fusion · {results.length}
                </h3>
                {onSendToCompare && results.some((r) => r.savedId) && (
                  <button
                    type="button"
                    onClick={handleCompareSaved}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-md cursor-pointer"
                  >
                    <Scale className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Сравнить с исходниками</span>
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {results.map((item, idx) => (
                  <div
                    key={`${item.balance}-${idx}`}
                    className="border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]"
                  >
                    <div className="aspect-square bg-[#14171C]">
                      <SafeImage
                        src={item.dataUrl}
                        alt={`AI Fusion ${item.label}`}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="p-2.5 flex items-center justify-between gap-2 bg-[#FFFFFF]">
                      <div className="min-w-0">
                        <div className="text-[12px] font-medium text-[#0F1419] truncate">
                          {item.label}
                        </div>
                        <div className="text-[10px] text-[#536471] truncate">
                          {item.provider}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleSaveOne(idx)}
                        disabled={Boolean(item.savedId)}
                        className="inline-flex items-center gap-1 h-7 px-2.5 text-[11px] font-medium rounded bg-[#0F1419] text-white hover:bg-[#1F2937] disabled:bg-[#15803D] cursor-pointer shrink-0"
                      >
                        {item.savedId ? (
                          <>
                            <Check className="w-3 h-3" aria-hidden="true" />
                            <span>В проекте</span>
                          </>
                        ) : (
                          <>
                            <BookmarkPlus className="w-3 h-3" aria-hidden="true" />
                            <span>Сохранить</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Right column: Library picker to toggle 2–6 references */}
        <aside className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-[13px] font-semibold text-[#0F1419]">
              Добавить референсы
            </h3>
            <div className="inline-flex items-center p-0.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded">
              <button
                type="button"
                onClick={() => setPoolScope('project')}
                className={`h-6 px-2 text-[11px] font-medium rounded cursor-pointer ${
                  poolScope === 'project'
                    ? 'bg-[#0F1419] text-white'
                    : 'text-[#536471]'
                }`}
              >
                Проект ({projectCovers.length})
              </button>
              <button
                type="button"
                onClick={() => setPoolScope('all')}
                className={`h-6 px-2 text-[11px] font-medium rounded cursor-pointer ${
                  poolScope === 'all'
                    ? 'bg-[#0F1419] text-white'
                    : 'text-[#536471]'
                }`}
              >
                Все ({allCovers.length})
              </button>
            </div>
          </div>

          {displayedPool.length === 0 ? (
            <p className="text-[12px] text-[#536471] py-6 text-center">
              Нет изображений в выбранном источнике.
            </p>
          ) : (
            <div className="grid grid-cols-3 gap-2 max-h-[540px] overflow-y-auto pr-0.5">
              {displayedPool.map((cov) => {
                const activeIdx = refs.findIndex((r) => r.coverId === cov.id);
                const isSelected = selectedIds.has(cov.id);
                return (
                  <button
                    key={cov.id}
                    type="button"
                    data-testid={`ai-fusion-add-${cov.id}`}
                    aria-pressed={isSelected}
                    onClick={() => handleToggleRef(cov.id)}
                    title={cov.name}
                    className={`group relative aspect-square rounded-md overflow-hidden border text-left cursor-pointer ${
                      isSelected
                        ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/30'
                        : 'border-[#DFE3E8] hover:border-[#0F1419]'
                    }`}
                  >
                    <SafeImage
                      src={cov.src}
                      alt={cov.name}
                      className="w-full h-full object-cover"
                    />
                    <span
                      className={`absolute top-1 left-1 w-5 h-5 rounded text-[10px] font-bold flex items-center justify-center font-mono ${
                        isSelected
                          ? 'bg-[#1D4ED8] text-white'
                          : 'bg-[#0F1419]/65 text-white opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      {isSelected ? (
                        letters[activeIdx] ?? activeIdx + 1
                      ) : (
                        <Plus className="w-3 h-3" aria-hidden="true" />
                      )}
                    </span>
                    <span className="absolute inset-x-0 bottom-0 px-1 py-0.5 bg-[#0F1419]/70 text-white text-[9px] truncate">
                      {cov.name}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
