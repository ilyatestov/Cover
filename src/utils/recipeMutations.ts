import type { ArtRecipe, ProceduralStyle, PromptMotif } from '../types/cover';

export type SeriesStrategy = 'seed-neighbors' | 'style-matrix' | 'palette-shift';

export const SERIES_STRATEGY_OPTIONS: ReadonlyArray<{
  id: SeriesStrategy;
  label: string;
  hint: string;
}> = [
  { id: 'seed-neighbors', label: 'Вокруг seed', hint: 'Близкие вариации одного стиля' },
  { id: 'style-matrix', label: 'Матрица стилей', hint: 'Разные художественные направления' },
  { id: 'palette-shift', label: 'Сдвиг палитры', hint: 'Контрастные цветовые инверсии и зерно' },
];

const STYLE_POOL: readonly ProceduralStyle[] = [
  'atmosphere',
  'eclipse',
  'chrome',
  'bauhaus',
  'topography',
  'prism',
  'risograph',
];

const MOTIF_POOL: readonly PromptMotif[] = [
  'auto',
  'lighthouse',
  'mountains',
  'moon',
  'city',
  'forest',
  'waves',
  'eye',
  'pyramid',
];

const ALT_PALETTES: ReadonlyArray<[string, string, string, string]> = [
  ['#0B101B', '#1C2C44', '#5A81A8', '#D9E6F2'],
  ['#140A0E', '#4F1424', '#C4384E', '#F4D5C8'],
  ['#0C1311', '#1D3B32', '#528A74', '#DCE9E2'],
  ['#14110B', '#3E301B', '#A37C40', '#F0E4CC'],
  ['#111018', '#33294F', '#7A68A6', '#E4DFF2'],
  ['#0E1013', '#272C33', '#6E7784', '#ECEFF3'],
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function rotatePalette(
  palette: readonly [string, string, string, string],
  shift: number
): [string, string, string, string] {
  const n = 4;
  const s = ((shift % n) + n) % n;
  return [
    palette[s % n],
    palette[(s + 1) % n],
    palette[(s + 2) % n],
    palette[(s + 3) % n],
  ];
}

/**
 * Generates N deterministic ArtRecipe variants from a base recipe using the selected strategy.
 */
export function buildSeriesRecipes(
  base: ArtRecipe,
  count: number,
  strategy: SeriesStrategy,
  baseSeed: number
): ArtRecipe[] {
  const safeCount = Math.max(2, Math.min(12, Math.round(count)));
  const startStyleIdx = Math.max(0, STYLE_POOL.indexOf(base.style));
  const startMotifIdx = base.motif ? Math.max(0, MOTIF_POOL.indexOf(base.motif)) : 0;

  return Array.from({ length: safeCount }, (_, idx) => {
    const seed = (((baseSeed || base.seed || 1001) + (idx + 1) * 1973 + idx * 71) % 999999) + 1;

    if (strategy === 'style-matrix') {
      const style = STYLE_POOL[(startStyleIdx + idx) % STYLE_POOL.length];
      const motif =
        base.motif && base.motif !== 'auto'
          ? idx % 2 === 0
            ? base.motif
            : MOTIF_POOL[(startMotifIdx + idx) % MOTIF_POOL.length]
          : base.motif;
      return {
        ...base,
        seed,
        style,
        motif,
        complexity: clamp(base.complexity + ((idx % 3) - 1), 1, 10),
        focalX: clamp(Number((base.focalX + ((idx % 3) - 1) * 0.08).toFixed(2)), 0.18, 0.82),
        focalY: clamp(Number((base.focalY + (idx % 2 === 0 ? -0.05 : 0.05)).toFixed(2)), 0.18, 0.82),
      };
    }

    if (strategy === 'palette-shift') {
      const palette =
        idx === 0
          ? rotatePalette(base.palette, 1)
          : idx === 1
          ? ([base.palette[0], base.palette[2], base.palette[1], base.palette[3]] as [
              string,
              string,
              string,
              string,
            ])
          : ALT_PALETTES[(seed + idx) % ALT_PALETTES.length];
      return {
        ...base,
        seed,
        palette: [...palette] as [string, string, string, string],
        grain: clamp(base.grain + (idx - Math.floor(safeCount / 2)) * 9, 4, 85),
        contrast: clamp(base.contrast + (idx % 2 === 0 ? 8 : -6), 75, 145),
        vignette: clamp(base.vignette + (idx % 3 - 1) * 12, 0, 95),
      };
    }

    // Default: seed-neighbors (tight exploration around the current concept)
    return {
      ...base,
      seed,
      complexity: clamp(base.complexity + (idx % 3 === 1 ? 1 : idx % 3 === 2 ? -1 : 0), 1, 10),
      grain: clamp(base.grain + ((idx % 4) - 1) * 5, 0, 90),
    };
  });
}

/**
 * Cross-breeds two selected ArtRecipe concepts into intermediate offspring recipes.
 */
export function crossoverRecipes(
  a: ArtRecipe,
  b: ArtRecipe,
  count = 4
): ArtRecipe[] {
  const safeCount = Math.max(2, Math.min(8, Math.round(count)));
  return Array.from({ length: safeCount }, (_, idx) => {
    const t = (idx + 1) / (safeCount + 1); // e.g. 0.2, 0.4, 0.6, 0.8
    const seed =
      ((Math.imul(a.seed || 101, idx + 3) + Math.imul(b.seed || 211, idx + 7) + 997) >>> 0) %
        999999 +
      1;
    const dominant = t < 0.5 ? a : b;
    const palette: [string, string, string, string] = [
      t < 0.5 ? a.palette[0] : b.palette[0],
      idx % 2 === 0 ? a.palette[1] : b.palette[1],
      idx % 2 === 0 ? b.palette[2] : a.palette[2],
      t < 0.5 ? b.palette[3] : a.palette[3],
    ];

    return {
      ...dominant,
      seed,
      style: t < 0.5 ? a.style : b.style,
      motif: t < 0.35 ? a.motif : t > 0.65 ? b.motif : a.motif ?? b.motif,
      palette,
      grain: Math.round(a.grain * (1 - t) + b.grain * t),
      contrast: Math.round(a.contrast * (1 - t) + b.contrast * t),
      complexity: clamp(Math.round(a.complexity * (1 - t) + b.complexity * t), 1, 10),
      vignette: Math.round(a.vignette * (1 - t) + b.vignette * t),
      focalX: Number((a.focalX * (1 - t) + b.focalX * t).toFixed(2)),
      focalY: Number((a.focalY * (1 - t) + b.focalY * t).toFixed(2)),
      generatedImageUrl: null,
      artDirectionNote: `Эволюция ${Math.round((1 - t) * 100)}% A / ${Math.round(t * 100)}% B`,
    };
  });
}
