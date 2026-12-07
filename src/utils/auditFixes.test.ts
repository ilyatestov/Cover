import { describe, expect, it } from 'vitest';
import type { CoverAsset, ReleaseMetadata, TechnicalMetrics } from '../types/cover';
import {
  decodeDataUrlHeaderBytes,
  inspectImageColorProfile,
} from './colorProfileInspector';
import { evaluateCoverModeration, resolveCoverTextStatus } from './coverRules';
import { formatModerationReportText } from './releasePackExport';
import { parseLibraryBackup } from './storage';
import { sanitizeSvgMarkup } from '../../shared/svgSanitizer';
import {
  isPrivateOrLocalHostname,
  parseOptionalExternalUrl,
} from '../../server/config';
import { detectVerifiedRasterMime } from '../../server/services/tmpImageStore';

function asciiBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i);
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function makeJpegSegment(marker: number, payload: Uint8Array): Uint8Array {
  const len = payload.length + 2;
  const header = new Uint8Array([0xff, marker, (len >> 8) & 0xff, len & 0xff]);
  return concatBytes(header, payload);
}

function makeSof0(components: number): Uint8Array {
  // precision(1), height(2), width(2), components(1), plus 3 bytes per component (id, sampling, qtable)
  const payload = new Uint8Array(6 + components * 3);
  payload.set([8, 0, 64, 0, 64, components], 0);
  for (let i = 0; i < components; i++) {
    payload[6 + i * 3] = i + 1;
    payload[6 + i * 3 + 1] = 0x11;
    payload[6 + i * 3 + 2] = 0;
  }
  return makeJpegSegment(0xc0, payload);
}

function makeIccPayload(sig: string, descText: string, utf16 = false): Uint8Array {
  const header = new Uint8Array(128);
  const sigBytes = asciiBytes(sig.padEnd(4, ' ').slice(0, 4));
  header.set(sigBytes, 16);
  let desc: Uint8Array;
  if (utf16) {
    desc = new Uint8Array(descText.length * 2);
    for (let i = 0; i < descText.length; i++) {
      desc[i * 2] = 0;
      desc[i * 2 + 1] = descText.charCodeAt(i);
    }
  } else {
    desc = asciiBytes(descText);
  }
  return concatBytes(header, desc);
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const len = data.length;
  const header = new Uint8Array([
    (len >>> 24) & 0xff,
    (len >>> 16) & 0xff,
    (len >>> 8) & 0xff,
    len & 0xff,
  ]);
  const crc = new Uint8Array(4);
  return concatBytes(header, asciiBytes(type), data, crc);
}

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeBaseMetrics(overrides: Partial<TechnicalMetrics> = {}): TechnicalMetrics {
  return {
    width: 3000,
    height: 3000,
    aspectRatio: 1,
    mimeType: 'image/jpeg',
    fileSizeBytes: 1_200_000,
    colorSpace: 'RGB',
    colorProfileName: 'sRGB (подтверждён)',
    colorSpaceVerified: true,
    isWideGamut: false,
    hasAlpha: false,
    alphaPercent: 0,
    borderScore: 5,
    estimatedBorderPercent: 0,
    borderSides: [],
    laplacianVariance: 420,
    sharpnessScore: 76,
    qrDetected: false,
    qrDataPreview: null,
    palette: ['#11151C', '#E6ECF2'],
    avgLuminance: 60,
    ...overrides,
  };
}

function makeBaseCover(overrides: Partial<CoverAsset> = {}): CoverAsset {
  return {
    id: 'cov-1',
    name: 'test_cover.jpg',
    src: '/seed/cover.jpg',
    source: 'upload',
    createdAt: 1700000000000,
    mimeType: 'image/jpeg',
    fileSizeBytes: 1_200_000,
    coverText: '',
    textFree: false,
    textStatus: 'no-text',
    metrics: makeBaseMetrics(),
    attestation: {
      ownsRights: true,
      noPlagiarism: true,
      personConsent: true,
    },
    aiAudit: null,
    ...overrides,
  };
}

const SAMPLE_META: ReleaseMetadata = {
  mainArtists: 'SHAMONXE',
  featuredArtists: '',
  featPrefix: 'feat.',
  releaseTitle: 'NIGHT SIGNAL',
  profileId: 'standard',
};

describe('Binary color profile inspector', () => {
  it('detects 4-channel CMYK JPEG and Adobe YCCK APP14 JPEG', () => {
    const cmykJpg = concatBytes(new Uint8Array([0xff, 0xd8]), makeSof0(4), new Uint8Array([0xff, 0xd9]));
    const res1 = inspectImageColorProfile(cmykJpg);
    expect(res1.colorSpace).toBe('CMYK');
    expect(res1.verified).toBe(true);

    const adobePayload = concatBytes(asciiBytes('Adobe\0'), new Uint8Array([0, 100, 0, 0, 0, 2]));
    const ycckJpg = concatBytes(
      new Uint8Array([0xff, 0xd8]),
      makeJpegSegment(0xee, adobePayload),
      makeSof0(4),
      new Uint8Array([0xff, 0xd9])
    );
    const res2 = inspectImageColorProfile(ycckJpg);
    expect(res2.colorSpace).toBe('CMYK');
    expect(res2.profileName).toContain('YCCK');
  });

  it('detects embedded Display P3 (UTF-16BE mluc) and Adobe RGB ICC in JPEG', () => {
    const iccPrefix = concatBytes(asciiBytes('ICC_PROFILE'), new Uint8Array([0, 1, 1]));
    const p3Jpg = concatBytes(
      new Uint8Array([0xff, 0xd8]),
      makeJpegSegment(0xe2, concatBytes(iccPrefix, makeIccPayload('RGB ', 'Display P3', true))),
      makeSof0(3),
      new Uint8Array([0xff, 0xd9])
    );
    const resP3 = inspectImageColorProfile(p3Jpg);
    expect(resP3.colorSpace).toBe('RGB');
    expect(resP3.isWideGamut).toBe(true);
    expect(resP3.profileName).toContain('Display P3');

    const adobeRgbJpg = concatBytes(
      new Uint8Array([0xff, 0xd8]),
      makeJpegSegment(0xe2, concatBytes(iccPrefix, makeIccPayload('RGB ', 'Adobe RGB (1998)'))),
      makeSof0(3),
      new Uint8Array([0xff, 0xd9])
    );
    const resAdobe = inspectImageColorProfile(adobeRgbJpg);
    expect(resAdobe.isWideGamut).toBe(true);
    expect(resAdobe.profileName).toContain('Adobe RGB');
  });

  it('detects untagged 3-ch RGB and 1-ch Grayscale JPEGs', () => {
    const rgbJpg = concatBytes(new Uint8Array([0xff, 0xd8]), makeSof0(3), new Uint8Array([0xff, 0xd9]));
    const r = inspectImageColorProfile(rgbJpg);
    expect(r.colorSpace).toBe('RGB');
    expect(r.isWideGamut).toBe(false);
    expect(r.verified).toBe(true);

    const grayJpg = concatBytes(new Uint8Array([0xff, 0xd8]), makeSof0(1), new Uint8Array([0xff, 0xd9]));
    const g = inspectImageColorProfile(grayJpg);
    expect(g.colorSpace).toBe('Неизвестно');
    expect(g.profileName).toContain('Grayscale');
  });

  it('detects PNG sRGB, Grayscale, and cICP Display P3 chunks', () => {
    const ihdrRgb = new Uint8Array([0, 0, 0, 16, 0, 0, 0, 16, 8, 2, 0, 0, 0]);
    const pngSrgb = concatBytes(
      PNG_SIG,
      makePngChunk('IHDR', ihdrRgb),
      makePngChunk('sRGB', new Uint8Array([0])),
      makePngChunk('IEND', new Uint8Array(0))
    );
    const s = inspectImageColorProfile(pngSrgb);
    expect(s.colorSpace).toBe('RGB');
    expect(s.profileName).toContain('sRGB');
    expect(s.isWideGamut).toBe(false);

    const ihdrGray = new Uint8Array([0, 0, 0, 16, 0, 0, 0, 16, 8, 0, 0, 0]);
    const pngGray = concatBytes(PNG_SIG, makePngChunk('IHDR', ihdrGray), makePngChunk('IEND', new Uint8Array(0)));
    expect(inspectImageColorProfile(pngGray).colorSpace).toBe('Неизвестно');

    const pngCicp = concatBytes(
      PNG_SIG,
      makePngChunk('IHDR', ihdrRgb),
      makePngChunk('cICP', new Uint8Array([12, 13, 0, 1])),
      makePngChunk('IEND', new Uint8Array(0))
    );
    const p3 = inspectImageColorProfile(pngCicp);
    expect(p3.isWideGamut).toBe(true);
    expect(p3.profileName).toContain('Display P3');
  });

  it('detects WEBP ICCP chunk and decodes data URL header bytes', () => {
    const icc = makeIccPayload('RGB ', 'Adobe RGB');
    const iccSize = new Uint8Array([
      icc.length & 0xff,
      (icc.length >> 8) & 0xff,
      (icc.length >> 16) & 0xff,
      (icc.length >>> 24) & 0xff,
    ]);
    const pad = icc.length & 1 ? new Uint8Array([0]) : new Uint8Array(0);
    const webp = concatBytes(
      asciiBytes('RIFF'),
      new Uint8Array([0, 0, 0, 0]),
      asciiBytes('WEBP'),
      asciiBytes('ICCP'),
      iccSize,
      icc,
      pad
    );
    const res = inspectImageColorProfile(webp);
    expect(res.colorSpace).toBe('RGB');
    expect(res.isWideGamut).toBe(true);

    const b64 = Buffer.from(webp).toString('base64');
    const sliced = decodeDataUrlHeaderBytes(`data:image/webp;base64,${b64}`, 512);
    expect(sliced).not.toBeNull();
    expect(inspectImageColorProfile(sliced!).isWideGamut).toBe(true);
  });
});

describe('Tri-state text status, honest upscale, legal attestation, and raw OCR', () => {
  it('warns on unknown textStatus and empty has-text instead of passing as text-free', () => {
    const unknownCover = makeBaseCover({ textStatus: 'unknown', textFree: false, coverText: '' });
    expect(resolveCoverTextStatus(unknownCover)).toBe('unknown');
    const repUnknown = evaluateCoverModeration(unknownCover, SAMPLE_META);
    const textItem = repUnknown.items.find((i) => i.id === 'text-match');
    expect(textItem?.status).toBe('warn');
    expect(textItem?.actual).toBe('Не проверено');

    const emptyHasText = makeBaseCover({ textStatus: 'has-text', textFree: false, coverText: '   ' });
    const repEmpty = evaluateCoverModeration(emptyHasText, SAMPLE_META);
    expect(repEmpty.items.find((i) => i.id === 'text-match')?.status).toBe('warn');

    const legacyFree = makeBaseCover({ textStatus: undefined, textFree: true, coverText: '' });
    expect(resolveCoverTextStatus(legacyFree)).toBe('no-text');
    expect(
      evaluateCoverModeration(legacyFree, SAMPLE_META).items.find((i) => i.id === 'text-match')?.status
    ).toBe('pass');
  });

  it('never disguises heavy (>2x) local upscaling as a native 3000px master, but passes AI upscale', () => {
    const heavyLocal = makeBaseCover({
      sourceSize: 1024,
      upscaledFrom: {
        sourceWidth: 1024,
        sourceHeight: 1024,
        targetWidth: 3000,
        targetHeight: 3000,
        method: 'multi-step-unsharp',
        steps: 3,
        unsharpAmount: 0.52,
        grainAppliedAfter: false,
      },
      resolutionInfo: {
        nativeWidth: 1024,
        nativeHeight: 1024,
        workingWidth: 3000,
        workingHeight: 3000,
        isUpscaled: true,
        upscaleFactor: 2.93,
        upscaleMethod: 'multi-step-unsharp',
      },
    });
    const repLocal = evaluateCoverModeration(heavyLocal, SAMPLE_META);
    const sizeLocal = repLocal.items.find((i) => i.id === 'tech-size');
    expect(sizeLocal?.status).toBe('warn');
    expect(sizeLocal?.actual).toContain('2.9×');

    const extAi = makeBaseCover({
      sourceSize: 1024,
      resolutionInfo: {
        nativeWidth: 1024,
        nativeHeight: 1024,
        workingWidth: 3000,
        workingHeight: 3000,
        isUpscaled: true,
        upscaleFactor: 2.93,
        upscaleMethod: 'external-ai',
      },
    });
    expect(
      evaluateCoverModeration(extAi, SAMPLE_META).items.find((i) => i.id === 'tech-size')?.status
    ).toBe('pass');

    const geminiAi = makeBaseCover({
      sourceSize: 1024,
      resolutionInfo: {
        nativeWidth: 1024,
        nativeHeight: 1024,
        workingWidth: 3000,
        workingHeight: 3000,
        isUpscaled: true,
        upscaleFactor: 2.93,
        upscaleMethod: 'gemini-enhance',
      },
    });
    expect(
      evaluateCoverModeration(geminiAi, SAMPLE_META).items.find((i) => i.id === 'tech-size')?.status
    ).toBe('pass');
  });

  it('fails CMYK profiles, warns on Display P3 wide-gamut, and warns on unchecked attestation', () => {
    const cmykCover = makeBaseCover({
      metrics: makeBaseMetrics({ colorSpace: 'CMYK', colorProfileName: 'CMYK (4 канала)' }),
    });
    expect(
      evaluateCoverModeration(cmykCover, SAMPLE_META).items.find((i) => i.id === 'tech-color')?.status
    ).toBe('fail');

    const p3Cover = makeBaseCover({
      metrics: makeBaseMetrics({
        colorSpace: 'RGB',
        colorProfileName: 'Display P3 (ICC)',
        isWideGamut: true,
      }),
    });
    expect(
      evaluateCoverModeration(p3Cover, SAMPLE_META).items.find((i) => i.id === 'tech-color')?.status
    ).toBe('warn');

    const unattested = makeBaseCover({
      attestation: { ownsRights: false, noPlagiarism: false, personConsent: false },
    });
    expect(
      evaluateCoverModeration(unattested, SAMPLE_META).items.find((i) => i.id === 'legal-rights')?.status
    ).toBe('warn');
  });

  it('preserves raw un-trimmed OCR transcript verbatim in exported moderation report', () => {
    const rawOcr = '  S  H A M O N X E  \n  NIGHT SIGNAL ';
    const cover = makeBaseCover({ ocrRawText: rawOcr, textStatus: 'has-text', coverText: rawOcr });
    const rep = evaluateCoverModeration(cover, SAMPLE_META);
    const txt = formatModerationReportText(cover, SAMPLE_META, rep);
    expect(txt).toContain(`«${rawOcr}»`);
  });
});

describe('Security hardening: SSRF, magic bytes, SVG cycle guard, backup import', () => {
  it('blocks private, loopback, link-local, metadata, IPv6, and credentialed URLs', () => {
    const blockedHosts = [
      'localhost',
      '127.0.0.1',
      '0.0.0.0',
      '169.254.169.254',
      '10.0.0.5',
      '172.16.0.1',
      '192.168.1.10',
      '100.64.0.1',
      '[::1]',
      'fe80::1',
      'fc00::1',
      'fd12:3456::1',
      '::ffff:127.0.0.1',
      'metadata.google.internal',
      'printer.local',
    ];
    for (const h of blockedHosts) {
      expect(isPrivateOrLocalHostname(h), h).toBe(true);
    }

    expect(parseOptionalExternalUrl('http://169.254.169.254/latest/meta-data/')).toBeNull();
    expect(parseOptionalExternalUrl('http://127.0.0.1:8080/upscale')).toBeNull();
    expect(parseOptionalExternalUrl('http://[::1]:8080/upscale')).toBeNull();
    expect(parseOptionalExternalUrl('http://metadata.google.internal/computeMetadata')).toBeNull();
    expect(parseOptionalExternalUrl('https://user:secret@upscaler.example.com/run')).toBeNull();
    expect(parseOptionalExternalUrl('file:///etc/passwd')).toBeNull();
    expect(parseOptionalExternalUrl('https://upscaler.example.com/v1/upscale')).toBe(
      'https://upscaler.example.com/v1/upscale'
    );
  });

  it('rejects SVG XML payloads disguised as images via binary magic bytes', () => {
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(detectVerifiedRasterMime(svgBuf)).toBeNull();

    const htmlBuf = Buffer.from('<!doctype html><html><body>not an image</body></html>');
    expect(detectVerifiedRasterMime(htmlBuf)).toBeNull();

    const validJpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(32)]);
    expect(detectVerifiedRasterMime(validJpg)).toBe('image/jpeg');
  });

  it('strips self-referential <use> cycle loops from SVG markup', () => {
    const cyclic =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
      '<circle cx="50" cy="50" r="30" fill="#1D4ED8"/>' +
      '<use id="loop" href="#loop"/>' +
      '</svg>';
    const cleaned = sanitizeSvgMarkup(cyclic);
    expect(cleaned).not.toBeNull();
    expect(cleaned!).toContain('<circle');
    expect(cleaned!).not.toContain('<use');
  });

  it('sanitizes recipe SVG overlays, defaults missing textStatus to unknown, and drops SVG data URLs on backup import', () => {
    const backup = JSON.stringify({
      version: 1,
      covers: [
        {
          id: 'bad-svg-src',
          name: 'evil.svg',
          src: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        },
        {
          id: 'good-1',
          name: 'track.jpg',
          src: '/seed/cover.jpg',
          recipe: {
            style: 'atmosphere',
            seed: 42,
            svgOverlay:
              '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><script>alert(1)</script><rect x="0" y="0" width="50" height="50" fill="#fff"/></svg>',
          },
        },
      ],
    });
    const parsed = parseLibraryBackup(backup);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.covers).toHaveLength(1);
    expect(parsed.covers[0].id).toBe('good-1');
    expect(parsed.covers[0].textStatus).toBe('unknown');
    expect(parsed.covers[0].textFree).toBe(false);
    expect(parsed.covers[0].recipe?.svgOverlay).not.toContain('<script');
    expect(parsed.covers[0].recipe?.svgOverlay).toContain('<rect');
  });
});
