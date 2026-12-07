import { test } from 'vitest';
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
import { sanitizeSvgMarkup, svgToDataUrl } from '../../shared/svgSanitizer';
import {
  MAX_SINGLE_IMAGE_BASE64_CHARS,
  analyzeCoverBodySchema,
  compareCoversBodySchema,
  generateImageBodySchema,
  hybridRecipeBodySchema,
  upscaleBodySchema,
} from '../../shared/schemas';
import { DISTRIBUTOR_PROFILES, getDistributorProfile } from '../../shared/rulesProfiles';
import { applyUnsharpMaskPixels, computeUpscaleSteps } from './upscaleEngine';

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

// ---- Stage 1: SVG sanitizer & Zod schemas ----

test('sanitizeSvgMarkup strips scripts, nested tags, foreignObject, image, text, events, and external URLs', () => {
  const dirty = `<?xml version="1.0"?>
    <svg viewBox="0 0 1000 1000" onload="alert(1)">
      <defs>
        <linearGradient id="g1"><stop offset="0%" stop-color="#111"/></linearGradient>
      </defs>
      <script>alert('xss')</script>
      <scr<script>ipt>alert('nested')</scr</script>ipt>
      <foreignObject width="100" height="100"><div>hi</div></foreignObject>
      <image href="https://evil.example/a.png" width="100" height="100"/>
      <text x="10" y="20">NO TEXT</text>
      <use xlink:href="https://evil.example/sprite.svg#x"/>
      <circle cx="500" cy="500" r="200" fill="url(#g1)" onclick="steal()" />
      <rect x="0" y="0" width="10" height="10" fill="url(https://evil.example/bg)" />
      <path d="M0 0 L10 10" stroke="#fff" href="javascript:alert(2)" />
    </svg>`;

  const clean = sanitizeSvgMarkup(dirty);
  assert.ok(clean, 'Valid SVG geometry should survive sanitization');
  assert.ok(!/<script/i.test(clean!));
  assert.ok(!/<foreignObject/i.test(clean!));
  assert.ok(!/<image/i.test(clean!));
  assert.ok(!/<text/i.test(clean!));
  assert.ok(!/onload=/i.test(clean!));
  assert.ok(!/onclick=/i.test(clean!));
  assert.ok(!/javascript:/i.test(clean!));
  assert.ok(!/https:\/\/evil\.example/i.test(clean!));
  assert.ok(clean!.includes('url(#g1)'), 'Internal #gradient fragment should be preserved');
  assert.ok(clean!.includes('<circle'), 'Clean circle element should be preserved');
  assert.ok(clean!.includes('<path'), 'Clean path element should be preserved');

  const dataUrl = svgToDataUrl(dirty);
  assert.ok(dataUrl?.startsWith('data:image/svg+xml;charset=utf-8,'));
  assert.equal(sanitizeSvgMarkup('<div>not svg</div>'), null);
});

test('Zod schemas enforce required fields, image count caps, MIME allowlist, and size limits', () => {
  const validB64 = 'A'.repeat(64);

  assert.equal(generateImageBodySchema.safeParse({ prompt: '   ' }).success, false);
  assert.equal(generateImageBodySchema.safeParse({ prompt: 'Ночной маяк' }).success, true);

  // Bad MIME rejected
  assert.equal(
    analyzeCoverBodySchema.safeParse({ imageBase64: validB64, mimeType: 'image/svg+xml' }).success,
    false
  );
  // Valid image/jpg normalized to image/jpeg
  const okAnalyze = analyzeCoverBodySchema.safeParse({
    imageBase64: validB64,
    mimeType: 'image/jpg',
  });
  assert.equal(okAnalyze.success, true);
  if (okAnalyze.success) assert.equal(okAnalyze.data.mimeType, 'image/jpeg');

  // Oversized base64 rejected
  assert.equal(
    analyzeCoverBodySchema.safeParse({
      imageBase64: 'A'.repeat(MAX_SINGLE_IMAGE_BASE64_CHARS + 1),
      mimeType: 'image/jpeg',
    }).success,
    false
  );

  // Hybrid enforces 2..3 images
  const imgItem = { id: '1', name: 'a.jpg', base64: validB64, mimeType: 'image/jpeg' };
  assert.equal(hybridRecipeBodySchema.safeParse({ images: [imgItem] }).success, false);
  assert.equal(
    hybridRecipeBodySchema.safeParse({ images: [imgItem, imgItem, imgItem] }).success,
    true
  );
  assert.equal(
    hybridRecipeBodySchema.safeParse({ images: [imgItem, imgItem, imgItem, imgItem] }).success,
    false
  );

  // Compare enforces 2..6 covers
  const seven = Array.from({ length: 7 }, (_, i) => ({
    id: `c-${i}`,
    name: `c${i}.jpg`,
    base64: validB64,
    mimeType: 'image/jpeg',
  }));
  assert.equal(compareCoversBodySchema.safeParse({ covers: seven }).success, false);
  assert.equal(compareCoversBodySchema.safeParse({ covers: seven.slice(0, 6) }).success, true);

  // Upscale bounds
  assert.equal(
    upscaleBodySchema.safeParse({ imageBase64: validB64, mimeType: 'image/jpeg', targetSize: 3000 })
      .success,
    true
  );
  assert.equal(
    upscaleBodySchema.safeParse({ imageBase64: validB64, mimeType: 'image/jpeg', targetSize: 99999 })
      .success,
    false
  );
});

// ---- Stage 2: Deterministic rule profiles, alpha, QR, letter-spacing, string-only text ----

test('distributor rules.json profiles load and apply stricter thresholds for Apple Music', () => {
  assert.ok(DISTRIBUTOR_PROFILES.length >= 4);
  const std = getDistributorProfile('standard');
  const apple = getDistributorProfile('apple-music');
  assert.ok(apple.quality.borderScoreFail <= std.quality.borderScoreFail);

  // Cover with borderScore between apple fail and standard warn/fail
  const borderline = makeCover({
    metrics: {
      width: 3000,
      height: 3000,
      aspectRatio: 1,
      mimeType: 'image/jpeg',
      fileSizeBytes: 500_000,
      colorSpace: 'RGB',
      hasAlpha: false,
      alphaPercent: 0,
      borderScore: apple.quality.borderScoreFail,
      estimatedBorderPercent: 2.2,
      borderSides: ['top', 'bottom', 'left', 'right'],
      laplacianVariance: 320,
      sharpnessScore: 55,
      qrDetected: false,
      qrDataPreview: null,
      palette: ['#111111'],
      avgLuminance: 60,
    },
  });
  const appleReport = evaluateCoverModeration(borderline, {
    ...baseMetadata,
    profileId: 'apple-music',
  });
  assert.equal(appleReport.profileId, 'apple-music');
  assert.equal(appleReport.items.find((i) => i.id === 'quality-frame')?.status, 'fail');
});

test('detects alpha channel, local jsQR detection, thin Unicode spaces, letterSpacingPx > 0, and keeps text checks strictly string-only', () => {
  // Thin Unicode space (U+2009) & NBSP (U+00A0) mismatch
  const thinMismatch = detectSpacedTokenMismatch('S\u2009H\u2009A\u2009M\u2009O\u2009N\u2009X\u2009E', 'SHAMONXE');
  assert.ok(thinMismatch, 'Should detect Unicode thin-space razryadka');

  // Alpha channel & local QR fail deterministically without AI
  const dirtyAsset = makeCover({
    textFree: false,
    coverText: 'SHAMONXE\nНочной сигнал',
    letterSpacingPx: 2,
    metrics: {
      width: 3000,
      height: 3000,
      aspectRatio: 1,
      mimeType: 'image/png',
      fileSizeBytes: 500_000,
      colorSpace: 'RGB',
      hasAlpha: true,
      alphaPercent: 12.4,
      borderScore: 5,
      estimatedBorderPercent: 0,
      borderSides: [],
      laplacianVariance: 410,
      sharpnessScore: 62,
      qrDetected: true,
      qrDataPreview: 'https://example.com',
      palette: ['#111111'],
      avgLuminance: 60,
    },
  });
  const dirtyReport = evaluateCoverModeration(dirtyAsset, baseMetadata);
  assert.equal(dirtyReport.items.find((i) => i.id === 'tech-color')?.status, 'fail');
  assert.equal(dirtyReport.items.find((i) => i.id === 'restrict-qr')?.status, 'fail');
  assert.equal(dirtyReport.items.find((i) => i.id === 'text-spacing')?.status, 'fail');

  // OCR detectedTextExact in aiAudit MUST NOT drive string-based text rule checks when coverText is empty/textFree
  const ocrOnly = makeCover({
    textFree: true,
    coverText: '',
    aiAudit: {
      checkedAt: Date.now(),
      detectedTextExact: 'S H A M O N X E & KIRA',
      hasTextOnCover: true,
      hasBorderOrFrame: false,
      hasBlurOrArtifacts: false,
      hasLogosOrBrands: false,
      hasLinksOrQr: false,
      hasAudioFormatTags: false,
      hasMovieOrCartoon: false,
      hasProhibitedContent: false,
      isStylizedIntentional: false,
      verdict: 'pass',
      summary: 'ok',
      artisticNote: '',
      recommendations: [],
      findings: [],
    },
  });
  const ocrReport = evaluateCoverModeration(ocrOnly, baseMetadata);
  assert.equal(ocrReport.spacedMismatch, null);
  assert.equal(ocrReport.failCount, 0);

  const ocrWithCleanText = makeCover({
    textFree: false,
    coverText: 'SHAMONXE\nНочной сигнал',
    aiAudit: ocrOnly.aiAudit,
  });
  const ocrCleanReport = evaluateCoverModeration(ocrWithCleanText, baseMetadata);
  assert.equal(ocrCleanReport.spacedMismatch, null);
  assert.equal(ocrCleanReport.items.find((i) => i.id === 'text-spacing')?.status, 'pass');
  assert.equal(ocrCleanReport.items.find((i) => i.id === 'text-symbols')?.status, 'pass');
});

// ---- Stage 3: Multi-step upscale & Unsharp Mask ----

test('computeUpscaleSteps produces progressive <= 1.6x steps ending at targetSize', () => {
  const steps = computeUpscaleSteps(768, 3000, 1.58);
  assert.ok(steps.length >= 3, `Expected >= 3 progressive steps, got ${steps.join(',')}`);
  assert.equal(steps[steps.length - 1], 3000);
  let prev = 768;
  for (const s of steps) {
    assert.ok(s > prev, 'Steps must strictly increase');
    assert.ok(s / prev <= 1.6, `Step ratio ${s / prev} exceeds 1.6`);
    prev = s;
  }
  assert.deepEqual(computeUpscaleSteps(3000, 3000), [3000]);
  assert.deepEqual(computeUpscaleSteps(4000, 3000), [3000]);
});

test('applyUnsharpMaskPixels sharpens step edge, preserves flat area under threshold, and forces opaque alpha', () => {
  const w = 16;
  const h = 16;
  const edge = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = x < 8 ? 60 : 180;
      edge[i] = v;
      edge[i + 1] = v;
      edge[i + 2] = v;
      edge[i + 3] = 128; // semi-transparent input
    }
  }
  applyUnsharpMaskPixels(edge, w, h, { amount: 0.7, radius: 1, threshold: 4 });
  const leftEdge = edge[(8 * w + 7) * 4];
  const rightEdge = edge[(8 * w + 8) * 4];
  const farFlat = edge[(8 * w + 1) * 4];
  assert.ok(leftEdge < 60, `Expected darker left edge (<60), got ${leftEdge}`);
  assert.ok(rightEdge > 180, `Expected brighter right edge (>180), got ${rightEdge}`);
  assert.equal(farFlat, 60, 'Flat region must remain untouched');
  for (let p = 3; p < edge.length; p += 4) {
    assert.equal(edge[p], 255, 'Every pixel alpha must be forced to 255 (opaque RGB)');
  }
});

