import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Grid,
  Image as ImageIcon,
  Layers,
  Loader2,
  RefreshCw,
  Scissors,
  Wand2,
} from 'lucide-react';
import type {
  ArtRecipe,
  CoverAsset,
  GenerationMode,
  ProceduralStyle,
  PromptMotif,
  ReleaseMetadata,
  TypographyPlacement,
} from '../types/cover';
import { PROMPT_QUICK_IDEAS } from '../data/seedCovers';
import {
  buildCompliantCoverLines,
  buildExternalPrompts,
  parsePromptToRecipe,
} from '../utils/coverRules';
import {
  downloadCanvasAsJpg,
  formatBytes,
  renderProceduralCover,
} from '../utils/canvasEngine';
import {
  FreeImageRateLimitError,
  requestAiArtDirection,
  requestFreeImageGeneration,
} from '../utils/apiClient';
import { SafeImage } from './SafeImage';
import { StreamingPreview } from './StreamingPreview';

interface GeneratorViewProps {
  metadata: ReleaseMetadata;
  covers: CoverAsset[];
  onSaveGenerated: (params: {
    name: string;
    dataUrl: string;
    prompt: string;
    coverText: string;
    textFree: boolean;
  }) => Promise<void>;
  onNotify: (message: string) => void;
}

interface GeneratedHistoryItem {
  id: string;
  label: string;
  prompt: string;
  mode: GenerationMode;
  thumbUrl: string;
  recipe: ArtRecipe;
}

const MODE_OPTIONS: Array<{
  id: GenerationMode;
  label: string;
  hint: string;
}> = [
  {
    id: 'photo',
    label: 'Нейро-фото',
    hint: 'Реальная генерация картинки по промпту (бесплатно, 1 раз в 45 сек)',
  },
  {
    id: 'ai-vector',
    label: 'ИИ арт-слой',
    hint: 'Бесплатный Gemini рисует SVG-силуэт и палитру без водяного знака',
  },
  {
    id: 'local',
    label: 'Мгновенный арт',
    hint: 'Без лимитов и ожидания: 3000×3000 процедурный фон и сюжетные силуэты',
  },
];

const STYLE_OPTIONS: Array<{ id: ProceduralStyle; label: string }> = [
  { id: 'atmosphere', label: 'Туман' },
  { id: 'eclipse', label: 'Затмение' },
  { id: 'chrome', label: 'Хром' },
  { id: 'bauhaus', label: 'Баухаус' },
  { id: 'topography', label: 'Топография' },
  { id: 'prism', label: 'Призма' },
  { id: 'risograph', label: 'Ризограф' },
];

const MOTIF_OPTIONS: Array<{ id: PromptMotif; label: string }> = [
  { id: 'auto', label: 'Без фигуры' },
  { id: 'lighthouse', label: 'Маяк' },
  { id: 'mountains', label: 'Горы' },
  { id: 'moon', label: 'Луна' },
  { id: 'city', label: 'Город' },
  { id: 'forest', label: 'Лес' },
  { id: 'waves', label: 'Волны' },
  { id: 'eye', label: 'Глаз' },
  { id: 'pyramid', label: 'Пирамида' },
];

const PLACEMENT_OPTIONS: Array<{ id: TypographyPlacement; label: string }> = [
  { id: 'none', label: 'Без текста' },
  { id: 'bottom-left', label: 'Снизу слева' },
  { id: 'bottom-center', label: 'Снизу центр' },
  { id: 'top-left', label: 'Сверху слева' },
  { id: 'center', label: 'По центру' },
];

async function fetchDirectImageAsDataUrl(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 20000);
  try {
    const res = await fetch(url, { mode: 'cors', signal: controller.signal });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || !ct.startsWith('image/')) {
      throw new Error(`HTTP ${res.status}`);
    }
    const blob = await res.blob();
    if (blob.size < 1500) throw new Error('Empty image');
    return await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('Read error'));
      reader.readAsDataURL(blob);
    });
  } finally {
    window.clearTimeout(timer);
  }
}

export function GeneratorView({
  metadata,
  covers,
  onSaveGenerated,
  onNotify,
}: GeneratorViewProps) {
  const [prompt, setPrompt] = useState(PROMPT_QUICK_IDEAS[0].prompt);
  const [mode, setMode] = useState<GenerationMode>('photo');
  const [seedCounter, setSeedCounter] = useState(1);
  const [recipe, setRecipe] = useState<ArtRecipe>(() => ({
    ...parsePromptToRecipe(PROMPT_QUICK_IDEAS[0].prompt, 'atmosphere', 1),
    baseImageId: covers[0]?.id ?? null,
    baseImageOpacity: 90,
    grain: 18,
    typographyPlacement: 'bottom-left',
  }));
  const [history, setHistory] = useState<GeneratedHistoryItem[]>([]);
  const [showGuides, setShowGuides] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [generatingStatus, setGeneratingStatus] = useState<string>('');
  const [cooldownSec, setCooldownSec] = useState(0);
  const [isExporting, setIsExporting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [showExternal, setShowExternal] = useState(false);
  const [copiedLang, setCopiedLang] = useState<'ru' | 'en' | null>(null);
  const [promptError, setPromptError] = useState<string | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pendingHistoryMetaRef = useRef<{
    prompt: string;
    mode: GenerationMode;
    label: string;
  } | null>(null);

  const baseCover = useMemo(
    () => covers.find((c) => c.id === recipe.baseImageId) ?? null,
    [covers, recipe.baseImageId]
  );

  const safeLines = useMemo(() => buildCompliantCoverLines(metadata), [metadata]);

  const activeModeInfo =
    MODE_OPTIONS.find((m) => m.id === mode) ?? MODE_OPTIONS[0];

  const externalPrompts = useMemo(() => {
    const built = buildExternalPrompts(
      prompt,
      metadata,
      recipe.typographyPlacement !== 'none'
    );
    return {
      ru: recipe.externalPromptRu || built.ru,
      en: recipe.externalPromptEn || built.en,
    };
  }, [
    prompt,
    metadata,
    recipe.typographyPlacement,
    recipe.externalPromptRu,
    recipe.externalPromptEn,
  ]);

  // Countdown timer when free photo endpoint reports a rate limit
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(id);
  }, [cooldownSec]);

  // Render live 1:1 square cover whenever recipe, metadata, or base image updates
  useEffect(() => {
    let active = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderProceduralCover(canvas, recipe, metadata, baseCover?.src ?? null, 900)
      .then(() => {
        if (!active || !canvasRef.current) return;
        try {
          const url = canvasRef.current.toDataURL('image/jpeg', 0.8);
          setPreviewUrl(url);
          const pending = pendingHistoryMetaRef.current;
          if (pending) {
            pendingHistoryMetaRef.current = null;
            const thumbCanvas = document.createElement('canvas');
            thumbCanvas.width = 160;
            thumbCanvas.height = 160;
            const tctx = thumbCanvas.getContext('2d');
            if (tctx) {
              tctx.drawImage(canvasRef.current, 0, 0, 160, 160);
              const thumbUrl = thumbCanvas.toDataURL('image/jpeg', 0.72);
              setHistory((prev) => [
                {
                  id: `hist-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                  label: pending.label,
                  prompt: pending.prompt,
                  mode: pending.mode,
                  thumbUrl,
                  recipe: { ...recipe },
                },
                ...prev.slice(0, 5),
              ]);
            }
          }
        } catch {
          // Ignore tainted canvas edge case
        }
      })
      .catch(() => {
        // Keep previous frame
      });
    return () => {
      active = false;
    };
  }, [recipe, metadata, baseCover?.src]);

  const runLocalGenerate = (
    customPrompt?: string,
    forceStyle?: ProceduralStyle | null
  ) => {
    const targetPrompt = (customPrompt ?? prompt).trim();
    if (!targetPrompt) {
      setPromptError('Введите описание будущей обложки, чтобы создать вариант.');
      return;
    }
    setPromptError(null);
    setGenError(null);
    const nextSeed = seedCounter + 1;
    setSeedCounter(nextSeed);
    const nextRecipe = parsePromptToRecipe(
      targetPrompt,
      forceStyle ?? null,
      nextSeed,
      recipe,
      false
    );
    pendingHistoryMetaRef.current = {
      prompt: targetPrompt,
      mode: 'local',
      label: nextRecipe.moodLabel,
    };
    setRecipe(nextRecipe);
    onNotify(`Создан вариант «${nextRecipe.moodLabel}» по вашему промпту.`);
  };

  const runAiVectorGenerate = async (customPrompt?: string) => {
    const targetPrompt = (customPrompt ?? prompt).trim();
    if (!targetPrompt) {
      setPromptError('Введите описание будущей обложки для ИИ арт-слоя.');
      return;
    }
    setPromptError(null);
    setGenError(null);
    setIsGenerating(true);
    setGeneratingStatus('ИИ рисует векторную композицию…');
    try {
      const result = await requestAiArtDirection({
        prompt: targetPrompt,
        metadata,
      });
      const nextSeed = seedCounter + 1;
      setSeedCounter(nextSeed);
      pendingHistoryMetaRef.current = {
        prompt: targetPrompt,
        mode: 'ai-vector',
        label: result.moodLabel,
      };
      setRecipe((prev) => ({
        ...prev,
        generatedImageUrl: null,
        generatedProvider: undefined,
        hasProviderBadge: false,
        imageTrimPercent: 0,
        baseImageId: null,
        style: result.style,
        palette: result.palette,
        moodLabel: result.moodLabel,
        motif: 'auto',
        grain: result.grain,
        contrast: result.contrast,
        complexity: result.complexity,
        focalX: result.focalX,
        focalY: result.focalY,
        vignette: result.vignette,
        svgOverlay: result.svgOverlay,
        svgBlendMode: result.svgBlendMode,
        svgOpacity: result.svgOpacity,
        typographyPlacement:
          prev.typographyPlacement === 'none'
            ? 'none'
            : result.typographyPlacement,
        artDirectionNote: result.artDirectionNote,
        externalPromptEn: result.externalPromptEn,
        externalPromptRu: result.externalPromptRu,
        seed: prev.seed + 17,
      }));
      onNotify(`ИИ создал композицию «${result.moodLabel}» и векторный слой.`);
    } catch (err) {
      setGenError(
        err instanceof Error ? err.message : 'Не удалось получить ответ ИИ.'
      );
    } finally {
      setIsGenerating(false);
      setGeneratingStatus('');
    }
  };

  const runFreePhotoGenerate = async (customPrompt?: string) => {
    const targetPrompt = (customPrompt ?? prompt).trim();
    if (!targetPrompt) {
      setPromptError('Введите описание того, что должно быть на обложке.');
      return;
    }
    setPromptError(null);
    setGenError(null);
    setIsGenerating(true);
    setGeneratingStatus('Генерируем изображение по промпту…');

    const nextSeed = Math.floor(Math.random() * 900_000) + 1000 + seedCounter;
    setSeedCounter((s) => s + 1);

    try {
      const res = await requestFreeImageGeneration({
        prompt: targetPrompt,
        seed: nextSeed,
      });
      const parsedMeta = parsePromptToRecipe(targetPrompt, null, nextSeed, recipe, false);
      pendingHistoryMetaRef.current = {
        prompt: targetPrompt,
        mode: 'photo',
        label: 'Нейро-фото',
      };
      setRecipe((prev) => ({
        ...parsedMeta,
        generatedImageUrl: res.dataUrl,
        generatedProvider: res.provider,
        hasProviderBadge: res.hasProviderBadge,
        imageTrimPercent: 0,
        baseImageId: null,
        svgOverlay: null,
        grain: 12,
        vignette: 18,
        contrast: 104,
        moodLabel: 'Нейро-фото по промпту',
        externalPromptEn: res.englishPrompt,
        typographyPlacement: prev.typographyPlacement,
        includeArtist: prev.includeArtist,
        includeTitle: prev.includeTitle,
        textColor: prev.textColor,
        textScale: prev.textScale,
        textUppercase: prev.textUppercase,
      }));
      onNotify('Изображение сгенерировано по вашему промпту.');
    } catch (err) {
      if (err instanceof FreeImageRateLimitError) {
        // Try once directly from the user's own browser IP (independent rate limit)
        if (err.directUrl) {
          setGeneratingStatus('Пробуем прямой канал браузера…');
          try {
            const directDataUrl = await fetchDirectImageAsDataUrl(err.directUrl);
            const parsedMeta = parsePromptToRecipe(
              targetPrompt,
              null,
              nextSeed,
              recipe,
              false
            );
            pendingHistoryMetaRef.current = {
              prompt: targetPrompt,
              mode: 'photo',
              label: 'Нейро-фото',
            };
            setRecipe((prev) => ({
              ...parsedMeta,
              generatedImageUrl: directDataUrl,
              generatedProvider: 'Pollinations (бесплатный)',
              hasProviderBadge: true,
              imageTrimPercent: 0,
              baseImageId: null,
              svgOverlay: null,
              grain: 12,
              vignette: 18,
              contrast: 104,
              moodLabel: 'Нейро-фото по промпту',
              externalPromptEn: err.englishPrompt || prev.externalPromptEn,
              typographyPlacement: prev.typographyPlacement,
              includeArtist: prev.includeArtist,
              includeTitle: prev.includeTitle,
              textColor: prev.textColor,
              textScale: prev.textScale,
              textUppercase: prev.textUppercase,
            }));
            onNotify('Изображение сгенерировано по вашему промпту.');
            return;
          } catch {
            // Fall through to honest rate-limit message below
          }
        }
        setCooldownSec(err.retryAfterSec);
        setGenError(err.message);
      } else {
        setGenError(
          err instanceof Error ? err.message : 'Не удалось сгенерировать изображение.'
        );
      }
    } finally {
      setIsGenerating(false);
      setGeneratingStatus('');
    }
  };

  const handlePrimaryGenerate = (customPrompt?: string) => {
    if (mode === 'photo') {
      void runFreePhotoGenerate(customPrompt);
    } else if (mode === 'ai-vector') {
      void runAiVectorGenerate(customPrompt);
    } else {
      runLocalGenerate(customPrompt);
    }
  };

  const handleSaveToLibrary = async () => {
    setIsSaving(true);
    try {
      const offscreen = document.createElement('canvas');
      await renderProceduralCover(
        offscreen,
        recipe,
        metadata,
        baseCover?.src ?? null,
        1500
      );
      const dataUrl = offscreen.toDataURL('image/jpeg', 0.92);
      const isTextFree =
        recipe.typographyPlacement === 'none' ||
        (!recipe.includeArtist && !recipe.includeTitle) ||
        !safeLines.combined;
      const lines: string[] = [];
      if (!isTextFree) {
        if (recipe.includeArtist && safeLines.artistLine)
          lines.push(safeLines.artistLine);
        if (recipe.includeTitle && safeLines.titleLine)
          lines.push(safeLines.titleLine);
      }
      const slug = (metadata.mainArtists || 'cover')
        .split(',')[0]
        .trim()
        .toLowerCase()
        .replace(/[^a-zа-яё0-9]+/gi, '_');
      const kind = recipe.generatedImageUrl ? 'ai' : recipe.style;
      const name = `${slug}_${kind}_${String(seedCounter).padStart(2, '0')}.jpg`;
      await onSaveGenerated({
        name,
        dataUrl,
        prompt: prompt.trim(),
        coverText: lines.join('\n'),
        textFree: isTextFree,
      });
      onNotify(`Обложка «${name}» сохранена в медиатеку.`);
    } catch {
      onNotify('Не удалось сохранить обложку в медиатеку.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleExportMaster = async () => {
    setIsExporting(true);
    try {
      const master = document.createElement('canvas');
      await renderProceduralCover(
        master,
        recipe,
        metadata,
        baseCover?.src ?? null,
        3000
      );
      const baseName = [
        metadata.mainArtists.split(',')[0],
        metadata.releaseTitle,
      ]
        .filter(Boolean)
        .join('_');
      const exported = await downloadCanvasAsJpg(
        master,
        baseName || 'sleeve_cover',
        0.94
      );
      onNotify(
        `Скачан мастер ${exported.width}×${exported.height} RGB JPG (${formatBytes(exported.sizeBytes)}).`
      );
    } catch (err) {
      onNotify(
        err instanceof Error
          ? err.message
          : 'Ошибка при экспорте 3000×3000 JPG.'
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleCopyPrompt = async (lang: 'ru' | 'en') => {
    try {
      await navigator.clipboard.writeText(
        lang === 'ru' ? externalPrompts.ru : externalPrompts.en
      );
      setCopiedLang(lang);
      setTimeout(() => setCopiedLang(null), 1800);
    } catch {
      onNotify('Буфер обмена недоступен — выделите текст вручную.');
    }
  };

  const updatePaletteColor = (index: number, hex: string) => {
    setRecipe((prev) => {
      const next = [...prev.palette] as [string, string, string, string];
      next[index] = hex;
      return { ...prev, palette: next };
    });
  };

  return (
    <div className="max-w-[1160px] mx-auto space-y-6">
      {/* Page Title */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Генератор обложек
          </h1>
          <p className="text-[14px] text-[#536471] mt-0.5">
            Введите описание идеи, сгенерируйте обложку и скачайте готовый мастер 3000×3000 RGB JPG.
          </p>
        </div>
        <div className="text-[12px] font-mono tabular-nums text-[#536471] whitespace-nowrap">
          1:1 · 3000×3000 · sRGB · JPG
        </div>
      </div>

      {/* TOP FULL-WIDTH PROMPT COMPOSER (always visible above the fold on every screen size) */}
      <section
        aria-label="Поле ввода промпта для генерации"
        className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-4 sm:p-5 space-y-3"
      >
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
          <label
            htmlFor="cover-prompt-input"
            className="text-[14px] font-semibold text-[#0F1419]"
          >
            Промпт — опишите будущую обложку
          </label>

          {/* Segmented mode switcher */}
          <div
            role="group"
            aria-label="Режим генерации"
            className="inline-flex flex-wrap items-center gap-1 p-1 bg-[#F5F6F8] rounded-md self-start xl:self-auto"
          >
            {MODE_OPTIONS.map((opt) => {
              const active = mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setMode(opt.id);
                    setGenError(null);
                  }}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  {opt.id === 'photo' ? (
                    <ImageIcon className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : opt.id === 'ai-vector' ? (
                    <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <Layers className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col sm:flex-row gap-3 items-stretch">
          <textarea
            id="cover-prompt-input"
            rows={2}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (promptError) setPromptError(null);
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !isGenerating) {
                e.preventDefault();
                handlePrimaryGenerate();
              }
            }}
            placeholder="Например: одинокий маяк в серебристом тумане, ночь, красный свет, зерно плёнки 35мм, без текста"
            className="flex-1 min-h-[88px] sm:min-h-[68px] p-3 text-[14px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-none leading-relaxed"
          />

          <button
            type="button"
            onClick={() => handlePrimaryGenerate()}
            disabled={isGenerating || (mode === 'photo' && cooldownSec > 0)}
            className="inline-flex items-center justify-center gap-2 sm:w-[196px] h-11 sm:h-auto px-5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-60 text-white text-[14px] font-semibold rounded-md whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isGenerating ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : mode === 'photo' ? (
              <ImageIcon className="w-4 h-4" aria-hidden="true" />
            ) : mode === 'ai-vector' ? (
              <Wand2 className="w-4 h-4" aria-hidden="true" />
            ) : (
              <RefreshCw className="w-4 h-4" aria-hidden="true" />
            )}
            <span>
              {isGenerating
                ? 'Генерация…'
                : mode === 'photo' && cooldownSec > 0
                ? `Повтор через ${cooldownSec}с`
                : 'Сгенерировать'}
            </span>
          </button>
        </div>

        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[#536471] mr-0.5">Идеи:</span>
            {PROMPT_QUICK_IDEAS.map((idea) => (
              <button
                key={idea.label}
                type="button"
                onClick={() => {
                  setPrompt(idea.prompt);
                  setPromptError(null);
                  setGenError(null);
                  if (mode === 'local') {
                    runLocalGenerate(idea.prompt);
                  }
                }}
                className="px-2 py-1 text-[12px] text-[#536471] hover:text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] rounded-[4px] whitespace-nowrap cursor-pointer"
              >
                {idea.label}
              </button>
            ))}
          </div>
          <span className="text-[#536471] shrink-0">
            {activeModeInfo.hint}
          </span>
        </div>

        {promptError && (
          <p role="alert" className="text-[12px] font-medium text-[#DC2626]">
            {promptError}
          </p>
        )}

        {genError && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2.5 border-t border-[#DFE3E8] text-[12px]"
          >
            <p className="text-[#DC2626] leading-snug">{genError}</p>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMode('ai-vector');
                  void runAiVectorGenerate();
                }}
                disabled={isGenerating}
                className="h-8 px-3 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer"
              >
                Попробовать ИИ арт-слой
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('local');
                  runLocalGenerate();
                }}
                className="h-8 px-3 text-[12px] font-medium text-white bg-[#0F1419] hover:bg-[#1F2937] rounded-md whitespace-nowrap cursor-pointer"
              >
                Создать мгновенный арт
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 2-COLUMN WORKSPACE (side-by-side already from md/lg so preview pane shows both!) */}
      <div className="grid grid-cols-1 md:grid-cols-[minmax(0,360px)_1fr] xl:grid-cols-[minmax(0,470px)_1fr] gap-6 xl:gap-8 items-start">
        {/* Dominant visual anchor: Live 1:1 square artwork stage */}
        <div className="space-y-4">
          <div className="relative aspect-square w-full bg-[#11151C] rounded-md overflow-hidden border border-[#DFE3E8]">
            <canvas
              ref={canvasRef}
              data-testid="generator-canvas"
              className="w-full h-full block"
              aria-label={`Предпросмотр обложки: ${recipe.moodLabel}`}
            />

            {isGenerating && (
              <div className="absolute inset-0 bg-[#0F1419]/65 flex flex-col items-center justify-center gap-2.5 text-white p-4 text-center">
                <Loader2 className="w-7 h-7 animate-spin" aria-hidden="true" />
                <span className="text-[13px] font-medium">
                  {generatingStatus || 'Создаём обложку…'}
                </span>
              </div>
            )}

            {showGuides && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
              >
                <div className="absolute inset-[7.2%] border border-dashed border-white/65" />
                <div className="absolute left-1/2 inset-y-0 w-px bg-white/30" />
                <div className="absolute top-1/2 inset-x-0 h-px bg-white/30" />
                <div className="absolute top-2.5 left-3 text-[11px] font-mono text-white bg-black/55 px-1.5 py-0.5 rounded">
                  Зона текста · без внешней рамки
                </div>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportMaster}
                disabled={isExporting}
                className="inline-flex items-center gap-2 h-10 px-4 bg-[#0F1419] hover:bg-[#1F2937] disabled:opacity-60 text-white text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isExporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="w-4 h-4" aria-hidden="true" />
                )}
                <span>
                  {isExporting ? 'Рендер 3000px…' : 'Экспорт 3000×3000 JPG'}
                </span>
              </button>

              <button
                type="button"
                onClick={handleSaveToLibrary}
                disabled={isSaving}
                className="inline-flex items-center gap-2 h-10 px-3.5 bg-[#FFFFFF] hover:bg-[#EFF1F4] disabled:opacity-60 text-[#0F1419] border border-[#DFE3E8] text-[13px] font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer"
              >
                <BookmarkPlus className="w-4 h-4" aria-hidden="true" />
                <span>{isSaving ? 'Сохранение…' : 'В медиатеку'}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowGuides((v) => !v)}
              aria-pressed={showGuides}
              className={`inline-flex items-center gap-1.5 h-10 px-3 text-[12px] font-medium rounded-md border whitespace-nowrap shrink-0 cursor-pointer ${
                showGuides
                  ? 'bg-[#EFF1F4] border-[#0F1419] text-[#0F1419]'
                  : 'bg-[#FFFFFF] border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              <Grid className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Сетка</span>
            </button>
          </div>

          {recipe.hasProviderBadge && recipe.generatedImageUrl && (
            <p className="text-[12px] text-[#B45309] leading-relaxed">
              Бесплатное нейро-фото может содержать подпись сервиса в правом нижнем углу —
              правила дистрибуции запрещают чужие логотипы. Проверьте край и при необходимости
              подрежьте его ползунком «Кадрирование краёв» справа (обычно 6–8%).
            </p>
          )}

          {recipe.artDirectionNote && (
            <p className="text-[13px] text-[#536471] leading-relaxed">
              <strong className="font-semibold text-[#0F1419]">
                ИИ арт-дирекшн:
              </strong>{' '}
              {recipe.artDirectionNote}
            </p>
          )}

          {/* Recent generated variants strip */}
          {history.length > 0 && (
            <div className="space-y-2 pt-1">
              <div className="flex items-baseline justify-between text-[12px] text-[#536471]">
                <span className="font-medium text-[#0F1419]">
                  Недавние варианты
                </span>
                <span className="font-mono tabular-nums">{history.length}</span>
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {history.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setPrompt(item.prompt);
                      setRecipe(item.recipe);
                    }}
                    title={`${item.label}: ${item.prompt}`}
                    aria-label={`Вернуть вариант: ${item.label}`}
                    className="w-14 h-14 rounded-[4px] overflow-hidden border border-[#DFE3E8] hover:border-[#0F1419] shrink-0 cursor-pointer bg-[#14171C]"
                  >
                    <img
                      src={item.thumbUrl}
                      alt={item.label}
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            </div>
          )}

          {previewUrl && (
            <StreamingPreview
              src={previewUrl}
              alt="Предпросмотр обложки"
              metadata={metadata}
            />
          )}
        </div>

        {/* Right Column: Fine-tuning & rule-safe typography */}
        <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-5 min-w-0">
          {/* Generated photo controls if raster AI image is active */}
          {recipe.generatedImageUrl && (
            <div className="pb-5 border-b border-[#DFE3E8] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-semibold text-[#0F1419]">
                  Сгенерированное фото ({recipe.generatedProvider || 'ИИ'})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setRecipe((prev) => ({
                      ...prev,
                      generatedImageUrl: null,
                      generatedProvider: undefined,
                      hasProviderBadge: false,
                      imageTrimPercent: 0,
                    }))
                  }
                  className="text-[12px] text-[#536471] hover:text-[#DC2626] cursor-pointer whitespace-nowrap"
                >
                  Убрать фото
                </button>
              </div>

              <label className="block space-y-1">
                <div className="flex items-center justify-between text-[12px] text-[#536471] tabular-nums">
                  <span className="inline-flex items-center gap-1.5">
                    <Scissors className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Кадрирование краёв (срез рамок/угла)</span>
                  </span>
                  <span className="font-mono">{recipe.imageTrimPercent ?? 0}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={12}
                  step={0.5}
                  value={recipe.imageTrimPercent ?? 0}
                  onChange={(e) =>
                    setRecipe((prev) => ({
                      ...prev,
                      imageTrimPercent: Number(e.target.value),
                    }))
                  }
                  className="w-full"
                />
              </label>

              <div className="grid grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                    <span>Контраст</span>
                    <span className="font-mono">{recipe.contrast}%</span>
                  </div>
                  <input
                    type="range"
                    min={80}
                    max={140}
                    value={recipe.contrast}
                    onChange={(e) =>
                      setRecipe((prev) => ({
                        ...prev,
                        contrast: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                    <span>Зерно</span>
                    <span className="font-mono">{recipe.grain}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={65}
                    value={recipe.grain}
                    onChange={(e) =>
                      setRecipe((prev) => ({
                        ...prev,
                        grain: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                    <span>Виньетка</span>
                    <span className="font-mono">{recipe.vignette}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={65}
                    value={recipe.vignette}
                    onChange={(e) =>
                      setRecipe((prev) => ({
                        ...prev,
                        vignette: Number(e.target.value),
                      }))
                    }
                    className="w-full"
                  />
                </label>
              </div>
            </div>
          )}

          {/* Rule-safe typography */}
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-[#0F1419]">
                Типографика по правилам
              </h2>
              <span className="text-[11px] text-[#15803D]">
                Без разрядки пробелами
              </span>
            </div>

            <div className="flex flex-wrap gap-1 p-1 bg-[#F5F6F8] rounded-md">
              {PLACEMENT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() =>
                    setRecipe((prev) => ({
                      ...prev,
                      typographyPlacement: opt.id,
                    }))
                  }
                  className={`px-2.5 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                    recipe.typographyPlacement === opt.id
                      ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                      : 'text-[#536471] hover:text-[#0F1419]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            {recipe.typographyPlacement !== 'none' && (
              <div className="space-y-3 pt-1">
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={recipe.includeArtist}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          includeArtist: e.target.checked,
                        }))
                      }
                      className="rounded border-[#DFE3E8]"
                    />
                    <span>Артист ({safeLines.artistLine || '—'})</span>
                  </label>

                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={recipe.includeTitle}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          includeTitle: e.target.checked,
                        }))
                      }
                      className="rounded border-[#DFE3E8]"
                    />
                    <span>Название ({safeLines.titleLine || '—'})</span>
                  </label>

                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={recipe.textUppercase}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          textUppercase: e.target.checked,
                        }))
                      }
                      className="rounded border-[#DFE3E8]"
                    />
                    <span>Прописные</span>
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-center">
                  <div className="flex items-center gap-1 p-1 bg-[#F5F6F8] rounded-md">
                    {(['auto', 'light', 'dark'] as const).map((tone) => (
                      <button
                        key={tone}
                        type="button"
                        onClick={() =>
                          setRecipe((prev) => ({ ...prev, textColor: tone }))
                        }
                        className={`flex-1 py-1 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                          recipe.textColor === tone
                            ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                            : 'text-[#536471] hover:text-[#0F1419]'
                        }`}
                      >
                        {tone === 'auto'
                          ? 'Авто'
                          : tone === 'light'
                          ? 'Светлый'
                          : 'Тёмный'}
                      </button>
                    ))}
                  </div>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                      <span>Кегль</span>
                      <span className="font-mono">{recipe.textScale}%</span>
                    </div>
                    <input
                      type="range"
                      min={70}
                      max={135}
                      value={recipe.textScale}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          textScale: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Style, Motif & Palette (for Instant Art / AI Vector modes) */}
          {!recipe.generatedImageUrl && (
            <div className="pt-5 border-t border-[#DFE3E8] space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-[13px] font-semibold text-[#0F1419]">
                  Стиль и сюжет (локальный арт)
                </h2>
                <div className="flex items-center gap-3">
                  {recipe.svgOverlay && (
                    <button
                      type="button"
                      onClick={() =>
                        setRecipe((prev) => ({
                          ...prev,
                          svgOverlay: null,
                          artDirectionNote: undefined,
                        }))
                      }
                      className="text-[12px] text-[#536471] hover:text-[#0F1419] cursor-pointer whitespace-nowrap"
                    >
                      Снять SVG
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setRecipe((prev) => ({
                        ...prev,
                        baseImageId: null,
                        seed: prev.seed + 31,
                      }))
                    }
                    className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
                  >
                    Новый вариант
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap gap-1 p-1 bg-[#F5F6F8] rounded-md">
                {STYLE_OPTIONS.map((opt) => {
                  const active = recipe.style === opt.id && !recipe.baseImageId;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        setRecipe((prev) => ({
                          ...prev,
                          style: opt.id,
                          baseImageId: null,
                        }))
                      }
                      className={`px-2.5 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                        active
                          ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                          : 'text-[#536471] hover:text-[#0F1419]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <div className="space-y-1.5">
                <span className="text-[12px] text-[#536471] block">
                  Силуэт в кадре
                </span>
                <div className="flex flex-wrap gap-1">
                  {MOTIF_OPTIONS.map((opt) => {
                    const active = (recipe.motif ?? 'auto') === opt.id && !recipe.baseImageId;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setRecipe((prev) => ({
                            ...prev,
                            motif: opt.id,
                            baseImageId: null,
                            svgOverlay: null,
                          }))
                        }
                        className={`px-2 py-1 text-[12px] rounded-[4px] border whitespace-nowrap cursor-pointer ${
                          active
                            ? 'border-[#0F1419] bg-[#F5F6F8] text-[#0F1419] font-medium'
                            : 'border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-[12px] text-[#536471] mr-1">
                    Палитра
                  </span>
                  {recipe.palette.map((hex, i) => (
                    <label
                      key={i}
                      className="relative w-7 h-7 rounded-[4px] border border-[#DFE3E8] overflow-hidden cursor-pointer block"
                      title={`Цвет ${i + 1}: ${hex}`}
                    >
                      <input
                        type="color"
                        aria-label={`Цвет палитры ${i + 1}`}
                        value={hex}
                        onChange={(e) => updatePaletteColor(i, e.target.value)}
                        className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                      />
                      <span
                        className="block w-full h-full"
                        style={{ backgroundColor: hex }}
                      />
                    </label>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-4 flex-1 min-w-[180px]">
                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                      <span>Зерно</span>
                      <span className="font-mono">{recipe.grain}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={80}
                      value={recipe.grain}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          grain: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>

                  <label className="block space-y-1">
                    <div className="flex justify-between text-[11px] text-[#536471] tabular-nums">
                      <span>Сложность</span>
                      <span className="font-mono">{recipe.complexity}/10</span>
                    </div>
                    <input
                      type="range"
                      min={2}
                      max={10}
                      value={recipe.complexity}
                      onChange={(e) =>
                        setRecipe((prev) => ({
                          ...prev,
                          complexity: Number(e.target.value),
                        }))
                      }
                      className="w-full"
                    />
                  </label>
                </div>
              </div>
            </div>
          )}

          {/* Optional photographic base texture from library */}
          <div className="pt-5 border-t border-[#DFE3E8] space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[13px] font-semibold text-[#0F1419]">
                Фото-подложка из медиатеки
              </h2>
              {baseCover && !recipe.generatedImageUrl && (
                <span className="text-[11px] font-mono tabular-nums text-[#536471]">
                  Слой {recipe.baseImageOpacity}%
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 overflow-x-auto pb-1">
              <button
                type="button"
                onClick={() =>
                  setRecipe((prev) => ({
                    ...prev,
                    baseImageId: null,
                    generatedImageUrl: null,
                    hasProviderBadge: false,
                  }))
                }
                className={`h-12 px-3 rounded-[4px] border text-[12px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  recipe.baseImageId === null && !recipe.generatedImageUrl
                    ? 'border-[#0F1419] bg-[#F5F6F8] text-[#0F1419]'
                    : 'border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                Чистый арт
              </button>

              {covers.map((item) => {
                const active =
                  recipe.baseImageId === item.id && !recipe.generatedImageUrl;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      setRecipe((prev) => ({
                        ...prev,
                        generatedImageUrl: null,
                        hasProviderBadge: false,
                        baseImageId: item.id,
                        baseImageOpacity:
                          prev.baseImageId === null ? 88 : prev.baseImageOpacity,
                      }))
                    }
                    aria-label={`Использовать ${item.name} как фото-подложку`}
                    className={`relative w-12 h-12 rounded-[4px] overflow-hidden border-2 shrink-0 cursor-pointer ${
                      active
                        ? 'border-[#0F1419]'
                        : 'border-transparent opacity-80 hover:opacity-100'
                    }`}
                  >
                    <SafeImage
                      src={item.src}
                      alt={item.name}
                      className="w-full h-full object-cover"
                    />
                  </button>
                );
              })}
            </div>

            {baseCover && !recipe.generatedImageUrl && (
              <input
                type="range"
                aria-label="Плотность фото-подложки"
                min={15}
                max={100}
                value={recipe.baseImageOpacity}
                onChange={(e) =>
                  setRecipe((prev) => ({
                    ...prev,
                    baseImageOpacity: Number(e.target.value),
                  }))
                }
                className="w-full"
              />
            )}
          </div>

          {/* Collapsible external prompt exporter */}
          <div className="pt-4 border-t border-[#DFE3E8]">
            <button
              type="button"
              aria-expanded={showExternal}
              onClick={() => setShowExternal((v) => !v)}
              className="w-full flex items-center justify-between text-[13px] font-medium text-[#536471] hover:text-[#0F1419] cursor-pointer"
            >
              <span>Готовый промпт для внешних генераторов (RU / EN)</span>
              {showExternal ? (
                <ChevronUp className="w-4 h-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="w-4 h-4" aria-hidden="true" />
              )}
            </button>

            {showExternal && (
              <div className="mt-3 space-y-3 text-[12px]">
                <p className="text-[#536471] leading-relaxed">
                  Скопируйте промпт с запретом рамок, логотипов и лишнего текста для
                  любого стороннего фото-генератора, затем загрузите файл сюда для
                  проверки, гибрида и экспорта 3000×3000 JPG.
                </p>

                {(['ru', 'en'] as const).map((lang) => (
                  <div key={lang} className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-[#0F1419]">
                        {lang === 'ru' ? 'На русском' : 'In English'}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleCopyPrompt(lang)}
                        className="inline-flex items-center gap-1 text-[#1D4ED8] hover:text-[#1E40AF] font-medium cursor-pointer"
                      >
                        {copiedLang === lang ? (
                          <Check
                            className="w-3.5 h-3.5 text-[#15803D]"
                            aria-hidden="true"
                          />
                        ) : (
                          <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>
                          {copiedLang === lang ? 'Скопировано' : 'Копировать'}
                        </span>
                      </button>
                    </div>
                    <p className="p-2.5 bg-[#F5F6F8] border border-[#DFE3E8] rounded-md text-[#0F1419] leading-relaxed select-all">
                      {lang === 'ru' ? externalPrompts.ru : externalPrompts.en}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
