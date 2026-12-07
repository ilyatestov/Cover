import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowUpRight,
  Award,
  CheckCircle2,
  Clock,
  Download,
  Eraser,
  GitBranch,
  Layers,
  Loader2,
  Package,
  ScanEye,
  Scissors,
  SlidersHorizontal,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import type {
  ArtRecipe,
  CoverAsset,
  CoverTextStatus,
  HybridConfig,
  ReleaseMetadata,
  RuleStatus,
  UpscaleMetadata,
} from '../types/cover';
import { getDistributorProfile } from '../../shared/rulesProfiles';
import { evaluateCoverModeration, resolveCoverTextStatus } from '../utils/coverRules';
import {
  analyzeImagePixels,
  buildCompliantCoverDataUrl,
  detectCoverBorderPercent,
  exportImageWithPreset,
  exportSizePack,
  formatBytes,
  imageToCompactBase64,
  renderHybridCover,
  renderMasterImageBytes,
  renderProceduralCover,
} from '../utils/canvasEngine';
import {
  buildReleaseZipBytes,
  triggerZipDownload,
} from '../utils/releasePackExport';
import { EXPORT_PRESETS, getExportPreset } from '../utils/exportPresets';
import type { ExportPresetId } from '../utils/exportPresets';
import { getCoverAncestors, getCoverDescendants } from '../utils/lineage';
import { getExternalUpscaler } from '../utils/upscaleEngine';
import {
  requestAiModeration,
  requestAiUpscaleDetailed,
  requestCleanCover,
} from '../utils/apiClient';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';
import { RefineStudioPanel } from './RefineStudioPanel';

interface AnalyzerViewProps {
  cover: CoverAsset | null;
  covers?: CoverAsset[];
  metadata: ReleaseMetadata;
  isWinner: boolean;
  externalUpscalerConfigured?: boolean;
  aiConfigured?: boolean;
  refineLaunchNonce?: number;
  onUpdateCover: (id: string, patch: Partial<CoverAsset>) => void;
  onSaveNewVersion?: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText?: string;
    textFree?: boolean;
    textStatus?: CoverTextStatus;
    parentIds: string[];
    sourceSize: number;
    upscaledFrom?: UpscaleMetadata | null;
    generationMode?: 'refine' | 'local';
  }) => Promise<string | void>;
  onSetWinner: (id: string) => void;
  onSelectCover?: (id: string) => void;
  onOpenInHybrid?: (patch: Partial<HybridConfig>) => void;
  onOpenInGenerator?: (payload: {
    prompt?: string;
    recipe: Partial<ArtRecipe>;
    autoVariations?: boolean;
  }) => void;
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
  covers = [],
  metadata,
  isWinner,
  externalUpscalerConfigured = false,
  aiConfigured = false,
  refineLaunchNonce = 0,
  onUpdateCover,
  onSaveNewVersion,
  onSetWinner,
  onSelectCover,
  onOpenInHybrid,
  onOpenInGenerator,
  onTriggerUpload,
  onNotify,
}: AnalyzerViewProps) {
  const [showEdgeGuide, setShowEdgeGuide] = useState(false);
  const [showRefinePanel, setShowRefinePanel] = useState(false);
  const [trimPercent, setTrimPercent] = useState(0);
  const [postGrain, setPostGrain] = useState(0);
  const [exportPresetId, setExportPresetId] = useState<ExportPresetId>('master-3000');
  const [exportFormat, setExportFormat] = useState<'jpeg' | 'png'>('jpeg');
  const [isAiRunning, setIsAiRunning] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [isPacking, setIsPacking] = useState(false);
  const [isZipping, setIsZipping] = useState(false);
  const [busyAction, setBusyAction] = useState<'trim' | 'upscale' | 'ai-upscale' | 'clean' | 'autofix' | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  useEffect(() => {
    setTrimPercent(0);
    setPostGrain(0);
    setAiError(null);
  }, [cover?.id]);

  useEffect(() => {
    if (refineLaunchNonce > 0) {
      setShowRefinePanel(true);
    }
  }, [refineLaunchNonce]);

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

  const profile = getDistributorProfile(metadata.profileId);
  const report = evaluateCoverModeration(cover, metadata);
  const m = cover.metrics;
  const minRequiredSize = profile.technical.minSize;
  const needsUpscale = Boolean(m && (m.width < minRequiredSize || m.height < minRequiredSize));
  const needsBorderTrim = Boolean(
    trimPercent > 0 || (m && m.borderScore >= profile.quality.borderScoreWarn)
  );
  const canTryExternalUpscaler = externalUpscalerConfigured || Boolean(getExternalUpscaler());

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

  const currentTextStatus = resolveCoverTextStatus(cover);
  const rawOcrTranscript = cover.ocrRawText ?? cover.aiAudit?.detectedTextExact ?? '';

  const handleSetTextStatus = (nextStatus: CoverTextStatus) => {
    onUpdateCover(cover.id, {
      textStatus: nextStatus,
      textFree: nextStatus === 'no-text',
    });
  };

  const handleRunAiAudit = async () => {
    setAiError(null);
    setIsAiRunning(true);
    try {
      const compact = await imageToCompactBase64(cover.src, 1024, 0.85);
      const result = await requestAiModeration({
        imageBase64: compact.base64,
        mimeType: compact.mimeType,
        metadata,
        manualCoverText: currentTextStatus === 'has-text' ? cover.coverText : '',
      });

      // Preserve verbatim raw OCR string (exact spaces, double spaces, line breaks — NO .trim()!).
      // If text status was still `unknown`, promote it honestly based on visual detection.
      const patch: Partial<CoverAsset> = {
        aiAudit: result,
        ocrRawText: result.detectedTextExact,
      };
      if (currentTextStatus === 'unknown') {
        const detected =
          Boolean(result.hasTextOnCover) || result.detectedTextExact.replace(/\s+/g, '').length > 0;
        patch.textStatus = detected ? 'has-text' : 'no-text';
        patch.textFree = !detected;
      }
      onUpdateCover(cover.id, patch);
      onNotify('ИИ-осмотр логотипов, кадров кино и ограничений завершён.');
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
      textStatus: 'has-text',
      textFree: false,
      letterSpacingPx: 0,
    });
    onNotify('Текст приведён в соответствие с данными формы релиза.');
  };

  const handleFixTrimBorder = async () => {
    if (!m) return;
    const effectiveTrim =
      trimPercent > 0
        ? trimPercent
        : Math.max(2, Math.min(12, Math.ceil((m.estimatedBorderPercent || 2) + 0.5)));
    setBusyAction('trim');
    try {
      const targetSize = Math.max(m.width, m.height);
      const built = await buildCompliantCoverDataUrl(cover.src, {
        targetSize,
        trimBorderPercent: effectiveTrim,
        quality: Math.max(0.94, profile.technical.exportJpgQuality),
        postGrain: 0,
        tryExternalUpscaler: false,
      });
      const nextMetrics = await analyzeImagePixels(
        built.dataUrl,
        'image/jpeg',
        built.sizeBytes
      );
      onUpdateCover(cover.id, {
        src: built.dataUrl,
        mimeType: 'image/jpeg',
        fileSizeBytes: built.sizeBytes,
        metrics: nextMetrics,
        upscaledFrom: cover.upscaledFrom ?? built.upscaledFrom,
      });
      setTrimPercent(0);
      onNotify(`Рамка обрезана на ${effectiveTrim}% с каждой стороны (${built.width}×${built.height} RGB JPG).`);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Не удалось обрезать рамку.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleFixUpscale = async () => {
    if (!m) return;
    setBusyAction('upscale');
    try {
      const effectiveTrim =
        trimPercent > 0
          ? trimPercent
          : m.borderScore >= profile.quality.borderScoreFail
          ? Math.max(2, Math.ceil(m.estimatedBorderPercent + 0.5))
          : 0;
      const built = await buildCompliantCoverDataUrl(cover.src, {
        targetSize: minRequiredSize,
        trimBorderPercent: effectiveTrim,
        quality: Math.max(0.94, profile.technical.exportJpgQuality),
        postGrain,
        tryExternalUpscaler: canTryExternalUpscaler,
      });
      const nextMetrics = await analyzeImagePixels(
        built.dataUrl,
        'image/jpeg',
        built.sizeBytes
      );
      const trueNativeW =
        cover.resolutionInfo?.nativeWidth ??
        cover.upscaledFrom?.sourceWidth ??
        cover.sourceSize ??
        m.width;
      const trueNativeH =
        cover.resolutionInfo?.nativeHeight ??
        cover.upscaledFrom?.sourceHeight ??
        cover.sourceSize ??
        m.height;
      const trueNativeMin = Math.max(1, Math.min(trueNativeW, trueNativeH));
      const upMethod = built.upscaledFrom?.method ?? 'multi-step-unsharp';
      const nextUpscaled: UpscaleMetadata = built.upscaledFrom
        ? {
            ...built.upscaledFrom,
            sourceWidth: trueNativeW,
            sourceHeight: trueNativeH,
          }
        : {
            sourceWidth: trueNativeW,
            sourceHeight: trueNativeH,
            targetWidth: built.width,
            targetHeight: built.height,
            method: upMethod,
            steps: 1,
            unsharpAmount: 0,
            grainAppliedAfter: postGrain > 0,
          };
      onUpdateCover(cover.id, {
        src: built.dataUrl,
        mimeType: 'image/jpeg',
        fileSizeBytes: built.sizeBytes,
        metrics: nextMetrics,
        sourceSize: trueNativeMin,
        upscaledFrom: nextUpscaled,
        resolutionInfo: {
          nativeWidth: trueNativeW,
          nativeHeight: trueNativeH,
          workingWidth: built.width,
          workingHeight: built.height,
          isUpscaled: Math.min(built.width, built.height) > trueNativeMin,
          upscaleFactor: Number((Math.min(built.width, built.height) / trueNativeMin).toFixed(2)),
          upscaleMethod: upMethod,
        },
      });
      setTrimPercent(0);
      const stepsCount = built.upscaledFrom?.steps ?? 1;
      const stepsWord =
        stepsCount % 10 === 1 && stepsCount % 100 !== 11
          ? 'шаг'
          : stepsCount % 10 >= 2 &&
            stepsCount % 10 <= 4 &&
            (stepsCount % 100 < 10 || stepsCount % 100 >= 20)
          ? 'шага'
          : 'шагов';
      const stepNote =
        upMethod === 'external-ai'
          ? 'внешний ИИ-апскейлер'
          : upMethod === 'gemini-enhance'
          ? 'ИИ-детализация Gemini'
          : `${stepsCount} ${stepsWord} + unsharp mask`;
      onNotify(
        `Апскейл ${trueNativeW}×${trueNativeH} → ${built.width}×${built.height} px (${stepNote}${
          postGrain > 0 ? `, зерно ${postGrain}% после апскейла` : ''
        }).`
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Не удалось выполнить апскейл до 3000×3000.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleAiUpscale = async () => {
    if (!m) return;
    setAiError(null);
    setBusyAction('ai-upscale');
    try {
      const compact = await imageToCompactBase64(cover.src, 1024, 0.92);
      const requestedMode = externalUpscalerConfigured ? 'external' : 'gemini-enhance';
      const aiRes = await requestAiUpscaleDetailed({
        imageBase64: compact.base64,
        mimeType: compact.mimeType,
        targetSize: minRequiredSize,
        mode: requestedMode,
      });
      if (!aiRes.ok) {
        setAiError(aiRes.error);
        onNotify('AI Upscale недоступен — используйте локальный многошаговый апскейл.');
        return;
      }

      const effectiveTrim =
        trimPercent > 0
          ? trimPercent
          : m.borderScore >= profile.quality.borderScoreFail
          ? Math.max(2, Math.ceil(m.estimatedBorderPercent + 0.5))
          : 0;
      const built = await buildCompliantCoverDataUrl(aiRes.dataUrl, {
        targetSize: minRequiredSize,
        trimBorderPercent: effectiveTrim,
        quality: Math.max(0.94, profile.technical.exportJpgQuality),
        unsharpAmount: aiRes.method === 'external-ai' ? 0 : 0.25,
        postGrain,
        tryExternalUpscaler: false,
      });
      const trueNativeW =
        cover.resolutionInfo?.nativeWidth ??
        cover.upscaledFrom?.sourceWidth ??
        cover.sourceSize ??
        m.width;
      const trueNativeH =
        cover.resolutionInfo?.nativeHeight ??
        cover.upscaledFrom?.sourceHeight ??
        cover.sourceSize ??
        m.height;
      const trueNativeMin = Math.max(1, Math.min(trueNativeW, trueNativeH));
      const upscaleMeta: UpscaleMetadata = {
        sourceWidth: trueNativeW,
        sourceHeight: trueNativeH,
        targetWidth: built.width,
        targetHeight: built.height,
        method: aiRes.method,
        steps: built.upscaledFrom?.steps ?? 1,
        unsharpAmount: aiRes.method === 'external-ai' ? 0 : 0.25,
        grainAppliedAfter: postGrain > 0,
      };
      const label =
        aiRes.method === 'external-ai'
          ? 'Внешний AI-апскейлер'
          : aiRes.provider || 'Gemini детализация';

      if (onSaveNewVersion) {
        const cleanBase = cover.name.replace(/\.(jpg|jpeg|png|webp)$/i, '');
        const newId = await onSaveNewVersion({
          name: `${cleanBase}_ai3000.jpg`,
          dataUrl: built.dataUrl,
          prompt: cover.prompt ? `${cover.prompt} · AI Upscale` : `AI Upscale (${label})`,
          coverText: cover.coverText,
          textFree: currentTextStatus === 'no-text',
          textStatus: currentTextStatus,
          parentIds: [cover.id],
          sourceSize: trueNativeMin,
          upscaledFrom: upscaleMeta,
          generationMode: 'refine',
        });
        if (typeof newId === 'string' && onSelectCover) {
          onSelectCover(newId);
        }
        onNotify(`Создана AI-копия ${built.width}×${built.height} px (${label}). Исходник сохранён.`);
      } else {
        const nextMetrics = await analyzeImagePixels(built.dataUrl, 'image/jpeg', built.sizeBytes);
        onUpdateCover(cover.id, {
          src: built.dataUrl,
          mimeType: 'image/jpeg',
          fileSizeBytes: built.sizeBytes,
          metrics: nextMetrics,
          sourceSize: trueNativeMin,
          upscaledFrom: upscaleMeta,
          resolutionInfo: {
            nativeWidth: trueNativeW,
            nativeHeight: trueNativeH,
            workingWidth: built.width,
            workingHeight: built.height,
            isUpscaled: true,
            upscaleFactor: Number((Math.min(built.width, built.height) / trueNativeMin).toFixed(2)),
            upscaleMethod: aiRes.method,
          },
        });
        onNotify(`AI Upscale завершён: ${built.width}×${built.height} px (${label}).`);
      }
      setTrimPercent(0);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Не удалось выполнить AI Upscale.');
    } finally {
      setBusyAction(null);
    }
  };

  const ancestors = getCoverAncestors(cover.id, covers);
  const descendants = getCoverDescendants(cover.id, covers);
  const selectedPreset = getExportPreset(exportPresetId);

  const nativeSourceW =
    cover.resolutionInfo?.nativeWidth ??
    cover.upscaledFrom?.sourceWidth ??
    cover.sourceSize ??
    (m ? m.width : null);
  const nativeSourceH =
    cover.resolutionInfo?.nativeHeight ??
    cover.upscaledFrom?.sourceHeight ??
    cover.sourceSize ??
    (m ? m.height : null);
  const nativeSourceSize =
    nativeSourceW && nativeSourceH ? Math.min(nativeSourceW, nativeSourceH) : null;
  const currentMaxDim = m ? Math.max(m.width, m.height) : 0;
  const upscaleRatio =
    nativeSourceSize && currentMaxDim > nativeSourceSize
      ? currentMaxDim / nativeSourceSize
      : 1;
  const masterUpscaleRatio =
    nativeSourceSize && nativeSourceSize < minRequiredSize
      ? minRequiredSize / nativeSourceSize
      : 1;
  const activeUpscaleMethod =
    cover.resolutionInfo?.upscaleMethod ?? cover.upscaledFrom?.method ?? null;
  const hasAiUpscale =
    activeUpscaleMethod === 'external-ai' || activeUpscaleMethod === 'gemini-enhance';
  const hasHeavyUpscale =
    !hasAiUpscale && (upscaleRatio > 2.01 || masterUpscaleRatio > 2.01);
  const savedGeneratorRecipe = cover.recipe ?? cover.recipeSnapshot;
  const savedHybridConfig = cover.hybridConfig ?? cover.hybridSnapshot;

  const handleCleanTextOrLogo = async () => {
    setAiError(null);
    setBusyAction('clean');
    try {
      const compact = await imageToCompactBase64(cover.src, 1024, 0.88);
      const res = await requestCleanCover({
        imageBase64: compact.base64,
        mimeType: compact.mimeType,
      });
      const approxBytes = Math.round(((res.dataUrl.split(',')[1]?.length ?? 0) * 3) / 4);
      const nextMetrics = await analyzeImagePixels(res.dataUrl, res.mimeType, approxBytes);
      onUpdateCover(cover.id, {
        src: res.dataUrl,
        mimeType: res.mimeType,
        fileSizeBytes: approxBytes,
        metrics: nextMetrics,
        sourceSize: Math.min(nextMetrics.width, nextMetrics.height),
        resolutionInfo: {
          nativeWidth: nextMetrics.width,
          nativeHeight: nextMetrics.height,
          workingWidth: nextMetrics.width,
          workingHeight: nextMetrics.height,
          isUpscaled: false,
          upscaleFactor: 1,
          upscaleMethod: null,
        },
        coverText: '',
        textStatus: 'no-text',
        textFree: true,
        ocrRawText: undefined,
      });
      onNotify(`Текст/логотип очищены (${res.provider}). Метрики обновлены.`);
    } catch (err) {
      setAiError(
        err instanceof Error
          ? err.message
          : 'Не удалось очистить текст/логотип. Вы можете подрезать угол слайдером «Срез внешней рамки».'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportBatchPack = async () => {
    setIsPacking(true);
    try {
      const effectiveTrim =
        trimPercent > 0
          ? trimPercent
          : m && m.borderScore >= profile.quality.borderScoreFail
          ? Math.max(2, Math.ceil(m.estimatedBorderPercent + 0.5))
          : 0;
      const baseName = [metadata.mainArtists.split(',')[0], metadata.releaseTitle]
        .filter(Boolean)
        .join('_');
      const items = await exportSizePack(cover.src, baseName || cover.name, [3000, 1400, 640], {
        format: exportFormat,
        trimBorderPercent: effectiveTrim,
        postGrain,
      });
      onNotify(
        `Скачан пакет из ${items.length} размеров (3000 / 1400 / 640 ${exportFormat.toUpperCase()}).`
      );
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Не удалось скачать пакет размеров.');
    } finally {
      setIsPacking(false);
    }
  };

  const handleOneClickAutoFix = async () => {
    setBusyAction('autofix');
    setAiError(null);
    try {
      const detected = await detectCoverBorderPercent(cover.src);
      const effectiveTrim =
        trimPercent > 0
          ? trimPercent
          : detected.recommendedTrimPercent > 0
          ? detected.recommendedTrimPercent
          : m && m.borderScore >= profile.quality.borderScoreFail
          ? Math.max(2, Math.ceil(m.estimatedBorderPercent + 0.5))
          : 0;

      const built = await buildCompliantCoverDataUrl(cover.src, {
        targetSize: minRequiredSize,
        trimBorderPercent: effectiveTrim,
        quality: 0.94,
        postGrain,
        tryExternalUpscaler: canTryExternalUpscaler,
      });

      const nextMetrics = await analyzeImagePixels(
        built.dataUrl,
        'image/jpeg',
        built.sizeBytes
      );
      const nextText =
        currentTextStatus === 'has-text' && report.suggestedTextFix
          ? report.suggestedTextFix
          : cover.coverText;
      const preservedNativeW = nativeSourceW ?? built.upscaledFrom?.sourceWidth ?? minRequiredSize;
      const preservedNativeH = nativeSourceH ?? built.upscaledFrom?.sourceHeight ?? minRequiredSize;
      const preservedNativeMin = Math.max(1, Math.min(preservedNativeW, preservedNativeH));
      const normalizedUpscale: UpscaleMetadata | null = built.upscaledFrom
        ? {
            ...built.upscaledFrom,
            sourceWidth: preservedNativeW,
            sourceHeight: preservedNativeH,
          }
        : Math.min(built.width, built.height) > preservedNativeMin
        ? {
            sourceWidth: preservedNativeW,
            sourceHeight: preservedNativeH,
            targetWidth: built.width,
            targetHeight: built.height,
            method: activeUpscaleMethod ?? 'multi-step-unsharp',
            steps: cover.upscaledFrom?.steps ?? 1,
            unsharpAmount: cover.upscaledFrom?.unsharpAmount ?? 0,
            grainAppliedAfter: postGrain > 0,
          }
        : null;

      const summaryParts: string[] = [];
      if (effectiveTrim > 0) summaryParts.push(`срез рамки ${effectiveTrim}%`);
      if (m?.hasAlpha) summaryParts.push('удалён alpha-канал (sRGB)');
      if (normalizedUpscale) {
        summaryParts.push(
          `апскейл ${normalizedUpscale.sourceWidth}→${normalizedUpscale.targetWidth}px`
        );
      } else {
        summaryParts.push(`${minRequiredSize}×${minRequiredSize} RGB JPG`);
      }
      if (nextText !== cover.coverText) summaryParts.push('нормализован текст');

      if (onSaveNewVersion) {
        const cleanBase = cover.name.replace(/\.(jpg|jpeg|png|webp)$/i, '');
        const newId = await onSaveNewVersion({
          name: `${cleanBase}_master.jpg`,
          dataUrl: built.dataUrl,
          prompt: cover.prompt
            ? `${cover.prompt} · авто-фикс`
            : `Авто-подготовка (${summaryParts.join(', ')})`,
          coverText: nextText,
          textFree: currentTextStatus === 'no-text',
          textStatus: currentTextStatus,
          parentIds: [cover.id],
          sourceSize: preservedNativeMin,
          upscaledFrom: normalizedUpscale,
          generationMode: 'local',
        });
        if (typeof newId === 'string' && onSelectCover) {
          onSelectCover(newId);
        }
        onNotify(`Создана готовая копия: ${summaryParts.join(' · ')}. Исходник сохранён.`);
      } else {
        onUpdateCover(cover.id, {
          src: built.dataUrl,
          mimeType: 'image/jpeg',
          fileSizeBytes: built.sizeBytes,
          metrics: nextMetrics,
          coverText: nextText,
          textStatus: currentTextStatus,
          textFree: currentTextStatus === 'no-text',
          letterSpacingPx: 0,
          sourceSize: preservedNativeMin,
          upscaledFrom: normalizedUpscale,
          resolutionInfo: {
            nativeWidth: preservedNativeW,
            nativeHeight: preservedNativeH,
            workingWidth: built.width,
            workingHeight: built.height,
            isUpscaled: Boolean(normalizedUpscale),
            upscaleFactor: Number((Math.min(built.width, built.height) / preservedNativeMin).toFixed(2)),
            upscaleMethod: normalizedUpscale?.method ?? null,
          },
        });
        onNotify(`Авто-фикс применён: ${summaryParts.join(' · ')}.`);
      }
      setTrimPercent(0);
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Не удалось выполнить авто-подготовку обложки.'
      );
    } finally {
      setBusyAction(null);
    }
  };

  const handleExportReleaseZip = async () => {
    setIsZipping(true);
    try {
      const effectiveTrim =
        trimPercent > 0
          ? trimPercent
          : m && m.borderScore >= profile.quality.borderScoreFail
          ? Math.max(2, Math.ceil(m.estimatedBorderPercent + 0.5))
          : 0;
      const ext: 'jpg' | 'png' = exportFormat === 'png' ? 'png' : 'jpg';
      const [masterBytes, size1400Bytes, size640Bytes] = await Promise.all([
        renderMasterImageBytes(cover.src, {
          targetSize: minRequiredSize,
          trimBorderPercent: effectiveTrim,
          format: exportFormat,
          quality: 0.94,
          postGrain,
        }),
        renderMasterImageBytes(cover.src, {
          targetSize: 1400,
          trimBorderPercent: effectiveTrim,
          format: exportFormat,
          quality: 0.92,
        }),
        renderMasterImageBytes(cover.src, {
          targetSize: 640,
          trimBorderPercent: effectiveTrim,
          format: exportFormat,
          quality: 0.9,
        }),
      ]);

      // Automatically include clean text-free 3000x3000 version when cover has text & reproducible recipe/hybrid
      let cleanNoTextBytes: Uint8Array | undefined;
      if (!cover.textFree) {
        try {
          const cleanCanvas = document.createElement('canvas');
          if (cover.recipe) {
            const baseCover = cover.recipe.baseImageId
              ? covers.find((c) => c.id === cover.recipe!.baseImageId)?.src ?? null
              : null;
            await renderProceduralCover(
              cleanCanvas,
              { ...cover.recipe, typographyPlacement: 'none' },
              metadata,
              baseCover,
              1500
            );
            cleanNoTextBytes = await renderMasterImageBytes(
              cleanCanvas.toDataURL('image/png'),
              { targetSize: minRequiredSize, format: exportFormat, quality: 0.94 }
            );
          } else if (cover.hybridConfig) {
            const pA = covers.find((c) => c.id === cover.hybridConfig!.primaryId)?.src;
            const pB = covers.find((c) => c.id === cover.hybridConfig!.secondaryId)?.src;
            const pC = cover.hybridConfig.accentId
              ? covers.find((c) => c.id === cover.hybridConfig!.accentId)?.src ?? null
              : null;
            if (pA && pB) {
              await renderHybridCover(
                cleanCanvas,
                { primary: pA, secondary: pB, accent: pC },
                { ...cover.hybridConfig, typographyPlacement: 'none' },
                metadata,
                1500
              );
              cleanNoTextBytes = await renderMasterImageBytes(
                cleanCanvas.toDataURL('image/png'),
                { targetSize: minRequiredSize, format: exportFormat, quality: 0.94 }
              );
            }
          }
          cleanCanvas.width = 0;
          cleanCanvas.height = 0;
        } catch {
          cleanNoTextBytes = undefined;
        }
      }

      const zipBytes = buildReleaseZipBytes({
        masterBytes,
        masterExt: ext,
        cleanNoTextBytes,
        size1400Bytes,
        size640Bytes,
        cover,
        metadata,
        report,
      });

      const baseName = [metadata.mainArtists.split(',')[0], metadata.releaseTitle]
        .filter(Boolean)
        .join('_');
      const dl = triggerZipDownload(zipBytes, baseName || cover.name);
      onNotify(
        `Скачан Release Pack ${dl.filename} (${formatBytes(dl.sizeBytes)}${
          cleanNoTextBytes ? ' · вкл. версию без текста' : ''
        } · с отчётом и рецептом).`
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Не удалось собрать ZIP-пакет релиза.'
      );
    } finally {
      setIsZipping(false);
    }
  };

  const handlePresetExport = async () => {
    setIsExporting(true);
    try {
      const effectiveTrim =
        trimPercent > 0
          ? trimPercent
          : m && m.borderScore >= profile.quality.borderScoreFail
          ? Math.max(2, Math.ceil(m.estimatedBorderPercent + 0.5))
          : 0;
      const baseName = [metadata.mainArtists.split(',')[0], metadata.releaseTitle]
        .filter(Boolean)
        .join('_');
      const result = await exportImageWithPreset(
        cover.src,
        baseName || cover.name,
        exportPresetId,
        {
          trimBorderPercent: effectiveTrim,
          postGrain,
          format: exportFormat,
          tryExternalUpscaler: canTryExternalUpscaler,
        }
      );
      const upscaleSuffix = result.upscaledFrom
        ? ` · апскейл с ${result.upscaledFrom.sourceWidth}×${result.upscaledFrom.sourceHeight}`
        : '';
      onNotify(
        `Экспортирован ${result.width}×${result.height} RGB ${exportFormat.toUpperCase()} (${formatBytes(result.sizeBytes)})${
          effectiveTrim > 0 ? `, срез ${effectiveTrim}%` : ''
        }${upscaleSuffix}.`
      );
    } catch (err) {
      onNotify(
        err instanceof Error ? err.message : 'Не удалось экспортировать файл.'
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
            <span className="text-[#536471]" aria-hidden="true">·</span>
            <span data-testid="active-rule-profile" className="text-[#536471]">
              Профиль: {report.profileName}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="open-refine-btn"
            aria-expanded={showRefinePanel}
            onClick={() => setShowRefinePanel((v) => !v)}
            className={`inline-flex items-center gap-1.5 h-9 px-3.5 text-[13px] font-medium rounded-md border whitespace-nowrap cursor-pointer ${
              showRefinePanel
                ? 'bg-[#0F1419] border-[#0F1419] text-white'
                : 'bg-[#FFFFFF] border-[#DFE3E8] text-[#0F1419] hover:bg-[#EFF1F4]'
            }`}
          >
            <Sparkles className="w-4 h-4" aria-hidden="true" />
            <span>{showRefinePanel ? 'Скрыть редактор' : 'Доработать (ИИ)'}</span>
          </button>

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

      {showRefinePanel && (
        <RefineStudioPanel
          cover={cover}
          covers={covers}
          onSaveAsNew={async (params) => {
            if (!onSaveNewVersion) return;
            const newId = await onSaveNewVersion({
              name: params.name,
              dataUrl: params.dataUrl,
              prompt: params.prompt,
              parentIds: params.parentIds,
              sourceSize: params.sourceSize,
              generationMode: params.generationMode,
              textFree: true,
              coverText: '',
            });
            if (typeof newId === 'string' && onSelectCover) {
              onSelectCover(newId);
            }
          }}
          onReplaceCurrent={async (dataUrl, mimeType, provider) => {
            const approxBytes = Math.round(((dataUrl.split(',')[1]?.length ?? 0) * 3) / 4);
            const nextMetrics = await analyzeImagePixels(dataUrl, mimeType, approxBytes);
            onUpdateCover(cover.id, {
              src: dataUrl,
              mimeType,
              fileSizeBytes: approxBytes,
              metrics: nextMetrics,
              sourceSize: Math.min(nextMetrics.width, nextMetrics.height),
            });
            onNotify(`Обложка обновлена (${provider}). Метрики пересчитаны.`);
          }}
          onClose={() => setShowRefinePanel(false)}
          onNotify={onNotify}
        />
      )}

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

            <label className="block space-y-1">
              <div className="flex items-center justify-between text-[12px] text-[#536471] tabular-nums">
                <span>Зерно после апскейла (опц.)</span>
                <span className="font-mono">{postGrain}%</span>
              </div>
              <input
                type="range"
                min={0}
                max={25}
                step={1}
                value={postGrain}
                onChange={(e) => setPostGrain(Number(e.target.value))}
                className="w-full"
              />
            </label>

            {/* One-click autofix actions */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={handleFixTrimBorder}
                disabled={busyAction !== null || isExporting || !needsBorderTrim}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-45 text-[#0F1419] border border-[#DFE3E8] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                {busyAction === 'trim' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Обрезать рамку</span>
              </button>

              <button
                type="button"
                onClick={handleFixUpscale}
                disabled={busyAction !== null || isExporting || !needsUpscale}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-45 text-[#0F1419] border border-[#DFE3E8] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                {busyAction === 'upscale' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                )}
                <span>Апскейл до {minRequiredSize}×{minRequiredSize}</span>
              </button>
            </div>

            <button
              type="button"
              data-testid="ai-upscale-btn"
              onClick={() => void handleAiUpscale()}
              disabled={
                busyAction !== null ||
                isExporting ||
                isPacking ||
                isZipping ||
                (!externalUpscalerConfigured && !aiConfigured)
              }
              title={
                externalUpscalerConfigured
                  ? 'Внешний AI-апскейлер (/api/upscale)'
                  : aiConfigured
                  ? 'ИИ-детализация Gemini + сведение до 3000×3000 sRGB'
                  : 'Для AI Upscale нужен EXTERNAL_UPSCALER_URL или GEMINI_API_KEY'
              }
              className="w-full inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-45 text-[#1D4ED8] border border-[#1D4ED8]/40 text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
            >
              {busyAction === 'ai-upscale' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                {busyAction === 'ai-upscale'
                  ? 'ИИ повышает детализацию…'
                  : externalUpscalerConfigured
                  ? `AI Upscale → ${minRequiredSize}px`
                  : aiConfigured
                  ? `AI Upscale (ИИ-детализация → ${minRequiredSize}px)`
                  : 'AI Upscale (нужен ключ API)'}
              </span>
            </button>

            <button
              type="button"
              data-testid="one-click-autofix-btn"
              onClick={() => void handleOneClickAutoFix()}
              disabled={busyAction !== null || isExporting || isPacking || isZipping}
              className="w-full inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-45 text-[#0F1419] border border-[#0F1419] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
            >
              {busyAction === 'autofix' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                {busyAction === 'autofix'
                  ? 'Готовим мастер-копию…'
                  : 'Авто-подготовка (рамка + sRGB + 3000px)'}
              </span>
            </button>

            <button
              type="button"
              data-testid="clean-cover-btn"
              onClick={() => void handleCleanTextOrLogo()}
              disabled={busyAction !== null || isExporting || isPacking || isZipping}
              className="w-full inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#F5F6F8] hover:bg-[#EFF1F4] disabled:opacity-45 text-[#0F1419] border border-[#DFE3E8] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
            >
              {busyAction === 'clean' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Eraser className="w-3.5 h-3.5" aria-hidden="true" />
              )}
              <span>
                {busyAction === 'clean'
                  ? 'Очищаем обложку…'
                  : 'Убрать текст / логотип (ИИ)'}
              </span>
            </button>

            <div className="space-y-2">
              <div className="grid grid-cols-[1fr_auto] gap-2 items-end">
                <label className="block space-y-1">
                  <span className="text-[12px] text-[#536471] block">
                    Формат площадки
                  </span>
                  <select
                    id="analyzer-export-preset"
                    value={exportPresetId}
                    onChange={(e) => setExportPresetId(e.target.value as ExportPresetId)}
                    className="w-full h-9 px-2.5 text-[12px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                  >
                    {EXPORT_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                <div
                  role="group"
                  aria-label="Формат файла экспорта"
                  className="inline-flex rounded-md border border-[#DFE3E8] overflow-hidden bg-[#FFFFFF]"
                >
                  {(['jpeg', 'png'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      aria-pressed={exportFormat === fmt}
                      onClick={() => setExportFormat(fmt)}
                      className={`h-9 px-2.5 text-[11px] font-mono uppercase cursor-pointer ${
                        exportFormat === fmt
                          ? 'bg-[#0F1419] text-white font-semibold'
                          : 'text-[#536471] hover:text-[#0F1419]'
                      }`}
                    >
                      {fmt === 'jpeg' ? 'JPG' : 'PNG'}
                    </button>
                  ))}
                </div>
              </div>

              <button
                type="button"
                onClick={handlePresetExport}
                disabled={isExporting || isPacking || busyAction !== null}
                className="w-full inline-flex items-center justify-center gap-2 h-10 px-4 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-60 text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                <span>
                  Экспорт {selectedPreset.shortLabel} {exportFormat === 'jpeg' ? 'JPG' : 'PNG'}
                </span>
              </button>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <button
                  type="button"
                  data-testid="export-zip-pack-btn"
                  onClick={() => void handleExportReleaseZip()}
                  disabled={isExporting || isPacking || isZipping || busyAction !== null}
                  className="inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
                >
                  {isZipping ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Package className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{isZipping ? 'Сборка ZIP…' : 'Release Pack (.zip)'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleExportBatchPack()}
                  disabled={isExporting || isPacking || isZipping || busyAction !== null}
                  className="inline-flex items-center justify-center gap-1.5 h-9 px-3 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-50 text-[#0F1419] border border-[#DFE3E8] text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer"
                >
                  {isPacking ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {isPacking
                      ? 'Скачиваем…'
                      : `3 файла ${exportFormat === 'jpeg' ? 'JPG' : 'PNG'}`}
                  </span>
                </button>
              </div>
              <p className="text-[11px] text-[#536471]">
                ZIP включает 3000 / 1400 / 640 px, отчёт проверки (.txt/.json), рецепт и версию без текста (если есть рецепт).
              </p>
            </div>

            {cover.upscaledFrom && (
              <div
                data-testid="upscale-status-note"
                className="pt-2 border-t border-[#DFE3E8] text-[12px] text-[#B45309] leading-snug font-mono tabular-nums"
              >
                Апскейл {cover.upscaledFrom.sourceWidth}×{cover.upscaledFrom.sourceHeight} →{' '}
                {cover.upscaledFrom.targetWidth}×{cover.upscaledFrom.targetHeight} px{' '}
                <span className="font-sans text-[#536471]">
                  ·{' '}
                  {cover.upscaledFrom.method === 'external-ai'
                    ? 'внешний ИИ-апскейлер'
                    : cover.upscaledFrom.method === 'gemini-enhance'
                    ? 'ИИ-детализация Gemini'
                    : `${cover.upscaledFrom.steps} шаг. + unsharp mask`}
                  {cover.upscaledFrom.grainAppliedAfter ? ' · зерно после апскейла' : ''}
                </span>
              </div>
            )}

            <p className="text-[11px] text-[#536471]">
              {selectedPreset.description}
            </p>
          </div>

          {/* Lineage, seed & reproducibility card */}
          {(cover.prompt ||
            typeof cover.seed === 'number' ||
            ancestors.direct.length > 0 ||
            descendants.length > 0 ||
            onOpenInHybrid) && (
            <section
              data-testid="cover-lineage-card"
              className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 space-y-2.5 text-[12px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#0F1419]">
                  <GitBranch className="w-3.5 h-3.5 text-[#536471]" aria-hidden="true" />
                  <span>Происхождение и параметры</span>
                </span>
                {typeof cover.seed === 'number' && (
                  <span className="font-mono text-[11px] text-[#536471] tabular-nums">
                    seed #{cover.seed}
                  </span>
                )}
              </div>

              {cover.prompt && (
                <p className="text-[#536471] leading-snug">{cover.prompt}</p>
              )}

              {ancestors.direct.length > 0 && (
                <div className="space-y-1">
                  <span className="text-[11px] text-[#536471] block">
                    Родительские обложки:
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {ancestors.direct.map((parent) => (
                      <button
                        key={parent.id}
                        type="button"
                        onClick={() => onSelectCover?.(parent.id)}
                        className="inline-flex items-center gap-1.5 pr-2 pl-1 py-1 bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded text-[11px] text-[#0F1419] cursor-pointer"
                      >
                        <span className="w-5 h-5 rounded-[2px] overflow-hidden bg-[#14171C] shrink-0 block">
                          <SafeImage
                            src={parent.src}
                            alt={parent.name}
                            className="w-full h-full object-cover"
                          />
                        </span>
                        <span className="max-w-[120px] truncate">{parent.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {descendants.length > 0 && (
                <div className="space-y-1">
                  <span className="text-[11px] text-[#536471] block">
                    Созданные на основе ({descendants.length}):
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {descendants.slice(0, 4).map((child) => (
                      <button
                        key={child.id}
                        type="button"
                        onClick={() => onSelectCover?.(child.id)}
                        className="inline-flex items-center gap-1.5 pr-2 pl-1 py-1 bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded text-[11px] text-[#0F1419] cursor-pointer"
                      >
                        <span className="w-5 h-5 rounded-[2px] overflow-hidden bg-[#14171C] shrink-0 block">
                          <SafeImage
                            src={child.src}
                            alt={child.name}
                            className="w-full h-full object-cover"
                          />
                        </span>
                        <span className="max-w-[120px] truncate">{child.name}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="pt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1.5">
                {onOpenInGenerator && (savedGeneratorRecipe || cover.prompt) && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        onOpenInGenerator({
                          prompt: cover.prompt,
                          recipe: savedGeneratorRecipe ?? { seed: cover.seed },
                        })
                      }
                      className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Открыть в генераторе</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        onOpenInGenerator({
                          prompt: cover.prompt,
                          recipe: savedGeneratorRecipe ?? { seed: cover.seed },
                          autoVariations: true,
                        })
                      }
                      className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#0F1419] hover:text-[#1D4ED8] cursor-pointer"
                    >
                      <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Сделать вариации</span>
                    </button>
                  </>
                )}

                {onOpenInHybrid && (
                  <button
                    type="button"
                    onClick={() => {
                      if (savedHybridConfig) {
                        onOpenInHybrid(savedHybridConfig);
                      } else {
                        const other = covers.find((c) => c.id !== cover.id);
                        onOpenInHybrid({
                          primaryId: cover.id,
                          ...(other ? { secondaryId: other.id } : {}),
                        });
                      }
                    }}
                    className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
                  >
                    <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>
                      {savedHybridConfig
                        ? 'Открыть в гибриде'
                        : 'Смешать в «Гибриде»'}
                    </span>
                  </button>
                )}
              </div>
            </section>
          )}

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
              {nativeSourceSize && (
                <div className="text-[10px] font-mono tabular-nums text-[#536471] mt-0.5">
                  исходник {nativeSourceSize}px
                </div>
              )}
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
                  ? `${m.mimeType.replace('image/', '').replace('jpeg', 'JPG').toUpperCase()} · ${m.hasAlpha ? 'RGBA' : m.colorSpace}`
                  : '…'}
              </div>
              {m?.colorProfileName && (
                <div
                  data-testid="color-profile-label"
                  className="text-[10px] text-[#536471] mt-0.5 truncate"
                  title={m.colorProfileName}
                >
                  {m.colorProfileName}
                </div>
              )}
            </div>
            <div className="p-3.5">
              <div className="text-[11px] text-[#536471]">Резкость / QR</div>
              <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-[#0F1419]">
                {m
                  ? `${Math.round(m.sharpnessScore)}/100${m.qrDetected ? ' · QR!' : ''}`
                  : '…'}
              </div>
            </div>
          </div>

          {/* Honest 4-tier resolution separation (Native / Working / Preview / 3000px Master) */}
          {m && (
            <div
              data-testid="resolution-tiers-strip"
              className="grid grid-cols-2 xl:grid-cols-4 gap-2 bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg px-4 py-2.5 text-[11px]"
            >
              <div>
                <span className="text-[#536471] block">Исходник (натив)</span>
                <span className="font-mono font-semibold text-[#0F1419] tabular-nums">
                  {nativeSourceW && nativeSourceH ? `${nativeSourceW}×${nativeSourceH} px` : '—'}
                </span>
              </div>
              <div>
                <span className="text-[#536471] block">Рабочий файл</span>
                <span className="font-mono font-semibold text-[#0F1419] tabular-nums">
                  {m.width}×{m.height} px
                </span>
              </div>
              <div>
                <span className="text-[#536471] block">Превью UI</span>
                <span className="font-mono text-[#536471] tabular-nums">
                  {cover.src.startsWith('blob:') ? 'Blob-поток' : 'Оптим. слой'}
                </span>
              </div>
              <div>
                <span className="text-[#536471] block">Мастер ({minRequiredSize}px)</span>
                <span
                  className={`font-mono font-semibold tabular-nums ${
                    hasAiUpscale
                      ? 'text-[#1D4ED8]'
                      : hasHeavyUpscale
                      ? 'text-[#B45309]'
                      : 'text-[#15803D]'
                  }`}
                >
                  {hasAiUpscale
                    ? `AI ${Math.max(upscaleRatio, masterUpscaleRatio).toFixed(1)}×`
                    : nativeSourceSize && nativeSourceSize >= minRequiredSize
                    ? 'Натив 1:1'
                    : `Ресайз ${Math.max(upscaleRatio, masterUpscaleRatio).toFixed(1)}×`}
                </span>
              </div>
            </div>
          )}

          {hasHeavyUpscale && nativeSourceSize && (
            <div
              data-testid="heavy-upscale-warning"
              className="flex items-start gap-2.5 p-3.5 bg-[#B45309]/8 border border-[#B45309]/30 rounded-lg text-[12px] text-[#B45309] leading-snug"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <strong className="font-semibold">
                  Честное предупреждение об апскейле (&gt;2×):
                </strong>{' '}
                исходник {nativeSourceSize}×{nativeSourceSize} px — до {minRequiredSize}×{minRequiredSize} px
                требуется увеличение в{' '}
                <span className="font-mono tabular-nums font-semibold">
                  {Math.max(upscaleRatio, masterUpscaleRatio).toFixed(1)}×
                </span>
                . Многошаговый ресайз + unsharp mask сгладит лесенки, но не создаст новых мелких деталей.
              </div>
            </div>
          )}

          {/* Text Moderation Checker — explicit tri-state (unknown | has-text | no-text) */}
          <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="analyzer-cover-text"
                className="text-[14px] font-semibold text-[#0F1419]"
              >
                Текст на обложке (сверка с формой)
              </label>
              <div
                role="group"
                aria-label="Статус текста на обложке"
                className="inline-flex rounded-md border border-[#DFE3E8] overflow-hidden bg-[#F5F6F8]"
              >
                {(
                  [
                    { id: 'unknown', label: 'Неизвестно' },
                    { id: 'has-text', label: 'Есть текст' },
                    { id: 'no-text', label: 'Без текста' },
                  ] as const
                ).map((opt) => {
                  const active = currentTextStatus === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`text-status-${opt.id}`}
                      aria-pressed={active}
                      onClick={() => handleSetTextStatus(opt.id)}
                      className={`h-8 px-2.5 text-[12px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
                        active
                          ? opt.id === 'unknown'
                            ? 'bg-[#B45309] text-white'
                            : 'bg-[#0F1419] text-white'
                          : 'text-[#536471] hover:text-[#0F1419]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {currentTextStatus === 'unknown' && (
              <p
                data-testid="text-status-unknown-hint"
                className="text-[12px] text-[#B45309] bg-[#B45309]/8 border border-[#B45309]/25 rounded-md px-3 py-2 leading-snug"
              >
                Загруженная обложка ещё не проверена на текст. Подтвердите «Без текста»,
                выберите «Есть текст» и введите надпись, либо нажмите «ИИ-осмотр» для OCR.
              </p>
            )}

            {currentTextStatus === 'has-text' && (
              <>
                <textarea
                  id="analyzer-cover-text"
                  rows={2}
                  value={cover.coverText}
                  onChange={(e) =>
                    onUpdateCover(cover.id, {
                      coverText: e.target.value,
                      textStatus: 'has-text',
                      textFree: false,
                    })
                  }
                  placeholder="Введите текст точно так, как он написан на обложке (сохраняя пробелы), или подставьте из OCR"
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
                        <span className="text-[#DC2626] whitespace-pre-wrap">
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
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-[14px] font-semibold text-[#0F1419]">
                  Заключение ИИ-модератора (логотипы, кино, ограничения)
                </h2>
                {rawOcrTranscript.length > 0 && rawOcrTranscript !== cover.coverText && (
                  <button
                    type="button"
                    data-testid="copy-raw-ocr-btn"
                    onClick={() => {
                      onUpdateCover(cover.id, {
                        coverText: rawOcrTranscript,
                        textStatus: 'has-text',
                        textFree: false,
                      });
                      onNotify('Точный сырой OCR (с пробелами) подставлен для проверки правил.');
                    }}
                    className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
                  >
                    Подставить точный OCR
                  </button>
                )}
              </div>
              <div className="px-3 py-2 bg-[#F5F6F8] border border-[#DFE3E8] rounded text-[12px]">
                <span className="text-[#536471] block text-[11px] mb-0.5">
                  Сырой OCR (без обрезки пробелов и переносов):
                </span>
                <pre
                  data-testid="raw-ocr-output"
                  className="font-mono text-[12px] text-[#0F1419] whitespace-pre-wrap break-words m-0"
                >
                  {rawOcrTranscript.length > 0 ? rawOcrTranscript : 'текст не найден'}
                </pre>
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
