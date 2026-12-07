import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { X } from 'lucide-react';
import type {
  ArtRecipe,
  CoverAsset,
  CoverTextStatus,
  GenerationMode,
  HybridConfig,
  ReleaseMetadata,
  ResolutionInfo,
  UpscaleMetadata,
  WorkspaceTab,
} from './types/cover';
import { analyzeImagePixels } from './utils/canvasEngine';
import { fetchApiHealth } from './utils/apiClient';
import {
  loadMetadata,
  loadSavedCovers,
  loadThemePreference,
  loadWinnerId,
  parseLibraryBackup,
  persistCovers,
  resetDemoLibrary,
  saveMetadata,
  saveThemePreference,
  saveWinnerId,
  serializeLibraryBackupAsync,
} from './utils/storage';
import type { StudioTheme } from './utils/storage';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { GeneratorView } from './components/GeneratorView';
import { AnalyzerView } from './components/AnalyzerView';
import { HybridView } from './components/HybridView';
import { CompareView } from './components/CompareView';
import { RulesView } from './components/RulesView';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`Не удалось прочитать ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('generate');
  const [theme, setTheme] = useState<StudioTheme>(() => loadThemePreference());
  const [metadata, setMetadata] = useState<ReleaseMetadata>(() => loadMetadata());
  const [covers, setCovers] = useState<CoverAsset[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedCoverId, setSelectedCoverId] = useState<string | null>(null);
  const [winnerId, setWinnerId] = useState<string | null>(() => loadWinnerId());
  const [notice, setNotice] = useState<string | null>(null);
  const [externalUpscalerConfigured, setExternalUpscalerConfigured] = useState(false);
  const [aiConfigured, setAiConfigured] = useState(false);
  const [hybridLaunch, setHybridLaunch] = useState<{
    nonce: number;
    patch: Partial<HybridConfig>;
  } | null>(null);
  const [generatorLaunch, setGeneratorLaunch] = useState<{
    nonce: number;
    prompt?: string;
    recipe: Partial<ArtRecipe>;
    autoVariations?: boolean;
  } | null>(null);
  const [compareLaunch, setCompareLaunch] = useState<{
    nonce: number;
    ids: string[];
  } | null>(null);
  const [refineLaunchNonce, setRefineLaunchNonce] = useState<number>(0);
  const quotaWarnedRef = useRef(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const measuringIdsRef = useRef<Set<string>>(new Set());

  const notify = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4800);
  }, []);

  // Sync studio dark/light theme class on root <html>
  useEffect(() => {
    document.documentElement.classList.toggle('theme-dark', theme === 'dark');
    saveThemePreference(theme);
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Load saved covers from IndexedDB (seeds starter covers on first visit)
  useEffect(() => {
    let active = true;
    loadSavedCovers().then((items) => {
      if (!active) return;
      setCovers(items);
      setSelectedCoverId(items[0]?.id ?? null);
      setLoaded(true);
    });
    fetchApiHealth()
      .then((health) => {
        if (active) {
          setExternalUpscalerConfigured(Boolean(health.externalUpscalerConfigured));
          setAiConfigured(Boolean(health.aiConfigured));
        }
      })
      .catch(() => {
        // Offline / local-only mode keeps external upscaler & AI disabled
      });
    return () => {
      active = false;
    };
  }, []);

  // Debounced incremental diff-based persist to IndexedDB (~800ms)
  useEffect(() => {
    if (!loaded) return;
    const timer = window.setTimeout(() => {
      void persistCovers(covers).then((res) => {
        if (res.quotaExceeded && !quotaWarnedRef.current) {
          quotaWarnedRef.current = true;
          notify(
            'Хранилище браузера заполнено — удалите лишние обложки или сделайте JSON-бэкап, чтобы новые сохранялись.'
          );
        } else if (res.ok) {
          quotaWarnedRef.current = false;
        }
      });
    }, 800);
    return () => window.clearTimeout(timer);
  }, [covers, loaded, notify]);

  // Persist release form metadata
  const handleChangeMetadata = useCallback((next: ReleaseMetadata) => {
    setMetadata(next);
    saveMetadata(next);
  }, []);

  // Persist selected winner
  const handleSetWinner = useCallback((id: string) => {
    setWinnerId(id);
    saveWinnerId(id);
  }, []);

  // Automatically measure real pixel metrics for any cover missing them
  useEffect(() => {
    if (!loaded) return;
    const unmeasured = covers.filter(
      (c) =>
        (!c.metrics ||
          typeof c.metrics.qrDetected !== 'boolean' ||
          typeof c.metrics.hasAlpha !== 'boolean' ||
          typeof c.metrics.colorSpaceVerified !== 'boolean') &&
        !measuringIdsRef.current.has(c.id)
    );
    if (unmeasured.length === 0) return;

    for (const item of unmeasured) {
      measuringIdsRef.current.add(item.id);
      analyzeImagePixels(item.src, item.mimeType, item.fileSizeBytes)
        .then((metrics) => {
          setCovers((prev) =>
            prev.map((c) => (c.id === item.id ? { ...c, metrics } : c))
          );
        })
        .catch(() => {
          // Leave metrics null if image cannot be decoded
        })
        .finally(() => {
          measuringIdsRef.current.delete(item.id);
        });
    }
  }, [covers, loaded]);

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const added: CoverAsset[] = [];
      let skipped = 0;

      for (const file of files) {
        const mime = file.type || (file.name.match(/\.png$/i) ? 'image/png' : 'image/jpeg');
        if (!ACCEPTED_TYPES.has(mime.toLowerCase()) || file.size > MAX_UPLOAD_BYTES) {
          skipped++;
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const metrics = await analyzeImagePixels(dataUrl, mime, file.size);
          const safeName =
            file.name && file.name !== 'image.png'
              ? file.name
              : `pasted_${new Date().toISOString().slice(11, 19).replace(/:/g, '-')}.${
                  mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg'
                }`;
          const uploadResolution: ResolutionInfo = {
            nativeWidth: metrics.width,
            nativeHeight: metrics.height,
            workingWidth: metrics.width,
            workingHeight: metrics.height,
            isUpscaled: false,
            upscaleFactor: 1,
            upscaleMethod: null,
          };
          added.push({
            id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: safeName,
            src: dataUrl,
            source: 'upload',
            createdAt: Date.now() + added.length,
            mimeType: mime,
            fileSizeBytes: file.size,
            coverText: '',
            textStatus: 'unknown',
            textFree: false,
            sourceSize: Math.min(metrics.width, metrics.height),
            resolutionInfo: uploadResolution,
            metrics,
            attestation: {
              ownsRights: false,
              personConsent: false,
              noPlagiarism: false,
            },
            aiAudit: null,
          });
        } catch {
          skipped++;
        }
      }

      if (added.length > 0) {
        setCovers((prev) => [...added, ...prev]);
        setSelectedCoverId(added[0].id);
        setActiveTab('analyze');
        notify(
          added.length === 1
            ? `Загружена обложка «${added[0].name}» — открыт анализ правил.`
            : `Загружено обложек: ${added.length}.`
        );
      } else if (skipped > 0) {
        notify('Поддерживаются только JPG, PNG и WEBP до 25 МБ.');
      }
    },
    [notify]
  );

  // Global Ctrl+V clipboard image paste upload
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items || items.length === 0) return;
      const imageFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) imageFiles.push(f);
        }
      }
      if (imageFiles.length === 0) return;
      e.preventDefault();
      void handleUploadFiles(imageFiles);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [handleUploadFiles]);

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      void handleUploadFiles(e.target.files);
      e.target.value = '';
    }
  };

  const triggerUpload = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleSaveCanvasAsset = useCallback(
    async (
      source: 'generated' | 'hybrid',
      params: {
        name: string;
        dataUrl: string;
        prompt: string;
        coverText: string;
        textFree: boolean;
        textStatus?: CoverTextStatus;
        letterSpacingPx?: number;
        upscaledFrom?: UpscaleMetadata | null;
        sourceSize?: number;
        parentIds?: string[];
        seed?: number;
        generationMode?: GenerationMode | 'hybrid' | 'neural-blend' | 'refine';
        recipe?: ArtRecipe;
        hybridConfig?: HybridConfig;
        recipeSnapshot?: Partial<ArtRecipe>;
        hybridSnapshot?: HybridConfig;
      }
    ): Promise<string> => {
      const mimeType = params.dataUrl.startsWith('data:image/png')
        ? 'image/png'
        : params.dataUrl.startsWith('data:image/webp')
        ? 'image/webp'
        : 'image/jpeg';
      const approxBytes = Math.round(((params.dataUrl.split(',')[1]?.length ?? params.dataUrl.length) * 3) / 4);
      const metrics = await analyzeImagePixels(params.dataUrl, mimeType, approxBytes);
      const uniqueParents = Array.from(new Set((params.parentIds ?? []).filter(Boolean)));
      const id = `${source}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const inferredSourceSize =
        params.sourceSize ??
        params.upscaledFrom?.sourceWidth ??
        (params.recipe?.generatedImageUrl ? params.recipe.generatedSourceSize : undefined);

      const nativeW =
        params.sourceSize ??
        params.upscaledFrom?.sourceWidth ??
        inferredSourceSize ??
        metrics.width;
      const nativeH =
        params.sourceSize ??
        params.upscaledFrom?.sourceHeight ??
        inferredSourceSize ??
        metrics.height;
      const nativeMin = Math.max(1, Math.min(nativeW, nativeH));
      const workingMin = Math.min(metrics.width, metrics.height);
      const isUpscaled = workingMin > nativeMin + 2 || Boolean(params.upscaledFrom);
      const upscaleFactor = isUpscaled
        ? Number((Math.max(workingMin, nativeMin) / nativeMin).toFixed(2))
        : 1;
      const resolutionInfo: ResolutionInfo = {
        nativeWidth: nativeW,
        nativeHeight: nativeH,
        workingWidth: metrics.width,
        workingHeight: metrics.height,
        isUpscaled,
        upscaleFactor,
        upscaleMethod: params.upscaledFrom?.method ?? (isUpscaled ? 'multi-step-unsharp' : null),
      };

      const resolvedTextStatus: CoverTextStatus =
        params.textStatus ??
        (params.textFree ? 'no-text' : params.coverText.trim().length > 0 ? 'has-text' : 'unknown');

      const asset: CoverAsset = {
        id,
        name: params.name,
        src: params.dataUrl,
        source,
        createdAt: Date.now(),
        mimeType,
        fileSizeBytes: approxBytes,
        prompt: params.prompt,
        coverText: params.coverText,
        textStatus: resolvedTextStatus,
        textFree: resolvedTextStatus === 'no-text',
        letterSpacingPx: params.letterSpacingPx ?? 0,
        metrics,
        // Legal rights/plagiarism/consent must always be confirmed explicitly by the user
        attestation: {
          ownsRights: false,
          personConsent: false,
          noPlagiarism: false,
        },
        aiAudit: null,
        upscaledFrom: params.upscaledFrom ?? null,
        resolutionInfo,
        sourceSize: inferredSourceSize ?? nativeMin,
        parentIds: uniqueParents.length > 0 ? uniqueParents : undefined,
        parents: uniqueParents.length > 0 ? uniqueParents : undefined,
        seed: params.seed,
        generationMode: params.generationMode ?? (source === 'hybrid' ? 'hybrid' : 'local'),
        recipe: params.recipe,
        hybridConfig: params.hybridConfig,
        recipeSnapshot: params.recipeSnapshot ?? params.recipe,
        hybridSnapshot: params.hybridSnapshot ?? params.hybridConfig,
      };
      setCovers((prev) => [asset, ...prev]);
      setSelectedCoverId(asset.id);
      return id;
    },
    []
  );

  const handleOpenInHybrid = useCallback((patch: Partial<HybridConfig>) => {
    setHybridLaunch({ nonce: Date.now(), patch });
    setActiveTab('hybrid');
  }, []);

  const handleOpenInGenerator = useCallback(
    (payload: { prompt?: string; recipe: Partial<ArtRecipe>; autoVariations?: boolean }) => {
      setGeneratorLaunch({
        nonce: Date.now(),
        prompt: payload.prompt,
        recipe: payload.recipe,
        autoVariations: payload.autoVariations,
      });
      setActiveTab('generate');
    },
    []
  );

  const handleRestoreRecipeFromSidebar = useCallback(
    (cover: CoverAsset) => {
      const hCfg = cover.hybridConfig ?? cover.hybridSnapshot;
      if (hCfg) {
        handleOpenInHybrid(hCfg);
        notify(`Рецепт гибрида «${cover.name}» открыт в студии.`);
        return;
      }
      const gRec = cover.recipe ?? cover.recipeSnapshot;
      if (gRec || cover.prompt) {
        handleOpenInGenerator({
          prompt: cover.prompt,
          recipe: gRec ?? { seed: cover.seed },
        });
        notify(`Рецепт «${cover.name}» открыт в «Генераторе».`);
      }
    },
    [handleOpenInGenerator, handleOpenInHybrid, notify]
  );

  const handleSendToCompare = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      setCompareLaunch({ nonce: Date.now(), ids });
      setActiveTab('compare');
      notify(`В «Выбор» передано вариантов: ${ids.length}.`);
    },
    [notify]
  );

  const handleExportBackup = useCallback(async () => {
    try {
      const json = await serializeLibraryBackupAsync(covers, metadata, winnerId);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const dateStr = new Date().toISOString().slice(0, 10);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sleeve_backup_${dateStr}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      notify(`Экспортирован JSON-бэкап (${covers.length} обложек).`);
    } catch {
      notify('Не удалось создать JSON-бэкап медиатеки.');
    }
  }, [covers, metadata, winnerId, notify]);

  const handleImportBackup = useCallback(
    async (file: File) => {
      if (file.size > 120 * 1024 * 1024) {
        notify('Файл бэкапа слишком большой (максимум 120 МБ).');
        return;
      }
      try {
        const text = await file.text();
        const parsed = parseLibraryBackup(text);
        if (!parsed.ok) {
          notify(parsed.error);
          return;
        }
        setCovers((prev) => {
          const existingIds = new Set(prev.map((c) => c.id));
          const merged = [...parsed.covers.filter((c) => !existingIds.has(c.id)), ...prev];
          return merged.slice(0, 60);
        });
        if (parsed.metadata) {
          handleChangeMetadata({ ...metadata, ...parsed.metadata });
        }
        if (parsed.winnerId) {
          handleSetWinner(parsed.winnerId);
        }
        setSelectedCoverId(parsed.covers[0]?.id ?? null);
        notify(`Импортировано обложек из бэкапа: ${parsed.covers.length}.`);
      } catch {
        notify('Ошибка чтения JSON-файла бэкапа.');
      }
    },
    [handleChangeMetadata, handleSetWinner, metadata, notify]
  );

  const handleUpdateCover = useCallback(
    (id: string, patch: Partial<CoverAsset>) => {
      setCovers((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...patch } : c))
      );
    },
    []
  );

  const handleDeleteCover = useCallback(
    (id: string) => {
      setCovers((prev) => {
        const next = prev.filter((c) => c.id !== id);
        if (selectedCoverId === id) {
          setSelectedCoverId(next[0]?.id ?? null);
        }
        return next;
      });
      if (winnerId === id) {
        setWinnerId(null);
        saveWinnerId(null);
      }
      notify('Обложка удалена из медиатеки.');
    },
    [selectedCoverId, winnerId, notify]
  );

  const handleResetDemo = useCallback(async () => {
    const restored = await resetDemoLibrary();
    setCovers(restored);
    setSelectedCoverId(restored[0]?.id ?? null);
    notify('Стартовые примеры восстановлены.');
  }, [notify]);

  const handleSelectFromSidebar = useCallback(
    (id: string) => {
      setSelectedCoverId(id);
      if (activeTab === 'rules' || activeTab === 'generate') {
        setActiveTab('analyze');
      }
    },
    [activeTab]
  );

  const selectedCover =
    covers.find((c) => c.id === selectedCoverId) ?? covers[0] ?? null;

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F6F8] text-[#0F1419]">
      <input
        ref={fileInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        onChange={handleFileInputChange}
        className="hidden"
        aria-label="Загрузить файлы обложек"
      />

      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        onTriggerUpload={triggerUpload}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />

      {notice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-40 max-w-sm bg-[#0F1419] text-white text-[13px] px-4 py-3 rounded-md shadow-lg flex items-center justify-between gap-3"
        >
          <span className="leading-snug">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Скрыть уведомление"
            className="text-white/75 hover:text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="flex-1 w-full max-w-[1440px] mx-auto flex flex-col lg:flex-row">
        <Sidebar
          metadata={metadata}
          onChangeMetadata={handleChangeMetadata}
          covers={covers}
          loading={!loaded}
          selectedCoverId={selectedCover?.id ?? null}
          winnerId={winnerId}
          onSelectCover={handleSelectFromSidebar}
          onDeleteCover={handleDeleteCover}
          onUploadFiles={handleUploadFiles}
          onResetDemo={handleResetDemo}
          onTriggerUpload={triggerUpload}
          onExportBackup={handleExportBackup}
          onImportBackup={handleImportBackup}
          onRestoreRecipe={handleRestoreRecipeFromSidebar}
        />

        <main className="flex-1 min-w-0 p-5 sm:p-8">
          {!loaded ? (
            <div className="max-w-[1160px] mx-auto py-16 text-[14px] text-[#536471]">
              Загрузка медиатеки…
            </div>
          ) : (
            <>
              {/* Keep heavy interactive workspaces mounted via CSS so tab switches never drop state */}
              <div className={activeTab === 'generate' ? '' : 'hidden'}>
                <GeneratorView
                  metadata={metadata}
                  covers={covers}
                  launchRequest={generatorLaunch}
                  onSaveGenerated={(params) =>
                    handleSaveCanvasAsset('generated', params)
                  }
                  onSendToCompare={handleSendToCompare}
                  onNotify={notify}
                />
              </div>

              {activeTab === 'analyze' && (
                <AnalyzerView
                  cover={selectedCover}
                  covers={covers}
                  metadata={metadata}
                  isWinner={Boolean(selectedCover && selectedCover.id === winnerId)}
                  externalUpscalerConfigured={externalUpscalerConfigured}
                  aiConfigured={aiConfigured}
                  refineLaunchNonce={refineLaunchNonce}
                  onUpdateCover={handleUpdateCover}
                  onSaveNewVersion={(params) =>
                    handleSaveCanvasAsset('generated', {
                      name: params.name,
                      dataUrl: params.dataUrl,
                      prompt: params.prompt,
                      coverText: params.coverText ?? '',
                      textFree: params.textFree ?? false,
                      textStatus: params.textStatus,
                      parentIds: params.parentIds,
                      sourceSize: params.sourceSize,
                      upscaledFrom: params.upscaledFrom ?? null,
                      generationMode: params.generationMode ?? 'refine',
                    })
                  }
                  onSetWinner={handleSetWinner}
                  onSelectCover={setSelectedCoverId}
                  onOpenInHybrid={handleOpenInHybrid}
                  onOpenInGenerator={handleOpenInGenerator}
                  onTriggerUpload={triggerUpload}
                  onNotify={notify}
                />
              )}

              <div className={activeTab === 'hybrid' ? '' : 'hidden'}>
                <HybridView
                  covers={covers}
                  metadata={metadata}
                  launchRequest={hybridLaunch}
                  onSaveHybrid={(params) => handleSaveCanvasAsset('hybrid', params)}
                  onSendToCompare={handleSendToCompare}
                  onTriggerUpload={triggerUpload}
                  onNotify={notify}
                />
              </div>

              <div className={activeTab === 'compare' ? '' : 'hidden'}>
                <CompareView
                  covers={covers}
                  metadata={metadata}
                  winnerId={winnerId}
                  launchRequest={compareLaunch}
                  onSetWinner={handleSetWinner}
                  onInspectCover={(id) => {
                    setSelectedCoverId(id);
                    setActiveTab('analyze');
                  }}
                  onRefineCover={(id) => {
                    setSelectedCoverId(id);
                    setRefineLaunchNonce((n) => n + 1);
                    setActiveTab('analyze');
                  }}
                  onBlendPair={(leftId, rightId) => {
                    handleOpenInHybrid({
                      primaryId: leftId,
                      secondaryId: rightId,
                      balance: 50,
                      layout: 'double-exposure',
                      blendMode: 'screen',
                    });
                    notify('Пара A и B открыта в «Гибриде» — выберите промежуточный вариант.');
                  }}
                  onTriggerUpload={triggerUpload}
                  onNotify={notify}
                />
              </div>

              {activeTab === 'rules' && (
                <RulesView
                  metadata={metadata}
                  onChangeMetadata={handleChangeMetadata}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

