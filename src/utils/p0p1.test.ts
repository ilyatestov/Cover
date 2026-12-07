import assert from 'node:assert/strict';
import { test } from 'vitest';
import { sanitizeSvgMarkup } from '../../shared/svgSanitizer';
import {
  parseLibraryBackup,
  serializeLibraryBackup,
} from './storage';
import {
  generateTournamentPairs,
  tallyTournamentResults,
} from './tournament';
import {
  detectVerifiedRasterMime,
  getTmpImage,
  saveTmpImageBase64,
} from '../../server/services/tmpImageStore';
import type { CoverAsset, ReleaseMetadata } from '../types/cover';

const TEST_METADATA: ReleaseMetadata = {
  mainArtists: 'SHAMONXE',
  featuredArtists: '',
  featPrefix: 'feat.',
  releaseTitle: 'НОЧНОЙ ЭФИР',
  profileId: 'standard',
};

// --- SVG Sanitizer ---

test('sanitizeSvgMarkup removes scripts, nested script obfuscation, event handlers, style, and dangerous tags', () => {
  const malicious = `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)" style="background:url(https://evil.example/a.png)">
      <defs>
        <linearGradient id="g1" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#112233" />
          <stop offset="100%" stop-color="#445566" />
        </linearGradient>
      </defs>
      <script>alert('xss')</script>
      <scr<script>ipt>alert('nested')</scr</script>ipt>
      <foreignObject width="100" height="100"><div xmlns="http://www.w3.org/1999/xhtml">bad</div></foreignObject>
      <image href="https://evil.example/tracker.png" width="10" height="10" />
      <text x="10" y="20">no text allowed</text>
      <path d="M 0 0 L 100 100" fill="url(#g1)" onclick="alert(2)" />
      <circle cx="50" cy="50" r="25" fill="url(https://evil.example/x.svg#p)" />
      <a href="javascript:alert(3)"><rect x="0" y="0" width="10" height="10" /></a>
      <use href="&#106;avascript:alert(4)" />
    </svg>
  `;

  const clean = sanitizeSvgMarkup(malicious);
  assert.ok(clean !== null, 'returns sanitized svg string');
  assert.ok(clean.includes('<svg'), 'preserves root <svg>');
  assert.ok(clean.includes('<linearGradient'), 'preserves safe linearGradient');
  assert.ok(clean.includes('fill="url(#g1)"'), 'preserves internal fragment url(#id)');
  assert.ok(!/script/i.test(clean), 'strips script tags');
  assert.ok(!/onload|onclick/i.test(clean), 'strips inline event handlers');
  assert.ok(!/foreignObject/i.test(clean), 'strips foreignObject subtree');
  assert.ok(!/<image\b/i.test(clean), 'strips image tag');
  assert.ok(!/<text\b/i.test(clean), 'strips text tag');
  assert.ok(!/evil\.example/i.test(clean), 'strips external URLs');
  assert.ok(!/javascript:/i.test(clean), 'strips javascript: URIs');
  assert.ok(!/\bstyle=/i.test(clean), 'strips inline style attribute');
});

test('sanitizeSvgMarkup returns null when no svg element is present', () => {
  assert.equal(sanitizeSvgMarkup('<div>not svg</div>'), null);
  assert.equal(sanitizeSvgMarkup(''), null);
});

// --- Library JSON Backup ---

test('serializeLibraryBackup and parseLibraryBackup round-trip safe covers and reject unsafe srcs', () => {
  const sampleCover: CoverAsset = {
    id: 'cov-1',
    name: 'Midnight Vinyl',
    src: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/',
    source: 'generated',
    createdAt: 1700000000000,
    mimeType: 'image/jpeg',
    fileSizeBytes: 1234,
    coverText: '',
    textFree: true,
    letterSpacingPx: 0,
    metrics: null,
    attestation: { ownsRights: true, noPlagiarism: true, personConsent: true },
    aiAudit: null,
    parentIds: ['parent-a'],
    seed: 4242,
  };

  const demoCover: CoverAsset = {
    ...sampleCover,
    id: 'cov-2',
    name: 'Demo Art',
    src: '/demo-cover.jpg',
    source: 'seed',
  };

  const json = serializeLibraryBackup([sampleCover, demoCover], TEST_METADATA, 'cov-1');
  const parsed = parseLibraryBackup(json);
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.covers.length, 2);
    assert.equal(parsed.winnerId, 'cov-1');
    assert.deepEqual(parsed.covers[0].parentIds, ['parent-a']);
    assert.equal(parsed.covers[0].seed, 4242);
  }

  const unsafeBackup = JSON.stringify({
    version: 1,
    covers: [
      { id: 'bad-1', name: 'XSS', src: 'javascript:alert(1)' },
      { id: 'bad-2', name: 'HTML', src: 'data:text/html;base64,PHNjcmlwdD4=' },
      { id: 'bad-3', name: 'SVG', src: 'data:image/svg+xml;base64,PHN2Zz4=' },
      { id: 'bad-4', name: 'Remote', src: 'https://evil.example/cover.jpg' },
    ],
  });
  const rejected = parseLibraryBackup(unsafeBackup);
  assert.equal(rejected.ok, false);

  const malformed = parseLibraryBackup('{not valid json');
  assert.equal(malformed.ok, false);
});

// --- Blind Tournament ---

test('generateTournamentPairs builds exact unique pairwise matchups deterministically', () => {
  const ids = ['a', 'b', 'c', 'd'];
  const pairs1 = generateTournamentPairs(ids, 99);
  const pairs2 = generateTournamentPairs(ids, 99);

  assert.equal(pairs1.length, 6); // C(4, 2) = 6
  assert.deepEqual(pairs1, pairs2);

  const seen = new Set<string>();
  for (const p of pairs1) {
    assert.notEqual(p.leftId, p.rightId, 'no self-pairs');
    const key = [p.leftId, p.rightId].sort().join('|');
    assert.ok(!seen.has(key), 'distinct pairs only');
    seen.add(key);
  }

  // Cap at 15 matches even for >6 candidates
  const many = generateTournamentPairs(['1', '2', '3', '4', '5', '6', '7'], 12);
  assert.equal(many.length, 15);
});

test('tallyTournamentResults ranks by wins, winRate, and head-to-head tiebreak', () => {
  const standings = tallyTournamentResults(
    ['a', 'b', 'c', 'd'],
    [
      // 'a' and 'b' both get 2 wins, 1 loss; 'b' beat 'a' head-to-head
      { leftId: 'a', rightId: 'b', winnerId: 'b' },
      { leftId: 'a', rightId: 'c', winnerId: 'a' },
      { leftId: 'a', rightId: 'd', winnerId: 'a' },
      { leftId: 'b', rightId: 'c', winnerId: 'b' },
      { leftId: 'b', rightId: 'd', winnerId: 'd' },
      { leftId: 'c', rightId: 'd', winnerId: 'c' },
    ]
  );

  assert.equal(standings[0].id, 'b');
  assert.equal(standings[0].wins, 2);
  assert.equal(standings[0].winRate, 67);
  assert.equal(standings[1].id, 'a');
  assert.equal(standings[1].wins, 2);
});

// --- Temporary Raster Image Store ---

// Valid minimal 1x1 transparent PNG (67 bytes)
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('tmpImageStore verifies binary magic bytes and serves stored images by valid token', () => {
  const fakeText = Buffer.from('this is plain text pretending to be an image file payload!').toString('base64');
  const rejected = saveTmpImageBase64(fakeText);
  assert.equal(rejected.ok, false);

  assert.equal(detectVerifiedRasterMime(Buffer.from('not a raster image payload')), null);

  const saved = saveTmpImageBase64(TINY_PNG_BASE64);
  assert.equal(saved.ok, true);
  if (saved.ok) {
    assert.equal(saved.mimeType, 'image/png');
    assert.match(saved.token, /^[a-f0-9]{32}$/);
    const fetched = getTmpImage(saved.token);
    assert.ok(fetched);
    assert.equal(fetched.mimeType, 'image/png');
    assert.ok(fetched.buffer.length >= 60);
  }

  assert.equal(getTmpImage('../etc/passwd'), null);
  assert.equal(getTmpImage('00000000000000000000000000000000'), null);
});
