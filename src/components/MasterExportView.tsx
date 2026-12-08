import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Award,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Package,
  Scissors,
  Sparkles,
  Upload,
  XCircle,
} from 'lucide-react';
import type {
  CoverAsset,
  ReleaseMetadata,
  UpscaleMetadata,
} from '../types/cover';
import {
  buildCompliantCoverDataUrl,
  detectCoverBorderPercent,
  exportImageWithPreset,
  exportSizePack,
  formatBytes,
  imageToCompactBase64,
  renderMasterImageBytes,
} from '../utils/canvasEngine';
import {
  buildCompliantCoverLines,
  evaluateCoverModeration,
  resolveCoverTextStatus,
} from '../utils/coverRules';
import { EXPORT_PRESETS } from '../utils/exportPresets';
import type { ExportPresetId } from '../utils/exportPresets';
import { requestAiUpscaleDetailed } from '../utils/apiClient';
import {
  buildReleaseZipBytes,
  triggerZipDownload,
} from '../utils/releasePackExport';
import { SafeImage } from './SafeImage';
import { StorefrontMockupRow } from './StorefrontMockupRow';

interface MasterExportViewProps {
  projectName: string;
  covers: CoverAsset[];
  selectedCoverId: string | null;
  winnerId: string | null;
  metadata: ReleaseMetadata;
  externalUpscalerConfigured: boolean;
  aiConfigured: boolean;
  onSelectCover: (id: string) => void;
  onSetWinner: (id: string) => void;
  onUpdateCover: (id: string, patch: Partial<CoverAsset>) => void;
  onSaveMasterVersion: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
    textStatus?: CoverAsset['textStatus'];
    parentIds?: string[];
    sourceSize?: number;
    upscaledFrom?: UpscaleMetadata | null;
    generationMode?: 'editor' | 'refine';
  }) => Promise<string | void>;
  onOpenAnalyzer: (coverId: string) => void;
  onTriggerUpload: () => void;
  onNotify: (message: string) => void;
}

export function MasterExportView({
  projectName,
  covers,
  selectedCoverId,
  winnerId,
  metadata,
  externalUpscalerConfigured,
  aiConfigured,
  onSelectCover,
  onSetWinner,
  onUpdateCover,
  onSaveMasterVersion,
  onOpenAnalyzer,
  onTriggerUpload,
  onNotify,
}: MasterExportViewProps) {
  const activeCover = useMemo(() => {
    if (selectedCoverId) {
      const found = covers.find((c) => c.id === selectedCoverId);
      if (found) return found;
    }
    if (winnerId) {
      const win = covers.find((c) => c.id === winnerId);
      if (win) return win;
    }
    return covers[0] ?? null;
  }, [covers, selectedCoverId, winnerId]);

  const [format, setFormat] = useState<'jpeg' | 'png'>('jpeg');
  const [trimPercent, setTrimPercent] = useState(0);
  const [postGrain, setPostGrain] = useState(4);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [upscaleNotice, setUpscaleNotice] = useState<string | null>(null);

  useEffect(() => {
    setTrimPercent(0);
    setUpscaleNotice(null);
  }, [activeCover?.id]);

  const safeLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);

  const report = useMemo(() => {
    if (!activeCover) return null;
    return evaluateCoverModeration(activeCover, metadata);
  }, [activeCover, metadata]);

  const filenameBase = useMemo(() => {
    const joined = [metadata.mainArtists.split(',')[0]?.trim(), metadata.releaseTitle.trim()]
      .filter(Boolean)
      .join('_');
    return joined || activeCover?.name.replace(/\.[^.]+$/, '') || 'sleeve_master';
  }, [metadata.mainArtists, metadata.releaseTitle, activeCover?.name]);

  if (!activeCover || !report) {
    return (
      <div className="max-w-[1160px] mx-auto space-y-6">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Мастер-экспорт
          </h1>
          <p className="text-[14px] text-[#536471] mt-0.5">
            Финальная подготовка 3000×3000 sRGB, проверка требований площадок и сборка Release Pack (.zip).
          </p>
        </div>
        <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-10 text-center space-y-4">
          <p className="text-[14px] text-[#536471]">
            В проекте «{projectName}» пока нет обложек для экспорта.
          </p>
          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-2 h-9 px-4 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Загрузить обложку</span>
          </button>
        </div>
      </div>
    );
  }

  const nativeW =
    activeCover.resolutionInfo?.nativeWidth ??
    activeCover.upscaledFrom?.sourceWidth ??
    activeCover.sourceSize ??
    activeCover.metrics?.width ??
    0;
  const nativeH =
    activeCover.resolutionInfo?.nativeHeight ??
    activeCover.upscaledFrom?.sourceHeight ??
    activeCover.sourceSize ??
    activeCover.metrics?.height ??
    0;
  const workingW = activeCover.metrics?.width ?? activeCover.resolutionInfo?.workingWidth ?? 0;
  const workingH = activeCover.metrics?.height ?? activeCover.resolutionInfo?.workingHeight ?? 0;
  const nativeMin = Math.min(nativeW || workingW, nativeH || workingH);
  const ratioTo3000 = nativeMin > 0 ? 3000 / nativeMin : 1;
  const heavyUpscaleRisk = nativeMin > 0 && ratioTo3000 > 2.01;
  const textStatus = resolveCoverTextStatus(activeCover);
  const isWinner = activeCover.id === winnerId;
  const profileLabel =
    activeCover.metrics?.colorProfileName ??
    (activeCover.metrics?.colorSpace === 'CMYK'
      ? 'CMYK (требует конвертации)'
      : activeCover.metrics?.colorSpace === 'RGB'
      ? activeCover.metrics?.colorSpaceVerified
        ? 'RGB (проверено)'
        : 'RGB (неподтвержд. ICC)'
      : 'Неизвестно');

  const handleAutoDetectBorder = async () => {
    setBusyKey('trim');
    try {
      const res = await detectCoverBorderPercent(activeCover.src);
      if (res.recommendedTrimPercent > 0) {
        setTrimPercent(Math.min(12, res.recommendedTrimPercent));
        onNotify(`Рекомендуемая обрезка рамки: ${res.recommendedTrimPercent}%.`);
      } else {
        onNotify('Внешняя однотонная рамка не обнаружена.');
      }
    } catch {
      onNotify('Не удалось проверить края обложки.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportPreset = async (presetId: ExportPresetId) => {
    setBusyKey(`preset-${presetId}`);
    try {
      const res = await exportImageWithPreset(activeCover.src, filenameBase, presetId, {
        trimBorderPercent: trimPercent,
        postGrain,
        tryExternalUpscaler: externalUpscalerConfigured,
        format,
      });
      onNotify(
        `Скачан ${res.presetName}: ${res.width}×${res.height} sRGB ${format === 'png' ? 'PNG' : 'JPG'} (${formatBytes(res.sizeBytes)}).`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Ошибка экспорта пресета.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportZip = async () => {
    setBusyKey('zip');
    try {
      const [masterBytes, size1400Bytes, size640Bytes] = await Promise.all([
        renderMasterImageBytes(activeCover.src, {
          targetSize: 3000,
          trimBorderPercent: trimPercent,
          postGrain,
          format,
          quality: 0.94,
        }),
        renderMasterImageBytes(activeCover.src, {
          targetSize: 1400,
          trimBorderPercent: trimPercent,
          postGrain: 0,
          format,
          quality: 0.93,
        }),
        renderMasterImageBytes(activeCover.src, {
          targetSize: 640,
          trimBorderPercent: trimPercent,
          postGrain: 0,
          format,
          quality: 0.92,
        }),
      ]);
      const zipBytes = buildReleaseZipBytes({
        masterBytes,
        masterExt: format === 'png' ? 'png' : 'jpg',
        size1400Bytes,
        size640Bytes,
        cover: activeCover,
        metadata,
        report,
      });
      const dl = triggerZipDownload(zipBytes, filenameBase);
      onNotify(`Скачан Release Pack «${dl.filename}» (${formatBytes(dl.sizeBytes)}).`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Не удалось собрать ZIP-архив.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleExportSizePack = async () => {
    setBusyKey('pack');
    try {
      const files = await exportSizePack(activeCover.src, filenameBase, [3000, 1400, 640], {
        format,
        trimBorderPercent: trimPercent,
        postGrain,
      });
      onNotify(`Скачано ${files.length} файла (3000 / 1400 / 640 px).`);
    } catch {
      onNotify('Ошибка при скачивании пакета размеров.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveMasterToProject = async () => {
    setBusyKey('save-master');
    try {
      const built = await buildCompliantCoverDataUrl(activeCover.src, {
        targetSize: 3000,
        trimBorderPercent: trimPercent,
        postGrain,
        quality: 0.94,
        tryExternalUpscaler: externalUpscalerConfigured,
      });
      const base = activeCover.name.replace(/\.[^.]+$/, '');
      const name = `${base}_master_3000.jpg`;
      const newId = await onSaveMasterVersion({
        name,
        dataUrl: built.dataUrl,
        prompt: activeCover.prompt || `Мастер 3000×3000 из «${activeCover.name}»`,
        coverText: activeCover.coverText,
        textFree: textStatus === 'no-text',
        textStatus,
        parentIds: [activeCover.id],
        sourceSize: nativeMin || built.width,
        upscaledFrom: built.upscaledFrom,
        generationMode: 'editor',
      });
      if (typeof newId === 'string') {
        onSetWinner(newId);
      }
      onNotify(
        `Мастер «${name}» (${built.width}×${built.height}, ${formatBytes(built.sizeBytes)}) сохранён в проект и отмечен финальным.`
      );
    } catch {
      onNotify('Не удалось сохранить мастер 3000×3000.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAiUpscale = async () => {
    setBusyKey('ai-upscale');
    setUpscaleNotice(null);
    try {
      const compact = await imageToCompactBase64(activeCover.src, 1280);
      const res = await requestAiUpscaleDetailed({
        imageBase64: compact.base64,
        mimeType: compact.mimeType,
        targetSize: 3000,
        mode: externalUpscalerConfigured ? 'external' : aiConfigured ? 'gemini-enhance' : 'auto',
      });
      if (!res.ok) {
        setUpscaleNotice(res.error);
        onNotify(res.error);
        return;
      }
      const built = await buildCompliantCoverDataUrl(res.dataUrl, {
        targetSize: 3000,
        trimBorderPercent: trimPercent,
        postGrain,
        quality: 0.94,
      });
      const base = activeCover.name.replace(/\.[^.]+$/, '');
      const name = `${base}_ai_upscale_3000.jpg`;
      await onSaveMasterVersion({
        name,
        dataUrl: built.dataUrl,
        prompt: activeCover.prompt || `AI Upscale из «${activeCover.name}»`,
        coverText: activeCover.coverText,
        textFree: textStatus === 'no-text',
        textStatus,
        parentIds: [activeCover.id],
        sourceSize: nativeMin || workingW || 1024,
        upscaledFrom: {
          sourceWidth: nativeW || workingW || 1024,
          sourceHeight: nativeH || workingH || 1024,
          targetWidth: 3000,
          targetHeight: 3000,
          method: res.method,
          steps: 1,
          unsharpAmount: 0.2,
          grainAppliedAfter: postGrain > 0,
        },
        generationMode: 'refine',
      });
      onNotify(
        `AI Upscale готов (${res.provider ?? res.method}): сохранён «${name}» 3000×3000 px.`
      );
    } catch {
      const msg = 'Ошибка AI Upscale — используйте локальный многошаговый экспорт 3000×3000.';
      setUpscaleNotice(msg);
      onNotify(msg);
    } finally {
      setBusyKey(null);
    }
  };

  const overallColor =
    report.overall === 'pass'
      ? 'text-[#15803D]'
      : report.failCount > 0
      ? 'text-[#DC2626]'
      : 'text-[#B45309]';

  const overallLabel =
    report.overall === 'pass'
      ? 'Готово к загрузке'
      : report.failCount > 0
      ? `Есть ошибки (${report.failCount})`
      : `Есть замечания (${report.warnCount})`;

  return (
    <div className="max-w-[1160px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Мастер-экспорт
          </h1>
          <p className="text-[13px] text-[#536471] mt-0.5 tabular-nums">
            {projectName} · {report.profileName} ·{' '}
            <span className={`font-medium ${overallColor}`}>
              {overallLabel} ({report.score}/100)
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onSetWinner(activeCover.id)}
            disabled={isWinner}
            className={`inline-flex items-center gap-1.5 h-8 px-3 text-[12px] font-medium rounded-md border whitespace-nowrap cursor-pointer ${
              isWinner
                ? 'bg-[#EFF1F4] text-[#1D4ED8] border-[#DFE3E8] cursor-default'
                : 'bg-[#FFFFFF] text-[#0F1419] border-[#DFE3E8] hover:bg-[#F5F6F8]'
            }`}
          >
            <Award className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isWinner ? 'Финальная обложка проекта' : 'Выбрать финальной'}</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenAnalyzer(activeCover.id)}
            className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] text-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
          >
            <span>Открыть подробный анализ</span>
          </button>
        </div>
      </div>

      {/* Cover switcher */}
      {covers.length > 1 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {covers.map((c) => {
            const active = c.id === activeCover.id;
            const win = c.id === winnerId;
            return (
              <button
                key={c.id}
                type="button"
                onClick={() => onSelectCover(c.id)}
                className={`inline-flex items-center gap-2 pr-2.5 pl-1 py-1 rounded-md border shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#FFFFFF] border-[#0F1419] text-[#0F1419]'
                    : 'bg-[#FFFFFF] border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                <div className="w-7 h-7 rounded-[3px] overflow-hidden bg-[#14171C] shrink-0">
                  <SafeImage src={c.src} alt={c.name} className="w-full h-full object-cover" />
                </div>
                <span className="text-[12px] font-medium max-w-[130px] truncate whitespace-nowrap">
                  {c.name}
                </span>
                {win && (
                  <Award className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-label="Финальная" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Main grid */}
      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,1fr)_420px] gap-6 items-start">
        {/* Left: Artwork, Resolution Pipeline, Storefront Mockup & Checklist */}
        <div className="space-y-5">
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-[260px_1fr] gap-5 items-start">
              <div className="aspect-square w-full max-w-[260px] rounded-[4px] overflow-hidden bg-[#14171C]">
                <SafeImage
                  src={activeCover.src}
                  alt={activeCover.name}
                  className="w-full h-full object-cover"
                />
              </div>

              <div className="space-y-4 min-w-0">
                <div>
                  <h2 className="text-[16px] font-semibold text-[#0F1419] truncate">
                    {activeCover.name}
                  </h2>
                  <p className="text-[12px] text-[#536471] mt-1 tabular-nums">
                    {safeLines.artistLine || 'Артист не указан'}
                    {safeLines.titleLine ? ` · ${safeLines.titleLine}` : ''}
                    {activeCover.fileSizeBytes
                      ? ` · ${formatBytes(activeCover.fileSizeBytes)}`
                      : ''}
                  </p>
                </div>

                {/* 4-tier resolution pipeline */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-[#DFE3E8]">
                  <div>
                    <div className="text-[11px] text-[#536471]">Исходник</div>
                    <div className="text-[13px] font-mono font-semibold text-[#0F1419] tabular-nums mt-0.5">
                      {nativeW && nativeH ? `${nativeW}×${nativeH}` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#536471]">Рабочий</div>
                    <div className="text-[13px] font-mono font-semibold text-[#0F1419] tabular-nums mt-0.5">
                      {workingW && workingH ? `${workingW}×${workingH}` : '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#536471]">Превью</div>
                    <div className="text-[13px] font-mono font-semibold text-[#0F1419] tabular-nums mt-0.5">
                      640×640
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] text-[#536471]">Мастер</div>
                    <div className="text-[13px] font-mono font-semibold text-[#1D4ED8] tabular-nums mt-0.5">
                      3000×3000
                    </div>
                  </div>
                </div>

                {/* Verified color profile & text status */}
                <div className="pt-3 border-t border-[#DFE3E8] space-y-1.5 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#536471]">Цветовой профиль исходника</span>
                    <span className="font-medium text-[#0F1419] text-right">{profileLabel}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#536471]">Целевой профиль экспорта</span>
                    <span className="font-mono text-[#15803D] font-medium">sRGB IEC61966-2.1</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[#536471]">Статус текста</span>
                    <span className="font-medium text-[#0F1419]">
                      {textStatus === 'no-text'
                        ? 'Без текста (подтверждено)'
                        : textStatus === 'has-text'
                        ? 'Есть текст'
                        : 'Не проверено'}
                    </span>
                  </div>
                </div>

                {heavyUpscaleRisk && (
                  <div className="flex items-start gap-2 text-[12px] text-[#B45309] bg-[#B45309]/8 border border-[#B45309]/25 rounded-md px-3 py-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span className="leading-snug tabular-nums">
                      Исходник {nativeW}×{nativeH} px: экспорт в 3000×3000 потребует увеличения{' '}
                      <strong>{ratioTo3000.toFixed(1)}×</strong> (&gt;2×). Рекомендуется проверить
                      резкость или применить AI Upscale.
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Legal attestation inline */}
            <div className="pt-4 border-t border-[#DFE3E8] space-y-2.5">
              <div className="text-[12px] font-semibold text-[#0F1419]">
                Правовое подтверждение перед публикацией
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[12px]">
                {(
                  [
                    { key: 'ownsRights', label: 'Есть права на изображение' },
                    { key: 'noPlagiarism', label: 'Нет чужих брендов и плагиата' },
                    { key: 'personConsent', label: 'Согласие лиц (если есть)' },
                  ] as const
                ).map((item) => (
                  <label
                    key={item.key}
                    className="inline-flex items-start gap-2 text-[#0F1419] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(activeCover.attestation[item.key])}
                      onChange={(e) =>
                        onUpdateCover(activeCover.id, {
                          attestation: {
                            ...activeCover.attestation,
                            [item.key]: e.target.checked,
                          },
                        })
                      }
                      className="mt-0.5 accent-[#1D4ED8]"
                    />
                    <span className="leading-snug">{item.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Compact moderation summary list */}
            <div className="pt-4 border-t border-[#DFE3E8] space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="font-semibold text-[#0F1419]">
                  Готовность к модерации ({report.passedCount}/{report.totalCount})
                </span>
                <span className={`font-medium tabular-nums ${overallColor}`}>
                  {report.score}/100
                </span>
              </div>
              <div className="divide-y divide-[#DFE3E8]/70">
                {report.items.map((item) => {
                  const Icon =
                    item.status === 'pass'
                      ? CheckCircle2
                      : item.status === 'fail'
                      ? XCircle
                      : item.status === 'pending'
                      ? Clock
                      : AlertTriangle;
                  const iconColor =
                    item.status === 'pass'
                      ? 'text-[#15803D]'
                      : item.status === 'fail'
                      ? 'text-[#DC2626]'
                      : item.status === 'pending'
                      ? 'text-[#536471]'
                      : 'text-[#B45309]';
                  return (
                    <div
                      key={item.id}
                      className="py-1.5 flex items-center justify-between gap-3 text-[12px]"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0 text-[#0F1419]">
                        <Icon className={`w-3.5 h-3.5 shrink-0 ${iconColor}`} aria-hidden="true" />
                        <span className="truncate">{item.title}</span>
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-[#536471] shrink-0">
                        {item.actual}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Storefront surfaces preview */}
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5">
            <StorefrontMockupRow
              items={[{ cover: activeCover, rankIndex: 0 }]}
              titleLine={safeLines.titleLine}
              artistLine={safeLines.artistLine}
              winnerId={winnerId}
            />
          </div>
        </div>

        {/* Right: Master preparation & Export actions */}
        <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-5">
          {/* Format & Prep */}
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Параметры мастера
              </h2>
              <div className="inline-flex items-center border border-[#DFE3E8] rounded-md overflow-hidden bg-[#F5F6F8]">
                {(['jpeg', 'png'] as const).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    data-testid={`export-fmt-${fmt}`}
                    onClick={() => setFormat(fmt)}
                    className={`h-7 px-2.5 text-[11px] font-mono uppercase cursor-pointer ${
                      format === fmt
                        ? 'bg-[#0F1419] text-white'
                        : 'text-[#536471] hover:text-[#0F1419]'
                    }`}
                  >
                    {fmt === 'jpeg' ? 'JPG' : 'PNG'}
                  </button>
                ))}
              </div>
            </div>

            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-[#536471]">Обрезка внешней рамки</span>
                <span className="font-mono tabular-nums text-[#0F1419]">{trimPercent}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={12}
                value={trimPercent}
                onChange={(e) => setTrimPercent(Number(e.target.value))}
                className="w-full accent-[#1D4ED8]"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-[#536471]">Зерно после апскейла (anti-banding)</span>
                <span className="font-mono tabular-nums text-[#0F1419]">{postGrain}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={35}
                value={postGrain}
                onChange={(e) => setPostGrain(Number(e.target.value))}
                className="w-full accent-[#1D4ED8]"
              />
            </label>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleAutoDetectBorder()}
                disabled={busyKey !== null}
                className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {busyKey === 'trim' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Авто-рамка</span>
              </button>

              <button
                type="button"
                data-testid="export-ai-upscale-btn"
                onClick={() => void handleAiUpscale()}
                disabled={busyKey !== null}
                className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                {busyKey === 'ai-upscale' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>AI Upscale</span>
              </button>
            </div>

            {upscaleNotice && (
              <p className="text-[11px] leading-snug text-[#536471]">{upscaleNotice}</p>
            )}

            <button
              type="button"
              data-testid="export-save-master-btn"
              onClick={() => void handleSaveMasterToProject()}
              disabled={busyKey !== null}
              className="w-full inline-flex items-center justify-center gap-2 h-9 px-3 bg-[#FFFFFF] border border-[#0F1419] hover:bg-[#F5F6F8] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'save-master' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Award className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>Сохранить мастер 3000×3000 sRGB в проект</span>
            </button>
          </div>

          {/* Release Pack ZIP & Size pack */}
          <div className="pt-4 border-t border-[#DFE3E8] space-y-2.5">
            <h2 className="text-[13px] font-semibold text-[#0F1419]">
              Пакет релиза для дистрибьютора
            </h2>
            <button
              type="button"
              data-testid="export-zip-btn"
              onClick={() => void handleExportZip()}
              disabled={busyKey !== null}
              className="w-full inline-flex items-center justify-center gap-2 h-10 px-4 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'zip' ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Archive className="w-4 h-4" aria-hidden="true" />
              )}
              <span>Скачать Release Pack (.zip)</span>
            </button>
            <p className="text-[11px] text-[#536471] leading-snug">
              Внутри: 3000×3000 sRGB, 1400×1400, 640×640, отчёт модерации (.txt + .json) и рецепт
              генерации.
            </p>

            <button
              type="button"
              onClick={() => void handleExportSizePack()}
              disabled={busyKey !== null}
              className="w-full inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[12px] font-medium rounded-md cursor-pointer disabled:opacity-50"
            >
              {busyKey === 'pack' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Package className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>3 файла отдельно (3000 / 1400 / 640)</span>
            </button>
          </div>

          {/* 5 Platform presets */}
          <div className="pt-4 border-t border-[#DFE3E8] space-y-2">
            <h2 className="text-[13px] font-semibold text-[#0F1419]">
              Отдельные форматы и промо
            </h2>
            <div className="divide-y divide-[#DFE3E8]/70">
              {EXPORT_PRESETS.map((preset) => {
                const isBusy = busyKey === `preset-${preset.id}`;
                return (
                  <div
                    key={preset.id}
                    className="py-2 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-[#0F1419] truncate">
                        {preset.name}
                      </div>
                      <div className="text-[11px] text-[#536471] font-mono tabular-nums">
                        {preset.width}×{preset.height} · {preset.ratioLabel}
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid={`export-preset-${preset.id}`}
                      onClick={() => void handleExportPreset(preset.id)}
                      disabled={busyKey !== null}
                      className="inline-flex items-center gap-1 h-7 px-2.5 bg-[#FFFFFF] border border-[#DFE3E8] hover:bg-[#F5F6F8] text-[#0F1419] text-[11px] font-medium rounded whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      {isBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                      ) : (
                        <Download className="w-3 h-3" aria-hidden="true" />
                      )}
                      <span>{format === 'png' ? 'PNG' : 'JPG'}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
