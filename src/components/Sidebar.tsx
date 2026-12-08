import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, FormEvent } from 'react';
import {
  ArrowRight,
  Award,
  Bookmark,
  ChevronDown,
  ChevronUp,
  Download,
  HardDrive,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Star,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  CoverAsset,
  DistributorProfileId,
  FeatPrefix,
  ReleaseMetadata,
  ReleaseProject,
} from '../types/cover';
import {
  DEFAULT_PROFILE_ID,
  DISTRIBUTOR_PROFILES,
} from '../../shared/rulesProfiles';
import {
  ALLOWED_FEAT_PREFIXES,
  buildCompliantCoverLines,
  evaluateCoverModeration,
} from '../utils/coverRules';
import { formatBytes } from '../utils/canvasEngine';
import { getStorageUsageInfo } from '../utils/storage';
import type { StorageUsageInfo } from '../utils/storage';
import type { LibraryFilterMode } from './LibraryView';
import { SafeImage } from './SafeImage';

interface SidebarProps {
  projects: ReleaseProject[];
  activeProject: ReleaseProject;
  onSelectProject: (projectId: string) => void;
  onCreateProject: (params: {
    mainArtists: string;
    releaseTitle: string;
  }) => void;
  onOpenDashboard: () => void;
  onOpenSharedLibrary: (mode?: LibraryFilterMode) => void;
  metadata: ReleaseMetadata;
  onChangeMetadata: (next: ReleaseMetadata) => void;
  covers: CoverAsset[];
  allCovers: CoverAsset[];
  projectReferences: CoverAsset[];
  loading?: boolean;
  selectedCoverId: string | null;
  winnerId: string | null;
  onSelectCover: (id: string) => void;
  onDeleteCover: (id: string) => void;
  onToggleFavorite: (id: string) => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onResetDemo: () => void;
  onTriggerUpload: () => void;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onRestoreRecipe?: (cover: CoverAsset) => void;
}

export function Sidebar({
  projects,
  activeProject,
  onSelectProject,
  onCreateProject,
  onOpenDashboard,
  onOpenSharedLibrary,
  metadata,
  onChangeMetadata,
  covers,
  allCovers,
  projectReferences,
  loading = false,
  selectedCoverId,
  winnerId,
  onSelectCover,
  onDeleteCover,
  onToggleFavorite,
  onUploadFiles,
  onResetDemo,
  onTriggerUpload,
  onExportBackup,
  onImportBackup,
  onRestoreRecipe,
}: SidebarProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [mobileExpanded, setMobileExpanded] = useState(false);
  const [showQuickCreate, setShowQuickCreate] = useState(false);
  const [quickArtist, setQuickArtist] = useState('');
  const [quickTitle, setQuickTitle] = useState('');
  const [storageInfo, setStorageInfo] = useState<StorageUsageInfo | null>(null);
  const backupInputRef = useRef<HTMLInputElement | null>(null);

  const previewLines = buildCompliantCoverLines(metadata);
  const pinnedRefSet = new Set(activeProject.referenceIds);

  useEffect(() => {
    if (loading) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void getStorageUsageInfo(allCovers).then((info) => {
        if (active) setStorageInfo(info);
      });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [allCovers, loading]);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  const handleBackupFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onImportBackup(file);
      e.target.value = '';
    }
  };

  const handleQuickCreateSubmit = (e: FormEvent) => {
    e.preventDefault();
    const artist = quickArtist.trim();
    const title = quickTitle.trim();
    if (!artist && !title) return;
    onCreateProject({
      mainArtists: artist || 'Новый артист',
      releaseTitle: title || 'Новый релиз',
    });
    setQuickArtist('');
    setQuickTitle('');
    setShowQuickCreate(false);
  };

  const usedBytes = storageInfo?.libraryBytes ?? 0;
  const barPct =
    storageInfo?.percentUsed !== null && storageInfo?.percentUsed !== undefined
      ? Math.max(2, Math.min(100, storageInfo.percentUsed))
      : Math.min(100, Math.max(2, (usedBytes / (120 * 1024 * 1024)) * 100));

  return (
    <aside
      aria-label="Проект, данные релиза и обложки"
      className="w-full lg:w-[276px] lg:shrink-0 bg-[#FFFFFF] border-b lg:border-b-0 lg:border-r border-[#DFE3E8] flex flex-col"
    >
      <input
        ref={backupInputRef}
        type="file"
        accept="application/json,.json"
        onChange={handleBackupFile}
        className="hidden"
        aria-label="Импортировать бэкап медиатеки JSON"
      />

      {/* Compact mobile toggle so the artwork stage is visible above the fold */}
      <button
        type="button"
        onClick={() => setMobileExpanded((prev) => !prev)}
        aria-expanded={mobileExpanded}
        className="lg:hidden w-full px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-[#F5F6F8]"
      >
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-[#0F1419] truncate">
            {activeProject.name}
          </div>
          <div className="text-[11px] text-[#536471] tabular-nums">
            Проект и обложки ({loading ? '…' : covers.length})
          </div>
        </div>
        {mobileExpanded ? (
          <ChevronUp className="w-4 h-4 text-[#536471] shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="w-4 h-4 text-[#536471] shrink-0" aria-hidden="true" />
        )}
      </button>

      <div
        className={`${
          mobileExpanded ? 'flex' : 'hidden'
        } lg:flex flex-col flex-1 border-t lg:border-t-0 border-[#DFE3E8]`}
      >
        {/* Active Project Switcher */}
        <section className="p-4 border-b border-[#DFE3E8] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor="sidebar-project-select"
              className="text-[13px] font-semibold text-[#0F1419]"
            >
              Проект
            </label>
            <button
              type="button"
              onClick={onOpenDashboard}
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#536471] hover:text-[#0F1419] whitespace-nowrap cursor-pointer"
            >
              <span>Все проекты</span>
              <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <select
              id="sidebar-project-select"
              data-testid="sidebar-project-select"
              value={activeProject.id}
              onChange={(e) => onSelectProject(e.target.value)}
              className="flex-1 min-w-0 h-9 px-2.5 text-[13px] font-medium text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white cursor-pointer"
            >
              {projects.map((proj) => (
                <option key={proj.id} value={proj.id}>
                  {proj.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              data-testid="sidebar-new-project-btn"
              onClick={() => setShowQuickCreate((prev) => !prev)}
              title="Создать новый проект"
              className="inline-flex items-center gap-1 h-9 px-2.5 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Новый</span>
            </button>
          </div>

          {showQuickCreate && (
            <form
              onSubmit={handleQuickCreateSubmit}
              className="pt-2 space-y-2 border-t border-[#DFE3E8]"
            >
              <input
                type="text"
                value={quickArtist}
                onChange={(e) => setQuickArtist(e.target.value)}
                placeholder="Исполнитель"
                className="w-full h-8 px-2.5 text-[12px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
              <input
                type="text"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder="Название релиза"
                className="w-full h-8 px-2.5 text-[12px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="submit"
                  disabled={!quickArtist.trim() && !quickTitle.trim()}
                  className="flex-1 h-8 px-2.5 text-[12px] font-medium text-white bg-[#0F1419] hover:bg-[#1F2937] rounded-md disabled:opacity-40 cursor-pointer"
                >
                  Создать
                </button>
                <button
                  type="button"
                  onClick={() => setShowQuickCreate(false)}
                  className="h-8 px-2.5 text-[12px] text-[#536471] hover:text-[#0F1419] cursor-pointer"
                >
                  Отмена
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Release Form Metadata (isolated per active project) */}
        <section className="p-4 border-b border-[#DFE3E8]">
          <div className="flex items-baseline justify-between mb-3">
            <h2 className="text-[13px] font-semibold text-[#0F1419]">
              Данные формы релиза
            </h2>
            <span className="text-[11px] text-[#536471]">Эталон проверки</span>
          </div>

          <div className="space-y-2.5">
            <div>
              <label
                htmlFor="release-main-artists"
                className="block text-[12px] font-medium text-[#536471] mb-1"
              >
                Основные артисты
              </label>
              <input
                id="release-main-artists"
                type="text"
                value={metadata.mainArtists}
                onChange={(e) =>
                  onChangeMetadata({ ...metadata, mainArtists: e.target.value })
                }
                placeholder="SHAMONXE"
                className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
            </div>

            <div className="grid grid-cols-[1fr_76px] gap-2">
              <div>
                <label
                  htmlFor="release-feat-artists"
                  className="block text-[12px] font-medium text-[#536471] mb-1"
                >
                  Приглашённый (фит)
                </label>
                <input
                  id="release-feat-artists"
                  type="text"
                  value={metadata.featuredArtists}
                  onChange={(e) =>
                    onChangeMetadata({
                      ...metadata,
                      featuredArtists: e.target.value,
                    })
                  }
                  placeholder="Необязательно"
                  className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
                />
              </div>

              <div>
                <label
                  htmlFor="release-feat-prefix"
                  className="block text-[12px] font-medium text-[#536471] mb-1"
                >
                  Префикс
                </label>
                <select
                  id="release-feat-prefix"
                  value={metadata.featPrefix}
                  onChange={(e) =>
                    onChangeMetadata({
                      ...metadata,
                      featPrefix: e.target.value as FeatPrefix,
                    })
                  }
                  className="w-full h-9 px-2 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white cursor-pointer"
                >
                  {ALLOWED_FEAT_PREFIXES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="release-title"
                className="block text-[12px] font-medium text-[#536471] mb-1"
              >
                Название релиза
              </label>
              <input
                id="release-title"
                type="text"
                value={metadata.releaseTitle}
                onChange={(e) =>
                  onChangeMetadata({ ...metadata, releaseTitle: e.target.value })
                }
                placeholder="Ночной сигнал"
                className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
            </div>

            <div>
              <label
                htmlFor="release-rule-profile"
                className="block text-[12px] font-medium text-[#536471] mb-1"
              >
                Профиль правил
              </label>
              <select
                id="release-rule-profile"
                value={metadata.profileId ?? DEFAULT_PROFILE_ID}
                onChange={(e) =>
                  onChangeMetadata({
                    ...metadata,
                    profileId: e.target.value as DistributorProfileId,
                  })
                }
                className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white cursor-pointer"
              >
                {DISTRIBUTOR_PROFILES.map((profile) => (
                  <option key={profile.id} value={profile.id}>
                    {profile.name}
                  </option>
                ))}
              </select>
            </div>

            {previewLines.warnings.length > 0 ? (
              <p className="text-[11px] leading-snug text-[#B45309] pt-0.5">
                {previewLines.warnings[0]}
              </p>
            ) : (
              <p className="text-[11px] leading-snug text-[#536471] pt-0.5 truncate">
                Формат: {previewLines.artistLine || 'без артиста'}
                {previewLines.titleLine ? ` · ${previewLines.titleLine}` : ''}
              </p>
            )}
          </div>
        </section>

        {/* Pinned Project References (compact strip) */}
        <section className="px-4 py-3 border-b border-[#DFE3E8]">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-[12px] font-semibold text-[#0F1419] tabular-nums">
              Референсы · {projectReferences.length}
            </h2>
            <button
              type="button"
              onClick={() => onOpenSharedLibrary('references')}
              className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap cursor-pointer"
            >
              <span>Медиатека</span>
              <ArrowRight className="w-3 h-3" aria-hidden="true" />
            </button>
          </div>
          {projectReferences.length > 0 ? (
            <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {projectReferences.slice(0, 6).map((ref) => (
                <button
                  key={ref.id}
                  type="button"
                  onClick={() => onOpenSharedLibrary('references')}
                  title={ref.name}
                  className="w-9 h-9 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C] border border-[#DFE3E8] cursor-pointer hover:opacity-85"
                >
                  <SafeImage
                    src={ref.src}
                    alt={ref.name}
                    className="w-full h-full object-cover"
                  />
                </button>
              ))}
              {projectReferences.length > 6 && (
                <span className="text-[11px] text-[#536471] tabular-nums pl-0.5 shrink-0">
                  +{projectReferences.length - 6}
                </span>
              )}
            </div>
          ) : (
            <p className="mt-1 text-[11px] text-[#536471]">
              Закрепите референсы в общей медиатеке для этого релиза.
            </p>
          )}
        </section>

        {/* Project-Scoped Cover Library */}
        <section
          className={`flex-1 flex flex-col p-4 transition-colors ${
            isDragging ? 'bg-[#1D4ED8]/6' : ''
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
        >
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[13px] font-semibold text-[#0F1419] tabular-nums">
              Обложки проекта · {covers.length}
            </h2>
            <button
              type="button"
              onClick={onTriggerUpload}
              className="inline-flex items-center gap-1 text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Добавить</span>
            </button>
          </div>

          {isDragging && (
            <div className="mb-3 py-4 px-3 border border-dashed border-[#1D4ED8] rounded-md text-center text-[12px] font-medium text-[#1D4ED8]">
              Отпустите изображения (JPG, PNG, WEBP)
            </div>
          )}

          {loading ? (
            <div className="py-6 text-[12px] text-[#536471]">
              Загрузка обложек…
            </div>
          ) : covers.length === 0 ? (
            <div className="py-6 px-3 text-center border border-dashed border-[#DFE3E8] rounded-md space-y-2.5">
              <p className="text-[12px] leading-snug text-[#536471]">
                В этом проекте пока нет обложек. Загрузите файлы, сгенерируйте серию или скопируйте из общей медиатеки.
              </p>
              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  onClick={onTriggerUpload}
                  className="h-8 px-3 bg-[#0F1419] text-white text-[12px] font-medium rounded-md hover:bg-[#1F2937] cursor-pointer"
                >
                  Загрузить картинки
                </button>
                <button
                  type="button"
                  onClick={() => onOpenSharedLibrary('all')}
                  className="h-8 px-3 text-[#0F1419] border border-[#DFE3E8] text-[12px] font-medium rounded-md hover:bg-[#F5F6F8] cursor-pointer"
                >
                  Общая медиатека
                </button>
                <button
                  type="button"
                  onClick={onResetDemo}
                  className="inline-flex items-center justify-center gap-1.5 h-8 px-3 text-[#536471] hover:text-[#0F1419] text-[11px] font-medium rounded-md hover:bg-[#F5F6F8] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  <span>Вернуть примеры</span>
                </button>
              </div>
            </div>
          ) : (
            <ul
              data-testid="cover-library-list"
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-1.5"
            >
              {covers.map((cover) => {
                const isSelected = cover.id === selectedCoverId;
                const isWinner = cover.id === winnerId;
                const isFavorite = Boolean(cover.isFavorite);
                const isPinnedRef = pinnedRefSet.has(cover.id);
                const report = evaluateCoverModeration(cover, metadata);
                const statusLabel =
                  report.overall === 'pass'
                    ? 'Ок'
                    : report.failCount > 0
                    ? `${report.failCount} ошиб.`
                    : `${report.warnCount} замеч.`;
                const statusColor =
                  report.overall === 'pass'
                    ? 'text-[#15803D]'
                    : report.failCount > 0
                    ? 'text-[#DC2626]'
                    : 'text-[#B45309]';

                const dimText = cover.metrics
                  ? `${cover.metrics.width}×${cover.metrics.height}`
                  : '…';

                const nativeSource =
                  cover.upscaledFrom?.sourceWidth ?? cover.sourceSize ?? null;
                const targetDim =
                  cover.upscaledFrom?.targetWidth ?? cover.metrics?.width ?? 0;
                const upscaleRatio =
                  nativeSource && targetDim && nativeSource < targetDim
                    ? targetDim / nativeSource
                    : 1;
                const hasHeavyUpscale = upscaleRatio > 2.01;
                const hasRecipe = Boolean(
                  cover.recipe ||
                    cover.recipeSnapshot ||
                    cover.hybridConfig ||
                    cover.hybridSnapshot
                );

                return (
                  <li
                    key={cover.id}
                    className={`group flex items-center gap-1.5 p-1.5 rounded-md border ${
                      isSelected
                        ? 'bg-[#F5F6F8] border-[#0F1419]'
                        : 'border-transparent hover:bg-[#F5F6F8]/80'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onSelectCover(cover.id)}
                      aria-label={`Выбрать обложку ${cover.name}`}
                      className="flex items-center gap-2.5 flex-1 min-w-0 text-left cursor-pointer"
                    >
                      <div className="relative w-11 h-11 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C]">
                        <SafeImage
                          src={cover.src}
                          alt={cover.name}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1">
                          <span className="text-[13px] font-medium text-[#0F1419] truncate">
                            {cover.name}
                          </span>
                          {isWinner && (
                            <Award
                              className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0"
                              aria-label="Выбрана финальной"
                            />
                          )}
                          {isPinnedRef && (
                            <Bookmark
                              className="w-3 h-3 text-[#536471] shrink-0"
                              aria-label="Референс проекта"
                            />
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0 text-[11px] text-[#536471] font-mono tabular-nums leading-tight mt-0.5">
                          <span>{dimText}</span>
                          <span aria-hidden="true">·</span>
                          <span className={`font-sans font-medium ${statusColor}`}>
                            {statusLabel}
                          </span>
                        </div>
                        {nativeSource && (
                          <div className="flex flex-wrap items-center gap-x-1 text-[10px] leading-tight mt-0.5 font-sans">
                            <span className="text-[#536471] tabular-nums">
                              исходник {nativeSource}px
                            </span>
                            {hasHeavyUpscale && (
                              <span
                                title={`Увеличено в ${upscaleRatio.toFixed(1)}× — проверьте резкость деталей`}
                                className="text-[#B45309] font-semibold tabular-nums"
                              >
                                · &gt;2× ({upscaleRatio.toFixed(1)}×)
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </button>

                    {confirmDeleteId === cover.id ? (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteCover(cover.id);
                            setConfirmDeleteId(null);
                          }}
                          aria-label={`Подтвердить удаление ${cover.name}`}
                          className="px-1.5 py-1 text-[11px] font-medium text-[#DC2626] hover:bg-[#DC2626]/10 rounded cursor-pointer"
                        >
                          Удал.
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          aria-label="Отменить удаление"
                          className="px-1 py-1 text-[11px] text-[#536471] hover:text-[#0F1419] cursor-pointer"
                        >
                          Нет
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center shrink-0">
                        <button
                          type="button"
                          onClick={() => onToggleFavorite(cover.id)}
                          aria-label={
                            isFavorite
                              ? `Убрать ${cover.name} из избранного`
                              : `Добавить ${cover.name} в избранное`
                          }
                          title={isFavorite ? 'В избранном' : 'В избранное'}
                          className={`p-1 rounded cursor-pointer ${
                            isFavorite
                              ? 'text-[#B45309] opacity-100'
                              : 'opacity-0 group-hover:opacity-100 focus:opacity-100 text-[#536471] hover:text-[#B45309]'
                          }`}
                        >
                          <Star
                            className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`}
                            aria-hidden="true"
                          />
                        </button>
                        {hasRecipe && onRestoreRecipe && (
                          <button
                            type="button"
                            onClick={() => onRestoreRecipe(cover)}
                            title={
                              cover.hybridConfig || cover.hybridSnapshot
                                ? 'Открыть рецепт в «Fusion Studio»'
                                : 'Открыть рецепт в «Генераторе»'
                            }
                            aria-label={`Открыть рецепт ${cover.name}`}
                            className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-[#536471] hover:text-[#1D4ED8] rounded cursor-pointer"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(cover.id)}
                          aria-label={`Удалить обложку ${cover.name}`}
                          className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-[#536471] hover:text-[#DC2626] rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {/* Storage usage indicator & JSON v2 backup */}
          <div className="mt-auto pt-4 space-y-2.5 border-t border-[#DFE3E8]/70">
            <div data-testid="storage-usage-meter" className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-[#536471]">
                <span className="inline-flex items-center gap-1">
                  <HardDrive className="w-3 h-3" aria-hidden="true" />
                  <span>Занято:</span>
                </span>
                <span className="font-mono tabular-nums text-[#0F1419]">
                  {formatBytes(usedBytes)}
                  {storageInfo?.percentUsed !== null &&
                  storageInfo?.percentUsed !== undefined
                    ? ` (${storageInfo.percentUsed}%)`
                    : ''}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-[#DFE3E8] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${
                    barPct > 80
                      ? 'bg-[#DC2626]'
                      : barPct > 55
                      ? 'bg-[#B45309]'
                      : 'bg-[#1D4ED8]'
                  }`}
                  style={{ width: `${barPct}%` }}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onExportBackup}
                disabled={allCovers.length === 0}
                className="inline-flex items-center justify-center gap-1 h-7 px-2 text-[11px] font-medium text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded hover:bg-white disabled:opacity-40 cursor-pointer"
              >
                <Download className="w-3 h-3" aria-hidden="true" />
                <span>Бэкап JSON</span>
              </button>
              <button
                type="button"
                onClick={() => backupInputRef.current?.click()}
                className="inline-flex items-center justify-center gap-1 h-7 px-2 text-[11px] font-medium text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded hover:bg-white cursor-pointer"
              >
                <Upload className="w-3 h-3" aria-hidden="true" />
                <span>Импорт</span>
              </button>
            </div>

            <p className="text-[11px] leading-relaxed text-[#536471]">
              Перетащите JPG, PNG или WEBP сюда либо вставьте картинку через Ctrl+V.
            </p>
          </div>
        </section>
      </div>
    </aside>
  );
}
