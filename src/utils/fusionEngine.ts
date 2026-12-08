import type {
  AiFusionReferenceWeight,
  AiFusionRole,
  CoverAsset,
  FusionBlendMode,
  FusionDocument,
  FusionLayer,
  FusionMaskPreset,
  FusionTextureId,
  HybridConfig,
  PixelMorphStyle,
  ProjectTypographySettings,
  ReleaseMetadata,
  SafeBlendMode,
} from '../types/cover';
import {
  drawSafeTypography,
  ensureCanvasFontLoaded,
  loadImage,
} from './canvasEngine';
import { cloneTypography } from './projects';

export const MIN_FUSION_LAYERS = 2;
export const MAX_FUSION_LAYERS = 10;
export const MAX_AI_FUSION_REFS = 6;
export const MASK_CANVAS_SIZE = 512;

export const FUSION_BLEND_MODES: ReadonlyArray<{
  id: FusionBlendMode;
  label: string;
}> = [
  { id: 'source-over', label: 'Обычный (Normal)' },
  { id: 'screen', label: 'Экран (Screen)' },
  { id: 'multiply', label: 'Умножение (Multiply)' },
  { id: 'overlay', label: 'Перекрытие (Overlay)' },
  { id: 'soft-light', label: 'Мягкий свет (Soft Light)' },
  { id: 'hard-light', label: 'Жёсткий свет (Hard Light)' },
  { id: 'lighten', label: 'Светлее (Lighten)' },
  { id: 'darken', label: 'Темнее (Darken)' },
  { id: 'difference', label: 'Разница (Difference)' },
  { id: 'color-dodge', label: 'Осветление основы' },
  { id: 'color-burn', label: 'Затемнение основы' },
  { id: 'luminosity', label: 'Яркость (Luminosity)' },
];

export const FUSION_MASK_PRESETS: ReadonlyArray<{
  id: FusionMaskPreset;
  label: string;
}> = [
  { id: 'none', label: 'Без пресета' },
  { id: 'linear-h', label: 'Горизонтальный градиент' },
  { id: 'linear-v', label: 'Вертикальный градиент' },
  { id: 'diagonal', label: 'Диагональный переход' },
  { id: 'radial-in', label: 'Центральный портал' },
  { id: 'radial-out', label: 'Края / виньетка' },
];

export const FUSION_TEXTURE_PRESETS: ReadonlyArray<{
  id: FusionTextureId;
  label: string;
  defaultBlend: FusionBlendMode;
  defaultOpacity: number;
  hint: string;
}> = [
  {
    id: 'film-grain',
    label: 'Зерно плёнки 35мм',
    defaultBlend: 'overlay',
    defaultOpacity: 32,
    hint: 'Органическая фактура аналоговой плёнки',
  },
  {
    id: 'dust-scratches',
    label: 'Пыль и царапины',
    defaultBlend: 'screen',
    defaultOpacity: 38,
    hint: 'Винтажный винил и микро-пылинки',
  },
  {
    id: 'warm-leak',
    label: 'Тёплый засвет',
    defaultBlend: 'screen',
    defaultOpacity: 44,
    hint: 'Боковой плёночный янтарный light leak',
  },
  {
    id: 'cool-prism',
    label: 'Холодная призма',
    defaultBlend: 'screen',
    defaultOpacity: 36,
    hint: 'Оптический сине-серебряный блик',
  },
  {
    id: 'paper-fiber',
    label: 'Волокна бумаги',
    defaultBlend: 'soft-light',
    defaultOpacity: 34,
    hint: 'Матовая типографская текстура конверта',
  },
  {
    id: 'halftone-dots',
    label: 'Типографский растр',
    defaultBlend: 'overlay',
    defaultOpacity: 24,
    hint: 'Мягкая полутоновая сетка ризографа',
  },
];

export type FusionLayoutPresetId =
  | 'double-exposure'
  | 'vertical-split'
  | 'horizontal-split'
  | 'diagonal-split'
  | 'portal-circle'
  | 'triptych'
  | 'quad-collage'
  | 'cinema-layered';

export const FUSION_LAYOUT_PRESETS: ReadonlyArray<{
  id: FusionLayoutPresetId;
  label: string;
  minCovers: number;
}> = [
  { id: 'double-exposure', label: 'Двойная экспозиция', minCovers: 2 },
  { id: 'vertical-split', label: 'Вертикаль', minCovers: 2 },
  { id: 'horizontal-split', label: 'Горизонталь', minCovers: 2 },
  { id: 'diagonal-split', label: 'Диагональ', minCovers: 2 },
  { id: 'portal-circle', label: 'Круг-портал', minCovers: 2 },
  { id: 'cinema-layered', label: 'Кино + засвет', minCovers: 2 },
  { id: 'triptych', label: 'Триптих (3)', minCovers: 3 },
  { id: 'quad-collage', label: 'Коллаж 2×2 (4)', minCovers: 4 },
];

export const AI_FUSION_ROLES: ReadonlyArray<{
  id: AiFusionRole;
  label: string;
  enDirective: string;
  ruDirective: string;
}> = [
  {
    id: 'composition',
    label: 'Композиция',
    enDirective: 'spatial composition, camera framing and balance',
    ruDirective: 'композиция, ракурс и баланс кадра',
  },
  {
    id: 'subject',
    label: 'Главный объект',
    enDirective: 'primary focal subject and silhouette',
    ruDirective: 'главный объект и узнаваемый силуэт',
  },
  {
    id: 'color-light',
    label: 'Цвет и свет',
    enDirective: 'color palette, lighting temperature and tonal contrast',
    ruDirective: 'цветовая палитра, освещение и контраст',
  },
  {
    id: 'style-texture',
    label: 'Стиль и фактура',
    enDirective: 'artistic medium, surface texture and film grain',
    ruDirective: 'художественный стиль, техника и фактура',
  },
  {
    id: 'atmosphere',
    label: 'Атмосфера',
    enDirective: 'environmental mood, depth, fog and secondary accents',
    ruDirective: 'атмосфера, глубина, туман и фоновые акценты',
  },
];

export const PIXEL_MORPH_STYLES: ReadonlyArray<{
  id: PixelMorphStyle;
  label: string;
}> = [
  { id: 'crossfade', label: 'Плавный кроссфейд' },
  { id: 'double-exposure', label: 'Двойная экспозиция' },
  { id: 'radial-wave', label: 'Радиальная волна' },
  { id: 'horizontal-wipe', label: 'Горизонтальный срез' },
  { id: 'diagonal-wipe', label: 'Диагональный переход' },
  { id: 'luma-dissolve', label: 'Свет → тени (Luma)' },
];

function nextLayerId(prefix = 'layer'): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function clampNumber(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return v < min ? min : v > max ? max : v;
}

export function createImageLayer(
  cover: Pick<CoverAsset, 'id' | 'name'>,
  overrides: Partial<FusionLayer> = {}
): FusionLayer {
  return {
    id: overrides.id ?? nextLayerId('img'),
    kind: 'image',
    name: overrides.name ?? cover.name,
    coverId: cover.id,
    visible: overrides.visible ?? true,
    locked: overrides.locked ?? false,
    opacity: overrides.opacity ?? 100,
    blendMode: overrides.blendMode ?? 'source-over',
    offsetX: overrides.offsetX ?? 0,
    offsetY: overrides.offsetY ?? 0,
    scale: overrides.scale ?? 100,
    rotate: overrides.rotate ?? 0,
    flipH: overrides.flipH ?? false,
    flipV: overrides.flipV ?? false,
    cropTop: overrides.cropTop ?? 0,
    cropRight: overrides.cropRight ?? 0,
    cropBottom: overrides.cropBottom ?? 0,
    cropLeft: overrides.cropLeft ?? 0,
    blur: overrides.blur ?? 0,
    brightness: overrides.brightness ?? 100,
    contrast: overrides.contrast ?? 100,
    saturation: overrides.saturation ?? 100,
    hue: overrides.hue ?? 0,
    warmth: overrides.warmth ?? 0,
    maskPreset: overrides.maskPreset ?? 'none',
    maskPosition: overrides.maskPosition ?? 50,
    maskFeather: overrides.maskFeather ?? 45,
    maskInvert: overrides.maskInvert ?? false,
    maskAngle: overrides.maskAngle ?? 35,
    brushMaskDataUrl: overrides.brushMaskDataUrl ?? null,
  };
}

export function createTextureLayer(
  textureId: FusionTextureId,
  overrides: Partial<FusionLayer> = {}
): FusionLayer {
  const def =
    FUSION_TEXTURE_PRESETS.find((t) => t.id === textureId) ??
    FUSION_TEXTURE_PRESETS[0];
  return {
    id: overrides.id ?? nextLayerId('tex'),
    kind: 'texture',
    name: overrides.name ?? def.label,
    textureId: def.id,
    visible: overrides.visible ?? true,
    locked: overrides.locked ?? false,
    opacity: overrides.opacity ?? def.defaultOpacity,
    blendMode: overrides.blendMode ?? def.defaultBlend,
    offsetX: overrides.offsetX ?? 0,
    offsetY: overrides.offsetY ?? 0,
    scale: overrides.scale ?? 100,
    rotate: overrides.rotate ?? 0,
    flipH: overrides.flipH ?? false,
    flipV: overrides.flipV ?? false,
    cropTop: overrides.cropTop ?? 0,
    cropRight: overrides.cropRight ?? 0,
    cropBottom: overrides.cropBottom ?? 0,
    cropLeft: overrides.cropLeft ?? 0,
    blur: overrides.blur ?? 0,
    brightness: overrides.brightness ?? 100,
    contrast: overrides.contrast ?? 100,
    saturation: overrides.saturation ?? 100,
    hue: overrides.hue ?? 0,
    warmth: overrides.warmth ?? 0,
    maskPreset: overrides.maskPreset ?? 'none',
    maskPosition: overrides.maskPosition ?? 50,
    maskFeather: overrides.maskFeather ?? 50,
    maskInvert: overrides.maskInvert ?? false,
    maskAngle: overrides.maskAngle ?? 35,
    brushMaskDataUrl: overrides.brushMaskDataUrl ?? null,
  };
}

export function createInitialFusionDocument(
  covers: readonly Pick<CoverAsset, 'id' | 'name'>[],
  typography?: Partial<ProjectTypographySettings> | null
): FusionDocument {
  const layers: FusionLayer[] = [];
  if (covers[0]) {
    layers.push(createImageLayer(covers[0], { blendMode: 'source-over', opacity: 100 }));
  }
  if (covers[1]) {
    layers.push(
      createImageLayer(covers[1], {
        blendMode: 'screen',
        opacity: 58,
      })
    );
  }
  return {
    layers,
    backgroundColor: '#0E1116',
    masterContrast: 104,
    masterSaturation: 100,
    masterGrain: 8,
    masterVignette: 14,
    applyTypography: false,
    typography: cloneTypography(typography),
  };
}

export function addLayerToDoc(
  doc: FusionDocument,
  layer: FusionLayer
): FusionDocument {
  if (doc.layers.length >= MAX_FUSION_LAYERS) return doc;
  return {
    ...doc,
    layers: [...doc.layers, layer],
  };
}

export function removeLayerFromDoc(
  doc: FusionDocument,
  layerId: string
): FusionDocument {
  if (doc.layers.length <= 1) return doc;
  const next = doc.layers.filter((l) => l.id !== layerId);
  if (next.length === doc.layers.length) return doc;
  return { ...doc, layers: next };
}

export function duplicateLayerInDoc(
  doc: FusionDocument,
  layerId: string
): { doc: FusionDocument; duplicatedId: string | null } {
  if (doc.layers.length >= MAX_FUSION_LAYERS) {
    return { doc, duplicatedId: null };
  }
  const idx = doc.layers.findIndex((l) => l.id === layerId);
  if (idx === -1) return { doc, duplicatedId: null };
  const src = doc.layers[idx];
  const copy: FusionLayer = {
    ...src,
    id: nextLayerId(src.kind === 'texture' ? 'tex' : 'img'),
    name: `${src.name} (копия)`.slice(0, 80),
    locked: false,
  };
  const nextLayers = [...doc.layers];
  nextLayers.splice(idx + 1, 0, copy);
  return {
    doc: { ...doc, layers: nextLayers },
    duplicatedId: copy.id,
  };
}

export function moveLayerInDoc(
  doc: FusionDocument,
  layerId: string,
  direction: 'up' | 'down' | number
): FusionDocument {
  const idx = doc.layers.findIndex((l) => l.id === layerId);
  if (idx === -1) return doc;
  // Note: layers[0] is bottom background, layers[last] is topmost layer.
  const target =
    typeof direction === 'number'
      ? clampNumber(Math.round(direction), 0, doc.layers.length - 1)
      : direction === 'up'
      ? Math.min(doc.layers.length - 1, idx + 1)
      : Math.max(0, idx - 1);
  if (target === idx) return doc;
  const next = [...doc.layers];
  const [moved] = next.splice(idx, 1);
  next.splice(target, 0, moved);
  return { ...doc, layers: next };
}

export function updateLayerInDoc(
  doc: FusionDocument,
  layerId: string,
  patch: Partial<FusionLayer>
): FusionDocument {
  return {
    ...doc,
    layers: doc.layers.map((l) => (l.id === layerId ? { ...l, ...patch } : l)),
  };
}

export function applyFusionLayoutPreset(
  presetId: FusionLayoutPresetId,
  covers: readonly Pick<CoverAsset, 'id' | 'name'>[],
  typography?: Partial<ProjectTypographySettings> | null
): FusionDocument {
  const base = createInitialFusionDocument(covers, typography);
  if (covers.length === 0) return base;
  const c0 = covers[0];
  const c1 = covers[1] ?? covers[0];
  const c2 = covers[2] ?? c1;
  const c3 = covers[3] ?? c0;

  let layers: FusionLayer[];
  switch (presetId) {
    case 'vertical-split':
      layers = [
        createImageLayer(c0, { blendMode: 'source-over', opacity: 100 }),
        createImageLayer(c1, {
          blendMode: 'source-over',
          opacity: 100,
          maskPreset: 'linear-h',
          maskPosition: 50,
          maskFeather: 16,
        }),
      ];
      break;
    case 'horizontal-split':
      layers = [
        createImageLayer(c0, { blendMode: 'source-over', opacity: 100 }),
        createImageLayer(c1, {
          blendMode: 'source-over',
          opacity: 100,
          maskPreset: 'linear-v',
          maskPosition: 50,
          maskFeather: 18,
        }),
      ];
      break;
    case 'diagonal-split':
      layers = [
        createImageLayer(c0, { blendMode: 'source-over', opacity: 100 }),
        createImageLayer(c1, {
          blendMode: 'source-over',
          opacity: 100,
          maskPreset: 'diagonal',
          maskPosition: 50,
          maskAngle: 35,
          maskFeather: 18,
        }),
      ];
      break;
    case 'portal-circle':
      layers = [
        createImageLayer(c0, {
          blendMode: 'source-over',
          opacity: 100,
          brightness: 92,
          blur: 2,
        }),
        createImageLayer(c1, {
          blendMode: 'source-over',
          opacity: 100,
          scale: 108,
          maskPreset: 'radial-in',
          maskPosition: 46,
          maskFeather: 14,
        }),
      ];
      break;
    case 'cinema-layered':
      layers = [
        createImageLayer(c0, { blendMode: 'source-over', opacity: 100, contrast: 108 }),
        createImageLayer(c1, {
          blendMode: 'soft-light',
          opacity: 68,
          maskPreset: 'radial-out',
          maskPosition: 40,
          maskFeather: 65,
        }),
        createTextureLayer('warm-leak', { opacity: 42 }),
        createTextureLayer('film-grain', { opacity: 26 }),
      ];
      break;
    case 'triptych':
      // Clean 3-column bands using horizontal inset crop + soft right transition
      layers = [
        createImageLayer(c0, { cropLeft: 0, cropRight: 45, offsetX: -12, scale: 112 }),
        createImageLayer(c1, { cropLeft: 33, cropRight: 33, offsetX: 0, scale: 105 }),
        createImageLayer(c2, {
          cropLeft: 45,
          cropRight: 0,
          offsetX: 22,
          scale: 112,
          maskPreset: 'linear-h',
          maskPosition: 66,
          maskFeather: 3,
        }),
      ];
      break;
    case 'quad-collage':
      layers = [
        createImageLayer(c0, { scale: 50, offsetX: -25, offsetY: -25 }),
        createImageLayer(c1, { scale: 50, offsetX: 25, offsetY: -25 }),
        createImageLayer(c2, { scale: 50, offsetX: -25, offsetY: 25 }),
        createImageLayer(c3, { scale: 50, offsetX: 25, offsetY: 25 }),
      ];
      break;
    case 'double-exposure':
    default:
      layers = [
        createImageLayer(c0, { blendMode: 'source-over', opacity: 100 }),
        createImageLayer(c1, { blendMode: 'screen', opacity: 60 }),
      ];
      break;
  }

  return {
    ...base,
    layers,
  };
}

export function fusionDocFromHybridConfig(
  patch: Partial<HybridConfig>,
  covers: readonly Pick<CoverAsset, 'id' | 'name'>[],
  typography?: Partial<ProjectTypographySettings> | null
): FusionDocument {
  const byId = new Map(covers.map((c) => [c.id, c]));
  const c0 = (patch.primaryId ? byId.get(patch.primaryId) : undefined) ?? covers[0];
  const c1 = (patch.secondaryId ? byId.get(patch.secondaryId) : undefined) ?? covers[1] ?? c0;
  const c2 = patch.accentId ? byId.get(patch.accentId) : undefined;
  const layers: FusionLayer[] = [];

  if (c0) {
    layers.push(createImageLayer(c0, { opacity: 100, blendMode: 'source-over' }));
  }
  if (c1) {
    let maskPreset: FusionMaskPreset = 'none';
    if (patch.layout === 'vertical-split') maskPreset = 'linear-h';
    else if (patch.layout === 'horizontal-split') maskPreset = 'linear-v';
    else if (patch.layout === 'diagonal-split') maskPreset = 'diagonal';
    else if (patch.layout === 'portal-circle' || patch.layout === 'portal-arch') {
      maskPreset = 'radial-in';
    } else if (patch.layout === 'radial-morph') {
      maskPreset = 'radial-out';
    }
    const isMaskSplit = maskPreset !== 'none';
    layers.push(
      createImageLayer(c1, {
        blendMode: isMaskSplit ? 'source-over' : patch.blendMode ?? 'screen',
        opacity: isMaskSplit ? 100 : clampNumber(patch.balance ?? 55, 10, 100),
        scale: clampNumber(patch.layerBScale ?? 100, 20, 300),
        offsetX: clampNumber(patch.layerBOffsetX ?? 0, -100, 100),
        offsetY: clampNumber(patch.layerBOffsetY ?? 0, -100, 100),
        maskPreset,
        maskPosition: clampNumber(patch.portalSize ?? patch.balance ?? 50, 10, 90),
        maskFeather: clampNumber(patch.feather ?? 30, 0, 100),
        maskInvert: Boolean(patch.invertMask),
        maskAngle: clampNumber(patch.splitAngle ?? 35, -180, 180),
        brushMaskDataUrl: patch.maskDataUrl ?? null,
      })
    );
  }
  if (c2) {
    layers.push(
      createImageLayer(c2, {
        blendMode: 'soft-light',
        opacity: clampNumber(patch.accentOpacity ?? 30, 5, 100),
      })
    );
  }

  return {
    layers,
    backgroundColor: '#0E1116',
    masterContrast: clampNumber(patch.contrast ?? 104, 75, 140),
    masterSaturation: clampNumber(patch.saturation ?? 100, 60, 150),
    masterGrain: clampNumber(patch.grain ?? 8, 0, 60),
    masterVignette: clampNumber(patch.vignette ?? 14, 0, 75),
    applyTypography: Boolean(patch.typographyPlacement && patch.typographyPlacement !== 'none'),
    typography: cloneTypography({
      ...typography,
      ...(patch.typographyPlacement ? { typographyPlacement: patch.typographyPlacement } : {}),
      ...(typeof patch.includeArtist === 'boolean' ? { includeArtist: patch.includeArtist } : {}),
      ...(typeof patch.includeTitle === 'boolean' ? { includeTitle: patch.includeTitle } : {}),
      ...(patch.textColor ? { textColor: patch.textColor } : {}),
      ...(typeof patch.textScale === 'number' ? { textScale: patch.textScale } : {}),
      ...(typeof patch.textUppercase === 'boolean' ? { textUppercase: patch.textUppercase } : {}),
      ...(patch.textFont ? { textFont: patch.textFont } : {}),
      ...(patch.textWeight ? { textWeight: patch.textWeight } : {}),
      ...(patch.textBackdrop ? { textBackdrop: patch.textBackdrop } : {}),
      ...(typeof patch.textTrackingEm === 'number' ? { textTrackingEm: patch.textTrackingEm } : {}),
    }),
  };
}

const SAFE_HYBRID_BLENDS = new Set<SafeBlendMode>([
  'screen',
  'overlay',
  'soft-light',
  'lighten',
  'multiply',
  'hard-light',
  'difference',
]);

export function fusionDocumentToCompatHybridConfig(doc: FusionDocument): HybridConfig {
  const imageLayers = doc.layers.filter((l) => l.kind === 'image' && l.coverId);
  const first = imageLayers[0];
  const second = imageLayers[1] ?? first;
  const third = imageLayers[2];
  const blend: SafeBlendMode =
    second && SAFE_HYBRID_BLENDS.has(second.blendMode as SafeBlendMode)
      ? (second.blendMode as SafeBlendMode)
      : 'screen';
  const layout =
    second?.maskPreset === 'linear-h'
      ? 'vertical-split'
      : second?.maskPreset === 'linear-v'
      ? 'horizontal-split'
      : second?.maskPreset === 'diagonal'
      ? 'diagonal-split'
      : second?.maskPreset === 'radial-in'
      ? 'portal-circle'
      : second?.maskPreset === 'radial-out'
      ? 'radial-morph'
      : 'double-exposure';

  return {
    primaryId: first?.coverId ?? '',
    secondaryId: second?.coverId ?? '',
    accentId: third?.coverId ?? null,
    layout,
    blendMode: blend,
    balance: second?.opacity ?? 50,
    accentOpacity: third?.opacity ?? 0,
    feather: second?.maskFeather ?? 40,
    splitAngle: second?.maskAngle ?? 35,
    portalSize: second?.maskPosition ?? 50,
    invertMask: second?.maskInvert ?? false,
    layerBScale: second?.scale ?? 100,
    layerBOffsetX: second?.offsetX ?? 0,
    layerBOffsetY: second?.offsetY ?? 0,
    maskDataUrl: second?.brushMaskDataUrl ?? null,
    grain: doc.masterGrain,
    contrast: doc.masterContrast,
    saturation: doc.masterSaturation,
    vignette: doc.masterVignette,
    chromaticShift: 0,
    typographyPlacement: doc.applyTypography
      ? doc.typography.typographyPlacement
      : 'none',
    includeArtist: doc.typography.includeArtist,
    includeTitle: doc.typography.includeTitle,
    textColor: doc.typography.textColor,
    textScale: doc.typography.textScale,
    textUppercase: doc.typography.textUppercase,
    textFont: doc.typography.textFont,
    textWeight: doc.typography.textWeight,
    textBackdrop: doc.typography.textBackdrop,
    textTrackingEm: doc.typography.textTrackingEm,
  };
}

export function normalizeAiFusionWeights(
  refs: readonly AiFusionReferenceWeight[]
): Array<AiFusionReferenceWeight & { percent: number }> {
  if (refs.length === 0) return [];
  const safe = refs.map((r) => Math.max(0, Number.isFinite(r.weight) ? r.weight : 0));
  const total = safe.reduce((acc, v) => acc + v, 0);
  if (total <= 0) {
    const base = Math.floor(100 / refs.length);
    let rem = 100 - base * refs.length;
    return refs.map((r) => {
      const extra = rem > 0 ? 1 : 0;
      if (rem > 0) rem -= 1;
      return { ...r, percent: base + extra };
    });
  }
  const raw = safe.map((v) => (v / total) * 100);
  const floored = raw.map((v) => Math.floor(v));
  let rem = 100 - floored.reduce((acc, v) => acc + v, 0);
  const order = raw
    .map((v, i) => ({ i, frac: v - floored[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < order.length && rem > 0; k++) {
    floored[order[k].i] += 1;
    rem -= 1;
  }
  return refs.map((r, i) => ({ ...r, percent: floored[i] }));
}

export function buildLocalAiFusionPrompts(
  refs: readonly AiFusionReferenceWeight[],
  coverNames: ReadonlyMap<string, string>,
  goal: string
): { ru: string; en: string } {
  const normalized = normalizeAiFusionWeights(refs);
  const letters = 'ABCDEF';
  const roleMap = new Map(AI_FUSION_ROLES.map((r) => [r.id, r]));

  const ruParts = normalized.map((item, i) => {
    const letter = letters[i] ?? `#${i + 1}`;
    const name = coverNames.get(item.coverId) ?? `Референс ${letter}`;
    const role = roleMap.get(item.role) ?? AI_FUSION_ROLES[0];
    return `${letter} («${name}», ${item.percent}%): ${role.ruDirective}`;
  });

  const enParts = normalized.map((item, i) => {
    const letter = letters[i] ?? `#${i + 1}`;
    const role = roleMap.get(item.role) ?? AI_FUSION_ROLES[0];
    return `Image ${letter} (${item.percent}% influence): ${role.enDirective}`;
  });

  const cleanGoal = goal.trim();
  const ru =
    `Создай ОДНУ цельную квадратную музыкальную обложку 1:1 full-bleed, бесшовно объединив ${normalized.length} референсов: ` +
    `${ruParts.join('; ')}.` +
    (cleanGoal ? ` Задача автора: ${cleanGoal}.` : '') +
    ` Строго без видимых швов коллажа, без текста, букв, рамок, белых полей, логотипов и водяных знаков.`;

  const en =
    `Create ONE cohesive seamless square 1:1 full-bleed music album cover synthesizing ${normalized.length} references: ` +
    `${enParts.join('; ')}.` +
    (cleanGoal ? ` Creative direction: ${cleanGoal}.` : '') +
    ` Unified optical lighting, coherent perspective, zero collage seams, strictly no text, letters, borders, frames, logos or watermarks.`;

  return { ru, en };
}

export function buildMorphStepFractions(count: 3 | 5 | 7): number[] {
  if (count === 3) return [0.25, 0.5, 0.75];
  if (count === 7) return [0.1, 0.25, 0.38, 0.5, 0.62, 0.75, 0.9];
  return [0.15, 0.32, 0.5, 0.68, 0.85];
}

function seededRand(seed: number): () => number {
  let s = (Math.abs(Math.floor(seed)) || 1) % 2147483647;
  return () => {
    s = (s * 48271) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export function renderProceduralTexture(
  ctx: CanvasRenderingContext2D,
  textureId: FusionTextureId,
  size: number,
  seed = 404
): void {
  const rand = seededRand(seed);
  ctx.save();
  ctx.clearRect(0, 0, size, size);

  switch (textureId) {
    case 'film-grain': {
      const tileSize = Math.min(256, Math.max(128, Math.round(size / 2)));
      const tile = document.createElement('canvas');
      tile.width = tileSize;
      tile.height = tileSize;
      const tCtx = tile.getContext('2d');
      if (tCtx) {
        const img = tCtx.createImageData(tileSize, tileSize);
        const d = img.data;
        for (let i = 0; i < d.length; i += 4) {
          const v = Math.round(92 + (rand() + rand()) * 36);
          d[i] = v;
          d[i + 1] = v;
          d[i + 2] = v;
          d[i + 3] = 255;
        }
        tCtx.putImageData(img, 0, 0);
        const pat = ctx.createPattern(tile, 'repeat');
        if (pat) {
          ctx.fillStyle = pat;
          ctx.fillRect(0, 0, size, size);
        }
      }
      tile.width = 0;
      tile.height = 0;
      break;
    }
    case 'dust-scratches': {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, size, size);
      const specks = Math.round(size * 0.55);
      for (let i = 0; i < specks; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const r = (0.4 + rand() * 1.9) * (size / 760);
        ctx.fillStyle = `rgba(255,252,244,${(0.18 + rand() * 0.65).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      for (let i = 0; i < 18; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const len = (24 + rand() * 160) * (size / 760);
        const ang = (rand() - 0.5) * 0.5 + (i % 3 === 0 ? Math.PI / 2 : 0);
        ctx.strokeStyle = `rgba(255,255,255,${(0.12 + rand() * 0.38).toFixed(2)})`;
        ctx.lineWidth = Math.max(0.7, (0.5 + rand() * 1.1) * (size / 760));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(
          x + Math.cos(ang) * len * 0.5 + (rand() - 0.5) * 14,
          y + Math.sin(ang) * len * 0.5 + (rand() - 0.5) * 14,
          x + Math.cos(ang) * len,
          y + Math.sin(ang) * len
        );
        ctx.stroke();
      }
      break;
    }
    case 'warm-leak': {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, size, size);
      const g1 = ctx.createRadialGradient(
        size * 0.08,
        size * 0.25,
        0,
        size * 0.14,
        size * 0.35,
        size * 0.72
      );
      g1.addColorStop(0, 'rgba(255, 168, 76, 0.95)');
      g1.addColorStop(0.35, 'rgba(232, 74, 42, 0.62)');
      g1.addColorStop(0.75, 'rgba(130, 24, 18, 0.16)');
      g1.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = g1;
      ctx.fillRect(0, 0, size, size);

      const g2 = ctx.createLinearGradient(size * 0.72, 0, size, size * 0.4);
      g2.addColorStop(0, 'rgba(0,0,0,0)');
      g2.addColorStop(0.7, 'rgba(255, 120, 50, 0.28)');
      g2.addColorStop(1, 'rgba(255, 214, 140, 0.62)');
      ctx.fillStyle = g2;
      ctx.fillRect(0, 0, size, size);
      break;
    }
    case 'cool-prism': {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, size, size);
      const diag = ctx.createLinearGradient(0, size * 0.12, size, size * 0.88);
      diag.addColorStop(0, 'rgba(0,0,0,0)');
      diag.addColorStop(0.35, 'rgba(56, 130, 246, 0.52)');
      diag.addColorStop(0.5, 'rgba(196, 232, 255, 0.72)');
      diag.addColorStop(0.65, 'rgba(124, 92, 240, 0.42)');
      diag.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = diag;
      ctx.fillRect(0, 0, size, size);
      break;
    }
    case 'paper-fiber': {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      for (let i = 0; i < 420; i++) {
        const x = rand() * size;
        const y = rand() * size;
        const len = (10 + rand() * 55) * (size / 760);
        const ang = rand() * Math.PI * 2;
        const shade = rand() > 0.5 ? 215 : 42;
        ctx.strokeStyle = `rgba(${shade},${shade},${shade - 6},${(0.08 + rand() * 0.14).toFixed(2)})`;
        ctx.lineWidth = Math.max(0.6, (0.6 + rand() * 1.4) * (size / 760));
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
        ctx.stroke();
      }
      break;
    }
    case 'halftone-dots': {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      const step = Math.max(6, Math.round(size / 84));
      const r = step * 0.34;
      ctx.fillStyle = 'rgba(28, 30, 34, 0.52)';
      for (let y = 0; y < size + step; y += step) {
        const rowShift = Math.floor(y / step) % 2 === 0 ? 0 : step * 0.5;
        for (let x = -step; x < size + step; x += step) {
          ctx.beginPath();
          ctx.arc(x + rowShift, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      break;
    }
  }
  ctx.restore();
}

function applyPresetMask(
  layerCtx: CanvasRenderingContext2D,
  layer: FusionLayer,
  size: number
): void {
  if (layer.maskPreset === 'none') return;
  const pos = clampNumber(layer.maskPosition, 5, 95) / 100;
  const halfFeather = Math.max(0.004, (clampNumber(layer.maskFeather, 0, 100) / 100) * 0.45);
  const start = clampNumber(pos - halfFeather, 0, 1);
  const end = clampNumber(pos + halfFeather, 0, 1);
  const inv = layer.maskInvert;

  const alphaA = inv ? 'rgba(0,0,0,1)' : 'rgba(0,0,0,0)';
  const alphaB = inv ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)';

  let grad: CanvasGradient;
  if (layer.maskPreset === 'linear-h') {
    grad = layerCtx.createLinearGradient(0, 0, size, 0);
    grad.addColorStop(0, alphaA);
    grad.addColorStop(start, alphaA);
    grad.addColorStop(end, alphaB);
    grad.addColorStop(1, alphaB);
  } else if (layer.maskPreset === 'linear-v') {
    grad = layerCtx.createLinearGradient(0, 0, 0, size);
    grad.addColorStop(0, alphaA);
    grad.addColorStop(start, alphaA);
    grad.addColorStop(end, alphaB);
    grad.addColorStop(1, alphaB);
  } else if (layer.maskPreset === 'diagonal') {
    const rad = ((layer.maskAngle ?? 35) * Math.PI) / 180;
    const dx = Math.cos(rad) * size * 0.65;
    const dy = Math.sin(rad) * size * 0.65;
    grad = layerCtx.createLinearGradient(
      size / 2 - dx,
      size / 2 - dy,
      size / 2 + dx,
      size / 2 + dy
    );
    grad.addColorStop(0, alphaA);
    grad.addColorStop(start, alphaA);
    grad.addColorStop(end, alphaB);
    grad.addColorStop(1, alphaB);
  } else if (layer.maskPreset === 'radial-in') {
    const r = size * 0.72;
    grad = layerCtx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, r);
    const inner = inv ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)';
    const outer = inv ? 'rgba(0,0,0,1)' : 'rgba(0,0,0,0)';
    grad.addColorStop(0, inner);
    grad.addColorStop(start, inner);
    grad.addColorStop(end, outer);
    grad.addColorStop(1, outer);
  } else {
    // radial-out
    const r = size * 0.72;
    grad = layerCtx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, r);
    const inner = inv ? 'rgba(0,0,0,1)' : 'rgba(0,0,0,0)';
    const outer = inv ? 'rgba(0,0,0,0)' : 'rgba(0,0,0,1)';
    grad.addColorStop(0, inner);
    grad.addColorStop(start, inner);
    grad.addColorStop(end, outer);
    grad.addColorStop(1, outer);
  }

  layerCtx.save();
  layerCtx.globalCompositeOperation = 'destination-in';
  layerCtx.fillStyle = grad;
  layerCtx.fillRect(0, 0, size, size);
  layerCtx.restore();
}

function createSrgbContext(
  canvas: HTMLCanvasElement,
  alpha: boolean
): CanvasRenderingContext2D | null {
  try {
    return (
      canvas.getContext('2d', {
        alpha,
        colorSpace: 'srgb',
        willReadFrequently: false,
      } as CanvasRenderingContext2DSettings) ?? canvas.getContext('2d', { alpha })
    );
  } catch {
    return canvas.getContext('2d', { alpha });
  }
}

/**
 * Renders a complete multi-layer (2–10 layers) FusionDocument onto an sRGB 1:1 canvas.
 */
export async function renderFusionDocument(
  canvas: HTMLCanvasElement,
  doc: FusionDocument,
  coverSrcMap: ReadonlyMap<string, string>,
  metadata: ReleaseMetadata,
  size: number,
  options?: { loadedImageCache?: Map<string, HTMLImageElement> }
): Promise<void> {
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = createSrgbContext(canvas, false);
  if (!ctx) return;

  const cache = options?.loadedImageCache;
  const getImg = async (src: string): Promise<HTMLImageElement | null> => {
    if (!src) return null;
    if (cache?.has(src)) return cache.get(src)!;
    try {
      const img = await loadImage(src);
      cache?.set(src, img);
      return img;
    } catch {
      return null;
    }
  };

  // Fill solid base (no alpha transparency in final square cover)
  ctx.save();
  ctx.fillStyle = doc.backgroundColor || '#0E1116';
  ctx.fillRect(0, 0, size, size);
  ctx.restore();

  const scratch = document.createElement('canvas');
  scratch.width = size;
  scratch.height = size;
  const sCtx = createSrgbContext(scratch, true);
  if (!sCtx) return;

  try {
    for (const layer of doc.layers) {
      if (!layer.visible || layer.opacity <= 0) continue;

      sCtx.clearRect(0, 0, size, size);
      sCtx.save();

      // Build per-layer CSS filter string
      const blurPx = ((layer.blur ?? 0) * size) / 1000;
      const filters: string[] = [];
      if (layer.brightness !== 100) filters.push(`brightness(${layer.brightness}%)`);
      if (layer.contrast !== 100) filters.push(`contrast(${layer.contrast}%)`);
      if (layer.saturation !== 100) filters.push(`saturate(${layer.saturation}%)`);
      if (layer.hue !== 0) filters.push(`hue-rotate(${layer.hue}deg)`);
      if (blurPx > 0.05) filters.push(`blur(${blurPx.toFixed(2)}px)`);
      sCtx.filter = filters.length > 0 ? filters.join(' ') : 'none';

      // Center transform (move, rotate, scale, flip)
      const cx = size / 2 + (layer.offsetX / 100) * size;
      const cy = size / 2 + (layer.offsetY / 100) * size;
      const sc = clampNumber(layer.scale, 10, 400) / 100;
      sCtx.translate(cx, cy);
      if (layer.rotate !== 0) sCtx.rotate((layer.rotate * Math.PI) / 180);
      sCtx.scale(layer.flipH ? -sc : sc, layer.flipV ? -sc : sc);

      // Apply layer inset crop inside local square coordinates [-size/2, size/2]
      const cL = (clampNumber(layer.cropLeft, 0, 45) / 100) * size;
      const cR = (clampNumber(layer.cropRight, 0, 45) / 100) * size;
      const cT = (clampNumber(layer.cropTop, 0, 45) / 100) * size;
      const cB = (clampNumber(layer.cropBottom, 0, 45) / 100) * size;
      const cropW = Math.max(1, size - cL - cR);
      const cropH = Math.max(1, size - cT - cB);
      if (cL > 0 || cR > 0 || cT > 0 || cB > 0) {
        sCtx.beginPath();
        sCtx.rect(-size / 2 + cL, -size / 2 + cT, cropW, cropH);
        sCtx.clip();
      }

      if (layer.kind === 'texture' && layer.textureId) {
        const texCanvas = document.createElement('canvas');
        texCanvas.width = size;
        texCanvas.height = size;
        const tCtx = texCanvas.getContext('2d');
        if (tCtx) {
          renderProceduralTexture(tCtx, layer.textureId, size, 101 + layer.id.length * 19);
          sCtx.drawImage(texCanvas, -size / 2, -size / 2, size, size);
        }
        texCanvas.width = 0;
        texCanvas.height = 0;
      } else if (layer.coverId) {
        const src = coverSrcMap.get(layer.coverId);
        const img = src ? await getImg(src) : null;
        if (!img) {
          sCtx.restore();
          continue;
        }
        // Object-fit cover onto square [-size/2, size/2]
        const iw = img.naturalWidth || img.width || 1;
        const ih = img.naturalHeight || img.height || 1;
        const ratio = Math.max(size / iw, size / ih);
        const dw = iw * ratio;
        const dh = ih * ratio;
        sCtx.drawImage(img, -dw / 2, -dh / 2, dw, dh);
      }

      sCtx.restore();
      sCtx.filter = 'none';

      // Subtle per-layer warmth/cool tint clipped to drawn pixels
      if (Math.abs(layer.warmth) > 0.5) {
        sCtx.save();
        sCtx.globalCompositeOperation = 'source-atop';
        const alpha = (Math.abs(layer.warmth) / 50) * 0.24;
        sCtx.fillStyle =
          layer.warmth > 0
            ? `rgba(255, 164, 72, ${alpha.toFixed(3)})`
            : `rgba(74, 152, 255, ${alpha.toFixed(3)})`;
        sCtx.fillRect(0, 0, size, size);
        sCtx.restore();
      }

      // Preset alpha mask
      applyPresetMask(sCtx, layer, size);

      // Freehand brush mask (white opaque = keep, transparent = hide)
      if (layer.brushMaskDataUrl) {
        const maskImg = await getImg(layer.brushMaskDataUrl);
        if (maskImg) {
          sCtx.save();
          sCtx.globalCompositeOperation = 'destination-in';
          sCtx.drawImage(maskImg, 0, 0, size, size);
          sCtx.restore();
        }
      }

      // Composite layer onto main canvas
      ctx.save();
      ctx.globalAlpha = clampNumber(layer.opacity, 0, 100) / 100;
      ctx.globalCompositeOperation = layer.blendMode;
      ctx.drawImage(scratch, 0, 0, size, size);
      ctx.restore();
    }

    // Master grade pass (contrast / saturation)
    if (doc.masterContrast !== 100 || doc.masterSaturation !== 100) {
      sCtx.clearRect(0, 0, size, size);
      sCtx.filter = `contrast(${doc.masterContrast}%) saturate(${doc.masterSaturation}%)`;
      sCtx.drawImage(canvas, 0, 0, size, size);
      sCtx.filter = 'none';
      ctx.save();
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = 1;
      ctx.drawImage(scratch, 0, 0, size, size);
      ctx.restore();
    }

    // Master vignette
    if (doc.masterVignette > 0) {
      const vigAlpha = (clampNumber(doc.masterVignette, 0, 75) / 75) * 0.72;
      const vig = ctx.createRadialGradient(
        size / 2,
        size / 2,
        size * 0.28,
        size / 2,
        size / 2,
        size * 0.76
      );
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, `rgba(0,0,0,${vigAlpha.toFixed(3)})`);
      ctx.save();
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, size, size);
      ctx.restore();
    }

    // Master anti-banding grain
    if (doc.masterGrain > 0) {
      sCtx.clearRect(0, 0, size, size);
      renderProceduralTexture(sCtx, 'film-grain', size, 991);
      ctx.save();
      ctx.globalCompositeOperation = 'overlay';
      ctx.globalAlpha = (clampNumber(doc.masterGrain, 0, 60) / 60) * 0.34;
      ctx.drawImage(scratch, 0, 0, size, size);
      ctx.restore();
    }

    // Optional compliant typography overlay
    if (doc.applyTypography && doc.typography.typographyPlacement !== 'none') {
      await ensureCanvasFontLoaded(
        doc.typography.textFont ?? 'Manrope',
        doc.typography.textWeight ?? 700
      );
      drawSafeTypography(ctx, size, metadata, {
        placement: doc.typography.typographyPlacement,
        includeArtist: doc.typography.includeArtist,
        includeTitle: doc.typography.includeTitle,
        textColor: doc.typography.textColor,
        textScale: doc.typography.textScale,
        textUppercase: doc.typography.textUppercase,
        textFont: doc.typography.textFont,
        textWeight: doc.typography.textWeight,
        textBackdrop: doc.typography.textBackdrop,
        textTrackingEm: doc.typography.textTrackingEm,
      });
    }
  } finally {
    scratch.width = 0;
    scratch.height = 0;
  }
}

/**
 * Renders one offline Pixel Morph transition frame between images A and B at fraction t in [0, 1].
 */
export function renderPixelMorphFrame(
  canvas: HTMLCanvasElement,
  imgA: HTMLImageElement,
  imgB: HTMLImageElement,
  t: number,
  style: PixelMorphStyle,
  size: number
): void {
  const frac = clampNumber(t, 0, 1);
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = createSrgbContext(canvas, false);
  if (!ctx) return;

  const drawCover = (target: CanvasRenderingContext2D, img: HTMLImageElement) => {
    const iw = img.naturalWidth || img.width || 1;
    const ih = img.naturalHeight || img.height || 1;
    const sc = Math.max(size / iw, size / ih);
    const dw = iw * sc;
    const dh = ih * sc;
    target.drawImage(img, (size - dw) / 2, (size - dh) / 2, dw, dh);
  };

  drawCover(ctx, imgA);

  if (style === 'crossfade') {
    ctx.save();
    ctx.globalAlpha = frac;
    drawCover(ctx, imgB);
    ctx.restore();
    return;
  }

  if (style === 'double-exposure') {
    const peak = Math.sin(frac * Math.PI);
    ctx.save();
    ctx.globalAlpha = frac * 0.85;
    drawCover(ctx, imgB);
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = peak * 0.55;
    drawCover(ctx, frac < 0.5 ? imgB : imgA);
    ctx.restore();
    return;
  }

  const layer = document.createElement('canvas');
  layer.width = size;
  layer.height = size;
  const lCtx = createSrgbContext(layer, true);
  if (!lCtx) return;

  try {
    drawCover(lCtx, imgB);

    if (style === 'luma-dissolve') {
      const aCanvas = document.createElement('canvas');
      aCanvas.width = size;
      aCanvas.height = size;
      const aCtx = aCanvas.getContext('2d', { willReadFrequently: true });
      const bData = lCtx.getImageData(0, 0, size, size);
      if (aCtx) {
        drawCover(aCtx, imgA);
        const aData = aCtx.getImageData(0, 0, size, size);
        const threshold = frac * 255;
        const band = 56;
        for (let i = 0; i < bData.data.length; i += 4) {
          const luma =
            0.299 * aData.data[i] +
            0.587 * aData.data[i + 1] +
            0.114 * aData.data[i + 2];
          const alpha = clampNumber((threshold - luma + band) / (band * 2), 0, 1);
          bData.data[i + 3] = Math.round(alpha * 255);
        }
        lCtx.putImageData(bData, 0, 0);
      }
      aCanvas.width = 0;
      aCanvas.height = 0;
    } else {
      lCtx.save();
      lCtx.globalCompositeOperation = 'destination-in';
      const feather = 0.22;
      const p = frac;
      const s = clampNumber(p - feather / 2, 0, 1);
      const e = clampNumber(p + feather / 2, 0, 1);
      let g: CanvasGradient;
      if (style === 'radial-wave') {
        g = lCtx.createRadialGradient(
          size / 2,
          size / 2,
          0,
          size / 2,
          size / 2,
          size * 0.74
        );
        g.addColorStop(0, 'rgba(0,0,0,1)');
        g.addColorStop(s, 'rgba(0,0,0,1)');
        g.addColorStop(e, 'rgba(0,0,0,0)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
      } else if (style === 'diagonal-wipe') {
        g = lCtx.createLinearGradient(0, 0, size, size);
        g.addColorStop(0, 'rgba(0,0,0,1)');
        g.addColorStop(s, 'rgba(0,0,0,1)');
        g.addColorStop(e, 'rgba(0,0,0,0)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
      } else {
        g = lCtx.createLinearGradient(0, 0, size, 0);
        g.addColorStop(0, 'rgba(0,0,0,1)');
        g.addColorStop(s, 'rgba(0,0,0,1)');
        g.addColorStop(e, 'rgba(0,0,0,0)');
        g.addColorStop(1, 'rgba(0,0,0,0)');
      }
      lCtx.fillStyle = g;
      lCtx.fillRect(0, 0, size, size);
      lCtx.restore();
    }

    ctx.drawImage(layer, 0, 0, size, size);
  } finally {
    layer.width = 0;
    layer.height = 0;
  }
}
