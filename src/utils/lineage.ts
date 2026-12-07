import type { CoverAsset, HybridConfig, ReleaseMetadata } from '../types/cover';
import { evaluateCoverModeration } from './coverRules';

export interface NormalizedReferenceWeights {
  a: number;
  b: number;
  c: number;
}

/**
 * Normalizes raw reference weights (A structure base, B secondary balance 0..100,
 * optional C accent 0..60) into exact integer percentages summing to 100.
 */
export function normalizeReferenceWeights(
  balanceB: number,
  accentC: number,
  hasAccent: boolean
): NormalizedReferenceWeights {
  const safeB = Math.max(0, Math.min(100, Number.isFinite(balanceB) ? balanceB : 50));
  const rawC = hasAccent ? Math.max(0, Math.min(60, Number.isFinite(accentC) ? accentC : 0)) : 0;

  // Keep raw proportions: A = 100 - B, B = B, C = rawC
  const rawA = 100 - safeB;
  const total = rawA + safeB + rawC;
  if (total <= 0) return { a: 50, b: 50, c: 0 };

  const exactA = (rawA / total) * 100;
  const exactB = (safeB / total) * 100;
  const exactC = hasAccent ? (rawC / total) * 100 : 0;

  let a = Math.round(exactA);
  let b = Math.round(exactB);
  let c = hasAccent ? Math.round(exactC) : 0;

  // Adjust largest rounding residual so a + b + c === 100 strictly
  const diff = 100 - (a + b + c);
  if (diff !== 0) {
    const residuals = [
      { key: 'a' as const, err: exactA - a },
      { key: 'b' as const, err: exactB - b },
      ...(hasAccent ? [{ key: 'c' as const, err: exactC - c }] : []),
    ].sort((x, y) => (diff > 0 ? y.err - x.err : x.err - y.err));

    const target = residuals[0].key;
    if (target === 'a') a += diff;
    else if (target === 'b') b += diff;
    else c += diff;
  }

  return { a, b, c };
}

export interface InterpolationStep {
  index: number;
  t: number; // 0..1
  label: string;
  config: HybridConfig;
}

/**
 * Builds deterministic intermediate HybridConfig states "between" A (t=0) and B (t=1),
 * smoothly interpolating structure balance, independent color pull, and portal weight.
 */
export function buildInterpolationSteps(
  baseConfig: HybridConfig,
  count = 5
): InterpolationStep[] {
  const safeCount = Math.max(2, Math.min(7, Math.round(count)));
  const maxColor = Math.max(0, Math.min(100, baseConfig.colorWeight ?? 0));
  const steps: InterpolationStep[] = [];

  for (let i = 0; i < safeCount; i++) {
    const t = i / (safeCount - 1);
    const pct = Math.round(t * 100);
    const balance = Math.round(t * 100);
    const colorWeight =
      baseConfig.layout === 'color-transfer'
        ? pct
        : maxColor > 0
        ? Math.round(maxColor * t)
        : Math.round(t * 28);
    const portalSize = Math.round(30 + t * 44);
    const label =
      pct === 0 ? '100% A' : pct === 100 ? '100% B' : `${100 - pct}/${pct}`;

    steps.push({
      index: i,
      t,
      label,
      config: {
        ...baseConfig,
        balance,
        colorWeight,
        portalSize:
          baseConfig.layout === 'portal-circle' || baseConfig.layout === 'portal-arch'
            ? portalSize
            : baseConfig.portalSize,
      },
    });
  }

  return steps;
}

function readParentIds(cover: CoverAsset | undefined): string[] {
  if (!cover) return [];
  if (Array.isArray(cover.parentIds) && cover.parentIds.length > 0) return cover.parentIds;
  if (Array.isArray(cover.parents) && cover.parents.length > 0) return cover.parents;
  return [];
}

/**
 * Resolves direct and transitive parent covers (cycle-safe BFS).
 */
export function getCoverAncestors(
  coverId: string,
  covers: readonly CoverAsset[]
): { direct: CoverAsset[]; transitive: CoverAsset[]; missingParentIds: string[] } {
  const byId = new Map(covers.map((c) => [c.id, c]));
  const root = byId.get(coverId);
  const rootParents = readParentIds(root);
  if (!root || rootParents.length === 0) {
    return { direct: [], transitive: [], missingParentIds: [] };
  }

  const direct: CoverAsset[] = [];
  const missingParentIds: string[] = [];
  const visited = new Set<string>([coverId]);
  const queue: string[] = [];

  for (const pid of rootParents) {
    if (!pid || visited.has(pid)) continue;
    const found = byId.get(pid);
    if (found) {
      direct.push(found);
      visited.add(pid);
      queue.push(pid);
    } else {
      missingParentIds.push(pid);
    }
  }

  const transitive: CoverAsset[] = [];
  while (queue.length > 0) {
    const curId = queue.shift()!;
    const cur = byId.get(curId);
    const curParents = readParentIds(cur);
    if (curParents.length === 0) continue;
    for (const pid of curParents) {
      if (!pid || visited.has(pid)) continue;
      visited.add(pid);
      const found = byId.get(pid);
      if (found) {
        transitive.push(found);
        queue.push(pid);
      }
    }
  }

  return { direct, transitive, missingParentIds };
}

/**
 * Finds covers created directly from the given cover ID.
 */
export function getCoverDescendants(
  coverId: string,
  covers: readonly CoverAsset[]
): CoverAsset[] {
  return covers.filter((c) => c.id !== coverId && readParentIds(c).includes(coverId));
}

export interface MetadataDiffRow {
  label: string;
  valueA: string;
  valueB: string;
  differs: boolean;
}

const SOURCE_LABELS: Record<CoverAsset['source'], string> = {
  seed: 'Пример',
  upload: 'Загружена',
  generated: 'Генерация',
  hybrid: 'Гибрид',
};

/**
 * Builds a concise side-by-side comparison of technical, provenance, and rule metadata for two covers.
 */
export function buildMetadataDiff(
  coverA: CoverAsset,
  coverB: CoverAsset,
  metadata: ReleaseMetadata
): MetadataDiffRow[] {
  const repA = evaluateCoverModeration(coverA, metadata);
  const repB = evaluateCoverModeration(coverB, metadata);

  const fmtDim = (c: CoverAsset) =>
    c.metrics ? `${c.metrics.width}×${c.metrics.height}` : '—';
  const fmtSharp = (c: CoverAsset) =>
    c.metrics ? `${Math.round(c.metrics.sharpnessScore)}/100` : '—';
  const fmtSeed = (c: CoverAsset) =>
    typeof c.seed === 'number' ? `#${c.seed}` : '—';
  const fmtParents = (c: CoverAsset) => {
    const count = readParentIds(c).length;
    return count > 0 ? `${count} исх.` : 'Нет';
  };
  const fmtPrompt = (c: CoverAsset) => {
    const p = c.prompt?.trim();
    if (!p) return '—';
    return p.length > 48 ? `${p.slice(0, 47)}…` : p;
  };
  const fmtSource = (c: CoverAsset) => SOURCE_LABELS[c.source] ?? c.source;

  const rows: Array<{ label: string; valueA: string; valueB: string }> = [
    { label: 'Источник', valueA: fmtSource(coverA), valueB: fmtSource(coverB) },
    { label: 'Разрешение', valueA: fmtDim(coverA), valueB: fmtDim(coverB) },
    { label: 'Резкость', valueA: fmtSharp(coverA), valueB: fmtSharp(coverB) },
    {
      label: 'Балл правил',
      valueA: `${repA.score}/100 (${repA.failCount} ош.)`,
      valueB: `${repB.score}/100 (${repB.failCount} ош.)`,
    },
    { label: 'Seed', valueA: fmtSeed(coverA), valueB: fmtSeed(coverB) },
    { label: 'Родители', valueA: fmtParents(coverA), valueB: fmtParents(coverB) },
    { label: 'Промпт / рецепт', valueA: fmtPrompt(coverA), valueB: fmtPrompt(coverB) },
  ];

  return rows.map((r) => ({ ...r, differs: r.valueA !== r.valueB }));
}
