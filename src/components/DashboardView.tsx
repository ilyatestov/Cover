import { useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import {
  ArrowRight,
  Award,
  Copy,
  FolderPlus,
  History,
  Pencil,
  Plus,
  RotateCcw,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CoverAsset,
  DistributorProfileId,
  FeatPrefix,
  GenerationHistoryEntry,
  ProjectWorkspaceId,
  ReleaseProject,
} from '../types/cover';
import { DISTRIBUTOR_PROFILES } from '../../shared/rulesProfiles';
import { ALLOWED_FEAT_PREFIXES } from '../utils/coverRules';
import {
  getAllSharedReferences,
  getCoversForProject,
  getRecentGenerationsAcrossProjects,
} from '../utils/projects';
import { SafeImage } from './SafeImage';

interface DashboardViewProps {
  projects: ReleaseProject[];
  activeProjectId: string;
  covers: CoverAsset[];
  onOpenProject: (projectId: string, workspace?: ProjectWorkspaceId, coverId?: string) => void;
  onCreateProject: (params: {
    name?: string;
    mainArtists: string;
    releaseTitle: string;
    featuredArtists?: string;
    featPrefix?: FeatPrefix;
    profileId?: DistributorProfileId;
    notes?: string;
  }) => void;
  onRenameProject: (projectId: string, nextName: string) => void;
  onDuplicateProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onToggleFavorite: (coverId: string) => void;
  onReplayGeneration: (projectId: string, entry: GenerationHistoryEntry, autoRun: boolean) => void;
  onOpenSharedLibrary: (mode?: 'all' | 'references' | 'favorites') => void;
  onOpenVariations: (cover: CoverAsset) => void;
}

function formatShortDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat('ru-RU', {
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ts));
  } catch {
    return '';
  }
}

export function DashboardView({
  projects,
  activeProjectId,
  covers,
  onOpenProject,
  onCreateProject,
  onRenameProject,
  onDuplicateProject,
  onDeleteProject,
  onToggleFavorite,
  onReplayGeneration,
  onOpenSharedLibrary,
  onOpenVariations,
}: DashboardViewProps) {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newArtist, setNewArtist] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newFeat, setNewFeat] = useState('');
  const [newFeatPrefix, setNewFeatPrefix] = useState<FeatPrefix>('feat.');
  const [newProfile, setNewProfile] = useState<DistributorProfileId>('standard');
  const [newNotes, setNewNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const coverMap = useMemo(() => {
    const m = new Map<string, CoverAsset>();
    for (const c of covers) m.set(c.id, c);
    return m;
  }, [covers]);

  const projectMap = useMemo(() => {
    const m = new Map<string, ReleaseProject>();
    for (const p of projects) m.set(p.id, p);
    return m;
  }, [projects]);

  const sortedProjects = useMemo(
    () => [...projects].sort((a, b) => b.updatedAt - a.updatedAt),
    [projects]
  );

  const finalCovers = useMemo(
    () =>
      sortedProjects
        .map((project) => {
          const cover = project.winnerId ? coverMap.get(project.winnerId) ?? null : null;
          return cover ? { project, cover } : null;
        })
        .filter((x): x is { project: ReleaseProject; cover: CoverAsset } => x !== null),
    [sortedProjects, coverMap]
  );

  const favoriteCovers = useMemo(() => {
    const favIds = new Set<string>();
    for (const p of projects) {
      for (const id of p.favoriteIds) favIds.add(id);
    }
    return covers
      .filter((c) => Boolean(c.isFavorite) || favIds.has(c.id))
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 8);
  }, [covers, projects]);

  const recentImages = useMemo(
    () => [...covers].sort((a, b) => b.createdAt - a.createdAt).slice(0, 8),
    [covers]
  );

  const recentGenerations = useMemo(
    () => getRecentGenerationsAcrossProjects(projects, 8),
    [projects]
  );

  const sharedRefsCount = useMemo(
    () => getAllSharedReferences(covers, projects).length,
    [covers, projects]
  );

  const handleSubmitCreate = (e: FormEvent) => {
    e.preventDefault();
    if (!newArtist.trim() && !newTitle.trim()) {
      setFormError('Укажите имя исполнителя или название релиза.');
      return;
    }
    setFormError(null);
    onCreateProject({
      mainArtists: newArtist.trim() || 'Новый артист',
      releaseTitle: newTitle.trim() || 'Без названия',
      featuredArtists: newFeat.trim(),
      featPrefix: newFeatPrefix,
      profileId: newProfile,
      notes: newNotes.trim(),
    });
    setNewArtist('');
    setNewTitle('');
    setNewFeat('');
    setNewNotes('');
    setShowCreateForm(false);
  };

  return (
    <div className="max-w-[1280px] mx-auto space-y-10">
      {/* Header row with single primary CTA */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-6 border-b border-[#DFE3E8]">
        <div className="space-y-1.5">
          <h1 className="text-[28px] sm:text-[34px] font-bold tracking-[-0.03em] text-[#0F1419] leading-tight">
            Проекты музыкальных релизов
          </h1>
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] text-[#536471] tabular-nums">
            <span>Проектов: {projects.length}</span>
            <span aria-hidden="true">·</span>
            <span>Изображений: {covers.length}</span>
            <span aria-hidden="true">·</span>
            <span>Референсов: {sharedRefsCount}</span>
            <span aria-hidden="true">·</span>
            <span>Избранных: {favoriteCovers.length}</span>
            <span aria-hidden="true">·</span>
            <span>Финальных: {finalCovers.length}</span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => onOpenSharedLibrary('references')}
            className="h-10 px-4 text-[13px] font-medium text-[#0F1419] bg-[#FFFFFF] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer"
          >
            Библиотека референсов
          </button>
          <button
            type="button"
            data-testid="new-project-btn"
            onClick={() => {
              setShowCreateForm((v) => !v);
              setFormError(null);
            }}
            className="inline-flex items-center gap-2 h-10 px-4 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-md whitespace-nowrap cursor-pointer"
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>Новый проект</span>
          </button>
        </div>
      </div>

      {/* Inline New Project Creator */}
      {showCreateForm && (
        <section
          aria-label="Создание нового проекта релиза"
          data-testid="new-project-form"
          className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-[16px] font-semibold text-[#0F1419]">
                Новый проект релиза
              </h2>
              <p className="text-[13px] text-[#536471]">
                Отдельное пространство со своими метаданными, типографикой, референсами, историей генераций и финальной обложкой.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              aria-label="Закрыть форму создания проекта"
              className="p-1.5 text-[#536471] hover:text-[#0F1419] cursor-pointer"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <form onSubmit={handleSubmitCreate} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label
                  htmlFor="new-proj-artist"
                  className="block text-[12px] font-medium text-[#536471] mb-1"
                >
                  Исполнитель
                </label>
                <input
                  id="new-proj-artist"
                  data-testid="new-proj-artist-input"
                  type="text"
                  value={newArtist}
                  onChange={(e) => setNewArtist(e.target.value)}
                  placeholder="Например: KIRA NOVA"
                  autoFocus
                  className="w-full h-9 px-3 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
                />
              </div>

              <div>
                <label
                  htmlFor="new-proj-title"
                  className="block text-[12px] font-medium text-[#536471] mb-1"
                >
                  Название релиза
                </label>
                <input
                  id="new-proj-title"
                  data-testid="new-proj-title-input"
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Например: Стеклянный дождь"
                  className="w-full h-9 px-3 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
                />
              </div>

              <div className="grid grid-cols-[1fr_76px] gap-2">
                <div>
                  <label
                    htmlFor="new-proj-feat"
                    className="block text-[12px] font-medium text-[#536471] mb-1"
                  >
                    Приглашённые
                  </label>
                  <input
                    id="new-proj-feat"
                    type="text"
                    value={newFeat}
                    onChange={(e) => setNewFeat(e.target.value)}
                    placeholder="Опционально"
                    className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor="new-proj-prefix"
                    className="block text-[12px] font-medium text-[#536471] mb-1"
                  >
                    Префикс
                  </label>
                  <select
                    id="new-proj-prefix"
                    value={newFeatPrefix}
                    onChange={(e) => setNewFeatPrefix(e.target.value as FeatPrefix)}
                    className="w-full h-9 px-2 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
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
                  htmlFor="new-proj-profile"
                  className="block text-[12px] font-medium text-[#536471] mb-1"
                >
                  Профиль правил
                </label>
                <select
                  id="new-proj-profile"
                  value={newProfile}
                  onChange={(e) => setNewProfile(e.target.value as DistributorProfileId)}
                  className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                >
                  {DISTRIBUTOR_PROFILES.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="new-proj-notes"
                className="block text-[12px] font-medium text-[#536471] mb-1"
              >
                Заметка по настроению / бриф (необязательно)
              </label>
              <input
                id="new-proj-notes"
                type="text"
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder="Например: ночной эмбиент, холодное стекло, без лишнего текста"
                className="w-full h-9 px-3 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
            </div>

            {formError && (
              <p role="alert" className="text-[12px] font-medium text-[#DC2626]">
                {formError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowCreateForm(false)}
                className="h-9 px-4 text-[13px] font-medium text-[#536471] hover:text-[#0F1419] cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                data-testid="create-project-submit"
                className="inline-flex items-center gap-1.5 h-9 px-4 bg-[#0F1419] hover:bg-[#1F2937] text-white text-[13px] font-medium rounded-md cursor-pointer"
              >
                <FolderPlus className="w-4 h-4" aria-hidden="true" />
                <span>Создать и открыть</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {/* 1. Release Projects Grid */}
      <section aria-label="Список проектов" className="space-y-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-[#0F1419]">
            Список проектов
          </h2>
          <span className="text-[12px] text-[#536471]">
            Настройки, типографика и медиа каждого проекта изолированы
          </span>
        </div>

        <div
          data-testid="dashboard-projects-grid"
          className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
        >
          {sortedProjects.map((project) => {
            const pCovers = getCoversForProject(covers, project.id);
            const winner = project.winnerId ? coverMap.get(project.winnerId) ?? null : null;
            const thumbCover = winner ?? pCovers[0] ?? null;
            const isActive = project.id === activeProjectId;
            const profileName =
              DISTRIBUTOR_PROFILES.find(
                (x) => x.id === (project.metadata.profileId ?? 'standard')
              )?.name ?? 'Стандарт';

            return (
              <article
                key={project.id}
                data-testid={`project-card-${project.id}`}
                className={`bg-[#FFFFFF] border rounded-lg overflow-hidden flex flex-col ${
                  isActive ? 'border-[#0F1419]' : 'border-[#DFE3E8]'
                }`}
              >
                <div className="flex gap-4 p-4">
                  <button
                    type="button"
                    onClick={() => onOpenProject(project.id, 'generate')}
                    aria-label={`Открыть проект ${project.name}`}
                    className="w-24 h-24 rounded-md overflow-hidden shrink-0 bg-[#14171C] border border-[#DFE3E8] cursor-pointer relative"
                  >
                    {thumbCover ? (
                      <SafeImage
                        src={thumbCover.src}
                        alt={project.name}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-[11px] font-mono text-white/60 px-2 text-center">
                        Пустой релиз
                      </div>
                    )}
                  </button>

                  <div className="min-w-0 flex-1 flex flex-col justify-between">
                    <div>
                      {renamingId === project.id ? (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            if (renameDraft.trim()) {
                              onRenameProject(project.id, renameDraft.trim());
                            }
                            setRenamingId(null);
                          }}
                          className="flex items-center gap-1.5"
                        >
                          <input
                            type="text"
                            value={renameDraft}
                            onChange={(e) => setRenameDraft(e.target.value)}
                            autoFocus
                            className="flex-1 min-w-0 h-7 px-2 text-[13px] bg-[#F5F6F8] border border-[#DFE3E8] rounded"
                          />
                          <button
                            type="submit"
                            className="h-7 px-2 text-[11px] font-medium bg-[#0F1419] text-white rounded cursor-pointer"
                          >
                            Ок
                          </button>
                        </form>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onOpenProject(project.id, 'generate')}
                          className="text-left block w-full cursor-pointer group"
                        >
                          <h3 className="text-[15px] font-semibold text-[#0F1419] group-hover:text-[#1D4ED8] truncate">
                            {project.name}
                          </h3>
                        </button>
                      )}

                      <p className="text-[12px] text-[#536471] truncate mt-0.5">
                        {project.metadata.mainArtists || 'Без артиста'}
                        {project.metadata.featuredArtists
                          ? ` ${project.metadata.featPrefix} ${project.metadata.featuredArtists}`
                          : ''}
                        {project.metadata.releaseTitle
                          ? ` · ${project.metadata.releaseTitle}`
                          : ''}
                      </p>

                      <p className="text-[11px] text-[#536471] tabular-nums mt-1.5">
                        {pCovers.length} облож. · {project.referenceIds.length} реф. ·{' '}
                        {project.generationHistory.length} генер.
                        {winner ? (
                          <span className="text-[#15803D] font-medium"> · Финал выбран</span>
                        ) : null}
                      </p>
                      <p className="text-[11px] text-[#536471] truncate mt-0.5">
                        {profileName} · Шрифт {project.typography.textFont}
                      </p>
                    </div>
                  </div>
                </div>

                {project.notes && (
                  <p className="px-4 pb-3 text-[12px] text-[#536471] line-clamp-1">
                    {project.notes}
                  </p>
                )}

                <div className="mt-auto px-4 py-2.5 bg-[#F5F6F8] border-t border-[#DFE3E8] flex items-center justify-between gap-2 text-[12px]">
                  <div className="flex items-center gap-3 min-w-0">
                    <button
                      type="button"
                      onClick={() => onOpenProject(project.id, 'generate')}
                      className="inline-flex items-center gap-1 font-semibold text-[#0F1419] hover:text-[#1D4ED8] whitespace-nowrap cursor-pointer"
                    >
                      <span>{isActive ? 'Продолжить' : 'Открыть'}</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenProject(project.id, 'hybrid')}
                      className="text-[#536471] hover:text-[#0F1419] whitespace-nowrap cursor-pointer hidden sm:inline"
                    >
                      Fusion
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenProject(project.id, 'export')}
                      className="text-[#536471] hover:text-[#0F1419] whitespace-nowrap cursor-pointer"
                    >
                      Экспорт
                    </button>
                  </div>

                  {confirmDeleteId === project.id ? (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteProject(project.id);
                          setConfirmDeleteId(null);
                        }}
                        className="text-[11px] font-semibold text-[#DC2626] hover:underline cursor-pointer"
                      >
                        Удалить
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="text-[11px] text-[#536471] hover:text-[#0F1419] cursor-pointer"
                      >
                        Нет
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingId(project.id);
                          setRenameDraft(project.name);
                        }}
                        aria-label={`Переименовать проект ${project.name}`}
                        title="Переименовать"
                        className="p-1 text-[#536471] hover:text-[#0F1419] rounded cursor-pointer"
                      >
                        <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDuplicateProject(project.id)}
                        aria-label={`Дублировать проект ${project.name}`}
                        title="Дублировать настройки проекта"
                        className="p-1 text-[#536471] hover:text-[#0F1419] rounded cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                      {projects.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(project.id)}
                          aria-label={`Удалить проект ${project.name}`}
                          title="Удалить проект"
                          className="p-1 text-[#536471] hover:text-[#DC2626] rounded cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* 2. Final Variants & Favorites (2-column balanced split) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
        <section aria-label="Финальные варианты" className="space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[16px] font-semibold text-[#0F1419]">
              Финальные варианты
            </h2>
            <span className="text-[12px] font-mono tabular-nums text-[#536471]">
              {finalCovers.length}
            </span>
          </div>

          {finalCovers.length === 0 ? (
            <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 text-[13px] text-[#536471] flex items-center justify-between gap-4">
              <span>
                Финальная обложка ещё не выбрана. Откройте «Сравнение» или «Анализ» внутри проекта и отметьте победителя.
              </span>
              <button
                type="button"
                onClick={() => onOpenProject(activeProjectId, 'compare')}
                className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap cursor-pointer shrink-0"
              >
                К выбору →
              </button>
            </div>
          ) : (
            <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg divide-y divide-[#DFE3E8]">
              {finalCovers.map(({ project, cover }) => (
                <div key={project.id} className="p-3.5 flex items-center gap-3.5">
                  <div className="w-14 h-14 rounded overflow-hidden bg-[#14171C] shrink-0">
                    <SafeImage
                      src={cover.src}
                      alt={cover.name}
                      className="w-full h-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <Award className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" aria-hidden="true" />
                      <span className="text-[13px] font-semibold text-[#0F1419] truncate">
                        {project.name}
                      </span>
                    </div>
                    <p className="text-[12px] text-[#536471] truncate mt-0.5 tabular-nums">
                      {cover.name}
                      {cover.metrics ? ` · ${cover.metrics.width}×${cover.metrics.height}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenProject(project.id, 'export', cover.id)}
                    className="h-8 px-3 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer shrink-0"
                  >
                    Мастер-экспорт
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>

        <section aria-label="Избранные обложки" className="space-y-3">
          <div className="flex items-baseline justify-between gap-2">
            <h2 className="text-[16px] font-semibold text-[#0F1419]">
              Избранные обложки
            </h2>
            <button
              type="button"
              onClick={() => onOpenSharedLibrary('favorites')}
              className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
            >
              Все ({favoriteCovers.length})
            </button>
          </div>

          {favoriteCovers.length === 0 ? (
            <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 text-[13px] text-[#536471] flex items-center justify-between gap-4">
              <span>
                Отмечайте удачные концепции звёздочкой в медиатеке, чтобы быстро возвращаться к ним с главной панели.
              </span>
              <button
                type="button"
                onClick={() => onOpenSharedLibrary('all')}
                className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap cursor-pointer shrink-0"
              >
                Медиатека →
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {favoriteCovers.slice(0, 4).map((cover) => {
                const owner = projectMap.get(cover.projectId ?? '') ?? projects[0];
                return (
                  <div
                    key={cover.id}
                    className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-md overflow-hidden"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenProject(owner.id, 'analyze', cover.id)}
                      className="block w-full aspect-square bg-[#14171C] overflow-hidden cursor-pointer"
                    >
                      <SafeImage
                        src={cover.src}
                        alt={cover.name}
                        className="w-full h-full object-cover"
                      />
                    </button>
                    <div className="px-2.5 py-1.5 flex items-center justify-between gap-1.5">
                      <span className="text-[11px] font-medium text-[#0F1419] truncate">
                        {cover.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => onToggleFavorite(cover.id)}
                        aria-label={`Убрать ${cover.name} из избранного`}
                        className="text-[#B45309] cursor-pointer shrink-0"
                      >
                        <Star className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      {/* 3. Recent Images across all projects */}
      <section aria-label="Последние изображения" className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-[16px] font-semibold text-[#0F1419]">
            Последние изображения
          </h2>
          <button
            type="button"
            onClick={() => onOpenSharedLibrary('all')}
            className="text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
          >
            Открыть общую медиатеку →
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
          {recentImages.map((cover) => {
            const owner = projectMap.get(cover.projectId ?? '') ?? projects[0];
            return (
              <div
                key={cover.id}
                className="group bg-[#FFFFFF] border border-[#DFE3E8] rounded-md overflow-hidden flex flex-col"
              >
                <div className="relative aspect-square bg-[#14171C] overflow-hidden">
                  <button
                    type="button"
                    onClick={() => onOpenProject(owner.id, 'editor', cover.id)}
                    aria-label={`Открыть ${cover.name} в редакторе`}
                    className="block w-full h-full cursor-pointer"
                  >
                    <SafeImage
                      src={cover.src}
                      alt={cover.name}
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => onToggleFavorite(cover.id)}
                    aria-label={
                      cover.isFavorite
                        ? `Убрать ${cover.name} из избранного`
                        : `Добавить ${cover.name} в избранное`
                    }
                    className={`absolute top-1.5 right-1.5 w-6 h-6 rounded flex items-center justify-center bg-black/55 cursor-pointer ${
                      cover.isFavorite
                        ? 'text-amber-400 opacity-100'
                        : 'text-white/80 opacity-0 group-hover:opacity-100 focus:opacity-100'
                    }`}
                  >
                    <Star
                      className={`w-3.5 h-3.5 ${cover.isFavorite ? 'fill-current' : ''}`}
                      aria-hidden="true"
                    />
                  </button>
                </div>
                <div className="p-2 min-w-0">
                  <p className="text-[11px] font-medium text-[#0F1419] truncate">
                    {cover.name}
                  </p>
                  <div className="flex items-center justify-between gap-1 text-[10px] text-[#536471] mt-0.5">
                    <span className="truncate">{owner.metadata.mainArtists || owner.name}</span>
                    <button
                      type="button"
                      onClick={() => onOpenVariations(cover)}
                      className="text-[#1D4ED8] hover:underline shrink-0 cursor-pointer"
                      title="Создать вариации на основе этого изображения"
                    >
                      Вар.
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 4. Recent Generations History (reproducible across projects) */}
      <section aria-label="Последние генерации" className="space-y-3">
        <div className="flex items-baseline justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[#536471]" aria-hidden="true" />
            <h2 className="text-[16px] font-semibold text-[#0F1419]">
              Последние генерации
            </h2>
          </div>
          <span className="text-[12px] text-[#536471] tabular-nums">
            Сохранены промпт, seed, модель и провайдер
          </span>
        </div>

        {recentGenerations.length === 0 ? (
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 text-[13px] text-[#536471] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <span>
              История генераций пока пуста. Создайте пакет из 1, 2, 4 или 8 концепций в «Генераторе» — каждый запуск сохранится с точным seed и параметрами.
            </span>
            <button
              type="button"
              onClick={() => onOpenProject(activeProjectId, 'generate')}
              className="h-9 px-3.5 bg-[#0F1419] text-white text-[12px] font-medium rounded-md whitespace-nowrap cursor-pointer self-start sm:self-auto shrink-0"
            >
              Открыть Генератор
            </button>
          </div>
        ) : (
          <div className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg divide-y divide-[#DFE3E8]">
            {recentGenerations.map(({ project, entry }) => {
              const linkedCover = entry.coverId ? coverMap.get(entry.coverId) : null;
              const previewSrc = linkedCover?.src || entry.thumbUrl;
              return (
                <div
                  key={entry.id}
                  className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-12 h-12 rounded overflow-hidden bg-[#14171C] shrink-0 border border-[#DFE3E8]">
                      {previewSrc ? (
                        <SafeImage
                          src={previewSrc}
                          alt={entry.label}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center text-[10px] font-mono text-white/60">
                          #{entry.record.seed ?? '—'}
                        </div>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 text-[13px] text-[#0F1419]">
                        <span className="font-semibold">{entry.label}</span>
                        <span className="text-[#536471]" aria-hidden="true">·</span>
                        <span className="text-[12px] text-[#536471] truncate">{project.name}</span>
                      </div>
                      <p className="text-[12px] text-[#536471] truncate max-w-2xl mt-0.5">
                        {entry.record.originalPrompt}
                      </p>
                      <p className="text-[11px] font-mono tabular-nums text-[#536471] mt-0.5">
                        seed #{entry.record.seed ?? '—'} · {entry.record.model} · {entry.record.provider} · {formatShortDate(entry.record.createdAt)}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
                    <button
                      type="button"
                      onClick={() => onReplayGeneration(project.id, entry, false)}
                      className="h-8 px-2.5 text-[12px] font-medium text-[#0F1419] bg-[#F5F6F8] hover:bg-[#EFF1F4] border border-[#DFE3E8] rounded-md whitespace-nowrap cursor-pointer"
                    >
                      Вернуть
                    </button>
                    <button
                      type="button"
                      onClick={() => onReplayGeneration(project.id, entry, true)}
                      className="inline-flex items-center gap-1.5 h-8 px-2.5 text-[12px] font-medium text-[#1D4ED8] hover:bg-[#1D4ED8]/8 border border-[#1D4ED8]/30 rounded-md whitespace-nowrap cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Повторить</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
