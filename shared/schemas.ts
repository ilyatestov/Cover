import { z } from 'zod';

/** Allowed raster MIME types for uploaded/sent cover images */
export const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'] as const;

/** Max base64 chars per single downscaled (~1024px) image (~3 MB raw decoded) */
export const MAX_SINGLE_IMAGE_BASE64_CHARS = 4_200_000;

/** Strict base64 regex check (allows standard alphabet + optional padding) */
const BASE64_PATTERN = /^[A-Za-z0-9+/=\r\n]+$/;

export const proceduralStyleSchema = z.enum([
  'atmosphere',
  'chrome',
  'eclipse',
  'bauhaus',
  'topography',
  'prism',
  'risograph',
]);

export const featPrefixSchema = z.enum(['feat.', 'feat', 'Feat', 'ft']);

export const releaseMetadataSchema = z
  .object({
    mainArtists: z.string().max(200).optional().default(''),
    featuredArtists: z.string().max(200).optional().default(''),
    featPrefix: featPrefixSchema.optional().default('feat.'),
    releaseTitle: z.string().max(200).optional().default(''),
    profileId: z
      .enum(['standard', 'apple-music', 'spotify', 'yandex-vk'])
      .optional(),
  })
  .optional()
  .default({
    mainArtists: '',
    featuredArtists: '',
    featPrefix: 'feat.',
    releaseTitle: '',
  });

export const mimeTypeSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(
    (v): v is (typeof ALLOWED_IMAGE_MIMES)[number] =>
      (ALLOWED_IMAGE_MIMES as readonly string[]).includes(v),
    { message: 'Поддерживаются только изображения JPG, PNG и WEBP.' }
  )
  .transform((v) => (v === 'image/jpg' ? 'image/jpeg' : v));

export const imageBase64Schema = z
  .string()
  .trim()
  .min(32, 'Изображение пустое или повреждено.')
  .max(
    MAX_SINGLE_IMAGE_BASE64_CHARS,
    'Изображение слишком большое. Уменьшите его до ~1024 px перед отправкой.'
  )
  .refine((v) => BASE64_PATTERN.test(v), {
    message: 'Некорректная base64-кодировка изображения.',
  });

export const conceptStyleIdSchema = z.enum([
  'realistic-photo',
  'cinematic',
  'abstract-minimal',
  'surrealism',
  'cgi-3d',
  'digital-painting',
  'analog-photo',
  'geometric-design',
  'ai-auteur',
]);

export const generateImageBodySchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1, 'Введите описание (промпт) будущей обложки.')
    .max(900, 'Промпт не должен превышать 900 символов.'),
  styleHint: proceduralStyleSchema.nullable().optional(),
  seed: z.coerce.number().int().min(1).max(999_999_999).optional(),
  size: z
    .coerce.number()
    .int()
    .refine((v): v is 768 | 1024 | 1280 => v === 768 || v === 1024 || v === 1280, {
      message: 'Допустимые размеры генерации: 768, 1024 или 1280 px.',
    })
    .optional(),
});

export const expandConceptsBodySchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1, 'Введите описание идеи для генерации концепций.')
    .max(600, 'Промпт не должен превышать 600 символов.'),
  styles: z
    .array(conceptStyleIdSchema)
    .min(1, 'Выберите минимум одну художественную интерпретацию.')
    .max(8, 'За один раз можно расширить до 8 концепций.'),
  metadata: releaseMetadataSchema,
  referenceHint: z.string().trim().max(300).optional().default(''),
});

export const analyzeCoverBodySchema = z.object({
  imageBase64: imageBase64Schema,
  mimeType: mimeTypeSchema.default('image/jpeg'),
  metadata: releaseMetadataSchema,
  manualCoverText: z.string().max(400).optional().default(''),
});

export const generateDirectionBodySchema = z.object({
  prompt: z
    .string()
    .trim()
    .min(1, 'Введите описание (промпт) будущей обложки.')
    .max(1000, 'Промпт не должен превышать 1000 символов.'),
  preferredStyle: proceduralStyleSchema.nullable().optional(),
  metadata: releaseMetadataSchema,
});

export const hybridRecipeBodySchema = z.object({
  images: z
    .array(
      z.object({
        id: z.string().max(120).optional().default(''),
        name: z.string().max(200).optional().default(''),
        base64: imageBase64Schema,
        mimeType: mimeTypeSchema.default('image/jpeg'),
      })
    )
    .min(2, 'Выберите минимум 2 изображения для подбора гибрида.')
    .max(3, 'Максимум 3 изображения для гибрида (слои A, B и C).'),
  goal: z
    .string()
    .max(300)
    .optional()
    .default('Стильная выразительная музыкальная обложка'),
  metadata: releaseMetadataSchema,
});

export const compareCoversBodySchema = z.object({
  covers: z
    .array(
      z.object({
        id: z.string().trim().min(1).max(120),
        name: z.string().max(200).optional().default(''),
        base64: imageBase64Schema,
        mimeType: mimeTypeSchema.default('image/jpeg'),
        width: z.coerce.number().int().min(0).max(20_000).optional().default(0),
        height: z.coerce.number().int().min(0).max(20_000).optional().default(0),
        ruleFailCount: z.coerce.number().int().min(0).max(100).optional().default(0),
        coverText: z.string().max(400).optional().default(''),
      })
    )
    .min(2, 'Выберите минимум 2 обложки для сравнения.')
    .max(6, 'За один раз можно сравнить не более 6 обложек.'),
  metadata: releaseMetadataSchema,
});

export const upscaleBodySchema = z.object({
  imageBase64: imageBase64Schema,
  mimeType: mimeTypeSchema.default('image/jpeg'),
  targetSize: z.coerce.number().int().min(1024).max(6000).optional().default(3000),
  mode: z.enum(['auto', 'external', 'gemini-enhance']).optional().default('auto'),
});

export const tmpImageBodySchema = z.object({
  base64: imageBase64Schema,
  mimeType: mimeTypeSchema.default('image/jpeg'),
});

export const aiFusionRoleSchema = z.enum([
  'composition',
  'color-light',
  'style-texture',
  'subject',
  'atmosphere',
]);

export const aiFusionPlanBodySchema = z.object({
  images: z
    .array(
      z.object({
        id: z.string().max(120).optional().default(''),
        name: z.string().max(200).optional().default(''),
        base64: imageBase64Schema,
        mimeType: mimeTypeSchema.default('image/jpeg'),
        weight: z.coerce.number().min(0).max(100).optional().default(50),
        role: aiFusionRoleSchema.optional().default('composition'),
      })
    )
    .min(2, 'Выберите минимум 2 изображения для AI Fusion анализа.')
    .max(6, 'Максимум 6 изображений для AI Fusion.'),
  goal: z.string().trim().max(500).optional().default(''),
  metadata: releaseMetadataSchema,
});

export const blendImagesBodySchema = z.object({
  images: z
    .array(
      z.object({
        id: z.string().max(120).optional().default(''),
        name: z.string().max(200).optional().default(''),
        base64: imageBase64Schema,
        mimeType: mimeTypeSchema.default('image/jpeg'),
        weight: z.coerce.number().min(0).max(100).optional(),
        role: aiFusionRoleSchema.optional(),
      })
    )
    .min(2, 'Выберите минимум 2 изображения для нейрослияния.')
    .max(6, 'Максимум 6 изображений для нейрослияния.'),
  balance: z.coerce.number().min(0).max(100).optional().default(50),
  goal: z.string().trim().max(600).optional().default(''),
  mode: z.enum(['single', 'series']).optional().default('single'),
  transferMode: z.enum(['fuse', 'style', 'lighting', 'object']).optional().default('fuse'),
  customPrompt: z.string().trim().max(900).optional().default(''),
});

export const cleanCoverBodySchema = z.object({
  imageBase64: imageBase64Schema,
  mimeType: mimeTypeSchema.default('image/jpeg'),
  instruction: z.string().trim().max(300).optional().default(''),
});

export const refineCoverBodySchema = z.object({
  imageBase64: imageBase64Schema,
  mimeType: mimeTypeSchema.default('image/jpeg'),
  referenceBase64: imageBase64Schema.optional(),
  referenceMimeType: mimeTypeSchema.optional().default('image/jpeg'),
  maskBase64: imageBase64Schema.optional(),
  instruction: z
    .string()
    .trim()
    .min(3, 'Опишите, что нужно изменить на обложке (минимум 3 символа).')
    .max(500, 'Инструкция не должна превышать 500 символов.'),
  mode: z
    .enum(['refine', 'style-transfer', 'lighting', 'object-edit', 'inpaint'])
    .optional()
    .default('refine'),
  strength: z.coerce.number().min(15).max(90).optional().default(50),
  preserveComposition: z.boolean().optional().default(true),
  keepNoText: z.boolean().optional().default(true),
});

export function formatZodError(err: z.ZodError): string {
  const first = err.issues[0];
  if (!first) return 'Некорректные данные запроса.';
  const pathStr = first.path.length > 0 ? ` (${first.path.join('.')})` : '';
  return `${first.message}${pathStr}`;
}
