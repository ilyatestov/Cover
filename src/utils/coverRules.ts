import type {
  ArtRecipe,
  CoverAsset,
  CoverTextStatus,
  DistributorProfileId,
  FeatPrefix,
  ModerationReport,
  ProceduralStyle,
  PromptMotif,
  RankedCover,
  ReleaseMetadata,
  RuleCheckItem,
  TechnicalMetrics,
} from '../types/cover';
import {
  DEFAULT_PROFILE_ID,
  DISTRIBUTOR_PROFILES,
  getDistributorProfile,
} from '../../shared/rulesProfiles';

export { DEFAULT_PROFILE_ID, DISTRIBUTOR_PROFILES, getDistributorProfile };

export const MIN_COVER_SIZE = getDistributorProfile().technical.minSize;
export const ALLOWED_FEAT_PREFIXES: readonly FeatPrefix[] = ['Feat', 'feat', 'feat.', 'ft'];

/** Symbols forbidden on covers (X is handled contextually so names like SHAMONXE pass). */
const ALWAYS_FORBIDDEN_SYMBOLS_RE = /[&«»\-—–()]/g;

/** Standalone X/x/× used as a separator between words/artists (e.g. "SHAMONXE x KIRA"). */
const SEPARATOR_X_RE = /(?:^|\s)([XxХх×])(?=\s|$)/g;

/** Non-standard featuring variants or quoted feat prefixes. */
const INVALID_FEAT_RE =
  /(?:["'«»](?:feat\.?|ft\.?)["'«»]|\b(?:ft\.|featuring|feat:|ft:|при\s+уч\.?|совм\.?\s+с)\b)/gi;

/** Banned extra text: URLs, audio formats, streaming platforms, QR mentions, promos. */
const BANNED_CONTENT_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  {
    label: 'ссылка или домен',
    regex: /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|ru|net|org|io|me|link|fm|tv|cc)\b)/i,
  },
  {
    label: 'формат аудиофайла',
    regex: /\b(?:dolby\s*atmos|lossless|hi-?res|24\s*(?:bit|бита|бит)|16\s*(?:bit|бит)|flac|mp3|wav|spatial\s*audio|mastered\s*for\s*itunes|dsd|360\s*reality)\b/i,
  },
  {
    label: 'бренд или сервис',
    regex: /\b(?:spotify|apple\s*music|yandex\s*music|яндекс\s*музыка|vk\s*музыка|vk\s*music|deezer|tidal|shazam|youtube|tiktok|soundcloud|instagram|telegram|beatport)\b/i,
  },
  {
    label: 'QR-код или соцсеть',
    regex: /(?:qr[\s-]*code|qr[\s-]*код|@[a-z0-9_.]{2,})/i,
  },
  {
    label: 'служебная или рекламная надпись',
    regex: /\b(?:exclusive|эксклюзив|new\s*single|новый\s*сингл|новинка|promo|промо|demo|демо|prod\.?\s*by|сведение|mastering|купить|скачать|out\s*now)\b/i,
  },
];

export function splitArtistList(raw: string): string[] {
  return raw
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Collapses whitespace to inspect exact string matching.
 */
function normalizeSpaces(str: string): string {
  return str.replace(/\s+/g, ' ').trim();
}

/**
 * Removes all spaces (including Unicode thin/hair/NBSP) and dots/middots to compare
 * character sequences like "S H A M O N X E" against "SHAMONXE".
 */
function compactLetters(str: string): string {
  return str.replace(/[\s\u00A0\u2000-\u200B\u202F\u205F\u3000.·•_]+/g, '').toLocaleLowerCase('ru-RU');
}

/**
 * Detects if a target phrase (e.g. "SHAMONXE") was written with spaces or dots
 * inserted between individual letters (e.g. "S H A M O N X E" or "S.H.A.M.O.N.X.E").
 */
export function detectSpacedTokenMismatch(
  coverText: string,
  expectedToken: string
): { onCover: string; inForm: string } | null {
  const cleanExpected = normalizeSpaces(expectedToken);
  if (!cleanExpected || cleanExpected.length < 3) return null;

  // Reject hidden Unicode hair/thin/zero-width spacing inside an otherwise matching word
  const hasThinSpace = /[\u2000-\u200B\u202F\u205F]/.test(coverText);

  // Exact contiguous token match already present -> no spacing mismatch for this token.
  const escapedExact = cleanExpected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRe = new RegExp(`(^|[^\\p{L}\\p{N}])${escapedExact}(?=$|[^\\p{L}\\p{N}])`, 'iu');
  if (!hasThinSpace && exactRe.test(coverText)) {
    return null;
  }

  // Build regex allowing horizontal spaces, Unicode spacing chars, or dots between characters.
  const chars = Array.from(cleanExpected.replace(/\s+/g, ''));
  if (chars.length < 3) return null;
  const spacedPattern = chars
    .map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s\\u00A0\\u2000-\\u200B\\u202F\\u205F\\u3000.·•_]{0,3}');
  const spacedRe = new RegExp(spacedPattern, 'iu');
  const match = coverText.match(spacedRe);

  if (match) {
    const matchedRaw = match[0].trim();
    const containsExoticSpace = /[\u2000-\u200B\u202F\u205F\u00A0]/.test(matchedRaw);
    if (
      containsExoticSpace ||
      normalizeSpaces(matchedRaw).toLocaleLowerCase('ru-RU') !== cleanExpected.toLocaleLowerCase('ru-RU')
    ) {
      return {
        onCover: matchedRaw,
        inForm: cleanExpected,
      };
    }
  }

  // Fallback for full line comparison when single-letter tokens dominate.
  const lines = coverText
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);
  for (const line of lines) {
    if (
      compactLetters(line) === compactLetters(cleanExpected) &&
      normalizeSpaces(line).toLocaleLowerCase('ru-RU') !== cleanExpected.toLocaleLowerCase('ru-RU')
    ) {
      return {
        onCover: line,
        inForm: cleanExpected,
      };
    }
  }

  return null;
}

/**
 * Finds forbidden characters in text while protecting letters inside actual artist/title names
 * (for example, the "X" inside "SHAMONXE" is valid, while "SHAMONXE X KIRA" is flagged).
 */
export function findForbiddenSymbols(
  text: string,
  allowedNames: string[] = []
): string[] {
  const found = new Set<string>();
  const directMatches = text.match(ALWAYS_FORBIDDEN_SYMBOLS_RE);
  if (directMatches) {
    for (const sym of directMatches) {
      // Allow hyphen only if literally inside an artist name/title? No — the rule strictly forbids `-`.
      found.add(sym);
    }
  }

  // Collapse spaced-out occurrences of known names (e.g. "S H A M O N X E" -> "SHAMONXE")
  // before checking for standalone separator "X", avoiding a duplicate error on top of text-spacing.
  let textForXCheck = text;
  for (const name of allowedNames) {
    const mismatch = detectSpacedTokenMismatch(textForXCheck, name);
    if (mismatch) {
      const escaped = mismatch.onCover.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      textForXCheck = textForXCheck.replace(new RegExp(escaped, 'gi'), mismatch.inForm);
    }
  }

  // Check standalone X/x/× separators, skipping if literally a standalone single-letter artist name.
  const lowerAllowedSingleX = allowedNames.some(
    (n) => n.trim().toLocaleLowerCase('ru-RU') === 'x'
  );
  if (!lowerAllowedSingleX) {
    const xMatches = Array.from(textForXCheck.matchAll(SEPARATOR_X_RE));
    if (xMatches.length > 0) {
      found.add('X');
    }
  }

  return Array.from(found);
}

/**
 * Builds canonical, distributor-safe artist and title lines from release form metadata.
 */
export function buildCompliantCoverLines(metadata: ReleaseMetadata): {
  artistLine: string;
  titleLine: string;
  combined: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  const main = splitArtistList(metadata.mainArtists);
  const feat = splitArtistList(metadata.featuredArtists);
  const prefix: FeatPrefix = ALLOWED_FEAT_PREFIXES.includes(metadata.featPrefix)
    ? metadata.featPrefix
    : 'feat.';

  const cleanPart = (value: string): string =>
    normalizeSpaces(
      value
        .replace(/[«»()]/g, '')
        .replace(/\s*[&]\s*/g, ', ')
        .replace(/\s+[XxХх×]\s+/g, ', ')
        .replace(/\s*[-—–]\s*/g, ' ')
    );

  const cleanedMain = main.map(cleanPart).filter(Boolean);
  const cleanedFeat = feat.map(cleanPart).filter(Boolean);
  const cleanedTitle = cleanPart(metadata.releaseTitle);

  if (findForbiddenSymbols(metadata.mainArtists, main).length > 0) {
    warnings.push('В поле основных артистов есть запрещённые символы — они убраны в предпросмотре.');
  }
  if (findForbiddenSymbols(metadata.featuredArtists, feat).length > 0) {
    warnings.push('В поле приглашённых артистов есть запрещённые символы.');
  }
  if (findForbiddenSymbols(metadata.releaseTitle, [metadata.releaseTitle]).length > 0) {
    warnings.push('В названии релиза есть запрещённые символы (&, «», -, X, ()).');
  }

  let artistLine = cleanedMain.join(', ');
  if (cleanedFeat.length > 0) {
    artistLine = artistLine
      ? `${artistLine} ${prefix} ${cleanedFeat.join(', ')}`
      : `${prefix} ${cleanedFeat.join(', ')}`;
  }

  const combined = [artistLine, cleanedTitle].filter(Boolean).join('\n');
  return { artistLine, titleLine: cleanedTitle, combined, warnings };
}

/**
 * Sanitizes an arbitrary draft cover text into a rule-compliant version using release metadata.
 */
export function sanitizeCoverText(
  rawText: string,
  metadata: ReleaseMetadata
): { sanitized: string; changes: string[] } {
  const changes: string[] = [];
  let text = rawText.trim();
  const preferredPrefix = ALLOWED_FEAT_PREFIXES.includes(metadata.featPrefix)
    ? metadata.featPrefix
    : 'feat.';

  if (!text) {
    const built = buildCompliantCoverLines(metadata);
    return {
      sanitized: built.combined,
      changes: built.combined ? ['Заполнено из данных формы релиза'] : [],
    };
  }

  // 1. Fix spaced tokens matching form artists or release title (e.g. S H A M O N X E -> SHAMONXE)
  const expectedTokens = [
    ...splitArtistList(metadata.mainArtists),
    ...splitArtistList(metadata.featuredArtists),
    metadata.releaseTitle.trim(),
  ].filter(Boolean);

  for (const token of expectedTokens) {
    const mismatch = detectSpacedTokenMismatch(text, token);
    if (mismatch) {
      const escaped = mismatch.onCover.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      text = text.replace(new RegExp(escaped, 'i'), mismatch.inForm);
      changes.push(`Убрана разрядка: «${mismatch.onCover}» → «${mismatch.inForm}»`);
    }
  }

  // 2. Replace quoted/non-standard feat markers
  if (INVALID_FEAT_RE.test(text)) {
    text = text.replace(INVALID_FEAT_RE, preferredPrefix);
    changes.push(`Префикс фита приведён к «${preferredPrefix}»`);
  }
  INVALID_FEAT_RE.lastIndex = 0;

  // 3. Remove parenthetical service tags like (single), (demo), (prod. by ...)
  const beforeParens = text;
  text = text.replace(
    /\((?:[^)]*(?:single|сингл|demo|демо|prod|lossless|explicit|radio|new|promo)[^)]*)\)/gi,
    ''
  );
  if (text !== beforeParens) {
    changes.push('Удалены служебные пометки в скобках');
  }

  // 4. Remove forbidden symbols (&, «», -, X separator, ())
  const hadAmp = text.includes('&');
  if (hadAmp) {
    text = text.replace(/\s*&\s*/g, ', ');
    changes.push('Символ & заменён на запятую');
  }

  const hadSepX = SEPARATOR_X_RE.test(text);
  SEPARATOR_X_RE.lastIndex = 0;
  if (hadSepX) {
    text = text.replace(/\s+[XxХх×]\s+/g, ` ${preferredPrefix} `);
    changes.push(`Разделитель X заменён на ${preferredPrefix}`);
  }

  const beforeQuotes = text;
  text = text.replace(/[«»()]/g, '');
  if (text !== beforeQuotes) {
    changes.push('Удалены скобки и кавычки «»');
  }

  const beforeDash = text;
  text = text.replace(/\s*[-—–]\s*/g, '\n');
  if (text !== beforeDash) {
    changes.push('Дефис между артистом и названием заменён на перенос строки');
  }

  // 5. Remove banned URLs/audio formats
  for (const banned of BANNED_CONTENT_PATTERNS) {
    const before = text;
    text = text.replace(new RegExp(banned.regex.source, 'gi'), '');
    if (text !== before) {
      changes.push(`Удалён запрещённый фрагмент (${banned.label})`);
    }
  }

  // Normalize lines cleanly
  text = text
    .split(/\n+/)
    .map((l) => l.replace(/\s{2,}/g, ' ').replace(/^[,\s]+|[,\s]+$/g, ''))
    .filter(Boolean)
    .join('\n');

  return { sanitized: text, changes };
}

const SIDE_LABELS_RU: Record<'top' | 'bottom' | 'left' | 'right', string> = {
  top: 'верх',
  bottom: 'низ',
  left: 'лево',
  right: 'право',
};

/**
 * Resolves explicit tri-state cover text status while remaining backward-compatible
 * with legacy saved assets that only set `textFree` and `coverText`.
 */
export function resolveCoverTextStatus(
  cover: Pick<CoverAsset, 'textStatus' | 'textFree' | 'coverText'>
): CoverTextStatus {
  if (
    cover.textStatus === 'unknown' ||
    cover.textStatus === 'has-text' ||
    cover.textStatus === 'no-text'
  ) {
    return cover.textStatus;
  }
  if (cover.coverText.trim().length > 0) return 'has-text';
  if (cover.textFree) return 'no-text';
  return 'unknown';
}

/**
 * Evaluates a single CoverAsset deterministically against a distributor profile from rules.json.
 * Technical parameters, binary ICC/CMYK color profile, alpha channel, borders, Laplacian sharpness,
 * QR-codes, and cover text are verified purely locally without LLM; Gemini is scoped only to fuzzy visual content checks.
 */
export function evaluateCoverModeration(
  cover: CoverAsset,
  metadata: ReleaseMetadata,
  profileIdOverride?: DistributorProfileId
): ModerationReport {
  const profile = getDistributorProfile(profileIdOverride ?? metadata.profileId);
  const items: RuleCheckItem[] = [];
  const m: TechnicalMetrics | null = cover.metrics;
  const ai = cover.aiAudit;

  // --- 1. TECHNICAL REQUIREMENTS (deterministic local) ---
  if (m) {
    const ratioDiff = Math.abs(m.aspectRatio - 1);
    const isSquare = ratioDiff <= profile.technical.maxAspectDiff;
    items.push({
      id: 'tech-ratio',
      category: 'technical',
      title: 'Соотношение сторон 1:1',
      status: isSquare ? 'pass' : 'fail',
      actual: `${m.width}×${m.height} (${m.aspectRatio.toFixed(2)}:1)`,
      expected: '1:1 (квадрат)',
      detail: isSquare
        ? 'Изображение квадратное и соответствует формату витрин.'
        : 'Обложка не квадратная — используйте автообрезку 1:1 при экспорте.',
      fixAction: isSquare ? undefined : 'Обрезать до 1:1',
    });

    const minSz = profile.technical.minSize;
    const warnSz = profile.technical.warnSize;
    const isHighRes = m.width >= minSz && m.height >= minSz;
    const isMidRes = m.width >= warnSz && m.height >= warnSz;

    const nativeW =
      cover.resolutionInfo?.nativeWidth ??
      cover.upscaledFrom?.sourceWidth ??
      cover.sourceSize ??
      m.width;
    const nativeH =
      cover.resolutionInfo?.nativeHeight ??
      cover.upscaledFrom?.sourceHeight ??
      cover.sourceSize ??
      m.height;
    const nativeMin = Math.min(nativeW, nativeH);
    const currentMin = Math.min(m.width, m.height);
    const upscaleMethod =
      cover.resolutionInfo?.upscaleMethod ?? cover.upscaledFrom?.method ?? null;
    const computedFactor =
      nativeMin > 0 && currentMin > nativeMin ? currentMin / nativeMin : 1;
    const upscaleFactor = Math.max(
      computedFactor,
      cover.resolutionInfo?.upscaleFactor ?? 1
    );
    const isHeavyLocalUpscale =
      isHighRes &&
      upscaleFactor > 2.01 &&
      upscaleMethod !== 'external-ai' &&
      upscaleMethod !== 'gemini-enhance';
    const isAiUpscaled =
      upscaleFactor > 1.05 &&
      (upscaleMethod === 'external-ai' || upscaleMethod === 'gemini-enhance');

    const upscaleNote = cover.upscaledFrom
      ? ` (апскейл ${cover.upscaledFrom.sourceWidth}×${cover.upscaledFrom.sourceHeight} → ${cover.upscaledFrom.targetWidth}×${cover.upscaledFrom.targetHeight})`
      : '';
    items.push({
      id: 'tech-size',
      category: 'technical',
      title: `Размер от ${minSz}×${minSz} px`,
      status: isHeavyLocalUpscale
        ? 'warn'
        : isHighRes
        ? 'pass'
        : isMidRes
        ? 'warn'
        : 'fail',
      actual: isHeavyLocalUpscale
        ? `${m.width}×${m.height} px (исх. ${nativeMin}px, ${upscaleFactor.toFixed(1)}×)`
        : isAiUpscaled
        ? `${m.width}×${m.height} px (AI ${upscaleFactor.toFixed(1)}×)`
        : `${m.width}×${m.height} px`,
      expected: `от ${minSz}×${minSz} px (натив)`,
      detail: isHeavyLocalUpscale
        ? `Файл формально ${m.width}×${m.height} px, но получен локальной интерполяцией с ${nativeMin} px (увеличение ${upscaleFactor.toFixed(1)}×). Это не нативная детализация — используйте более крупный исходник или AI Upscale.`
        : isAiUpscaled
        ? `Разрешение соответствует профилю «${profile.name}»${upscaleNote}, применена ${
            upscaleMethod === 'external-ai' ? 'внешняя AI-дорисовка' : 'ИИ-детализация Gemini'
          }.`
        : isHighRes
        ? `Разрешение соответствует требованиям профиля «${profile.name}»${upscaleNote}.`
        : `Исходник меньше ${minSz}×${minSz} px. Запустите «Апскейл до ${minSz}px» или «AI Upscale» перед отправкой.`,
      fixAction: isHighRes ? undefined : `Апскейл до ${minSz}×${minSz}`,
    });

    const normMime = (m.mimeType || cover.mimeType || '').toLowerCase();
    const isJpg =
      profile.technical.allowedMimeTypes.includes(normMime) ||
      /\.jpe?g$/i.test(cover.name);
    items.push({
      id: 'tech-format',
      category: 'technical',
      title: 'Формат файла JPG',
      status: isJpg ? 'pass' : 'warn',
      actual: (normMime || 'неизвестно').replace('image/', '').replace('jpeg', 'jpg').toUpperCase(),
      expected: 'JPG (JPEG)',
      detail: isJpg
        ? 'Файл в требуемом формате JPEG.'
        : 'Загружен другой формат — используйте автофикс «Экспорт в RGB JPG» (качество 94%, без alpha).',
      fixAction: isJpg ? undefined : 'Конвертировать в RGB JPG',
    });

    const hasAlpha = Boolean(m.hasAlpha);
    const alphaBlocked = profile.technical.forbidAlpha && hasAlpha;
    const alphaPct = m.alphaPercent !== undefined ? `${m.alphaPercent.toFixed(1)}%` : 'есть';
    const isWideGamut = Boolean(m.isWideGamut);
    const profileLabel = m.colorProfileName?.trim();
    const colorStatus =
      m.colorSpace === 'CMYK' || alphaBlocked
        ? 'fail'
        : isWideGamut || m.colorSpace !== 'RGB'
        ? 'warn'
        : 'pass';

    items.push({
      id: 'tech-color',
      category: 'technical',
      title: 'Цветовой профиль sRGB без alpha',
      status: colorStatus,
      actual: alphaBlocked
        ? `RGB + Alpha (${alphaPct})`
        : m.colorSpace === 'CMYK'
        ? profileLabel || 'CMYK'
        : isWideGamut
        ? profileLabel || 'Wide-gamut RGB'
        : profileLabel
        ? `${profileLabel} · без alpha`
        : `${m.colorSpace} · без alpha`,
      expected: 'sRGB без прозрачности',
      detail: alphaBlocked
        ? `Обнаружен альфа-канал (прозрачные пиксели: ${alphaPct}). Площадки требуют непрозрачный sRGB JPG — выполните автофикс.`
        : m.colorSpace === 'CMYK'
        ? `В бинарном заголовке обнаружен печатный профиль ${profileLabel || 'CMYK'}. Стриминги отклоняют CMYK или искажают цвета — пересохраните через экспорт в sRGB JPG.`
        : isWideGamut
        ? `Встроен расширенный профиль ${profileLabel || 'wide-gamut RGB'}. На части площадок цвета могут потускнеть — экспортируйте в sRGB JPG.`
        : m.colorSpace === 'RGB'
        ? m.colorSpaceVerified
          ? `Бинарный заголовок проверен (${profileLabel || 'RGB'}), прозрачных пикселей нет (alpha = 255).`
          : 'Декодировано в sRGB, прозрачных пикселей нет (alpha = 255).'
        : `Профиль файла: ${profileLabel || 'не sRGB'}. Рекомендуется пересохранить через экспорт в sRGB JPG.`,
      fixAction: colorStatus !== 'pass' ? 'Экспорт в sRGB JPG' : undefined,
    });
  } else {
    items.push({
      id: 'tech-loading',
      category: 'technical',
      title: 'Технические параметры файла',
      status: 'pending',
      actual: 'Измеряется…',
      expected: `1:1 · ≥${profile.technical.minSize}×${profile.technical.minSize} · RGB без alpha · JPG`,
      detail: 'Локальный анализ пикселей и QR-кодов ещё выполняется.',
    });
  }

  // --- 2. IMAGE QUALITY & DETERMINISTIC PIXEL CHECKS ---
  if (m) {
    const pixelBorder = m.borderScore >= profile.quality.borderScoreFail;
    const slightBorder =
      m.borderScore >= profile.quality.borderScoreWarn &&
      m.borderScore < profile.quality.borderScoreFail;
    const sidesText =
      m.borderSides && m.borderSides.length > 0 && m.borderSides.length < 4
        ? ` (${m.borderSides.map((s) => SIDE_LABELS_RU[s]).join(', ')})`
        : '';

    items.push({
      id: 'quality-frame',
      category: 'quality',
      title: 'Отсутствие рамок по краям',
      status: pixelBorder ? 'fail' : slightBorder ? 'warn' : 'pass',
      actual: pixelBorder
        ? `Рамка ~${m.estimatedBorderPercent.toFixed(1)}%${sidesText}`
        : slightBorder
        ? `Однородный край (${Math.round(m.borderScore)}/100)${sidesText}`
        : 'Без рамки (в край)',
      expected: 'Full-bleed, без однородных полос',
      detail: pixelBorder
        ? `Найдены однородные краевые полосы${sidesText}. Модераторы отклоняют белые, чёрные и декоративные рамки — нажмите автофикс «Обрезать рамку».`
        : slightBorder
        ? 'Края очень однородны — убедитесь визуально, что это фон, а не рамка.'
        : 'Изображение заполняет квадрат до самых краёв.',
      fixAction: pixelBorder ? 'Обрезать рамку' : undefined,
    });

    const aiBlur = Boolean(ai?.hasBlurOrArtifacts && !ai?.isStylizedIntentional);
    const lowSharpness = m.sharpnessScore < profile.quality.sharpnessScoreFail;
    const softSharpness =
      m.sharpnessScore >= profile.quality.sharpnessScoreFail &&
      m.sharpnessScore < profile.quality.sharpnessScoreWarn;
    const lapLabel =
      typeof m.laplacianVariance === 'number'
        ? ` (σ²=${Math.round(m.laplacianVariance)})`
        : '';

    items.push({
      id: 'quality-sharpness',
      category: 'quality',
      title: 'Резкость (дисперсия лапласиана)',
      status: aiBlur || lowSharpness ? 'fail' : softSharpness ? 'warn' : 'pass',
      actual: `${Math.round(m.sharpnessScore)}/100${lapLabel}`,
      expected: `≥ ${profile.quality.sharpnessScoreWarn}/100 (если не стилизация)`,
      detail:
        aiBlur || lowSharpness
          ? 'Низкая дисперсия лапласиана (размытие или сильные артефакты сжатия).'
          : softSharpness
          ? 'Мягкая картинка (туман/расфокус). Допустимо, если это намеренная художественная стилизация.'
          : 'Детализация и микроконтраст в норме.',
    });

    if (profile.quality.checkQrCodes) {
      const qrChecked = typeof m.qrDetected === 'boolean';
      const hasQr = Boolean(m.qrDetected);
      items.push({
        id: 'restrict-qr',
        category: 'restrictions',
        title: 'Отсутствие QR-кодов (локально jsQR)',
        status: !qrChecked ? 'pending' : hasQr ? 'fail' : 'pass',
        actual: !qrChecked
          ? 'Ожидает скана'
          : hasQr
          ? `Найден QR${m.qrDataPreview ? `: ${m.qrDataPreview.slice(0, 28)}` : ''}`
          : 'QR не найден',
        expected: 'Без QR-кодов и ссылок',
        detail: hasQr
          ? `Локальный сканер jsQR обнаружил QR-код на обложке${m.qrDataPreview ? ` («${m.qrDataPreview.slice(0, 80)}»)` : ''}. Любые QR-коды и ссылки строго запрещены.`
          : 'Детерминированное сканирование jsQR не обнаружило QR-кодов (без участия LLM).',
      });
    }
  }

  // --- 3. TEXT RULES (tri-state: unknown | has-text | no-text; strictly checked by declared string cover.coverText) ---
  const textStatus = resolveCoverTextStatus(cover);
  const effectiveText = textStatus === 'has-text' ? cover.coverText.trim() : '';
  const mainArtists = splitArtistList(metadata.mainArtists);
  const featArtists = splitArtistList(metadata.featuredArtists);
  const allArtists = [...mainArtists, ...featArtists];
  const releaseTitle = metadata.releaseTitle.trim();

  let spacedMismatch: { onCover: string; inForm: string } | null = null;
  let suggestedTextFix: string | null = null;

  if (textStatus === 'unknown') {
    items.push({
      id: 'text-match',
      category: 'text',
      title: 'Соответствие текста данным формы',
      status: 'warn',
      actual: 'Не проверено',
      expected: 'Подтвердить «Без текста» или ввести текст',
      detail:
        'Для обложки не указано, есть ли на ней текст. Выберите «Без текста», укажите надпись вручную или запустите «ИИ-осмотр» для OCR.',
    });
  } else if (textStatus === 'no-text') {
    items.push({
      id: 'text-match',
      category: 'text',
      title: 'Соответствие текста данным формы',
      status: 'pass',
      actual: 'Без текста',
      expected: 'Без текста или точное совпадение с формой',
      detail: 'Обложка без текста допускается всеми площадками и исключает отказ по опечаткам.',
    });
  } else if (!effectiveText) {
    items.push({
      id: 'text-match',
      category: 'text',
      title: 'Соответствие текста данным формы',
      status: 'warn',
      actual: 'Строка не заполнена',
      expected: 'Точный текст как на обложке',
      detail:
        'Вы отметили наличие текста, но поле пустое. Введите текст точно как на обложке (сохраняя пробелы) или подставьте результат OCR.',
    });
  } else {
    // 3a. Strict letter-spacing === 0 and no spaced letters mismatch (e.g. "S H A M O N X E" vs "SHAMONXE")
    const hasCustomSpacing =
      typeof cover.letterSpacingPx === 'number' && Math.abs(cover.letterSpacingPx) > 0.01;

    const checkTargets = [...allArtists, releaseTitle].filter(Boolean);
    for (const target of checkTargets) {
      const mismatch = detectSpacedTokenMismatch(effectiveText, target);
      if (mismatch) {
        spacedMismatch = mismatch;
        break;
      }
    }

    if (spacedMismatch || hasCustomSpacing) {
      items.push({
        id: 'text-spacing',
        category: 'text',
        title: 'Точное написание (letter-spacing строго 0)',
        status: 'fail',
        actual: spacedMismatch
          ? `На обложке: ${spacedMismatch.onCover}`
          : `letter-spacing: ${cover.letterSpacingPx}px`,
        expected: spacedMismatch ? `В форме: ${spacedMismatch.inForm}` : 'letter-spacing: 0px',
        detail: spacedMismatch
          ? `Критическая причина отказа модерации: буквы разделены пробелами или точками («${spacedMismatch.onCover}» вместо «${spacedMismatch.inForm}»).`
          : `Задан ненулевой межбуквенный интервал (${cover.letterSpacingPx}px). По правилам профиля требуется строго letter-spacing: 0.`,
        fixAction: spacedMismatch ? `Исправить на ${spacedMismatch.inForm}` : 'Сбросить letter-spacing на 0',
      });
    } else {
      items.push({
        id: 'text-spacing',
        category: 'text',
        title: 'Точное написание (letter-spacing строго 0)',
        status: 'pass',
        actual: 'Слитно · 0px',
        expected: allArtists[0] || 'Совпадение с формой',
        detail: 'Разрядки пробелами и ненулевого letter-spacing не обнаружено.',
      });
    }

    // 3b. Forbidden symbols (&, «», -, X separator, ())
    const badSymbols = findForbiddenSymbols(effectiveText, [...allArtists, releaseTitle]);
    items.push({
      id: 'text-symbols',
      category: 'text',
      title: 'Запрещённые символы (&, «», -, X, ())',
      status: badSymbols.length > 0 ? 'fail' : 'pass',
      actual: badSymbols.length > 0 ? `Найдены: ${badSymbols.join(' ')}` : 'Нет нарушений',
      expected: 'Без &, «», -, X (разделитель), ()',
      detail:
        badSymbols.length > 0
          ? `Удалите или замените символы: ${badSymbols.join(', ')}. Буква X внутри имени артиста (например, SHAMONXE) разрешена.`
          : 'Запрещённые спецсимволы не используются.',
      fixAction: badSymbols.length > 0 ? 'Очистить текст' : undefined,
    });

    // 3c. Featuring prefix rule (strictly Feat / feat / feat. / ft)
    const invalidFeatMatches = effectiveText.match(INVALID_FEAT_RE);
    const hasFeaturedInForm = featArtists.length > 0;
    const hasValidFeatPrefix = /\b(?:Feat|feat|feat\.|ft)(?=\s)/g.test(effectiveText);
    const anyArtistMentioned = allArtists.some((artist) => {
      const lowerText = effectiveText.toLocaleLowerCase('ru-RU');
      const lowerArtist = artist.toLocaleLowerCase('ru-RU');
      return (
        lowerText.includes(lowerArtist) ||
        detectSpacedTokenMismatch(effectiveText, artist) !== null
      );
    });

    if (invalidFeatMatches && invalidFeatMatches.length > 0) {
      items.push({
        id: 'text-feat',
        category: 'text',
        title: 'Префикс приглашённого артиста (feat.)',
        status: 'fail',
        actual: `Найдено: ${invalidFeatMatches[0]}`,
        expected: profile.text.allowedFeatPrefixes.join(' / '),
        detail:
          'Используйте строго один из разрешённых префиксов: Feat, feat, feat. или ft без кавычек и без точки после ft.',
        fixAction: `Заменить на ${metadata.featPrefix}`,
      });
    } else if (hasFeaturedInForm && anyArtistMentioned && !hasValidFeatPrefix) {
      items.push({
        id: 'text-feat',
        category: 'text',
        title: 'Префикс приглашённого артиста (feat.)',
        status: 'fail',
        actual: 'Префикс не указан',
        expected: `${metadata.featPrefix} ${featArtists.join(', ')}`,
        detail:
          'В релизе есть приглашённый артист — перед его именем поставьте Feat, feat, feat. или ft (без кавычек).',
        fixAction: 'Добавить префикс feat.',
      });
    } else if (hasFeaturedInForm || hasValidFeatPrefix) {
      items.push({
        id: 'text-feat',
        category: 'text',
        title: 'Префикс приглашённого артиста (feat.)',
        status: 'pass',
        actual: hasValidFeatPrefix ? 'Префикс корректен' : 'Имена артистов не вынесены',
        expected: profile.text.allowedFeatPrefixes.join(' / '),
        detail: 'Формат указания приглашённого артиста соответствует правилам.',
      });
    }

    // 3d. All artists completeness rule
    if (profile.text.requireAllArtistsWhenAnyShown && allArtists.length > 1 && anyArtistMentioned) {
      const missingArtists = allArtists.filter((artist) => {
        const lowerText = effectiveText.toLocaleLowerCase('ru-RU');
        const lowerArtist = artist.toLocaleLowerCase('ru-RU');
        return (
          !lowerText.includes(lowerArtist) &&
          detectSpacedTokenMismatch(effectiveText, artist) === null
        );
      });
      items.push({
        id: 'text-all-artists',
        category: 'text',
        title: 'Указаны все артисты релиза',
        status: missingArtists.length > 0 ? 'fail' : 'pass',
        actual:
          missingArtists.length > 0
            ? `Пропущены: ${missingArtists.join(', ')}`
            : `Все (${allArtists.length})`,
        expected: allArtists.join(', '),
        detail:
          missingArtists.length > 0
            ? 'Если вы пишете имя исполнителя на обложке, на ней должен быть указан каждый артист из заголовка релиза.'
            : 'Все заявленные исполнители присутствуют на обложке.',
      });
    }

    // 3e. Banned extra text (links, audio formats, brands, promo)
    const triggeredBanned = BANNED_CONTENT_PATTERNS.filter((p) => p.regex.test(effectiveText)).map(
      (p) => p.label
    );
    items.push({
      id: 'text-extra',
      category: 'text',
      title: 'Только имя артиста и название релиза',
      status: triggeredBanned.length > 0 ? 'fail' : 'pass',
      actual: triggeredBanned.length > 0 ? triggeredBanned.join(', ') : 'Посторонних тегов нет',
      expected: 'Без ссылок, логотипов, форматов аудио и рекламы',
      detail:
        triggeredBanned.length > 0
          ? `На обложке запрещено размещать: ${triggeredBanned.join(', ')}.`
          : 'Запрещённых служебных фраз, ссылок и форматов аудио не обнаружено.',
    });

    const sanitized = sanitizeCoverText(effectiveText, metadata);
    if (sanitized.sanitized !== effectiveText) {
      suggestedTextFix = sanitized.sanitized;
    }
  }

  // --- 4. FUZZY VISUAL RESTRICTIONS (Gemini ONLY: logos, movie/cartoon frames, audio format badges) ---
  if (ai) {
    const violations: string[] = [];
    if (ai.hasLogosOrBrands) violations.push('бренды/логотипы');
    if (ai.hasMovieOrCartoon) violations.push('кадры/персонажи кино или мультфильмов');
    if (ai.hasAudioFormatTags) violations.push('значки форматов аудио');
    if (ai.hasProhibitedContent) violations.push('запрещённый контент');

    items.push({
      id: 'restrict-vision',
      category: 'restrictions',
      title: 'Нечёткий ИИ-осмотр (логотипы, кино, аудиоформаты)',
      status: violations.length > 0 ? 'fail' : 'pass',
      actual: violations.length > 0 ? violations.join(', ') : 'Нарушений не выявлено',
      expected: 'Без брендов, кадров кино и меток форматов аудио',
      detail: ai.summary,
    });
  } else {
    items.push({
      id: 'restrict-vision',
      category: 'restrictions',
      title: 'Нечёткий ИИ-осмотр (логотипы, кино, аудиоформаты)',
      status: 'pending',
      actual: 'Не проверялось',
      expected: 'Опционально через Gemini',
      detail:
        'Опциональная проверка содержимого, которое нельзя измерить пикселями: товарные знаки, кадры/персонажи из фильмов и надписи про аудиоформаты.',
    });
  }

  // --- 5. LEGAL SELF-ATTESTATION ---
  const legalOk =
    cover.attestation.ownsRights &&
    cover.attestation.noPlagiarism &&
    cover.attestation.personConsent;
  items.push({
    id: 'legal-rights',
    category: 'legal',
    title: 'Права, оригинальность и согласие моделей',
    status: legalOk ? 'pass' : 'warn',
    actual: legalOk ? 'Подтверждено автором' : 'Требует отметки',
    expected: 'Права принадлежат вам, без плагиата',
    detail: legalOk
      ? 'Вы подтвердили авторские права, отсутствие чужих фрагментов и согласие изображённых лиц.'
      : 'Отметьте 3 правовых пункта ниже перед отправкой релиза на дистрибуцию.',
  });

  const passedCount = items.filter((i) => i.status === 'pass').length;
  const warnCount = items.filter((i) => i.status === 'warn').length;
  const failCount = items.filter((i) => i.status === 'fail').length;
  const totalCount = items.length;

  const overall: 'pass' | 'warn' | 'fail' =
    failCount > 0 ? 'fail' : warnCount > 0 ? 'warn' : 'pass';

  // Weighted rule score 0..100 for deterministic cover comparison
  const rawScore = items.reduce((acc, item) => {
    if (item.status === 'pass') return acc + 1;
    if (item.status === 'warn') return acc + 0.55;
    if (item.status === 'pending') return acc + 0.65;
    return acc;
  }, 0);
  const score = totalCount > 0 ? Math.round((rawScore / totalCount) * 100) : 0;

  return {
    profileId: profile.id,
    profileName: profile.name,
    overall,
    passedCount,
    warnCount,
    failCount,
    totalCount,
    score,
    items,
    suggestedTextFix,
    spacedMismatch,
  };
}

/**
 * Ranks a list of covers deterministically by compliance score, image sharpness,
 * absence of borders, and resolution readiness.
 */
export function rankCovers(
  covers: CoverAsset[],
  metadata: ReleaseMetadata
): RankedCover[] {
  return covers
    .map((cover) => {
      const report = evaluateCoverModeration(cover, metadata);
      const m = cover.metrics;
      const techReady = Boolean(
        m &&
          Math.abs(m.aspectRatio - 1) <= 0.015 &&
          m.width >= MIN_COVER_SIZE &&
          m.height >= MIN_COVER_SIZE
      );
      const textReady = !report.items.some(
        (item) => item.category === 'text' && item.status === 'fail'
      );

      const sharpnessBonus = m ? Math.min(10, m.sharpnessScore * 0.1) : 4;
      const borderPenalty = m && m.borderScore >= 50 ? 12 : 0;
      const failPenalty = report.failCount * 14;
      const totalScore = Math.max(
        0,
        Math.min(100, Math.round(report.score * 0.9 + sharpnessBonus - borderPenalty - failPenalty * 0.25))
      );

      const badges: string[] = [];
      if (report.overall === 'pass') badges.push('Готово к релизу');
      else if (report.failCount > 0) badges.push(`Ошибок: ${report.failCount}`);
      else badges.push(`Замечаний: ${report.warnCount}`);

      if (m) {
        badges.push(`${m.width}×${m.height}`);
      }
      if (cover.upscaledFrom || cover.resolutionInfo?.isUpscaled) {
        badges.push('Апскейл');
      }
      const cTextStatus = resolveCoverTextStatus(cover);
      if (cTextStatus === 'no-text') {
        badges.push('Без текста');
      } else if (cTextStatus === 'unknown') {
        badges.push('Текст не проверен');
      }

      return {
        coverId: cover.id,
        name: cover.name,
        report,
        techReady,
        textReady,
        totalScore,
        badges,
      };
    })
    .sort((a, b) => b.totalScore - a.totalScore || a.report.failCount - b.report.failCount);
}

/**
 * Simple deterministic hash from string for repeatable local cover generation.
 */
export function hashString(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

interface PalettePreset {
  keywords: RegExp;
  palette: [string, string, string, string];
  style: ProceduralStyle;
  moodLabel: string;
}

const KEYWORD_PRESETS: PalettePreset[] = [
  {
    keywords: /(огонь|затмен|солнц|красн|вулкан|кров|алый|закат|crimson|fire|eclipse|red|solar)/i,
    palette: ['#0B0A0C', '#241014', '#C8281E', '#F4C7A1'],
    style: 'eclipse',
    moodLabel: 'Контрастное затмение',
  },
  {
    keywords: /(туман|маяк|бетон|дожд|север|море|ноч|холод|сигнал|fog|mist|concrete|brutal|night|rain)/i,
    palette: ['#131920', '#2E3B46', '#6D8192', '#D8E1E8'],
    style: 'atmosphere',
    moodLabel: 'Северный туман',
  },
  {
    keywords: /(хром|металл|кибер|жидк|стекл|электро|техно|зеркал|chrome|liquid|metal|techno)/i,
    palette: ['#0B0E14', '#1E293B', '#2563EB', '#E2E8F0'],
    style: 'chrome',
    moodLabel: 'Жидкий хром',
  },
  {
    keywords: /(баухаус|геометр|минимал|квадрат|архитект|швейцар|постер|bauhaus|minimal|swiss|grid)/i,
    palette: ['#EAECEF', '#14171C', '#1D4ED8', '#D92D20'],
    style: 'bauhaus',
    moodLabel: 'Швейцарская геометрия',
  },
  {
    keywords: /(карт|(?<![а-яёa-z])гор(?:а|ы|у|е|ой|ах|ам|ами|н)|лини|волн|космос|сигнал|радар|топограф|эмбиент|topo|wave|radar|ambient|sound)/i,
    palette: ['#0D1117', '#1B2430', '#4A6FA5', '#DDE5ED'],
    style: 'topography',
    moodLabel: 'Топография звука',
  },
  {
    keywords: /(призм|луч|свет|радуг|кристалл|оптик|prism|beam|light|crystal|refract)/i,
    palette: ['#0A0B0E', '#1F2430', '#3B82F6', '#F59E0B'],
    style: 'prism',
    moodLabel: 'Оптическая призма',
  },
  {
    keywords: /((?<![а-яёa-z])лес(?:а|у|е|ом|н)?|цвет|листь|бот|природ|зелен|пленк|бумаг|инди|винтаж|botanical|leaf|green|indie|riso)/i,
    palette: ['#161D19', '#2F4538', '#7FA18C', '#ECEEE9'],
    style: 'risograph',
    moodLabel: 'Ризограф и органика',
  },
  {
    keywords: /(золот|песок|песчан|пустын|тепл|янтар|джаз|соул|gold|sand|amber|warm|jazz|soul)/i,
    palette: ['#18120C', '#46311E', '#C98A32', '#F4E6CE'],
    style: 'atmosphere',
    moodLabel: 'Тёплый янтарь',
  },
  {
    keywords: /((?<![а-яёa-z])чб(?![а-яёa-z])|черно-бел|монохром|тень|нуар|monochrome|noir|black and white|\bbw\b)/i,
    palette: ['#0A0A0A', '#262626', '#8C8C8C', '#F2F2F2'],
    style: 'risograph',
    moodLabel: 'Серебряный монохром',
  },
];

const MOTIF_RULES: Array<{ motif: PromptMotif; regex: RegExp }> = [
  { motif: 'lighthouse', regex: /(маяк|башн|монолит|обелиск|lighthouse|tower|monolith|obelisk)/i },
  { motif: 'city', regex: /(город|небоскр|улиц|мегаполис|здан|(?<![а-яёa-z])дом(?:а|ов|е|ам)?(?![а-яёa-z])|окн|архитект|city|skyline|urban|street|skyscraper|building)/i },
  { motif: 'mountains', regex: /((?<![а-яёa-z])гор(?:а|ы|у|е|ой|ою|ах|ам|ами|н[а-яё]*)?(?![а-яёa-z])|вершин|(?<![а-яёa-z])скал|(?<![а-яёa-z])пик(?:и|ов|е|а)?(?![а-яёa-z])|хреб|вулкан|снежн|альп|mountain|peak|cliff|alp|ridge|volcano)/i },
  { motif: 'forest', regex: /((?<![а-яёa-z])лес(?:а|у|е|ом|ах|н[а-яё]*)?(?![а-яёa-z])|дерев|сосн|тайг|ветк|рощ|парк|(?<![а-яёa-z])сад(?:у|а|е|ы)?(?![а-яёa-z])|джунгл|forest|tree|pine|woods|branch|jungle)/i },
  { motif: 'waves', regex: /((?<![а-яёa-z])мор(?:е|я|ю|ем|ск)|океан|волн|берег|река|реки|озер|дожд|(?<![а-яёa-z])вод(?:а|ы|е|ой|н)|шторм|sea|ocean|wave|water|shore|storm|lake|rain)/i },
  { motif: 'eye', regex: /(глаз|(?<![а-яёa-z])око(?![а-яёa-z])|взгляд|портал|туннел|зеркал|воронк|eye|iris|portal|tunnel|vortex|gaze)/i },
  { motif: 'pyramid', regex: /(пирамид|кристалл|ромб|алмаз|призм|треуголь|pyramid|crystal|diamond|prism|triangle)/i },
  { motif: 'moon', regex: /(лун|планет|солнц|затмен|космос|звезд|орбит|(?<![а-яёa-z])неб|moon|planet|sun|eclipse|cosmos|star|orbit)/i },
];

const COLOR_OVERRIDES: Array<{ regex: RegExp; accent: string; highlight: string }> = [
  { regex: /(красн|алый|бордо|багр|рубин|кров|\bred\b|crimson|scarlet|ruby)/i, accent: '#C8281E', highlight: '#F6C5B2' },
  { regex: /(фиолет|лилов|пурпур|сирен|violet|purple|lavender|magenta)/i, accent: '#7C3AED', highlight: '#E9D5FF' },
  { regex: /(розов|малин|фукси|неон|pink|rose|coral|fuchsia)/i, accent: '#DB2777', highlight: '#FBCFE8' },
  { regex: /(зелен|изумруд|хвой|мят|(?<![а-яёa-z])лес(?:а|у|е|ом|н)?(?![а-яёa-z])|green|emerald|mint|sage)/i, accent: '#15803D', highlight: '#D1FAE5' },
  { regex: /(бирюз|голуб|циан|(?<![а-яёa-z])лед|(?<![а-яёa-z])лёд|лазур|cyan|teal|turquoise|\bice\b|aqua)/i, accent: '#0891B2', highlight: '#CFFAFE' },
  { regex: /((?<![а-яёa-z])син(?:ий|яя|ее|ие|его|им|ей|юю)|ультрамарин|кобальт|индиго|blue|cobalt|indigo|navy)/i, accent: '#2563EB', highlight: '#DBEAFE' },
  { regex: /(оранж|терракот|медн|закат|огонь|orange|amber|copper|sunset|fire)/i, accent: '#EA580C', highlight: '#FED7AA' },
  { regex: /(золот|желт|жёлт|лимон|песок|песчан|солн|gold|yellow|sand|honey)/i, accent: '#CA8A04', highlight: '#FEF08A' },
];

export function detectPromptMotif(prompt: string): PromptMotif {
  const trimmed = prompt.trim();
  for (const rule of MOTIF_RULES) {
    if (rule.regex.test(trimmed)) return rule.motif;
  }
  return 'auto';
}

/**
 * Deterministic free prompt parser mapping Russian or English art prompts
 * into an ArtRecipe ready for 3000x3000 Canvas rendering.
 */
export function parsePromptToRecipe(
  prompt: string,
  overrideStyle?: ProceduralStyle | null,
  seedOffset = 0,
  prev?: Partial<ArtRecipe>,
  preserveBaseImage = false
): ArtRecipe {
  const trimmed = prompt.trim();
  const matched = KEYWORD_PRESETS.find((preset) => preset.keywords.test(trimmed));
  const seed = hashString((trimmed || 'sleeve-default') + '#' + String(seedOffset));
  const motif = detectPromptMotif(trimmed);

  const fallbackPalettes: Array<[string, string, string, string]> = [
    ['#11151C', '#243040', '#5E7A99', '#E6ECF2'],
    ['#121214', '#2A2B30', '#1D4ED8', '#F4F4F5'],
    ['#1A1415', '#3B2326', '#C2412D', '#F2E8E5'],
    ['#0E1514', '#1F3532', '#0D9488', '#D7F3EF'],
    ['#15111D', '#2D2242', '#7C3AED', '#EDE9FE'],
  ];

  const basePalette = matched
    ? [...matched.palette]
    : [...fallbackPalettes[seed % fallbackPalettes.length]];

  // Apply explicit color words from prompt so typing "фиолетовый..." or "розовый..." immediately changes palette
  const explicitColor = COLOR_OVERRIDES.find((c) => c.regex.test(trimmed));
  if (explicitColor) {
    basePalette[2] = explicitColor.accent;
    basePalette[3] = explicitColor.highlight;
  }

  const wantsLight = /(белый фон|светл|снег|снежн|молочн|дневн|bright|white background|pastel|snow|daylight)/i.test(
    trimmed
  );
  if (wantsLight && !/(ноч|темн|черн|мрак|dark|night|black)/i.test(trimmed)) {
    basePalette[0] = '#E9ECEF';
    basePalette[1] = '#CBD5E1';
  }

  const style: ProceduralStyle =
    overrideStyle ??
    matched?.style ??
    (['atmosphere', 'eclipse', 'topography', 'prism', 'chrome', 'bauhaus', 'risograph'] as ProceduralStyle[])[
      seed % 7
    ];

  const wantsGrain = /(зерн|пленк|аналог|ретро|винтаж|grain|film|analog|35mm)/i.test(trimmed);
  const wantsMinimal = /(минимал|чист|пуст|тиш|minimal|clean|calm)/i.test(trimmed);

  return {
    style,
    seed,
    palette: basePalette as [string, string, string, string],
    moodLabel: matched?.moodLabel ?? 'Авторская композиция',
    motif,
    grain: wantsGrain ? 48 : 26,
    contrast: 108 + (seed % 16) - 6,
    complexity: wantsMinimal ? 3 : 5 + (seed % 4),
    focalX: 0.36 + (seed % 28) / 100,
    focalY: 0.34 + ((seed >> 4) % 28) / 100,
    vignette: style === 'bauhaus' || wantsLight ? 12 : 34,
    generatedImageUrl: null,
    generatedProvider: undefined,
    hasProviderBadge: false,
    imageTrimPercent: 0,
    baseImageId: preserveBaseImage ? (prev?.baseImageId ?? null) : null,
    baseImageOpacity: prev?.baseImageOpacity ?? 52,
    svgOverlay: null,
    svgBlendMode: 'screen',
    svgOpacity: 85,
    typographyPlacement: prev?.typographyPlacement ?? 'bottom-left',
    includeArtist: prev?.includeArtist ?? true,
    includeTitle: prev?.includeTitle ?? true,
    textColor: prev?.textColor ?? 'auto',
    textScale: prev?.textScale ?? 100,
    textUppercase: prev?.textUppercase ?? true,
  };
}

/**
 * Generates clean, rule-compliant English and Russian prompts for external free generators
 * (always enforcing 1:1 full-bleed, no borders, no logos, no extra text).
 */
export function buildExternalPrompts(
  userPrompt: string,
  metadata: ReleaseMetadata,
  includeTextInstruction: boolean
): { ru: string; en: string } {
  const cleanPrompt = userPrompt.trim() || 'Минималистичная атмосферная музыкальная обложка';
  const lines = buildCompliantCoverLines(metadata);

  const textRu =
    includeTextInstruction && lines.combined
      ? `Без лишних надписей; если нужен текст, только точное слитное написание «${lines.artistLine}» и «${lines.titleLine}» без пробелов между буквами.`
      : 'Строго без текста и букв (типографика накладывается отдельно для точного совпадения с формой).';

  const textEn =
    includeTextInstruction && lines.combined
      ? `No extra text; if typography is rendered, keep exact contiguous spelling "${lines.artistLine}" and "${lines.titleLine}" without letter-spacing gaps.`
      : 'Strictly no text, no letters, no typography (clean artwork only).';

  const ru = `${cleanPrompt}. Художественная обложка музыкального релиза, соотношение сторон 1:1 (квадрат), заполнение в край (full-bleed), высокая детализация и резкость, цветовой режим RGB. ${textRu} Исключить: любые рамки и поля, логотипы брендов и стримингов, QR-коды, ссылки, значки Dolby Atmos / lossless, кадры из фильмов и мультфильмов, водяные знаки.`;

  const en = `Album cover artwork concept: ${cleanPrompt}. Square 1:1 aspect ratio, full-bleed edge-to-edge composition, editorial gallery lighting, high sharpness and rich natural texture, sRGB color space. ${textEn} Negative constraints: no borders, no frames, no margins, no brand logos, no streaming platform icons, no URLs, no QR codes, no audio format badges, no movie or cartoon characters, no watermarks, no low-res blur.`;

  return { ru, en };
}
