# SLEEVE Cover Studio

Веб-приложение для генерации, анализа, комбинирования и сравнения обложек музыкальных релизов с проверкой технических и модерационных правил стриминговых площадок (Spotify, Apple Music, Яндекс Музыка, VK Музыка).

Ключевые офлайн-инструменты — локальный процедурный генератор, студия гибридов, кисть-маска, проверка правил, сравнение A/B и экспорт до `4000×4000` RGB JPG — **работают полностью без `GEMINI_API_KEY`**.

## Возможности

- **Генератор** — бесплатная генерация по промпту (Pollinations proxy, Gemini SVG-композиции при наличии ключа, офлайн-процедурный генератор с 8 мотивами и опорой на загруженную обложку). Сохраняет `seed`, режим генерации, рецепт и `parentIds`.
- **Анализ и правила** — локальный аудит изображения: соотношение сторон 1:1, разрешение, альфа-канал, рамки с 4 сторон, резкость (дисперсия Лапласиана `σ²`), поиск QR-кодов (`jsQR`), проверка текста на обложке под 4 профиля дистрибьюторов (`shared/rules.json`). Доступны автоисправления в 1 клик, карточка происхождения (**родители → потомки → «Изменить рецепт в «Гибриде»»**) и экспорт под площадки:
  - `3000×3000` (1:1 стриминг-мастер)
  - `4000×4000` (1:1 Hi-Res мастер)
  - `1400×1400` (1:1 веб / подкаст)
  - `1080×1920` (9:16 Stories / Reels / Canvas с размытым фоном)
  - `1600×900` (16:9 промо-баннер)
- **Гибрид (композитинг и варианты «между»)** — смешивание 2–3 обложек (`A`, `B`, акцент `C`) с нормализацией весов (`A + B + C = 100%`), 5-шаговая лента **«Варианты «между» A и B»**, независимый вес палитры/цвета `B`, масштаб и сдвиг слоя `B`, инверсия маски, режимы коллажа (`Триптих`, `Сетка 2×2`), интерактивная **кисть-маска** прямо на холсте, построчный RGB-сдвиг (идентичный в превью и в 3000×3000 мастере) и безопасная типографика поверх обложки.
- **Выбор (A/B сравнение)** — шторка сравнения A/B, таблица отличий метаданных и происхождения (`Источник`, `Разрешение`, `Резкость`, `Балл правил`, `Seed`, `Родители`, `Промпт`), прямой переход **«Создать гибрид «между» A и B»**, AI-ранжирование кандидатов при наличии ключа.
- **Хранение** — локальная библиотека в `IndexedDB` с diff-обновлением (`put`/`delete`), debounce и предупреждением при нехватке квоты браузера.

## Стек и структура

- **Frontend**: React 19, Vite 8, Tailwind CSS 4, TypeScript, Lucide Icons, `jsqr`.
- **Backend**: Express 4 (`server.ts`), `helmet`, `cors`, `express-rate-limit`, `zod`, `@google/genai`.

```text
├── server.ts                  # Точка входа Express + Vite middleware (dev) / dist (prod)
├── server/
│   ├── config.ts              # Чтение и валидация env-конфигурации
│   ├── routes/api.ts          # REST API (/api/health, /api/generate-*, /api/compare-covers, /api/upscale)
│   ├── services/geminiService.ts
│   └── providers/pollinationsProvider.ts
├── shared/
│   ├── types.ts               # Общие TypeScript-типы (CoverAsset, HybridConfig, ReleaseMetadata)
│   ├── schemas.ts             # Zod-схемы валидации запросов
│   ├── rules.json             # Профили правил площадок
│   └── svgSanitizer.ts        # Санитайзер SVG-слоёв
└── src/
    ├── App.tsx                # Корневой layout, состояние библиотеки и маршрутизация вкладок
    ├── components/            # GeneratorView, AnalyzerView, HybridView, CompareView, RulesView, Sidebar
    └── utils/
        ├── canvasEngine.ts    # LRU-кэш изображений, многошаговый апскейл, Unsharp Mask, renderHybridCover, exportImageWithPreset
        ├── coverRules.ts      # Движок проверки правил модерации
        ├── lineage.ts         # Веса референсов, интерполяция «между», граф предков/потомков, diff метаданных
        ├── exportPresets.ts   # Пресеты форматов под площадки
        └── storage.ts         # Diff-хранилище IndexedDB
```

## Быстрый старт

```bash
npm install
cp .env.example .env
npm run dev
```

Приложение откроется на `http://localhost:3000`.

### Скрипты

- `npm run dev` — запуск dev-сервера Express + Vite (`tsx server.ts`).
- `npm run build` — production-сборка клиента в `dist/`.
- `npm run start` — запуск production-сервера (`node server.ts`).
- `npm run lint` — проверка типов TypeScript (`tsc --noEmit`).
- `npx tsx --test src/utils/coverRules.test.ts src/utils/lineage.test.ts` — запуск unit-тестов.

## Переменные окружения (`.env.example`)

Никогда не добавляйте реальные ключи в репозиторий. Скопируйте `.env.example` в `.env`:

| Переменная | Обязательна | Назначение |
| --- | --- | --- |
| `PORT` | Нет (`3000`) | Порт HTTP-сервера |
| `APP_URL` | Нет | Публичный URL приложения (для CORS allowlist) |
| `ALLOWED_ORIGINS` | Нет | Доп. разрешённые CORS origin через запятую |
| `GEMINI_API_KEY` | Нет | Серверный ключ Gemini API (опционально) |
| `GEMINI_MODEL_PRIMARY` | Нет | Основная модель Gemini (проверяется в `/api/health`) |
| `GEMINI_MODEL_FALLBACK` | Нет | Резервная модель Gemini при failover |
| `GEMINI_TIMEOUT_MS` | Нет (`12000`) | Таймаут запросов к Gemini |
| `POLLINATIONS_TIMEOUT_MS` | Нет (`24000`) | Таймаут прокси генерации изображений |
| `RATE_LIMIT_WINDOW_MS` | Нет (`60000`) | Окно rate limiter (мс) |
| `RATE_LIMIT_MAX_API` / `_AI` / `_IMAGE_GEN` | Нет | Лимиты запросов на IP |
| `EXTERNAL_UPSCALER_URL` / `_TOKEN` | Нет | Опциональный внешний HTTP-апскейлер |
