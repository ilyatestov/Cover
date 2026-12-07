/**
 * Pure RGBA pixel-level pixel-blending kernels for advanced SLEEVE 2.0 Hybrid Studio modes:
 * - luma-matte: reveals layer B inside shadows (or highlights when inverted) of layer A
 * - noise-dissolve: organic film-grain value-noise transition between A and B
 * - frequency-split: preserves low-frequency color/atmosphere from A and high-frequency detail/texture from B
 */

function smoothstep(edge0: number, edge1: number, x: number): number {
  const denom = edge1 - edge0;
  if (Math.abs(denom) < 1e-6) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / denom));
  return t * t * (3 - 2 * t);
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

/**
 * Reveals layer B in shadows (invert=false) or highlights (invert=true) of layer A.
 * Writes directly into `targetA` and guarantees opaque alpha (255, sRGB compliant).
 */
export function applyLumaMattePixels(
  targetA: Uint8ClampedArray,
  sourceB: Uint8ClampedArray,
  weight: number,
  feather: number,
  invert: boolean
): void {
  const w = Math.max(0, Math.min(1, weight));
  if (w <= 0) {
    for (let i = 3; i < targetA.length; i += 4) targetA[i] = 255;
    return;
  }
  const softness = 0.06 + Math.max(0, Math.min(1, feather)) * 0.42;
  const pivot = 0.52;
  const len = Math.min(targetA.length, sourceB.length);

  for (let i = 0; i < len; i += 4) {
    const luma =
      (0.2126 * targetA[i] + 0.7152 * targetA[i + 1] + 0.0722 * targetA[i + 2]) / 255;
    const signal = invert ? luma : 1 - luma;
    const mask = smoothstep(pivot - softness, pivot + softness, signal) * w;
    const inv = 1 - mask;
    targetA[i] = clampByte(targetA[i] * inv + sourceB[i] * mask);
    targetA[i + 1] = clampByte(targetA[i + 1] * inv + sourceB[i + 1] * mask);
    targetA[i + 2] = clampByte(targetA[i + 2] * inv + sourceB[i + 2] * mask);
    targetA[i + 3] = 255;
  }
}

/** Fast deterministic 2D hash value noise in [0, 1] */
function hash2d(ix: number, iy: number, seed: number): number {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2d(x: number, y: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2d(ix, iy, seed);
  const b = hash2d(ix + 1, iy, seed);
  const c = hash2d(ix, iy + 1, seed);
  const d = hash2d(ix + 1, iy + 1, seed);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

/**
 * Organic multi-octave noise dissolve mask transitioning between A and B.
 * Angle rotates the directional bias; feather widens the dissolved frontier.
 */
export function applyNoiseDissolvePixels(
  targetA: Uint8ClampedArray,
  sourceB: Uint8ClampedArray,
  width: number,
  height: number,
  weight: number,
  feather: number,
  angleDeg: number,
  invert: boolean,
  seed = 137
): void {
  const w = Math.max(0, Math.min(1, weight));
  if (w <= 0) {
    for (let i = 3; i < targetA.length; i += 4) targetA[i] = 255;
    return;
  }
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const edge = 0.04 + Math.max(0, Math.min(1, feather)) * 0.36;
  const invW = 1 / Math.max(1, width);
  const invH = 1 / Math.max(1, height);
  // Map weight 0..1 to threshold covering full field cleanly
  const threshold = 1 - w;

  for (let y = 0; y < height; y++) {
    const ny = y * invH;
    for (let x = 0; x < width; x++) {
      const nx = x * invW;
      // Two octaves of smooth organic noise + gentle directional gradient
      const n1 = valueNoise2d(nx * 7.5, ny * 7.5, seed);
      const n2 = valueNoise2d(nx * 22.0, ny * 22.0, seed + 19);
      const dir = ((nx - 0.5) * cos + (ny - 0.5) * sin) * 0.35 + 0.5;
      const field = n1 * 0.52 + n2 * 0.23 + dir * 0.25;
      const sample = invert ? 1 - field : field;
      const mask = smoothstep(threshold - edge, threshold + edge, sample);
      const inv = 1 - mask;
      const idx = (y * width + x) * 4;
      targetA[idx] = clampByte(targetA[idx] * inv + sourceB[idx] * mask);
      targetA[idx + 1] = clampByte(targetA[idx + 1] * inv + sourceB[idx + 1] * mask);
      targetA[idx + 2] = clampByte(targetA[idx + 2] * inv + sourceB[idx + 2] * mask);
      targetA[idx + 3] = 255;
    }
  }
}

/**
 * Frequency separation composite: combines low-frequency color/atmosphere from `baseA`
 * with high-frequency detail (`sourceB - blurB`) extracted from `sourceB`.
 * When `invert` is true, keeps structure/detail from A and transfers atmosphere from B.
 */
export function applyFrequencySplitPixels(
  targetA: Uint8ClampedArray,
  sourceB: Uint8ClampedArray,
  blurredB: Uint8ClampedArray,
  blurredA: Uint8ClampedArray,
  weight: number,
  detailBoost: number,
  invert: boolean
): void {
  const w = Math.max(0, Math.min(1, weight));
  if (w <= 0) {
    for (let i = 3; i < targetA.length; i += 4) targetA[i] = 255;
    return;
  }
  const gain = 0.8 + Math.max(0, Math.min(1, detailBoost)) * 1.1;
  const len = Math.min(targetA.length, sourceB.length, blurredB.length, blurredA.length);

  for (let i = 0; i < len; i += 4) {
    for (let c = 0; c < 3; c++) {
      const k = i + c;
      if (!invert) {
        // Low freq from A (smoothed softly by weight) + High freq texture from B
        const lowA = targetA[k] * (1 - w * 0.55) + blurredA[k] * (w * 0.55);
        const highB = (sourceB[k] - blurredB[k]) * gain * w;
        targetA[k] = clampByte(lowA + highB);
      } else {
        // Low freq atmosphere from B + High freq edges from A
        const lowMix = targetA[k] * (1 - w) + blurredB[k] * w;
        const highA = (targetA[k] - blurredA[k]) * gain * w;
        targetA[k] = clampByte(lowMix + highA);
      }
    }
    targetA[i + 3] = 255;
  }
}
