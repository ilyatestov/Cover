import { describe, expect, it } from 'vitest';
import type { CoverAsset, GenerationHistoryEntry } from '../types/cover';
import {
  DEFAULT_PROJECT_ID,
  DEFAULT_PROJECT_TYPOGRAPHY,
  appendComparisonRecord,
  appendGenerationHistory,
  appendHybridRecord,
  assignOrphanCoversToProject,
  cloneTypography,
  createDefaultStarterProject,
  createReleaseProject,
  deleteProjectById,
  duplicateReleaseProject,
  getAllSharedReferences,
  getCoversForProject,
  getRecentGenerationsAcrossProjects,
  getReferencesForProject,
  updateProjectById,
} from './projects';
import {
  BATCH_COUNT_OPTIONS,
  CONCEPT_STYLES,
  VARIATION_MODES,
  buildConceptBatch,
  buildConceptSvgOverlay,
  buildReproducibilityRecord,
  buildVariationBatch,
} from './conceptEngine';
import { parseLibraryBackup, serializeLibraryBackup } from './storage';

function makeCover(overrides: Partial<CoverAsset> = {}): CoverAsset {
  return {
    id: overrides.id ?? 'cov-1',
    name: overrides.name ?? 'Test Cover',
    src: overrides.src ?? '/covers/monolith.jpg',
    source: overrides.source ?? 'generated',
    projectId: overrides.projectId,
    createdAt: overrides.createdAt ?? 1_700_000_000_000,
    mimeType: overrides.mimeType ?? 'image/jpeg',
    fileSizeBytes: overrides.fileSizeBytes ?? 120_000,
    prompt: overrides.prompt ?? 'ночной маяк в тумане',
    coverText: overrides.coverText ?? '',
    textFree: overrides.textFree ?? true,
    textStatus: overrides.textStatus ?? 'no-text',
    metrics: overrides.metrics ?? null,
    attestation: overrides.attestation ?? {
      ownsRights: false,
      personConsent: false,
      noPlagiarism: false,
    },
    aiAudit: null,
    ...overrides,
  };
}

describe('Release projects isolation & CRUD', () => {
  it('creates isolated projects so mutating A never affects B', () => {
    const projA = createDefaultStarterProject();
    const projB = createReleaseProject({
      mainArtists: 'KIRA NOVA',
      releaseTitle: 'Стеклянный дождь',
      featuredArtists: 'VEX',
      featPrefix: 'ft',
      profileId: 'apple-music',
    });

    const initial = [projA, projB];

    const updated = updateProjectById(initial, projB.id, (p) => {
      p.metadata.mainArtists = 'KIRA X';
      p.metadata.profileId = 'spotify';
      p.typography.textFont = 'Oswald';
      p.typography.textScale = 132;
      p.winnerId = 'cov-b-win';
      p.referenceIds.push('ref-b');
      p.favoriteIds.push('fav-b');
      return p;
    });

    const nextA = updated.find((p) => p.id === projA.id)!;
    const nextB = updated.find((p) => p.id === projB.id)!;

    expect(nextA.metadata.mainArtists).toBe(projA.metadata.mainArtists);
    expect(nextA.metadata.profileId).toBe(projA.metadata.profileId);
    expect(nextA.typography.textFont).toBe('Manrope');
    expect(nextA.typography.textScale).toBe(100);
    expect(nextA.winnerId).toBeNull();
    expect(nextA.referenceIds).not.toContain('ref-b');
    expect(nextA.favoriteIds).not.toContain('fav-b');

    expect(nextB.metadata.mainArtists).toBe('KIRA X');
    expect(nextB.metadata.profileId).toBe('spotify');
    expect(nextB.typography.textFont).toBe('Oswald');
    expect(nextB.typography.textScale).toBe(132);
    expect(nextB.winnerId).toBe('cov-b-win');
    expect(nextB.referenceIds).toContain('ref-b');

    // Original array remains unmutated
    expect(projB.metadata.mainArtists).toBe('KIRA NOVA');
    expect(projB.typography.textFont).toBe('Manrope');
  });

  it('duplicates project settings without leaking mutable arrays or history', () => {
    const base = createReleaseProject({
      mainArtists: 'SHAMONXE',
      releaseTitle: 'Сигнал',
      referenceIds: ['ref-1', 'ref-2'],
    });
    const dup = duplicateReleaseProject(base);
    expect(dup.id).not.toBe(base.id);
    expect(dup.name).toContain('(копия)');
    expect(dup.metadata).toEqual(base.metadata);
    expect(dup.typography).toEqual(base.typography);
    expect(dup.referenceIds).toEqual(['ref-1', 'ref-2']);
    expect(dup.winnerId).toBeNull();
    expect(dup.generationHistory).toEqual([]);
    dup.referenceIds.push('ref-3');
    expect(base.referenceIds).toEqual(['ref-1', 'ref-2']);
  });

  it('enforces minimum 1 project on deleteProjectById and switches active ID safely', () => {
    const only = [createDefaultStarterProject()];
    const blocked = deleteProjectById(only, only[0].id, only[0].id);
    expect(blocked.deleted).toBe(false);
    expect(blocked.projects).toHaveLength(1);

    const p2 = createReleaseProject({ mainArtists: 'A', releaseTitle: 'B' });
    const removed = deleteProjectById([only[0], p2], p2.id, p2.id);
    expect(removed.deleted).toBe(true);
    expect(removed.projects).toHaveLength(1);
    expect(removed.nextActiveId).toBe(only[0].id);
  });

  it('migrates orphan covers and scopes covers/references accurately', () => {
    const p1 = createDefaultStarterProject();
    const p2 = createReleaseProject({
      mainArtists: 'MIRA',
      releaseTitle: 'Эхо',
      referenceIds: ['c-ref'],
    });
    const validIds = new Set([p1.id, p2.id]);
    const covers = [
      makeCover({ id: 'c-orphan' }),
      makeCover({ id: 'c-stale', projectId: 'proj-deleted' }),
      makeCover({ id: 'c-p2', projectId: p2.id }),
      makeCover({ id: 'c-ref', projectId: p1.id, isReference: true }),
    ];

    const normalized = assignOrphanCoversToProject(covers, DEFAULT_PROJECT_ID, validIds);
    expect(getCoversForProject(normalized, p1.id).map((c) => c.id)).toEqual([
      'c-orphan',
      'c-stale',
      'c-ref',
    ]);
    expect(getCoversForProject(normalized, p2.id).map((c) => c.id)).toEqual(['c-p2']);
    expect(getReferencesForProject(normalized, p2).map((c) => c.id)).toEqual(['c-ref']);
    expect(getAllSharedReferences(normalized, [p1, p2]).map((c) => c.id)).toContain('c-ref');
  });

  it('appends hybrid, comparison, and cross-project recent generation records cleanly', () => {
    let p1 = createDefaultStarterProject();
    p1 = appendHybridRecord(p1, {
      id: 'h-1',
      name: 'Mix 1',
      createdAt: 100,
      coverId: 'cov-h1',
      config: {
        primaryId: 'a',
        secondaryId: 'b',
        tertiaryId: null,
        tertiaryOpacity: 0,
        balance: 50,
        layout: 'double-exposure',
        blendMode: 'screen',
        grain: 12,
        contrast: 105,
        saturation: 100,
        typographyPlacement: 'none',
        includeArtist: false,
        includeTitle: false,
        textColor: 'auto',
      } as unknown as ReleaseProjectHybridConfig,
    });
    p1 = appendComparisonRecord(p1, {
      id: 'cmp-1',
      createdAt: 200,
      coverIds: ['a', 'b'],
      winnerId: 'a',
    });
    expect(p1.hybridRecipes).toHaveLength(1);
    expect(p1.comparisonHistory).toHaveLength(1);

    const spec = buildConceptBatch({
      originalPrompt: 'неоновый дождь',
      count: 1,
      selectedStyles: ['cinematic'],
      baseSeed: 42,
      typography: cloneTypography(),
    })[0];

    const entryOld: GenerationHistoryEntry = {
      id: 'gh-old',
      projectId: p1.id,
      label: 'Кинематографичный #1',
      mode: 'local',
      recipe: spec.recipe,
      record: {
        ...buildReproducibilityRecord({
          originalPrompt: 'old',
          refinedPrompt: 'old refined',
          model: 'local',
          provider: 'canvas',
          recipe: spec.recipe,
          conceptStyleId: 'cinematic',
        }),
        createdAt: 1000,
      },
    };
    const p2Init = createReleaseProject({ mainArtists: 'Z', releaseTitle: 'Y' });
    const entryNew: GenerationHistoryEntry = {
      id: 'gh-new',
      projectId: p2Init.id,
      label: 'Кинематографичный #2',
      mode: 'local',
      recipe: spec.recipe,
      record: {
        ...buildReproducibilityRecord({
          originalPrompt: 'new',
          refinedPrompt: 'new refined',
          model: 'local',
          provider: 'canvas',
          recipe: spec.recipe,
          conceptStyleId: 'cinematic',
        }),
        createdAt: 2000,
      },
    };
    p1 = appendGenerationHistory(p1, [entryOld, entryOld]); // dedupes identical ID
    const p2 = appendGenerationHistory(p2Init, [entryNew]);

    expect(p1.generationHistory).toHaveLength(1);
    const recent = getRecentGenerationsAcrossProjects([p1, p2], 5);
    expect(recent.map((r) => r.entry.id)).toEqual(['gh-new', 'gh-old']);
  });
});

type ReleaseProjectHybridConfig = Parameters<typeof appendHybridRecord>[1]['config'];

describe('Concept batch engine & variation modes', () => {
  it('defines 9 unique concept styles, 8 unique variation modes, and batch options [1,2,4,8]', () => {
    expect(BATCH_COUNT_OPTIONS).toEqual([1, 2, 4, 8]);
    expect(CONCEPT_STYLES).toHaveLength(9);
    expect(new Set(CONCEPT_STYLES.map((s) => s.id)).size).toBe(9);
    expect(VARIATION_MODES).toHaveLength(8);
    expect(new Set(VARIATION_MODES.map((m) => m.id)).size).toBe(8);
  });

  it('produces sanitized non-empty SVG overlays for all 9 concept styles with no scripts/text/handlers', () => {
    for (const style of CONCEPT_STYLES) {
      const svg = buildConceptSvgOverlay(
        style.id,
        12345,
        ['#0B0F17', '#1E3A5F', '#4E82B4', '#EAF1F8']
      );
      expect(svg).toContain('<svg');
      expect(svg.length).toBeGreaterThan(80);
      expect(svg.toLowerCase()).not.toContain('<script');
      expect(svg.toLowerCase()).not.toContain('<text');
      expect(svg.toLowerCase()).not.toMatch(/\son[a-z]+\s*=/);
    }
  });

  it('builds distinct artistic interpretations for batch counts 1, 2, 4, and 8', () => {
    for (const count of BATCH_COUNT_OPTIONS) {
      const batch = buildConceptBatch({
        originalPrompt: 'одинокий космонавт над океаном',
        count,
        selectedStyles: [],
        baseSeed: 777,
        typography: DEFAULT_PROJECT_TYPOGRAPHY,
      });
      expect(batch).toHaveLength(count);
      const uniqueStyles = new Set(batch.map((b) => b.styleId));
      const uniqueRu = new Set(batch.map((b) => b.refinedPromptRu));
      const uniqueEn = new Set(batch.map((b) => b.refinedPromptEn));
      const uniqueSvgs = new Set(batch.map((b) => b.recipe.svgOverlay ?? ''));
      expect(uniqueStyles.size).toBe(count);
      expect(uniqueRu.size).toBe(count);
      expect(uniqueEn.size).toBe(count);
      expect(uniqueSvgs.size).toBe(count);
      for (const item of batch) {
        expect(item.recipe.svgOverlay).toBeTruthy();
        expect(item.recipe.svgOverlay!.toLowerCase()).not.toContain('<script');
        expect(item.recipe.svgOverlay!.toLowerCase()).not.toContain('<text');
      }
    }
  });

  it('builds valid parent-linked variations across all 8 modes and preserves palette on keep-colors-new-objects', () => {
    const parentPalette: [string, string, string, string] = [
      '#09111E',
      '#1A3352',
      '#D94F3D',
      '#F5E6D3',
    ];
    const baseSpec = buildConceptBatch({
      originalPrompt: 'бетонный монолит в закате',
      count: 1,
      selectedStyles: ['abstract-minimal'],
      baseSeed: 500,
      typography: DEFAULT_PROJECT_TYPOGRAPHY,
    })[0];
    baseSpec.recipe.palette = [...parentPalette];

    const parent = makeCover({
      id: 'parent-42',
      name: 'Monolith Base',
      prompt: 'бетонный монолит в закате',
      recipe: baseSpec.recipe,
    });

    for (const mode of VARIATION_MODES) {
      const vars = buildVariationBatch({
        parent,
        modeId: mode.id,
        count: 2,
        customNote: 'больше воздуха сверху',
        baseSeed: 900,
        typography: DEFAULT_PROJECT_TYPOGRAPHY,
      });
      expect(vars).toHaveLength(2);
      expect(vars[0].seed).not.toBe(vars[1].seed);
      for (const v of vars) {
        expect(v.parentCoverId).toBe('parent-42');
        expect(v.parentCoverName).toBe('Monolith Base');
        expect(v.modeId).toBe(mode.id);
        expect(v.refinedPromptRu).toContain('больше воздуха сверху');
      }
      if (mode.id === 'keep-colors-new-objects') {
        expect(vars[0].recipe.palette).toEqual(parentPalette);
      }
    }
  });

  it('populates all 9 provenance fields on buildReproducibilityRecord', () => {
    const spec = buildConceptBatch({
      originalPrompt: 'северное сияние и зеркало',
      count: 1,
      selectedStyles: ['surrealism'],
      baseSeed: 31415,
      typography: DEFAULT_PROJECT_TYPOGRAPHY,
    })[0];

    const rec = buildReproducibilityRecord({
      originalPrompt: 'северное сияние и зеркало',
      refinedPrompt: spec.refinedPromptRu,
      refinedPromptEn: spec.refinedPromptEn,
      model: 'sleeve-procedural-svg-v2',
      provider: 'local-canvas',
      seed: spec.seed,
      conceptStyleId: 'surrealism',
      recipe: spec.recipe,
      referenceIds: ['ref-a', 'ref-a', 'ref-b'],
      parentCoverId: 'parent-1',
      parentCoverName: 'Base',
    });

    expect(rec.originalPrompt).toBe('северное сияние и зеркало');
    expect(rec.refinedPrompt).toBe(spec.refinedPromptRu);
    expect(rec.refinedPromptEn).toBe(spec.refinedPromptEn);
    expect(rec.model).toBe('sleeve-procedural-svg-v2');
    expect(rec.provider).toBe('local-canvas');
    expect(rec.seed).toBe(31415);
    expect(rec.parameters).toHaveProperty('style');
    expect(rec.parameters).toHaveProperty('contrast');
    expect(rec.referenceIds).toEqual(['ref-a', 'ref-b']);
    expect(rec.parentCoverId).toBe('parent-1');
    expect(typeof rec.createdAt).toBe('number');
  });
});

describe('Library backup v2 round-trip & v1 compatibility', () => {
  it('round-trips v2 backup with projects, cover flags, reproducibility record, and strips malicious SVG in history', () => {
    const spec = buildConceptBatch({
      originalPrompt: 'арктический рассвет',
      count: 1,
      selectedStyles: ['geometric-design'],
      baseSeed: 101,
      typography: DEFAULT_PROJECT_TYPOGRAPHY,
    })[0];

    const record = buildReproducibilityRecord({
      originalPrompt: 'арктический рассвет',
      refinedPrompt: spec.refinedPromptRu,
      model: 'local',
      provider: 'canvas',
      recipe: spec.recipe,
      conceptStyleId: 'geometric-design',
    });

    const dirtySvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><script>alert(1)</script><circle cx="50" cy="50" r="30" onclick="evil()"/></svg>';

    let p1 = createDefaultStarterProject();
    p1 = appendGenerationHistory(p1, [
      {
        id: 'gh-1',
        projectId: p1.id,
        label: 'Геометрия #1',
        mode: 'local',
        coverId: 'cov-v2',
        recipe: { ...spec.recipe, svgOverlay: dirtySvg },
        record,
      },
    ]);
    const p2 = createReleaseProject({
      mainArtists: 'SOLAR',
      releaseTitle: 'Орбита',
    });

    const cover = makeCover({
      id: 'cov-v2',
      projectId: p2.id,
      isFavorite: true,
      isReference: true,
      referenceTags: ['warm', 'minimal'],
      generationRecord: record,
      recipe: { ...spec.recipe, svgOverlay: dirtySvg },
    });

    const json = serializeLibraryBackup(
      [cover],
      p2.metadata,
      cover.id,
      [p1, p2],
      p2.id
    );
    const parsedRaw = JSON.parse(json) as { version: number };
    expect(parsedRaw.version).toBe(2);

    const parsed = parseLibraryBackup(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.activeProjectId).toBe(p2.id);
    expect(parsed.projects).toHaveLength(2);
    expect(parsed.covers[0].projectId).toBe(p2.id);
    expect(parsed.covers[0].isFavorite).toBe(true);
    expect(parsed.covers[0].isReference).toBe(true);
    expect(parsed.covers[0].generationRecord?.seed).toBe(101);

    const histSvg = parsed.projects![0].generationHistory[0].recipe.svgOverlay ?? '';
    expect(histSvg.toLowerCase()).not.toContain('<script');
    expect(histSvg.toLowerCase()).not.toContain('onclick');

    const coverSvg = parsed.covers[0].recipe?.svgOverlay ?? '';
    expect(coverSvg.toLowerCase()).not.toContain('<script');
    expect(coverSvg.toLowerCase()).not.toContain('onclick');
  });

  it('continues to parse legacy v1 backups without projects field', () => {
    const legacyJson = JSON.stringify({
      version: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      metadata: {
        mainArtists: 'OLD ARTIST',
        featuredArtists: '',
        featPrefix: 'feat.',
        releaseTitle: 'Legacy Tape',
        profileId: 'standard',
      },
      winnerId: 'old-1',
      covers: [
        {
          id: 'old-1',
          name: 'Legacy Cover',
          src: '/covers/monolith.jpg',
          source: 'seed',
          createdAt: 1700000000000,
          mimeType: 'image/jpeg',
          fileSizeBytes: 50000,
          coverText: '',
          textFree: true,
          metrics: null,
          attestation: { ownsRights: false, noPlagiarism: false, personConsent: false },
          aiAudit: null,
        },
      ],
    });

    const parsed = parseLibraryBackup(legacyJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.projects).toBeUndefined();
    expect(parsed.metadata?.mainArtists).toBe('OLD ARTIST');
    expect(parsed.winnerId).toBe('old-1');
    expect(parsed.covers[0].id).toBe('old-1');
  });
});
