import { strToU8, zipSync } from 'fflate';
import type { CoverAsset, ModerationReport, ReleaseMetadata } from '../types/cover';
import { resolveCoverTextStatus } from './coverRules';

/**
 * Formats a clean plain-text Russian moderation summary included in the exported ZIP Release Pack.
 */
export function formatModerationReportText(
  cover: CoverAsset,
  metadata: ReleaseMetadata,
  report: ModerationReport
): string {
  const statusLabel = (s: 'pass' | 'warn' | 'fail' | 'pending') =>
    s === 'pass'
      ? '[OK]'
      : s === 'warn'
      ? '[ВНИМАНИЕ]'
      : s === 'pending'
      ? '[ОЖИДАЕТ]'
      : '[ОШИБКА]';

  const lines: string[] = [
    'SLEEVE Cover Studio — Отчёт проверки обложки',
    '============================================',
    `Дата экспорта: ${new Date().toISOString()}`,
    `Файл: ${cover.name}`,
    `Артист(ы): ${metadata.mainArtists || '—'}${
      metadata.featuredArtists ? ` ${metadata.featPrefix} ${metadata.featuredArtists}` : ''
    }`,
    `Релиз: ${metadata.releaseTitle || '—'}`,
    `Профиль правил: ${report.profileName}`,
    `Итоговый статус: ${statusLabel(report.overall)} · Балл ${report.score}/100 (${report.passedCount}/${report.totalCount} ок, ${report.warnCount} замеч., ${report.failCount} ошиб.)`,
    '',
    'Исходные параметры:',
    `- Разрешение (рабочее): ${cover.metrics ? `${cover.metrics.width}×${cover.metrics.height} px` : '—'}`,
    `- Нативный исходник: ${
      cover.resolutionInfo
        ? `${cover.resolutionInfo.nativeWidth}×${cover.resolutionInfo.nativeHeight} px${
            cover.resolutionInfo.isUpscaled
              ? ` (апскейл ${cover.resolutionInfo.upscaleFactor.toFixed(1)}×)`
              : ''
          }`
        : cover.sourceSize
        ? `${cover.sourceSize} px`
        : '—'
    }`,
    `- Цветовой профиль: ${cover.metrics?.colorProfileName ?? cover.metrics?.colorSpace ?? '—'}`,
    `- Статус текста: ${
      resolveCoverTextStatus(cover) === 'no-text'
        ? 'Без текста'
        : resolveCoverTextStatus(cover) === 'has-text'
        ? `Есть текст («${cover.coverText || 'не заполнен'}»)`
        : 'Не проверено'
    }`,
    ...(cover.ocrRawText !== undefined
      ? [`- Сырой OCR (без обрезки): «${cover.ocrRawText}»`]
      : []),
    `- Режим генерации: ${cover.generationMode ?? cover.source}`,
    `- Seed: ${cover.seed ?? '—'}`,
    `- Родительские обложки: ${
      (cover.parentIds ?? cover.parents ?? []).length > 0
        ? (cover.parentIds ?? cover.parents ?? []).join(', ')
        : 'нет'
    }`,
    `- Промпт: ${cover.prompt ?? '—'}`,
    '',
    'Чек-лист правил дистрибуции:',
    ...report.items.map(
      (item, idx) =>
        `${idx + 1}. ${statusLabel(item.status)} ${item.title} — ${item.actual} (норма: ${item.expected})\n   ${item.detail}`
    ),
    '',
    'Правовое подтверждение автора:',
    `- Права / оригинальное создание: ${cover.attestation.ownsRights ? 'подтверждено' : 'не отмечено'}`,
    `- Отсутствие плагиата: ${cover.attestation.noPlagiarism ? 'подтверждено' : 'не отмечено'}`,
    `- Согласие изображённых лиц: ${cover.attestation.personConsent ? 'подтверждено' : 'не отмечено'}`,
  ];

  return lines.join('\n');
}

export interface ReleaseZipInput {
  masterBytes: Uint8Array;
  masterExt: 'jpg' | 'png';
  cleanNoTextBytes?: Uint8Array;
  size1400Bytes: Uint8Array;
  size640Bytes: Uint8Array;
  cover: CoverAsset;
  metadata: ReleaseMetadata;
  report: ModerationReport;
}

/**
 * Pure client-side ZIP assembly using fflate (level 1 because JPEG/PNG payloads are already compressed).
 */
export function buildReleaseZipBytes(input: ReleaseZipInput): Uint8Array {
  const { masterExt, cover, metadata, report } = input;
  const files: Record<string, Uint8Array> = {
    [`01_master_3000x3000_sRGB.${masterExt}`]: input.masterBytes,
    [`03_social_1400x1400.${masterExt}`]: input.size1400Bytes,
    [`04_playlist_640x640.${masterExt}`]: input.size640Bytes,
    '05_moderation_report.txt': strToU8(formatModerationReportText(cover, metadata, report)),
    '05_moderation_report.json': strToU8(
      JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          metadata,
          cover: {
            id: cover.id,
            name: cover.name,
            source: cover.source,
            generationMode: cover.generationMode ?? cover.source,
            sourceSize: cover.sourceSize ?? null,
            upscaledFrom: cover.upscaledFrom ?? null,
            resolutionInfo: cover.resolutionInfo ?? null,
            colorProfileName: cover.metrics?.colorProfileName ?? null,
            textStatus: resolveCoverTextStatus(cover),
            textFree: resolveCoverTextStatus(cover) === 'no-text',
            coverText: cover.coverText,
            ocrRawText: cover.ocrRawText ?? cover.aiAudit?.detectedTextExact ?? null,
            attestation: cover.attestation,
          },
          report,
        },
        null,
        2
      )
    ),
    '06_recipe.json': strToU8(
      JSON.stringify(
        {
          version: 2,
          id: cover.id,
          name: cover.name,
          seed: cover.seed ?? null,
          prompt: cover.prompt ?? null,
          resolutionInfo: cover.resolutionInfo ?? null,
          parentIds: cover.parentIds ?? cover.parents ?? [],
          recipe: cover.recipe ?? null,
          hybridConfig: cover.hybridConfig ?? null,
        },
        null,
        2
      )
    ),
  };

  if (input.cleanNoTextBytes && input.cleanNoTextBytes.length > 0) {
    files[`02_clean_notext_3000x3000.${masterExt}`] = input.cleanNoTextBytes;
  }

  return zipSync(files, { level: 1 });
}

export function triggerZipDownload(bytes: Uint8Array, filenameBase: string): {
  filename: string;
  sizeBytes: number;
} {
  const safeBase =
    filenameBase
      .trim()
      .replace(/[^a-zA-Z0-9а-яА-ЯёЁ._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'sleeve_release';
  const filename = `${safeBase}_release_pack.zip`;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy], { type: 'application/zip' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return { filename, sizeBytes: bytes.byteLength };
}
