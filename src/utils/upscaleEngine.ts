import type { UpscaleMetadata } from '../types/cover';

/**
 * Pluggable hook interface for an external AI upscaler (e.g. Real-ESRGAN, SwinIR,
 * Topaz, or custom HTTP worker via /api/upscale).
 */
export interface ExternalUpscalerRequest {
  sourceSrc: string;
  sourceWidth: number;
  sourceHeight: number;
  targetSize: number;
}

export interface ExternalUpscalerResult {
  dataUrl: string;
  width?: number;
  height?: number;
}

export type ExternalUpscalerHook = (
  req: ExternalUpscalerRequest
) => Promise<ExternalUpscalerResult | null>;

let registeredExternalUpscaler: ExternalUpscalerHook | null = null;

/**
 * Registers a custom client- or server-backed AI upscaler hook.
 * Returning null falls back automatically to the built-in multi-step + unsharp mask pipeline.
 */
export function registerExternalUpscaler(hook: ExternalUpscalerHook | null): void {
  registeredExternalUpscaler = hook;
}

export function getExternalUpscaler(): ExternalUpscalerHook | null {
  return registeredExternalUpscaler;
}

/**
 * Computes progressive intermediate square sizes so each resize step stays <= maxFactor
 * (prevents single-pass bilinear mushiness when scaling e.g. 768px -> 3000px).
 */
export function computeUpscaleSteps(
  sourceSize: number,
  targetSize: number,
  maxFactor = 1.58
): number[] {
  const safeSrc = Math.max(1, Math.round(sourceSize));
  const safeDst = Math.max(1, Math.round(targetSize));
  if (safeSrc >= safeDst) return [safeDst];

  const steps: number[] = [];
  let current = safeSrc;
  const factor = Math.max(1.15, Math.min(2.0, maxFactor));

  while (current * factor < safeDst) {
    current = Math.round(current * factor);
    steps.push(current);
    if (steps.length >= 10) break;
  }
  steps.push(safeDst);
  return steps;
}

/**
 * Fast separable box-blur pass (2 iterations approximate Gaussian cleanly)
 * over RGB channels of an RGBA Uint8ClampedArray for Unsharp Mask.
 */
function boxBlurHorizontal(
  src: Uint8ClampedArray,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(1, Math.min(6, Math.round(radius)));
  const inv = 1 / (r * 2 + 1);

  for (let y = 0; y < height; y++) {
    const rowOff = y * width;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    // Seed accumulator for x = 0 with clamped left edge
    const firstIdx = rowOff * 4;
    sumR = src[firstIdx] * (r + 1);
    sumG = src[firstIdx + 1] * (r + 1);
    sumB = src[firstIdx + 2] * (r + 1);
    for (let k = 1; k <= r; k++) {
      const idx = (rowOff + Math.min(width - 1, k)) * 4;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
    }

    for (let x = 0; x < width; x++) {
      const out = (rowOff + x) * 3;
      dst[out] = sumR * inv;
      dst[out + 1] = sumG * inv;
      dst[out + 2] = sumB * inv;

      const removeX = Math.max(0, x - r);
      const addX = Math.min(width - 1, x + r + 1);
      const rIdx = (rowOff + removeX) * 4;
      const aIdx = (rowOff + addX) * 4;
      sumR += src[aIdx] - src[rIdx];
      sumG += src[aIdx + 1] - src[rIdx + 1];
      sumB += src[aIdx + 2] - src[rIdx + 2];
    }
  }
}

function boxBlurVertical(
  src: Float32Array,
  dst: Float32Array,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.max(1, Math.min(6, Math.round(radius)));
  const inv = 1 / (r * 2 + 1);

  for (let x = 0; x < width; x++) {
    let sumR = src[x * 3] * (r + 1);
    let sumG = src[x * 3 + 1] * (r + 1);
    let sumB = src[x * 3 + 2] * (r + 1);

    for (let k = 1; k <= r; k++) {
      const idx = (Math.min(height - 1, k) * width + x) * 3;
      sumR += src[idx];
      sumG += src[idx + 1];
      sumB += src[idx + 2];
    }

    for (let y = 0; y < height; y++) {
      const out = (y * width + x) * 3;
      dst[out] = sumR * inv;
      dst[out + 1] = sumG * inv;
      dst[out + 2] = sumB * inv;

      const removeY = Math.max(0, y - r);
      const addY = Math.min(height - 1, y + r + 1);
      const rIdx = (removeY * width + x) * 3;
      const aIdx = (addY * width + x) * 3;
      sumR += src[aIdx] - src[rIdx];
      sumG += src[aIdx + 1] - src[rIdx + 1];
      sumB += src[aIdx + 2] - src[rIdx + 2];
    }
  }
}

/**
 * Pure Unsharp Mask implementation on an RGBA pixel buffer (mutates `pixels` in place).
 * Also forces alpha = 255 to guarantee opaque RGB output before JPEG encoding.
 */
export function applyUnsharpMaskPixels(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  options: { amount?: number; radius?: number; threshold?: number } = {}
): void {
  const amount = Math.max(0, Math.min(2.0, options.amount ?? 0.55));
  const radius = Math.max(1, Math.min(4, Math.round(options.radius ?? 1)));
  const threshold = Math.max(0, Math.min(40, options.threshold ?? 4));
  const total = width * height;
  if (total === 0 || amount <= 0.001) return;

  const tmp = new Float32Array(total * 3);
  const blurred = new Float32Array(total * 3);

  boxBlurHorizontal(pixels, tmp, width, height, radius);
  boxBlurVertical(tmp, blurred, width, height, radius);

  for (let i = 0; i < total; i++) {
    const p = i * 4;
    const b = i * 3;

    const dr = pixels[p] - blurred[b];
    const dg = pixels[p + 1] - blurred[b + 1];
    const db = pixels[p + 2] - blurred[b + 2];

    // Luminance edge difference check avoids amplifying flat gradient noise
    const lumDiff = Math.abs(0.299 * dr + 0.587 * dg + 0.114 * db);
    if (lumDiff > threshold) {
      pixels[p] = Math.max(0, Math.min(255, Math.round(pixels[p] + dr * amount)));
      pixels[p + 1] = Math.max(0, Math.min(255, Math.round(pixels[p + 1] + dg * amount)));
      pixels[p + 2] = Math.max(0, Math.min(255, Math.round(pixels[p + 2] + db * amount)));
    }
    pixels[p + 3] = 255;
  }
}

/**
 * Progressive multi-step canvas upscale with Unsharp Mask applied at target resolution.
 * Guarantees an opaque sRGB canvas without alpha channel.
 */
export function upscaleImageToCanvas(
  img: HTMLImageElement,
  targetCanvas: HTMLCanvasElement,
  targetSize: number,
  options: {
    trimPercent?: number;
    unsharpAmount?: number;
    unsharpRadius?: number;
    unsharpThreshold?: number;
    backgroundColor?: string;
    grainAppliedAfter?: boolean;
  } = {}
): UpscaleMetadata | null {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return null;

  const trimPercent = Math.max(0, Math.min(20, options.trimPercent ?? 0));
  const baseSide = Math.min(iw, ih);
  const trimPx = (baseSide * trimPercent) / 100;
  const cropSide = Math.max(16, Math.round(baseSide - trimPx * 2));
  const sx = (iw - cropSide) / 2;
  const sy = (ih - cropSide) / 2;
  const bg = options.backgroundColor ?? '#0F1419';

  targetCanvas.width = targetSize;
  targetCanvas.height = targetSize;
  let outCtx: CanvasRenderingContext2D | null = null;
  try {
    outCtx = targetCanvas.getContext('2d', {
      willReadFrequently: true,
      alpha: false,
      colorSpace: 'srgb',
    } as CanvasRenderingContext2DSettings);
  } catch {
    outCtx = null;
  }
  outCtx =
    outCtx ??
    targetCanvas.getContext('2d', { willReadFrequently: true, alpha: false }) ??
    targetCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) return null;

  outCtx.fillStyle = bg;
  outCtx.fillRect(0, 0, targetSize, targetSize);

  const needsUpscale = cropSide < targetSize;
  const steps = computeUpscaleSteps(cropSide, targetSize, 1.58);

  if (!needsUpscale || steps.length <= 1) {
    outCtx.imageSmoothingEnabled = true;
    outCtx.imageSmoothingQuality = 'high';
    outCtx.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, targetSize, targetSize);
    return needsUpscale
      ? {
          sourceWidth: iw,
          sourceHeight: ih,
          targetWidth: targetSize,
          targetHeight: targetSize,
          method: 'multi-step-unsharp',
          steps: 1,
          unsharpAmount: 0,
          grainAppliedAfter: Boolean(options.grainAppliedAfter),
        }
      : null;
  }

  // First extract exact opaque 1:1 cropped source
  let currentCanvas = document.createElement('canvas');
  currentCanvas.width = cropSide;
  currentCanvas.height = cropSide;
  const c0 = currentCanvas.getContext('2d');
  if (!c0) return null;
  c0.fillStyle = bg;
  c0.fillRect(0, 0, cropSide, cropSide);
  c0.drawImage(img, sx, sy, cropSide, cropSide, 0, 0, cropSide, cropSide);

  // Step-by-step high-quality bicubic/Lanczos-like browser interpolation
  for (let i = 0; i < steps.length; i++) {
    const nextSize = steps[i];
    const isLast = i === steps.length - 1;
    const nextCanvas = isLast ? targetCanvas : document.createElement('canvas');
    if (!isLast) {
      nextCanvas.width = nextSize;
      nextCanvas.height = nextSize;
    }
    const nctx = isLast ? outCtx : nextCanvas.getContext('2d');
    if (!nctx) break;
    nctx.fillStyle = bg;
    nctx.fillRect(0, 0, nextSize, nextSize);
    nctx.imageSmoothingEnabled = true;
    nctx.imageSmoothingQuality = 'high';
    nctx.drawImage(currentCanvas, 0, 0, currentCanvas.width, currentCanvas.height, 0, 0, nextSize, nextSize);

    if (!isLast) {
      // Release previous buffer memory promptly for 3000x3000 exports
      currentCanvas.width = 0;
      currentCanvas.height = 0;
      currentCanvas = nextCanvas;
    } else {
      currentCanvas.width = 0;
      currentCanvas.height = 0;
    }
  }

  // Scale ratio determines adaptive Unsharp Mask intensity (stronger for 768->3000, gentler for 1500->3000)
  const ratio = targetSize / Math.max(1, cropSide);
  const autoAmount = ratio >= 3.2 ? 0.68 : ratio >= 2.0 ? 0.52 : 0.36;
  const unsharpAmount = options.unsharpAmount ?? autoAmount;
  const unsharpRadius = options.unsharpRadius ?? (ratio >= 2.8 && targetSize >= 2000 ? 2 : 1);
  const unsharpThreshold = options.unsharpThreshold ?? 4;

  if (unsharpAmount > 0.01) {
    try {
      const imgData = outCtx.getImageData(0, 0, targetSize, targetSize);
      applyUnsharpMaskPixels(imgData.data, targetSize, targetSize, {
        amount: unsharpAmount,
        radius: unsharpRadius,
        threshold: unsharpThreshold,
      });
      outCtx.putImageData(imgData, 0, 0);
    } catch {
      // Canvas tainted or low memory — keep clean multi-step upscaled pixels
    }
  }

  return {
    sourceWidth: iw,
    sourceHeight: ih,
    targetWidth: targetSize,
    targetHeight: targetSize,
    method: 'multi-step-unsharp',
    steps: steps.length,
    unsharpAmount: Number(unsharpAmount.toFixed(2)),
    grainAppliedAfter: Boolean(options.grainAppliedAfter),
  };
}
