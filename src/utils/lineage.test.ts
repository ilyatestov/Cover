import { test } from 'vitest';
import assert from 'node:assert/strict';
import type { CoverAsset, HybridConfig, ReleaseMetadata } from '../types/cover';
import {
  buildInterpolationSteps,
  buildMetadataDiff,
  getCoverAncestors,
  getCoverDescendants,
  normalizeReferenceWeights,
} from './lineage';
import {
  computeBackdropArtworkRect,
  EXPORT_PRESETS,
  getExportPreset,
} from './exportPresets';

function makeHybridConfig(overrides: Partial<HybridConfig> = {}): HybridConfig {
  return {
    primaryId: 'a',
    secondaryId: 'b',
    accentId: null,
    layout: 'double-exposure',
    blendMode: 'screen',
    balance: 50,
    colorWeight: 0,
    accentOpacity: 0,
    feather: 50,
    splitAngle: 0,
    portalSize: 52,
    invertMask: false,
    layerBScale: 100,
    layerBOffsetX: 0,
    layerBOffsetY: 0,
    maskDataUrl: null,
    grain: 12,
    contrast: 100,
    saturation: 100,
    vignette: 10,
    chromaticShift: 0,
    typographyPlacement: 'none',
    includeArtist: true,
    includeTitle: true,
    textColor: 'auto',
    textScale: 100,
    textUppercase: false,
    ...overrides,
  };
}

function makeCover(overrides: Partial<CoverAsset> & { id: string }): CoverAsset {
  return {
    name: `Cover ${overrides.id}`,
    src: 'data:image/jpeg;base64,/9j/4AAQ',
    source: 'generated',
    createdAt: 1700000000000,
    mimeType: 'image/jpeg',
    fileSizeBytes: 120_000,
    coverText: '',
    textFree: true,
    metrics: {
      width: 3000,
      height: 3000,
      aspectRatio: 1,
      mimeType: 'image/jpeg',
      fileSizeBytes: 120_000,
      colorSpace: 'RGB',
      hasAlpha: false,
      alphaPercent: 0,
      borderScore: 4,
      estimatedBorderPercent: 0,
      sharpnessScore: 76,
      qrDetected: false,
      qrDataPreview: null,
      palette: ['#111111', '#eeeeee'],
      avgLuminance: 96,
    },
    attestation: {
      ownsRights: true,
      personConsent: true,
      noPlagiarism: true,
    },
    aiAudit: null,
    ...overrides,
  };
}

const sampleMetadata: ReleaseMetadata = {
  mainArtists: 'SHAMONXE',
  featuredArtists: '',
  featPrefix: 'feat.',
  releaseTitle: 'Night Echo',
  profileId: 'standard',
};

test('normalizeReferenceWeights always sums strictly to 100 across edge cases', () => {
  const cases: Array<[number, number, boolean]> = [
    [50, 0, false],
    [0, 0, false],
    [100, 0, false],
    [33, 27, true],
    [0, 60, true],
    [100, 60, true],
    [33.333, 33.333, true],
    [-25, 180, true],
    [Number.NaN, Number.POSITIVE_INFINITY, true],
  ];

  for (const [b, c, hasAccent] of cases) {
    const res = normalizeReferenceWeights(b, c, hasAccent);
    assert.equal(
      res.a + res.b + res.c,
      100,
      `Expected sum 100 for (${b}, ${c}, ${hasAccent}), got ${JSON.stringify(res)}`
    );
    assert.ok(res.a >= 0 && res.b >= 0 && res.c >= 0);
    if (!hasAccent) {
      assert.equal(res.c, 0);
    }
  }

  assert.deepEqual(normalizeReferenceWeights(50, 40, false), { a: 50, b: 50, c: 0 });
  assert.deepEqual(normalizeReferenceWeights(0, 60, true), { a: 62, b: 0, c: 38 });
});

test('buildInterpolationSteps creates 5 ordered steps between A and B', () => {
  const base = makeHybridConfig({ layout: 'double-exposure', portalSize: 64, colorWeight: 40 });
  const steps = buildInterpolationSteps(base, 5);

  assert.equal(steps.length, 5);
  assert.equal(steps[0].label, '100% A');
  assert.equal(steps[0].config.balance, 0);
  assert.equal(steps[0].config.colorWeight, 0);
  assert.equal(steps[2].label, '50/50');
  assert.equal(steps[2].config.balance, 50);
  assert.equal(steps[2].config.colorWeight, 20);
  assert.equal(steps[4].label, '100% B');
  assert.equal(steps[4].config.balance, 100);
  assert.equal(steps[4].config.colorWeight, 40);
  // Preserves portalSize when layout is not a portal
  assert.equal(steps[0].config.portalSize, 64);
  assert.equal(steps[4].config.portalSize, 64);
});

test('buildInterpolationSteps scales portalSize for portal layouts', () => {
  const portalSteps = buildInterpolationSteps(
    makeHybridConfig({ layout: 'portal-circle', portalSize: 50 }),
    5
  );
  assert.equal(portalSteps[0].config.portalSize, 30);
  assert.equal(portalSteps[4].config.portalSize, 74);
  assert.ok(portalSteps[2].config.portalSize > portalSteps[0].config.portalSize);
  assert.ok(portalSteps[2].config.portalSize < portalSteps[4].config.portalSize);
});

test('getCoverAncestors resolves direct, transitive, and missing parents safely', () => {
  const grand = makeCover({ id: 'grand' });
  const p1 = makeCover({ id: 'p1', parentIds: ['grand'] });
  const p2 = makeCover({ id: 'p2' });
  const child = makeCover({ id: 'child', source: 'hybrid', parentIds: ['p1', 'p2', 'deleted-id'] });

  const { direct, transitive, missingParentIds } = getCoverAncestors('child', [
    grand,
    p1,
    p2,
    child,
  ]);
  assert.deepEqual(
    direct.map((c) => c.id),
    ['p1', 'p2']
  );
  assert.deepEqual(
    transitive.map((c) => c.id),
    ['grand']
  );
  assert.deepEqual(missingParentIds, ['deleted-id']);

  const childrenOfP1 = getCoverDescendants('p1', [grand, p1, p2, child]);
  assert.deepEqual(
    childrenOfP1.map((c) => c.id),
    ['child']
  );
});

test('getCoverAncestors does not loop infinitely on cyclic parentIds', () => {
  const a = makeCover({ id: 'a', parentIds: ['b', 'a'] });
  const b = makeCover({ id: 'b', parentIds: ['a'] });

  const res = getCoverAncestors('a', [a, b]);
  assert.deepEqual(
    res.direct.map((c) => c.id),
    ['b']
  );
  assert.deepEqual(res.transitive, []);
  assert.deepEqual(res.missingParentIds, []);
});

test('buildMetadataDiff highlights differing rows and marks identical rows', () => {
  const coverA = makeCover({
    id: 'a',
    source: 'generated',
    seed: 101,
    prompt: 'midnight lighthouse fog',
  });
  const coverB = makeCover({
    id: 'b',
    source: 'hybrid',
    seed: 202,
    parentIds: ['a', 'x'],
    prompt: 'midnight lighthouse fog',
  });

  const rows = buildMetadataDiff(coverA, coverB, sampleMetadata);
  const byLabel = new Map(rows.map((r) => [r.label, r]));

  assert.equal(byLabel.get('Источник')?.differs, true);
  assert.equal(byLabel.get('Разрешение')?.differs, false);
  assert.equal(byLabel.get('Seed')?.differs, true);
  assert.equal(byLabel.get('Seed')?.valueA, '#101');
  assert.equal(byLabel.get('Seed')?.valueB, '#202');
  assert.equal(byLabel.get('Родители')?.valueA, 'Нет');
  assert.equal(byLabel.get('Родители')?.valueB, '2 исх.');
  assert.equal(byLabel.get('Промпт / рецепт')?.differs, false);
});

test('EXPORT_PRESETS and computeBackdropArtworkRect cover all 5 platforms with balanced margins', () => {
  assert.equal(EXPORT_PRESETS.length, 5);
  assert.deepEqual(
    EXPORT_PRESETS.map((p) => p.id),
    ['master-3000', 'master-4000', 'web-1400', 'stories-9x16', 'banner-16x9']
  );
  assert.equal(getExportPreset('unknown-id').id, 'master-3000');

  const stories = computeBackdropArtworkRect(1080, 1920);
  assert.ok(stories.size > 0 && stories.size < 1080);
  assert.equal(stories.x * 2 + stories.size, 1080);
  assert.ok(Math.abs(stories.y - (1920 - stories.size - stories.y)) <= 1);

  const banner = computeBackdropArtworkRect(1600, 900);
  assert.ok(banner.size > 0 && banner.size < 900);
  assert.ok(Math.abs(banner.x - (1600 - banner.size - banner.x)) <= 1);
  assert.equal(banner.y * 2 + banner.size, 900);
});
