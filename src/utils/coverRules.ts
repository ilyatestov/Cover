import type {
  ArtRecipe,
  CoverAsset,
  FeatPrefix,
  ModerationReport,
  ProceduralStyle,
  PromptMotif,
  RankedCover,
  ReleaseMetadata,
  RuleCheckItem,
  TechnicalMetrics,
} from '../types/cover';

export const MIN_COVER_SIZE = 3000;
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
 * Removes all spaces and dots/middots to compare character sequences like
 * "S H A M O N X E" against "SHAMONXE".
 */
function compactLetters(str: string): string {
  return str.replace(/[\s.·•_]+/g, '').toLocaleLowerCase('ru-RU');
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

  // Exact contiguous token match already present -> no spacing mismatch for this token.
  const escapedExact = cleanExpected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exactRe = new RegExp(`(^|[^\\p{L}\\p{N}])${escapedExact}(?=$|[^\\p{L}\\p{N}])`, 'iu');
  if (exactRe.test(coverText)) {
    return null;
  }

  // Build regex allowing horizontal spaces or dots between every character of expectedToken.
  const chars = Array.from(cleanExpected.replace(/\s+/g, ''));
  if (chars.length < 3) return null;
  const spacedPattern = chars
    .map((ch) => ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s.·•_]{0,3}');
  const spacedRe = new RegExp(spacedPattern, 'iu');
  const match = coverText.match(spacedRe);

  if (match) {
    const matchedRaw = match[0].trim();
    if (normalizeSpaces(matchedRaw).toLocaleLowerCase('ru-RU') !== cleanExpected.toLocaleLowerCase('ru-RU')) {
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

/**
 * Evaluates a single CoverAsset against all distributor moderation rules.
 */
export function evaluateCoverModeration(
  cover: CoverAsset,
  metadata: ReleaseMetadata
): ModerationReport {
  const items: RuleCheckItem[] = [];
  const m: TechnicalMetrics | null = cover.metrics;
  const ai = cover.aiAudit;

  // --- 1. TECHNICAL REQUIREMENTS ---
  if (m) {
    const ratioDiff = Math.abs(m.aspectRatio - 1);
    const isSquare = ratioDiff <= 0.015;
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
      fixAction: isSquare ? undefined : 'Обрезать до 1:1 при экспорте',
    });

    const isHighRes = m.width >= MIN_COVER_SIZE && m.height >= MIN_COVER_SIZE;
    const isMidRes = m.width >= 1000 && m.height >= 1000;
    items.push({
      id: 'tech-size',
      category: 'technical',
      title: 'Размер от 3000×3000 px',
      status: isHighRes ? 'pass' : isMidRes ? 'warn' : 'fail',
      actual: `${m.width}×${m.height} px`,
      expected: 'от 3000×3000 px',
      detail: isHighRes
        ? 'Разрешение соответствует требованиям дистрибуции.'
        : 'Исходник меньше 3000×3000 px. Экспорт в студии автоматически соберёт мастер 3000×3000 px (убедитесь, что нет замыливания).',
      fixAction: isHighRes ? undefined : 'Экспортировать 3000×3000 JPG',
    });

    const isJpg =
      m.mimeType === 'image/jpeg' ||
      m.mimeType === 'image/jpg' ||
      /\.jpe?g$/i.test(cover.name);
    items.push({
      id: 'tech-format',
      category: 'technical',
      title: 'Формат файла JPG',
      status: isJpg ? 'pass' : 'warn',
      actual: (m.mimeType || cover.mimeType || 'неизвестно').replace('image/', '').toUpperCase(),
      expected: 'JPG (JPEG)',
      detail: isJpg
        ? 'Файл в требуемом формате JPEG.'
        : 'Загружен другой формат — при экспорте автоматически конвертируется в JPG.',
      fixAction: isJpg ? undefined : 'Конвертировать в JPG',
    });

    items.push({
      id: 'tech-color',
      category: 'technical',
      title: 'Цветовой режим RGB',
      status: m.colorSpace === 'RGB' ? 'pass' : m.colorSpace === 'CMYK' ? 'fail' : 'warn',
      actual: m.colorSpace,
      expected: 'RGB (sRGB)',
      detail:
        m.colorSpace === 'RGB'
          ? 'Декодировано в цветовом пространстве sRGB.'
          : 'Обнаружен потенциально не-RGB профиль — пересохраните через экспорт студии в sRGB JPG.',
    });
  } else {
    items.push({
      id: 'tech-loading',
      category: 'technical',
      title: 'Технические параметры файла',
      status: 'pending',
      actual: 'Измеряется…',
      expected: '1:1 · ≥3000×3000 · RGB · JPG',
      detail: 'Анализ пикселей изображения ещё выполняется.',
    });
  }

  // --- 2. IMAGE QUALITY ---
  if (m) {
    const aiBorder = ai?.hasBorderOrFrame ?? false;
    const pixelBorder = m.borderScore >= 62;
    const slightBorder = m.borderScore >= 38 && m.borderScore < 62;
    items.push({
      id: 'quality-frame',
      category: 'quality',
      title: 'Отсутствие рамок по краям',
      status: aiBorder || pixelBorder ? 'fail' : slightBorder ? 'warn' : 'pass',
      actual:
        aiBorder || pixelBorder
          ? `Обнаружена рамка (~${m.estimatedBorderPercent.toFixed(1)}%)`
          : slightBorder
          ? `Однородный край (${Math.round(m.borderScore)}/100)`
          : 'Без рамки (в край)',
      expected: 'Full-bleed, без рамок',
      detail:
        aiBorder || pixelBorder
          ? 'Модераторы отклоняют любые белые, чёрные и декоративные рамки. Включите автообрезку краёв.'
          : slightBorder
          ? 'Края очень однородны — убедитесь визуально, что это фон, а не рамка.'
          : 'Изображение заполняет квадрат до самых краёв.',
      fixAction: aiBorder || pixelBorder ? 'Срезать рамку при экспорте' : undefined,
    });

    const aiBlur = (ai?.hasBlurOrArtifacts && !ai?.isStylizedIntentional) ?? false;
    const lowSharpness = m.sharpnessScore < 16;
    const softSharpness = m.sharpnessScore >= 16 && m.sharpnessScore < 28;
    items.push({
      id: 'quality-sharpness',
      category: 'quality',
      title: 'Резкость и отсутствие пикселизации',
      status: aiBlur || lowSharpness ? 'fail' : softSharpness ? 'warn' : 'pass',
      actual: `Индекс ${Math.round(m.sharpnessScore)}/100`,
      expected: 'Чёткое изображение (если мягкость не стилизация)',
      detail:
        aiBlur || lowSharpness
          ? 'Низкая микроконтрастность или заметные артефакты сжатия.'
          : softSharpness
          ? 'Мягкая картинка (туман/расфокус). Допустимо, если это намеренная стилизация.'
          : 'Детализация и микроконтраст в норме.',
    });
  }

  // --- 3. TEXT RULES (THE MODERATOR CASE!) ---
  const effectiveText = cover.textFree
    ? ''
    : (cover.coverText.trim() || ai?.detectedTextExact?.trim() || '');
  const mainArtists = splitArtistList(metadata.mainArtists);
  const featArtists = splitArtistList(metadata.featuredArtists);
  const allArtists = [...mainArtists, ...featArtists];
  const releaseTitle = metadata.releaseTitle.trim();

  let spacedMismatch: { onCover: string; inForm: string } | null = null;
  let suggestedTextFix: string | null = null;

  if (!effectiveText) {
    items.push({
      id: 'text-match',
      category: 'text',
      title: 'Соответствие текста данным формы',
      status: 'pass',
      actual: 'Без текста',
      expected: 'Без текста или точное совпадение с формой',
      detail: 'Обложка без текста допускается всеми площадками и исключает отказ по опечаткам.',
    });
  } else {
    // 3a. Spaced letters mismatch (e.g. "S H A M O N X E" vs "SHAMONXE")
    const checkTargets = [...allArtists, releaseTitle].filter(Boolean);
    for (const target of checkTargets) {
      const mismatch = detectSpacedTokenMismatch(effectiveText, target);
      if (mismatch) {
        spacedMismatch = mismatch;
        break;
      }
    }

    if (spacedMismatch) {
      items.push({
        id: 'text-spacing',
        category: 'text',
        title: 'Точное написание без разрядки пробелами',
        status: 'fail',
        actual: `На обложке: ${spacedMismatch.onCover}`,
        expected: `В форме: ${spacedMismatch.inForm}`,
        detail:
          `Критическая причина отказа модерации: буквы разделены пробелами или точками («${spacedMismatch.onCover}» вместо «${spacedMismatch.inForm}»).`,
        fixAction: `Исправить на ${spacedMismatch.inForm}`,
      });
    } else {
      items.push({
        id: 'text-spacing',
        category: 'text',
        title: 'Точное написание без разрядки пробелами',
        status: 'pass',
        actual: 'Совпадает слитно',
        expected: allArtists[0] || 'Совпадение с формой',
        detail: 'Лишних пробелов между буквами не обнаружено.',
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

    // 3c. Featuring prefix rule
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
        expected: 'Feat, feat, feat. или ft (без кавычек)',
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
        expected: 'Feat / feat / feat. / ft',
        detail: 'Формат указания приглашённого артиста соответствует правилам.',
      });
    }

    // 3d. All artists completeness rule
    if (allArtists.length > 1 && anyArtistMentioned) {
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

  // --- 4. VISUAL RESTRICTIONS (AI VISION) ---
  if (ai) {
    const violations: string[] = [];
    if (ai.hasLogosOrBrands) violations.push('бренды/логотипы');
    if (ai.hasLinksOrQr) violations.push('ссылки/QR-код');
    if (ai.hasAudioFormatTags) violations.push('форматы аудио');
    if (ai.hasMovieOrCartoon) violations.push('кадры/персонажи кино или мультфильмов');
    if (ai.hasProhibitedContent) violations.push('запрещённый контент');

    items.push({
      id: 'restrict-vision',
      category: 'restrictions',
      title: 'Визуальные ограничения (ИИ-проверка)',
      status: violations.length > 0 ? 'fail' : 'pass',
      actual: violations.length > 0 ? violations.join(', ') : 'Нарушений не выявлено',
      expected: 'Без логотипов, QR, кадров кино и запрещённой символики',
      detail: ai.summary,
    });
  } else {
    items.push({
      id: 'restrict-vision',
      category: 'restrictions',
      title: 'Визуальные ограничения (бренды, QR, кино)',
      status: 'pending',
      actual: 'Не проверялось',
      expected: 'ИИ-осмотр содержимого',
      detail:
        'Запустите бесплатную ИИ-проверку, чтобы найти скрытые логотипы, QR-коды, текст на картинке и кадры из фильмов.',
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
      if (cover.textFree || !cover.coverText.trim()) {
        badges.push('Без текста');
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
