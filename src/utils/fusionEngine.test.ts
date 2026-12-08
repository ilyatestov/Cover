import { describe, expect, it } from 'vitest';
import type { AiFusionReferenceWeight, CoverAsset, HybridConfig } from '../types/cover';
import {
  AI_FUSION_ROLES,
  FUSION_BLEND_MODES,
  FUSION_LAYOUT_PRESETS,
  FUSION_MASK_PRESETS,
  FUSION_TEXTURE_PRESETS,
  MAX_AI_FUSION_REFS,
  MAX_FUSION_LAYERS,
  MIN_FUSION_LAYERS,
  PIXEL_MORPH_STYLES,
  addLayerToDoc,
  applyFusionLayoutPreset,
  buildLocalAiFusionPrompts,
  buildMorphStepFractions,
  clampNumber,
  createImageLayer,
  createInitialFusionDocument,
  createTextureLayer,
  duplicateLayerInDoc,
  fusionDocFromHybridConfig,
  fusionDocumentToCompatHybridConfig,
  moveLayerInDoc,
  normalizeAiFusionWeights,
  removeLayerFromDoc,
  updateLayerInDoc,
} from './fusionEngine';
import { aiFusionPlanBodySchema, blendImagesBodySchema } from '../../shared/schemas';

const SAMPLE_BASE64 = 'A'.repeat(64);

function makeCoverStub(index: number): Pick<CoverAsset, 'id' | 'name'> {
  return { id: `cov-${index}`, name: `Cover ${index}` };
}

describe('fusionEngine constants & registries', () => {
  it('exposes exact expected option counts with unique IDs', () => {
    expect(MIN_FUSION_LAYERS).toBe(2);
    expect(MAX_FUSION_LAYERS).toBe(10);
    expect(MAX_AI_FUSION_REFS).toBe(6);

    expect(FUSION_BLEND_MODES).toHaveLength(12);
    expect(new Set(FUSION_BLEND_MODES.map((m) => m.id)).size).toBe(12);

    expect(FUSION_MASK_PRESETS).toHaveLength(6);
    expect(new Set(FUSION_MASK_PRESETS.map((m) => m.id)).size).toBe(6);

    expect(FUSION_TEXTURE_PRESETS).toHaveLength(6);
    expect(new Set(FUSION_TEXTURE_PRESETS.map((t) => t.id)).size).toBe(6);

    expect(FUSION_LAYOUT_PRESETS).toHaveLength(8);
    expect(new Set(FUSION_LAYOUT_PRESETS.map((p) => p.id)).size).toBe(8);

    expect(AI_FUSION_ROLES).toHaveLength(5);
    expect(new Set(AI_FUSION_ROLES.map((r) => r.id)).size).toBe(5);

    expect(PIXEL_MORPH_STYLES).toHaveLength(6);
    expect(new Set(PIXEL_MORPH_STYLES.map((s) => s.id)).size).toBe(6);
  });

  it('clamps finite values and handles non-finite inputs safely', () => {
    expect(clampNumber(50, 0, 100)).toBe(50);
    expect(clampNumber(-10, 0, 100)).toBe(0);
    expect(clampNumber(150, 0, 100)).toBe(100);
    expect(clampNumber(Number.NaN, 12, 99)).toBe(12);
    expect(clampNumber(Number.POSITIVE_INFINITY, 5, 10)).toBe(5);
  });
});

describe('fusionEngine document CRUD (immutability & bounds)', () => {
  it('creates initial document for 0, 1, or 2+ covers', () => {
    expect(createInitialFusionDocument([]).layers).toHaveLength(0);
    expect(createInitialFusionDocument([makeCoverStub(1)]).layers).toHaveLength(1);

    const doc = createInitialFusionDocument([
      makeCoverStub(1),
      makeCoverStub(2),
      makeCoverStub(3),
    ]);
    expect(doc.layers).toHaveLength(2);
    expect(doc.layers[0].blendMode).toBe('source-over');
    expect(doc.layers[0].opacity).toBe(100);
    expect(doc.layers[1].blendMode).toBe('screen');
    expect(doc.layers[1].opacity).toBe(58);
  });

  it('enforces MAX_FUSION_LAYERS (10) immutably when adding layers', () => {
    let doc = createInitialFusionDocument([makeCoverStub(1), makeCoverStub(2)]);
    const initialSnapshot = doc.layers.map((l) => l.id);

    for (let i = 3; i <= 10; i++) {
      doc = addLayerToDoc(doc, createImageLayer(makeCoverStub(i)));
    }
    expect(doc.layers).toHaveLength(10);

    const eleventh = createTextureLayer('warm-leak');
    const afterReject = addLayerToDoc(doc, eleventh);
    expect(afterReject).toBe(doc);
    expect(afterReject.layers).toHaveLength(10);
    expect(afterReject.layers.some((l) => l.id === eleventh.id)).toBe(false);
    expect(doc.layers.slice(0, 2).map((l) => l.id)).toEqual(initialSnapshot);
  });

  it('enforces minimum 1 layer when removing and ignores missing IDs', () => {
    const doc = createInitialFusionDocument([makeCoverStub(1), makeCoverStub(2)]);
    const missing = removeLayerFromDoc(doc, 'non-existent');
    expect(missing).toBe(doc);

    const oneLeft = removeLayerFromDoc(doc, doc.layers[1].id);
    expect(oneLeft.layers).toHaveLength(1);
    expect(oneLeft.layers[0].id).toBe(doc.layers[0].id);
    expect(doc.layers).toHaveLength(2);

    const blocked = removeLayerFromDoc(oneLeft, oneLeft.layers[0].id);
    expect(blocked).toBe(oneLeft);
    expect(blocked.layers).toHaveLength(1);
  });

  it('duplicates layer without mutating source, unlocks copy, and respects max 10 limit', () => {
    const base = createInitialFusionDocument([makeCoverStub(1), makeCoverStub(2)]);
    const lockedDoc = updateLayerInDoc(base, base.layers[0].id, {
      locked: true,
      opacity: 77,
    });
    const { doc: duped, duplicatedId } = duplicateLayerInDoc(
      lockedDoc,
      lockedDoc.layers[0].id
    );

    expect(duplicatedId).toBeTruthy();
    expect(duped.layers).toHaveLength(3);
    expect(duped.layers[1].id).toBe(duplicatedId);
    expect(duped.layers[1].name).toContain('(копия)');
    expect(duped.layers[1].locked).toBe(false);
    expect(duped.layers[1].opacity).toBe(77);
    expect(lockedDoc.layers[0].locked).toBe(true);
    expect(lockedDoc.layers).toHaveLength(2);

    const missing = duplicateLayerInDoc(duped, 'no-such-id');
    expect(missing.duplicatedId).toBeNull();
    expect(missing.doc).toBe(duped);

    let full = duped;
    while (full.layers.length < MAX_FUSION_LAYERS) {
      full = addLayerToDoc(full, createTextureLayer('film-grain'));
    }
    const blocked = duplicateLayerInDoc(full, full.layers[0].id);
    expect(blocked.duplicatedId).toBeNull();
    expect(blocked.doc).toBe(full);
    expect(blocked.doc.layers).toHaveLength(10);
  });

  it('moves layers up, down, and to clamped explicit indices immutably', () => {
    let doc = createInitialFusionDocument([makeCoverStub(1), makeCoverStub(2)]);
    doc = addLayerToDoc(doc, createImageLayer(makeCoverStub(3)));
    const [id0, id1, id2] = doc.layers.map((l) => l.id);

    const up = moveLayerInDoc(doc, id0, 'up');
    expect(up.layers.map((l) => l.id)).toEqual([id1, id0, id2]);
    expect(doc.layers.map((l) => l.id)).toEqual([id0, id1, id2]);

    const down = moveLayerInDoc(doc, id2, 'down');
    expect(down.layers.map((l) => l.id)).toEqual([id0, id2, id1]);

    const boundary = moveLayerInDoc(doc, id0, 'down');
    expect(boundary).toBe(doc);

    const toTop = moveLayerInDoc(doc, id0, 99);
    expect(toTop.layers.map((l) => l.id)).toEqual([id1, id2, id0]);

    const toBottom = moveLayerInDoc(doc, id2, -5);
    expect(toBottom.layers.map((l) => l.id)).toEqual([id2, id0, id1]);
  });

  it('patches only the targeted layer in updateLayerInDoc', () => {
    const doc = createInitialFusionDocument([makeCoverStub(1), makeCoverStub(2)]);
    const targetId = doc.layers[1].id;
    const updated = updateLayerInDoc(doc, targetId, {
      opacity: 42,
      blendMode: 'multiply',
      blur: 4,
    });

    expect(updated.layers[0]).toEqual(doc.layers[0]);
    expect(updated.layers[1].opacity).toBe(42);
    expect(updated.layers[1].blendMode).toBe('multiply');
    expect(updated.layers[1].blur).toBe(4);
    expect(doc.layers[1].opacity).toBe(58);
  });
});

describe('fusionEngine layout presets & HybridConfig compatibility', () => {
  const fourCovers = [1, 2, 3, 4].map(makeCoverStub);

  it('generates valid layer stacks for all 8 layout presets', () => {
    for (const preset of FUSION_LAYOUT_PRESETS) {
      const doc = applyFusionLayoutPreset(preset.id, fourCovers);
      expect(doc.layers.length).toBeGreaterThanOrEqual(2);
      expect(doc.layers.length).toBeLessThanOrEqual(MAX_FUSION_LAYERS);
      for (const layer of doc.layers) {
        expect(layer.id).toBeTruthy();
        if (layer.kind === 'image') expect(layer.coverId).toBeTruthy();
        if (layer.kind === 'texture') expect(layer.textureId).toBeTruthy();
      }
    }

    expect(applyFusionLayoutPreset('triptych', fourCovers).layers).toHaveLength(3);
    expect(applyFusionLayoutPreset('quad-collage', fourCovers).layers).toHaveLength(4);

    const cinema = applyFusionLayoutPreset('cinema-layered', fourCovers);
    expect(cinema.layers).toHaveLength(4);
    expect(cinema.layers.filter((l) => l.kind === 'texture')).toHaveLength(2);
  });

  it('round-trips HybridConfig through FusionDocument preserving key fields', () => {
    const legacy: Partial<HybridConfig> = {
      primaryId: 'cov-1',
      secondaryId: 'cov-2',
      accentId: 'cov-3',
      layout: 'diagonal-split',
      blendMode: 'overlay',
      balance: 64,
      accentOpacity: 35,
      feather: 28,
      splitAngle: 42,
      portalSize: 55,
      invertMask: true,
      layerBScale: 118,
      layerBOffsetX: -12,
      layerBOffsetY: 8,
      grain: 14,
      contrast: 112,
      saturation: 108,
      vignette: 22,
      typographyPlacement: 'bottom-left',
      textColor: 'light',
      textScale: 1.1,
    };

    const doc = fusionDocFromHybridConfig(legacy, fourCovers);
    expect(doc.layers).toHaveLength(3);
    expect(doc.layers[1].maskPreset).toBe('diagonal');
    expect(doc.applyTypography).toBe(true);

    const roundTripped = fusionDocumentToCompatHybridConfig(doc);
    expect(roundTripped.primaryId).toBe('cov-1');
    expect(roundTripped.secondaryId).toBe('cov-2');
    expect(roundTripped.accentId).toBe('cov-3');
    expect(roundTripped.layout).toBe('diagonal-split');
    expect(roundTripped.accentOpacity).toBe(35);
    expect(roundTripped.feather).toBe(28);
    expect(roundTripped.splitAngle).toBe(42);
    expect(roundTripped.portalSize).toBe(55);
    expect(roundTripped.invertMask).toBe(true);
    expect(roundTripped.layerBScale).toBe(118);
    expect(roundTripped.layerBOffsetX).toBe(-12);
    expect(roundTripped.layerBOffsetY).toBe(8);
    expect(roundTripped.typographyPlacement).toBe('bottom-left');
    expect(roundTripped.contrast).toBe(112);

    const noText = fusionDocumentToCompatHybridConfig({ ...doc, applyTypography: false });
    expect(noText.typographyPlacement).toBe('none');
  });
});

describe('fusionEngine AI Fusion & Morph helpers', () => {
  it('normalizes uneven, equal, zero, and empty weight arrays strictly to 100%', () => {
    expect(normalizeAiFusionWeights([])).toEqual([]);

    const cases: number[][] = [
      [1, 1, 1],
      [33, 33, 34],
      [10, 25, 45, 70],
      [0, 0, 0],
      [1, 1, 1, 1, 1, 1],
      [-10, 50, Number.NaN, 50],
    ];

    for (const weights of cases) {
      const refs: AiFusionReferenceWeight[] = weights.map((weight, i) => ({
        coverId: `cov-${i}`,
        role: 'composition',
        weight,
      }));
      const norm = normalizeAiFusionWeights(refs);
      expect(norm).toHaveLength(weights.length);
      const sum = norm.reduce((acc, item) => acc + item.percent, 0);
      expect(sum).toBe(100);
      for (const item of norm) {
        expect(Number.isInteger(item.percent)).toBe(true);
        expect(item.percent).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('builds deterministic RU/EN AI Fusion prompts with normalized weights, roles, goal, and safety rules', () => {
    const refs: AiFusionReferenceWeight[] = [
      { coverId: 'c1', role: 'composition', weight: 60 },
      { coverId: 'c2', role: 'color-light', weight: 40 },
    ];
    const names = new Map([
      ['c1', 'Монолит'],
      ['c2', 'Закат'],
    ]);
    const { ru, en } = buildLocalAiFusionPrompts(refs, names, 'Холодный синтвейв неон');

    expect(ru).toContain('60%');
    expect(ru).toContain('40%');
    expect(ru).toContain('Монолит');
    expect(ru).toContain('Закат');
    expect(ru).toContain('композиция');
    expect(ru).toContain('цветовая палитра');
    expect(ru).toContain('Холодный синтвейв неон');
    expect(ru).toContain('без текста');
    expect(ru).toContain('рамок');

    expect(en).toContain('60%');
    expect(en).toContain('40%');
    expect(en).toContain('spatial composition');
    expect(en).toContain('color palette');
    expect(en).toContain('Холодный синтвейв неон');
    expect(en).toContain('no text');
    expect(en).toContain('borders');
  });

  it('returns strictly ascending morph fractions inside (0, 1) for 3, 5, and 7 steps', () => {
    for (const count of [3, 5, 7] as const) {
      const fracs = buildMorphStepFractions(count);
      expect(fracs).toHaveLength(count);
      for (let i = 0; i < fracs.length; i++) {
        expect(fracs[i]).toBeGreaterThan(0);
        expect(fracs[i]).toBeLessThan(1);
        if (i > 0) expect(fracs[i]).toBeGreaterThan(fracs[i - 1]);
      }
    }
  });
});

describe('shared Zod schemas for AI Fusion & blend-images', () => {
  const makeImg = (i: number) => ({
    id: `img-${i}`,
    name: `Ref ${i}`,
    base64: SAMPLE_BASE64,
    mimeType: 'image/jpeg',
    weight: 50,
    role: 'composition' as const,
  });

  it('aiFusionPlanBodySchema accepts 2..6 images and rejects 1 or 7', () => {
    expect(aiFusionPlanBodySchema.safeParse({ images: [makeImg(1)] }).success).toBe(false);
    expect(
      aiFusionPlanBodySchema.safeParse({ images: [makeImg(1), makeImg(2)] }).success
    ).toBe(true);
    expect(
      aiFusionPlanBodySchema.safeParse({
        images: [1, 2, 3, 4, 5, 6].map(makeImg),
        goal: 'Editorial synth cover',
      }).success
    ).toBe(true);
    expect(
      aiFusionPlanBodySchema.safeParse({
        images: [1, 2, 3, 4, 5, 6, 7].map(makeImg),
      }).success
    ).toBe(false);
    expect(
      aiFusionPlanBodySchema.safeParse({
        images: [
          { ...makeImg(1), role: 'unknown-role' },
          makeImg(2),
        ],
      }).success
    ).toBe(false);
  });

  it('blendImagesBodySchema accepts 2..6 weighted role-assigned images and customPrompt', () => {
    expect(blendImagesBodySchema.safeParse({ images: [makeImg(1)] }).success).toBe(false);
    expect(
      blendImagesBodySchema.safeParse({
        images: [1, 2, 3, 4, 5, 6].map(makeImg),
        customPrompt: 'Seamless high-fashion monochrome studio cover',
        mode: 'single',
      }).success
    ).toBe(true);
    expect(
      blendImagesBodySchema.safeParse({
        images: [1, 2, 3, 4, 5, 6, 7].map(makeImg),
      }).success
    ).toBe(false);
    expect(
      blendImagesBodySchema.safeParse({
        images: [{ ...makeImg(1), weight: 150 }, makeImg(2)],
      }).success
    ).toBe(false);
  });
});
