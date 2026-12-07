import type {
  CoverAsset,
  GenerationHistoryEntry,
  ProjectComparisonRecord,
  ProjectHybridRecord,
  ProjectTypographySettings,
  ReleaseMetadata,
  ReleaseProject,
} from '../types/cover';
import { DEFAULT_RELEASE_METADATA } from '../data/seedCovers';

export const DEFAULT_PROJECT_ID = 'proj-default';
export const MAX_PROJECT_HISTORY = 36;
export const MAX_PROJECT_HYBRIDS = 24;
export const MAX_PROJECT_COMPARISONS = 16;

export const DEFAULT_PROJECT_TYPOGRAPHY: ProjectTypographySettings = {
  typographyPlacement: 'bottom-left',
  includeArtist: true,
  includeTitle: true,
  textColor: 'auto',
  textScale: 100,
  textUppercase: true,
  textFont: 'Manrope',
  textWeight: 700,
  textBackdrop: 'scrim',
  textTrackingEm: 0,
};

export function cloneTypography(
  typo?: Partial<ProjectTypographySettings> | null
): ProjectTypographySettings {
  return {
    typographyPlacement: typo?.typographyPlacement ?? DEFAULT_PROJECT_TYPOGRAPHY.typographyPlacement,
    includeArtist: typo?.includeArtist ?? DEFAULT_PROJECT_TYPOGRAPHY.includeArtist,
    includeTitle: typo?.includeTitle ?? DEFAULT_PROJECT_TYPOGRAPHY.includeTitle,
    textColor: typo?.textColor ?? DEFAULT_PROJECT_TYPOGRAPHY.textColor,
    textScale: typeof typo?.textScale === 'number' ? typo.textScale : DEFAULT_PROJECT_TYPOGRAPHY.textScale,
    textUppercase: typo?.textUppercase ?? DEFAULT_PROJECT_TYPOGRAPHY.textUppercase,
    textFont: typo?.textFont ?? DEFAULT_PROJECT_TYPOGRAPHY.textFont,
    textWeight: typo?.textWeight ?? DEFAULT_PROJECT_TYPOGRAPHY.textWeight,
    textBackdrop: typo?.textBackdrop ?? DEFAULT_PROJECT_TYPOGRAPHY.textBackdrop,
    textTrackingEm:
      typeof typo?.textTrackingEm === 'number'
        ? typo.textTrackingEm
        : DEFAULT_PROJECT_TYPOGRAPHY.textTrackingEm,
  };
}

export function cloneMetadata(meta?: Partial<ReleaseMetadata> | null): ReleaseMetadata {
  return {
    mainArtists: typeof meta?.mainArtists === 'string' ? meta.mainArtists : '',
    featuredArtists: typeof meta?.featuredArtists === 'string' ? meta.featuredArtists : '',
    featPrefix:
      meta?.featPrefix === 'Feat' ||
      meta?.featPrefix === 'feat' ||
      meta?.featPrefix === 'feat.' ||
      meta?.featPrefix === 'ft'
        ? meta.featPrefix
        : 'feat.',
    releaseTitle: typeof meta?.releaseTitle === 'string' ? meta.releaseTitle : '',
    profileId:
      meta?.profileId === 'standard' ||
      meta?.profileId === 'apple-music' ||
      meta?.profileId === 'spotify' ||
      meta?.profileId === 'yandex-vk'
        ? meta.profileId
        : 'standard',
  };
}

export function formatProjectDisplayName(
  meta: ReleaseMetadata,
  fallbackName?: string
): string {
  const artist = meta.mainArtists.trim();
  const title = meta.releaseTitle.trim();
  if (artist && title) return `${artist} — ${title}`;
  if (title) return title;
  if (artist) return artist;
  return fallbackName?.trim() || 'Новый релиз';
}

export function createDefaultStarterProject(
  seedMeta?: ReleaseMetadata | null,
  seedWinnerId?: string | null
): ReleaseProject {
  const now = Date.now();
  const metadata = cloneMetadata(seedMeta ?? DEFAULT_RELEASE_METADATA);
  return {
    id: DEFAULT_PROJECT_ID,
    name: formatProjectDisplayName(metadata, 'SHAMONXE — Ночной сигнал'),
    createdAt: now,
    updatedAt: now,
    metadata,
    typography: cloneTypography(),
    referenceIds: ['seed-monolith'],
    favoriteIds: [],
    winnerId: seedWinnerId ?? null,
    comparisonIds: [],
    comparisonHistory: [],
    hybridRecipes: [],
    generationHistory: [],
    notes: '',
  };
}

export function createReleaseProject(params: {
  name?: string;
  mainArtists: string;
  releaseTitle: string;
  featuredArtists?: string;
  featPrefix?: ReleaseMetadata['featPrefix'];
  profileId?: ReleaseMetadata['profileId'];
  typography?: Partial<ProjectTypographySettings>;
  notes?: string;
  referenceIds?: string[];
}): ReleaseProject {
  const now = Date.now();
  const metadata = cloneMetadata({
    mainArtists: params.mainArtists.trim(),
    releaseTitle: params.releaseTitle.trim(),
    featuredArtists: (params.featuredArtists ?? '').trim(),
    featPrefix: params.featPrefix ?? 'feat.',
    profileId: params.profileId ?? 'standard',
  });
  const id = `proj-${now}-${Math.random().toString(36).slice(2, 6)}`;
  return {
    id,
    name: (params.name?.trim() || formatProjectDisplayName(metadata, 'Новый релиз')).slice(0, 120),
    createdAt: now,
    updatedAt: now,
    metadata,
    typography: cloneTypography(params.typography),
    referenceIds: Array.from(new Set(params.referenceIds ?? [])),
    favoriteIds: [],
    winnerId: null,
    comparisonIds: [],
    comparisonHistory: [],
    hybridRecipes: [],
    generationHistory: [],
    notes: params.notes?.trim() ?? '',
  };
}

export function duplicateReleaseProject(source: ReleaseProject): ReleaseProject {
  const now = Date.now();
  return {
    id: `proj-${now}-${Math.random().toString(36).slice(2, 6)}`,
    name: `${source.name} (копия)`.slice(0, 120),
    createdAt: now,
    updatedAt: now,
    metadata: cloneMetadata(source.metadata),
    typography: cloneTypography(source.typography),
    referenceIds: [...source.referenceIds],
    favoriteIds: [],
    winnerId: null,
    comparisonIds: [],
    comparisonHistory: [],
    hybridRecipes: [],
    generationHistory: [],
    notes: source.notes ?? '',
  };
}

/**
 * Pure immutable update for a single project — guarantees settings of one
 * project never mutate or leak into any other project.
 */
export function updateProjectById(
  projects: readonly ReleaseProject[],
  projectId: string,
  updater: (project: ReleaseProject) => ReleaseProject
): ReleaseProject[] {
  return projects.map((p) => {
    if (p.id !== projectId) return p;
    const next = updater({
      ...p,
      metadata: cloneMetadata(p.metadata),
      typography: cloneTypography(p.typography),
      referenceIds: [...p.referenceIds],
      favoriteIds: [...p.favoriteIds],
      comparisonIds: [...p.comparisonIds],
      comparisonHistory: [...p.comparisonHistory],
      hybridRecipes: [...p.hybridRecipes],
      generationHistory: [...p.generationHistory],
    });
    return { ...next, updatedAt: Date.now() };
  });
}

export function deleteProjectById(
  projects: readonly ReleaseProject[],
  projectId: string,
  activeProjectId: string
): { projects: ReleaseProject[]; nextActiveId: string; deleted: boolean } {
  if (projects.length <= 1) {
    return { projects: [...projects], nextActiveId: activeProjectId, deleted: false };
  }
  const filtered = projects.filter((p) => p.id !== projectId);
  if (filtered.length === projects.length) {
    return { projects: [...projects], nextActiveId: activeProjectId, deleted: false };
  }
  const nextActiveId =
    activeProjectId === projectId ? filtered[0].id : activeProjectId;
  return { projects: filtered, nextActiveId, deleted: true };
}

export function assignOrphanCoversToProject(
  covers: readonly CoverAsset[],
  fallbackProjectId: string,
  validProjectIds?: ReadonlySet<string>
): CoverAsset[] {
  let changed = false;
  const next = covers.map((c) => {
    const missingOwner = !c.projectId;
    const invalidOwner = validProjectIds ? !validProjectIds.has(c.projectId ?? '') : false;
    if (missingOwner || invalidOwner) {
      changed = true;
      return { ...c, projectId: fallbackProjectId };
    }
    return c;
  });
  return changed ? next : [...covers];
}

export function getCoversForProject(
  covers: readonly CoverAsset[],
  projectId: string
): CoverAsset[] {
  return covers.filter((c) => (c.projectId ?? DEFAULT_PROJECT_ID) === projectId);
}

export function getReferencesForProject(
  covers: readonly CoverAsset[],
  project: ReleaseProject
): CoverAsset[] {
  const refSet = new Set(project.referenceIds);
  return covers.filter((c) => refSet.has(c.id));
}

export function getAllSharedReferences(
  covers: readonly CoverAsset[],
  projects: readonly ReleaseProject[]
): CoverAsset[] {
  const pinnedIds = new Set<string>();
  for (const p of projects) {
    for (const id of p.referenceIds) pinnedIds.add(id);
  }
  return covers.filter((c) => Boolean(c.isReference) || pinnedIds.has(c.id));
}

export function appendGenerationHistory(
  project: ReleaseProject,
  entries: readonly GenerationHistoryEntry[]
): ReleaseProject {
  const merged = [...entries, ...project.generationHistory];
  const seen = new Set<string>();
  const deduped: GenerationHistoryEntry[] = [];
  for (const e of merged) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    deduped.push(e);
    if (deduped.length >= MAX_PROJECT_HISTORY) break;
  }
  return {
    ...project,
    generationHistory: deduped,
  };
}

export function appendHybridRecord(
  project: ReleaseProject,
  record: ProjectHybridRecord
): ReleaseProject {
  return {
    ...project,
    hybridRecipes: [record, ...project.hybridRecipes].slice(0, MAX_PROJECT_HYBRIDS),
  };
}

export function appendComparisonRecord(
  project: ReleaseProject,
  record: ProjectComparisonRecord
): ReleaseProject {
  return {
    ...project,
    comparisonHistory: [record, ...project.comparisonHistory].slice(0, MAX_PROJECT_COMPARISONS),
  };
}

export function getRecentGenerationsAcrossProjects(
  projects: readonly ReleaseProject[],
  limit = 12
): Array<{ project: ReleaseProject; entry: GenerationHistoryEntry }> {
  const all: Array<{ project: ReleaseProject; entry: GenerationHistoryEntry }> = [];
  for (const project of projects) {
    for (const entry of project.generationHistory) {
      all.push({ project, entry });
    }
  }
  all.sort((a, b) => (b.entry.record.createdAt ?? 0) - (a.entry.record.createdAt ?? 0));
  return all.slice(0, limit);
}

export function sanitizeProjectRecord(raw: unknown): ReleaseProject | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<ReleaseProject>;
  if (typeof r.id !== 'string' || !r.id.trim()) return null;
  const metadata = cloneMetadata(r.metadata);
  const now = Date.now();
  return {
    id: r.id.slice(0, 120),
    name:
      typeof r.name === 'string' && r.name.trim()
        ? r.name.trim().slice(0, 120)
        : formatProjectDisplayName(metadata),
    createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now,
    metadata,
    typography: cloneTypography(r.typography),
    referenceIds: Array.isArray(r.referenceIds)
      ? r.referenceIds.filter((x): x is string => typeof x === 'string').slice(0, 100)
      : [],
    favoriteIds: Array.isArray(r.favoriteIds)
      ? r.favoriteIds.filter((x): x is string => typeof x === 'string').slice(0, 100)
      : [],
    winnerId: typeof r.winnerId === 'string' ? r.winnerId.slice(0, 120) : null,
    comparisonIds: Array.isArray(r.comparisonIds)
      ? r.comparisonIds.filter((x): x is string => typeof x === 'string').slice(0, 20)
      : [],
    comparisonHistory: Array.isArray(r.comparisonHistory)
      ? (r.comparisonHistory as ProjectComparisonRecord[]).slice(0, MAX_PROJECT_COMPARISONS)
      : [],
    hybridRecipes: Array.isArray(r.hybridRecipes)
      ? (r.hybridRecipes as ProjectHybridRecord[]).slice(0, MAX_PROJECT_HYBRIDS)
      : [],
    generationHistory: Array.isArray(r.generationHistory)
      ? (r.generationHistory as GenerationHistoryEntry[]).slice(0, MAX_PROJECT_HISTORY)
      : [],
    notes: typeof r.notes === 'string' ? r.notes.slice(0, 600) : '',
  };
}
