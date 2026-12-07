import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCompliantCoverLines,
  buildExternalPrompts,
  detectSpacedTokenMismatch,
  evaluateCoverModeration,
  findForbiddenSymbols,
  parsePromptToRecipe,
  rankCovers,
  sanitizeCoverText,
} from './coverRules';
import type { CoverAsset, ReleaseMetadata } from '../types/cover';

const baseMetadata: ReleaseMetadata = {
  mainArtists: 'SHAMONXE',
  featuredArtists: '',
  featPrefix: 'feat.',
  releaseTitle: 'Ночной сигнал',
};

function makeCover(overrides: Partial<CoverAsset> = {}): CoverAsset {
  return {
    id: 'test-1',
    name: 'cover.jpg',
    src: 'data:image/jpeg;base64,abc',
    source: 'upload',
    createdAt: 1,
    mimeType: 'image/jpeg',
    fileSizeBytes: 500_000,
    coverText: '',
    textFree: true,
    metrics: {
      width: 3000,
      height: 3000,
      aspectRatio: 1,
      mimeType: 'image/jpeg',
      fileSizeBytes: 500_000,
      colorSpace: 'RGB',
      borderScore: 10,
      estimatedBorderPercent: 0,
      sharpnessScore: 55,
      palette: ['#111111', '#444444'],
      avgLuminance: 60,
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

test('detects the exact moderator mismatch: S H A M O N X E vs SHAMONXE', () => {
  const mismatch = detectSpacedTokenMismatch('S H A M O N X E\nНочной сигнал', 'SHAMONXE');
  assert.ok(mismatch, 'Should detect spaced-out SHAMONXE');
  assert.equal(mismatch?.onCover, 'S H A M O N X E');
  assert.equal(mismatch?.inForm, 'SHAMONXE');

  const dotMismatch = detectSpacedTokenMismatch('S.H.A.M.O.N.X.E', 'SHAMONXE');
  assert.ok(dotMismatch, 'Should detect dot-separated letters');

  const exactOk = detectSpacedTokenMismatch('SHAMONXE\nНочной сигнал', 'SHAMONXE');
  assert.equal(exactOk, null, 'Exact contiguous name must pass');
});

test('allows letter X inside artist name SHAMONXE and spaced S H A M O N X E while flagging standalone X separator', () => {
  assert.deepEqual(findForbiddenSymbols('SHAMONXE', ['SHAMONXE']), []);
  assert.deepEqual(findForbiddenSymbols('S H A M O N X E', ['SHAMONXE']), []);
  assert.deepEqual(findForbiddenSymbols('SHAMONXE feat. KIRA', ['SHAMONXE', 'KIRA']), []);

  const badSep = findForbiddenSymbols('SHAMONXE x KIRA', ['SHAMONXE', 'KIRA']);
  assert.ok(badSep.includes('X'), 'Standalone x separator must be flagged');

  const badSepWithSpaced = findForbiddenSymbols('S H A M O N X E x KIRA', ['SHAMONXE', 'KIRA']);
  assert.ok(badSepWithSpaced.includes('X'), 'Separator x after spaced name must still be flagged');

  const badSymbols = findForbiddenSymbols('SHAMONXE & «KIRA» - (demo)', ['SHAMONXE', 'KIRA']);
  assert.ok(badSymbols.includes('&'));
  assert.ok(badSymbols.includes('«'));
  assert.ok(badSymbols.includes('»'));
  assert.ok(badSymbols.includes('-'));
  assert.ok(badSymbols.includes('('));
  assert.ok(badSymbols.includes(')'));
});

test('evaluateCoverModeration fails spaced SHAMONXE text once (not duplicate X) and offers fix', () => {
  const cover = makeCover({
    textFree: false,
    coverText: 'S H A M O N X E\nНочной сигнал',
  });
  const report = evaluateCoverModeration(cover, baseMetadata);
  assert.equal(report.overall, 'fail');
  assert.equal(report.failCount, 1);
  assert.equal(report.spacedMismatch?.onCover, 'S H A M O N X E');
  assert.equal(report.spacedMismatch?.inForm, 'SHAMONXE');
  assert.equal(report.suggestedTextFix, 'SHAMONXE\nНочной сигнал');
});

test('validates featuring prefixes and multi-artist completeness', () => {
  const collabMeta: ReleaseMetadata = {
    mainArtists: 'SHAMONXE, VERA',
    featuredArtists: 'KIRA',
    featPrefix: 'feat.',
    releaseTitle: 'Эхо',
  };

  // Missing second main artist VERA and invalid prefix ft.
  const badCover = makeCover({
    textFree: false,
    coverText: 'SHAMONXE ft. KIRA\nЭхо',
  });
  const badReport = evaluateCoverModeration(badCover, collabMeta);
  const featRule = badReport.items.find((i) => i.id === 'text-feat');
  const allArtistsRule = badReport.items.find((i) => i.id === 'text-all-artists');
  assert.equal(featRule?.status, 'fail');
  assert.equal(allArtistsRule?.status, 'fail');

  // Fully compliant cover with approved prefix "feat."
  const goodCover = makeCover({
    textFree: false,
    coverText: 'SHAMONXE, VERA feat. KIRA\nЭхо',
  });
  const goodReport = evaluateCoverModeration(goodCover, collabMeta);
  assert.equal(goodReport.items.find((i) => i.id === 'text-feat')?.status, 'pass');
  assert.equal(goodReport.items.find((i) => i.id === 'text-all-artists')?.status, 'pass');
  assert.equal(goodReport.items.find((i) => i.id === 'text-symbols')?.status, 'pass');
});

test('flags banned audio formats, URLs, borders, and non-square ratios', () => {
  const badCover = makeCover({
    textFree: false,
    coverText: 'SHAMONXE Dolby Atmos https://shamonxe.ru',
    metrics: {
      width: 1080,
      height: 1920,
      aspectRatio: 1080 / 1920,
      mimeType: 'image/png',
      fileSizeBytes: 200_000,
      colorSpace: 'RGB',
      borderScore: 80,
      estimatedBorderPercent: 4.5,
      sharpnessScore: 10,
      palette: ['#000000'],
      avgLuminance: 20,
    },
  });
  const report = evaluateCoverModeration(badCover, baseMetadata);
  assert.equal(report.items.find((i) => i.id === 'tech-ratio')?.status, 'fail');
  assert.equal(report.items.find((i) => i.id === 'tech-size')?.status, 'warn');
  assert.equal(report.items.find((i) => i.id === 'quality-frame')?.status, 'fail');
  assert.equal(report.items.find((i) => i.id === 'quality-sharpness')?.status, 'fail');
  assert.equal(report.items.find((i) => i.id === 'text-extra')?.status, 'fail');
});

test('sanitizeCoverText normalizes real-world messy draft cleanly', () => {
  const meta: ReleaseMetadata = {
    mainArtists: 'SHAMONXE',
    featuredArtists: 'KIRA',
    featPrefix: 'feat.',
    releaseTitle: 'Ночной сигнал',
  };
  const { sanitized, changes } = sanitizeCoverText(
    'S H A M O N X E x KIRA - «Ночной сигнал» (new single)',
    meta
  );
  assert.equal(sanitized, 'SHAMONXE feat. KIRA\nНочной сигнал');
  assert.ok(changes.length >= 3);
});

test('buildCompliantCoverLines formats main + feat artist line without forbidden symbols', () => {
  const result = buildCompliantCoverLines({
    mainArtists: 'SHAMONXE & VERA',
    featuredArtists: 'KIRA',
    featPrefix: 'ft',
    releaseTitle: '«Север»',
  });
  assert.equal(result.artistLine, 'SHAMONXE, VERA ft KIRA');
  assert.equal(result.titleLine, 'Север');
  assert.ok(result.warnings.length >= 2);
});

test('rankCovers orders compliant 3000px cover above failing spaced-text cover', () => {
  const clean = makeCover({ id: 'clean', name: 'clean.jpg', textFree: true });
  const broken = makeCover({
    id: 'broken',
    name: 'broken.jpg',
    textFree: false,
    coverText: 'S H A M O N X E & KIRA',
    metrics: {
      width: 900,
      height: 1200,
      aspectRatio: 0.75,
      mimeType: 'image/png',
      fileSizeBytes: 100_000,
      colorSpace: 'RGB',
      borderScore: 75,
      estimatedBorderPercent: 5,
      sharpnessScore: 14,
      palette: ['#222222'],
      avgLuminance: 40,
    },
  });
  const ranked = rankCovers([broken, clean], baseMetadata);
  assert.equal(ranked[0].coverId, 'clean');
  assert.ok(ranked[0].totalScore > ranked[1].totalScore);
});

test('parsePromptToRecipe maps Russian prompts deterministically and buildExternalPrompts strips rules violations', () => {
  const eclipse = parsePromptToRecipe('Красное солнечное затмение в дыму, зерно пленки');
  assert.equal(eclipse.style, 'eclipse');
  assert.equal(eclipse.grain, 48);
  assert.equal(eclipse.motif, 'moon');
  assert.equal(eclipse.palette[2], '#C8281E');

  const chrome = parsePromptToRecipe('Жидкий хром и стекло, техно');
  assert.equal(chrome.style, 'chrome');

  const mountains = parsePromptToRecipe('Фиолетовые снежные горы ночью', null, 1, {
    baseImageId: 'seed-monolith',
  });
  assert.equal(mountains.motif, 'mountains');
  assert.equal(mountains.palette[2], '#7C3AED');
  assert.equal(mountains.baseImageId, null, 'New prompt generation must clear sticky starter photo by default');

  const preserved = parsePromptToRecipe('Ночной город', null, 2, { baseImageId: 'seed-monolith' }, true);
  assert.equal(preserved.motif, 'city');
  assert.equal(preserved.baseImageId, 'seed-monolith');

  const prompts = buildExternalPrompts('Ночной маяк в тумане', baseMetadata, false);
  assert.ok(prompts.ru.includes('1:1'));
  assert.ok(prompts.en.includes('no borders'));
});
