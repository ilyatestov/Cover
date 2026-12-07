import type {
  AiConceptExpansionItem,
  ArtRecipe,
  BatchCountOption,
  ConceptStyleId,
  CoverAsset,
  GenerationReproducibilityRecord,
  ProceduralStyle,
  ProjectTypographySettings,
  PromptMotif,
  RefineMode,
  SvgOverlayBlendMode,
  VariationModeId,
} from '../types/cover';
import { sanitizeSvgMarkup } from '../../shared/svgSanitizer';
import { parsePromptToRecipe } from './coverRules';

export const BATCH_COUNT_OPTIONS: readonly BatchCountOption[] = [1, 2, 4, 8];

export interface ConceptStyleDefinition {
  id: ConceptStyleId;
  label: string;
  shortLabel: string;
  description: string;
  proceduralStyle: ProceduralStyle;
  preferredMotifs: readonly PromptMotif[];
  palettes: readonly [string, string, string, string][];
  grain: number;
  contrast: number;
  complexity: number;
  vignette: number;
  svgBlendMode: SvgOverlayBlendMode;
  svgOpacity: number;
  promptSuffixRu: string;
  promptSuffixEn: string;
}

export const CONCEPT_STYLES: readonly ConceptStyleDefinition[] = [
  {
    id: 'realistic-photo',
    label: 'Реалистичная фотография',
    shortLabel: 'Фотореализм',
    description: 'Документальная оптика 50мм, естественный свет и фактура без стилизации.',
    proceduralStyle: 'atmosphere',
    preferredMotifs: ['lighthouse', 'mountains', 'forest', 'city'],
    palettes: [
      ['#11161B', '#2C3A45', '#6B8294', '#E5ECEF'],
      ['#151412', '#3B3730', '#7D7567', '#ECE7DD'],
      ['#0F1716', '#253D3A', '#567873', '#DCE6E4'],
    ],
    grain: 14,
    contrast: 106,
    complexity: 6,
    vignette: 22,
    svgBlendMode: 'soft-light',
    svgOpacity: 74,
    promptSuffixRu:
      'реалистичная документальная фотография, средний формат Hasselblad 50мм, естественный рассеянный свет, высокая детализация фактур, без текста и рамок',
    promptSuffixEn:
      'authentic documentary editorial photograph, medium format Hasselblad 50mm f/2.8, natural diffused daylight, crisp optical detail, true-to-life tonal range, full-bleed square 1:1 album cover, strictly no text, no frame, no watermark',
  },
  {
    id: 'cinematic',
    label: 'Кинематографическая стилистика',
    shortLabel: 'Кино',
    description: 'Широкий анаморфный кадр, драматичный свет, туман и глубокий контраст.',
    proceduralStyle: 'eclipse',
    preferredMotifs: ['city', 'lighthouse', 'waves', 'mountains'],
    palettes: [
      ['#091119', '#123247', '#C96A32', '#F3D4B0'],
      ['#0B0D14', '#1F243B', '#B83244', '#F0CFD2'],
      ['#0A1414', '#183635', '#A8823A', '#EBE0C3'],
    ],
    grain: 22,
    contrast: 124,
    complexity: 7,
    vignette: 48,
    svgBlendMode: 'screen',
    svgOpacity: 82,
    promptSuffixRu:
      'кинематографичный кадр из авторского кино, анаморфный объектив, объёмный контровой свет, дымка, глубокие тени и выразительный цветокор, без текста и рамок',
    promptSuffixEn:
      'cinematic film still, anamorphic lens, dramatic chiaroscuro rim lighting, volumetric fog rays, rich atmospheric color grading, deep moody shadows, full-bleed square 1:1 album cover, strictly no text, no borders, no logos',
  },
  {
    id: 'abstract-minimal',
    label: 'Абстрактный минимализм',
    shortLabel: 'Минимализм',
    description: 'Чистое пространство, тихие тональные переходы и один точный акцент.',
    proceduralStyle: 'atmosphere',
    preferredMotifs: ['auto', 'moon'],
    palettes: [
      ['#15181E', '#2B313C', '#8C96A6', '#F1F3F6'],
      ['#1E1B18', '#4A433B', '#A89D8F', '#F4EFE8'],
      ['#0F1722', '#1F3047', '#4E6B91', '#E3EBF5'],
    ],
    grain: 10,
    contrast: 98,
    complexity: 3,
    vignette: 12,
    svgBlendMode: 'overlay',
    svgOpacity: 68,
    promptSuffixRu:
      'абстрактный минимализм в духе лейбла ECM, много свободного пространства, мягкий тональный градиент, одна лаконичная форма, без текста и рамок',
    promptSuffixEn:
      'ultra-clean abstract minimalism in ECM Records style, generous negative space, subtle tonal field transition, single sculptural focal form, serene museum-grade composition, full-bleed square 1:1 album cover, strictly no text, no frame',
  },
  {
    id: 'surrealism',
    label: 'Сюрреализм',
    shortLabel: 'Сюрреализм',
    description: 'Сновидческая метафора, невозможная геометрия, порталы и игра масштабов.',
    proceduralStyle: 'prism',
    preferredMotifs: ['eye', 'pyramid', 'moon', 'waves'],
    palettes: [
      ['#120F24', '#2F275C', '#9E5888', '#F2D7DF'],
      ['#0D1821', '#214559', '#D18B47', '#F6E8CE'],
      ['#14101C', '#382B4A', '#4FA39B', '#DAF2EE'],
    ],
    grain: 18,
    contrast: 114,
    complexity: 8,
    vignette: 34,
    svgBlendMode: 'screen',
    svgOpacity: 88,
    promptSuffixRu:
      'художественный сюрреализм, невозможная архитектура, парящие объекты, загадочный портал и атмосфера сна, галерейный уровень, без текста и рамок',
    promptSuffixEn:
      'fine-art metaphysical surrealism, impossible architecture, floating symbolic form, dreamlike twilight horizon, uncanny scale, poetic visual metaphor like Hipgnosis / 4AD album art, full-bleed square 1:1, strictly no text, no frame',
  },
  {
    id: 'cgi-3d',
    label: '3D и CGI',
    shortLabel: '3D / CGI',
    description: 'Скульптурный жидкий хром, стекло, преломление света и студийный рендер.',
    proceduralStyle: 'chrome',
    preferredMotifs: ['auto', 'pyramid', 'waves'],
    palettes: [
      ['#080B12', '#1B2538', '#3B6FD8', '#E8F0FC'],
      ['#0A0C0F', '#29303B', '#8E9BB0', '#F7F9FC'],
      ['#0B0D14', '#1F2C38', '#2BA6A0', '#E0F7F5'],
    ],
    grain: 6,
    contrast: 128,
    complexity: 7,
    vignette: 26,
    svgBlendMode: 'lighten',
    svgOpacity: 90,
    promptSuffixRu:
      'высокодетализированный 3D CGI рендер, скульптурное тёмное стекло и жидкий хром, физически корректное преломление света, студийный контровой блик, без текста и рамок',
    promptSuffixEn:
      'sculptural 3D CGI studio render, dark obsidian glass and brushed liquid chrome, physically based raytraced refraction and caustics, sharp studio rim reflections, Warp Records aesthetic, full-bleed square 1:1 album cover, strictly no text, no frame',
  },
  {
    id: 'digital-painting',
    label: 'Цифровая живопись',
    shortLabel: 'Живопись',
    description: 'Живописные мазки, богатая пигментная гармония и выразительная глубина.',
    proceduralStyle: 'risograph',
    preferredMotifs: ['mountains', 'forest', 'waves', 'moon'],
    palettes: [
      ['#1A1118', '#52263C', '#C75B46', '#F4DEC6'],
      ['#0F1D1A', '#234F43', '#C49A45', '#F2EAD0'],
      ['#121A2B', '#27426B', '#6E8FB8', '#EDE6DA'],
    ],
    grain: 28,
    contrast: 112,
    complexity: 8,
    vignette: 28,
    svgBlendMode: 'overlay',
    svgOpacity: 82,
    promptSuffixRu:
      'выразительная цифровая живопись маслом и гуашью, видимые фактурные мазки, глубокая светотень и богатая палитра, без текста и рамок',
    promptSuffixEn:
      'expressive contemporary digital painting with textured oil and gouache brushwork, layered atmospheric pigment washes, gallery-grade painterly light, evocative silhouette, full-bleed square 1:1 album cover, strictly no text, no frame',
  },
  {
    id: 'analog-photo',
    label: 'Аналоговая фотография',
    shortLabel: 'Плёнка 35мм',
    description: 'Зерно 35мм плёнки, мягкие поднятые тени, галяция и винтажный цвет.',
    proceduralStyle: 'eclipse',
    preferredMotifs: ['lighthouse', 'forest', 'city', 'moon'],
    palettes: [
      ['#1C1714', '#4A392E', '#B57B52', '#EFE1CE'],
      ['#16181A', '#3B4045', '#7B828A', '#E6E4DF'],
      ['#19141A', '#45303F', '#B05A66', '#F0DDD5'],
    ],
    grain: 52,
    contrast: 96,
    complexity: 5,
    vignette: 42,
    svgBlendMode: 'screen',
    svgOpacity: 66,
    promptSuffixRu:
      'аналоговая фотография на 35мм плёнку Kodak Portra / Cinestill, выраженное живое зерно, лёгкая галяция огней, мягкие тёплые тени, без текста и рамок',
    promptSuffixEn:
      'vintage 35mm analog film photograph shot on Leica M6, authentic organic silver halide film grain, subtle red halation glow, softly faded matte shadows, imperfect candid mood, full-bleed square 1:1 album cover, strictly no text, no frame',
  },
  {
    id: 'geometric-design',
    label: 'Геометрический дизайн',
    shortLabel: 'Геометрия',
    description: 'Швейцарская сетка, баухаус-плоскости, чёткие углы и плакатный ритм.',
    proceduralStyle: 'bauhaus',
    preferredMotifs: ['auto', 'pyramid'],
    palettes: [
      ['#101318', '#1D4ED8', '#DC2626', '#F3F1EA'],
      ['#141413', '#2E5E4E', '#D97706', '#F2EDE2'],
      ['#0F1419', '#374151', '#E11D48', '#F6F5F0'],
    ],
    grain: 8,
    contrast: 120,
    complexity: 6,
    vignette: 4,
    svgBlendMode: 'overlay',
    svgOpacity: 92,
    promptSuffixRu:
      'графический геометрический дизайн в стиле баухаус и швейцарского плаката, чёткие модульные плоскости, смелый контраст цветов, без текста и рамок',
    promptSuffixEn:
      'bold Swiss graphic design and Bauhaus geometric composition, crisp interlocking architectural shapes, disciplined grid rhythm, flat screenprint color blocks, museum poster aesthetic, full-bleed square 1:1 album cover, strictly no text, no letters, no frame',
  },
  {
    id: 'ai-auteur',
    label: 'Авторская интерпретация AI',
    shortLabel: 'Авторский AI',
    description: 'Неожиданная визуальная метафора, интерференция линий и смелый эксперимент.',
    proceduralStyle: 'topography',
    preferredMotifs: ['eye', 'waves', 'lighthouse', 'pyramid'],
    palettes: [
      ['#0B0E17', '#261C47', '#2563EB', '#E2E8F0'],
      ['#101412', '#263B2D', '#D95D39', '#F4EFE6'],
      ['#140C14', '#3D1E3B', '#38A3A5', '#E8F6F3'],
    ],
    grain: 24,
    contrast: 118,
    complexity: 9,
    vignette: 30,
    svgBlendMode: 'screen',
    svgOpacity: 88,
    promptSuffixRu:
      'смелая авторская арт-интерпретация, экспериментальная визуальная метафора звука, оптическая интерференция и неожиданный ракурс, без текста и рамок',
    promptSuffixEn:
      'avant-garde auteur album art direction, unexpected poetic metaphor of sound and memory, experimental light interference, hybrid sculptural-printmaking texture, distinctive independent label identity, full-bleed square 1:1, strictly no text, no frame',
  },
];

export function getConceptStyleById(id: ConceptStyleId): ConceptStyleDefinition {
  return CONCEPT_STYLES.find((s) => s.id === id) ?? CONCEPT_STYLES[0];
}

export interface VariationModeDefinition {
  id: VariationModeId;
  label: string;
  shortLabel: string;
  description: string;
  refineMode: RefineMode;
  preserveComposition: boolean;
  defaultStrength: number;
  aiInstructionRu: string;
}

export const VARIATION_MODES: readonly VariationModeDefinition[] = [
  {
    id: 'keep-composition-new-style',
    label: 'Сохранить композицию, изменить художественный стиль',
    shortLabel: 'Новый стиль',
    description: 'Тот же силуэт и расположение масс, но другая художественная техника.',
    refineMode: 'style-transfer',
    preserveComposition: true,
    defaultStrength: 62,
    aiInstructionRu:
      'Строго сохрани исходную композицию, расположение объектов и ракурс, но радикально измени художественный стиль и технику исполнения (например, переход в кинематографичную плёнку, скульптурный рендер или авторскую живопись).',
  },
  {
    id: 'keep-colors-new-objects',
    label: 'Сохранить цвета, изменить объекты',
    shortLabel: 'Новые объекты',
    description: 'Точно сохраняет цветовую палитру исходника, заменяя главный сюжет.',
    refineMode: 'object-edit',
    preserveComposition: false,
    defaultStrength: 74,
    aiInstructionRu:
      'Строго сохрани цветовую палитру, тональный баланс и настроение исходного изображения, но замени ключевые объекты и придумай новый выразительный силуэт в том же цветовом ключе.',
  },
  {
    id: 'keep-subject-new-env',
    label: 'Сохранить основной объект, изменить окружение',
    shortLabel: 'Новое окружение',
    description: 'Главный объект остаётся узнаваемым, фон и атмосфера меняются.',
    refineMode: 'object-edit',
    preserveComposition: true,
    defaultStrength: 66,
    aiInstructionRu:
      'Сохрани главный центральный объект/силуэт узнаваемым, но полностью перенеси его в новое атмосферное окружение, пейзаж или архитектурное пространство с согласованными тенями.',
  },
  {
    id: 'change-lighting',
    label: 'Изменить освещение',
    shortLabel: 'Освещение',
    description: 'Новый источник света, контраст, тени и драматургия кадра.',
    refineMode: 'lighting',
    preserveComposition: true,
    defaultStrength: 48,
    aiInstructionRu:
      'Сохрани сюжет и композицию, но драматично перестрой освещение: добавь выразительный контровой свет, глубокие мягкие тени, объёмную дымку и новый акцент света.',
  },
  {
    id: 'change-textures',
    label: 'Изменить текстуры',
    shortLabel: 'Текстуры',
    description: 'Новая фактура поверхности: зерно 35мм, бумага, стекло, металл или ризограф.',
    refineMode: 'refine',
    preserveComposition: true,
    defaultStrength: 46,
    aiInstructionRu:
      'Сохрани сюжет, композицию и основные цвета, но обнови тактильные текстуры и фактуры поверхностей (матовое стекло, зерно аналоговой плёнки, бумага, ризография или шероховатый камень).',
  },
  {
    id: 'change-palette',
    label: 'Изменить цветовую палитру',
    shortLabel: 'Палитра',
    description: 'Переосмысляет цветокоррекцию и цветовой контраст без ломки формы.',
    refineMode: 'lighting',
    preserveComposition: true,
    defaultStrength: 52,
    aiInstructionRu:
      'Сохрани объекты и геометрию кадра, но полностью замени цветовую палитру на новую гармоничную схему уровня независимого музыкального лейбла.',
  },
  {
    id: 'free-interpretation',
    label: 'Свободная интерпретация исходного изображения',
    shortLabel: 'Свободная версия',
    description: 'Творческое переосмысление духа и метафоры исходной обложки.',
    refineMode: 'refine',
    preserveComposition: false,
    defaultStrength: 78,
    aiInstructionRu:
      'Создай смелую свободную художественную интерпретацию, вдохновлённую настроением и темой исходного изображения, но с новой композицией, светом и визуальной метафорой.',
  },
  {
    id: 'brand-new-versions',
    label: 'Создать несколько совершенно новых версий',
    shortLabel: 'Совсем новые',
    description: 'Радикально свежие концепции, отталкивающиеся от идеи родителя.',
    refineMode: 'refine',
    preserveComposition: false,
    defaultStrength: 88,
    aiInstructionRu:
      'Используй исходное изображение лишь как далёкую отправную точку настроения и создай совершенно новую, оригинальную концепцию обложки с другим ракурсом, объектом и стилем.',
  },
];

export function getVariationModeById(id: VariationModeId): VariationModeDefinition {
  return VARIATION_MODES.find((v) => v.id === id) ?? VARIATION_MODES[0];
}

function seededRand(seed: number): () => number {
  let state = (Math.abs(Math.round(seed)) || 1) >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Generates a genuinely distinct, strictly sanitized procedural SVG composition overlay
 * tailored to each of the 9 artistic interpretation styles (never an outer frame, never <text>).
 */
export function buildConceptSvgOverlay(
  styleId: ConceptStyleId,
  seed: number,
  palette: readonly [string, string, string, string]
): string {
  const rand = seededRand(seed * 31 + styleId.length * 17);
  const [c0, c1, c2, c3] = palette;
  const cx = Math.round(340 + rand() * 320);
  const cy = Math.round(300 + rand() * 340);
  let inner = '';

  switch (styleId) {
    case 'realistic-photo': {
      // Optical depth-of-field bokeh planes + soft horizon haze band
      const hy = Math.round(480 + rand() * 140);
      inner = `
        <defs>
          <linearGradient id="rp-h" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${c3}" stop-opacity="0.22"/>
            <stop offset="55%" stop-color="${c2}" stop-opacity="0.06"/>
            <stop offset="100%" stop-color="${c0}" stop-opacity="0.45"/>
          </linearGradient>
          <radialGradient id="rp-l" cx="${Math.round(cx / 10)}%" cy="${Math.round((hy - 140) / 10)}%" r="48%">
            <stop offset="0%" stop-color="${c3}" stop-opacity="0.42"/>
            <stop offset="100%" stop-color="${c3}" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect x="0" y="0" width="1000" height="1000" fill="url(#rp-l)"/>
        <rect x="0" y="${hy}" width="1000" height="${1000 - hy}" fill="url(#rp-h)"/>
        <ellipse cx="${cx}" cy="${hy}" rx="${Math.round(220 + rand() * 160)}" ry="18" fill="${c3}" opacity="0.22"/>
        <circle cx="${Math.round(180 + rand() * 640)}" cy="${Math.round(180 + rand() * 240)}" r="${Math.round(28 + rand() * 44)}" fill="${c3}" opacity="0.1"/>
        <circle cx="${Math.round(180 + rand() * 640)}" cy="${Math.round(240 + rand() * 220)}" r="${Math.round(16 + rand() * 32)}" fill="${c3}" opacity="0.14"/>
      `;
      break;
    }
    case 'cinematic': {
      // Dramatic volumetric light shafts & anamorphic flare streaks
      const sx = Math.round(220 + rand() * 560);
      const sy = Math.round(220 + rand() * 260);
      inner = `
        <defs>
          <linearGradient id="cn-beam" x1="0" y1="0" x2="0.4" y2="1">
            <stop offset="0%" stop-color="${c3}" stop-opacity="0.48"/>
            <stop offset="100%" stop-color="${c2}" stop-opacity="0"/>
          </linearGradient>
          <linearGradient id="cn-streak" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="${c2}" stop-opacity="0"/>
            <stop offset="50%" stop-color="${c3}" stop-opacity="0.65"/>
            <stop offset="100%" stop-color="${c2}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        <polygon points="${sx},${sy} ${sx - 280},1000 ${sx + 90},1000" fill="url(#cn-beam)"/>
        <polygon points="${sx + 40},${sy} ${sx + 120},1000 ${sx + 420},1000" fill="url(#cn-beam)" opacity="0.55"/>
        <rect x="60" y="${sy - 4}" width="880" height="8" fill="url(#cn-streak)" opacity="0.7"/>
        <ellipse cx="${sx}" cy="${sy}" rx="240" ry="26" fill="${c2}" opacity="0.32"/>
        <circle cx="${sx}" cy="${sy}" r="36" fill="${c3}" opacity="0.58"/>
      `;
      break;
    }
    case 'abstract-minimal': {
      // Single quiet sculptural form surrounded by balanced negative space
      const variant = seed % 3;
      if (variant === 0) {
        inner = `
          <circle cx="500" cy="460" r="${Math.round(165 + rand() * 55)}" fill="${c3}" opacity="0.28"/>
          <line x1="180" y1="680" x2="820" y2="680" stroke="${c3}" stroke-width="2" opacity="0.4"/>
        `;
      } else if (variant === 1) {
        inner = `
          <rect x="370" y="210" width="260" height="520" rx="130" fill="${c3}" opacity="0.22"/>
          <circle cx="500" cy="340" r="56" fill="${c2}" opacity="0.45"/>
        `;
      } else {
        inner = `
          <path d="M 220 560 A 280 280 0 0 1 780 560 Z" fill="${c3}" opacity="0.26"/>
          <rect x="498" y="220" width="4" height="520" fill="${c3}" opacity="0.32"/>
        `;
      }
      break;
    }
    case 'surrealism': {
      // Floating metaphysical arch, orbiting spheres, split horizon stair/beam
      const px = Math.round(420 + rand() * 160);
      inner = `
        <defs>
          <linearGradient id="sr-portal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${c3}" stop-opacity="0.72"/>
            <stop offset="65%" stop-color="${c2}" stop-opacity="0.35"/>
            <stop offset="100%" stop-color="${c0}" stop-opacity="0.05"/>
          </linearGradient>
        </defs>
        <path d="M ${px - 155} 780 L ${px - 155} 400 A 155 155 0 0 1 ${px + 155} 400 L ${px + 155} 780 Z" fill="none" stroke="${c3}" stroke-width="3" opacity="0.58"/>
        <path d="M ${px - 115} 780 L ${px - 115} 415 A 115 115 0 0 1 ${px + 115} 415 L ${px + 115} 780 Z" fill="url(#sr-portal)"/>
        <ellipse cx="${px}" cy="310" rx="280" ry="52" fill="none" stroke="${c3}" stroke-width="2" opacity="0.45" transform="rotate(${Math.round(-16 + rand() * 32)} ${px} 310)"/>
        <circle cx="${px + 195}" cy="245" r="34" fill="${c3}" opacity="0.7"/>
        <circle cx="${px - 205}" cy="510" r="18" fill="${c2}" opacity="0.65"/>
        <polygon points="${px},540 ${px - 72},840 ${px + 72},840" fill="${c3}" opacity="0.24"/>
      `;
      break;
    }
    case 'cgi-3d': {
      // Glossy concentric sculpted rings & specular ribbon curves
      const tilt = Math.round(-28 + rand() * 56);
      inner = `
        <defs>
          <radialGradient id="cg-orb" cx="34%" cy="28%" r="68%">
            <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.82"/>
            <stop offset="32%" stop-color="${c3}" stop-opacity="0.45"/>
            <stop offset="72%" stop-color="${c2}" stop-opacity="0.35"/>
            <stop offset="100%" stop-color="${c0}" stop-opacity="0.05"/>
          </radialGradient>
        </defs>
        <g transform="rotate(${tilt} 500 500)">
          <ellipse cx="500" cy="500" rx="340" ry="125" fill="none" stroke="${c3}" stroke-width="16" opacity="0.25"/>
          <ellipse cx="500" cy="500" rx="340" ry="125" fill="none" stroke="#FFFFFF" stroke-width="2.5" opacity="0.62"/>
          <ellipse cx="500" cy="500" rx="250" ry="90" fill="none" stroke="${c2}" stroke-width="12" opacity="0.38"/>
        </g>
        <circle cx="${cx}" cy="${cy}" r="${Math.round(145 + rand() * 45)}" fill="url(#cg-orb)"/>
        <circle cx="${cx - 48}" cy="${cy - 52}" r="26" fill="#FFFFFF" opacity="0.46"/>
      `;
      break;
    }
    case 'digital-painting': {
      // Layered organic sweeping brush arcs & warm pigment washes
      const paths: string[] = [];
      for (let i = 0; i < 6; i++) {
        const y = Math.round(180 + i * 125 + (rand() - 0.5) * 60);
        const c1y = Math.round(y - 110 + rand() * 220);
        const c2y = Math.round(y - 110 + rand() * 220);
        const stroke = i % 2 === 0 ? c2 : c3;
        const width = Math.round(48 + rand() * 82);
        paths.push(
          `<path d="M -80 ${y} C 280 ${c1y}, 720 ${c2y}, 1080 ${y + Math.round((rand() - 0.5) * 90)}" fill="none" stroke="${stroke}" stroke-width="${width}" stroke-linecap="round" opacity="${(0.16 + rand() * 0.16).toFixed(2)}"/>`
        );
      }
      inner = paths.join('\n') + `<circle cx="${cx}" cy="${cy}" r="110" fill="${c3}" opacity="0.28"/>`;
      break;
    }
    case 'analog-photo': {
      // Soft film halation flare + subtle organic side light leak
      const leakSide = seed % 2 === 0 ? 0 : 760;
      inner = `
        <defs>
          <linearGradient id="an-leak" x1="${leakSide === 0 ? '0' : '1'}" y1="0" x2="${leakSide === 0 ? '1' : '0'}" y2="0.25">
            <stop offset="0%" stop-color="${c2}" stop-opacity="0.42"/>
            <stop offset="55%" stop-color="${c3}" stop-opacity="0.14"/>
            <stop offset="100%" stop-color="${c2}" stop-opacity="0"/>
          </linearGradient>
          <radialGradient id="an-halo" cx="${Math.round(cx / 10)}%" cy="${Math.round(cy / 10)}%" r="36%">
            <stop offset="0%" stop-color="${c3}" stop-opacity="0.48"/>
            <stop offset="45%" stop-color="${c2}" stop-opacity="0.24"/>
            <stop offset="100%" stop-color="${c0}" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <rect x="${leakSide}" y="0" width="240" height="1000" fill="url(#an-leak)"/>
        <circle cx="${cx}" cy="${cy}" r="320" fill="url(#an-halo)"/>
        <line x1="0" y1="${Math.round(620 + rand() * 120)}" x2="1000" y2="${Math.round(590 + rand() * 120)}" stroke="${c3}" stroke-width="1.5" opacity="0.18"/>
      `;
      break;
    }
    case 'geometric-design': {
      // Crisp Swiss / Bauhaus modular blocks, quarter circles, diagonals
      const gx = Math.round(160 + (seed % 3) * 120);
      const gy = Math.round(140 + ((seed >> 2) % 3) * 100);
      inner = `
        <rect x="${gx}" y="${gy}" width="260" height="260" fill="${c3}" opacity="0.34"/>
        <circle cx="${gx + 260}" cy="${gy + 260}" r="190" fill="${c2}" opacity="0.52"/>
        <path d="M ${gx} ${gy + 460} A 200 200 0 0 1 ${gx + 200} ${gy + 260} L ${gx + 200} ${gy + 460} Z" fill="${c1}" opacity="0.58"/>
        <polygon points="${gx + 260},${gy} ${gx + 460},${gy} ${gx + 260},${gy + 200}" fill="${c3}" opacity="0.45"/>
        <line x1="${gx}" y1="0" x2="${gx}" y2="1000" stroke="${c3}" stroke-width="2" opacity="0.24"/>
        <line x1="0" y1="${gy + 260}" x2="1000" y2="${gy + 260}" stroke="${c3}" stroke-width="2" opacity="0.24"/>
      `;
      break;
    }
    case 'ai-auteur': {
      // Kinetic wave interference / resonant contour rings
      const rings: string[] = [];
      const rx1 = Math.round(320 + rand() * 140);
      const ry1 = Math.round(340 + rand() * 140);
      const rx2 = Math.round(540 + rand() * 160);
      const ry2 = Math.round(480 + rand() * 160);
      for (let r = 60; r <= 360; r += 44) {
        rings.push(
          `<circle cx="${rx1}" cy="${ry1}" r="${r}" fill="none" stroke="${c3}" stroke-width="2" opacity="${(0.45 - r / 980).toFixed(2)}"/>`
        );
        rings.push(
          `<circle cx="${rx2}" cy="${ry2}" r="${r - 12}" fill="none" stroke="${c2}" stroke-width="2.2" opacity="${(0.48 - r / 960).toFixed(2)}"/>`
        );
      }
      inner = `
        ${rings.join('\n')}
        <polygon points="${rx1},${ry1 - 70} ${rx2},${ry2} ${rx1 - 50},${ry2 + 60}" fill="${c3}" opacity="0.16"/>
      `;
      break;
    }
  }

  const raw = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 1000">${inner}</svg>`;
  return sanitizeSvgMarkup(raw) ?? '';
}

/**
 * Selects N maximally diverse artistic concept styles for a batch of 1, 2, 4, or 8.
 * If the user pinned explicit styles, cycles through pinned styles first.
 */
export function pickBatchConceptStyles(
  count: BatchCountOption,
  selectedStyles: readonly ConceptStyleId[],
  seedOffset = 0
): ConceptStyleId[] {
  const pool: ConceptStyleId[] =
    selectedStyles.length > 0
      ? [...selectedStyles]
      : [
          'realistic-photo',
          'cinematic',
          'abstract-minimal',
          'surrealism',
          'cgi-3d',
          'digital-painting',
          'analog-photo',
          'geometric-design',
          'ai-auteur',
        ];
  const result: ConceptStyleId[] = [];
  const start = selectedStyles.length > 0 ? 0 : Math.abs(seedOffset) % pool.length;
  for (let i = 0; i < count; i++) {
    result.push(pool[(start + i) % pool.length]);
  }
  return result;
}

export function buildConceptRefinedPrompt(
  originalPrompt: string,
  styleId: ConceptStyleId
): { ru: string; en: string } {
  const def = getConceptStyleById(styleId);
  const clean = originalPrompt.trim();
  return {
    ru: `${clean} — ${def.promptSuffixRu}`,
    en: `${clean}. Style direction: ${def.promptSuffixEn}`,
  };
}

export interface BuiltConceptSpec {
  styleId: ConceptStyleId;
  styleLabel: string;
  shortLabel: string;
  seed: number;
  originalPrompt: string;
  refinedPromptRu: string;
  refinedPromptEn: string;
  artDirectionNote: string;
  recipe: ArtRecipe;
}

/**
 * Builds an independent, visually distinct ArtRecipe for one artistic concept style.
 * Optional reference palette and Gemini AI expansion overrides blend in cleanly.
 */
export function buildConceptRecipe(params: {
  originalPrompt: string;
  styleId: ConceptStyleId;
  seed: number;
  typography: ProjectTypographySettings;
  aiExpansion?: AiConceptExpansionItem | null;
  referencePalette?: readonly string[] | null;
}): BuiltConceptSpec {
  const { originalPrompt, styleId, seed, typography, aiExpansion, referencePalette } = params;
  const def = getConceptStyleById(styleId);
  const rand = seededRand(seed);
  const baseParsed = parsePromptToRecipe(originalPrompt, def.proceduralStyle, seed);

  let palette: [string, string, string, string] = aiExpansion?.palette
    ? [...aiExpansion.palette] as [string, string, string, string]
    : [...def.palettes[Math.abs(seed) % def.palettes.length]] as [string, string, string, string];

  if (referencePalette && referencePalette.length >= 2 && !aiExpansion) {
    // Subtly harmonize accent color from attached project reference without making all concepts identical
    palette = [
      palette[0],
      palette[1],
      referencePalette[Math.min(2, referencePalette.length - 1)] || palette[2],
      palette[3],
    ];
  }

  const promptDetectedMotif =
    baseParsed.motif && baseParsed.motif !== 'auto' ? baseParsed.motif : null;
  const chosenMotif: PromptMotif =
    styleId === 'abstract-minimal' || styleId === 'geometric-design' || styleId === 'cgi-3d'
      ? def.preferredMotifs[Math.abs(seed) % def.preferredMotifs.length]
      : promptDetectedMotif ?? def.preferredMotifs[Math.abs(seed) % def.preferredMotifs.length];

  const svgOverlay = buildConceptSvgOverlay(styleId, seed, palette);
  const refined = buildConceptRefinedPrompt(originalPrompt, styleId);
  const refinedPromptRu = aiExpansion?.refinedPromptRu?.trim() || refined.ru;
  const refinedPromptEn = aiExpansion?.refinedPromptEn?.trim() || refined.en;

  const recipe: ArtRecipe = {
    style: def.proceduralStyle,
    seed,
    palette,
    moodLabel: aiExpansion?.moodLabel?.trim() || def.label,
    motif: chosenMotif,
    grain: clamp(def.grain + Math.round((rand() - 0.5) * 8), 0, 80),
    contrast: clamp(def.contrast + Math.round((rand() - 0.5) * 10), 80, 145),
    complexity: clamp(def.complexity + Math.round((rand() - 0.5) * 2), 2, 10),
    focalX: Number(clamp(0.32 + rand() * 0.36, 0.2, 0.8).toFixed(2)),
    focalY: Number(clamp(0.28 + rand() * 0.38, 0.2, 0.8).toFixed(2)),
    vignette: clamp(def.vignette + Math.round((rand() - 0.5) * 10), 0, 80),
    generatedImageUrl: null,
    generatedProvider: undefined,
    hasProviderBadge: false,
    imageTrimPercent: 0,
    baseImageId: null,
    baseImageOpacity: 88,
    svgOverlay: svgOverlay || null,
    svgBlendMode: def.svgBlendMode,
    svgOpacity: def.svgOpacity,
    typographyPlacement: typography.typographyPlacement,
    includeArtist: typography.includeArtist,
    includeTitle: typography.includeTitle,
    textColor: typography.textColor,
    textScale: typography.textScale,
    textUppercase: typography.textUppercase,
    textFont: typography.textFont,
    textWeight: typography.textWeight,
    textBackdrop: typography.textBackdrop,
    textTrackingEm: typography.textTrackingEm,
    artDirectionNote:
      aiExpansion?.artDirectionNote?.trim() || `${def.label}: ${def.description}`,
    externalPromptRu: refinedPromptRu,
    externalPromptEn: refinedPromptEn,
  };

  return {
    styleId,
    styleLabel: def.label,
    shortLabel: def.shortLabel,
    seed,
    originalPrompt: originalPrompt.trim(),
    refinedPromptRu,
    refinedPromptEn,
    artDirectionNote: recipe.artDirectionNote ?? def.description,
    recipe,
  };
}

/**
 * Generates N deterministic, visually distinct concept specs from 1 prompt.
 */
export function buildConceptBatch(params: {
  originalPrompt: string;
  count: BatchCountOption;
  selectedStyles: readonly ConceptStyleId[];
  baseSeed: number;
  typography: ProjectTypographySettings;
  aiExpansions?: readonly AiConceptExpansionItem[] | null;
  referencePalette?: readonly string[] | null;
}): BuiltConceptSpec[] {
  const {
    originalPrompt,
    count,
    selectedStyles,
    baseSeed,
    typography,
    aiExpansions,
    referencePalette,
  } = params;
  const styles = pickBatchConceptStyles(count, selectedStyles, baseSeed);
  const expByStyle = new Map<ConceptStyleId, AiConceptExpansionItem>();
  for (const item of aiExpansions ?? []) {
    expByStyle.set(item.styleId, item);
  }

  return styles.map((styleId, idx) => {
    const itemSeed =
      count === 1
        ? Math.max(1, Math.round(baseSeed))
        : (((Math.max(1, Math.round(baseSeed)) + idx * 4219 + (idx + 1) * 137) % 999_999) + 1);
    return buildConceptRecipe({
      originalPrompt,
      styleId,
      seed: itemSeed,
      typography,
      aiExpansion: expByStyle.get(styleId) ?? null,
      referencePalette,
    });
  });
}

const ALL_MOTIFS: readonly PromptMotif[] = [
  'lighthouse',
  'mountains',
  'moon',
  'city',
  'waves',
  'forest',
  'eye',
  'pyramid',
];

const ALT_PALETTES: readonly [string, string, string, string][] = [
  ['#0C1220', '#1D3557', '#457B9D', '#F1FAEE'],
  ['#1A0B12', '#59162D', '#C93B52', '#F7D9D2'],
  ['#0B1612', '#1C4538', '#4A9E7E', '#E3F2EC'],
  ['#17120B', '#47341B', '#B8873D', '#F4E9D2'],
  ['#110E1D', '#32255A', '#7D5BA6', '#EAE4F5'],
  ['#101214', '#2D3238', '#7C8591', '#F0F2F5'],
];

function extractParentPalette(parent: CoverAsset): [string, string, string, string] {
  const rPal = parent.recipe?.palette ?? parent.recipeSnapshot?.palette;
  if (rPal && rPal.length === 4) {
    return [rPal[0], rPal[1], rPal[2], rPal[3]];
  }
  const mPal = parent.metrics?.palette ?? [];
  if (mPal.length >= 4) {
    return [mPal[0], mPal[1], mPal[2], mPal[3]];
  }
  if (mPal.length >= 2) {
    return [mPal[0], mPal[1], mPal[mPal.length - 1], '#EDEFF2'];
  }
  return ['#11151C', '#263244', '#4E6B91', '#E6ECF2'];
}

export interface BuiltVariationSpec {
  modeId: VariationModeId;
  modeLabel: string;
  shortLabel: string;
  seed: number;
  parentCoverId: string;
  parentCoverName: string;
  originalPrompt: string;
  refinedPromptRu: string;
  recipe: ArtRecipe;
}

/**
 * Generates N local/hybrid variations derived from an existing parent CoverAsset,
 * strictly following the requested VariationModeId and preserving lineage.
 */
export function buildVariationBatch(params: {
  parent: CoverAsset;
  modeId: VariationModeId;
  count: 1 | 2 | 4;
  customNote?: string;
  baseSeed: number;
  typography: ProjectTypographySettings;
}): BuiltVariationSpec[] {
  const { parent, modeId, count, customNote, baseSeed, typography } = params;
  const modeDef = getVariationModeById(modeId);
  const parentPalette = extractParentPalette(parent);
  const parentPrompt = parent.prompt?.trim() || parent.name;
  const noteSuffix = customNote?.trim() ? ` · ${customNote.trim()}` : '';
  const parentRecipe = parent.recipe;
  const baseStyle: ProceduralStyle = parentRecipe?.style ?? 'atmosphere';
  const baseMotif: PromptMotif = parentRecipe?.motif ?? 'auto';

  return Array.from({ length: count }, (_, idx) => {
    const seed = (((Math.max(1, baseSeed) + (idx + 1) * 3571 + modeId.length * 97) % 999_999) + 1);
    const rand = seededRand(seed);
    const conceptStyle = CONCEPT_STYLES[(Math.abs(seed) + idx * 2) % CONCEPT_STYLES.length];

    let recipe: ArtRecipe = {
      style: baseStyle,
      seed,
      palette: [...parentPalette] as [string, string, string, string],
      moodLabel: `${modeDef.shortLabel} #${idx + 1}`,
      motif: baseMotif,
      grain: parentRecipe?.grain ?? 18,
      contrast: parentRecipe?.contrast ?? 106,
      complexity: parentRecipe?.complexity ?? 6,
      focalX: parentRecipe?.focalX ?? 0.5,
      focalY: parentRecipe?.focalY ?? 0.46,
      vignette: parentRecipe?.vignette ?? 24,
      generatedImageUrl: null,
      hasProviderBadge: false,
      baseImageId: parent.id,
      baseImageOpacity: 82,
      svgOverlay: null,
      svgBlendMode: 'overlay',
      svgOpacity: 72,
      typographyPlacement: typography.typographyPlacement,
      includeArtist: typography.includeArtist,
      includeTitle: typography.includeTitle,
      textColor: typography.textColor,
      textScale: typography.textScale,
      textUppercase: typography.textUppercase,
      textFont: typography.textFont,
      textWeight: typography.textWeight,
      textBackdrop: typography.textBackdrop,
      textTrackingEm: typography.textTrackingEm,
      artDirectionNote: `${modeDef.label}${noteSuffix} (родитель: ${parent.name})`,
    };

    switch (modeId) {
      case 'keep-composition-new-style': {
        recipe = {
          ...recipe,
          style: conceptStyle.proceduralStyle,
          baseImageId: parent.id,
          baseImageOpacity: clamp(62 + (idx % 2) * 14, 52, 78),
          svgOverlay: buildConceptSvgOverlay(conceptStyle.id, seed, parentPalette),
          svgBlendMode: conceptStyle.svgBlendMode,
          svgOpacity: 84,
          grain: conceptStyle.grain,
          contrast: conceptStyle.contrast,
          moodLabel: `Стиль: ${conceptStyle.shortLabel}`,
        };
        break;
      }
      case 'keep-colors-new-objects': {
        const nextMotifCandidates = ALL_MOTIFS.filter((m) => m !== baseMotif);
        const newMotif = nextMotifCandidates[(idx + seed) % nextMotifCandidates.length];
        recipe = {
          ...recipe,
          style: conceptStyle.proceduralStyle,
          palette: [...parentPalette] as [string, string, string, string],
          motif: newMotif,
          baseImageId: null,
          svgOverlay: buildConceptSvgOverlay(conceptStyle.id, seed, parentPalette),
          svgBlendMode: 'screen',
          svgOpacity: 58,
          focalX: Number(clamp(0.35 + rand() * 0.3, 0.22, 0.78).toFixed(2)),
          focalY: Number(clamp(0.32 + rand() * 0.32, 0.22, 0.78).toFixed(2)),
          moodLabel: `Цвета родителя · новый объект`,
        };
        break;
      }
      case 'keep-subject-new-env': {
        const altPal = ALT_PALETTES[(seed + idx) % ALT_PALETTES.length];
        recipe = {
          ...recipe,
          style: (['atmosphere', 'eclipse', 'topography', 'prism'] as ProceduralStyle[])[idx % 4],
          palette: [...altPal] as [string, string, string, string],
          motif: baseMotif !== 'auto' ? baseMotif : 'lighthouse',
          baseImageId: parent.id,
          baseImageOpacity: 58,
          svgOverlay: buildConceptSvgOverlay('cinematic', seed, altPal),
          svgBlendMode: 'screen',
          svgOpacity: 78,
          vignette: 38,
          moodLabel: `Новое окружение #${idx + 1}`,
        };
        break;
      }
      case 'change-lighting': {
        const lightPresets = [
          { contrast: 132, vignette: 58, blend: 'screen' as SvgOverlayBlendMode, label: 'Контровой свет' },
          { contrast: 94, vignette: 14, blend: 'soft-light' as SvgOverlayBlendMode, label: 'Рассеянный туман' },
          { contrast: 122, vignette: 44, blend: 'overlay' as SvgOverlayBlendMode, label: 'Глубокие тени' },
          { contrast: 112, vignette: 28, blend: 'lighten' as SvgOverlayBlendMode, label: 'Сумеречный блик' },
        ];
        const lp = lightPresets[idx % lightPresets.length];
        recipe = {
          ...recipe,
          baseImageId: parent.id,
          baseImageOpacity: 88,
          contrast: lp.contrast,
          vignette: lp.vignette,
          focalX: Number((0.25 + (idx * 0.18) % 0.52).toFixed(2)),
          focalY: Number((0.22 + (idx * 0.14) % 0.44).toFixed(2)),
          svgOverlay: buildConceptSvgOverlay('cinematic', seed, parentPalette),
          svgBlendMode: lp.blend,
          svgOpacity: 74,
          moodLabel: lp.label,
        };
        break;
      }
      case 'change-textures': {
        const texPresets: Array<{
          style: ProceduralStyle;
          grain: number;
          svgStyle: ConceptStyleId;
          label: string;
        }> = [
          { style: 'risograph', grain: 58, svgStyle: 'analog-photo', label: 'Плёнка 35мм' },
          { style: 'topography', grain: 26, svgStyle: 'ai-auteur', label: 'Резонанс линий' },
          { style: 'chrome', grain: 8, svgStyle: 'cgi-3d', label: 'Глянец и стекло' },
          { style: 'risograph', grain: 42, svgStyle: 'digital-painting', label: 'Живописная бумага' },
        ];
        const tp = texPresets[idx % texPresets.length];
        recipe = {
          ...recipe,
          style: tp.style,
          baseImageId: parent.id,
          baseImageOpacity: 78,
          grain: tp.grain,
          svgOverlay: buildConceptSvgOverlay(tp.svgStyle, seed, parentPalette),
          svgBlendMode: 'overlay',
          svgOpacity: 68,
          moodLabel: tp.label,
        };
        break;
      }
      case 'change-palette': {
        const altPal = ALT_PALETTES[(idx * 2 + (seed % ALT_PALETTES.length)) % ALT_PALETTES.length];
        recipe = {
          ...recipe,
          palette: [...altPal] as [string, string, string, string],
          baseImageId: parent.id,
          baseImageOpacity: 68,
          svgOverlay: buildConceptSvgOverlay('abstract-minimal', seed, altPal),
          svgBlendMode: 'overlay',
          svgOpacity: 80,
          contrast: 114,
          moodLabel: `Палитра #${idx + 1}`,
        };
        break;
      }
      case 'free-interpretation': {
        const built = buildConceptRecipe({
          originalPrompt: `${parentPrompt}${noteSuffix}`,
          styleId: conceptStyle.id,
          seed,
          typography,
          referencePalette: parentPalette,
        });
        recipe = {
          ...built.recipe,
          baseImageId: idx % 2 === 0 ? parent.id : null,
          baseImageOpacity: 42,
          moodLabel: `Интерпретация · ${conceptStyle.shortLabel}`,
          artDirectionNote: `Свободная интерпретация «${parent.name}» в стиле ${conceptStyle.label}${noteSuffix}`,
        };
        break;
      }
      case 'brand-new-versions': {
        const freshStyle = CONCEPT_STYLES[(idx * 2 + 1 + (seed % 3)) % CONCEPT_STYLES.length];
        const built = buildConceptRecipe({
          originalPrompt: `${parentPrompt}${noteSuffix}`,
          styleId: freshStyle.id,
          seed,
          typography,
        });
        recipe = {
          ...built.recipe,
          baseImageId: null,
          moodLabel: `Новая версия · ${freshStyle.shortLabel}`,
          artDirectionNote: `Совершенно новая концепция от «${parent.name}» (${freshStyle.label})${noteSuffix}`,
        };
        break;
      }
    }

    const refinedPromptRu = `${modeDef.label}. Базовый промпт: ${parentPrompt}${noteSuffix}`;
    return {
      modeId,
      modeLabel: modeDef.label,
      shortLabel: modeDef.shortLabel,
      seed,
      parentCoverId: parent.id,
      parentCoverName: parent.name,
      originalPrompt: parentPrompt,
      refinedPromptRu,
      recipe,
    };
  });
}

export function buildReproducibilityRecord(params: {
  originalPrompt: string;
  refinedPrompt: string;
  refinedPromptEn?: string;
  model: string;
  provider: string;
  seed?: number;
  conceptStyleId?: ConceptStyleId;
  variationModeId?: VariationModeId;
  recipe: ArtRecipe;
  referenceIds?: readonly string[];
  parentCoverId?: string | null;
  parentCoverName?: string;
  extraParams?: Record<string, string | number | boolean>;
}): GenerationReproducibilityRecord {
  const cDef = params.conceptStyleId ? getConceptStyleById(params.conceptStyleId) : null;
  const vDef = params.variationModeId ? getVariationModeById(params.variationModeId) : null;
  return {
    originalPrompt: params.originalPrompt.trim(),
    refinedPrompt: params.refinedPrompt.trim() || params.originalPrompt.trim(),
    refinedPromptEn: params.refinedPromptEn?.trim() || undefined,
    model: params.model,
    provider: params.provider,
    seed: typeof params.seed === 'number' ? params.seed : params.recipe.seed,
    conceptStyleId: params.conceptStyleId,
    conceptStyleLabel: cDef?.label,
    variationModeId: params.variationModeId,
    variationModeLabel: vDef?.label,
    parameters: {
      style: params.recipe.style,
      motif: params.recipe.motif ?? 'auto',
      grain: params.recipe.grain,
      contrast: params.recipe.contrast,
      complexity: params.recipe.complexity,
      vignette: params.recipe.vignette,
      focalX: params.recipe.focalX,
      focalY: params.recipe.focalY,
      typography: params.recipe.typographyPlacement,
      ...(params.extraParams ?? {}),
    },
    referenceIds: Array.from(new Set((params.referenceIds ?? []).filter(Boolean))),
    parentCoverId: params.parentCoverId ?? null,
    parentCoverName: params.parentCoverName,
    createdAt: Date.now(),
  };
}
