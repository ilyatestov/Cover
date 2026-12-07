import { useMemo, useState } from 'react';
import {
  Award,
  Check,
  Download,
  Loader2,
  Scale,
  Upload,
} from 'lucide-react';
import type {
  AiComparisonVerdict,
  CoverAsset,
  ReleaseMetadata,
} from '../types/cover';
import { buildCompliantCoverLines, rankCovers } from '../utils/coverRules';
import {
  exportImageAsCompliantJpg,
  formatBytes,
  imageToCompactBase64,
} from '../utils/canvasEngine';
import { requestAiCompareCovers } from '../utils/apiClient';
import { SafeImage } from './SafeImage';

interface CompareViewProps {
  covers: CoverAsset[];
  metadata: ReleaseMetadata;
  winnerId: string | null;
  onSetWinner: (id: string) => void;
  onInspectCover: (id: string) => void;
  onTriggerUpload: () => void;
  onNotify: (message: string) => void;
}

export function CompareView({
  covers,
  metadata,
  winnerId,
  onSetWinner,
  onInspectCover,
  onTriggerUpload,
  onNotify,
}: CompareViewProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    covers.slice(0, 4).map((c) => c.id)
  );
  const [abLeftId, setAbLeftId] = useState<string>(() => covers[0]?.id ?? '');
  const [abRightId, setAbRightId] = useState<string>(
    () => covers[1]?.id ?? covers[0]?.id ?? ''
  );
  const [splitPos, setSplitPos] = useState(50);
  const [verdict, setVerdict] = useState<AiComparisonVerdict | null>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const activeCovers = useMemo(() => {
    const valid = covers.filter((c) => selectedIds.includes(c.id));
    return valid.length >= 2 ? valid : covers.slice(0, Math.min(4, covers.length));
  }, [covers, selectedIds]);

  const ranked = useMemo(
    () => rankCovers(activeCovers, metadata),
    [activeCovers, metadata]
  );

  const leftCover = useMemo(
    () => activeCovers.find((c) => c.id === abLeftId) ?? activeCovers[0] ?? null,
    [activeCovers, abLeftId]
  );
  const rightCover = useMemo(
    () =>
      activeCovers.find((c) => c.id === abRightId) ??
      activeCovers[1] ??
      activeCovers[0] ??
      null,
    [activeCovers, abRightId]
  );

  const displayLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);

  const toggleCandidate = (id: string) => {
    setSelectedIds((prev) => {
      const current = prev.filter((item) => covers.some((c) => c.id === item));
      if (current.includes(id)) {
        if (current.length <= 2) return current;
        return current.filter((item) => item !== id);
      }
      if (current.length >= 6) {
        return [...current.slice(1), id];
      }
      return [...current, id];
    });
  };

  if (covers.length < 2) {
    return (
      <div className="max-w-[640px] mx-auto py-16 text-center space-y-4">
        <h1 className="text-[24px] font-bold text-[#0F1419]">
          Для выбора лучшей нужно минимум 2 обложки
        </h1>
        <p className="text-[14px] text-[#536471]">
          Загрузите несколько вариантов или создайте их в «Генераторе» и «Гибриде»,
          чтобы сравнить их по правилам модерации и читаемости в плейлисте.
        </p>
        <button
          type="button"
          onClick={onTriggerUpload}
          className="inline-flex items-center gap-2 h-10 px-5 bg-[#0F1419] text-white text-[13px] font-medium rounded-md hover:bg-[#1F2937] cursor-pointer"
        >
          <Upload className="w-4 h-4" aria-hidden="true" />
          <span>Загрузить варианты</span>
        </button>
      </div>
    );
  }

  const handleAiCompare = async () => {
    setAiError(null);
    setIsComparing(true);
    try {
      const payloadCovers = await Promise.all(
        activeCovers.map(async (c) => {
          const compact = await imageToCompactBase64(c.src, 560);
          const rankEntry = ranked.find((r) => r.coverId === c.id);
          return {
            id: c.id,
            name: c.name,
            base64: compact.base64,
            mimeType: compact.mimeType,
            width: c.metrics?.width ?? 0,
            height: c.metrics?.height ?? 0,
            ruleFailCount: rankEntry?.report.failCount ?? 0,
            coverText: c.textFree ? '' : c.coverText,
          };
        })
      );
      const res = await requestAiCompareCovers({
        covers: payloadCovers,
        metadata,
      });
      setVerdict(res);
      onNotify('ИИ сравнил выбранные обложки и определил лидера.');
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : 'Не удалось выполнить ИИ-сравнение.'
      );
    } finally {
      setIsComparing(false);
    }
  };

  const handleExportOne = async (cover: CoverAsset) => {
    setExportingId(cover.id);
    try {
      const baseName = [metadata.mainArtists.split(',')[0], metadata.releaseTitle]
        .filter(Boolean)
        .join('_');
      const res = await exportImageAsCompliantJpg(cover.src, baseName || cover.name, {
        targetSize: 3000,
        quality: 0.94,
      });
      onNotify(
        `Скачан мастер ${res.width}×${res.height} RGB JPG (${formatBytes(res.sizeBytes)}).`
      );
    } catch {
      onNotify('Ошибка при экспорте 3000×3000 JPG.');
    } finally {
      setExportingId(null);
    }
  };

  const winnerCover = covers.find((c) => c.id === winnerId) ?? null;

  return (
    <div className="max-w-[1160px] mx-auto space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Выбор лучшей обложки
          </h1>
          <p className="text-[14px] text-[#536471] mt-1">
            Сравните 2–6 кандидатов по правилам модерации, резкости, A/B шторке и миниатюре 64×64 px.
          </p>
        </div>

        <button
          type="button"
          onClick={handleAiCompare}
          disabled={isComparing}
          className="inline-flex items-center gap-2 h-10 px-4 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
        >
          {isComparing ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <Scale className="w-4 h-4" aria-hidden="true" />
          )}
          <span>
            {isComparing
              ? 'ИИ сравнивает…'
              : `ИИ-выбор лучшей (${activeCovers.length})`}
          </span>
        </button>
      </div>

      {/* Candidate selection bar */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] font-medium text-[#536471] mr-1">
          В сравнении:
        </span>
        {covers.map((c) => {
          const isChecked = activeCovers.some((item) => item.id === c.id);
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={isChecked}
              onClick={() => toggleCandidate(c.id)}
              className={`inline-flex items-center gap-2 h-9 pl-1.5 pr-3 rounded-md border text-[12px] font-medium whitespace-nowrap cursor-pointer ${
                isChecked
                  ? 'bg-[#FFFFFF] border-[#0F1419] text-[#0F1419]'
                  : 'bg-[#F5F6F8] border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              <span className="w-6 h-6 rounded-[3px] overflow-hidden bg-[#14171C] shrink-0 block">
                <SafeImage
                  src={c.src}
                  alt={c.name}
                  className="w-full h-full object-cover"
                />
              </span>
              <span className="max-w-[140px] truncate">{c.name}</span>
              {isChecked && <Check className="w-3.5 h-3.5 text-[#0F1419]" aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      {winnerCover && (
        <div
          data-testid="selected-winner-banner"
          className="flex flex-wrap items-center justify-between gap-4 p-4 bg-[#FFFFFF] border border-[#1D4ED8]/40 rounded-lg"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-12 h-12 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
              <SafeImage
                src={winnerCover.src}
                alt={winnerCover.name}
                className="w-full h-full object-cover"
              />
            </div>
            <div className="min-w-0">
              <div className="text-[12px] font-medium text-[#1D4ED8] flex items-center gap-1.5">
                <Award className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Финальная обложка релиза</span>
              </div>
              <div className="text-[14px] font-semibold text-[#0F1419] truncate">
                {winnerCover.name}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={() => handleExportOne(winnerCover)}
            disabled={exportingId === winnerCover.id}
            className="inline-flex items-center gap-2 h-9 px-4 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Скачать 3000×3000 JPG</span>
          </button>
        </div>
      )}

      {aiError && (
        <div
          role="alert"
          className="p-3.5 bg-[#FFFFFF] border border-[#DC2626]/40 rounded-md text-[13px] text-[#DC2626]"
        >
          {aiError}
        </div>
      )}

      {/* AI Comparison Verdict */}
      {verdict && (
        <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-6 space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2 pb-3 border-b border-[#DFE3E8]">
            <div>
              <h2 className="text-[16px] font-semibold text-[#0F1419]">
                ИИ-вердикт по кандидатам
              </h2>
              <p className="text-[13px] text-[#536471] mt-1 leading-relaxed">
                {verdict.summary}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onSetWinner(verdict.winnerId);
                onNotify('Рекомендованная ИИ обложка выбрана финальной.');
              }}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[12px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Award className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Принять выбор ИИ</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[...verdict.items]
              .sort((a, b) => a.rank - b.rank)
              .map((item) => {
                const c = covers.find((x) => x.id === item.coverId);
                if (!c) return null;
                const riskText =
                  item.moderationRisk === 'low'
                    ? 'Низкий риск'
                    : item.moderationRisk === 'medium'
                    ? 'Средний риск'
                    : 'Высокий риск';
                const riskColor =
                  item.moderationRisk === 'low'
                    ? 'text-[#15803D]'
                    : item.moderationRisk === 'medium'
                    ? 'text-[#B45309]'
                    : 'text-[#DC2626]';
                return (
                  <div
                    key={item.coverId}
                    className="flex gap-3.5 pt-3 border-t border-[#DFE3E8] first:border-t-0 md:nth-2:border-t-0"
                  >
                    <div className="w-16 h-16 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
                      <SafeImage
                        src={c.src}
                        alt={c.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-[13px] font-semibold text-[#0F1419] truncate">
                          #{item.rank} · {c.name}
                        </span>
                        <span className="text-[12px] font-mono tabular-nums text-[#0F1419] shrink-0">
                          {item.score}/100
                        </span>
                      </div>
                      <div className="text-[12px] text-[#536471]">
                        <span className={`font-medium ${riskColor}`}>{riskText}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{item.thumbnailNote}</span>
                      </div>
                      {item.strengths.length > 0 && (
                        <p className="text-[12px] text-[#0F1419]">
                          Плюсы: {item.strengths.join('; ')}
                        </p>
                      )}
                      {item.risks.length > 0 && (
                        <p className="text-[12px] text-[#B45309]">
                          Риски: {item.risks.join('; ')}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
          </div>
        </section>
      )}

      {/* A/B Split-Curtain & Mini-Thumbnail Row */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,360px)_1fr] gap-6 items-start">
        {leftCover && rightCover && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Шторка A / B
              </h2>
              <span className="text-[11px] font-mono tabular-nums text-[#536471]">
                {splitPos}% / {100 - splitPos}%
              </span>
            </div>

            <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8] select-none">
              <SafeImage
                src={rightCover.src}
                alt={rightCover.name}
                className="w-full h-full object-cover"
              />
              <div
                className="absolute inset-0 overflow-hidden"
                style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
              >
                <SafeImage
                  src={leftCover.src}
                  alt={leftCover.name}
                  className="w-full h-full object-cover"
                />
              </div>
              <div
                aria-hidden="true"
                className="absolute inset-y-0 w-0.5 bg-white shadow-md pointer-events-none"
                style={{ left: `${splitPos}%` }}
              />
              <span className="absolute top-2.5 left-2.5 text-[11px] font-mono text-white bg-black/60 px-2 py-0.5 rounded max-w-[44%] truncate">
                A: {leftCover.name}
              </span>
              <span className="absolute top-2.5 right-2.5 text-[11px] font-mono text-white bg-black/60 px-2 py-0.5 rounded max-w-[44%] truncate">
                B: {rightCover.name}
              </span>
            </div>

            <input
              type="range"
              aria-label="Положение шторки сравнения A и B"
              min={0}
              max={100}
              value={splitPos}
              onChange={(e) => setSplitPos(Number(e.target.value))}
              className="w-full"
            />

            <div className="grid grid-cols-2 gap-2">
              <select
                aria-label="Левая обложка A"
                value={leftCover.id}
                onChange={(e) => setAbLeftId(e.target.value)}
                className="h-9 px-2 text-[12px] text-[#0F1419] bg-[#FFFFFF] border border-[#DFE3E8] rounded-md cursor-pointer"
              >
                {activeCovers.map((c) => (
                  <option key={c.id} value={c.id}>
                    A: {c.name}
                  </option>
                ))}
              </select>

              <select
                aria-label="Правая обложка B"
                value={rightCover.id}
                onChange={(e) => setAbRightId(e.target.value)}
                className="h-9 px-2 text-[12px] text-[#0F1419] bg-[#FFFFFF] border border-[#DFE3E8] rounded-md cursor-pointer"
              >
                {activeCovers.map((c) => (
                  <option key={c.id} value={c.id}>
                    B: {c.name}
                  </option>
                ))}
              </select>
            </div>
          </section>
        )}

        {/* Right: Compliance Comparison Table + 64px Playlist Legibility Test */}
        <div className="space-y-6 min-w-0">
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg overflow-hidden">
            <div className="px-4 py-3.5 border-b border-[#DFE3E8] flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Рейтинг по правилам и качеству
              </h2>
              <span className="text-[12px] text-[#536471] whitespace-nowrap">
                От лучшего к худшему
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="border-b border-[#DFE3E8] text-[11px] font-medium text-[#536471]">
                    <th className="py-2.5 pl-4 pr-2">Обложка</th>
                    <th className="py-2.5 px-2 whitespace-nowrap">Статус</th>
                    <th className="py-2.5 px-2 text-right whitespace-nowrap">Резкость</th>
                    <th className="py-2.5 px-2 text-right whitespace-nowrap">Балл</th>
                    <th className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">Выбор</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#DFE3E8]">
                  {ranked.map((entry, idx) => {
                    const c = covers.find((x) => x.id === entry.coverId);
                    if (!c) return null;
                    const isWin = c.id === winnerId;
                    const statusColor =
                      entry.report.overall === 'pass'
                        ? 'text-[#15803D]'
                        : entry.report.failCount > 0
                        ? 'text-[#DC2626]'
                        : 'text-[#B45309]';
                    const statusLabel =
                      entry.report.overall === 'pass'
                        ? 'Готово'
                        : entry.report.failCount > 0
                        ? `${entry.report.failCount} ошиб.`
                        : `${entry.report.warnCount} замеч.`;
                    return (
                      <tr key={c.id} className="hover:bg-[#F5F6F8]/60">
                        <td className="py-3 pl-4 pr-2 min-w-[200px]">
                          <div className="flex items-center gap-2.5">
                            <span className="font-mono text-[11px] text-[#536471] tabular-nums w-4 shrink-0">
                              {idx + 1}.
                            </span>
                            <button
                              type="button"
                              onClick={() => onInspectCover(c.id)}
                              className="w-10 h-10 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0 cursor-pointer"
                              aria-label={`Открыть анализ ${c.name}`}
                            >
                              <SafeImage
                                src={c.src}
                                alt={c.name}
                                className="w-full h-full object-cover"
                              />
                            </button>
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => onInspectCover(c.id)}
                                className="font-medium text-[#0F1419] hover:text-[#1D4ED8] truncate max-w-[165px] block text-left cursor-pointer"
                              >
                                {c.name}
                              </button>
                              <div className="text-[11px] text-[#536471] truncate max-w-[175px] font-mono tabular-nums">
                                {c.metrics ? `${c.metrics.width}×${c.metrics.height}` : '—'}
                                {' · '}
                                <span className="font-sans">
                                  {c.textFree || !c.coverText.trim()
                                    ? 'Без текста'
                                    : c.coverText.replace(/\n/g, ' / ')}
                                </span>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className={`py-3 px-2 font-medium whitespace-nowrap ${statusColor}`}>
                          {statusLabel}
                        </td>
                        <td className="py-3 px-2 text-right font-mono text-[12px] tabular-nums text-[#536471] whitespace-nowrap">
                          {c.metrics ? `${Math.round(c.metrics.sharpnessScore)}` : '—'}
                        </td>
                        <td className="py-3 px-2 text-right font-mono text-[13px] font-semibold tabular-nums text-[#0F1419] whitespace-nowrap">
                          {entry.totalScore}
                        </td>
                        <td className="py-3 pl-2 pr-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              onSetWinner(c.id);
                              onNotify(`«${c.name}» выбрана финальной обложкой.`);
                            }}
                            aria-label={`Выбрать ${c.name} финальной`}
                            className={`h-8 px-3 text-[12px] font-medium rounded-md border whitespace-nowrap cursor-pointer ${
                              isWin
                                ? 'border-[#1D4ED8] text-[#1D4ED8] bg-[#1D4ED8]/8'
                                : 'border-[#DFE3E8] text-[#0F1419] hover:bg-[#EFF1F4]'
                            }`}
                          >
                            {isWin ? 'Финальная' : 'Выбрать'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Side-by-side 64x64 Playlist Test */}
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Тест в реальном плейлисте (64×64 px)
              </h2>
              <span className="text-[11px] text-[#536471]">
                Оценка силуэта и контраста
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {ranked.map((entry, idx) => {
                const c = covers.find((x) => x.id === entry.coverId);
                if (!c) return null;
                return (
                  <div
                    key={c.id}
                    className="flex items-center gap-3 py-1.5"
                  >
                    <div className="w-16 h-16 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
                      <SafeImage
                        src={c.src}
                        alt={c.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[13px] font-semibold text-[#0F1419] truncate">
                        {displayLines.titleLine || 'Название релиза'}
                      </div>
                      <div className="text-[12px] text-[#536471] truncate">
                        {displayLines.artistLine || 'Исполнитель'}
                      </div>
                      <div className="text-[11px] font-mono text-[#536471] tabular-nums mt-0.5 truncate">
                        #{idx + 1} · {c.name}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
