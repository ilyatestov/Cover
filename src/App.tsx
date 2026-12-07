import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { X } from 'lucide-react';
import type { CoverAsset, ReleaseMetadata, WorkspaceTab } from './types/cover';
import { analyzeImagePixels } from './utils/canvasEngine';
import {
  loadMetadata,
  loadSavedCovers,
  loadWinnerId,
  persistCovers,
  resetDemoLibrary,
  saveMetadata,
  saveWinnerId,
} from './utils/storage';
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
  const [metadata, setMetadata] = useState<ReleaseMetadata>(() => loadMetadata());
  const [covers, setCovers] = useState<CoverAsset[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedCoverId, setSelectedCoverId] = useState<string | null>(null);
  const [winnerId, setWinnerId] = useState<string | null>(() => loadWinnerId());
  const [notice, setNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const measuringIdsRef = useRef<Set<string>>(new Set());

  const notify = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4500);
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
    return () => {
      active = false;
    };
  }, []);

  // Persist covers to IndexedDB after initial load
  useEffect(() => {
    if (!loaded) return;
    persistCovers(covers);
  }, [covers, loaded]);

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
      (c) => !c.metrics && !measuringIdsRef.current.has(c.id)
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
          added.push({
            id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            name: file.name,
            src: dataUrl,
            source: 'upload',
            createdAt: Date.now() + added.length,
            mimeType: mime,
            fileSizeBytes: file.size,
            coverText: '',
            textFree: true,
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

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleUploadFiles(e.target.files);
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
      }
    ) => {
      const approxBytes = Math.round((params.dataUrl.length * 3) / 4);
      const metrics = await analyzeImagePixels(
        params.dataUrl,
        'image/jpeg',
        approxBytes
      );
      const asset: CoverAsset = {
        id: `${source}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        name: params.name,
        src: params.dataUrl,
        source,
        createdAt: Date.now(),
        mimeType: 'image/jpeg',
        fileSizeBytes: approxBytes,
        prompt: params.prompt,
        coverText: params.coverText,
        textFree: params.textFree,
        metrics,
        attestation: {
          ownsRights: true,
          personConsent: true,
          noPlagiarism: true,
        },
        aiAudit: null,
      };
      setCovers((prev) => [asset, ...prev]);
      setSelectedCoverId(asset.id);
    },
    []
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
        />

        <main className="flex-1 min-w-0 p-5 sm:p-8">
          {!loaded ? (
            <div className="max-w-[1160px] mx-auto py-16 text-[14px] text-[#536471]">
              Загрузка медиатеки…
            </div>
          ) : activeTab === 'generate' ? (
            <GeneratorView
              metadata={metadata}
              covers={covers}
              onSaveGenerated={(params) =>
                handleSaveCanvasAsset('generated', params)
              }
              onNotify={notify}
            />
          ) : activeTab === 'analyze' ? (
            <AnalyzerView
              cover={selectedCover}
              metadata={metadata}
              isWinner={Boolean(selectedCover && selectedCover.id === winnerId)}
              onUpdateCover={handleUpdateCover}
              onSetWinner={handleSetWinner}
              onTriggerUpload={triggerUpload}
              onNotify={notify}
            />
          ) : activeTab === 'hybrid' ? (
            <HybridView
              covers={covers}
              metadata={metadata}
              onSaveHybrid={(params) => handleSaveCanvasAsset('hybrid', params)}
              onTriggerUpload={triggerUpload}
              onNotify={notify}
            />
          ) : activeTab === 'compare' ? (
            <CompareView
              covers={covers}
              metadata={metadata}
              winnerId={winnerId}
              onSetWinner={handleSetWinner}
              onInspectCover={(id) => {
                setSelectedCoverId(id);
                setActiveTab('analyze');
              }}
              onTriggerUpload={triggerUpload}
              onNotify={notify}
            />
          ) : (
            <RulesView metadata={metadata} />
          )}
        </main>
      </div>
    </div>
  );
}
