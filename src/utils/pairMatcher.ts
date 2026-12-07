import type { CoverAsset, HybridLayout, SafeBlendMode } from '../types/cover';

export interface PairSuggestion {
  primaryId: string;
  secondaryId: string;
  score: number;
  recommendedLayout: HybridLayout;
  recommendedBlendMode: SafeBlendMode;
  recommendedBalance: number;
  reason: string;
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const r = (parseInt(full.slice(0, 2), 16) || 0) / 255;
  const g = (parseInt(full.slice(2, 4), 16) || 0) / 255;
  const b = (parseInt(full.slice(4, 6), 16) || 0) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / d + 2) * 60;
  else h = ((r - g) / d + 4) * 60;
  return { h, s, l };
}

/**
 * Ranks all distinct library cover pairs offline using dominant palette hue complementarity,
 * luminance contrast, and Laplacian sharpness — returning the strongest creative mashup pairings.
 */
export function suggestHybridPairs(
  covers: readonly CoverAsset[],
  topN = 3
): PairSuggestion[] {
  const ready = covers.filter((c) => c.metrics && c.metrics.palette.length > 0);
  if (ready.length < 2) return [];

  const suggestions: PairSuggestion[] = [];

  for (let i = 0; i < ready.length; i++) {
    for (let j = i + 1; j < ready.length; j++) {
      const a = ready[i];
      const b = ready[j];
      const mA = a.metrics!;
      const mB = b.metrics!;

      // Pick the most chromatic swatch when available for meaningful hue diff
      const pickAccent = (palette: string[]) =>
        palette
          .map((hex) => hexToHsl(hex))
          .sort((x, y) => y.s - x.s)[0] ?? { h: 0, s: 0, l: 0.5 };

      const hslA = pickAccent(mA.palette);
      const hslB = pickAccent(mB.palette);

      const rawHue = Math.abs(hslA.h - hslB.h);
      const hueDiff = Math.min(rawHue, 360 - rawHue); // 0..180
      const satFactor = Math.min(1, (hslA.s + hslB.s) * 0.9 + 0.25);
      const colorScore = (1 - Math.abs(hueDiff - 145) / 145) * 40 * satFactor;

      const lumDiff = Math.abs(mA.avgLuminance - mB.avgLuminance) / 255; // 0..1
      const contrastScore = Math.min(1, lumDiff * 2.4) * 32;

      const sharpDiff = Math.abs(mA.sharpnessScore - mB.sharpnessScore);
      const sharpQuality = ((mA.sharpnessScore + mB.sharpnessScore) / 200) * 20;
      const textureBonus = sharpDiff >= 25 ? 8 : 3;

      const score = Math.max(
        1,
        Math.min(99, Math.round(colorScore + contrastScore + sharpQuality + textureBonus))
      );

      // Put darker/more atmospheric base as primary when pairing with brighter/sharper detail
      const swapOrder = mA.avgLuminance > mB.avgLuminance + 28;
      const primary = swapOrder ? b : a;
      const secondary = swapOrder ? a : b;

      let recommendedLayout: HybridLayout = 'double-exposure';
      let recommendedBlendMode: SafeBlendMode = 'screen';
      let recommendedBalance = 52;
      let reason = 'Сбалансированный контраст — мягкая двойная экспозиция';

      if (sharpDiff >= 32) {
        recommendedLayout = 'frequency-split';
        recommendedBlendMode = 'overlay';
        recommendedBalance = 58;
        reason = 'Разная фактура — атмосфера A + резкие детали B';
      } else if (lumDiff >= 0.22) {
        recommendedLayout = 'luma-matte';
        recommendedBlendMode = 'screen';
        recommendedBalance = 62;
        reason = 'Выраженный контраст свет/тень — проявление B по яркости';
      } else if (hueDiff >= 105 && satFactor >= 0.45) {
        recommendedLayout = 'color-transfer';
        recommendedBlendMode = 'soft-light';
        recommendedBalance = 55;
        reason = 'Комплементарные оттенки — выразительный перенос палитры';
      } else if (mA.sharpnessScore > 65 && mB.sharpnessScore > 65) {
        recommendedLayout = 'noise-dissolve';
        recommendedBlendMode = 'lighten';
        recommendedBalance = 50;
        reason = 'Оба кадра детальные — органичный плёночный переход';
      }

      suggestions.push({
        primaryId: primary.id,
        secondaryId: secondary.id,
        score,
        recommendedLayout,
        recommendedBlendMode,
        recommendedBalance,
        reason,
      });
    }
  }

  return suggestions.sort((x, y) => y.score - x.score).slice(0, Math.max(1, topN));
}
