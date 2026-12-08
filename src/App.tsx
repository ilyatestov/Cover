import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { X } from 'lucide-react';
import type {
  ArtRecipe,
  CoverAsset,
  CoverTextStatus,
  DistributorProfileId,
  FeatPrefix,
  GenerationHistoryEntry,
  GenerationMode,
  GenerationReproducibilityRecord,
  HybridConfig,
  ProjectTypographySettings,
  ProjectWorkspaceId,
  ReleaseMetadata,
  ReleaseProject,
  ResolutionInfo,
  TopNavSection,
  UpscaleMetadata,
  WorkspaceTab,
} from './types/cover';
import { SEED_COVERS } from './data/seedCovers';
import { analyzeImagePixels } from './utils/canvasEngine';
import { fetchApiHealth } from './utils/apiClient';
import {
  DEFAULT_PROJECT_ID,
  appendComparisonRecord,
  appendGenerationHistory,
  appendHybridRecord,
  assignOrphanCoversToProject,
  cloneMetadata,
  cloneTypography,
  createReleaseProject,
  deleteProjectById,
  duplicateReleaseProject,
  getCoversForProject,
  getReferencesForProject,
  updateProjectById,
} from './utils/projects';
import {
  loadActiveProjectId,
  loadProjects,
  loadSavedCovers,
  loadThemePreference,
  parseLibraryBackup,
  persistCovers,
  saveActiveProjectId,
  saveMetadata,
  saveProjects,
  saveThemePreference,
  saveWinnerId,
  serializeLibraryBackupAsync,
} from './utils/storage';
import type { StudioTheme } from './utils/storage';
import { Header } from './components/Header';
import { Sidebar } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { LibraryView } from './components/LibraryView';
import type { LibraryFilterMode } from './components/LibraryView';
import { GeneratorView } from './components/GeneratorView';
import type { GeneratorLaunchRequest } from './components/GeneratorView';
import { HybridView } from './components/HybridView';
import { EditorView } from './components/EditorView';
import { CompareView } from './components/CompareView';
import { AnalyzerView } from './components/AnalyzerView';
import { MasterExportView } from './components/MasterExportView';
import { RulesView } from './components/RulesView';

const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ACCEPTED_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const STUDIO_WORKSPACES: Array<{ id: ProjectWorkspaceId; label: string }> = [
  { id: 'generate', label: 'Генератор' },
  { id: 'hybrid', label: 'Fusion Studio' },
  { id: 'editor', label: 'Редактор' },
  { id: 'compare', label: 'Сравнение' },
  { id: 'analyze', label: 'Анализ' },
  { id: 'export', label: 'Мастер-экспорт' },
];

const STUDIO_WORKSPACE_IDS = new Set<string>(STUDIO_WORKSPACES.map((w) => w.id));

function isStudioWorkspace(tab: WorkspaceTab): tab is ProjectWorkspaceId {
  return STUDIO_WORKSPACE_IDS.has(tab);
}

function getInitialTabFromUrl(): WorkspaceTab {
  if (typeof window === 'undefined') return 'dashboard';
  try {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get('tab');
    if (
      tab === 'dashboard' ||
      tab === 'library' ||
      tab === 'rules' ||
      tab === 'generate' ||
      tab === 'hybrid' ||
      tab === 'editor' ||
      tab === 'compare' ||
      tab === 'analyze' ||
      tab === 'export'
    ) {
      return tab;
    }
    if (params.get('autostart') === '1') {
      return 'generate';
    }
  } catch {
    // Ignore URL parse errors
  }
  return 'dashboard';
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error(`Не удалось прочитать ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [projects, setProjects] = useState<ReleaseProject[]>(() => loadProjects());
  const [activeProjectId, setActiveProjectId] = useState<string>(() =>
    loadActiveProjectId(loadProjects())
  );
  const [activeTab, setActiveTab] = useState<WorkspaceTab>(() =>
    getInitialTabFromUrl()
  );
  const [lastStudioWorkspace, setLastStudioWorkspace] =
    useState<ProjectWorkspaceId>('generate');
  const [libraryInitialMode, setLibraryInitialMode] =
    useState<LibraryFilterMode>('all');
  const [libraryKeyNonce, setLibraryKeyNonce] = useState(0);

  const [theme, setTheme] = useState<StudioTheme>(() => loadThemePreference());
  const [covers, setCovers] = useState<CoverAsset[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedCoverId, setSelectedCoverId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [externalUpscalerConfigured, setExternalUpscalerConfigured] =
    useState(false);
  const [aiConfigured, setAiConfigured] = useState(false);

  const [hybridLaunch, setHybridLaunch] = useState<{
    nonce: number;
    patch: Partial<HybridConfig>;
  } | null>(null);
  const [generatorLaunch, setGeneratorLaunch] =
    useState<GeneratorLaunchRequest | null>(null);
  const [compareLaunch, setCompareLaunch] = useState<{
    nonce: number;
    ids: string[];
  } | null>(null);
  const [refineLaunchNonce, setRefineLaunchNonce] = useState<number>(0);

  const quotaWarnedRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const measuringIdsRef = useRef<Set<string>>(new Set());

  const activeProject = useMemo(
    () => projects.find((p) => p.id === activeProjectId) ?? projects[0],
    [projects, activeProjectId]
  );

  const metadata = activeProject.metadata;
  const winnerId = activeProject.winnerId;

  const projectCovers = useMemo(
    () => getCoversForProject(covers, activeProject.id),
    [covers, activeProject.id]
  );

  const projectReferences = useMemo(
    () => getReferencesForProject(covers, activeProject),
    [covers, activeProject]
  );

  const selectedCover = useMemo(
    () =>
      projectCovers.find((c) => c.id === selectedCoverId) ??
      projectCovers[0] ??
      null,
    [projectCovers, selectedCoverId]
  );

  const referencePool = useMemo(() => {
    const seen = new Set<string>();
    const out: CoverAsset[] = [];
    for (const c of [...projectCovers, ...projectReferences, ...covers]) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
    }
    return out;
  }, [projectCovers, projectReferences, covers]);

  const notify = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setNotice(null), 4800);
  }, []);

  // Track last active studio workspace so clicking "Студия" returns smoothly
  useEffect(() => {
    if (isStudioWorkspace(activeTab)) {
      setLastStudioWorkspace(activeTab);
    }
  }, [activeTab]);

  // Persist projects and active project ID to localStorage
  useEffect(() => {
    saveProjects(projects);
  }, [projects]);

  useEffect(() => {
    saveActiveProjectId(activeProject.id);
  }, [activeProject.id]);

  // Sync studio dark/light theme class on root <html>
  useEffect(() => {
    document.documentElement.classList.toggle('theme-dark', theme === 'dark');
    saveThemePreference(theme);
  }, [theme]);

  const handleToggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }, []);

  // Keep selectedCoverId pointing inside the active project when switching projects
  useEffect(() => {
    if (!loaded) return;
    if (selectedCoverId && projectCovers.some((c) => c.id === selectedCoverId)) {
      return;
    }
    setSelectedCoverId(projectCovers[0]?.id ?? null);
  }, [activeProject.id, projectCovers, selectedCoverId, loaded]);

  // Load saved covers from IndexedDB & migrate orphan covers to starter project
  useEffect(() => {
    let active = true;
    const initialProjects = loadProjects();
    const validIds = new Set(initialProjects.map((p) => p.id));
    const fallbackProjectId = validIds.has(DEFAULT_PROJECT_ID)
      ? DEFAULT_PROJECT_ID
      : initialProjects[0]?.id ?? DEFAULT_PROJECT_ID;
    const initialActiveId = loadActiveProjectId(initialProjects);

    loadSavedCovers().then((items) => {
      if (!active) return;
      const normalized = assignOrphanCoversToProject(
        items,
        fallbackProjectId,
        validIds
      );
      setCovers(normalized);
      const activeItems = getCoversForProject(normalized, initialActiveId);
      setSelectedCoverId(activeItems[0]?.id ?? null);
      setLoaded(true);
    });

    fetchApiHealth()
      .then((health) => {
        if (active) {
          setExternalUpscalerConfigured(
            Boolean(health.externalUpscalerConfigured)
          );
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

  // ── Isolated per-project mutations ─────────────────────────────────────────

  const handleChangeMetadata = useCallback(
    (next: ReleaseMetadata) => {
      const cloned = cloneMetadata(next);
      setProjects((prev) =>
        updateProjectById(prev, activeProject.id, (p) => ({
          ...p,
          metadata: cloned,
        }))
      );
      if (activeProject.id === DEFAULT_PROJECT_ID) {
        saveMetadata(cloned);
      }
    },
    [activeProject.id]
  );

  const handleChangeProjectTypography = useCallback(
    (patch: Partial<ProjectTypographySettings>) => {
      setProjects((prev) =>
        updateProjectById(prev, activeProject.id, (p) => ({
          ...p,
          typography: cloneTypography({ ...p.typography, ...patch }),
        }))
      );
    },
    [activeProject.id]
  );

  const handleSetWinner = useCallback(
    (id: string) => {
      setProjects((prev) =>
        updateProjectById(prev, activeProject.id, (p) => ({
          ...p,
          winnerId: id,
        }))
      );
      if (activeProject.id === DEFAULT_PROJECT_ID) {
        saveWinnerId(id);
      }
    },
    [activeProject.id]
  );

  const handleRecordGenerationHistory = useCallback(
    (entries: GenerationHistoryEntry[]) => {
      if (entries.length === 0) return;
      setProjects((prev) =>
        updateProjectById(prev, activeProject.id, (p) =>
          appendGenerationHistory(p, entries)
        )
      );
    },
    [activeProject.id]
  );

  const handleCreateProject = useCallback(
    (params: {
      name?: string;
      mainArtists: string;
      releaseTitle: string;
      featuredArtists?: string;
      featPrefix?: FeatPrefix;
      profileId?: DistributorProfileId;
      notes?: string;
    }) => {
      const created = createReleaseProject(params);
      setProjects((prev) => [created, ...prev]);
      setActiveProjectId(created.id);
      setSelectedCoverId(null);
      setActiveTab('generate');
      notify(`Создан проект «${created.name}». Настройки и обложки изолированы.`);
    },
    [notify]
  );

  const handleRenameProject = useCallback(
    (projectId: string, nextName: string) => {
      const clean = nextName.trim().slice(0, 120);
      if (!clean) return;
      setProjects((prev) =>
        updateProjectById(prev, projectId, (p) => ({ ...p, name: clean }))
      );
      notify(`Проект переименован в «${clean}».`);
    },
    [notify]
  );

  const handleDuplicateProject = useCallback(
    (projectId: string) => {
      const source = projects.find((p) => p.id === projectId);
      if (!source) return;
      const copy = duplicateReleaseProject(source);
      setProjects((prev) => [copy, ...prev]);
      notify(`Создана копия настроек «${copy.name}».`);
    },
    [projects, notify]
  );

  const handleDeleteProject = useCallback(
    (projectId: string) => {
      const res = deleteProjectById(projects, projectId, activeProject.id);
      if (!res.deleted) {
        notify('Нельзя удалить последний проект — должен оставаться хотя бы один.');
        return;
      }
      // Preserve user images by reassigning orphan covers to the fallback project
      const movedCount = covers.filter(
        (c) => (c.projectId ?? DEFAULT_PROJECT_ID) === projectId
      ).length;
      if (movedCount > 0) {
        setCovers((prev) =>
          prev.map((c) =>
            (c.projectId ?? DEFAULT_PROJECT_ID) === projectId
              ? { ...c, projectId: res.nextActiveId }
              : c
          )
        );
      }
      setProjects(res.projects);
      setActiveProjectId(res.nextActiveId);
      notify(
        movedCount > 0
          ? `Проект удалён. Обложки (${movedCount}) сохранены и перенесены в соседний проект.`
          : 'Проект удалён.'
      );
    },
    [projects, activeProject.id, covers, notify]
  );

  const handleSelectProject = useCallback(
    (projectId: string) => {
      if (projectId === activeProject.id) return;
      setActiveProjectId(projectId);
      const nextCovers = getCoversForProject(covers, projectId);
      setSelectedCoverId(nextCovers[0]?.id ?? null);
    },
    [activeProject.id, covers]
  );

  const handleOpenProject = useCallback(
    (
      projectId: string,
      workspace?: ProjectWorkspaceId,
      coverId?: string
    ) => {
      setActiveProjectId(projectId);
      if (coverId) {
        setSelectedCoverId(coverId);
      } else {
        const nextCovers = getCoversForProject(covers, projectId);
        setSelectedCoverId(nextCovers[0]?.id ?? null);
      }
      setActiveTab(workspace ?? lastStudioWorkspace);
    },
    [covers, lastStudioWorkspace]
  );

  const handleSelectTopSection = useCallback(
    (section: TopNavSection) => {
      if (section === 'studio') {
        setActiveTab(lastStudioWorkspace);
        return;
      }
      if (section === 'library') {
        setLibraryInitialMode('all');
        setLibraryKeyNonce((n) => n + 1);
      }
      setActiveTab(section);
    },
    [lastStudioWorkspace]
  );

  const handleOpenSharedLibrary = useCallback(
    (mode: LibraryFilterMode = 'all') => {
      setLibraryInitialMode(mode);
      setLibraryKeyNonce((n) => n + 1);
      setActiveTab('library');
    },
    []
  );

  // ── Cover favorites, references & cross-project copying ────────────────────

  const handleToggleFavorite = useCallback((coverId: string) => {
    setCovers((prev) => {
      const target = prev.find((c) => c.id === coverId);
      if (!target) return prev;
      const nextFav = !target.isFavorite;
      const ownerId = target.projectId ?? DEFAULT_PROJECT_ID;
      setProjects((projPrev) =>
        updateProjectById(projPrev, ownerId, (p) => ({
          ...p,
          favoriteIds: nextFav
            ? Array.from(new Set([coverId, ...p.favoriteIds]))
            : p.favoriteIds.filter((id) => id !== coverId),
        }))
      );
      return prev.map((c) =>
        c.id === coverId ? { ...c, isFavorite: nextFav } : c
      );
    });
  }, []);

  const handleToggleReference = useCallback(
    (coverId: string) => {
      setCovers((prev) =>
        prev.map((c) =>
          c.id === coverId ? { ...c, isReference: !c.isReference } : c
        )
      );
      notify('Статус референса обновлён.');
    },
    [notify]
  );

  const handleToggleProjectReference = useCallback(
    (projectId: string, coverId: string) => {
      setProjects((prev) =>
        updateProjectById(prev, projectId, (p) => {
          const exists = p.referenceIds.includes(coverId);
          return {
            ...p,
            referenceIds: exists
              ? p.referenceIds.filter((id) => id !== coverId)
              : [coverId, ...p.referenceIds],
          };
        })
      );
    },
    []
  );

  const handleCopyCoverToProject = useCallback(
    (coverId: string, targetProjectId: string) => {
      const source = covers.find((c) => c.id === coverId);
      const targetProj = projects.find((p) => p.id === targetProjectId);
      if (!source || !targetProj) return;
      const copy: CoverAsset = {
        ...source,
        id: `copy-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        projectId: targetProjectId,
        createdAt: Date.now(),
        isFavorite: false,
        parentIds: Array.from(
          new Set([...(source.parentIds ?? []), source.id])
        ),
        parents: Array.from(new Set([...(source.parents ?? []), source.id])),
      };
      setCovers((prev) => [copy, ...prev]);
      notify(
        `Обложка «${source.name}» скопирована в проект «${targetProj.name}».`
      );
    },
    [covers, projects, notify]
  );

  // ── Upload & paste ─────────────────────────────────────────────────────────

  const handleUploadFiles = useCallback(
    async (
      fileList: FileList | File[],
      options?: { asReference?: boolean }
    ) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const asReference = Boolean(options?.asReference);
      const added: CoverAsset[] = [];
      let skipped = 0;

      for (const file of files) {
        const mime =
          file.type ||
          (file.name.match(/\.png$/i) ? 'image/png' : 'image/jpeg');
        if (
          !ACCEPTED_TYPES.has(mime.toLowerCase()) ||
          file.size > MAX_UPLOAD_BYTES
        ) {
          skipped++;
          continue;
        }
        try {
          const dataUrl = await readFileAsDataUrl(file);
          const metrics = await analyzeImagePixels(dataUrl, mime, file.size);
          const safeName =
            file.name && file.name !== 'image.png'
              ? file.name
              : `pasted_${new Date()
                  .toISOString()
                  .slice(11, 19)
                  .replace(/:/g, '-')}.${
                  mime === 'image/png'
                    ? 'png'
                    : mime === 'image/webp'
                    ? 'webp'
                    : 'jpg'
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
            projectId: activeProject.id,
            isReference: asReference,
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
        if (asReference) {
          const newRefIds = added.map((a) => a.id);
          setProjects((prev) =>
            updateProjectById(prev, activeProject.id, (p) => ({
              ...p,
              referenceIds: Array.from(new Set([...newRefIds, ...p.referenceIds])),
            }))
          );
          notify(
            added.length === 1
              ? `Референс «${added[0].name}» добавлен и закреплён за проектом.`
              : `Добавлено референсов: ${added.length}.`
          );
        } else {
          setSelectedCoverId(added[0].id);
          setActiveTab('analyze');
          notify(
            added.length === 1
              ? `Загружена обложка «${added[0].name}» в проект «${activeProject.name}».`
              : `Загружено обложек в проект: ${added.length}.`
          );
        }
      } else if (skipped > 0) {
        notify('Поддерживаются только JPG, PNG и WEBP до 25 МБ.');
      }
    },
    [activeProject.id, activeProject.name, notify]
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

  // ── Saving generated, edited, variation, and hybrid covers ─────────────────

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
        generationMode?:
          | GenerationMode
          | 'hybrid'
          | 'neural-blend'
          | 'refine'
          | 'editor'
          | 'variation';
        recipe?: ArtRecipe;
        hybridConfig?: HybridConfig;
        recipeSnapshot?: Partial<ArtRecipe>;
        hybridSnapshot?: HybridConfig;
        generationRecord?: GenerationReproducibilityRecord;
      }
    ): Promise<string> => {
      const mimeType = params.dataUrl.startsWith('data:image/png')
        ? 'image/png'
        : params.dataUrl.startsWith('data:image/webp')
        ? 'image/webp'
        : 'image/jpeg';
      const approxBytes = Math.round(
        ((params.dataUrl.split(',')[1]?.length ?? params.dataUrl.length) * 3) /
          4
      );
      const metrics = await analyzeImagePixels(
        params.dataUrl,
        mimeType,
        approxBytes
      );
      const uniqueParents = Array.from(
        new Set((params.parentIds ?? []).filter(Boolean))
      );
      const id = `${source}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const inferredSourceSize =
        params.sourceSize ??
        params.upscaledFrom?.sourceWidth ??
        (params.recipe?.generatedImageUrl
          ? params.recipe.generatedSourceSize
          : undefined);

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
      const isUpscaled =
        workingMin > nativeMin + 2 || Boolean(params.upscaledFrom);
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
        upscaleMethod:
          params.upscaledFrom?.method ??
          (isUpscaled ? 'multi-step-unsharp' : null),
      };

      const resolvedTextStatus: CoverTextStatus =
        params.textStatus ??
        (params.textFree
          ? 'no-text'
          : params.coverText.trim().length > 0
          ? 'has-text'
          : 'unknown');

      const ownerProjectId = activeProject.id;

      const asset: CoverAsset = {
        id,
        name: params.name,
        src: params.dataUrl,
        source,
        projectId: ownerProjectId,
        createdAt: Date.now(),
        mimeType,
        fileSizeBytes: approxBytes,
        prompt: params.prompt,
        coverText: params.coverText,
        textStatus: resolvedTextStatus,
        textFree: resolvedTextStatus === 'no-text',
        letterSpacingPx: params.letterSpacingPx ?? 0,
        metrics,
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
        generationMode:
          params.generationMode ?? (source === 'hybrid' ? 'hybrid' : 'local'),
        recipe: params.recipe,
        hybridConfig: params.hybridConfig,
        recipeSnapshot: params.recipeSnapshot ?? params.recipe,
        hybridSnapshot: params.hybridSnapshot ?? params.hybridConfig,
        generationRecord: params.generationRecord,
      };
      setCovers((prev) => [asset, ...prev]);
      setSelectedCoverId(asset.id);

      if (source === 'hybrid' && params.hybridConfig) {
        const cfg = params.hybridConfig;
        setProjects((prev) =>
          updateProjectById(prev, ownerProjectId, (p) =>
            appendHybridRecord(p, {
              id: `hyb-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              name: params.name,
              createdAt: Date.now(),
              coverId: id,
              config: cfg,
            })
          )
        );
      }

      return id;
    },
    [activeProject.id]
  );

  // ── Cross-workspace launch helpers ─────────────────────────────────────────

  const handleOpenInHybrid = useCallback((patch: Partial<HybridConfig>) => {
    setHybridLaunch({ nonce: Date.now(), patch });
    setActiveTab('hybrid');
  }, []);

  const handleOpenInGenerator = useCallback(
    (payload: {
      prompt?: string;
      recipe: Partial<ArtRecipe>;
      autoVariations?: boolean;
    }) => {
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

  const handleOpenVariations = useCallback(
    (cover: CoverAsset) => {
      const targetProjId = cover.projectId ?? activeProject.id;
      if (projects.some((p) => p.id === targetProjId)) {
        setActiveProjectId(targetProjId);
      }
      setSelectedCoverId(cover.id);
      setGeneratorLaunch({
        nonce: Date.now(),
        variationParentId: cover.id,
      });
      setActiveTab('generate');
    },
    [activeProject.id, projects]
  );

  const handleReplayGeneration = useCallback(
    (
      projectId: string,
      entry: GenerationHistoryEntry,
      autoRun: boolean
    ) => {
      setActiveProjectId(projectId);
      setGeneratorLaunch({
        nonce: Date.now(),
        replayEntry: entry,
        autoRunReplay: autoRun,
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
        notify(`Рецепт гибрида «${cover.name}» открыт в Fusion Studio.`);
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
      setProjects((prev) =>
        updateProjectById(prev, activeProject.id, (p) =>
          appendComparisonRecord(
            { ...p, comparisonIds: ids },
            {
              id: `cmp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
              createdAt: Date.now(),
              coverIds: ids,
              winnerId: p.winnerId,
            }
          )
        )
      );
      setActiveTab('compare');
      notify(`В «Сравнение» передано вариантов: ${ids.length}.`);
    },
    [activeProject.id, notify]
  );

  // ── Backup v2 (v1 compatible) ──────────────────────────────────────────────

  const handleExportBackup = useCallback(async () => {
    try {
      const json = await serializeLibraryBackupAsync(
        covers,
        metadata,
        winnerId,
        projects,
        activeProject.id
      );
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
      notify(
        `Экспортирован JSON-бэкап (${projects.length} пр., ${covers.length} обложек).`
      );
    } catch {
      notify('Не удалось создать JSON-бэкап медиатеки.');
    }
  }, [covers, metadata, winnerId, projects, activeProject.id, notify]);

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

        let targetProjectId = activeProject.id;
        if (parsed.projects && parsed.projects.length > 0) {
          setProjects((prev) => {
            const existingIds = new Set(prev.map((p) => p.id));
            const merged = [
              ...parsed.projects!.filter((p) => !existingIds.has(p.id)),
              ...prev,
            ];
            return merged.slice(0, 40);
          });
          if (parsed.activeProjectId) {
            targetProjectId = parsed.activeProjectId;
            setActiveProjectId(parsed.activeProjectId);
          }
        } else {
          if (parsed.metadata) {
            handleChangeMetadata({ ...metadata, ...parsed.metadata });
          }
          if (parsed.winnerId) {
            handleSetWinner(parsed.winnerId);
          }
        }

        const stampedCovers = parsed.covers.map((c) => ({
          ...c,
          projectId: c.projectId ?? targetProjectId,
        }));

        setCovers((prev) => {
          const existingIds = new Set(prev.map((c) => c.id));
          const merged = [
            ...stampedCovers.filter((c) => !existingIds.has(c.id)),
            ...prev,
          ];
          return merged.slice(0, 120);
        });
        setSelectedCoverId(stampedCovers[0]?.id ?? null);
        notify(
          parsed.projects && parsed.projects.length > 0
            ? `Импортировано проектов: ${parsed.projects.length}, обложек: ${stampedCovers.length}.`
            : `Импортировано обложек из бэкапа: ${stampedCovers.length}.`
        );
      } catch {
        notify('Ошибка чтения JSON-файла бэкапа.');
      }
    },
    [activeProject.id, handleChangeMetadata, handleSetWinner, metadata, notify]
  );

  // ── Cover update, delete & starter restore ─────────────────────────────────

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
      setCovers((prev) => prev.filter((c) => c.id !== id));
      setProjects((prev) =>
        prev.map((p) => {
          const touched =
            p.winnerId === id ||
            p.referenceIds.includes(id) ||
            p.favoriteIds.includes(id) ||
            p.comparisonIds.includes(id);
          if (!touched) return p;
          return {
            ...p,
            winnerId: p.winnerId === id ? null : p.winnerId,
            referenceIds: p.referenceIds.filter((x) => x !== id),
            favoriteIds: p.favoriteIds.filter((x) => x !== id),
            comparisonIds: p.comparisonIds.filter((x) => x !== id),
          };
        })
      );
      if (winnerId === id && activeProject.id === DEFAULT_PROJECT_ID) {
        saveWinnerId(null);
      }
      notify('Обложка удалена из проекта.');
    },
    [winnerId, activeProject.id, notify]
  );

  const handleResetDemo = useCallback(() => {
    const existingIds = new Set(covers.map((c) => c.id));
    const additions: CoverAsset[] = SEED_COVERS.map((seed) => {
      const needFreshId = existingIds.has(seed.id);
      return {
        ...seed,
        id: needFreshId
          ? `${seed.id}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`
          : seed.id,
        projectId: activeProject.id,
        createdAt: Date.now(),
      };
    });
    setCovers((prev) => [...additions, ...prev]);
    setSelectedCoverId(additions[0]?.id ?? null);
    notify(`Стартовые примеры добавлены в проект «${activeProject.name}».`);
  }, [covers, activeProject.id, activeProject.name, notify]);

  const handleSelectFromSidebar = useCallback(
    (id: string) => {
      setSelectedCoverId(id);
      if (activeTab === 'generate') {
        setActiveTab('analyze');
      }
    },
    [activeTab]
  );

  const inStudio = isStudioWorkspace(activeTab);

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
        onSelectSection={handleSelectTopSection}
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

      {!loaded ? (
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-5 sm:px-8 py-16 text-[14px] text-[#536471]">
          Загрузка проектов и медиатеки…
        </main>
      ) : activeTab === 'dashboard' ? (
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-5 sm:px-8 py-6 sm:py-8">
          <DashboardView
            projects={projects}
            activeProjectId={activeProject.id}
            covers={covers}
            onOpenProject={handleOpenProject}
            onCreateProject={handleCreateProject}
            onRenameProject={handleRenameProject}
            onDuplicateProject={handleDuplicateProject}
            onDeleteProject={handleDeleteProject}
            onToggleFavorite={handleToggleFavorite}
            onReplayGeneration={handleReplayGeneration}
            onOpenSharedLibrary={handleOpenSharedLibrary}
            onOpenVariations={handleOpenVariations}
          />
        </main>
      ) : activeTab === 'library' ? (
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-5 sm:px-8 py-6 sm:py-8">
          <LibraryView
            key={`${libraryInitialMode}-${libraryKeyNonce}`}
            covers={covers}
            projects={projects}
            activeProject={activeProject}
            initialMode={libraryInitialMode}
            onToggleFavorite={handleToggleFavorite}
            onToggleReference={handleToggleReference}
            onToggleProjectReference={handleToggleProjectReference}
            onCopyCoverToProject={handleCopyCoverToProject}
            onOpenCoverInWorkspace={handleOpenProject}
            onOpenVariations={handleOpenVariations}
            onUploadReferences={(files) =>
              void handleUploadFiles(files, { asReference: true })
            }
            onTriggerUpload={triggerUpload}
          />
        </main>
      ) : activeTab === 'rules' ? (
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-5 sm:px-8 py-6 sm:py-8">
          <RulesView
            metadata={metadata}
            onChangeMetadata={handleChangeMetadata}
          />
        </main>
      ) : (
        <div className="flex-1 w-full max-w-[1440px] mx-auto flex flex-col lg:flex-row">
          <Sidebar
            projects={projects}
            activeProject={activeProject}
            onSelectProject={handleSelectProject}
            onCreateProject={(p) => handleCreateProject(p)}
            onOpenDashboard={() => setActiveTab('dashboard')}
            onOpenSharedLibrary={handleOpenSharedLibrary}
            metadata={metadata}
            onChangeMetadata={handleChangeMetadata}
            covers={projectCovers}
            allCovers={covers}
            projectReferences={projectReferences}
            loading={!loaded}
            selectedCoverId={selectedCover?.id ?? null}
            winnerId={winnerId}
            onSelectCover={handleSelectFromSidebar}
            onDeleteCover={handleDeleteCover}
            onToggleFavorite={handleToggleFavorite}
            onUploadFiles={(files) => void handleUploadFiles(files)}
            onResetDemo={handleResetDemo}
            onTriggerUpload={triggerUpload}
            onExportBackup={handleExportBackup}
            onImportBackup={handleImportBackup}
            onRestoreRecipe={handleRestoreRecipeFromSidebar}
          />

          <main className="flex-1 min-w-0 flex flex-col">
            {/* 6-workspace horizontal studio strip */}
            {inStudio && (
              <div className="bg-[#FFFFFF] border-b border-[#DFE3E8] px-4 sm:px-8 flex items-center justify-between gap-4">
                <nav
                  aria-label="Рабочие пространства проекта"
                  className="flex items-center gap-5 sm:gap-6 overflow-x-auto no-scrollbar"
                >
                  {STUDIO_WORKSPACES.map((ws) => {
                    const isActive = activeTab === ws.id;
                    return (
                      <button
                        key={ws.id}
                        type="button"
                        data-testid={`workspace-tab-${ws.id}`}
                        aria-current={isActive ? 'page' : undefined}
                        onClick={() => setActiveTab(ws.id)}
                        className={`relative py-3 text-[13px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                          isActive
                            ? 'text-[#0F1419]'
                            : 'text-[#536471] hover:text-[#0F1419]'
                        }`}
                      >
                        {ws.label}
                        {isActive && (
                          <span
                            aria-hidden="true"
                            className="absolute inset-x-0 bottom-0 h-[2px] bg-[#1D4ED8]"
                          />
                        )}
                      </button>
                    );
                  })}
                </nav>
                <span className="hidden xl:block text-[12px] text-[#536471] truncate max-w-[220px]">
                  {activeProject.name}
                </span>
              </div>
            )}

            <div className="flex-1 p-5 sm:p-8">
              {/* Keep Generator mounted via CSS inside Studio so active concept batches stay alive */}
              <div className={activeTab === 'generate' ? '' : 'hidden'}>
                <GeneratorView
                  projectId={activeProject.id}
                  metadata={metadata}
                  projectTypography={activeProject.typography}
                  onChangeProjectTypography={handleChangeProjectTypography}
                  covers={projectCovers}
                  allCovers={covers}
                  projectReferences={projectReferences}
                  generationHistory={activeProject.generationHistory}
                  onRecordGenerationHistory={handleRecordGenerationHistory}
                  aiConfigured={aiConfigured}
                  launchRequest={generatorLaunch}
                  onSaveGenerated={(params) =>
                    handleSaveCanvasAsset('generated', params)
                  }
                  onSendToCompare={handleSendToCompare}
                  onOpenReferenceLibrary={() =>
                    handleOpenSharedLibrary('references')
                  }
                  onNotify={notify}
                />
              </div>

              <div className={activeTab === 'hybrid' ? '' : 'hidden'}>
                <HybridView
                  projectId={activeProject.id}
                  covers={projectCovers}
                  allCovers={covers}
                  metadata={metadata}
                  projectTypography={activeProject.typography}
                  onChangeProjectTypography={handleChangeProjectTypography}
                  hybridRecipes={activeProject.hybridRecipes}
                  aiConfigured={aiConfigured}
                  launchRequest={hybridLaunch}
                  onSaveHybrid={(params) =>
                    handleSaveCanvasAsset('hybrid', params)
                  }
                  onSendToCompare={handleSendToCompare}
                  onTriggerUpload={triggerUpload}
                  onNotify={notify}
                />
              </div>

              {activeTab === 'editor' && (
                <EditorView
                  projectId={activeProject.id}
                  cover={selectedCover}
                  projectCovers={projectCovers}
                  referencePool={referencePool}
                  metadata={metadata}
                  projectTypography={activeProject.typography}
                  onUpdateProjectTypography={handleChangeProjectTypography}
                  onSelectCover={setSelectedCoverId}
                  onSaveAsNew={(params) =>
                    handleSaveCanvasAsset('generated', {
                      ...params,
                      generationMode: params.generationMode ?? 'editor',
                    })
                  }
                  onReplaceCurrent={handleUpdateCover}
                  onOpenExport={(coverId) => {
                    setSelectedCoverId(coverId);
                    setActiveTab('export');
                  }}
                  onOpenGenerator={() => setActiveTab('generate')}
                  onTriggerUpload={triggerUpload}
                  onNotify={notify}
                />
              )}

              <div className={activeTab === 'compare' ? '' : 'hidden'}>
                <CompareView
                  covers={projectCovers}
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
                    notify(
                      'Пара A и B открыта в Fusion Studio — выберите промежуточный вариант.'
                    );
                  }}
                  onTriggerUpload={triggerUpload}
                  onNotify={notify}
                />
              </div>

              {activeTab === 'analyze' && (
                <AnalyzerView
                  cover={selectedCover}
                  covers={projectCovers}
                  metadata={metadata}
                  isWinner={Boolean(
                    selectedCover && selectedCover.id === winnerId
                  )}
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

              {activeTab === 'export' && (
                <MasterExportView
                  projectName={activeProject.name}
                  covers={projectCovers}
                  selectedCoverId={selectedCover?.id ?? null}
                  winnerId={winnerId}
                  metadata={metadata}
                  externalUpscalerConfigured={externalUpscalerConfigured}
                  aiConfigured={aiConfigured}
                  onSelectCover={setSelectedCoverId}
                  onSetWinner={handleSetWinner}
                  onUpdateCover={handleUpdateCover}
                  onSaveMasterVersion={(params) =>
                    handleSaveCanvasAsset('generated', {
                      name: params.name,
                      dataUrl: params.dataUrl,
                      prompt: params.prompt,
                      coverText: params.coverText,
                      textFree: params.textFree,
                      textStatus: params.textStatus,
                      parentIds: params.parentIds,
                      sourceSize: params.sourceSize,
                      upscaledFrom: params.upscaledFrom ?? null,
                      generationMode: params.generationMode ?? 'editor',
                    })
                  }
                  onOpenAnalyzer={(coverId) => {
                    setSelectedCoverId(coverId);
                    setActiveTab('analyze');
                  }}
                  onTriggerUpload={triggerUpload}
                  onNotify={notify}
                />
              )}
            </div>
          </main>
        </div>
      )}
    </div>
  );
}
