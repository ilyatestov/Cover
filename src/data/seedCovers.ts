import type { CoverAsset, ReleaseMetadata } from '../types/cover';

export const DEFAULT_RELEASE_METADATA: ReleaseMetadata = {
  mainArtists: 'SHAMONXE',
  featuredArtists: '',
  featPrefix: 'feat.',
  releaseTitle: 'Ночной сигнал',
};

export const SEED_COVERS: CoverAsset[] = [
  {
    id: 'seed-monolith',
    name: 'monolith_fog.jpg',
    src: '/src/assets/images/cover_monolith_fog_1796616075684.jpg',
    source: 'seed',
    createdAt: 1735000100000,
    mimeType: 'image/jpeg',
    fileSizeBytes: null,
    prompt: 'Бруталистская башня в холодном северном тумане, средний формат, без текста',
    coverText: '',
    textFree: true,
    metrics: null,
    attestation: {
      ownsRights: true,
      personConsent: true,
      noPlagiarism: true,
    },
    aiAudit: null,
    note: 'Чистый исходник без текста — идеален как база для обложки или гибрида.',
  },
  {
    id: 'seed-eclipse',
    name: 'solar_eclipse_draft.jpg',
    src: '/src/assets/images/cover_solar_eclipse_1796616078193.jpg',
    source: 'seed',
    createdAt: 1735000200000,
    mimeType: 'image/jpeg',
    fileSizeBytes: null,
    prompt: 'Алое солнечное затмение в вулканическом дыму, 35мм плёнка',
    coverText: 'S H A M O N X E',
    textFree: false,
    metrics: null,
    attestation: {
      ownsRights: true,
      personConsent: true,
      noPlagiarism: true,
    },
    aiAudit: null,
    note: 'Демо-кейс комментария модератора: в поле текста указано «S H A M O N X E» вместо «SHAMONXE».',
  },
  {
    id: 'seed-chrome',
    name: 'chrome_wave.jpg',
    src: '/src/assets/images/cover_chrome_wave_1796616076627.jpg',
    source: 'seed',
    createdAt: 1735000300000,
    mimeType: 'image/jpeg',
    fileSizeBytes: null,
    prompt: 'Жидкий хром и тёмное стекло с кобальтовыми бликами',
    coverText: '',
    textFree: true,
    metrics: null,
    attestation: {
      ownsRights: true,
      personConsent: true,
      noPlagiarism: true,
    },
    aiAudit: null,
    note: 'Выразительный контраст — хорошо читается в миниатюре 64×64 px.',
  },
  {
    id: 'seed-botanical',
    name: 'botanical_shadow.jpg',
    src: '/src/assets/images/cover_botanical_shadow_1796616078201.jpg',
    source: 'seed',
    createdAt: 1735000400000,
    mimeType: 'image/jpeg',
    fileSizeBytes: null,
    prompt: 'Чёрно-белые тени эвкалипта за матовым стеклом, серебряно-желатиновая печать',
    coverText: 'SHAMONXE\nНочной сигнал',
    textFree: false,
    metrics: null,
    attestation: {
      ownsRights: true,
      personConsent: true,
      noPlagiarism: true,
    },
    aiAudit: null,
    note: 'Пример корректного текста без разрядки и запрещённых символов.',
  },
];

export const PROMPT_QUICK_IDEAS: Array<{ label: string; prompt: string }> = [
  {
    label: 'Северный туман',
    prompt: 'Минималистичный ночной маяк в серебристом тумане, зерно плёнки 35мм, спокойная атмосфера',
  },
  {
    label: 'Алое затмение',
    prompt: 'Красное солнечное затмение в тёмном дыму, высокий контраст, аналоговая фактура',
  },
  {
    label: 'Жидкий хром',
    prompt: 'Жидкий хром и тёмное стекло с синими световыми бликами, техно минимализм',
  },
  {
    label: 'Топография звука',
    prompt: 'Ночная карта высот и акустических волн, глубокий индиго, чистые линии, эмбиент',
  },
  {
    label: 'Швейцарский постер',
    prompt: 'Архитектурный баухаус минимализм, контрастные плоскости, бумага и кобальтовый акцент',
  },
  {
    label: 'Оптическая призма',
    prompt: 'Луч света проходит через стеклянную призму в темноте, мягкое рассеяние, нуар',
  },
];

export interface RulebookSection {
  id: string;
  number: string;
  title: string;
  subtitle: string;
  items: Array<{ label: string; detail: string }>;
}

export const RULEBOOK_SECTIONS: RulebookSection[] = [
  {
    id: 'technical',
    number: '01',
    title: 'Технические требования',
    subtitle: 'Обязательные параметры файла для загрузки на площадки.',
    items: [
      { label: 'Соотношение сторон', detail: 'Строго 1:1 (квадрат), без полос по бокам.' },
      { label: 'Размер изображения', detail: 'От 3000×3000 px и выше.' },
      { label: 'Цветовой режим', detail: 'Только RGB (sRGB). Профиль CMYK отклоняется.' },
      { label: 'Формат файла', detail: 'JPG (JPEG), высокое качество без сильного сжатия.' },
    ],
  },
  {
    id: 'legal',
    number: '02',
    title: 'Правовые требования',
    subtitle: 'Подтверждение авторских прав и согласий.',
    items: [
      {
        label: 'Оригинальные права',
        detail: 'Обложка должна быть куплена, нарисована или сфотографирована вами.',
      },
      {
        label: 'Отсутствие плагиата',
        detail: 'Изображение не должно копировать или повторять чужую обложку.',
      },
      {
        label: 'Согласие людей в кадре',
        detail:
          'Если на обложке изображён человек, он должен быть осведомлён и согласен на использование и публикацию.',
      },
    ],
  },
  {
    id: 'artistic',
    number: '03',
    title: 'Художественные требования',
    subtitle: 'Допустимые визуальные форматы.',
    items: [
      {
        label: 'Оригинальность',
        detail:
          'Обложка может представлять собой коллаж, арт, художественный дизайн или фотографию — главное, чтобы она была оригинальной.',
      },
    ],
  },
  {
    id: 'quality',
    number: '04',
    title: 'Качество изображения',
    subtitle: 'Требования к резкости и геометрии кадра.',
    items: [
      {
        label: 'Без дефектов',
        detail:
          'Изображение не должно быть размытым, пикселизированным, искажённым или повёрнутым, если это не намеренная стилизация.',
      },
      {
        label: 'Без рамок',
        detail: 'Белые, чёрные и любые декоративные рамки по краям обложки не допускаются.',
      },
    ],
  },
  {
    id: 'text',
    number: '05',
    title: 'Текст на обложке',
    subtitle: 'Строгое совпадение с метаданными формы релиза.',
    items: [
      {
        label: 'Только артист и название',
        detail: 'На обложке допускается указывать только имя исполнителя и название релиза.',
      },
      {
        label: 'Все артисты при коллаборации',
        detail:
          'Если в заголовке релиза несколько артистов и вы выносите имя на обложку, нужно указать каждого из них.',
      },
      {
        label: 'Префикс приглашённого артиста',
        detail:
          'Используйте строго Feat, feat, feat. или ft перед именем приглашённого артиста (без кавычек).',
      },
      {
        label: 'Запрещённые символы',
        detail:
          'Символы &, «», -, X (как разделитель), () не допускаются. Буква X внутри имени артиста (например, SHAMONXE) допустима.',
      },
      {
        label: 'Запрет разрядки пробелами',
        detail:
          'Написание должно точно совпадать с формой релиза — без пробелов между буквами (SHAMONXE, а не S H A M O N X E).',
      },
    ],
  },
  {
    id: 'restrictions',
    number: '06',
    title: 'Запрещённый контент',
    subtitle: 'Элементы, приводящие к автоматическому отклонению.',
    items: [
      { label: 'Чужие обложки', detail: 'Фрагменты чужих обложек или чужие обложки полностью.' },
      {
        label: 'Бренды и логотипы',
        detail: 'Товарные знаки, в том числе логотипы музыкальных магазинов и сервисов.',
      },
      { label: 'Ссылки и QR-коды', detail: 'Любые URL-адреса, никнеймы соцсетей и QR-коды.' },
      { label: 'Реклама', detail: 'Промо-надписи, призывы к покупке, ценники и баннеры.' },
      {
        label: 'Кино и мультфильмы',
        detail: 'Кадры и персонажи из фильмов, сериалов и мультфильмов.',
      },
      {
        label: 'Форматы аудиофайлов',
        detail: 'Названия и логотипы вроде Dolby Atmos, lossless, 24 бита, Hi-Res и т.д.',
      },
      {
        label: 'Опасный контент',
        detail: 'Порнографический контент и нацистская символика.',
      },
    ],
  },
];
