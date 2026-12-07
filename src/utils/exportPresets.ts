export type ExportPresetId =
  | 'master-3000'
  | 'master-4000'
  | 'web-1400'
  | 'stories-9x16'
  | 'banner-16x9';

export interface ExportPreset {
  id: ExportPresetId;
  name: string;
  shortLabel: string;
  width: number;
  height: number;
  ratioLabel: string;
  quality: number;
  mode: 'square-master' | 'framed-backdrop';
  description: string;
}

export const EXPORT_PRESETS: readonly ExportPreset[] = [
  {
    id: 'master-3000',
    name: 'Стриминг-мастер (3000×3000)',
    shortLabel: '3000×3000 · 1:1',
    width: 3000,
    height: 3000,
    ratioLabel: '1:1',
    quality: 0.94,
    mode: 'square-master',
    description: 'Стандарт Spotify, Apple Music, Яндекс Музыки и VK (RGB JPG).',
  },
  {
    id: 'master-4000',
    name: 'Hi-Res мастер (4000×4000)',
    shortLabel: '4000×4000 · 1:1',
    width: 4000,
    height: 4000,
    ratioLabel: '1:1',
    quality: 0.95,
    mode: 'square-master',
    description: 'Максимальный запас чёткости для архивов и печати винила.',
  },
  {
    id: 'web-1400',
    name: 'Веб / Подкаст (1400×1400)',
    shortLabel: '1400×1400 · 1:1',
    width: 1400,
    height: 1400,
    ratioLabel: '1:1',
    quality: 0.92,
    mode: 'square-master',
    description: 'Лёгкий квадрат для Bandcamp, SoundCloud и превью.',
  },
  {
    id: 'stories-9x16',
    name: 'Stories / Canvas (1080×1920)',
    shortLabel: '1080×1920 · 9:16',
    width: 1080,
    height: 1920,
    ratioLabel: '9:16',
    quality: 0.92,
    mode: 'framed-backdrop',
    description: 'Вертикальный анонс для Stories, Reels и Shorts с размытым фоном.',
  },
  {
    id: 'banner-16x9',
    name: 'Промо-баннер (1600×900)',
    shortLabel: '1600×900 · 16:9',
    width: 1600,
    height: 900,
    ratioLabel: '16:9',
    quality: 0.92,
    mode: 'framed-backdrop',
    description: 'Горизонтальная обложка для YouTube, VK-поста и пресс-кита.',
  },
];

export function getExportPreset(id: ExportPresetId | string): ExportPreset {
  return EXPORT_PRESETS.find((p) => p.id === id) ?? EXPORT_PRESETS[0];
}

/**
 * Pure placement geometry for placing a sharp 1:1 cover centered over a full-bleed blurred backdrop.
 */
export function computeBackdropArtworkRect(
  canvasWidth: number,
  canvasHeight: number
): { x: number; y: number; size: number } {
  const isVertical = canvasHeight > canvasWidth;
  const size = isVertical
    ? Math.round(canvasWidth * 0.78)
    : Math.round(canvasHeight * 0.78);
  return {
    x: Math.round((canvasWidth - size) / 2),
    y: Math.round((canvasHeight - size) / 2),
    size,
  };
}
