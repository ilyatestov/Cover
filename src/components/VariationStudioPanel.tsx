import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  GitBranch,
  Loader2,
  Scale,
  Sparkles,
  Square,
  Wand2,
} from 'lucide-react';
import type {
  ArtRecipe,
  CoverAsset,
  GenerationHistoryEntry,
  GenerationReproducibilityRecord,
  ProjectTypographySettings,
  ReleaseMetadata,
  VariationModeId,
} from '../types/cover';
import {
  VARIATION_MODES,
  buildReproducibilityRecord,
  buildVariationBatch,
  getVariationModeById,
} from '../utils/conceptEngine';
import {
  imageToCompactBase64,
  renderProceduralCover,
} from '../utils/canvasEngine';
import { buildCompliantCoverLines } from '../utils/coverRules';
import { requestRefineCover } from '../utils/apiClient';
import { SafeImage } from './SafeImage';

interface VariationResultItem {
  id: string;
  seed: number;
  label: string;
  modeId: VariationModeId;
  modeLabel: string;
  parentCoverId: string;
  parentCoverName: string;
  prompt: string;
  thumbUrl: string;
  fullDataUrl?: string;
  recipe: ArtRecipe;
  record: GenerationReproducibilityRecord;
  selected: boolean;
  isAiRaster: boolean;
}

interface VariationStudioPanelProps {
  projectId: string;
  projectCovers: CoverAsset[];
  allCovers: CoverAsset[];
  initialParentId?: string | null;
  metadata: ReleaseMetadata;
  typography: ProjectTypographySettings;
  aiConfigured: boolean;
  onStageRecipe: (recipe: ArtRecipe, prompt: string, record: GenerationReproducibilityRecord) => void;
  onSaveVariation: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
    letterSpacingPx?: number;
    parentIds: string[];
    seed?: number;
    sourceSize?: number;
    generationMode: 'variation' | 'refine';
    recipe?: ArtRecipe;
    recipeSnapshot?: Partial<ArtRecipe>;
    generationRecord: GenerationReproducibilityRecord;
  }) => Promise<string | void>;
  onRecordHistory: (entries: GenerationHistoryEntry[]) => void;
  onSendToCompare?: (ids: string[]) => void;
  onNotify: (message: string) => void;
}

export function VariationStudioPanel({
  projectId,
  projectCovers,
  allCovers,
  initialParentId,
  metadata,
  typography,
  aiConfigured,
  onStageRecipe,
  onSaveVariation,
  onRecordHistory,
  onSendToCompare,
  onNotify,
}: VariationStudioPanelProps) {
  const candidatePool = useMemo(() => {
    const seen = new Set<string>();
    const list: CoverAsset[] = [];
    for (const c of [...projectCovers, ...allCovers]) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      list.push(c);
    }
    return list;
  }, [projectCovers, allCovers]);

  const [parentId, setParentId] = useState<string>(
    initialParentId || projectCovers[0]?.id || candidatePool[0]?.id || ''
  );
  const [modeId, setModeId] = useState<VariationModeId>('keep-composition-new-style');
  const [count, setCount] = useState<1 | 2 | 4>(2);
  const [engine, setEngine] = useState<'local' | 'ai'>('local');
  const [customNote, setCustomNote] = useState('');
  const [results, setResults] = useState<VariationResultItem[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [errorText, setErrorText] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const cancelRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (initialParentId && candidatePool.some((c) => c.id === initialParentId)) {
      setParentId(initialParentId);
    }
  }, [initialParentId, candidatePool]);

  useEffect(() => {
    setResults([]);
    setErrorText(null);
    if (!candidatePool.some((c) => c.id === parentId)) {
      setParentId(projectCovers[0]?.id || candidatePool[0]?.id || '');
    }
  }, [projectId, projectCovers, candidatePool, parentId]);

  const parentCover = useMemo(
    () => candidatePool.find((c) => c.id === parentId) ?? null,
    [candidatePool, parentId]
  );

  const activeMode = useMemo(() => getVariationModeById(modeId), [modeId]);
  const safeLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);

  const handleCancel = () => {
    cancelRef.current = true;
    abortRef.current?.abort();
  };

  const handleGenerate = async () => {
    if (!parentCover) {
      onNotify('Выберите исходную обложку для создания вариаций.');
      return;
    }
    setIsRunning(true);
    setErrorText(null);
    cancelRef.current = false;
    setResults([]);

    const baseSeed = Math.floor(Math.random() * 700_000) + 1000;
    const builtItems: VariationResultItem[] = [];
    const historyEntries: GenerationHistoryEntry[] = [];

    try {
      if (engine === 'ai') {
        if (!aiConfigured) {
          setErrorText(
            'GEMINI_API_KEY не подключён на сервере. Переключитесь на «Локальный / мгновенно» — все 8 режимов вариаций работают офлайн.'
          );
          return;
        }
        const compact = await imageToCompactBase64(parentCover.src, 1024);
        for (let i = 0; i < count; i++) {
          if (cancelRef.current) break;
          setStatusText(`ИИ-вариация ${i + 1} из ${count}…`);
          const ac = new AbortController();
          abortRef.current = ac;
          const seed = baseSeed + i * 211;
          const instruction = [
            activeMode.aiInstructionRu,
            customNote.trim() ? `Дополнительно: ${customNote.trim()}` : '',
            count > 1 ? `Вариант ${i + 1} из ${count}: сделай отличное художественное решение.` : '',
          ]
            .filter(Boolean)
            .join(' ');
          try {
            const res = await requestRefineCover(
              {
                imageBase64: compact.base64,
                mimeType: compact.mimeType,
                instruction,
                mode: activeMode.refineMode,
                strength: activeMode.defaultStrength,
                preserveComposition: activeMode.preserveComposition,
                keepNoText: true,
              },
              ac.signal
            );
            const fallbackSpec = buildVariationBatch({
              parent: parentCover,
              modeId,
              count: 1,
              customNote,
              baseSeed: seed,
              typography,
            })[0];
            const itemRecipe: ArtRecipe = {
              ...fallbackSpec.recipe,
              seed,
              baseImageId: null,
              svgOverlay: null,
              generatedImageUrl: res.dataUrl,
              generatedSourceSize: Math.min(res.width || 1024, res.height || 1024),
              generatedProvider: res.provider,
              hasProviderBadge: Boolean(res.hasProviderBadge),
              moodLabel: `${activeMode.shortLabel} AI #${i + 1}`,
            };
            const record = buildReproducibilityRecord({
              originalPrompt: parentCover.prompt || parentCover.name,
              refinedPrompt: instruction,
              model: res.provider || 'Gemini Image',
              provider: 'server /api/refine-cover',
              seed,
              variationModeId: modeId,
              recipe: itemRecipe,
              parentCoverId: parentCover.id,
              parentCoverName: parentCover.name,
              extraParams: {
                engine: 'ai-img2img',
                strength: activeMode.defaultStrength,
                preserveComposition: activeMode.preserveComposition,
              },
            });
            const id = `var-ai-${Date.now()}-${i}`;
            const item: VariationResultItem = {
              id,
              seed,
              label: `${activeMode.shortLabel} AI #${i + 1}`,
              modeId,
              modeLabel: activeMode.label,
              parentCoverId: parentCover.id,
              parentCoverName: parentCover.name,
              prompt: instruction,
              thumbUrl: res.dataUrl,
              fullDataUrl: res.dataUrl,
              recipe: itemRecipe,
              record,
              selected: true,
              isAiRaster: true,
            };
            builtItems.push(item);
            setResults([...builtItems]);
            historyEntries.push({
              id: `h-${id}`,
              projectId,
              label: item.label,
              mode: 'ai-variation',
              thumbUrl: res.dataUrl.length < 180_000 ? res.dataUrl : undefined,
              record,
              recipe: itemRecipe,
            });
          } catch (err) {
            if (cancelRef.current) break;
            setErrorText(
              err instanceof Error
                ? `Остановлено на ${i + 1}/${count}: ${err.message}`
                : 'Не удалось получить ИИ-вариацию.'
            );
            break;
          }
        }
      } else {
        const specs = buildVariationBatch({
          parent: parentCover,
          modeId,
          count,
          customNote,
          baseSeed,
          typography,
        });
        for (let i = 0; i < specs.length; i++) {
          if (cancelRef.current) break;
          setStatusText(`Рендер вариации ${i + 1} из ${specs.length}…`);
          const spec = specs[i];
          const c = document.createElement('canvas');
          let thumbUrl = '';
          try {
            const baseSrc = spec.recipe.baseImageId ? parentCover.src : null;
            await renderProceduralCover(c, spec.recipe, metadata, baseSrc, 320);
            thumbUrl = c.toDataURL('image/jpeg', 0.8);
          } finally {
            c.width = 0;
            c.height = 0;
          }
          const record = buildReproducibilityRecord({
            originalPrompt: spec.originalPrompt,
            refinedPrompt: spec.refinedPromptRu,
            model: 'SLEEVE Canvas Variation v2',
            provider: 'Локальный движок (офлайн)',
            seed: spec.seed,
            variationModeId: spec.modeId,
            recipe: spec.recipe,
            parentCoverId: parentCover.id,
            parentCoverName: parentCover.name,
            extraParams: {
              engine: 'local-procedural',
              preserveComposition: activeMode.preserveComposition,
            },
          });
          const id = `var-${Date.now()}-${i}-${spec.seed}`;
          const item: VariationResultItem = {
            id,
            seed: spec.seed,
            label: spec.recipe.moodLabel,
            modeId: spec.modeId,
            modeLabel: spec.modeLabel,
            parentCoverId: parentCover.id,
            parentCoverName: parentCover.name,
            prompt: spec.refinedPromptRu,
            thumbUrl,
            recipe: spec.recipe,
            record,
            selected: true,
            isAiRaster: false,
          };
          builtItems.push(item);
          setResults([...builtItems]);
          historyEntries.push({
            id: `h-${id}`,
            projectId,
            label: `${spec.shortLabel} · ${spec.recipe.moodLabel}`,
            mode: 'variation',
            thumbUrl,
            record,
            recipe: spec.recipe,
          });
        }
      }

      if (historyEntries.length > 0) {
        onRecordHistory(historyEntries);
        onNotify(
          `Создано вариаций: ${historyEntries.length} (родитель: «${parentCover.name}»).`
        );
      }
    } finally {
      abortRef.current = null;
      setIsRunning(false);
      setStatusText('');
    }
  };

  const handleSaveSelected = async (openCompareAfter: boolean) => {
    const chosen = results.filter((r) => r.selected);
    if (chosen.length === 0 || !parentCover) return;
    setIsSaving(true);
    const savedIds: string[] = [];
    try {
      const baseSlug = parentCover.name.replace(/\.[^.]+$/, '').slice(0, 28);
      for (let i = 0; i < chosen.length; i++) {
        const item = chosen[i];
        let dataUrl = item.fullDataUrl ?? '';
        if (!dataUrl) {
          const out = document.createElement('canvas');
          try {
            const baseSrc = item.recipe.baseImageId ? parentCover.src : null;
            await renderProceduralCover(out, item.recipe, metadata, baseSrc, 1500);
            dataUrl = out.toDataURL('image/jpeg', 0.92);
          } finally {
            out.width = 0;
            out.height = 0;
          }
        }
        const isTextFree =
          item.isAiRaster ||
          item.recipe.typographyPlacement === 'none' ||
          (!item.recipe.includeArtist && !item.recipe.includeTitle) ||
          !safeLines.combined;
        const lines: string[] = [];
        if (!isTextFree) {
          if (item.recipe.includeArtist && safeLines.artistLine) lines.push(safeLines.artistLine);
          if (item.recipe.includeTitle && safeLines.titleLine) lines.push(safeLines.titleLine);
        }
        const name = `${baseSlug}_var_${item.seed}.jpg`;
        const trackingPx =
          !isTextFree && (item.recipe.textTrackingEm ?? 0) > 0.03
            ? Math.round((item.recipe.textTrackingEm ?? 0) * 100) / 10
            : 0;
        const createdId = await onSaveVariation({
          name,
          dataUrl,
          prompt: item.prompt,
          coverText: lines.join('\n'),
          textFree: isTextFree,
          letterSpacingPx: trackingPx,
          parentIds: [parentCover.id],
          seed: item.seed,
          sourceSize: item.isAiRaster ? item.recipe.generatedSourceSize ?? 1024 : 1500,
          generationMode: item.isAiRaster ? 'refine' : 'variation',
          recipe: { ...item.recipe },
          recipeSnapshot: { ...item.recipe },
          generationRecord: item.record,
        });
        if (typeof createdId === 'string') savedIds.push(createdId);
      }

      if (openCompareAfter && onSendToCompare && savedIds.length > 0) {
        onSendToCompare([parentCover.id, ...savedIds].slice(0, 6));
      } else {
        onNotify(`Сохранено в проект с привязкой к родителю: ${chosen.length} вариаций.`);
      }
    } catch {
      onNotify('Не удалось сохранить часть вариаций.');
    } finally {
      setIsSaving(false);
    }
  };

  if (candidatePool.length === 0) {
    return (
      <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-10 text-center text-[13px] text-[#536471]">
        Загрузите или сгенерируйте хотя бы одну обложку, чтобы создавать от неё вариации.
      </div>
    );
  }

  return (
    <div data-testid="variation-studio-panel" className="space-y-5">
      <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-5">
        {/* Step 1: Parent Cover picker */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[14px] font-semibold text-[#0F1419]">
              1. Исходное (родительское) изображение
            </h2>
            {parentCover && (
              <span className="inline-flex items-center gap-1 text-[12px] text-[#536471]">
                <GitBranch className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Связь сохранится с «{parentCover.name}»</span>
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {candidatePool.map((c) => {
              const active = c.id === parentId;
              return (
                <button
                  key={c.id}
                  type="button"
                  data-testid={`var-parent-${c.id}`}
                  onClick={() => setParentId(c.id)}
                  className={`inline-flex items-center gap-2 pl-1 pr-2.5 py-1 rounded-md border shrink-0 cursor-pointer ${
                    active
                      ? 'border-[#0F1419] bg-[#F5F6F8] text-[#0F1419]'
                      : 'border-[#DFE3E8] bg-[#FFFFFF] text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  <div className="w-9 h-9 rounded-[3px] overflow-hidden bg-[#14171C] shrink-0">
                    <SafeImage src={c.src} alt={c.name} className="w-full h-full object-cover" />
                  </div>
                  <span className="text-[12px] font-medium max-w-[130px] truncate whitespace-nowrap">
                    {c.name}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Step 2: 8 Variation modes */}
        <div className="pt-4 border-t border-[#DFE3E8] space-y-2.5">
          <h2 className="text-[14px] font-semibold text-[#0F1419]">
            2. Режим вариации (8 сценариев)
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {VARIATION_MODES.map((m) => {
              const active = modeId === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  data-testid={`var-mode-${m.id}`}
                  aria-pressed={active}
                  onClick={() => setModeId(m.id)}
                  className={`text-left p-3 rounded-md border transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0F1419] bg-[#F5F6F8]'
                      : 'border-[#DFE3E8] bg-[#FFFFFF] hover:bg-[#F5F6F8]/70'
                  }`}
                >
                  <div className="text-[13px] font-semibold text-[#0F1419] leading-snug">
                    {m.label}
                  </div>
                  <div className="text-[11px] text-[#536471] mt-0.5 leading-snug">
                    {m.description}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Step 3: Guidance, engine, count & run */}
        <div className="pt-4 border-t border-[#DFE3E8] space-y-3">
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_auto] gap-3 items-end">
            <div>
              <label
                htmlFor="variation-note-input"
                className="block text-[12px] font-medium text-[#536471] mb-1"
              >
                Уточнение для вариаций (необязательно)
              </label>
              <input
                id="variation-note-input"
                type="text"
                value={customNote}
                onChange={(e) => setCustomNote(e.target.value)}
                placeholder="Например: добавь холодный утренний туман и более контрастный силуэт"
                className="w-full h-9 px-3 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
            </div>

            <div>
              <span className="block text-[11px] font-medium text-[#536471] mb-1">
                Движок
              </span>
              <div className="inline-flex items-center border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]">
                <button
                  type="button"
                  onClick={() => {
                    setEngine('local');
                    setErrorText(null);
                  }}
                  className={`h-9 px-3 text-[12px] font-medium whitespace-nowrap cursor-pointer ${
                    engine === 'local'
                      ? 'bg-[#0F1419] text-white'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  Локально
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setEngine('ai');
                    setErrorText(null);
                  }}
                  className={`inline-flex items-center gap-1 h-9 px-3 text-[12px] font-medium whitespace-nowrap cursor-pointer ${
                    engine === 'ai'
                      ? 'bg-[#0F1419] text-white'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>ИИ img2img</span>
                </button>
              </div>
            </div>

            <div>
              <span className="block text-[11px] font-medium text-[#536471] mb-1">
                Количество
              </span>
              <div className="inline-flex items-center border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]">
                {([1, 2, 4] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    data-testid={`var-count-${n}`}
                    onClick={() => setCount(n)}
                    className={`h-9 w-9 text-[12px] font-mono tabular-nums cursor-pointer ${
                      count === n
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

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-[#536471]">
              {engine === 'ai'
                ? aiConfigured
                  ? 'Использует /api/refine-cover (Gemini Image) с передачей исходного изображения.'
                  : 'GEMINI_API_KEY не задан на сервере — доступен только локальный режим.'
                : 'Мгновенная генерация на Canvas 2D без лимитов и API-ключа.'}
            </span>

            {isRunning ? (
              <button
                type="button"
                onClick={handleCancel}
                className="inline-flex items-center gap-1.5 h-9 px-4 bg-[#DC2626] text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                <span>Остановить ({statusText || '…'})</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="var-generate-btn"
                onClick={() => void handleGenerate()}
                className="inline-flex items-center gap-2 h-9 px-5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-md whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-4 h-4" aria-hidden="true" />
                <span>Создать вариации ({count})</span>
              </button>
            )}
          </div>

          {errorText && (
            <p role="alert" className="text-[12px] text-[#DC2626] leading-snug">
              {errorText}
            </p>
          )}
        </div>
      </div>

      {/* Results grid */}
      {results.length > 0 && (
        <section
          data-testid="variation-results-grid"
          className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[14px] font-semibold text-[#0F1419] tabular-nums">
                Полученные вариации · {results.length}
              </h3>
              <p className="text-[12px] text-[#536471]">
                Родитель: «{parentCover?.name}» · режим «{activeMode.shortLabel}»
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="var-save-selected-btn"
                onClick={() => void handleSaveSelected(false)}
                disabled={isSaving || !results.some((r) => r.selected)}
                className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-50 text-white text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <BookmarkPlus className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>В проект ({results.filter((r) => r.selected).length})</span>
              </button>
              {onSendToCompare && (
                <button
                  type="button"
                  onClick={() => void handleSaveSelected(true)}
                  disabled={isSaving || !results.some((r) => r.selected)}
                  className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
                >
                  <Scale className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Сравнить с родителем</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {results.map((item) => (
              <div
                key={item.id}
                className={`rounded-md overflow-hidden border bg-[#F5F6F8] ${
                  item.selected ? 'border-[#1D4ED8]' : 'border-[#DFE3E8]'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onStageRecipe(item.recipe, item.prompt, item.record)}
                  className="block w-full aspect-square bg-[#14171C] overflow-hidden cursor-pointer"
                  title="Открыть на основной сцене"
                >
                  <img
                    src={item.thumbUrl}
                    alt={item.label}
                    className="w-full h-full object-cover"
                  />
                </button>
                <div className="p-2 bg-[#FFFFFF] space-y-1">
                  <label className="flex items-center justify-between gap-1.5 text-[11px] cursor-pointer">
                    <span className="inline-flex items-center gap-1.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={item.selected}
                        onChange={(e) =>
                          setResults((prev) =>
                            prev.map((x) =>
                              x.id === item.id ? { ...x, selected: e.target.checked } : x
                            )
                          )
                        }
                        className="accent-[#1D4ED8]"
                      />
                      <span className="font-medium text-[#0F1419] truncate">{item.label}</span>
                    </span>
                    <span className="font-mono tabular-nums text-[#536471] shrink-0">
                      #{item.seed}
                    </span>
                  </label>
                  <div className="text-[10px] text-[#536471] truncate">
                    ← {item.parentCoverName}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
