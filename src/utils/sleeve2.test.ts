import assert from 'node:assert/strict';
import { test } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import type {
  ArtRecipe,
  CoverAsset,
  ModerationReport,
  ReleaseMetadata,
} from '../types/cover';
import { buildSeriesRecipes, crossoverRecipes } from './recipeMutations';
import { suggestHybridPairs } from './pairMatcher';
import {
  applyFrequencySplitPixels,
  applyLumaMattePixels,
  applyNoiseDissolvePixels,
} from './hybridEffects';
import { detectUniformBorderPctFromPixels } from './borderDetector';
import { buildReleaseZipBytes } from './releasePackExport';
import { refineCoverBodySchema } from '../../shared/schemas';

const BASE_RECIPE: ArtRecipe = {
  style: 'atmosphere',
  seed: 1024,
  palette: ['#0B101B', '#1C2C44', '#5A81A8', '#D9E6F2'],
  moodLabel: 'Ночной туман',
  motif: 'lighthouse',
  grain: 20,
  contrast: 105,
  complexity: 5,
  focalX: 0.5,
  focalY: 0.45,
  vignette: 30,
  typographyPlacement: 'bottom-left',
  includeArtist: true,
  includeTitle: true,
  textColor: 'light',
  textScale: 1,
  textUppercase: false,
  textFont: 'Manrope',
  textWeight: 700,
  textBackdrop: 'scrim',
  textTrackingEm: 0,
  baseImageId: null,
  baseImageOpacity: 0,
  svgOverlay: null,
  svgBlendMode: 'screen',
  svgOpacity: 0,
};

function makeCover(
  id: string,
  palette: string[],
  avgLuminance: number,
  sharpnessScore: number
): CoverAsset {
  return {
    id,
    name: `${id}.jpg`,
    source: 'generated',
    generationMode: 'local',
    createdAt: 1_700_000_000_000,
    src: 'data:image/jpeg;base64,AAAA',
    mimeType: 'image/jpeg',
    fileSizeBytes: 512_000,
    aiAudit: null,
    coverText: '',
    textFree: true,
    attestation: {
      ownsRights: true,
      personConsent: true,
      noPlagiarism: true,
    },
    metrics: {
      width: 3000,
      height: 3000,
      aspectRatio: 1,
      mimeType: 'image/jpeg',
      fileSizeBytes: 512_000,
      colorSpace: 'RGB',
      hasAlpha: false,
      alphaPercent: 0,
      borderScore: 0,
      estimatedBorderPercent: 0,
      sharpnessScore,
      palette,
      avgLuminance,
    },
  };
}

test('buildSeriesRecipes supports seed-neighbors, style-matrix, and palette-shift deterministically', () => {
  const neighbors = buildSeriesRecipes(BASE_RECIPE, 4, 'seed-neighbors', 1024);
  assert.equal(neighbors.length, 4);
  assert.equal(new Set(neighbors.map((r) => r.seed)).size, 4);
  assert.ok(neighbors.every((r) => r.style === 'atmosphere'));

  const matrix = buildSeriesRecipes(BASE_RECIPE, 6, 'style-matrix', 1024);
  assert.equal(matrix.length, 6);
  assert.equal(new Set(matrix.map((r) => r.style)).size, 6);

  const shifted = buildSeriesRecipes(BASE_RECIPE, 4, 'palette-shift', 1024);
  assert.equal(shifted.length, 4);
  assert.notDeepEqual(shifted[0].palette, BASE_RECIPE.palette);
  assert.notDeepEqual(shifted[1].palette, shifted[0].palette);
});

test('crossoverRecipes produces interpolated offspring with unique seeds', () => {
  const partner: ArtRecipe = {
    ...BASE_RECIPE,
    style: 'prism',
    seed: 7777,
    palette: ['#140A0E', '#4F1424', '#C4384E', '#F4D5C8'],
    grain: 60,
    contrast: 135,
    complexity: 9,
    vignette: 70,
  };
  const kids = crossoverRecipes(BASE_RECIPE, partner, 4);
  assert.equal(kids.length, 4);
  assert.equal(new Set(kids.map((k) => k.seed)).size, 4);
  assert.ok(kids[0].grain > BASE_RECIPE.grain && kids[0].grain < kids[3].grain);
  assert.ok(kids[3].grain < partner.grain);
  assert.equal(kids[0].style, 'atmosphere');
  assert.equal(kids[3].style, 'prism');
  assert.equal(kids[0].generatedImageUrl, null);
});

test('suggestHybridPairs ranks contrasting pairs higher and skips covers without metrics', () => {
  const darkSoft = makeCover('dark-soft', ['#0B1528', '#1A4B8C'], 38, 30);
  const brightSharp = makeCover('bright-sharp', ['#F5D0A9', '#E65C19'], 208, 86);
  const lowDetail = makeCover('low-detail', ['#2B2B2B', '#444444'], 52, 20);
  const noMetrics: CoverAsset = { ...lowDetail, id: 'empty', metrics: null };

  const ranked = suggestHybridPairs([brightSharp, darkSoft, lowDetail, noMetrics], 3);
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].primaryId, 'dark-soft');
  assert.equal(ranked[0].secondaryId, 'bright-sharp');
  assert.equal(ranked[0].recommendedLayout, 'frequency-split');
  assert.ok(ranked[0].score > ranked[ranked.length - 1].score);
});

test('hybridEffects kernels preserve A when weight=0 and force opaque alpha=255', () => {
  // Luma matte: dark pixel reveals B, bright pixel stays A
  const a = new Uint8ClampedArray([
    10, 10, 10, 100, // dark
    245, 245, 245, 120, // bright
  ]);
  const b = new Uint8ClampedArray([
    200, 40, 20, 255,
    20, 40, 200, 255,
  ]);

  const aZero = new Uint8ClampedArray(a);
  applyLumaMattePixels(aZero, b, 0, 0.3, false);
  assert.equal(aZero[0], 10);
  assert.equal(aZero[3], 255);
  assert.equal(aZero[7], 255);

  applyLumaMattePixels(a, b, 1, 0.1, false);
  assert.ok(a[0] > 180, 'dark pixel should reveal red channel from B');
  assert.ok(a[4] > 230, 'bright pixel should retain A');
  assert.equal(a[3], 255);
  assert.equal(a[7], 255);

  // Noise dissolve
  const w = 16;
  const h = 16;
  const na = new Uint8ClampedArray(w * h * 4);
  const nb = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < na.length; i += 4) {
    na[i] = 20;
    na[i + 3] = 50;
    nb[i] = 230;
    nb[i + 3] = 255;
  }
  applyNoiseDissolvePixels(na, nb, w, h, 0.5, 0.2, 45, false, 99);
  let hasLow = false;
  let hasHigh = false;
  for (let i = 0; i < na.length; i += 4) {
    assert.equal(na[i + 3], 255);
    if (na[i] < 80) hasLow = true;
    if (na[i] > 170) hasHigh = true;
  }
  assert.ok(hasLow && hasHigh, 'noise dissolve at 0.5 should mix regions from both A and B');

  // Frequency split
  const fa = new Uint8ClampedArray([100, 100, 100, 10]);
  const blurA = new Uint8ClampedArray([100, 100, 100, 255]);
  const fb = new Uint8ClampedArray([160, 160, 160, 255]);
  const blurB = new Uint8ClampedArray([120, 120, 120, 255]);
  applyFrequencySplitPixels(fa, fb, blurB, blurA, 1, 0.5, false);
  assert.ok(fa[0] > 130, 'high-frequency +40 detail from B should raise luminance on A');
  assert.equal(fa[3], 255);
});

test('detectUniformBorderPctFromPixels finds uniform frame and rejects solid, noisy, and single-edge sky images', () => {
  const size = 200;
  const makeNoisy = () => {
    const px = new Uint8ClampedArray(size * size * 4);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        px[i] = (x * 37 + y * 17) & 255;
        px[i + 1] = (x * 13 + y * 53) & 255;
        px[i + 2] = (x * 29 + y * 71) & 255;
        px[i + 3] = 255;
      }
    }
    return px;
  };

  // 1. Frameless textured image
  const noisy = makeNoisy();
  assert.equal(detectUniformBorderPctFromPixels(noisy, size, size).recommendedTrimPercent, 0);

  // 2. White 10px border around all 4 sides (5% thickness -> trim ~5.5%)
  const framed = makeNoisy();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (x < 10 || x >= size - 10 || y < 10 || y >= size - 10) {
        const i = (y * size + x) * 4;
        framed[i] = 250;
        framed[i + 1] = 250;
        framed[i + 2] = 250;
      }
    }
  }
  const framedRes = detectUniformBorderPctFromPixels(framed, size, size);
  assert.equal(framedRes.detectedSides.length, 4);
  assert.ok(
    framedRes.recommendedTrimPercent >= 5 && framedRes.recommendedTrimPercent <= 6.5,
    `expected trim around 5.5%, got ${framedRes.recommendedTrimPercent}`
  );

  // 3. Completely solid color image (guard must return 0)
  const solid = new Uint8ClampedArray(size * size * 4).fill(255);
  assert.equal(detectUniformBorderPctFromPixels(solid, size, size).recommendedTrimPercent, 0);

  // 4. Flat sky strip ONLY at top edge (must NOT mis-crop)
  const topSky = makeNoisy();
  for (let y = 0; y < 12; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      topSky[i] = 180;
      topSky[i + 1] = 205;
      topSky[i + 2] = 235;
    }
  }
  assert.equal(detectUniformBorderPctFromPixels(topSky, size, size).recommendedTrimPercent, 0);
});

test('buildReleaseZipBytes builds valid unzippable archive with optional clean no-text master', () => {
  const cover = makeCover('master-1', ['#111111', '#EEEEEE'], 110, 75);
  const metadata: ReleaseMetadata = {
    mainArtists: 'KINO TEST',
    featuredArtists: '',
    featPrefix: 'feat.',
    releaseTitle: 'Night Signal',
  };
  const report: ModerationReport = {
    profileId: 'standard',
    profileName: 'Стандарт',
    overall: 'pass',
    passedCount: 10,
    warnCount: 0,
    failCount: 0,
    totalCount: 10,
    score: 98,
    items: [],
    suggestedTextFix: null,
    spacedMismatch: null,
  };

  const zipBytes = buildReleaseZipBytes({
    masterBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    masterExt: 'jpg',
    cleanNoTextBytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe1]),
    size1400Bytes: new Uint8Array([1, 2, 3]),
    size640Bytes: new Uint8Array([4, 5]),
    cover,
    metadata,
    report,
  });

  const entries = unzipSync(zipBytes);
  assert.ok(entries['01_master_3000x3000_sRGB.jpg']);
  assert.ok(entries['02_clean_notext_3000x3000.jpg']);
  assert.ok(entries['03_social_1400x1400.jpg']);
  assert.ok(entries['04_playlist_640x640.jpg']);
  assert.ok(entries['05_moderation_report.txt']);
  assert.ok(entries['05_moderation_report.json']);
  assert.ok(entries['06_recipe.json']);

  const txt = strFromU8(entries['05_moderation_report.txt']);
  assert.ok(txt.includes('KINO TEST'));
  assert.ok(txt.includes('98/100'));

  const recipeJson = JSON.parse(strFromU8(entries['06_recipe.json']));
  assert.equal(recipeJson.version, 2);
  assert.equal(recipeJson.id, 'master-1');
});

test('refineCoverBodySchema validates instruction length and optional reference/mask images', () => {
  const validB64 = 'A'.repeat(64);
  const bad = refineCoverBodySchema.safeParse({
    imageBase64: validB64,
    instruction: 'a',
  });
  assert.equal(bad.success, false);

  const ok = refineCoverBodySchema.safeParse({
    imageBase64: validB64,
    mimeType: 'image/png',
    referenceBase64: validB64,
    maskBase64: validB64,
    instruction: 'Сделай свет более тёплым и кинематографичным',
    mode: 'inpaint',
    strength: 65,
  });
  assert.equal(ok.success, true);
  if (ok.success) {
    assert.equal(ok.data.mode, 'inpaint');
    assert.equal(ok.data.strength, 65);
    assert.equal(ok.data.preserveComposition, true);
  }
});
