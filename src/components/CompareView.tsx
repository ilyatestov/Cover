import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, WheelEvent as ReactWheelEvent } from 'react';
import {
  Award,
  Check,
  Download,
  EyeOff,
  Layers,
  Loader2,
  MoveHorizontal,
  RotateCcw,
  Scale,
  Shuffle,
  Sparkles,
  Trophy,
  Undo2,
  Upload,
} from 'lucide-react';
import type {
  AiComparisonVerdict,
  CoverAsset,
  ReleaseMetadata,
} from '../types/cover';
import {
  buildCompliantCoverLines,
  rankCovers,
  resolveCoverTextStatus,
} from '../utils/coverRules';
import { buildMetadataDiff } from '../utils/lineage';
import {
  generateTournamentPairs,
  tallyTournamentResults,
  type TournamentVote,
} from '../utils/tournament';
import {
  exportImageAsCompliantJpg,
  formatBytes,
  imageToCompactBase64,
} from '../utils/canvasEngine';
import { requestAiCompareCovers } from '../utils/apiClient';
import { SafeImage } from './SafeImage';
import { StorefrontMockupRow } from './StorefrontMockupRow';

type CompareMode = 'overview' | 'tournament';
type ZoomLevel = 1 | 2 | 4;

interface CompareViewProps {
  covers: CoverAsset[];
  metadata: ReleaseMetadata;
  winnerId: string | null;
  launchRequest?: { nonce: number; ids: string[] } | null;
  onSetWinner: (id: string) => void;
  onInspectCover: (id: string) => void;
  onRefineCover?: (id: string) => void;
  onBlendPair?: (leftId: string, rightId: string) => void;
  onTriggerUpload: () => void;
  onNotify: (message: string) => void;
}

const ZOOM_LEVELS: readonly ZoomLevel[] = [1, 2, 4];

function clampPan(val: number, zoom: ZoomLevel): number {
  if (zoom <= 1) return 0;
  const limit = ((zoom - 1) / (2 * zoom)) * 100;
  return Math.max(-limit, Math.min(limit, val));
}

export function CompareView({
  covers,
  metadata,
  winnerId,
  launchRequest,
  onSetWinner,
  onInspectCover,
  onRefineCover,
  onBlendPair,
  onTriggerUpload,
  onNotify,
}: CompareViewProps) {
  const [viewMode, setViewMode] = useState<CompareMode>('overview');
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    covers.slice(0, 4).map((c) => c.id)
  );
  const [abLeftId, setAbLeftId] = useState<string>(() => covers[0]?.id ?? '');
  const [abRightId, setAbRightId] = useState<string>(
    () => covers[1]?.id ?? covers[0]?.id ?? ''
  );
  const [splitPos, setSplitPos] = useState(50);
  const [abZoom, setAbZoom] = useState<ZoomLevel>(1);
  const [abPan, setAbPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [verdict, setVerdict] = useState<AiComparisonVerdict | null>(null);
  const [isComparing, setIsComparing] = useState(false);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // Blind tournament state
  const [tourSeed, setTourSeed] = useState<number>(() => (Date.now() % 99991) + 1);
  const [tourVotes, setTourVotes] = useState<TournamentVote[]>([]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const abStageRef = useRef<HTMLDivElement | null>(null);
  const dragModeRef = useRef<'split' | 'pan' | null>(null);
  const panStartRef = useRef<{ clientX: number; clientY: number; x: number; y: number }>({
    clientX: 0,
    clientY: 0,
    x: 0,
    y: 0,
  });
  const lastLaunchNonceRef = useRef<number | null>(null);

  // Sync candidate selection when sent from Generator batch series
  useEffect(() => {
    if (!launchRequest || launchRequest.nonce === lastLaunchNonceRef.current) return;
    lastLaunchNonceRef.current = launchRequest.nonce;
    const valid = launchRequest.ids
      .filter((id) => covers.some((c) => c.id === id))
      .slice(0, 6);
    if (valid.length >= 2) {
      setSelectedIds(valid);
      setAbLeftId(valid[0]);
      setAbRightId(valid[1]);
      setVerdict(null);
      setTourVotes([]);
      setViewMode('overview');
    }
  }, [launchRequest, covers]);

  const activeCovers = useMemo(() => {
    const valid = covers.filter((c) => selectedIds.includes(c.id));
    return valid.length >= 2 ? valid : covers.slice(0, Math.min(4, covers.length));
  }, [covers, selectedIds]);

  const activeIds = useMemo(() => activeCovers.map((c) => c.id), [activeCovers]);
  const activeIdsKey = useMemo(() => activeIds.join('|'), [activeIds]);

  // Reset tournament votes whenever the candidate pool changes
  useEffect(() => {
    setTourVotes([]);
  }, [activeIdsKey]);

  const tourPairs = useMemo(
    () => generateTournamentPairs(activeIds, tourSeed),
    [activeIds, tourSeed]
  );

  const currentPair = tourPairs[tourVotes.length] ?? null;
  const isTournamentDone = tourPairs.length > 0 && tourVotes.length >= tourPairs.length;

  const tourStandings = useMemo(
    () => (isTournamentDone ? tallyTournamentResults(activeIds, tourVotes) : []),
    [isTournamentDone, activeIds, tourVotes]
  );

  const castTournamentVote = useCallback(
    (side: 'left' | 'right') => {
      if (!currentPair) return;
      const chosenId = side === 'left' ? currentPair.leftId : currentPair.rightId;
      setTourVotes((prev) => {
        if (prev.length >= tourPairs.length) return prev;
        return [
          ...prev,
          {
            leftId: currentPair.leftId,
            rightId: currentPair.rightId,
            winnerId: chosenId,
          },
        ];
      });
    },
    [currentPair, tourPairs.length]
  );

  const handleRestartTournament = useCallback(() => {
    setTourSeed((prev) => ((prev * 1103515245 + 12345) >>> 0) % 99991 + 1);
    setTourVotes([]);
  }, []);

  // Keyboard shortcuts (1 / 2 or Left / Right arrows) while Blind Tournament is visible
  useEffect(() => {
    if (viewMode !== 'tournament' || !currentPair) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // Ignore while CompareView is hidden inside persistent tab container
      if (!rootRef.current || rootRef.current.offsetParent === null) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.key === '1' || e.key === 'ArrowLeft') {
        e.preventDefault();
        castTournamentVote('left');
      } else if (e.key === '2' || e.key === 'ArrowRight') {
        e.preventDefault();
        castTournamentVote('right');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [viewMode, currentPair, castTournamentVote]);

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
  const abDiffRows = useMemo(
    () => (leftCover && rightCover ? buildMetadataDiff(leftCover, rightCover, metadata) : []),
    [leftCover, rightCover, metadata]
  );

  const updateSplitFromClientX = useCallback((clientX: number) => {
    const el = abStageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPos(Math.round(Math.max(0, Math.min(100, pct))));
  }, []);

  const handleSetZoom = useCallback((nextZoom: ZoomLevel) => {
    setAbZoom(nextZoom);
    setAbPan((prev) => ({
      x: clampPan(prev.x, nextZoom),
      y: clampPan(prev.y, nextZoom),
    }));
  }, []);

  const handleResetAbView = useCallback(() => {
    setAbZoom(1);
    setAbPan({ x: 0, y: 0 });
    setSplitPos(50);
  }, []);

  const handleStagePointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      const el = abStageRef.current;
      if (!el) return;
      el.setPointerCapture(e.pointerId);
      if (abZoom > 1) {
        dragModeRef.current = 'pan';
        panStartRef.current = {
          clientX: e.clientX,
          clientY: e.clientY,
          x: abPan.x,
          y: abPan.y,
        };
      } else {
        dragModeRef.current = 'split';
        updateSplitFromClientX(e.clientX);
      }
    },
    [abZoom, abPan, updateSplitFromClientX]
  );

  const handleDividerPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      const el = abStageRef.current;
      if (!el) return;
      el.setPointerCapture(e.pointerId);
      dragModeRef.current = 'split';
      updateSplitFromClientX(e.clientX);
    },
    [updateSplitFromClientX]
  );

  const handleStagePointerMove = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      const mode = dragModeRef.current;
      if (!mode) return;
      if (mode === 'split') {
        updateSplitFromClientX(e.clientX);
        return;
      }
      const el = abStageRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const dxPct = ((e.clientX - panStartRef.current.clientX) / rect.width) * (100 / abZoom);
      const dyPct = ((e.clientY - panStartRef.current.clientY) / rect.height) * (100 / abZoom);
      setAbPan({
        x: clampPan(panStartRef.current.x + dxPct, abZoom),
        y: clampPan(panStartRef.current.y + dyPct, abZoom),
      });
    },
    [abZoom, updateSplitFromClientX]
  );

  const handleStagePointerUp = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragModeRef.current) return;
    dragModeRef.current = null;
    try {
      abStageRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer already released
    }
  }, []);

  const handleStageWheel = useCallback(
    (e: ReactWheelEvent<HTMLDivElement>) => {
      if (!e.ctrlKey && Math.abs(e.deltaY) < 4) return;
      e.preventDefault();
      const idx = ZOOM_LEVELS.indexOf(abZoom);
      if (e.deltaY < 0 && idx < ZOOM_LEVELS.length - 1) {
        handleSetZoom(ZOOM_LEVELS[idx + 1]);
      } else if (e.deltaY > 0 && idx > 0) {
        handleSetZoom(ZOOM_LEVELS[idx - 1]);
      }
    },
    [abZoom, handleSetZoom]
  );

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
          const compact = await imageToCompactBase64(c.src, 1024, 0.8);
          const rankEntry = ranked.find((r) => r.coverId === c.id);
          return {
            id: c.id,
            name: c.name,
            base64: compact.base64,
            mimeType: compact.mimeType,
            width: c.metrics?.width ?? 0,
            height: c.metrics?.height ?? 0,
            ruleFailCount: rankEntry?.report.failCount ?? 0,
            coverText: resolveCoverTextStatus(c) === 'has-text' ? c.coverText : '',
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
      const upscaleNote = res.upscaledFrom
        ? ` · апскейл с ${res.upscaledFrom.sourceWidth}×${res.upscaledFrom.sourceHeight}`
        : '';
      onNotify(
        `Скачан мастер ${res.width}×${res.height} RGB JPG (${formatBytes(res.sizeBytes)}${upscaleNote}).`
      );
    } catch {
      onNotify('Ошибка при экспорте 3000×3000 JPG.');
    } finally {
      setExportingId(null);
    }
  };

  const winnerCover = covers.find((c) => c.id === winnerId) ?? null;

  return (
    <div ref={rootRef} className="max-w-[1160px] mx-auto space-y-8">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
        <div>
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Выбор лучшей обложки
          </h1>
          <p className="text-[14px] text-[#536471] mt-1">
            Сравните 2–6 кандидатов по правилам, шторке A/B с зумом, миниатюре 64×64 или в слепом турнире.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="tablist"
            aria-label="Режим сравнения"
            className="inline-flex items-center p-1 bg-[#EFF1F4] border border-[#DFE3E8] rounded-md"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'overview'}
              data-testid="compare-overview-tab"
              onClick={() => setViewMode('overview')}
              className={`h-8 px-3 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                viewMode === 'overview'
                  ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              Обзор и A/B
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'tournament'}
              data-testid="compare-tournament-tab"
              onClick={() => setViewMode('tournament')}
              className={`inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                viewMode === 'tournament'
                  ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              <EyeOff className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Слепой турнир</span>
            </button>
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
                : `ИИ-выбор (${activeCovers.length})`}
            </span>
          </button>
        </div>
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

          <div className="flex flex-wrap items-center gap-2">
            {onRefineCover && (
              <button
                type="button"
                data-testid="winner-refine-btn"
                onClick={() => onRefineCover(winnerCover.id)}
                className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
                <span>Доработать (ИИ)</span>
              </button>
            )}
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
        </div>
      )}

      {/* Blind Pairwise Tournament Mode */}
      {viewMode === 'tournament' && (
        <section
          data-testid="blind-tournament-panel"
          className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 sm:p-6 space-y-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[16px] font-semibold text-[#0F1419]">
                  Слепой турнир
                </h2>
                <span className="text-[12px] font-mono tabular-nums text-[#536471]">
                  {isTournamentDone
                    ? `Завершено: ${tourPairs.length} из ${tourPairs.length}`
                    : `Раунд ${Math.min(tourVotes.length + 1, tourPairs.length)} из ${tourPairs.length}`}
                </span>
              </div>
              <p className="text-[13px] text-[#536471] mt-0.5">
                {isTournamentDone
                  ? 'Названия открыты. Итоговый рейтинг по проценту побед и личным встречам.'
                  : 'Названия скрыты, чтобы выбрать обложку по визуальному впечатлению. Можно нажимать клавиши 1 и 2.'}
              </p>
            </div>

            <div className="flex items-center gap-2">
              {!isTournamentDone && tourVotes.length > 0 && (
                <button
                  type="button"
                  onClick={() => setTourVotes((prev) => prev.slice(0, -1))}
                  className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
                >
                  <Undo2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Назад</span>
                </button>
              )}
              <button
                type="button"
                data-testid="tournament-restart-btn"
                onClick={handleRestartTournament}
                className="inline-flex items-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
              >
                <Shuffle className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isTournamentDone ? 'Новый турнир' : 'Перемешать'}</span>
              </button>
            </div>
          </div>

          {/* Progress bar */}
          <div className="w-full h-1.5 bg-[#EFF1F4] rounded-full overflow-hidden">
            <div
              className="h-full bg-[#1D4ED8] transition-all duration-200"
              style={{
                width: `${tourPairs.length > 0 ? Math.round((tourVotes.length / tourPairs.length) * 100) : 0}%`,
              }}
            />
          </div>

          {!isTournamentDone && currentPair && (() => {
            const pairLeft = activeCovers.find((c) => c.id === currentPair.leftId);
            const pairRight = activeCovers.find((c) => c.id === currentPair.rightId);
            if (!pairLeft || !pairRight) return null;
            return (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="space-y-3">
                  <button
                    type="button"
                    data-testid="tournament-pick-a"
                    onClick={() => castTournamentVote('left')}
                    className="group block w-full text-left cursor-pointer focus:outline-none"
                  >
                    <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8] group-hover:border-[#0F1419] transition-colors">
                      <SafeImage
                        src={pairLeft.src}
                        alt="Вариант A"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute top-3 left-3 text-[12px] font-mono font-semibold text-white bg-black/70 px-2.5 py-1 rounded">
                        Вариант A
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => castTournamentVote('left')}
                    className="w-full h-10 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md cursor-pointer"
                  >
                    Выбрать A (клавиша 1)
                  </button>
                </div>

                <div className="space-y-3">
                  <button
                    type="button"
                    data-testid="tournament-pick-b"
                    onClick={() => castTournamentVote('right')}
                    className="group block w-full text-left cursor-pointer focus:outline-none"
                  >
                    <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8] group-hover:border-[#0F1419] transition-colors">
                      <SafeImage
                        src={pairRight.src}
                        alt="Вариант B"
                        className="w-full h-full object-cover"
                      />
                      <span className="absolute top-3 left-3 text-[12px] font-mono font-semibold text-white bg-black/70 px-2.5 py-1 rounded">
                        Вариант B
                      </span>
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => castTournamentVote('right')}
                    className="w-full h-10 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md cursor-pointer"
                  >
                    Выбрать B (клавиша 2)
                  </button>
                </div>
              </div>
            );
          })()}

          {isTournamentDone && tourStandings.length > 0 && (() => {
            const top = tourStandings[0];
            const topCover = covers.find((c) => c.id === top.id);
            return (
              <div data-testid="tournament-results" className="space-y-5">
                {topCover && (
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 bg-[#F5F6F8] border border-[#DFE3E8] rounded-lg">
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="w-20 h-20 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
                        <SafeImage
                          src={topCover.src}
                          alt={topCover.name}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0">
                        <div className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#1D4ED8]">
                          <Trophy className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Победитель слепого турнира</span>
                        </div>
                        <div className="text-[16px] font-bold text-[#0F1419] truncate mt-0.5">
                          {topCover.name}
                        </div>
                        <div className="text-[12px] font-mono tabular-nums text-[#536471] mt-0.5">
                          Побед: {top.wins} из {top.matches} ({top.winRate}%)
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        data-testid="tournament-set-winner-btn"
                        onClick={() => {
                          onSetWinner(topCover.id);
                          onNotify(`«${topCover.name}» выбрана финальной обложкой по итогам турнира.`);
                        }}
                        className="inline-flex items-center gap-1.5 h-9 px-4 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md cursor-pointer"
                      >
                        <Award className="w-4 h-4" aria-hidden="true" />
                        <span>Сделать финальной</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onInspectCover(topCover.id)}
                        className="h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
                      >
                        Открыть анализ
                      </button>
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto border border-[#DFE3E8] rounded-md">
                  <table className="w-full text-left border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b border-[#DFE3E8] text-[11px] font-medium text-[#536471]">
                        <th className="py-2.5 pl-4 pr-2">Место</th>
                        <th className="py-2.5 px-2">Обложка</th>
                        <th className="py-2.5 px-2 text-right whitespace-nowrap">Победы</th>
                        <th className="py-2.5 px-2 text-right whitespace-nowrap">Пораж.</th>
                        <th className="py-2.5 px-2 text-right whitespace-nowrap">Винрейт</th>
                        <th className="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">Выбор</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#DFE3E8]">
                      {tourStandings.map((row, idx) => {
                        const c = covers.find((x) => x.id === row.id);
                        if (!c) return null;
                        const isWin = c.id === winnerId;
                        return (
                          <tr key={c.id} className="hover:bg-[#F5F6F8]/60">
                            <td className="py-2.5 pl-4 pr-2 font-mono text-[12px] tabular-nums text-[#536471]">
                              #{idx + 1}
                            </td>
                            <td className="py-2.5 px-2">
                              <div className="flex items-center gap-2.5">
                                <div className="w-10 h-10 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
                                  <SafeImage
                                    src={c.src}
                                    alt={c.name}
                                    className="w-full h-full object-cover"
                                  />
                                </div>
                                <span className="font-medium text-[#0F1419] truncate max-w-[220px]">
                                  {c.name}
                                </span>
                              </div>
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[#15803D] font-semibold">
                              {row.wins}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[#536471]">
                              {row.losses}
                            </td>
                            <td className="py-2.5 px-2 text-right font-mono tabular-nums text-[#0F1419]">
                              {row.winRate}%
                            </td>
                            <td className="py-2.5 pl-2 pr-4 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  onSetWinner(c.id);
                                  onNotify(`«${c.name}» выбрана финальной обложкой.`);
                                }}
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
              </div>
            );
          })()}
        </section>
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
      {viewMode === 'overview' && (
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,380px)_1fr] gap-6 items-start">
        {leftCover && rightCover && (
          <section className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Шторка A / B
              </h2>
              <div className="flex items-center gap-1">
                {ZOOM_LEVELS.map((z) => (
                  <button
                    key={z}
                    type="button"
                    data-testid={`ab-zoom-${z}`}
                    aria-pressed={abZoom === z}
                    onClick={() => handleSetZoom(z)}
                    className={`h-6 px-1.5 text-[11px] font-mono tabular-nums rounded border cursor-pointer ${
                      abZoom === z
                        ? 'bg-[#0F1419] text-white border-[#0F1419]'
                        : 'bg-[#FFFFFF] text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                    }`}
                  >
                    {z}×
                  </button>
                ))}
                {(abZoom > 1 || abPan.x !== 0 || abPan.y !== 0) && (
                  <button
                    type="button"
                    onClick={handleResetAbView}
                    title="Сбросить масштаб и сдвиг"
                    aria-label="Сбросить масштаб и сдвиг"
                    className="h-6 w-6 inline-flex items-center justify-center rounded border border-[#DFE3E8] bg-[#FFFFFF] text-[#536471] hover:text-[#0F1419] cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  </button>
                )}
              </div>
            </div>

            <div
              ref={abStageRef}
              data-testid="ab-curtain-stage"
              onPointerDown={handleStagePointerDown}
              onPointerMove={handleStagePointerMove}
              onPointerUp={handleStagePointerUp}
              onPointerCancel={handleStagePointerUp}
              onWheel={handleStageWheel}
              className={`relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8] select-none touch-none ${
                abZoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-ew-resize'
              }`}
            >
              <div
                className="w-full h-full will-change-transform"
                style={{
                  transform: `scale(${abZoom}) translate(${abPan.x}%, ${abPan.y}%)`,
                }}
              >
                <SafeImage
                  src={rightCover.src}
                  alt={rightCover.name}
                  className="w-full h-full object-cover pointer-events-none"
                />
              </div>
              <div
                className="absolute inset-0 overflow-hidden pointer-events-none"
                style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
              >
                <div
                  className="w-full h-full will-change-transform"
                  style={{
                    transform: `scale(${abZoom}) translate(${abPan.x}%, ${abPan.y}%)`,
                  }}
                >
                  <SafeImage
                    src={leftCover.src}
                    alt={leftCover.name}
                    className="w-full h-full object-cover pointer-events-none"
                  />
                </div>
              </div>
              {/* Vertical divider + wide drag grab bar */}
              <div
                data-testid="ab-curtain-handle"
                onPointerDown={handleDividerPointerDown}
                className="absolute inset-y-0 -ml-3.5 w-7 flex items-center justify-center cursor-ew-resize z-10"
                style={{ left: `${splitPos}%` }}
                aria-hidden="true"
              >
                <div className="w-0.5 h-full bg-white shadow-[0_0_6px_rgba(0,0,0,0.6)]" />
                <div className="absolute w-7 h-7 rounded-[4px] bg-white text-slate-900 border border-black/20 shadow-md flex items-center justify-center">
                  <MoveHorizontal className="w-3.5 h-3.5" />
                </div>
              </div>
              <span className="absolute top-2.5 left-2.5 text-[11px] font-mono text-white bg-black/65 px-2 py-0.5 rounded max-w-[44%] truncate pointer-events-none">
                A: {leftCover.name}
              </span>
              <span className="absolute top-2.5 right-2.5 text-[11px] font-mono text-white bg-black/65 px-2 py-0.5 rounded max-w-[44%] truncate pointer-events-none">
                B: {rightCover.name}
              </span>
              {abZoom > 1 && (
                <span className="absolute bottom-2.5 left-2.5 text-[10px] font-mono text-white bg-black/65 px-2 py-0.5 rounded pointer-events-none">
                  {abZoom}× · перетаскивайте фон для сдвига
                </span>
              )}
            </div>

            <div className="flex items-center gap-2">
              <input
                type="range"
                aria-label="Положение шторки сравнения A и B"
                min={0}
                max={100}
                value={splitPos}
                onChange={(e) => setSplitPos(Number(e.target.value))}
                className="w-full"
              />
              <span className="text-[11px] font-mono tabular-nums text-[#536471] whitespace-nowrap w-[66px] text-right">
                {splitPos}% / {100 - splitPos}%
              </span>
            </div>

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

            {onBlendPair && leftCover.id !== rightCover.id && (
              <button
                type="button"
                onClick={() => onBlendPair(leftCover.id, rightCover.id)}
                className="w-full inline-flex items-center justify-center gap-2 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#0F1419] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Создать гибрид «между» A и B</span>
              </button>
            )}

            {abDiffRows.length > 0 && (
              <div
                data-testid="ab-metadata-diff"
                className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg overflow-hidden"
              >
                <div className="px-3 py-2 border-b border-[#DFE3E8] text-[11px] font-semibold text-[#0F1419]">
                  Метаданные и происхождение (A / B)
                </div>
                <dl className="divide-y divide-[#DFE3E8] text-[11px]">
                  {abDiffRows.map((row) => (
                    <div
                      key={row.label}
                      className={`grid grid-cols-[90px_1fr_1fr] gap-2 px-3 py-1.5 ${
                        row.differs ? 'bg-[#F5F6F8]/70' : ''
                      }`}
                    >
                      <dt className="text-[#536471] truncate">{row.label}</dt>
                      <dd className="font-mono tabular-nums text-[#0F1419] truncate" title={row.valueA}>
                        {row.valueA}
                      </dd>
                      <dd className="font-mono tabular-nums text-[#0F1419] truncate" title={row.valueB}>
                        {row.valueB}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}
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
                              <div className="text-[11px] text-[#536471] truncate max-w-[195px] font-mono tabular-nums">
                                {c.metrics ? `${c.metrics.width}×${c.metrics.height}` : '—'}
                                {c.upscaledFrom ? (
                                  <span className="font-sans text-[#B45309]"> · Апскейл</span>
                                ) : null}
                                {' · '}
                                <span className="font-sans">
                                  {resolveCoverTextStatus(c) === 'no-text'
                                    ? 'Без текста'
                                    : resolveCoverTextStatus(c) === 'unknown'
                                    ? 'Текст не проверен'
                                    : c.coverText.trim()
                                    ? c.coverText.replace(/\n/g, ' / ')
                                    : 'Текст не заполнен'}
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

          {/* Interactive Streaming Storefront Mockups (64px list, dark shelf, light shelf, mobile player) */}
          <StorefrontMockupRow
            items={ranked
              .map((entry, idx) => {
                const c = covers.find((x) => x.id === entry.coverId);
                return c ? { cover: c, rankIndex: idx } : null;
              })
              .filter((x): x is { cover: CoverAsset; rankIndex: number } => x !== null)}
            titleLine={displayLines.titleLine}
            artistLine={displayLines.artistLine}
            winnerId={winnerId}
          />
        </div>
      </div>
      )}
    </div>
  );
}
