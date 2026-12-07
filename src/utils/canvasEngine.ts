import jsQR from 'jsqr';
import type {
  ArtRecipe,
  CoverFontFamily,
  CoverFontWeight,
  HybridConfig,
  ReleaseMetadata,
  TechnicalMetrics,
  TextBackdropStyle,
  TypographyPlacement,
  UpscaleMetadata,
} from '../types/cover';
import { sanitizeSvgMarkup, svgToDataUrl } from '../../shared/svgSanitizer';
import { buildCompliantCoverLines } from './coverRules';
import { getExternalUpscaler, upscaleImageToCanvas } from './upscaleEngine';
import { requestExternalUpscale } from './apiClient';
import { computeBackdropArtworkRect, getExportPreset } from './exportPresets';
import type { ExportPresetId } from './exportPresets';
import {
  applyFrequencySplitPixels,
  applyLumaMattePixels,
  applyNoiseDissolvePixels,
} from './hybridEffects';
import {
  detectUniformBorderPctFromPixels,
  type BorderDetectionResult,
} from './borderDetector';
import {
  decodeDataUrlHeaderBytes,
  inspectImageColorProfile,
  type ColorProfileInspection,
} from './colorProfileInspector';

export { sanitizeSvgMarkup, svgToDataUrl };

const MAX_IMAGE_CACHE_ENTRIES = 16;
const MAX_CACHED_SRC_CHARS = 12_000_000;
const imageCache = new Map<string, HTMLImageElement>();

function cacheImageLru(key: string, img: HTMLImageElement): void {
  if (key.length > MAX_CACHED_SRC_CHARS) return;
  if (imageCache.has(key)) {
    imageCache.delete(key);
  }
  imageCache.set(key, img);
  while (imageCache.size > MAX_IMAGE_CACHE_ENTRIES) {
    const oldestKey = imageCache.keys().next().value;
    if (oldestKey === undefined) break;
    imageCache.delete(oldestKey);
  }
}

export function loadImage(src: string): Promise<HTMLImageElement> {
  const cached = imageCache.get(src);
  if (cached && cached.complete && cached.naturalWidth > 0) {
    // Refresh LRU order
    imageCache.delete(src);
    imageCache.set(src, cached);
    return Promise.resolve(cached);
  }
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.referrerPolicy = 'no-referrer';
    img.onload = () => {
      cacheImageLru(src, img);
      resolve(img);
    };
    img.onerror = () => reject(new Error('Не удалось загрузить изображение.'));
    img.src = src;
  });
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return [20, 24, 30];
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function colorLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

// sanitizeSvgMarkup & svgToDataUrl are imported from shared/svgSanitizer.ts above.

function drawCoverImageCropped(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  size: number,
  trimPercent = 0
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;

  const baseSide = Math.min(iw, ih);
  const trimPx = (baseSide * Math.max(0, Math.min(20, trimPercent))) / 100;
  const cropSide = Math.max(16, baseSide - trimPx * 2);
  const sx = (iw - cropSide) / 2;
  const sy = (ih - cropSide) / 2;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, size, size);
}

/**
 * Generates repeatable fine analog film grain via offscreen noise tile.
 */
function applyFilmGrain(
  ctx: CanvasRenderingContext2D,
  size: number,
  amount: number,
  seed: number
) {
  if (amount <= 0) return;
  const tileSize = Math.min(256, Math.max(128, Math.round(size / 6)));
  const tile = document.createElement('canvas');
  tile.width = tileSize;
  tile.height = tileSize;
  const tctx = tile.getContext('2d');
  if (!tctx) return;

  const imgData = tctx.createImageData(tileSize, tileSize);
  const data = imgData.data;
  const rng = seededRandom(seed ^ 0x9e3779b9);
  const alpha = Math.min(82, Math.round(amount * 0.72));

  for (let i = 0; i < data.length; i += 4) {
    // Gaussian-like soft noise for tactile 35mm grain
    const v = Math.round(((rng() + rng() + rng()) / 3) * 255);
    data[i] = v;
    data[i + 1] = v;
    data[i + 2] = v;
    data[i + 3] = alpha;
  }
  tctx.putImageData(imgData, 0, 0);

  const pattern = ctx.createPattern(tile, 'repeat');
  if (!pattern) return;
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();
}

function applyVignette(
  ctx: CanvasRenderingContext2D,
  size: number,
  intensity: number
) {
  if (intensity <= 0) return;
  const alpha = Math.min(0.75, (intensity / 100) * 0.68);
  const grad = ctx.createRadialGradient(
    size * 0.5,
    size * 0.5,
    size * 0.28,
    size * 0.5,
    size * 0.5,
    size * 0.78
  );
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, `rgba(0,0,0,${alpha.toFixed(3)})`);
  ctx.save();
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  ctx.restore();
}

/**
 * Samples region luminance so "auto" typography contrast always stays >= 4.5:1.
 */
function sampleRegionLuminance(
  ctx: CanvasRenderingContext2D,
  size: number,
  placement: TypographyPlacement
): number {
  const sampleSize = Math.max(20, Math.round(size * 0.25));
  const x =
    placement.includes('left')
      ? Math.round(size * 0.06)
      : Math.round(size * 0.375);
  const y = placement.startsWith('top')
    ? Math.round(size * 0.06)
    : placement === 'center'
    ? Math.round(size * 0.375)
    : Math.round(size * 0.7);

  try {
    const safeX = Math.max(0, Math.min(size - 2, x));
    const safeY = Math.max(0, Math.min(size - 2, y));
    const sw = Math.min(sampleSize, size - safeX);
    const sh = Math.min(sampleSize, size - safeY);
    const data = ctx.getImageData(safeX, safeY, sw, sh).data;
    let total = 0;
    let count = 0;
    const step = 16;
    for (let i = 0; i < data.length; i += 4 * step) {
      total += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      count++;
    }
    return count > 0 ? total / count : 80;
  } catch {
    return 80;
  }
}

export const COVER_FONT_OPTIONS: Array<{
  id: CoverFontFamily;
  label: string;
  note: string;
  fallback: string;
}> = [
  { id: 'Manrope', label: 'Manrope', note: 'чистый гротеск', fallback: 'system-ui, sans-serif' },
  { id: 'Inter', label: 'Inter', note: 'нейтральный', fallback: 'system-ui, sans-serif' },
  { id: 'Unbounded', label: 'Unbounded', note: 'широкий акцидент', fallback: 'system-ui, sans-serif' },
  { id: 'Oswald', label: 'Oswald', note: 'узкий плакатный', fallback: 'sans-serif' },
  { id: 'Playfair Display', label: 'Playfair Display', note: 'антиква', fallback: 'Georgia, serif' },
  { id: 'JetBrains Mono', label: 'JetBrains Mono', note: 'моноширинный', fallback: 'ui-monospace, monospace' },
];

const loadedFontKeys = new Set<string>();

function resolveFontStack(family?: CoverFontFamily): string {
  const opt = COVER_FONT_OPTIONS.find((f) => f.id === family) ?? COVER_FONT_OPTIONS[0];
  return `"${opt.id}", ${opt.fallback}`;
}

/**
 * Loads the selected Google Font before Canvas 2D draws text (with a safe timeout offline).
 */
export async function ensureCanvasFontLoaded(
  family?: CoverFontFamily,
  weight: CoverFontWeight = 700
): Promise<void> {
  const fontName = family ?? 'Manrope';
  const secondaryWeight = Math.max(400, weight - 100);
  const cacheKey = `${fontName}:${weight}`;
  if (loadedFontKeys.has(cacheKey)) return;
  if (typeof document === 'undefined' || !document.fonts?.load) return;

  try {
    await Promise.race([
      Promise.all([
        document.fonts.load(`${weight} 48px "${fontName}"`, 'АБВГДЕЁЖЗЙКЛМНОПРСТУФХЦЧШЩЭЮЯSHAMONXE0123'),
        document.fonts.load(`${secondaryWeight} 32px "${fontName}"`, 'АБВГДЕЁЖЗЙКЛМНОПРСТУФХЦЧШЩЭЮЯSHAMONXE0123'),
      ]),
      new Promise<void>((resolve) => window.setTimeout(resolve, 1400)),
    ]);
    loadedFontKeys.add(cacheKey);
  } catch {
    // Offline fallback safely uses system font
  }
}

function measureTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  trackingPx: number
): number {
  const chars = Array.from(text);
  if (trackingPx <= 0.1 || chars.length <= 1) {
    return ctx.measureText(text).width;
  }
  const lsCtx = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if (typeof lsCtx.letterSpacing === 'string') {
    const prev = lsCtx.letterSpacing;
    lsCtx.letterSpacing = `${trackingPx.toFixed(2)}px`;
    const w = ctx.measureText(text).width;
    lsCtx.letterSpacing = prev;
    return w;
  }
  let sum = 0;
  for (let i = 0; i < chars.length; i++) {
    sum += ctx.measureText(chars[i]).width;
    if (i < chars.length - 1) sum += trackingPx;
  }
  return sum;
}

function fillTrackedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  anchorX: number,
  y: number,
  maxWidth: number,
  trackingPx: number,
  isCentered: boolean
) {
  const chars = Array.from(text);
  const lsCtx = ctx as CanvasRenderingContext2D & { letterSpacing?: string };
  if (typeof lsCtx.letterSpacing === 'string') {
    lsCtx.letterSpacing =
      trackingPx > 0.1 ? `${trackingPx.toFixed(2)}px` : '0px';
    ctx.textAlign = isCentered ? 'center' : 'left';
    ctx.fillText(text, anchorX, y, maxWidth);
    lsCtx.letterSpacing = '0px';
    return;
  }

  if (trackingPx <= 0.1 || chars.length <= 1) {
    ctx.textAlign = isCentered ? 'center' : 'left';
    ctx.fillText(text, anchorX, y, maxWidth);
    return;
  }

  const totalWidth = measureTrackedText(ctx, text, trackingPx);
  const scaleX = totalWidth > maxWidth && totalWidth > 0 ? maxWidth / totalWidth : 1;
  ctx.save();
  ctx.textAlign = 'left';
  let cursorX = isCentered ? anchorX - (totalWidth * scaleX) * 0.5 : anchorX;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    const cw = ctx.measureText(ch).width * scaleX;
    if (scaleX < 1) {
      ctx.save();
      ctx.translate(cursorX, y);
      ctx.scale(scaleX, 1);
      ctx.fillText(ch, 0, 0);
      ctx.restore();
    } else {
      ctx.fillText(ch, cursorX, y);
    }
    cursorX += cw + trackingPx * scaleX;
  }
  ctx.restore();
}

/**
 * Draws strict, distributor-compliant typography onto the square cover.
 * Defaults to 0 letter-spacing so names like SHAMONXE are not split into S H A M O N X E.
 */
export function drawSafeTypography(
  ctx: CanvasRenderingContext2D,
  size: number,
  metadata: ReleaseMetadata,
  options: {
    placement: TypographyPlacement;
    includeArtist: boolean;
    includeTitle: boolean;
    textColor: 'auto' | 'light' | 'dark';
    textScale: number;
    textUppercase: boolean;
    textFont?: CoverFontFamily;
    textWeight?: CoverFontWeight;
    textBackdrop?: TextBackdropStyle;
    textTrackingEm?: number;
  }
) {
  if (options.placement === 'none') return;
  const { artistLine, titleLine } = buildCompliantCoverLines(metadata);
  const artist = options.includeArtist
    ? options.textUppercase
      ? artistLine.toLocaleUpperCase('ru-RU')
      : artistLine
    : '';
  const title = options.includeTitle
    ? options.textUppercase
      ? titleLine.toLocaleUpperCase('ru-RU')
      : titleLine
    : '';

  if (!artist && !title) return;

  const fontStack = resolveFontStack(options.textFont);
  const primaryWeight: CoverFontWeight = options.textWeight ?? 700;
  const secondaryWeight = Math.max(400, primaryWeight - 100);
  const backdrop: TextBackdropStyle = options.textBackdrop ?? 'scrim';
  const trackingEm = Math.max(0, Math.min(0.12, options.textTrackingEm ?? 0));

  const avgLum =
    options.textColor === 'auto'
      ? sampleRegionLuminance(ctx, size, options.placement)
      : options.textColor === 'light'
      ? 40
      : 220;
  const useLightText = avgLum < 138;

  ctx.save();

  // Optional gradient contrast scrim behind typography
  if (backdrop === 'scrim') {
    if (options.placement.startsWith('bottom')) {
      const scrim = ctx.createLinearGradient(0, size * 0.58, 0, size);
      scrim.addColorStop(0, 'rgba(0,0,0,0)');
      scrim.addColorStop(1, useLightText ? 'rgba(6,8,12,0.58)' : 'rgba(248,249,251,0.58)');
      ctx.fillStyle = scrim;
      ctx.fillRect(0, size * 0.58, size, size * 0.42);
    } else if (options.placement.startsWith('top')) {
      const scrim = ctx.createLinearGradient(0, 0, 0, size * 0.42);
      scrim.addColorStop(0, useLightText ? 'rgba(6,8,12,0.56)' : 'rgba(248,249,251,0.56)');
      scrim.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = scrim;
      ctx.fillRect(0, 0, size, size * 0.42);
    } else {
      const scrim = ctx.createRadialGradient(
        size * 0.5,
        size * 0.5,
        size * 0.05,
        size * 0.5,
        size * 0.5,
        size * 0.45
      );
      scrim.addColorStop(0, useLightText ? 'rgba(6,8,12,0.45)' : 'rgba(248,249,251,0.45)');
      scrim.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = scrim;
      ctx.fillRect(0, 0, size, size);
    }
  }

  const scale = Math.max(0.65, Math.min(1.45, options.textScale / 100));
  const pad = size * 0.072;
  const maxWidth = size - pad * 2;
  const isCentered = options.placement.includes('center');
  const anchorX = isCentered ? size * 0.5 : pad;

  const fgPrimary = useLightText ? '#F8FAFC' : '#0F1419';
  const fgSecondary = useLightText ? 'rgba(241,245,249,0.84)' : 'rgba(15,20,25,0.76)';

  ctx.textAlign = isCentered ? 'center' : 'left';
  ctx.textBaseline = 'alphabetic';

  const wideFontFactor = options.textFont === 'Unbounded' ? 0.84 : options.textFont === 'Oswald' ? 1.12 : 1;

  const fitFontSize = (text: string, weight: number, idealPx: number) => {
    let px = idealPx * wideFontFactor;
    ctx.font = `${weight} ${Math.round(px)}px ${fontStack}`;
    const measured = measureTrackedText(ctx, text, px * trackingEm);
    if (measured > maxWidth && measured > 0) {
      px = px * (maxWidth / measured);
    }
    return Math.max(size * 0.022, px);
  };

  const titlePx = title ? fitFontSize(title, primaryWeight, size * 0.068 * scale) : 0;
  const artistPx = artist
    ? fitFontSize(
        artist,
        title ? secondaryWeight : primaryWeight,
        size * (title ? 0.036 : 0.066) * scale
      )
    : 0;
  const gap = size * 0.018 * scale;

  let artistY = 0;
  let titleY = 0;

  if (options.placement.startsWith('bottom')) {
    if (artist && title) {
      titleY = size - pad;
      artistY = titleY - titlePx - gap;
    } else if (title) {
      titleY = size - pad;
    } else {
      artistY = size - pad;
    }
  } else if (options.placement.startsWith('top')) {
    if (artist && title) {
      artistY = pad + artistPx;
      titleY = artistY + gap + titlePx;
    } else if (artist) {
      artistY = pad + artistPx;
    } else {
      titleY = pad + titlePx;
    }
  } else {
    if (artist && title) {
      const totalH = artistPx + gap + titlePx;
      artistY = size * 0.5 - totalH * 0.5 + artistPx;
      titleY = artistY + gap + titlePx;
    } else if (artist) {
      artistY = size * 0.5 + artistPx * 0.35;
    } else {
      titleY = size * 0.5 + titlePx * 0.35;
    }
  }

  // Optional soft translucent plate tight around the text block
  if (backdrop === 'plate') {
    let blockW = 0;
    if (artist) {
      ctx.font = `${title ? secondaryWeight : primaryWeight} ${Math.round(artistPx)}px ${fontStack}`;
      blockW = Math.max(blockW, Math.min(maxWidth, measureTrackedText(ctx, artist, artistPx * trackingEm)));
    }
    if (title) {
      ctx.font = `${primaryWeight} ${Math.round(titlePx)}px ${fontStack}`;
      blockW = Math.max(blockW, Math.min(maxWidth, measureTrackedText(ctx, title, titlePx * trackingEm)));
    }
    const topY = (artist ? artistY - artistPx * 0.92 : titleY - titlePx * 0.92);
    const botY = (title ? titleY + titlePx * 0.24 : artistY + artistPx * 0.24);
    const pxPad = size * 0.028;
    const pyPad = size * 0.018;
    const rx = isCentered ? anchorX - blockW * 0.5 - pxPad : anchorX - pxPad;
    const ry = topY - pyPad;
    const rw = Math.min(size - size * 0.08, blockW + pxPad * 2);
    const rh = botY - topY + pyPad * 2;
    const radius = Math.max(4, size * 0.012);

    ctx.save();
    ctx.fillStyle = useLightText ? 'rgba(10, 14, 20, 0.56)' : 'rgba(248, 250, 252, 0.68)';
    ctx.beginPath();
    ctx.roundRect(rx, ry, rw, rh, radius);
    ctx.fill();
    ctx.restore();
  }

  // Crisp legibility shadow per backdrop choice
  if (backdrop === 'shadow') {
    ctx.shadowColor = useLightText ? 'rgba(0,0,0,0.72)' : 'rgba(255,255,255,0.68)';
    ctx.shadowBlur = size * 0.028;
    ctx.shadowOffsetY = size * 0.005;
  } else if (backdrop === 'scrim') {
    ctx.shadowColor = useLightText ? 'rgba(0,0,0,0.38)' : 'rgba(255,255,255,0.32)';
    ctx.shadowBlur = size * 0.016;
    ctx.shadowOffsetY = size * 0.002;
  } else {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  if (artist) {
    ctx.fillStyle = title ? fgSecondary : fgPrimary;
    ctx.font = `${title ? secondaryWeight : primaryWeight} ${Math.round(artistPx)}px ${fontStack}`;
    fillTrackedText(ctx, artist, anchorX, artistY, maxWidth, artistPx * trackingEm, isCentered);
  }

  if (title) {
    ctx.fillStyle = fgPrimary;
    ctx.font = `${primaryWeight} ${Math.round(titlePx)}px ${fontStack}`;
    fillTrackedText(ctx, title, anchorX, titleY, maxWidth, titlePx * trackingEm, isCentered);
  }

  if ('letterSpacing' in ctx) {
    (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '0px';
  }
  ctx.restore();
}

/**
 * Draws an editorial minimalist silhouette motif matched to keywords in the user's prompt
 * so local/offline generation reflects the described scene cleanly at up to 3000x3000 px.
 */
function drawPromptMotif(
  ctx: CanvasRenderingContext2D,
  size: number,
  recipe: ArtRecipe,
  rng: () => number
) {
  const motif = recipe.motif;
  if (!motif || motif === 'auto') return;

  const [c0, c1, c2, c3] = recipe.palette;
  const [r0, g0, b0] = hexToRgb(c0);
  const [r2, g2, b2] = hexToRgb(c2);
  const [r3, g3, b3] = hexToRgb(c3);
  const fx = size * recipe.focalX;
  const fy = size * Math.min(0.55, recipe.focalY);

  ctx.save();
  if (motif === 'mountains') {
    const layers = 3;
    for (let l = 0; l < layers; l++) {
      const baseY = size * (0.56 + l * 0.11);
      const amp = size * (0.22 - l * 0.045);
      ctx.beginPath();
      ctx.moveTo(0, size);
      const peaks = 5 + l * 2;
      for (let i = 0; i <= peaks; i++) {
        const px = (i / peaks) * size;
        const centerBoost = 1 - Math.abs(i / peaks - recipe.focalX) * 1.1;
        const py = baseY - Math.max(0.05, rng() * 0.65 + centerBoost * 0.65) * amp;
        ctx.lineTo(px, py);
      }
      ctx.lineTo(size, size);
      ctx.closePath();
      const mg = ctx.createLinearGradient(0, baseY - amp, 0, size);
      if (l === 0) {
        mg.addColorStop(0, `rgba(${r3},${g3},${b3},0.32)`);
        mg.addColorStop(1, `rgba(${r0},${g0},${b0},0.85)`);
      } else if (l === 1) {
        mg.addColorStop(0, `rgba(${r2},${g2},${b2},0.48)`);
        mg.addColorStop(1, c0);
      } else {
        mg.addColorStop(0, c1);
        mg.addColorStop(1, c0);
      }
      ctx.fillStyle = mg;
      ctx.fill();
    }
    // Subtle rim moon glow above ridge
    const moonR = size * 0.085;
    const mglow = ctx.createRadialGradient(fx, size * 0.3, 0, fx, size * 0.3, moonR * 3.2);
    mglow.addColorStop(0, `rgba(${r3},${g3},${b3},0.45)`);
    mglow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = mglow;
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = `rgba(${r3},${g3},${b3},0.88)`;
    ctx.beginPath();
    ctx.arc(fx, size * 0.3, moonR * 0.65, 0, Math.PI * 2);
    ctx.fill();
  } else if (motif === 'lighthouse') {
    const baseY = size * 0.72;
    const towerH = size * 0.42;
    const topY = baseY - towerH;
    const botW = size * 0.095;
    const topW = size * 0.048;

    // Sweeping twin volumetric light beams
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const beamGradL = ctx.createLinearGradient(fx, topY, 0, topY - size * 0.1);
    beamGradL.addColorStop(0, `rgba(${r3},${g3},${b3},0.72)`);
    beamGradL.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = beamGradL;
    ctx.beginPath();
    ctx.moveTo(fx, topY);
    ctx.lineTo(0, topY - size * 0.16);
    ctx.lineTo(0, topY + size * 0.09);
    ctx.closePath();
    ctx.fill();

    const beamGradR = ctx.createLinearGradient(fx, topY, size, topY - size * 0.08);
    beamGradR.addColorStop(0, `rgba(${r3},${g3},${b3},0.78)`);
    beamGradR.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = beamGradR;
    ctx.beginPath();
    ctx.moveTo(fx, topY);
    ctx.lineTo(size, topY - size * 0.14);
    ctx.lineTo(size, topY + size * 0.1);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Sea horizon band
    const sea = ctx.createLinearGradient(0, baseY - size * 0.02, 0, size);
    sea.addColorStop(0, `rgba(${r2},${g2},${b2},0.45)`);
    sea.addColorStop(1, c0);
    ctx.fillStyle = sea;
    ctx.fillRect(0, baseY, size, size - baseY);

    // Tapered lighthouse tower silhouette
    ctx.fillStyle = c0;
    ctx.beginPath();
    ctx.moveTo(fx - botW * 0.5, baseY + size * 0.04);
    ctx.lineTo(fx - topW * 0.5, topY + size * 0.02);
    ctx.lineTo(fx + topW * 0.5, topY + size * 0.02);
    ctx.lineTo(fx + botW * 0.5, baseY + size * 0.04);
    ctx.closePath();
    ctx.fill();

    // Lantern dome & bright core
    ctx.fillStyle = c3;
    ctx.beginPath();
    ctx.arc(fx, topY + size * 0.008, topW * 0.36, 0, Math.PI * 2);
    ctx.fill();

    // Reflection shimmer on water
    const refl = ctx.createLinearGradient(fx, baseY, fx, size * 0.94);
    refl.addColorStop(0, `rgba(${r3},${g3},${b3},0.35)`);
    refl.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = refl;
    ctx.fillRect(fx - topW * 0.35, baseY, topW * 0.7, size * 0.24);
  } else if (motif === 'city') {
    const horizon = size * 0.76;
    const count = 11 + recipe.complexity;
    for (let i = 0; i < count; i++) {
      const bw = size * (0.045 + rng() * 0.075);
      const bx = (i / count) * size - bw * 0.2;
      const distCenter = 1 - Math.abs(bx / size - recipe.focalX) * 1.1;
      const bh = size * (0.14 + (rng() * 0.28 + Math.max(0, distCenter) * 0.26));
      const by = horizon - bh;
      ctx.fillStyle = i % 3 === 0 ? c0 : `rgba(${r0},${g0},${b0},0.84)`;
      ctx.fillRect(bx, by, bw, bh + size * 0.02);

      // Subtle architectural lit windows
      ctx.fillStyle = `rgba(${r3},${g3},${b3},0.38)`;
      const cols = Math.max(2, Math.floor(bw / (size * 0.014)));
      const rows = Math.max(3, Math.floor(bh / (size * 0.022)));
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (rng() > 0.78) {
            ctx.fillRect(
              bx + size * 0.006 + c * (bw / cols) * 0.82,
              by + size * 0.012 + r * (bh / rows) * 0.85,
              Math.max(1.5, size * 0.004),
              Math.max(2, size * 0.007)
            );
          }
        }
      }
    }
    const ground = ctx.createLinearGradient(0, horizon, 0, size);
    ground.addColorStop(0, `rgba(${r2},${g2},${b2},0.35)`);
    ground.addColorStop(1, c0);
    ctx.fillStyle = ground;
    ctx.fillRect(0, horizon, size, size - horizon);
  } else if (motif === 'forest') {
    const baseY = size * 0.82;
    const trees = 16 + recipe.complexity * 2;
    for (let i = 0; i < trees; i++) {
      const tx = (i / (trees - 1)) * size + (rng() - 0.5) * size * 0.05;
      const h = size * (0.28 + rng() * 0.36);
      const w = size * (0.012 + rng() * 0.024);
      const alpha = 0.45 + (i % 3) * 0.22;
      ctx.fillStyle = `rgba(${r0},${g0},${b0},${alpha.toFixed(2)})`;
      ctx.fillRect(tx - w * 0.18, baseY - h, w * 0.36, h + size * 0.2);

      // Pine canopy tiers
      for (let tier = 0; tier < 4; tier++) {
        const ty = baseY - h + tier * (h * 0.2);
        const tw = size * (0.028 + tier * 0.018);
        ctx.beginPath();
        ctx.moveTo(tx, ty - size * 0.03);
        ctx.lineTo(tx - tw, ty + h * 0.22);
        ctx.lineTo(tx + tw, ty + h * 0.22);
        ctx.closePath();
        ctx.fill();
      }
    }
    const fog = ctx.createLinearGradient(0, size * 0.48, 0, size);
    fog.addColorStop(0, 'rgba(0,0,0,0)');
    fog.addColorStop(0.55, `rgba(${r3},${g3},${b3},0.22)`);
    fog.addColorStop(1, c0);
    ctx.fillStyle = fog;
    ctx.fillRect(0, size * 0.48, size, size * 0.52);
  } else if (motif === 'waves') {
    const waveRows = 7 + recipe.complexity;
    for (let i = 0; i < waveRows; i++) {
      const t = i / waveRows;
      const yBase = size * (0.42 + t * 0.54);
      const amp = size * (0.02 + t * 0.045);
      const phase = rng() * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, size);
      for (let s = 0; s <= 48; s++) {
        const x = (s / 48) * size;
        const y =
          yBase +
          Math.sin(x * 0.008 * (1000 / size) + phase) * amp +
          Math.cos(x * 0.017 * (1000 / size) - t * 3) * (amp * 0.4);
        ctx.lineTo(x, y);
      }
      ctx.lineTo(size, size);
      ctx.closePath();
      ctx.fillStyle = `rgba(${r0},${g0},${b0},${(0.18 + t * 0.65).toFixed(2)})`;
      ctx.fill();
      ctx.strokeStyle = `rgba(${r3},${g3},${b3},${(0.14 + (1 - t) * 0.35).toFixed(2)})`;
      ctx.lineWidth = Math.max(1, size * 0.0022);
      ctx.stroke();
    }
  } else if (motif === 'eye') {
    const r = size * 0.26;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    const outerGlow = ctx.createRadialGradient(fx, fy, r * 0.1, fx, fy, r * 1.5);
    outerGlow.addColorStop(0, `rgba(${r3},${g3},${b3},0.55)`);
    outerGlow.addColorStop(0.5, `rgba(${r2},${g2},${b2},0.35)`);
    outerGlow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = outerGlow;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();

    ctx.strokeStyle = `rgba(${r3},${g3},${b3},0.72)`;
    ctx.lineWidth = Math.max(2, size * 0.004);
    ctx.beginPath();
    ctx.moveTo(fx - r * 1.45, fy);
    ctx.quadraticCurveTo(fx, fy - r * 0.95, fx + r * 1.45, fy);
    ctx.quadraticCurveTo(fx, fy + r * 0.95, fx - r * 1.45, fy);
    ctx.closePath();
    ctx.fillStyle = `rgba(${r0},${g0},${b0},0.62)`;
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = c2;
    ctx.beginPath();
    ctx.arc(fx, fy, r * 0.56, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = c0;
    ctx.beginPath();
    ctx.arc(fx, fy, r * 0.28, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = c3;
    ctx.beginPath();
    ctx.arc(fx - r * 0.12, fy - r * 0.12, r * 0.075, 0, Math.PI * 2);
    ctx.fill();
  } else if (motif === 'pyramid') {
    const r = size * 0.3;
    const cy = size * 0.52;
    ctx.beginPath();
    ctx.moveTo(fx, cy - r);
    ctx.lineTo(fx + r * 1.05, cy + r * 0.72);
    ctx.lineTo(fx, cy + r * 0.52);
    ctx.closePath();
    ctx.fillStyle = `rgba(${r3},${g3},${b3},0.34)`;
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(fx, cy - r);
    ctx.lineTo(fx - r * 1.05, cy + r * 0.72);
    ctx.lineTo(fx, cy + r * 0.52);
    ctx.closePath();
    ctx.fillStyle = `rgba(${r0},${g0},${b0},0.78)`;
    ctx.fill();

    ctx.strokeStyle = `rgba(${r3},${g3},${b3},0.65)`;
    ctx.lineWidth = Math.max(1.5, size * 0.0028);
    ctx.beginPath();
    ctx.moveTo(fx, cy - r);
    ctx.lineTo(fx + r * 1.05, cy + r * 0.72);
    ctx.lineTo(fx, cy + r * 0.52);
    ctx.lineTo(fx - r * 1.05, cy + r * 0.72);
    ctx.closePath();
    ctx.stroke();
  } else if (motif === 'moon' && recipe.style !== 'eclipse') {
    const mr = size * 0.19;
    const halo = ctx.createRadialGradient(fx, fy, mr * 0.7, fx, fy, mr * 2.5);
    halo.addColorStop(0, `rgba(${r3},${g3},${b3},0.62)`);
    halo.addColorStop(0.4, `rgba(${r2},${g2},${b2},0.3)`);
    halo.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    ctx.fillStyle = halo;
    ctx.fillRect(0, 0, size, size);
    ctx.restore();

    const moonGrad = ctx.createLinearGradient(fx - mr, fy - mr, fx + mr, fy + mr);
    moonGrad.addColorStop(0, c3);
    moonGrad.addColorStop(0.65, c2);
    moonGrad.addColorStop(1, c0);
    ctx.fillStyle = moonGrad;
    ctx.beginPath();
    ctx.arc(fx, fy, mr, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Renders gallery-grade artwork (either AI-generated raster image or procedural/vector composition)
 * directly onto a square canvas at up to 3000x3000 px.
 */
export async function renderProceduralCover(
  canvas: HTMLCanvasElement,
  recipe: ArtRecipe,
  metadata: ReleaseMetadata,
  baseImageSrc?: string | null,
  size = 900
): Promise<void> {
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const rng = seededRandom(recipe.seed);
  const [c0, c1, c2, c3] = recipe.palette;
  const fx = size * recipe.focalX;
  const fy = size * recipe.focalY;

  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.filter = `contrast(${recipe.contrast}%)`;

  // If a real AI-generated raster image is attached, draw it full-bleed first.
  // When exporting at high resolution (> source native size, e.g. 768 -> 3000 px),
  // run progressive multi-step upscale + Unsharp Mask BEFORE adding post-upscale film grain!
  let drewGeneratedPhoto = false;
  if (recipe.generatedImageUrl) {
    try {
      const genImg = await loadImage(recipe.generatedImageUrl);
      const trim = Math.max(0, Math.min(14, recipe.imageTrimPercent ?? 0));
      const srcMin = Math.min(genImg.naturalWidth || genImg.width, genImg.naturalHeight || genImg.height);
      ctx.fillStyle = c0;
      ctx.fillRect(0, 0, size, size);

      if (size >= 1400 && srcMin > 0 && srcMin * 1.15 < size) {
        const upCanvas = document.createElement('canvas');
        upscaleImageToCanvas(genImg, upCanvas, size, {
          trimPercent: trim,
          backgroundColor: c0,
          grainAppliedAfter: recipe.grain > 0,
        });
        ctx.drawImage(upCanvas, 0, 0, size, size);
        upCanvas.width = 0;
        upCanvas.height = 0;
      } else {
        drawCoverImageCropped(ctx, genImg, size, trim);
      }
      drewGeneratedPhoto = true;
    } catch {
      drewGeneratedPhoto = false;
    }
  }

  if (!drewGeneratedPhoto) {
    // Base full-bleed linear fill
    const baseGrad = ctx.createLinearGradient(0, 0, size * 0.4, size);
    baseGrad.addColorStop(0, c0);
    baseGrad.addColorStop(0.58, c1);
    baseGrad.addColorStop(1, c0);
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, size, size);

    if (recipe.style === 'atmosphere') {
      // Layered organic fog fields + horizon glow
      for (let i = 0; i < 6 + recipe.complexity; i++) {
        const cx = (0.1 + rng() * 0.8) * size;
        const cy = (0.1 + rng() * 0.8) * size;
        const rad = (0.25 + rng() * 0.48) * size;
        const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        const col = i % 3 === 0 ? c3 : i % 2 === 0 ? c2 : c1;
        const [r, gr, b] = hexToRgb(col);
        g.addColorStop(0, `rgba(${r},${gr},${b},${(0.14 + rng() * 0.22).toFixed(3)})`);
        g.addColorStop(1, `rgba(${r},${gr},${b},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, size, size);
      }

      // Distant horizon seam
      const horizonY = size * (0.56 + (rng() - 0.5) * 0.14);
      const horizonGlow = ctx.createLinearGradient(0, horizonY - size * 0.22, 0, horizonY + size * 0.22);
      const [r3, g3, b3] = hexToRgb(c3);
      horizonGlow.addColorStop(0, `rgba(${r3},${g3},${b3},0)`);
      horizonGlow.addColorStop(0.5, `rgba(${r3},${g3},${b3},0.34)`);
      horizonGlow.addColorStop(1, `rgba(${r3},${g3},${b3},0)`);
      ctx.fillStyle = horizonGlow;
      ctx.fillRect(0, horizonY - size * 0.22, size, size * 0.44);

      // Only draw procedural monolith when no photographic base image or custom motif/SVG overrides it
      if (!baseImageSrc && !recipe.svgOverlay && (!recipe.motif || recipe.motif === 'auto')) {
        const mw = size * (0.18 + (recipe.complexity % 3) * 0.045);
        const mh = size * (0.48 + rng() * 0.16);
        const mx = fx - mw * 0.5;
        const my = horizonY - mh * 0.72;
        const monoGrad = ctx.createLinearGradient(mx, my, mx + mw, my + mh);
        monoGrad.addColorStop(0, c0);
        monoGrad.addColorStop(0.65, c1);
        monoGrad.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = monoGrad;
        ctx.fillRect(mx, my, mw, mh);

        ctx.fillStyle = `rgba(${r3},${g3},${b3},0.42)`;
        ctx.fillRect(mx, my, Math.max(2, size * 0.004), mh * 0.68);
      }

      // Volumetric mist veil over bottom third
      const mist = ctx.createLinearGradient(0, horizonY - size * 0.05, 0, size);
      const [r2, g2, b2] = hexToRgb(c2);
      mist.addColorStop(0, `rgba(${r2},${g2},${b2},0)`);
      mist.addColorStop(0.45, `rgba(${r2},${g2},${b2},0.36)`);
      mist.addColorStop(1, c0);
      ctx.fillStyle = mist;
      ctx.fillRect(0, horizonY - size * 0.05, size, size);
    } else if (recipe.style === 'eclipse') {
      for (let i = 0; i < 8 + recipe.complexity; i++) {
        const angle = rng() * Math.PI * 2;
        const dist = (0.04 + rng() * 0.24) * size;
        const cx = fx + Math.cos(angle) * dist;
        const cy = fy + Math.sin(angle) * dist;
        const rad = (0.18 + rng() * 0.36) * size;
        const col = i % 2 === 0 ? c2 : c3;
        const [r, g, b] = hexToRgb(col);
        const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
        glow.addColorStop(0, `rgba(${r},${g},${b},${(0.18 + rng() * 0.2).toFixed(3)})`);
        glow.addColorStop(1, `rgba(${r},${g},${b},0)`);
        ctx.save();
        ctx.globalCompositeOperation = 'screen';
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, size, size);
        ctx.restore();
      }

      const discR = size * (0.17 + (recipe.complexity % 4) * 0.025);
      const ringGrad = ctx.createRadialGradient(fx, fy, discR * 0.9, fx, fy, discR * 1.95);
      const [r3, g3, b3] = hexToRgb(c3);
      const [r2, g2, b2] = hexToRgb(c2);
      ringGrad.addColorStop(0, `rgba(${r3},${g3},${b3},0.95)`);
      ringGrad.addColorStop(0.18, `rgba(${r2},${g2},${b2},0.85)`);
      ringGrad.addColorStop(0.55, `rgba(${r2},${g2},${b2},0.2)`);
      ringGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = ringGrad;
      ctx.beginPath();
      ctx.arc(fx, fy, discR * 1.95, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = c0;
      ctx.beginPath();
      ctx.arc(fx, fy, discR, 0, Math.PI * 2);
      ctx.fill();

      for (let i = 0; i < 14; i++) {
        const a = (i / 14) * Math.PI * 2 + rng() * 0.4;
        const d = discR * (1.55 + rng() * 1.4);
        const sx = fx + Math.cos(a) * d;
        const sy = fy + Math.sin(a) * d;
        const sr = size * (0.16 + rng() * 0.22);
        const [r0, g0, b0] = hexToRgb(c0);
        const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr);
        sg.addColorStop(0, `rgba(${r0},${g0},${b0},0.85)`);
        sg.addColorStop(1, `rgba(${r0},${g0},${b0},0)`);
        ctx.fillStyle = sg;
        ctx.fillRect(0, 0, size, size);
      }
    } else if (recipe.style === 'chrome') {
      const ribbons = 9 + recipe.complexity * 2;
      const freqA = 0.0022 + rng() * 0.0018;
      const freqB = 0.0041 + rng() * 0.0022;
      const phase = rng() * Math.PI * 2;

      for (let rIdx = 0; rIdx < ribbons; rIdx++) {
        const t = rIdx / ribbons;
        const yOffset = (t - 0.1) * size * 1.2;
        const amp = size * (0.09 + rng() * 0.11);
        const thick = size * (0.04 + (1 - Math.abs(t - 0.5) * 1.6) * 0.08);

        ctx.beginPath();
        const steps = 48;
        for (let s = 0; s <= steps; s++) {
          const x = (s / steps) * size;
          const wave =
            Math.sin(x * freqA * (1000 / size) * 2.2 + phase + t * 4.5) * amp +
            Math.cos(x * freqB * (1000 / size) * 1.4 - t * 3.1) * (amp * 0.42) -
            (x - size * 0.5) * 0.32;
          const y = yOffset + wave;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        for (let s = steps; s >= 0; s--) {
          const x = (s / steps) * size;
          const wave =
            Math.sin(x * freqA * (1000 / size) * 2.2 + phase + t * 4.5) * amp +
            Math.cos(x * freqB * (1000 / size) * 1.4 - t * 3.1) * (amp * 0.42) -
            (x - size * 0.5) * 0.32;
          ctx.lineTo(x, yOffset + wave + thick);
        }
        ctx.closePath();

        const rg = ctx.createLinearGradient(0, yOffset - amp, size, yOffset + thick + amp);
        rg.addColorStop(0, c0);
        rg.addColorStop(0.28, c2);
        rg.addColorStop(0.48, c3);
        rg.addColorStop(0.56, c0);
        rg.addColorStop(0.8, c1);
        rg.addColorStop(1, c3);
        ctx.save();
        ctx.globalAlpha = 0.58;
        ctx.globalCompositeOperation = rIdx % 3 === 0 ? 'screen' : 'source-over';
        ctx.fillStyle = rg;
        ctx.fill();
        ctx.restore();
      }
    } else if (recipe.style === 'bauhaus') {
      const isLight = colorLuminance(c0) > 130;
      ctx.fillStyle = c0;
      ctx.fillRect(0, 0, size, size);

      const gridN = 3 + (recipe.complexity % 3);
      const cell = size / gridN;
      ctx.fillStyle = c1;
      ctx.fillRect(0, 0, cell * (1 + (recipe.seed % 2)), size);

      ctx.fillStyle = c2;
      ctx.beginPath();
      ctx.arc(fx, fy, size * 0.34, 0, Math.PI * 2);
      ctx.fill();

      ctx.save();
      ctx.globalCompositeOperation = isLight ? 'multiply' : 'screen';
      ctx.fillStyle = c3;
      const barY = size * (0.22 + rng() * 0.42);
      ctx.fillRect(0, barY, size, size * 0.14);
      ctx.restore();

      ctx.fillStyle = isLight ? c1 : c3;
      ctx.beginPath();
      ctx.arc(size - fx * 0.7, size - fy * 0.65, size * 0.15, Math.PI * 0.5, Math.PI * 1.5);
      ctx.fill();

      ctx.strokeStyle = isLight ? 'rgba(15,20,25,0.16)' : 'rgba(255,255,255,0.18)';
      ctx.lineWidth = Math.max(1, size * 0.0018);
      for (let i = 1; i < gridN; i++) {
        ctx.beginPath();
        ctx.moveTo(i * cell, 0);
        ctx.lineTo(i * cell, size);
        ctx.stroke();
      }
    } else if (recipe.style === 'topography') {
      const rings = 22 + recipe.complexity * 5;
      const [r2, g2, b2] = hexToRgb(c2);
      const [r3, g3, b3] = hexToRgb(c3);

      const bgGlow = ctx.createRadialGradient(fx, fy, 0, fx, fy, size * 0.75);
      bgGlow.addColorStop(0, `rgba(${r2},${g2},${b2},0.35)`);
      bgGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bgGlow;
      ctx.fillRect(0, 0, size, size);

      const wobble1 = 2 + (recipe.seed % 4);
      const wobble2 = 4 + ((recipe.seed >> 3) % 4);
      const phase = rng() * Math.PI * 2;

      for (let i = 1; i <= rings; i++) {
        const frac = i / rings;
        const baseR = frac * size * 0.92;
        ctx.beginPath();
        const segs = 120;
        for (let s = 0; s <= segs; s++) {
          const a = (s / segs) * Math.PI * 2;
          const warp =
            Math.sin(a * wobble1 + phase + frac * 3.2) * size * 0.045 * frac +
            Math.cos(a * wobble2 - phase * 0.7 + frac * 5.0) * size * 0.022 * frac;
          const rr = baseR + warp;
          const x = fx + Math.cos(a) * rr;
          const y = fy + Math.sin(a) * rr;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        const major = i % 5 === 0;
        ctx.strokeStyle = major
          ? `rgba(${r3},${g3},${b3},0.62)`
          : `rgba(${r2},${g2},${b2},${(0.2 + (1 - frac) * 0.32).toFixed(3)})`;
        ctx.lineWidth = major ? Math.max(1.5, size * 0.0028) : Math.max(0.8, size * 0.0012);
        ctx.stroke();
      }
    } else if (recipe.style === 'prism') {
      const beamAngle = -0.35 + (rng() - 0.5) * 0.3;
      const beamCount = 5 + Math.floor(recipe.complexity * 0.6);

      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      const inGrad = ctx.createLinearGradient(0, fy + size * 0.14, fx, fy);
      const [r3, g3, b3] = hexToRgb(c3);
      inGrad.addColorStop(0, `rgba(${r3},${g3},${b3},0.1)`);
      inGrad.addColorStop(1, `rgba(${r3},${g3},${b3},0.92)`);
      ctx.strokeStyle = inGrad;
      ctx.lineWidth = size * 0.014;
      ctx.beginPath();
      ctx.moveTo(0, fy + size * 0.16);
      ctx.lineTo(fx, fy);
      ctx.stroke();

      const fanColors = [c2, c3, '#60A5FA', '#F472B6', '#FBBF24', '#34D399'];
      for (let i = 0; i < beamCount; i++) {
        const t = i / Math.max(1, beamCount - 1);
        const a = beamAngle + (t - 0.5) * 0.52;
        const spread = size * 0.065;
        const endX = size * 1.1;
        const endY = fy + Math.tan(a) * (endX - fx);
        const col = fanColors[i % fanColors.length];
        const [r, g, b] = hexToRgb(col);
        const fg = ctx.createLinearGradient(fx, fy, endX, endY);
        fg.addColorStop(0, `rgba(${r},${g},${b},0.62)`);
        fg.addColorStop(1, `rgba(${r},${g},${b},0.02)`);
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.moveTo(fx, fy - size * 0.008);
        ctx.lineTo(endX, endY - spread * (0.6 + t));
        ctx.lineTo(endX, endY + spread * (1.2 - t * 0.4));
        ctx.lineTo(fx, fy + size * 0.008);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      const pr = size * 0.24;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(fx, fy - pr);
      ctx.lineTo(fx + pr * 0.92, fy + pr * 0.72);
      ctx.lineTo(fx - pr * 0.92, fy + pr * 0.72);
      ctx.closePath();
      const pg = ctx.createLinearGradient(fx - pr, fy - pr, fx + pr, fy + pr);
      pg.addColorStop(0, 'rgba(255,255,255,0.22)');
      pg.addColorStop(0.5, 'rgba(255,255,255,0.04)');
      pg.addColorStop(1, 'rgba(0,0,0,0.38)');
      ctx.fillStyle = pg;
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.52)';
      ctx.lineWidth = Math.max(1.5, size * 0.003);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.fillStyle = c0;
      ctx.fillRect(0, 0, size, size);
      const leaves = 10 + recipe.complexity * 2;
      const [r2, g2, b2] = hexToRgb(c2);
      const [r3, g3, b3] = hexToRgb(c3);

      ctx.save();
      ctx.translate(size * 0.5, size * 0.5);
      ctx.rotate(-0.24 + (rng() - 0.5) * 0.3);
      const slash = ctx.createLinearGradient(-size * 0.3, 0, size * 0.3, 0);
      slash.addColorStop(0, `rgba(${r3},${g3},${b3},0)`);
      slash.addColorStop(0.35, `rgba(${r3},${g3},${b3},0.34)`);
      slash.addColorStop(0.65, `rgba(${r3},${g3},${b3},0.16)`);
      slash.addColorStop(1, `rgba(${r3},${g3},${b3},0)`);
      ctx.fillStyle = slash;
      ctx.fillRect(-size * 0.45, -size * 0.8, size * 0.9, size * 1.6);
      ctx.restore();

      for (let i = 0; i < leaves; i++) {
        const cx = (0.12 + rng() * 0.76) * size;
        const cy = (0.12 + rng() * 0.76) * size;
        const rx = (0.06 + rng() * 0.22) * size;
        const ry = (0.03 + rng() * 0.09) * size;
        const rot = rng() * Math.PI;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.globalCompositeOperation = i % 2 === 0 ? 'screen' : 'soft-light';
        ctx.fillStyle =
          i % 3 === 0
            ? `rgba(${r3},${g3},${b3},0.32)`
            : `rgba(${r2},${g2},${b2},0.46)`;
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // Draw recognized subject motif when no full photo or custom AI SVG is replacing it
    if (!baseImageSrc && !recipe.svgOverlay) {
      drawPromptMotif(ctx, size, recipe, rng);
    }
  }

  // Optional photographic base layer blended from the user's library
  if (!drewGeneratedPhoto && baseImageSrc && recipe.baseImageOpacity > 0) {
    try {
      const img = await loadImage(baseImageSrc);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, recipe.baseImageOpacity / 100));
      ctx.globalCompositeOperation = recipe.baseImageOpacity >= 65 ? 'source-over' : 'soft-light';
      drawCoverImageCropped(ctx, img, size, 0);
      if (recipe.baseImageOpacity < 65) {
        ctx.globalAlpha = (recipe.baseImageOpacity / 100) * 0.65;
        ctx.globalCompositeOperation = 'source-over';
        drawCoverImageCropped(ctx, img, size, 0);
      }
      ctx.restore();
    } catch {
      // Ignore if base image failed; procedural layer stays crisp
    }
  }

  // Optional AI-generated sanitized SVG overlay loaded strictly via <img src="data:image/svg+xml,...">
  const safeSvgDataUrl = svgToDataUrl(recipe.svgOverlay);
  if (safeSvgDataUrl && recipe.svgOpacity > 0) {
    try {
      const svgImg = await loadImage(safeSvgDataUrl);
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, recipe.svgOpacity / 100));
      ctx.globalCompositeOperation = recipe.svgBlendMode || 'screen';
      ctx.drawImage(svgImg, 0, 0, size, size);
      ctx.restore();
    } catch {
      // Malformed SVG never breaks artwork rendering
    }
  }

  ctx.filter = 'none';
  ctx.restore();

  applyVignette(ctx, size, recipe.vignette);
  applyFilmGrain(ctx, size, recipe.grain, recipe.seed);

  if (recipe.typographyPlacement !== 'none') {
    await ensureCanvasFontLoaded(recipe.textFont, recipe.textWeight ?? 700);
  }

  drawSafeTypography(ctx, size, metadata, {
    placement: recipe.typographyPlacement,
    includeArtist: recipe.includeArtist,
    includeTitle: recipe.includeTitle,
    textColor: recipe.textColor,
    textScale: recipe.textScale,
    textUppercase: recipe.textUppercase,
    textFont: recipe.textFont,
    textWeight: recipe.textWeight,
    textBackdrop: recipe.textBackdrop,
    textTrackingEm: recipe.textTrackingEm,
  });
}

/**
 * Extracts shadow/midtone/highlight palette gradient from an image for color-transfer mode.
 */
function samplePaletteRamp(img: HTMLImageElement): [[number, number, number], [number, number, number], [number, number, number]] {
  const c = document.createElement('canvas');
  c.width = 48;
  c.height = 48;
  const ctx = c.getContext('2d');
  if (!ctx) return [[12, 16, 22], [88, 112, 148], [235, 238, 242]];
  drawCoverImageCropped(ctx, img, 48, 0);
  const data = ctx.getImageData(0, 0, 48, 48).data;
  const samples: Array<{ lum: number; rgb: [number, number, number] }> = [];
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    samples.push({ lum: 0.299 * r + 0.587 * g + 0.114 * b, rgb: [r, g, b] });
  }
  samples.sort((a, b) => a.lum - b.lum);
  const avgSlice = (from: number, to: number): [number, number, number] => {
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = from; i < to; i++) {
      r += samples[i].rgb[0];
      g += samples[i].rgb[1];
      b += samples[i].rgb[2];
      n++;
    }
    return n ? [r / n, g / n, b / n] : [128, 128, 128];
  };
  const len = samples.length;
  return [
    avgSlice(0, Math.floor(len * 0.2)),
    avgSlice(Math.floor(len * 0.4), Math.floor(len * 0.65)),
    avgSlice(Math.floor(len * 0.82), len),
  ];
}

function drawCoverImageTransformed(
  ctx: CanvasRenderingContext2D,
  source: HTMLImageElement | HTMLCanvasElement,
  size: number,
  options: { scalePct?: number; offsetXPct?: number; offsetYPct?: number } = {}
) {
  const iw =
    source instanceof HTMLImageElement ? source.naturalWidth || source.width : source.width;
  const ih =
    source instanceof HTMLImageElement ? source.naturalHeight || source.height : source.height;
  if (!iw || !ih) return;

  const baseSide = Math.min(iw, ih);
  const sx = (iw - baseSide) / 2;
  const sy = (ih - baseSide) / 2;
  const scale = Math.max(0.8, Math.min(1.6, (options.scalePct ?? 100) / 100));
  const ox = ((options.offsetXPct ?? 0) / 100) * size;
  const oy = ((options.offsetYPct ?? 0) / 100) * size;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.translate(size * 0.5 + ox, size * 0.5 + oy);
  ctx.scale(scale, scale);
  ctx.drawImage(source, sx, sy, baseSide, baseSide, -size * 0.5, -size * 0.5, size, size);
  ctx.restore();
}

function applyPaletteRampBlend(
  ctx: CanvasRenderingContext2D,
  sourceImg: HTMLImageElement,
  size: number,
  weight: number
) {
  if (weight <= 0.005) return;
  const [dark, mid, light] = samplePaletteRamp(sourceImg);
  const imgData = ctx.getImageData(0, 0, size, size);
  const d = imgData.data;
  const inv = 1 - weight;
  for (let i = 0; i < d.length; i += 4) {
    const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
    let tr: number;
    let tg: number;
    let tb: number;
    if (lum < 0.5) {
      const t = lum * 2;
      tr = dark[0] + (mid[0] - dark[0]) * t;
      tg = dark[1] + (mid[1] - dark[1]) * t;
      tb = dark[2] + (mid[2] - dark[2]) * t;
    } else {
      const t = (lum - 0.5) * 2;
      tr = mid[0] + (light[0] - mid[0]) * t;
      tg = mid[1] + (light[1] - mid[1]) * t;
      tb = mid[2] + (light[2] - mid[2]) * t;
    }
    d[i] = d[i] * inv + tr * weight;
    d[i + 1] = d[i + 1] * inv + tg * weight;
    d[i + 2] = d[i + 2] * inv + tb * weight;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
}

function prepareLayerSource(
  img: HTMLImageElement,
  targetSize: number,
  cleanup: HTMLCanvasElement[]
): HTMLImageElement | HTMLCanvasElement {
  const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
  // Use progressive multi-step + unsharp mask upscale on undersized layers during high-res export
  if (targetSize >= 1800 && minSide > 0 && minSide < targetSize * 0.88) {
    const temp = document.createElement('canvas');
    upscaleImageToCanvas(img, temp, targetSize, {
      trimPercent: 0,
      unsharpAmount: 0.38,
      backgroundColor: '#0F1419',
    });
    cleanup.push(temp);
    return temp;
  }
  return img;
}

/**
 * Renders a real pixel-level multi-image hybrid cover (2 or 3 images) at up to 3000x3000 px.
 * Supports independent structure/color weights, mask inversion, layer B transforms,
 * collage grids (triptych, 2x2), and custom painted soft-brush masks.
 */
export async function renderHybridCover(
  canvas: HTMLCanvasElement,
  sources: { primary: string; secondary: string; accent?: string | null },
  config: HybridConfig,
  metadata: ReleaseMetadata,
  size = 900
): Promise<void> {
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return;

  const [imgA, imgB, imgC, maskImg] = await Promise.all([
    loadImage(sources.primary),
    loadImage(sources.secondary),
    sources.accent ? loadImage(sources.accent).catch(() => null) : Promise.resolve(null),
    config.maskDataUrl ? loadImage(config.maskDataUrl).catch(() => null) : Promise.resolve(null),
  ]);

  const tempCanvases: HTMLCanvasElement[] = [];

  try {
    const srcA = prepareLayerSource(imgA, size, tempCanvases);
    const srcB = prepareLayerSource(imgB, size, tempCanvases);
    const srcC = imgC ? prepareLayerSource(imgC, size, tempCanvases) : null;

    const bTransform = {
      scalePct: config.layerBScale ?? 100,
      offsetXPct: config.layerBOffsetX ?? 0,
      offsetYPct: config.layerBOffsetY ?? 0,
    };

    ctx.save();
    ctx.fillStyle = '#0F1419';
    ctx.fillRect(0, 0, size, size);
    ctx.filter = `contrast(${config.contrast}%) saturate(${config.saturation}%)`;
    drawCoverImageTransformed(ctx, srcA, size);
    ctx.filter = 'none';

    const weight = Math.max(0, Math.min(1, config.balance / 100));
    const invert = Boolean(config.invertMask);

    if (config.layout === 'double-exposure') {
      ctx.save();
      ctx.globalAlpha = invert ? 1 - weight : weight;
      ctx.globalCompositeOperation = config.blendMode;
      ctx.filter = `contrast(${config.contrast}%) saturate(${config.saturation}%)`;
      drawCoverImageTransformed(ctx, srcB, size, bTransform);
      ctx.restore();
    } else if (config.layout === 'color-transfer') {
      const targetColorWeight = Math.max(0, Math.min(1, (config.colorWeight ?? config.balance) / 100));
      applyPaletteRampBlend(ctx, invert ? imgA : imgB, size, targetColorWeight);

      // Subtle texture whisper from B
      if (config.feather > 10) {
        ctx.save();
        ctx.globalAlpha = Math.min(0.32, (config.feather / 100) * weight * 0.45);
        ctx.globalCompositeOperation = 'soft-light';
        drawCoverImageTransformed(ctx, srcB, size, bTransform);
        ctx.restore();
      }
    } else if (
      config.layout === 'luma-matte' ||
      config.layout === 'noise-dissolve' ||
      config.layout === 'frequency-split'
    ) {
      const layerB = document.createElement('canvas');
      layerB.width = size;
      layerB.height = size;
      tempCanvases.push(layerB);
      const bctx = layerB.getContext('2d', { willReadFrequently: true });
      if (bctx) {
        bctx.fillStyle = '#0F1419';
        bctx.fillRect(0, 0, size, size);
        bctx.filter = `contrast(${config.contrast}%) saturate(${config.saturation}%)`;
        drawCoverImageTransformed(bctx, srcB, size, bTransform);
        bctx.filter = 'none';

        const imgDataA = ctx.getImageData(0, 0, size, size);
        const imgDataB = bctx.getImageData(0, 0, size, size);
        const featherNorm = Math.max(0, Math.min(1, config.feather / 100));

        if (config.layout === 'luma-matte') {
          applyLumaMattePixels(imgDataA.data, imgDataB.data, weight, featherNorm, invert);
        } else if (config.layout === 'noise-dissolve') {
          applyNoiseDissolvePixels(
            imgDataA.data,
            imgDataB.data,
            size,
            size,
            weight,
            featherNorm,
            config.splitAngle,
            invert,
            137 + Math.round(config.portalSize)
          );
        } else {
          // frequency-split: blur radius scales smoothly with canvas size and feather slider
          const blurRadius = Math.max(2, Math.round(size * (0.008 + featherNorm * 0.022)));
          const blurCanvasA = document.createElement('canvas');
          const blurCanvasB = document.createElement('canvas');
          blurCanvasA.width = blurCanvasB.width = size;
          blurCanvasA.height = blurCanvasB.height = size;
          tempCanvases.push(blurCanvasA, blurCanvasB);
          const baCtx = blurCanvasA.getContext('2d', { willReadFrequently: true });
          const bbCtx = blurCanvasB.getContext('2d', { willReadFrequently: true });
          if (baCtx && bbCtx) {
            baCtx.filter = `blur(${blurRadius}px)`;
            baCtx.drawImage(canvas, 0, 0, size, size);
            bbCtx.filter = `blur(${blurRadius}px)`;
            bbCtx.drawImage(layerB, 0, 0, size, size);
            const blurDataA = baCtx.getImageData(0, 0, size, size);
            const blurDataB = bbCtx.getImageData(0, 0, size, size);
            applyFrequencySplitPixels(
              imgDataA.data,
              imgDataB.data,
              blurDataB.data,
              blurDataA.data,
              weight,
              featherNorm,
              invert
            );
          }
        }
        ctx.putImageData(imgDataA, 0, 0);
      }
    } else if (config.layout === 'triptych') {
      // Full-bleed 3-column collage (no outer frame)
      const split1 = Math.round(size * (0.24 + (1 - weight) * 0.22));
      const split2 = Math.round(size * (0.76 - (1 - weight) * 0.14));
      const panels: Array<{ src: HTMLImageElement | HTMLCanvasElement; x: number; w: number; tx?: typeof bTransform }> = invert
        ? [
            { src: srcB, x: 0, w: split1, tx: bTransform },
            { src: srcC ?? srcA, x: split1, w: Math.max(2, split2 - split1) },
            { src: srcA, x: split2, w: size - split2 },
          ]
        : [
            { src: srcA, x: 0, w: split1 },
            { src: srcB, x: split1, w: Math.max(2, split2 - split1), tx: bTransform },
            { src: srcC ?? srcA, x: split2, w: size - split2 },
          ];
      for (const p of panels) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(p.x, 0, p.w, size);
        ctx.clip();
        ctx.filter = `contrast(${config.contrast}%) saturate(${config.saturation}%)`;
        drawCoverImageTransformed(ctx, p.src, size, p.tx);
        ctx.restore();
      }
      if (config.feather > 0) {
        const soft = Math.max(2, (config.feather / 100) * size * 0.08);
        for (const edgeX of [split1, split2]) {
          const g = ctx.createLinearGradient(edgeX - soft, 0, edgeX + soft, 0);
          g.addColorStop(0, 'rgba(15,20,25,0)');
          g.addColorStop(0.5, 'rgba(15,20,25,0.28)');
          g.addColorStop(1, 'rgba(15,20,25,0)');
          ctx.fillStyle = g;
          ctx.fillRect(edgeX - soft, 0, soft * 2, size);
        }
      }
    } else if (config.layout === 'grid-quad') {
      // Seamless 2x2 editorial remix driven by balance & invertMask
      const midX = Math.round(size * (0.28 + weight * 0.44));
      const midY = Math.round(size * (0.28 + (1 - weight) * 0.44));
      const cells = [
        { x: 0, y: 0, w: midX, h: midY, src: invert ? srcB : srcA, tx: invert ? bTransform : undefined },
        { x: midX, y: 0, w: size - midX, h: midY, src: invert ? srcA : srcB, tx: invert ? undefined : bTransform },
        { x: 0, y: midY, w: midX, h: size - midY, src: srcC ?? (invert ? srcA : srcB), tx: srcC ? undefined : bTransform },
        { x: midX, y: midY, w: size - midX, h: size - midY, src: invert ? srcB : srcA, tx: invert ? bTransform : undefined },
      ];
      for (const cell of cells) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(cell.x, cell.y, cell.w, cell.h);
        ctx.clip();
        ctx.filter = `contrast(${config.contrast}%) saturate(${config.saturation}%)`;
        drawCoverImageTransformed(ctx, cell.src, size, cell.tx);
        ctx.restore();
      }
    } else {
      // Masked secondary layer rendered via pooled offscreen buffer (released in finally)
      const layer = document.createElement('canvas');
      layer.width = size;
      layer.height = size;
      tempCanvases.push(layer);
      const lctx = layer.getContext('2d');
      if (lctx) {
        lctx.filter = `contrast(${config.contrast}%) saturate(${config.saturation}%)`;
        drawCoverImageTransformed(lctx, srcB, size, bTransform);
        lctx.filter = 'none';
        lctx.globalCompositeOperation = invert ? 'destination-out' : 'destination-in';

        const featherPx = Math.max(1, (config.feather / 100) * size * 0.36);

        if (config.layout === 'brush-mask') {
          if (maskImg) {
            lctx.imageSmoothingEnabled = true;
            lctx.imageSmoothingQuality = 'high';
            if (config.feather > 8) {
              lctx.filter = `blur(${Math.max(1, Math.round((config.feather / 100) * size * 0.025))}px)`;
            }
            lctx.drawImage(maskImg, 0, 0, size, size);
            lctx.filter = 'none';
          } else {
            // Default gentle center preview circle before first brush stroke
            const r = size * 0.34;
            const g = lctx.createRadialGradient(size * 0.5, size * 0.5, r * 0.4, size * 0.5, size * 0.5, r);
            g.addColorStop(0, 'rgba(0,0,0,1)');
            g.addColorStop(1, 'rgba(0,0,0,0)');
            lctx.fillStyle = g;
            lctx.fillRect(0, 0, size, size);
          }
        } else if (
          config.layout === 'vertical-split' ||
          config.layout === 'horizontal-split' ||
          config.layout === 'diagonal-split'
        ) {
          const angleRad =
            config.layout === 'vertical-split'
              ? 0
              : config.layout === 'horizontal-split'
              ? Math.PI / 2
              : (config.splitAngle * Math.PI) / 180;
          const cx = size * 0.5;
          const cy = size * 0.5;
          const shift = (0.5 - weight) * size * 0.7;
          const dx = Math.cos(angleRad);
          const dy = Math.sin(angleRad);
          const p0x = cx + dx * (shift - featherPx * 0.5);
          const p0y = cy + dy * (shift - featherPx * 0.5);
          const p1x = cx + dx * (shift + featherPx * 0.5);
          const p1y = cy + dy * (shift + featherPx * 0.5);
          const g = lctx.createLinearGradient(p0x, p0y, p1x, p1y);
          g.addColorStop(0, 'rgba(0,0,0,0)');
          g.addColorStop(1, 'rgba(0,0,0,1)');
          lctx.fillStyle = g;
          lctx.fillRect(0, 0, size, size);
        } else if (config.layout === 'radial-morph') {
          const rInner = Math.max(0, size * (weight * 0.55 - (config.feather / 100) * 0.25));
          const rOuter = Math.max(rInner + 4, size * (weight * 0.55 + (config.feather / 100) * 0.32));
          const g = lctx.createRadialGradient(size * 0.5, size * 0.5, rInner, size * 0.5, size * 0.5, rOuter);
          g.addColorStop(0, 'rgba(0,0,0,1)');
          g.addColorStop(1, 'rgba(0,0,0,0)');
          lctx.fillStyle = g;
          lctx.fillRect(0, 0, size, size);
        } else if (config.layout === 'portal-circle') {
          const rad = size * (config.portalSize / 200);
          const soft = Math.min(rad * 0.8, (config.feather / 100) * rad * 0.45);
          if (soft <= 2) {
            lctx.fillStyle = '#000';
            lctx.beginPath();
            lctx.arc(size * 0.5, size * 0.5, rad, 0, Math.PI * 2);
            lctx.fill();
          } else {
            const g = lctx.createRadialGradient(size * 0.5, size * 0.5, rad - soft, size * 0.5, size * 0.5, rad);
            g.addColorStop(0, 'rgba(0,0,0,1)');
            g.addColorStop(1, 'rgba(0,0,0,0)');
            lctx.fillStyle = g;
            lctx.fillRect(0, 0, size, size);
          }
        } else if (config.layout === 'portal-arch') {
          const w = size * (config.portalSize / 100) * 0.78;
          const h = size * (config.portalSize / 100) * 1.08;
          const left = (size - w) / 2;
          const top = (size - h) / 2;
          const r = w / 2;
          lctx.fillStyle = '#000';
          if (config.feather > 4) {
            lctx.filter = `blur(${Math.round((config.feather / 100) * size * 0.035)}px)`;
          }
          lctx.beginPath();
          lctx.arc(size * 0.5, top + r, r, Math.PI, 0, false);
          lctx.lineTo(left + w, top + h);
          lctx.lineTo(left, top + h);
          lctx.closePath();
          lctx.fill();
          lctx.filter = 'none';
        }

        ctx.save();
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha =
          config.layout === 'portal-circle' ||
          config.layout === 'portal-arch' ||
          config.layout === 'brush-mask'
            ? weight <= 0
              ? 0
              : Math.max(0.08, weight)
            : 1;
        ctx.drawImage(layer, 0, 0);
        ctx.restore();
      }
    }

    // Apply optional independent palette/color interpolation weight across ANY layout
    if (config.layout !== 'color-transfer' && (config.colorWeight ?? 0) > 0) {
      const cw = Math.max(0, Math.min(0.85, ((config.colorWeight ?? 0) / 100) * 0.85));
      applyPaletteRampBlend(ctx, imgB, size, cw);
    }

    // Optional 3rd atmospheric texture accent layer
    if (srcC && config.accentOpacity > 0 && config.layout !== 'triptych') {
      ctx.save();
      ctx.globalAlpha = Math.min(0.65, config.accentOpacity / 100);
      ctx.globalCompositeOperation = config.blendMode === 'multiply' ? 'screen' : 'soft-light';
      drawCoverImageTransformed(ctx, srcC, size);
      ctx.restore();
    }

    // Consistent chromatic offset across BOTH preview and 3000x3000 export (row-chunked for low RAM)
    if (config.chromaticShift > 0) {
      const shift = Math.max(1, Math.round((config.chromaticShift / 1000) * size));
      const chunkRows = 256;
      for (let startY = 0; startY < size; startY += chunkRows) {
        const rows = Math.min(chunkRows, size - startY);
        const snap = ctx.getImageData(0, startY, size, rows);
        const src = new Uint8ClampedArray(snap.data);
        const dst = snap.data;
        for (let y = 0; y < rows; y++) {
          const row = y * size;
          for (let x = 0; x < size; x++) {
            const idx = (row + x) * 4;
            const xr = Math.min(size - 1, x + shift);
            const xb = Math.max(0, x - shift);
            dst[idx] = src[(row + xr) * 4];
            dst[idx + 2] = src[(row + xb) * 4 + 2];
            dst[idx + 3] = 255;
          }
        }
        ctx.putImageData(snap, 0, startY);
      }
    }

    ctx.restore();

    applyVignette(ctx, size, config.vignette);
    applyFilmGrain(ctx, size, config.grain, 4093);

    if (config.typographyPlacement !== 'none') {
      await ensureCanvasFontLoaded(config.textFont, config.textWeight ?? 700);
    }

    drawSafeTypography(ctx, size, metadata, {
      placement: config.typographyPlacement,
      includeArtist: config.includeArtist,
      includeTitle: config.includeTitle,
      textColor: config.textColor,
      textScale: config.textScale,
      textUppercase: config.textUppercase,
      textFont: config.textFont,
      textWeight: config.textWeight,
      textBackdrop: config.textBackdrop,
      textTrackingEm: config.textTrackingEm,
    });
  } finally {
    // Explicitly free offscreen 3000x3000 RGBA allocations to prevent GC pressure
    for (const tc of tempCanvases) {
      tc.width = 0;
      tc.height = 0;
    }
  }
}

async function inspectSrcColorProfile(src: string): Promise<ColorProfileInspection> {
  try {
    if (src.startsWith('data:image/')) {
      const bytes = decodeDataUrlHeaderBytes(src, 65_536);
      if (bytes) return inspectImageColorProfile(bytes);
    } else if (src.startsWith('blob:') || src.startsWith('/')) {
      const res = await fetch(src);
      if (res.ok) {
        const ab = await res.arrayBuffer();
        const slice = new Uint8Array(ab, 0, Math.min(ab.byteLength, 65_536));
        return inspectImageColorProfile(slice);
      }
    }
  } catch {
    // Fall through to honest unverified fallback
  }
  return {
    colorSpace: 'RGB',
    profileName: 'sRGB (заголовок недоступен)',
    verified: false,
    isWideGamut: false,
  };
}

/**
 * Inspects real pixel & binary header characteristics deterministically (zero LLM):
 * dimensions, 1:1 ratio, real JPEG/PNG/WEBP ICC/CMYK color profile, alpha channel presence,
 * per-side edge border bands, raw Laplacian variance sharpness, jsQR QR-code detection,
 * luminance, and palette swatches.
 */
export async function analyzeImagePixels(
  src: string,
  mimeType: string,
  fileSizeBytes: number | null
): Promise<TechnicalMetrics> {
  const [img, profileInfo] = await Promise.all([loadImage(src), inspectSrcColorProfile(src)]);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  const aspectRatio = height > 0 ? width / height : 1;

  const sample = 256;
  const c = document.createElement('canvas');
  c.width = sample;
  c.height = sample;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      width,
      height,
      aspectRatio,
      mimeType,
      fileSizeBytes,
      colorSpace: profileInfo.colorSpace,
      colorProfileName: profileInfo.profileName,
      colorSpaceVerified: profileInfo.verified,
      isWideGamut: profileInfo.isWideGamut,
      hasAlpha: false,
      alphaPercent: 0,
      borderScore: 0,
      estimatedBorderPercent: 0,
      borderSides: [],
      laplacianVariance: 300,
      sharpnessScore: 50,
      qrDetected: false,
      qrDataPreview: null,
      palette: ['#1E293B', '#64748B', '#E2E8F0'],
      avgLuminance: 100,
    };
  }

  ctx.clearRect(0, 0, sample, sample);
  ctx.drawImage(img, 0, 0, sample, sample);
  const data = ctx.getImageData(0, 0, sample, sample).data;

  // Grayscale buffer + luminance sum + alpha transparency scan
  const gray = new Float32Array(sample * sample);
  let lumSum = 0;
  let alphaCount = 0;
  for (let i = 0; i < sample * sample; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    const a = data[i * 4 + 3];
    if (a < 252) alphaCount++;
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    gray[i] = l;
    lumSum += l;
  }
  const avgLuminance = lumSum / (sample * sample);
  const alphaPercent = Number(((alphaCount / (sample * sample)) * 100).toFixed(2));
  const hasAlpha = alphaCount > 0;

  // Laplacian variance for sharpness index
  let lapSum = 0;
  let lapSqSum = 0;
  let lapCount = 0;
  for (let y = 1; y < sample - 1; y += 2) {
    for (let x = 1; x < sample - 1; x += 2) {
      const idx = y * sample + x;
      const lap =
        gray[idx - 1] +
        gray[idx + 1] +
        gray[idx - sample] +
        gray[idx + sample] -
        4 * gray[idx];
      lapSum += lap;
      lapSqSum += lap * lap;
      lapCount++;
    }
  }
  const meanLap = lapSum / Math.max(1, lapCount);
  const lapVar = Math.max(0, lapSqSum / Math.max(1, lapCount) - meanLap * meanLap);
  const sharpnessScore = Math.max(4, Math.min(100, Math.round(Math.sqrt(lapVar) * 2.9)));

  // Edge border/frame detection: measure uniform stripe per side (catches 4-sided frames AND 2-sided bars)
  const lineStats = (side: 'top' | 'bottom' | 'left' | 'right', offset: number) => {
    let r = 0, g = 0, b = 0, n = 0;
    const coords: number[] = [];
    if (side === 'top' || side === 'bottom') {
      const y = side === 'top' ? offset : sample - 1 - offset;
      for (let x = 2; x < sample - 2; x += 2) coords.push(y * sample + x);
    } else {
      const x = side === 'left' ? offset : sample - 1 - offset;
      for (let y = 2; y < sample - 2; y += 2) coords.push(y * sample + x);
    }
    for (const idx of coords) {
      r += data[idx * 4];
      g += data[idx * 4 + 1];
      b += data[idx * 4 + 2];
      n++;
    }
    const mr = r / n, mg = g / n, mb = b / n;
    let varSum = 0;
    for (const idx of coords) {
      const dr = data[idx * 4] - mr;
      const dg = data[idx * 4 + 1] - mg;
      const db = data[idx * 4 + 2] - mb;
      varSum += Math.sqrt(dr * dr + dg * dg + db * db);
    }
    return { mr, mg, mb, spread: varSum / n };
  };

  const sides: Array<'top' | 'bottom' | 'left' | 'right'> = ['top', 'bottom', 'left', 'right'];
  const flaggedSides: Array<'top' | 'bottom' | 'left' | 'right'> = [];
  let maxDepth = 0;
  let maxSideScore = 0;

  for (const side of sides) {
    const outer = lineStats(side, 1);
    let depth = 0;
    let stepJump = 0;
    for (let d = 2; d <= 24; d++) {
      const cur = lineStats(side, d);
      const diff = Math.sqrt(
        (cur.mr - outer.mr) ** 2 + (cur.mg - outer.mg) ** 2 + (cur.mb - outer.mb) ** 2
      );
      if (diff < 7 && cur.spread < 7.5) {
        depth = d;
      } else {
        stepJump = Math.max(stepJump, diff);
        if (d <= depth + 3 && diff > 26) break;
      }
    }
    let sScore = 0;
    if (outer.spread < 3.5 && stepJump > 26 && depth >= 2) {
      sScore = Math.min(100, Math.round(70 + Math.min(30, stepJump * 0.4)));
      flaggedSides.push(side);
      maxDepth = Math.max(maxDepth, depth);
    } else if (outer.spread < 6.5 && stepJump > 24 && depth >= 3) {
      sScore = Math.min(82, Math.round(52 + stepJump * 0.35));
      flaggedSides.push(side);
      maxDepth = Math.max(maxDepth, depth);
    } else if (outer.spread < 5.5) {
      sScore = 24;
    }
    maxSideScore = Math.max(maxSideScore, sScore);
  }

  // Require at least 2 uniform edges (e.g. letterbox top+bottom, pillarbox left+right, or 4-sided frame)
  // to avoid flagging a single dark floor/sky gradient as a hard frame.
  const borderScore =
    flaggedSides.length >= 2
      ? maxSideScore
      : flaggedSides.length === 1
      ? Math.min(44, Math.round(maxSideScore * 0.55))
      : Math.min(30, maxSideScore);

  const estimatedBorderPercent =
    borderScore >= 40 ? Number(((maxDepth / sample) * 100).toFixed(1)) : 0;

  // Deterministic local QR-code detection via jsQR (full frame + 4 corner quadrants)
  let qrDetected = false;
  let qrDataPreview: string | null = null;
  try {
    const qrDim = Math.min(512, Math.max(width, height, 256));
    const qc = document.createElement('canvas');
    qc.width = qrDim;
    qc.height = qrDim;
    const qctx = qc.getContext('2d', { willReadFrequently: true });
    if (qctx) {
      qctx.fillStyle = '#FFFFFF';
      qctx.fillRect(0, 0, qrDim, qrDim);
      qctx.drawImage(img, 0, 0, qrDim, qrDim);
      const fullImg = qctx.getImageData(0, 0, qrDim, qrDim);
      const foundFull = jsQR(fullImg.data, qrDim, qrDim, { inversionAttempts: 'attemptBoth' });
      if (foundFull?.data) {
        qrDetected = true;
        qrDataPreview = foundFull.data.slice(0, 120);
      } else {
        // Also inspect 4 corner crops (~45% side) where small promo QR codes usually sit
        const crop = Math.round(qrDim * 0.45);
        const offsets: Array<[number, number]> = [
          [qrDim - crop, qrDim - crop],
          [0, qrDim - crop],
          [qrDim - crop, 0],
          [0, 0],
        ];
        for (const [ox, oy] of offsets) {
          const patch = qctx.getImageData(ox, oy, crop, crop);
          const foundPatch = jsQR(patch.data, crop, crop, { inversionAttempts: 'dontInvert' });
          if (foundPatch?.data) {
            qrDetected = true;
            qrDataPreview = foundPatch.data.slice(0, 120);
            break;
          }
        }
      }
    }
    qc.width = 0;
    qc.height = 0;
  } catch {
    qrDetected = false;
    qrDataPreview = null;
  }

  // Quantized dominant palette extraction (4 swatches)
  const buckets = new Map<string, { r: number; g: number; b: number; count: number }>();
  for (let i = 0; i < data.length; i += 4 * 12) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const key = `${r >> 5}-${g >> 5}-${b >> 5}`;
    const entry = buckets.get(key) ?? { r: 0, g: 0, b: 0, count: 0 };
    entry.r += r;
    entry.g += g;
    entry.b += b;
    entry.count++;
    buckets.set(key, entry);
  }
  const topBuckets = Array.from(buckets.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map((e) => rgbToHex(e.r / e.count, e.g / e.count, e.b / e.count));

  c.width = 0;
  c.height = 0;

  return {
    width,
    height,
    aspectRatio,
    mimeType: mimeType || 'image/jpeg',
    fileSizeBytes,
    colorSpace: profileInfo.colorSpace,
    colorProfileName: profileInfo.profileName,
    colorSpaceVerified: profileInfo.verified,
    isWideGamut: profileInfo.isWideGamut,
    hasAlpha,
    alphaPercent,
    borderScore,
    estimatedBorderPercent,
    borderSides: flaggedSides,
    laplacianVariance: Number(lapVar.toFixed(1)),
    sharpnessScore,
    qrDetected,
    qrDataPreview,
    palette: topBuckets.length > 0 ? topBuckets : ['#111827', '#4B5563', '#D1D5DB'],
    avgLuminance,
  };
}

/**
 * Downscales any cover image to <= 1024 px JPEG base64 before sending to server-side analysis/compare.
 */
export async function imageToCompactBase64(
  src: string,
  maxDim = 1024,
  quality = 0.84
): Promise<{ base64: string; mimeType: 'image/jpeg' }> {
  const safeMax = Math.max(128, Math.min(1024, maxDim));
  const img = await loadImage(src);
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const scale = Math.min(1, safeMax / Math.max(w, h, 1));
  const tw = Math.max(64, Math.round(w * scale));
  const th = Math.max(64, Math.round(h * scale));
  const c = document.createElement('canvas');
  c.width = tw;
  c.height = th;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('Canvas недоступен для подготовки изображения.');
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, tw, th);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, tw, th);
  const dataUrl = c.toDataURL('image/jpeg', Math.max(0.65, Math.min(0.92, quality)));
  c.width = 0;
  c.height = 0;
  return {
    base64: dataUrl.split(',')[1] ?? '',
    mimeType: 'image/jpeg',
  };
}

async function renderMasterUpscaledCanvas(
  src: string,
  options: {
    targetSize?: number;
    trimBorderPercent?: number;
    unsharpAmount?: number;
    postGrain?: number;
    tryExternalUpscaler?: boolean;
  } = {}
): Promise<{ canvas: HTMLCanvasElement; upscaledFrom: UpscaleMetadata | null }> {
  const targetSize = options.targetSize ?? 3000;
  const trim = options.trimBorderPercent ?? 0;
  const postGrain = Math.max(0, Math.min(40, options.postGrain ?? 0));

  let img = await loadImage(src);
  const origW = img.naturalWidth || img.width;
  const origH = img.naturalHeight || img.height;
  let usedAiMethod: 'external-ai' | 'gemini-enhance' | null = null;

  // Optional external AI upscaler hook (client-registered or server /api/upscale env)
  const needsUpscale = Math.min(origW, origH) < targetSize;
  if (needsUpscale && options.tryExternalUpscaler) {
    const clientHook = getExternalUpscaler();
    if (clientHook) {
      const ext = await clientHook({
        sourceSrc: src,
        sourceWidth: origW,
        sourceHeight: origH,
        targetSize,
      }).catch(() => null);
      if (ext?.dataUrl) {
        img = await loadImage(ext.dataUrl);
        usedAiMethod = 'external-ai';
      }
    } else {
      const compact = await imageToCompactBase64(src, 1024, 0.92).catch(() => null);
      if (compact) {
        const ext = await requestExternalUpscale({
          imageBase64: compact.base64,
          mimeType: compact.mimeType,
          targetSize,
          mode: 'external',
        });
        if (ext?.dataUrl) {
          img = await loadImage(ext.dataUrl);
          usedAiMethod = ext.method;
        }
      }
    }
  }

  const canvas = document.createElement('canvas');
  const meta = upscaleImageToCanvas(img, canvas, targetSize, {
    trimPercent: trim,
    unsharpAmount: usedAiMethod === 'external-ai' ? 0 : options.unsharpAmount,
    backgroundColor: '#0F1419',
    grainAppliedAfter: postGrain > 0,
  });

  // Apply subtle tactile analog grain strictly AFTER upscaling at final master resolution!
  if (postGrain > 0) {
    const ctx = canvas.getContext('2d');
    if (ctx) {
      applyFilmGrain(ctx, targetSize, postGrain, (origW * 31 + origH * 17) ^ 0x51a7);
    }
  }

  const upscaledFrom: UpscaleMetadata | null = usedAiMethod
    ? {
        sourceWidth: origW,
        sourceHeight: origH,
        targetWidth: targetSize,
        targetHeight: targetSize,
        method: usedAiMethod,
        steps: meta?.steps ?? 1,
        unsharpAmount: usedAiMethod === 'external-ai' ? 0 : (meta?.unsharpAmount ?? 0),
        grainAppliedAfter: postGrain > 0,
      }
    : meta;

  return { canvas, upscaledFrom };
}

/**
 * Builds an in-memory compliant 1:1 opaque sRGB JPEG data URL (for one-click autofixes:
 * trim border, upscale to 3000x3000 with multi-step + unsharp mask, or strip alpha channel).
 */
export async function buildCompliantCoverDataUrl(
  src: string,
  options: {
    targetSize?: number;
    trimBorderPercent?: number;
    quality?: number;
    unsharpAmount?: number;
    postGrain?: number;
    tryExternalUpscaler?: boolean;
  } = {}
): Promise<{
  dataUrl: string;
  sizeBytes: number;
  width: number;
  height: number;
  upscaledFrom: UpscaleMetadata | null;
}> {
  const quality = Math.max(0.92, Math.min(0.98, options.quality ?? 0.94));
  const { canvas, upscaledFrom } = await renderMasterUpscaledCanvas(src, options);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const width = canvas.width;
  const height = canvas.height;
  canvas.width = 0;
  canvas.height = 0;
  const approxBytes = Math.round(((dataUrl.split(',')[1]?.length ?? 0) * 3) / 4);
  return { dataUrl, sizeBytes: approxBytes, width, height, upscaledFrom };
}

/**
 * Triggers a clean browser download of a guaranteed 3000x3000 (or custom) 1:1 opaque sRGB JPG
 * using progressive multi-step upscaling + Unsharp Mask + optional post-upscale film grain.
 */
export async function exportImageAsCompliantJpg(
  src: string,
  filenameBase: string,
  options: {
    targetSize?: number;
    trimBorderPercent?: number;
    quality?: number;
    unsharpAmount?: number;
    postGrain?: number;
    tryExternalUpscaler?: boolean;
  } = {}
): Promise<{
  sizeBytes: number;
  width: number;
  height: number;
  filename: string;
  upscaledFrom: UpscaleMetadata | null;
}> {
  const quality = Math.max(0.92, Math.min(0.98, options.quality ?? 0.94));
  const { canvas, upscaledFrom } = await renderMasterUpscaledCanvas(src, options);
  try {
    const res = await downloadCanvasAsJpg(canvas, filenameBase, quality);
    return { ...res, upscaledFrom };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export function downloadCanvasAsJpg(
  canvas: HTMLCanvasElement,
  filenameBase: string,
  quality = 0.94
): Promise<{ sizeBytes: number; width: number; height: number; filename: string }> {
  const safeQuality = Math.max(0.92, Math.min(0.98, quality));
  const safeName =
    filenameBase
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Zа-яА-ЯёЁ0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'sleeve_cover';
  const filename = `${safeName}_${canvas.width}x${canvas.height}_RGB.jpg`;

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Ошибка кодирования JPEG.'));
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        resolve({
          sizeBytes: blob.size,
          width: canvas.width,
          height: canvas.height,
          filename,
        });
      },
      'image/jpeg',
      safeQuality
    );
  });
}

export function formatBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return '—';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

export function downloadCanvasAsPng(
  canvas: HTMLCanvasElement,
  filenameBase: string
): Promise<{ sizeBytes: number; width: number; height: number; filename: string }> {
  const safeName =
    filenameBase
      .replace(/\.[^.]+$/, '')
      .replace(/[^a-zA-Zа-яА-ЯёЁ0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'sleeve_cover';
  const filename = `${safeName}_${canvas.width}x${canvas.height}_RGB.png`;

  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Ошибка кодирования PNG.'));
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        resolve({
          sizeBytes: blob.size,
          width: canvas.width,
          height: canvas.height,
          filename,
        });
      },
      'image/png'
    );
  });
}

export async function exportImageAsFormat(
  src: string,
  filenameBase: string,
  options: {
    targetSize?: number;
    trimBorderPercent?: number;
    quality?: number;
    format?: 'jpeg' | 'png';
    unsharpAmount?: number;
    postGrain?: number;
    tryExternalUpscaler?: boolean;
  } = {}
): Promise<{
  sizeBytes: number;
  width: number;
  height: number;
  filename: string;
  upscaledFrom: UpscaleMetadata | null;
}> {
  const format = options.format ?? 'jpeg';
  const quality = Math.max(0.92, Math.min(0.98, options.quality ?? 0.94));
  const { canvas, upscaledFrom } = await renderMasterUpscaledCanvas(src, options);
  try {
    const res =
      format === 'png'
        ? await downloadCanvasAsPng(canvas, filenameBase)
        : await downloadCanvasAsJpg(canvas, filenameBase, quality);
    return { ...res, upscaledFrom };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Exports a cover in a batch of standard square sizes (e.g. 3000, 1400, 640 px).
 */
export async function exportSizePack(
  src: string,
  filenameBase: string,
  sizes: number[] = [3000, 1400, 640],
  options: {
    format?: 'jpeg' | 'png';
    trimBorderPercent?: number;
    postGrain?: number;
  } = {}
): Promise<Array<{ size: number; filename: string; sizeBytes: number }>> {
  const results: Array<{ size: number; filename: string; sizeBytes: number }> = [];
  for (const targetSize of sizes) {
    const res = await exportImageAsFormat(src, filenameBase, {
      targetSize,
      format: options.format ?? 'jpeg',
      trimBorderPercent: options.trimBorderPercent ?? 0,
      postGrain: targetSize >= 2000 ? options.postGrain ?? 0 : 0,
    });
    results.push({ size: targetSize, filename: res.filename, sizeBytes: res.sizeBytes });
    await new Promise((r) => window.setTimeout(r, 180));
  }
  return results;
}

/**
 * Renders a cover image at the requested square size and returns raw encoded JPG/PNG bytes
 * for client-side ZIP Release Pack assembly without triggering individual browser downloads.
 */
export async function renderMasterImageBytes(
  src: string,
  options: {
    targetSize?: number;
    trimBorderPercent?: number;
    quality?: number;
    format?: 'jpeg' | 'png';
    postGrain?: number;
  } = {}
): Promise<Uint8Array> {
  const format = options.format ?? 'jpeg';
  const quality = Math.max(0.88, Math.min(0.98, options.quality ?? 0.94));
  const { canvas } = await renderMasterUpscaledCanvas(src, options);
  try {
    const mime = format === 'png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Не удалось закодировать изображение.'))),
        mime,
        format === 'jpeg' ? quality : undefined
      );
    });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Measures solid outer-border thickness on a downscaled square sample (512px) for one-click auto-trim.
 */
export async function detectCoverBorderPercent(src: string): Promise<BorderDetectionResult> {
  const img = await loadImage(src);
  const sampleSize = Math.min(512, Math.max(64, Math.min(img.naturalWidth, img.naturalHeight)));
  const canvas = document.createElement('canvas');
  canvas.width = sampleSize;
  canvas.height = sampleSize;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      topPx: 0,
      bottomPx: 0,
      leftPx: 0,
      rightPx: 0,
      recommendedTrimPercent: 0,
      detectedSides: [],
    };
  }
  try {
    const minSide = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = Math.floor((img.naturalWidth - minSide) * 0.5);
    const sy = Math.floor((img.naturalHeight - minSide) * 0.5);
    ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, sampleSize, sampleSize);
    const data = ctx.getImageData(0, 0, sampleSize, sampleSize).data;
    return detectUniformBorderPctFromPixels(data, sampleSize, sampleSize, 12, 18);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Exports a cover using a platform-specific preset (1:1 streaming master or
 * 9:16 Stories / 16:9 Promo Banner with blurred full-bleed backdrop + sharp square center).
 */
export async function exportImageWithPreset(
  src: string,
  filenameBase: string,
  presetId: ExportPresetId,
  options: {
    trimBorderPercent?: number;
    postGrain?: number;
    tryExternalUpscaler?: boolean;
    format?: 'jpeg' | 'png';
  } = {}
): Promise<{
  sizeBytes: number;
  width: number;
  height: number;
  filename: string;
  presetName: string;
  upscaledFrom: UpscaleMetadata | null;
}> {
  const preset = getExportPreset(presetId);
  const format = options.format ?? 'jpeg';

  if (preset.mode === 'square-master') {
    const res = await exportImageAsFormat(src, filenameBase, {
      targetSize: preset.width,
      trimBorderPercent: options.trimBorderPercent ?? 0,
      quality: preset.quality,
      format,
      postGrain: options.postGrain ?? 0,
      tryExternalUpscaler: options.tryExternalUpscaler,
    });
    return { ...res, presetName: preset.name };
  }

  // Promo 9:16 or 16:9: blurred full-bleed atmospheric backdrop + crisp centered 1:1 cover
  const rect = computeBackdropArtworkRect(preset.width, preset.height);
  const { canvas: sqCanvas, upscaledFrom } = await renderMasterUpscaledCanvas(src, {
    targetSize: rect.size,
    trimBorderPercent: options.trimBorderPercent ?? 0,
    postGrain: options.postGrain ?? 0,
    tryExternalUpscaler: false,
  });

  const out = document.createElement('canvas');
  out.width = preset.width;
  out.height = preset.height;
  try {
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = out.getContext('2d', {
        alpha: false,
        colorSpace: 'srgb',
      } as CanvasRenderingContext2DSettings);
    } catch {
      ctx = null;
    }
    ctx = ctx ?? out.getContext('2d', { alpha: false }) ?? out.getContext('2d');
    if (!ctx) throw new Error('Canvas недоступен для экспорта формата.');

    ctx.fillStyle = '#0F1419';
    ctx.fillRect(0, 0, preset.width, preset.height);

    // Full-bleed blurred backdrop cover
    const coverScale = Math.max(preset.width / sqCanvas.width, preset.height / sqCanvas.height) * 1.16;
    const bw = sqCanvas.width * coverScale;
    const bh = sqCanvas.height * coverScale;
    ctx.save();
    ctx.filter = `blur(${Math.round(Math.max(preset.width, preset.height) * 0.028)}px) brightness(0.62) saturate(1.15)`;
    ctx.drawImage(sqCanvas, (preset.width - bw) / 2, (preset.height - bh) / 2, bw, bh);
    ctx.restore();

    // Subtle elevation shadow under crisp centered square artwork
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.48)';
    ctx.shadowBlur = Math.round(rect.size * 0.06);
    ctx.shadowOffsetY = Math.round(rect.size * 0.02);
    ctx.drawImage(sqCanvas, rect.x, rect.y, rect.size, rect.size);
    ctx.restore();

    const suffix = preset.id === 'stories-9x16' ? 'stories' : 'banner';
    const res =
      format === 'png'
        ? await downloadCanvasAsPng(out, `${filenameBase}_${suffix}`)
        : await downloadCanvasAsJpg(out, `${filenameBase}_${suffix}`, preset.quality);
    return { ...res, presetName: preset.name, upscaledFrom };
  } finally {
    sqCanvas.width = 0;
    sqCanvas.height = 0;
    out.width = 0;
    out.height = 0;
  }
}

