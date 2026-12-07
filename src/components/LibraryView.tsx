import { useMemo, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import {
  Bookmark,
  BookmarkCheck,
  FolderInput,
  Search,
  Sparkles,
  Star,
  Upload,
} from 'lucide-react';
import type { CoverAsset, ProjectWorkspaceId, ReleaseProject } from '../types/cover';
import { SafeImage } from './SafeImage';

export type LibraryFilterMode = 'all' | 'references' | 'favorites';

interface LibraryViewProps {
  covers: CoverAsset[];
  projects: ReleaseProject[];
  activeProject: ReleaseProject;
  initialMode?: LibraryFilterMode;
  onToggleFavorite: (coverId: string) => void;
  onToggleReference: (coverId: string) => void;
  onToggleProjectReference: (projectId: string, coverId: string) => void;
  onCopyCoverToProject: (coverId: string, targetProjectId: string) => void;
  onOpenCoverInWorkspace: (
    projectId: string,
    workspace: ProjectWorkspaceId,
    coverId: string
  ) => void;
  onOpenVariations: (cover: CoverAsset) => void;
  onUploadReferences: (files: FileList | File[]) => void;
  onTriggerUpload: () => void;
}

export function LibraryView({
  covers,
  projects,
  activeProject,
  initialMode = 'all',
  onToggleFavorite,
  onToggleReference,
  onToggleProjectReference,
  onCopyCoverToProject,
  onOpenCoverInWorkspace,
  onOpenVariations,
  onUploadReferences,
  onTriggerUpload,
}: LibraryViewProps) {
  const [filterMode, setFilterMode] = useState<LibraryFilterMode>(initialMode);
  const [projectFilter, setProjectFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const refInputRef = useRef<HTMLInputElement | null>(null);

  const projectMap = useMemo(() => {
    const m = new Map<string, ReleaseProject>();
    for (const p of projects) m.set(p.id, p);
    return m;
  }, [projects]);

  const activeRefSet = useMemo(
    () => new Set(activeProject.referenceIds),
    [activeProject.referenceIds]
  );

  const allPinnedRefIds = useMemo(() => {
    const s = new Set<string>();
    for (const p of projects) {
      for (const id of p.referenceIds) s.add(id);
    }
    return s;
  }, [projects]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return covers.filter((c) => {
      if (filterMode === 'references' && !c.isReference && !allPinnedRefIds.has(c.id)) {
        return false;
      }
      if (filterMode === 'favorites' && !c.isFavorite) {
        return false;
      }
      if (projectFilter !== 'all' && (c.projectId ?? projects[0]?.id) !== projectFilter) {
        return false;
      }
      if (sourceFilter !== 'all' && c.source !== sourceFilter) {
        return false;
      }
      if (q) {
        const hay = [
          c.name,
          c.prompt ?? '',
          c.generationRecord?.conceptStyleLabel ?? '',
          c.generationRecord?.variationModeLabel ?? '',
          String(c.seed ?? ''),
          c.referenceTags?.join(' ') ?? '',
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [covers, filterMode, projectFilter, sourceFilter, query, allPinnedRefIds, projects]);

  const counts = useMemo(
    () => ({
      all: covers.length,
      references: covers.filter((c) => c.isReference || allPinnedRefIds.has(c.id)).length,
      favorites: covers.filter((c) => Boolean(c.isFavorite)).length,
    }),
    [covers, allPinnedRefIds]
  );

  const handleRefFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      onUploadReferences(e.target.files);
      e.target.value = '';
    }
  };

  return (
    <div className="max-w-[1280px] mx-auto space-y-6">
      <input
        ref={refInputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        multiple
        onChange={handleRefFileChange}
        className="hidden"
        aria-label="Загрузить файлы в библиотеку референсов"
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-5 border-b border-[#DFE3E8]">
        <div>
          <h1 className="text-[24px] sm:text-[28px] font-bold tracking-[-0.03em] text-[#0F1419]">
            Общая медиатека и референсы
          </h1>
          <p className="text-[13px] text-[#536471] mt-1">
            Все изображения всех проектов в одном месте. Прикрепляйте референсы к активному проекту «{activeProject.name}» без дублирования файлов.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => refInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] text-[#0F1419] text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
          >
            <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Загрузить референсы</span>
          </button>
          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md whitespace-nowrap cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Загрузить обложку</span>
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Раздел библиотеки"
          className="inline-flex items-center gap-1 p-1 bg-[#FFFFFF] border border-[#DFE3E8] rounded-md self-start"
        >
          {(
            [
              { id: 'all', label: `Все изображения (${counts.all})` },
              { id: 'references', label: `Библиотека референсов (${counts.references})` },
              { id: 'favorites', label: `Избранное (${counts.favorites})` },
            ] as const
          ).map((tab) => {
            const active = filterMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                data-testid={`lib-tab-${tab.id}`}
                aria-pressed={active}
                onClick={() => setFilterMode(tab.id)}
                className={`px-3 py-1.5 text-[12px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer tabular-nums ${
                  active
                    ? 'bg-[#0F1419] text-white'
                    : 'text-[#536471] hover:text-[#0F1419]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 sm:flex-initial min-w-[200px]">
            <Search
              className="w-3.5 h-3.5 text-[#536471] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Поиск по имени, промпту, seed…"
              aria-label="Поиск в медиатеке"
              className="w-full h-9 pl-8 pr-3 text-[12px] bg-[#FFFFFF] border border-[#DFE3E8] rounded-md text-[#0F1419]"
            />
          </div>

          <select
            aria-label="Фильтр по проекту"
            value={projectFilter}
            onChange={(e) => setProjectFilter(e.target.value)}
            className="h-9 px-2.5 text-[12px] bg-[#FFFFFF] border border-[#DFE3E8] rounded-md text-[#0F1419] cursor-pointer"
          >
            <option value="all">Все проекты</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>

          <select
            aria-label="Фильтр по источнику"
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className="h-9 px-2.5 text-[12px] bg-[#FFFFFF] border border-[#DFE3E8] rounded-md text-[#0F1419] cursor-pointer"
          >
            <option value="all">Все типы</option>
            <option value="generated">Генерация</option>
            <option value="hybrid">Гибрид / Fusion</option>
            <option value="upload">Загруженные</option>
            <option value="seed">Стартовые</option>
          </select>
        </div>
      </div>

      {/* Results Grid */}
      {filtered.length === 0 ? (
        <div className="bg-[#FFFFFF] border border-dashed border-[#DFE3E8] rounded-lg py-14 px-6 text-center space-y-3">
          <p className="text-[14px] text-[#536471]">
            {filterMode === 'references'
              ? 'В библиотеке референсов пока нет подходящих изображений.'
              : filterMode === 'favorites'
              ? 'Нет избранных обложек по текущему фильтру.'
              : 'Ничего не найдено по вашему запросу.'}
          </p>
          <div className="flex items-center justify-center gap-2">
            {(query || projectFilter !== 'all' || sourceFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setProjectFilter('all');
                  setSourceFilter('all');
                }}
                className="h-9 px-3.5 text-[12px] font-medium border border-[#DFE3E8] rounded-md bg-[#F5F6F8] hover:bg-[#EFF1F4] text-[#0F1419] cursor-pointer"
              >
                Сбросить фильтры
              </button>
            )}
            {filterMode === 'references' && (
              <button
                type="button"
                onClick={() => refInputRef.current?.click()}
                className="h-9 px-3.5 text-[12px] font-medium bg-[#0F1419] text-white rounded-md cursor-pointer"
              >
                Загрузить референсы
              </button>
            )}
          </div>
        </div>
      ) : (
        <div
          data-testid="shared-library-grid"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
        >
          {filtered.map((cover) => {
            const owner = projectMap.get(cover.projectId ?? '') ?? projects[0];
            const isInActiveProject = owner?.id === activeProject.id;
            const isPinnedToActive = activeRefSet.has(cover.id);
            const isGlobalRef = Boolean(cover.isReference) || allPinnedRefIds.has(cover.id);

            return (
              <article
                key={cover.id}
                className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg overflow-hidden flex flex-col"
              >
                <div className="relative aspect-square bg-[#14171C] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => onOpenCoverInWorkspace(owner.id, 'analyze', cover.id)}
                    aria-label={`Открыть ${cover.name} в анализе`}
                    className="block w-full h-full cursor-pointer"
                  >
                    <SafeImage
                      src={cover.src}
                      alt={cover.name}
                      className="w-full h-full object-cover"
                    />
                  </button>

                  <div className="absolute top-2 right-2 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => onToggleReference(cover.id)}
                      aria-label={
                        isGlobalRef
                          ? `Убрать ${cover.name} из референсов`
                          : `Добавить ${cover.name} в референсы`
                      }
                      title={
                        isGlobalRef
                          ? 'В библиотеке референсов'
                          : 'Добавить в библиотеку референсов'
                      }
                      className={`w-7 h-7 rounded flex items-center justify-center bg-black/60 cursor-pointer ${
                        isGlobalRef ? 'text-sky-300' : 'text-white/80 hover:text-white'
                      }`}
                    >
                      {isGlobalRef ? (
                        <BookmarkCheck className="w-3.5 h-3.5" aria-hidden="true" />
                      ) : (
                        <Bookmark className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleFavorite(cover.id)}
                      aria-label={
                        cover.isFavorite
                          ? `Убрать ${cover.name} из избранного`
                          : `Добавить ${cover.name} в избранное`
                      }
                      title={cover.isFavorite ? 'В избранном' : 'В избранное'}
                      className={`w-7 h-7 rounded flex items-center justify-center bg-black/60 cursor-pointer ${
                        cover.isFavorite ? 'text-amber-400' : 'text-white/80 hover:text-white'
                      }`}
                    >
                      <Star
                        className={`w-3.5 h-3.5 ${cover.isFavorite ? 'fill-current' : ''}`}
                        aria-hidden="true"
                      />
                    </button>
                  </div>
                </div>

                <div className="p-3 space-y-1.5 flex-1 flex flex-col">
                  <div className="min-w-0">
                    <h3 className="text-[13px] font-semibold text-[#0F1419] truncate">
                      {cover.name}
                    </h3>
                    <p className="text-[11px] text-[#536471] tabular-nums truncate mt-0.5">
                      {owner?.name ?? 'Проект'}
                      {cover.metrics ? ` · ${cover.metrics.width}×${cover.metrics.height}` : ''}
                      {cover.seed ? ` · #${cover.seed}` : ''}
                    </p>
                  </div>

                  {cover.prompt && (
                    <p className="text-[11px] text-[#536471] line-clamp-2 leading-snug">
                      {cover.prompt}
                    </p>
                  )}

                  <div className="mt-auto pt-2.5 border-t border-[#DFE3E8] flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenCoverInWorkspace(owner.id, 'editor', cover.id)}
                        className="font-medium text-[#0F1419] hover:text-[#1D4ED8] cursor-pointer"
                      >
                        Редактор
                      </button>
                      <span className="text-[#DFE3E8]" aria-hidden="true">/</span>
                      <button
                        type="button"
                        onClick={() => onOpenVariations(cover)}
                        className="inline-flex items-center gap-0.5 font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3" aria-hidden="true" />
                        <span>Вариации</span>
                      </button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onToggleProjectReference(activeProject.id, cover.id)}
                        className={`px-2 py-0.5 rounded border text-[10px] font-medium cursor-pointer whitespace-nowrap ${
                          isPinnedToActive
                            ? 'border-[#1D4ED8] text-[#1D4ED8] bg-[#1D4ED8]/8'
                            : 'border-[#DFE3E8] text-[#536471] hover:text-[#0F1419]'
                        }`}
                        title={`Прикрепить как референс к проекту «${activeProject.name}»`}
                      >
                        {isPinnedToActive ? 'Реф. проекта' : '+ В реф.'}
                      </button>

                      {!isInActiveProject && (
                        <button
                          type="button"
                          onClick={() => onCopyCoverToProject(cover.id, activeProject.id)}
                          aria-label={`Скопировать ${cover.name} в активный проект`}
                          title={`Копировать в «${activeProject.name}»`}
                          className="p-1 text-[#536471] hover:text-[#0F1419] cursor-pointer"
                        >
                          <FolderInput className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
