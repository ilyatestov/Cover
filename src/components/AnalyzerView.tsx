import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Award,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  ScanEye,
  Scissors,
  Upload,
  Wand2,
} from 'lucide-react';
import type { CoverAsset, ReleaseMetadata, RuleStatus } from '../types/cover';
import { evaluateCoverModeration } from '../utils/coverRules';
import {
  exportImageAsCompliantJpg,
  formatBytes,
  imageToCompactBase64,
} from '../utils/canvasEngine';
import { requestAiModeration } from '../utils/apiClient';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';

interface AnalyzerViewProps {
  cover: CoverAsset | null;
  metadata: ReleaseMetadata;
  isWinner: boolean;
  onUpdateCover: (id: string, patch: Partial<CoverAsset>) => void;
  onSetWinner: (id: string) => void;
  onTriggerUpload: () => void;
  onNotify: (message: string) => void;
}

function StatusLabel({ status }: { status: RuleStatus }) {
  if (status === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#15803D] whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Ок</span>
      </span>
    );
  }
  if (status === 'warn') {
    return (
      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#B45309] whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Внимание</span>
      </span>
    );
  }
  if (status === 'fail') {
    return (
      <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#DC2626] whitespace-nowrap">
        <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
        <span>Ошибка</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-[12px] font-medium text-[#536471] whitespace-nowrap">
      <Clock className="w-3.5 h-3.5" aria-hidden="true" />
      <span>Ждёт ИИ</span>
    </span>
  );
}

export function AnalyzerView({
  cover,
  metadata,
  isWinner,
  onUpdateCover,
  onSetWinner,
  onTriggerUpload,
  onNotify,
}: AnalyzerViewProps) {
  const [showEdgeGuide, setShowEdgeGuide] = useState(false);
  const [trimPercent, setTrimPercent] = useState(0);
  const [isAiRunning, setIsAiRunning] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    setTrimPercent(0);
    setAiError(null);
  }, [cover?.id]);

  if (!cover) {
    return (
      <div className="max-w-[640px] mx-auto py-16 text-center space-y-4">
        <h1 className="text-[24px] font-bold text-[#0F1419]">
          Нет выбранной обложки для анализа
        </h1>
        <p className="text-[14px] text-[#536471]">
          Загрузите изображение JPG, PNG или WEBP, чтобы проверить соответствие
          правилам дистрибуции и подготовить мастер 3000×3000 RGB JPG.
        </p>
        <button
          type="button"
          onClick={onTriggerUpload}
          className="inline-flex items-center gap-2 h-10 px-5 bg-[#0F1419] text-white text-[13px] font-medium rounded-md hover:bg-[#1F2937] cursor-pointer"
        >
          <Upload className="w-4 h-4" aria-hidden="true" />
          <span>Загрузить обложку</span>
        </button>
      </div>
    );
  }

  const report = evaluateCoverModeration(cover, metadata);
  const m = cover.metrics;

  const overallText =
    report.overall === 'pass'
      ? 'Пройдено — готова к дистрибуции'
      : report.overall === 'fail'
      ? 'Отклонено — есть критические ошибки'
      : 'Есть замечания перед отправкой';
  const overallColor =
    report.overall === 'pass'
      ? 'text-[#15803D]'
      : report.overall === 'fail'
      ? 'text-[#DC2626]'
      : 'text-[#B45309]';

  const handleRunAiAudit = async () => {
    setAiError(null);
    setIsAiRunning(true);
    try {
      const compact = await imageToCompactBase64(cover.src, 896);
      const result = await requestAiModeration({
        imageBase64: compact.base64,
        mimeType: compact.mimeType,
        metadata,
        manualCoverText: cover.textFree ? '' : cover.coverText,
      });

      const patch: Partial<CoverAsset> = { aiAudit: result };
      // If OCR found text and user didn't enter custom text yet, populate it preserving exact spacing!
      if (result.hasTextOnCover && result.detectedTextExact.trim() && !cover.coverText.trim()) {
        patch.coverText = result.detectedTextExact.trim();
        patch.textFree = false;
      }
      onUpdateCover(cover.id, patch);
      onNotify('ИИ-проверка обложки завершена.');
    } catch (err) {
      setAiError(
        err instanceof Error ? err.message : 'Не удалось выполнить ИИ-осмотр.'
      );
    } finally {
      setIsAiRunning(false);
    }
  };

  const handleApplyTextFix = () => {
    if (!report.suggestedTextFix) return;
    onUpdateCover(cover.id, {
      coverText: report.suggestedTextFix,
      textFree: false,
    });
    onNotify('Текст приведён в соответствие с данными формы релиза.');
  };

  const handleAutoExport = async (targetSize = 3000) => {
    setIsExporting(true);
    try {
      const effectiveTrim =
        trimPercent > 0
          ? trimPercent
          : m && m.borderScore >= 62
          ? Math.max(2, Math.ceil(m.estimatedBorderPercent + 0.5))
          : 0;
      const baseName = [metadata.mainArtists.split(',')[0], metadata.releaseTitle]
        .filter(Boolean)
        .join('_');
      const result = await exportImageAsCompliantJpg(
        cover.src,
        baseName || cover.name,
        {
          targetSize,
          trimBorderPercent: effectiveTrim,
          quality: 0.94,
        }
      );
      onNotify(
        `Экспортирован ${result.width}×${result.height} RGB JPG (${formatBytes(result.sizeBytes)})${
          effectiveTrim > 0 ? `, край срезан на ${effectiveTrim}%` : ''
        }.`
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Не удалось экспортировать JPG.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  const previewScale = trimPercent > 0 ? 1 / (1 - (trimPercent * 2) / 100) : 1;

  return (
    <div className="max-w-[1160px] mx-auto space-y-6">
      {/* Header row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-[#0F1419] truncate">
            Анализ · {cover.name}
          </h1>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] mt-1">
            <span data-testid="moderation-overall-status" className={`font-semibold ${overallColor}`}>
              {overallText}
            </span>
            <span className="text-[#536471]" aria-hidden="true">·</span>
            <span className="text-[#536471] tabular-nums">
              {report.passedCount} из {report.totalCount} правил пройдено
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onSetWinner(cover.id)}
            className={`inline-flex items-center gap-1.5 h-9 px-3.5 text-[13px] font-medium rounded-md border whitespace-nowrap cursor-pointer ${
              isWinner
                ? 'bg-[#1D4ED8]/8 border-[#1D4ED8] text-[#1D4ED8]'
                : 'bg-[#FFFFFF] border-[#DFE3E8] text-[#0F1419] hover:bg-[#EFF1F4]'
            }`}
          >
            <Award className="w-4 h-4" aria-hidden="true" />
            <span>{isWinner ? 'Выбрана финальной' : 'Выбрать финальной'}</span>
          </button>

          <button
            type="button"
            onClick={handleRunAiAudit}
            disabled={isAiRunning}
            className="inline-flex items-center gap-2 h-9 px-4 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
          >
            {isAiRunning ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <ScanEye className="w-4 h-4" aria-hidden="true" />
            )}
            <span>{isAiRunning ? 'ИИ проверяет…' : 'ИИ-осмотр (бесплатно)'}</span>
          </button>
        </div>
      </div>

      {aiError && (
        <div
          role="alert"
          className="p-3.5 bg-[#FFFFFF] border border-[#DC2626]/40 rounded-md text-[13px] text-[#DC2626]"
        >
          {aiError}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,300px)_1fr] xl:grid-cols-[minmax(0,450px)_1fr] gap-6 xl:gap-8 items-start">
        {/* Left: Cover Inspection Stage & Master Exporter */}
        <div className="space-y-4">
          <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8]">
            <div
              className="w-full h-full transition-transform duration-150"
              style={{ transform: `scale(${previewScale})` }}
            >
              <SafeImage
                src={cover.src}
                alt={cover.name}
                className="w-full h-full object-cover"
              />
            </div>

            {showEdgeGuide && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
              >
                <div className="absolute inset-[2.5%] border-2 border-[#DC2626]/80" />
                <div className="absolute inset-[7%] border border-dashed border-white/75" />
                <div className="absolute bottom-2.5 left-3 text-[11px] font-mono text-white bg-black/65 px-2 py-0.5 rounded">
                  Красная зона: проверка рамок · Белая: поле текста
                </div>
              </div>
            )}
          </div>

          {cover.note && (
            <p className="text-[12px] text-[#536471] leading-relaxed">{cover.note}</p>
          )}

          {/* Auto-fix & Export controls */}
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[13px] font-semibold text-[#0F1419]">
                Авто-подготовка и экспорт
              </span>
              <button
                type="button"
                onClick={() => setShowEdgeGuide((v) => !v)}
                aria-pressed={showEdgeGuide}
                className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
              >
                {showEdgeGuide ? 'Скрыть сетку краёв' : 'Показать сетку краёв'}
              </button>
            </div>

            <label className="block space-y-1">
              <div className="flex items-center justify-between text-[12px] text-[#536471] tabular-nums">
                <span className="inline-flex items-center gap-1.5">
                  <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Срез внешней рамки</span>
                </span>
                <span className="font-mono">{trimPercent}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={12}
                step={0.5}
                value={trimPercent}
                onChange={(e) => setTrimPercent(Number(e.target.value))}
                className="w-full"
              />
            </label>

            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                onClick={() => handleAutoExport(3000)}
                disabled={isExporting}
                className="flex-1 inline-flex items-center justify-center gap-2 h-10 px-4 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-60 text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                <span>Экспорт 3000×3000 JPG</span>
              </button>
              <button
                type="button"
                onClick={() => handleAutoExport(4000)}
                disabled={isExporting}
                className="inline-flex items-center justify-center h-10 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] text-[#0F1419] border border-[#DFE3E8] text-[12px] font-mono tabular-nums rounded-md whitespace-nowrap cursor-pointer"
              >
                4000 px
              </button>
            </div>
            <p className="text-[11px] text-[#536471]">
              Автоматически кадрирует в 1:1, переводит в sRGB и сохраняет JPEG (94%).
            </p>
          </div>

          {m && m.palette.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono text-[#536471]">
              <span className="font-sans text-[#0F1419] font-medium">Палитра:</span>
              {m.palette.map((hex) => (
                <span key={hex} className="inline-flex items-center gap-1.5">
                  <span
                    className="w-3.5 h-3.5 rounded-[2px] border border-[#DFE3E8]"
                    style={{ backgroundColor: hex }}
                  />
                  {hex}
                </span>
              ))}
            </div>
          )}

          <StreamingPreview src={cover.src} alt={cover.name} metadata={metadata} />
        </div>

        {/* Right: Technical grid, Text Mismatch checker, Rule checklist, Legal */}
        <div className="space-y-6">
          {/* 4-column technical metrics strip */}
          <div className="grid grid-cols-2 xl:grid-cols-4 bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg divide-y xl:divide-y-0 sm:divide-x divide-[#DFE3E8]">
            <div className="p-3.5">
              <div className="text-[11px] text-[#536471]">Разрешение</div>
              <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-[#0F1419]">
                {m ? `${m.width}×${m.height}` : '…'}
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] text-[#536471]">Пропорции</div>
              <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-[#0F1419]">
                {m ? `${m.aspectRatio.toFixed(2)}:1` : '…'}
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] text-[#536471]">Формат / Цвет</div>
              <div className="mt-1 font-mono text-[14px] font-semibold text-[#0F1419]">
                {m
                  ? `${m.mimeType.replace('image/', '').replace('jpeg', 'JPG').toUpperCase()} · ${m.colorSpace}`
                  : '…'}
              </div>
            </div>
            <div className="p-3.5">
              <div className="text-[11px] text-[#536471]">Резкость</div>
              <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-[#0F1419]">
                {m ? `${Math.round(m.sharpnessScore)}/100` : '…'}
              </div>
            </div>
          </div>

          {/* Text Moderation Checker (highlighting SHAMONXE vs S H A M O N X E) */}
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="analyzer-cover-text"
                className="text-[14px] font-semibold text-[#0F1419]"
              >
                Текст на обложке (сверка с формой)
              </label>
              <label className="inline-flex items-center gap-2 text-[12px] text-[#536471] cursor-pointer">
                <input
                  type="checkbox"
                  checked={cover.textFree}
                  onChange={(e) =>
                    onUpdateCover(cover.id, { textFree: e.target.checked })
                  }
                  className="rounded border-[#DFE3E8]"
                />
                <span>На обложке нет текста</span>
              </label>
            </div>

            {!cover.textFree && (
              <>
                <textarea
                  id="analyzer-cover-text"
                  rows={2}
                  value={cover.coverText}
                  onChange={(e) =>
                    onUpdateCover(cover.id, { coverText: e.target.value })
                  }
                  placeholder="Введите текст так, как он написан на обложке, или нажмите «ИИ-осмотр» для авточтения"
                  className="w-full p-2.5 text-[14px] font-mono text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-none"
                />

                {report.spacedMismatch && (
                  <div
                    role="alert"
                    data-testid="spaced-mismatch-alert"
                    className="p-3 bg-[#DC2626]/5 border border-[#DC2626]/30 rounded-md space-y-2"
                  >
                    <div className="text-[13px] font-semibold text-[#DC2626]">
                      Обнаружено расхождение из-за разрядки пробелами
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[13px] font-mono">
                      <div>
                        <span className="font-sans text-[12px] text-[#536471] block">
                          На обложке
                        </span>
                        <span className="text-[#DC2626]">
                          {report.spacedMismatch.onCover}
                        </span>
                      </div>
                      <div>
                        <span className="font-sans text-[12px] text-[#536471] block">
                          В данных формы
                        </span>
                        <span className="text-[#15803D]">
                          {report.spacedMismatch.inForm}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {report.suggestedTextFix && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[12px] text-[#536471]">
                      Рекомендация:{' '}
                      <strong className="font-mono text-[#0F1419]">
                        {report.suggestedTextFix.replace(/\n/g, ' / ')}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={handleApplyTextFix}
                      className="inline-flex items-center gap-1.5 h-8 px-3 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
                    >
                      <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Исправить на {report.suggestedTextFix.split('\n')[0]}</span>
                    </button>
                  </div>
                )}
              </>
            )}
          </section>

          {/* AI Vision Summary if available */}
          {cover.aiAudit && (
            <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-[#0F1419]">
                  Заключение ИИ-модератора
                </h2>
                <span className="text-[11px] text-[#536471] font-mono tabular-nums">
                  OCR: {cover.aiAudit.detectedTextExact ? `«${cover.aiAudit.detectedTextExact}»` : 'текст не найден'}
                </span>
              </div>
              <p className="text-[13px] text-[#0F1419] leading-relaxed">
                {cover.aiAudit.summary}
              </p>
              {cover.aiAudit.artisticNote && (
                <p className="text-[13px] text-[#536471] leading-relaxed">
                  {cover.aiAudit.artisticNote}
                </p>
              )}
              {cover.aiAudit.recommendations.length > 0 && (
                <ul className="pt-1 space-y-1 text-[13px] text-[#536471] list-disc pl-5">
                  {cover.aiAudit.recommendations.map((rec, idx) => (
                    <li key={idx}>{rec}</li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {/* Rule-by-rule checklist table */}
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#DFE3E8] flex items-center justify-between">
              <h2 className="text-[14px] font-semibold text-[#0F1419]">
                Чек-лист правил дистрибуции
              </h2>
              <span className="text-[12px] font-mono tabular-nums text-[#536471]">
                Оценка {report.score}/100
              </span>
            </div>

            <ul className="divide-y divide-[#DFE3E8]">
              {report.items.map((item) => (
                <li key={item.id} className="px-5 py-3.5 space-y-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-[13px] font-semibold text-[#0F1419]">
                      {item.title}
                    </span>
                    <div className="flex items-center gap-3">
                      <span className="text-[12px] font-mono tabular-nums text-[#536471]">
                        {item.actual}
                      </span>
                      <StatusLabel status={item.status} />
                    </div>
                  </div>
                  <p className="text-[12px] text-[#536471] leading-relaxed">
                    {item.detail}
                  </p>
                </li>
              ))}
            </ul>
          </section>

          {/* Legal self-attestation */}
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-3">
            <h2 className="text-[14px] font-semibold text-[#0F1419]">
              Правовое подтверждение автора
            </h2>
            <div className="space-y-2.5 text-[13px] text-[#0F1419]">
              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cover.attestation.ownsRights}
                  onChange={(e) =>
                    onUpdateCover(cover.id, {
                      attestation: {
                        ...cover.attestation,
                        ownsRights: e.target.checked,
                      },
                    })
                  }
                  className="mt-0.5 rounded border-[#DFE3E8]"
                />
                <span>
                  Обложка куплена, нарисована или сфотографирована мной (есть права на публикацию).
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cover.attestation.noPlagiarism}
                  onChange={(e) =>
                    onUpdateCover(cover.id, {
                      attestation: {
                        ...cover.attestation,
                        noPlagiarism: e.target.checked,
                      },
                    })
                  }
                  className="mt-0.5 rounded border-[#DFE3E8]"
                />
                <span>
                  Нет плагиата, чужих обложек, их фрагментов, кадров кино и мультфильмов.
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cover.attestation.personConsent}
                  onChange={(e) =>
                    onUpdateCover(cover.id, {
                      attestation: {
                        ...cover.attestation,
                        personConsent: e.target.checked,
                      },
                    })
                  }
                  className="mt-0.5 rounded border-[#DFE3E8]"
                />
                <span>
                  Если в кадре есть человек, он осведомлён и согласен на публикацию изображения.
                </span>
              </label>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
