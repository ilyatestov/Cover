import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  GitBranch,
  History,
  Play,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import type { CoverAsset, GenerationHistoryEntry } from '../types/cover';
import { SafeImage } from './SafeImage';

type HistoryFilter = 'all' | 'concepts' | 'variations';

interface GenerationHistoryPanelProps {
  entries: GenerationHistoryEntry[];
  allCovers: CoverAsset[];
  onRestoreToStage: (entry: GenerationHistoryEntry) => void;
  onReplayExact: (entry: GenerationHistoryEntry) => void;
  onOpenVariationsFromCover?: (coverId: string) => void;
}

function formatDateTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

export function GenerationHistoryPanel({
  entries,
  allCovers,
  onRestoreToStage,
  onReplayExact,
  onOpenVariationsFromCover,
}: GenerationHistoryPanelProps) {
  const [filter, setFilter] = useState<HistoryFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(entries[0]?.id ?? null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const coverMap = useMemo(() => {
    const m = new Map<string, CoverAsset>();
    for (const c of allCovers) m.set(c.id, c);
    return m;
  }, [allCovers]);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      const isVar = Boolean(e.record.variationModeId || e.record.parentCoverId);
      if (filter === 'variations') return isVar;
      if (filter === 'concepts') return !isVar;
      return true;
    });
  }, [entries, filter]);

  const copyPrompt = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore clipboard restriction
    }
  };

  if (entries.length === 0) {
    return (
      <div
        data-testid="gen-history-empty"
        className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-10 text-center space-y-2"
      >
        <History className="w-6 h-6 text-[#536471] mx-auto" aria-hidden="true" />
        <p className="text-[14px] font-medium text-[#0F1419]">
          История генераций этого проекта пока пуста
        </p>
        <p className="text-[12px] text-[#536471] max-w-md mx-auto">
          Каждая генерация концепций или вариаций сохраняет исходный и уточнённый промпт, модель,
          провайдер, seed, параметры, референсы, родительское изображение и дату.
        </p>
      </div>
    );
  }

  return (
    <div data-testid="gen-history-panel" className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-[15px] font-semibold text-[#0F1419] tabular-nums">
            История генераций и воспроизводимость · {entries.length}
          </h2>
          <p className="text-[12px] text-[#536471]">
            Любой вариант можно вернуть на сцену или повторить с точным seed и параметрами.
          </p>
        </div>

        <div className="inline-flex items-center border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]">
          {(
            [
              { id: 'all', label: 'Все' },
              { id: 'concepts', label: 'Концепции' },
              { id: 'variations', label: 'Вариации' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={`h-7 px-2.5 text-[11px] font-medium whitespace-nowrap cursor-pointer ${
                filter === tab.id
                  ? 'bg-[#0F1419] text-white'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="text-[13px] text-[#536471] py-6 text-center">
          По выбранному фильтру записей нет.
        </p>
      ) : (
        <div className="divide-y divide-[#DFE3E8]">
          {filtered.map((entry) => {
            const rec = entry.record;
            const isExpanded = expandedId === entry.id;
            const savedCover = entry.savedCoverId ? coverMap.get(entry.savedCoverId) : undefined;
            const parentCover = rec.parentCoverId ? coverMap.get(rec.parentCoverId) : undefined;
            const thumbSrc = entry.thumbUrl || savedCover?.src || parentCover?.src || '';
            const refs = (rec.referenceIds ?? [])
              .map((rid) => coverMap.get(rid))
              .filter((x): x is CoverAsset => Boolean(x));

            const paramEntries = Object.entries(rec.parameters ?? {});

            return (
              <div
                key={entry.id}
                data-testid="gen-history-row"
                className="py-3.5 first:pt-1 last:pb-1 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <div className="w-12 h-12 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
                      {thumbSrc ? (
                        <SafeImage
                          src={thumbSrc}
                          alt={entry.label}
                          className="w-full h-full object-cover"
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                        <span className="text-[13px] font-semibold text-[#0F1419] truncate">
                          {entry.label}
                        </span>
                        {rec.variationModeLabel && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#1D4ED8] font-medium">
                            <GitBranch className="w-3 h-3" aria-hidden="true" />
                            <span>{rec.variationModeLabel}</span>
                          </span>
                        )}
                      </div>
                      <p className="text-[12px] text-[#536471] truncate mt-0.5">
                        {rec.originalPrompt}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-2 text-[11px] text-[#536471] font-mono tabular-nums mt-0.5">
                        <span>seed #{rec.seed ?? '—'}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">{rec.model}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">{formatDateTime(rec.createdAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onRestoreToStage(entry)}
                      className="inline-flex items-center gap-1 h-7 px-2.5 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] text-[#0F1419] text-[11px] font-medium rounded whitespace-nowrap cursor-pointer"
                    >
                      <RotateCcw className="w-3 h-3" aria-hidden="true" />
                      <span>Вернуть</span>
                    </button>
                    <button
                      type="button"
                      data-testid="gen-history-replay-btn"
                      onClick={() => onReplayExact(entry)}
                      className="inline-flex items-center gap-1 h-7 px-2.5 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[11px] font-medium rounded whitespace-nowrap cursor-pointer"
                    >
                      <Play className="w-3 h-3" aria-hidden="true" />
                      <span>Повторить точно</span>
                    </button>
                    {savedCover && onOpenVariationsFromCover && (
                      <button
                        type="button"
                        onClick={() => onOpenVariationsFromCover(savedCover.id)}
                        className="inline-flex items-center gap-1 h-7 px-2.5 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] text-[#1D4ED8] text-[11px] font-medium rounded whitespace-nowrap cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" aria-hidden="true" />
                        <span>Вариации</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setExpandedId(isExpanded ? null : entry.id)}
                      aria-expanded={isExpanded}
                      aria-label={isExpanded ? 'Скрыть паспорт генерации' : 'Показать паспорт генерации'}
                      className="inline-flex items-center justify-center w-7 h-7 border border-[#DFE3E8] rounded text-[#536471] hover:text-[#0F1419] cursor-pointer"
                    >
                      {isExpanded ? (
                        <ChevronUp className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                {isExpanded && (
                  <dl
                    data-testid="gen-reproducibility-details"
                    className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5 pt-2.5 pl-0 sm:pl-15 text-[12px] bg-[#F5F6F8] rounded-md p-3"
                  >
                    <div className="md:col-span-2">
                      <dt className="text-[11px] font-medium text-[#536471]">
                        Исходный промпт
                      </dt>
                      <dd className="text-[#0F1419] mt-0.5 leading-snug">
                        {rec.originalPrompt || '—'}
                      </dd>
                    </div>

                    <div className="md:col-span-2">
                      <div className="flex items-center justify-between gap-2">
                        <dt className="text-[11px] font-medium text-[#536471]">
                          Уточнённый промпт
                        </dt>
                        <button
                          type="button"
                          onClick={() =>
                            void copyPrompt(
                              entry.id,
                              rec.refinedPromptEn
                                ? `${rec.refinedPrompt}\n\nEN: ${rec.refinedPromptEn}`
                                : rec.refinedPrompt
                            )
                          }
                          className="inline-flex items-center gap-1 text-[11px] text-[#1D4ED8] hover:underline cursor-pointer"
                        >
                          {copiedId === entry.id ? (
                            <Check className="w-3 h-3" aria-hidden="true" />
                          ) : (
                            <Copy className="w-3 h-3" aria-hidden="true" />
                          )}
                          <span>{copiedId === entry.id ? 'Скопировано' : 'Копировать'}</span>
                        </button>
                      </div>
                      <dd className="text-[#0F1419] mt-0.5 leading-snug">
                        {rec.refinedPrompt}
                      </dd>
                      {rec.refinedPromptEn && (
                        <dd className="text-[11px] text-[#536471] font-mono mt-1 leading-snug">
                          EN: {rec.refinedPromptEn}
                        </dd>
                      )}
                    </div>

                    <div>
                      <dt className="text-[11px] font-medium text-[#536471]">Модель / Провайдер</dt>
                      <dd className="text-[#0F1419] mt-0.5">
                        {rec.model} · {rec.provider}
                      </dd>
                    </div>

                    <div>
                      <dt className="text-[11px] font-medium text-[#536471]">Seed / Дата создания</dt>
                      <dd className="text-[#0F1419] font-mono tabular-nums mt-0.5">
                        #{rec.seed ?? '—'} · <span className="font-sans">{formatDateTime(rec.createdAt)}</span>
                      </dd>
                    </div>

                    <div>
                      <dt className="text-[11px] font-medium text-[#536471]">
                        Родительское изображение
                      </dt>
                      <dd className="text-[#0F1419] mt-0.5">
                        {parentCover ? (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="w-4 h-4 rounded-[2px] overflow-hidden inline-block bg-[#14171C] align-middle">
                              <SafeImage
                                src={parentCover.src}
                                alt={parentCover.name}
                                className="w-full h-full object-cover"
                              />
                            </span>
                            <span>{parentCover.name}</span>
                          </span>
                        ) : rec.parentCoverName ? (
                          rec.parentCoverName
                        ) : (
                          'нет (первичная генерация)'
                        )}
                      </dd>
                    </div>

                    <div>
                      <dt className="text-[11px] font-medium text-[#536471]">
                        Исходные референсы
                      </dt>
                      <dd className="text-[#0F1419] mt-0.5">
                        {refs.length > 0
                          ? refs.map((r) => r.name).join(', ')
                          : rec.referenceIds.length > 0
                          ? `${rec.referenceIds.length} шт.`
                          : 'не использовались'}
                      </dd>
                    </div>

                    {paramEntries.length > 0 && (
                      <div className="md:col-span-2">
                        <dt className="text-[11px] font-medium text-[#536471]">
                          Параметры генерации
                        </dt>
                        <dd className="text-[11px] font-mono tabular-nums text-[#0F1419] mt-0.5 leading-relaxed">
                          {paramEntries.map(([k, v]) => `${k}=${String(v)}`).join(' · ')}
                        </dd>
                      </div>
                    )}
                  </dl>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
