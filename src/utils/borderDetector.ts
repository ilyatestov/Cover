/**
 * Deterministic uniform outer-border thickness detector for 1:1 album covers.
 * Scans inward from all 4 sides and measures flat single-color frames so one-click
 * auto-fix trims exact borders without manual slider guessing.
 */

export interface BorderDetectionResult {
  topPx: number;
  bottomPx: number;
  leftPx: number;
  rightPx: number;
  /** Recommended symmetric trim percent (0..12) covering detected uniform edges */
  recommendedTrimPercent: number;
  /** Which edges carry a solid uniform strip >= 3px */
  detectedSides: Array<'top' | 'bottom' | 'left' | 'right'>;
}

export function detectUniformBorderPctFromPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  maxScanPct = 12,
  colorTolerance = 16
): BorderDetectionResult {
  if (width < 16 || height < 16 || rgba.length < width * height * 4) {
    return {
      topPx: 0,
      bottomPx: 0,
      leftPx: 0,
      rightPx: 0,
      recommendedTrimPercent: 0,
      detectedSides: [],
    };
  }

  const maxY = Math.max(2, Math.floor((height * maxScanPct) / 100));
  const maxX = Math.max(2, Math.floor((width * maxScanPct) / 100));
  const stepX = Math.max(1, Math.floor(width / 80));
  const stepY = Math.max(1, Math.floor(height / 80));

  const isClose = (idx: number, r: number, g: number, b: number) =>
    Math.abs(rgba[idx] - r) <= colorTolerance &&
    Math.abs(rgba[idx + 1] - g) <= colorTolerance &&
    Math.abs(rgba[idx + 2] - b) <= colorTolerance;

  const isRowUniform = (y: number, r: number, g: number, b: number) => {
    let total = 0;
    let outliers = 0;
    const rowOff = y * width * 4;
    for (let x = 0; x < width; x += stepX) {
      total++;
      if (!isClose(rowOff + x * 4, r, g, b)) outliers++;
    }
    return total > 0 && outliers / total <= 0.05;
  };

  const isColUniform = (x: number, r: number, g: number, b: number) => {
    let total = 0;
    let outliers = 0;
    for (let y = 0; y < height; y += stepY) {
      total++;
      if (!isClose((y * width + x) * 4, r, g, b)) outliers++;
    }
    return total > 0 && outliers / total <= 0.05;
  };

  const sampleEdgeColor = (indices: number[]): [number, number, number] => {
    let r = 0;
    let g = 0;
    let b = 0;
    for (const i of indices) {
      r += rgba[i];
      g += rgba[i + 1];
      b += rgba[i + 2];
    }
    const n = Math.max(1, indices.length);
    return [r / n, g / n, b / n];
  };

  // Sample median-like corner/midpoint pixels on each outer edge
  const [tr, tg, tb] = sampleEdgeColor([
    0,
    Math.floor(width * 0.5) * 4,
    (width - 1) * 4,
  ]);
  const [br, bg, bb] = sampleEdgeColor([
    (height - 1) * width * 4,
    ((height - 1) * width + Math.floor(width * 0.5)) * 4,
    (height * width - 1) * 4,
  ]);
  const [lr, lg, lb] = sampleEdgeColor([
    0,
    Math.floor(height * 0.5) * width * 4,
    (height - 1) * width * 4,
  ]);
  const [rr, rg, rb] = sampleEdgeColor([
    (width - 1) * 4,
    (Math.floor(height * 0.5) * width + width - 1) * 4,
    (height * width - 1) * 4,
  ]);

  let topPx = 0;
  while (topPx < maxY && isRowUniform(topPx, tr, tg, tb)) topPx++;

  let bottomPx = 0;
  while (bottomPx < maxY && isRowUniform(height - 1 - bottomPx, br, bg, bb)) bottomPx++;

  let leftPx = 0;
  while (leftPx < maxX && isColUniform(leftPx, lr, lg, lb)) leftPx++;

  let rightPx = 0;
  while (rightPx < maxX && isColUniform(width - 1 - rightPx, rr, rg, rb)) rightPx++;

  // Guard against completely solid single-color artwork (all 4 sides hit max scan depth)
  if (topPx >= maxY && bottomPx >= maxY && leftPx >= maxX && rightPx >= maxX) {
    return {
      topPx: 0,
      bottomPx: 0,
      leftPx: 0,
      rightPx: 0,
      recommendedTrimPercent: 0,
      detectedSides: [],
    };
  }

  const minBandPx = Math.max(2, Math.round(Math.min(width, height) * 0.008));
  const detectedSides: Array<'top' | 'bottom' | 'left' | 'right'> = [];
  if (topPx >= minBandPx) detectedSides.push('top');
  if (bottomPx >= minBandPx) detectedSides.push('bottom');
  if (leftPx >= minBandPx) detectedSides.push('left');
  if (rightPx >= minBandPx) detectedSides.push('right');

  // Require at least 2 opposite/adjacent solid edges so natural flat sky alone isn't mis-cropped
  if (detectedSides.length < 2) {
    return {
      topPx,
      bottomPx,
      leftPx,
      rightPx,
      recommendedTrimPercent: 0,
      detectedSides,
    };
  }

  const activeThicknesses = [
    topPx >= minBandPx ? topPx / height : 0,
    bottomPx >= minBandPx ? bottomPx / height : 0,
    leftPx >= minBandPx ? leftPx / width : 0,
    rightPx >= minBandPx ? rightPx / width : 0,
  ].filter((v) => v > 0);

  const maxRatio = Math.max(...activeThicknesses);
  // Add tiny +0.4% safety margin to strip anti-aliased inner frame edge
  const pct = Math.min(maxScanPct, Math.ceil((maxRatio * 100 + 0.4) * 2) / 2);

  return {
    topPx,
    bottomPx,
    leftPx,
    rightPx,
    recommendedTrimPercent: pct,
    detectedSides,
  };
}
