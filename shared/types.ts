export type TopNavSection = 'dashboard' | 'studio' | 'library' | 'rules';

export type ProjectWorkspaceId =
  | 'generate'
  | 'hybrid'
  | 'editor'
  | 'compare'
  | 'analyze'
  | 'export';

export type WorkspaceTab =
  | 'dashboard'
  | 'library'
  | 'generate'
  | 'hybrid'
  | 'editor'
  | 'compare'
  | 'analyze'
  | 'export'
  | 'rules';

export type ConceptStyleId =
  | 'realistic-photo'
  | 'cinematic'
  | 'abstract-minimal'
  | 'surrealism'
  | 'cgi-3d'
  | 'digital-painting'
  | 'analog-photo'
  | 'geometric-design'
  | 'ai-auteur';

export type VariationModeId =
  | 'keep-composition-new-style'
  | 'keep-colors-new-objects'
  | 'keep-subject-new-env'
  | 'change-lighting'
  | 'change-textures'
  | 'change-palette'
  | 'free-interpretation'
  | 'brand-new-versions';

export type BatchCountOption = 1 | 2 | 4 | 8;

export interface ProjectTypographySettings {
  typographyPlacement: TypographyPlacement;
  includeArtist: boolean;
  includeTitle: boolean;
  textColor: 'auto' | 'light' | 'dark';
  textScale: number;
  textUppercase: boolean;
  textFont: CoverFontFamily;
  textWeight: CoverFontWeight;
  textBackdrop: TextBackdropStyle;
  textTrackingEm: number;
}

export interface GenerationReproducibilityRecord {
  originalPrompt: string;
  refinedPrompt: string;
  refinedPromptEn?: string;
  model: string;
  provider: string;
  seed?: number;
  conceptStyleId?: ConceptStyleId;
  conceptStyleLabel?: string;
  variationModeId?: VariationModeId;
  variationModeLabel?: string;
  parameters: Record<string, string | number | boolean>;
  referenceIds: string[];
  parentCoverId?: string | null;
  parentCoverName?: string;
  createdAt: number;
}

export interface GenerationHistoryEntry {
  id: string;
  projectId: string;
  label: string;
  mode: GenerationMode | 'variation' | 'ai-variation';
  thumbUrl?: string;
  coverId?: string;
  record: GenerationReproducibilityRecord;
  recipe: ArtRecipe;
}

export interface ProjectHybridRecord {
  id: string;
  name: string;
  createdAt: number;
  coverId?: string;
  config: HybridConfig;
}

export interface ProjectComparisonRecord {
  id: string;
  createdAt: number;
  coverIds: string[];
  winnerId: string | null;
  summary?: string;
}

export interface ReleaseProject {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  metadata: ReleaseMetadata;
  typography: ProjectTypographySettings;
  referenceIds: string[];
  favoriteIds: string[];
  winnerId: string | null;
  comparisonIds: string[];
  comparisonHistory: ProjectComparisonRecord[];
  hybridRecipes: ProjectHybridRecord[];
  generationHistory: GenerationHistoryEntry[];
  notes?: string;
}

export type FeatPrefix = 'feat.' | 'feat' | 'Feat' | 'ft';

export type DistributorProfileId = 'standard' | 'apple-music' | 'spotify' | 'yandex-vk';

export interface DistributorRuleProfile {
  id: DistributorProfileId;
  name: string;
  description: string;
  technical: {
    minSize: number;
    recommendedSize: number;
    warnSize: number;
    maxAspectDiff: number;
    allowedMimeTypes: string[];
    requireRgb: boolean;
    forbidAlpha: boolean;
    exportJpgQuality: number;
  };
  quality: {
    borderScoreWarn: number;
    borderScoreFail: number;
    sharpnessScoreFail: number;
    sharpnessScoreWarn: number;
    checkQrCodes: boolean;
  };
  text: {
    allowedFeatPrefixes: FeatPrefix[];
    forbiddenSymbols: string[];
    forbidSeparatorX: boolean;
    allowXInsideNames: boolean;
    strictLetterSpacingZero: boolean;
    requireAllArtistsWhenAnyShown: boolean;
    onlyArtistAndTitle: boolean;
  };
}

export interface ReleaseMetadata {
  /** Comma-separated main artist names as submitted in the distributor form */
  mainArtists: string;
  /** Optional comma-separated featured artist names */
  featuredArtists: string;
  /** Standard approved featuring prefix (no quotes) */
  featPrefix: FeatPrefix;
  /** Release title as submitted in the distributor form */
  releaseTitle: string;
  /** Optional active distributor profile ID */
  profileId?: DistributorProfileId;
}

export type RuleStatus = 'pass' | 'warn' | 'fail' | 'pending';

export type RuleCategory =
  | 'technical'
  | 'quality'
  | 'text'
  | 'restrictions'
  | 'legal'
  | 'artistic';

export interface RuleCheckItem {
  id: string;
  category: RuleCategory;
  title: string;
  status: RuleStatus;
  actual: string;
  expected: string;
  detail: string;
  fixAction?: string;
}

export interface TechnicalMetrics {
  width: number;
  height: number;
  aspectRatio: number;
  mimeType: string;
  fileSizeBytes: number | null;
  colorSpace: 'RGB' | 'CMYK' | 'Неизвестно';
  /** Parsed ICC/container color profile label (e.g. 'sRGB (ICC)', 'Display P3 (ICC)', 'CMYK (4 канала)') */
  colorProfileName?: string;
  /** True when color space came from real binary JPEG/PNG/WEBP header inspection */
  colorSpaceVerified?: boolean;
  /** True when embedded ICC profile is wide-gamut RGB (Display P3 / Adobe RGB / Rec.2020) rather than sRGB */
  isWideGamut?: boolean;
  /** True when at least one pixel has alpha < 255 */
  hasAlpha?: boolean;
  /** Share of transparent/semi-transparent pixels in % (0..100) */
  alphaPercent?: number;
  /** Edge border detection score 0..100 (higher means likely flat outer border/frame) */
  borderScore: number;
  /** Estimated thin border thickness in % of image width */
  estimatedBorderPercent: number;
  /** Which edges appear to carry a uniform border band */
  borderSides?: Array<'top' | 'bottom' | 'left' | 'right'>;
  /** Raw Laplacian variance before normalization */
  laplacianVariance?: number;
  /** Laplacian variance sharpness index (0..100 normalized) */
  sharpnessScore: number;
  /** Deterministic jsQR detection result (null if none found) */
  qrDetected?: boolean;
  /** Decoded QR payload preview if found locally */
  qrDataPreview?: string | null;
  /** Dominant hex colors sampled from image */
  palette: string[];
  /** Average luminance 0..255 */
  avgLuminance: number;
}

export interface LegalAttestation {
  ownsRights: boolean;
  personConsent: boolean;
  noPlagiarism: boolean;
}

export interface AiModerationFinding {
  id: string;
  category: RuleCategory;
  title: string;
  status: RuleStatus;
  detail: string;
}

export interface AiModerationResult {
  checkedAt: number;
  detectedTextExact: string;
  hasTextOnCover: boolean;
  hasBorderOrFrame: boolean;
  hasBlurOrArtifacts: boolean;
  hasLogosOrBrands: boolean;
  hasLinksOrQr: boolean;
  hasAudioFormatTags: boolean;
  hasMovieOrCartoon: boolean;
  hasProhibitedContent: boolean;
  isStylizedIntentional: boolean;
  verdict: 'pass' | 'warn' | 'fail';
  summary: string;
  artisticNote: string;
  recommendations: string[];
  findings: AiModerationFinding[];
}

export type CoverSource = 'seed' | 'upload' | 'generated' | 'hybrid';

export type CoverTextStatus = 'unknown' | 'has-text' | 'no-text';

export interface ResolutionInfo {
  /** True original un-upscaled width in pixels */
  nativeWidth: number;
  /** True original un-upscaled height in pixels */
  nativeHeight: number;
  /** Stored working image width in library */
  workingWidth: number;
  /** Stored working image height in library */
  workingHeight: number;
  /** True if working image was enlarged beyond native dimensions */
  isUpscaled: boolean;
  /** Scale ratio working / native (>= 1) */
  upscaleFactor: number;
  /** Method used when upscaled */
  upscaleMethod?: 'multi-step-unsharp' | 'external-ai' | 'gemini-enhance' | null;
}

export interface UpscaleMetadata {
  sourceWidth: number;
  sourceHeight: number;
  targetWidth: number;
  targetHeight: number;
  method: 'multi-step-unsharp' | 'external-ai' | 'gemini-enhance';
  steps: number;
  unsharpAmount: number;
  grainAppliedAfter: boolean;
}

export interface CoverAsset {
  id: string;
  name: string;
  src: string;
  /** Owning music release project ID (isolates covers across projects) */
  projectId?: string;
  /** Starred / favorite cover across dashboard & library */
  isFavorite?: boolean;
  /** Shared reference library flag (can be attached to any project) */
  isReference?: boolean;
  /** Optional lightweight tags for references (e.g. свет, палитра, текстура) */
  referenceTags?: string[];
  /** Optional lightweight thumbnail URL for library/list grids */
  previewSrc?: string;
  source: CoverSource;
  createdAt: number;
  mimeType: string;
  fileSizeBytes: number | null;
  /** Original prompt or blend description */
  prompt?: string;
  /** Full reproducible generation provenance (prompt, refined prompt, model, provider, seed, refs, parent) */
  generationRecord?: GenerationReproducibilityRecord;
  /** Reported or manually entered text visibly placed on the cover */
  coverText: string;
  /** Explicit tri-state text check: unknown (needs user/OCR check), has-text, or no-text */
  textStatus?: CoverTextStatus;
  /** Exact raw un-trimmed OCR transcript preserving spaces, double-spaces, and line breaks */
  ocrRawText?: string;
  /** Whether the user intentionally left text off the cover (synced with textStatus === 'no-text') */
  textFree: boolean;
  /** Declared typography letter-spacing in px (must stay strictly 0) */
  letterSpacingPx?: number;
  /** Pre-measured or measured technical metrics */
  metrics: TechnicalMetrics | null;
  /** User legal checklist attestation (never auto-checked for uploaded or newly generated covers) */
  attestation: LegalAttestation;
  /** Latest free Gemini multimodal audit result (fuzzy visual checks) */
  aiAudit: AiModerationResult | null;
  /** Optional record showing this asset was upscaled from a smaller source */
  upscaledFrom?: UpscaleMetadata | null;
  /** Explicit separation between native source pixels and working/master copy */
  resolutionInfo?: ResolutionInfo;
  /** Optional parent cover IDs (tracks lineage for generated base-image and hybrid covers) */
  parentIds?: string[];
  /** Alias for parentIds for recipe portability */
  parents?: string[];
  /** Native pixel dimension before any export/save upscale (for honest source badge) */
  sourceSize?: number;
  /** Optional reproducible generation seed */
  seed?: number;
  /** Optional generation mode marker */
  generationMode?:
    | GenerationMode
    | 'hybrid'
    | 'neural-blend'
    | 'refine'
    | 'editor'
    | 'variation'
    | 'upload'
    | 'seed';
  /** Full ArtRecipe saved for one-click restore in GeneratorView */
  recipe?: ArtRecipe;
  /** Full HybridConfig saved for one-click restore in HybridView */
  hybridConfig?: HybridConfig;
  /** Optional snapshot of procedural recipe for backwards compatibility */
  recipeSnapshot?: Partial<ArtRecipe>;
  /** Optional snapshot of hybrid config for backwards compatibility */
  hybridSnapshot?: HybridConfig;
  /** Optional demo note (e.g. explaining the SHAMONXE spaced-letters case) */
  note?: string;
}

export interface ModerationReport {
  profileId: DistributorProfileId;
  profileName: string;
  overall: 'pass' | 'warn' | 'fail';
  passedCount: number;
  warnCount: number;
  failCount: number;
  totalCount: number;
  score: number;
  items: RuleCheckItem[];
  suggestedTextFix: string | null;
  spacedMismatch: { onCover: string; inForm: string } | null;
}

export type ProceduralStyle =
  | 'atmosphere'
  | 'chrome'
  | 'eclipse'
  | 'bauhaus'
  | 'topography'
  | 'prism'
  | 'risograph';

export type TypographyPlacement =
  | 'none'
  | 'bottom-left'
  | 'bottom-center'
  | 'top-left'
  | 'top-center'
  | 'center';

export type PromptMotif =
  | 'auto'
  | 'lighthouse'
  | 'moon'
  | 'mountains'
  | 'city'
  | 'waves'
  | 'forest'
  | 'eye'
  | 'pyramid';

export type GenerationMode = 'photo' | 'ai-vector' | 'local';

export type PhotoSizeOption = 768 | 1024 | 1280;

export type CoverFontFamily =
  | 'Manrope'
  | 'Inter'
  | 'Unbounded'
  | 'Oswald'
  | 'Playfair Display'
  | 'JetBrains Mono';

export type CoverFontWeight = 500 | 600 | 700 | 800;

export type TextBackdropStyle = 'shadow' | 'scrim' | 'plate' | 'none';

export type SvgOverlayBlendMode = 'screen' | 'overlay' | 'soft-light' | 'lighten' | 'multiply';

export interface ArtRecipe {
  style: ProceduralStyle;
  seed: number;
  palette: [string, string, string, string];
  moodLabel: string;
  motif?: PromptMotif;
  grain: number; // 0..100
  contrast: number; // 70..150
  complexity: number; // 1..10
  focalX: number; // 0.15..0.85
  focalY: number; // 0.15..0.85
  vignette: number; // 0..100
  /** Real AI-generated raster image data URL (free photo mode) */
  generatedImageUrl?: string | null;
  /** Native resolution of generated raster source (used to mark upscaling transparently) */
  generatedSourceSize?: number;
  /** Optional provider label for generated raster image */
  generatedProvider?: string;
  /** Whether the free raster image may contain a bottom-right provider badge */
  hasProviderBadge?: boolean;
  /** Optional edge/bottom trim percentage (0..12) to clean outer borders or corners */
  imageTrimPercent?: number;
  baseImageId: string | null;
  baseImageOpacity: number; // 0..100
  svgOverlay: string | null;
  svgBlendMode: SvgOverlayBlendMode;
  svgOpacity: number; // 0..100
  typographyPlacement: TypographyPlacement;
  includeArtist: boolean;
  includeTitle: boolean;
  textColor: 'auto' | 'light' | 'dark';
  textScale: number; // 70..140
  /** Safe uppercase toggle (never inserts spaces between characters!) */
  textUppercase: boolean;
  /** Selected Cyrillic display font */
  textFont?: CoverFontFamily;
  /** Font weight */
  textWeight?: CoverFontWeight;
  /** Legibility shadow / gradient / solid soft plate */
  textBackdrop?: TextBackdropStyle;
  /** Optional CSS/Canvas letter-spacing tracking in em (0..0.12; warn above 0.04em) */
  textTrackingEm?: number;
  artDirectionNote?: string;
  externalPromptEn?: string;
  externalPromptRu?: string;
}

export type HybridLayout =
  | 'double-exposure'
  | 'diagonal-split'
  | 'vertical-split'
  | 'horizontal-split'
  | 'portal-circle'
  | 'portal-arch'
  | 'radial-morph'
  | 'color-transfer'
  | 'triptych'
  | 'grid-quad'
  | 'brush-mask'
  | 'luma-matte'
  | 'noise-dissolve'
  | 'frequency-split';

export type SafeBlendMode =
  | 'screen'
  | 'overlay'
  | 'soft-light'
  | 'lighten'
  | 'multiply'
  | 'hard-light'
  | 'difference';

export interface HybridConfig {
  primaryId: string;
  secondaryId: string;
  accentId: string | null;
  layout: HybridLayout;
  blendMode: SafeBlendMode;
  balance: number; // 0..100 secondary structure weight
  /** Independent palette/color interpolation weight from B (0..100) */
  colorWeight?: number;
  accentOpacity: number; // 0..60
  feather: number; // 0..100
  splitAngle: number; // -60..60
  portalSize: number; // 28..76
  /** Invert the active split/portal/brush mask */
  invertMask?: boolean;
  /** Layer B collage scale in % (80..160, default 100) */
  layerBScale?: number;
  /** Layer B horizontal offset in % (-30..30, default 0) */
  layerBOffsetX?: number;
  /** Layer B vertical offset in % (-30..30, default 0) */
  layerBOffsetY?: number;
  /** Optional PNG alpha data URL painted with the local brush mask tool */
  maskDataUrl?: string | null;
  grain: number; // 0..80
  contrast: number; // 75..145
  saturation: number; // 0..160
  vignette: number; // 0..80
  chromaticShift: number; // 0..12
  typographyPlacement: TypographyPlacement;
  includeArtist: boolean;
  includeTitle: boolean;
  textColor: 'auto' | 'light' | 'dark';
  textScale: number;
  textUppercase: boolean;
  textFont?: CoverFontFamily;
  textWeight?: CoverFontWeight;
  textBackdrop?: TextBackdropStyle;
  textTrackingEm?: number;
  aiNote?: string;
}

export interface RankedCover {
  coverId: string;
  name: string;
  report: ModerationReport;
  techReady: boolean;
  textReady: boolean;
  totalScore: number;
  badges: string[];
}

export interface AiComparisonItem {
  coverId: string;
  rank: number;
  score: number;
  moderationRisk: 'low' | 'medium' | 'high';
  strengths: string[];
  risks: string[];
  thumbnailNote: string;
}

export interface AiComparisonVerdict {
  checkedAt: number;
  winnerId: string;
  summary: string;
  items: AiComparisonItem[];
}

export interface AiArtDirectionResponse {
  style: ProceduralStyle;
  palette: [string, string, string, string];
  moodLabel: string;
  grain: number;
  contrast: number;
  complexity: number;
  focalX: number;
  focalY: number;
  vignette: number;
  svgOverlay: string;
  svgBlendMode: SvgOverlayBlendMode;
  svgOpacity: number;
  typographyPlacement: TypographyPlacement;
  artDirectionNote: string;
  externalPromptEn: string;
  externalPromptRu: string;
}

export interface AiHybridRecipeResponse {
  layout: HybridLayout;
  blendMode: SafeBlendMode;
  balance: number;
  feather: number;
  splitAngle: number;
  portalSize: number;
  grain: number;
  contrast: number;
  saturation: number;
  vignette: number;
  typographyPlacement: TypographyPlacement;
  aiNote: string;
}

export interface FreeImageGenerationResponse {
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  requestedSize?: number;
  fellBackTo768?: boolean;
  seed: number;
  englishPrompt: string;
  provider: string;
  hasProviderBadge: boolean;
}

export type NeuralBlendMode = 'single' | 'series';

export type NeuralTransferMode = 'fuse' | 'style' | 'lighting' | 'object';

export type RefineMode = 'refine' | 'style-transfer' | 'lighting' | 'object-edit' | 'inpaint';

export interface NeuralBlendResultItem {
  balance: number;
  label: string;
  dataUrl: string;
  mimeType: string;
  width: number;
  height: number;
  provider: string;
  hasProviderBadge?: boolean;
  note?: string;
}

export interface NeuralBlendResponse {
  mode: NeuralBlendMode;
  provider: string;
  usedFallback: boolean;
  items: NeuralBlendResultItem[];
  partialErrors?: Array<{ balance: number; error: string }>;
}

export interface CleanCoverResponse {
  dataUrl: string;
  mimeType: string;
  provider: string;
  note?: string;
}

export interface RefineCoverResponse {
  dataUrl: string;
  mimeType: string;
  width?: number;
  height?: number;
  provider: string;
  usedFallback?: boolean;
  hasProviderBadge?: boolean;
  note?: string;
}

export interface AiConceptExpansionItem {
  styleId: ConceptStyleId;
  titleRu: string;
  refinedPromptRu: string;
  refinedPromptEn: string;
  palette: [string, string, string, string];
  moodLabel: string;
  artDirectionNote: string;
}

export interface AiConceptExpansionResponse {
  concepts: AiConceptExpansionItem[];
  modelUsed: string;
}

export type FusionBlendMode =
  | 'source-over'
  | 'screen'
  | 'multiply'
  | 'overlay'
  | 'soft-light'
  | 'hard-light'
  | 'lighten'
  | 'darken'
  | 'difference'
  | 'color-dodge'
  | 'color-burn'
  | 'luminosity';

export type FusionMaskPreset =
  | 'none'
  | 'linear-h'
  | 'linear-v'
  | 'diagonal'
  | 'radial-in'
  | 'radial-out';

export type FusionTextureId =
  | 'film-grain'
  | 'dust-scratches'
  | 'warm-leak'
  | 'cool-prism'
  | 'paper-fiber'
  | 'halftone-dots';

export interface FusionLayer {
  id: string;
  kind: 'image' | 'texture';
  name: string;
  coverId?: string;
  textureId?: FusionTextureId;
  visible: boolean;
  locked: boolean;
  opacity: number; // 0..100
  blendMode: FusionBlendMode;
  offsetX: number; // -100..100 (% of canvas)
  offsetY: number; // -100..100 (% of canvas)
  scale: number; // 20..300 (%)
  rotate: number; // -180..180 (deg)
  flipH: boolean;
  flipV: boolean;
  cropTop: number; // 0..45 (%)
  cropRight: number; // 0..45 (%)
  cropBottom: number; // 0..45 (%)
  cropLeft: number; // 0..45 (%)
  blur: number; // 0..24 (px at 1000px base)
  brightness: number; // 40..180 (%)
  contrast: number; // 40..180 (%)
  saturation: number; // 0..200 (%)
  hue: number; // -180..180 (deg)
  warmth: number; // -50..50
  maskPreset: FusionMaskPreset;
  maskPosition: number; // 10..90 (%)
  maskFeather: number; // 0..100 (%)
  maskInvert: boolean;
  maskAngle: number; // -180..180 (deg)
  /** Optional 512x512 alpha mask PNG (white = visible, transparent = erased) */
  brushMaskDataUrl?: string | null;
}

export interface FusionDocument {
  layers: FusionLayer[];
  backgroundColor: string;
  masterContrast: number; // 75..140
  masterSaturation: number; // 60..150
  masterGrain: number; // 0..60
  masterVignette: number; // 0..75
  applyTypography: boolean;
  typography: ProjectTypographySettings;
}

export type AiFusionRole =
  | 'composition'
  | 'color-light'
  | 'style-texture'
  | 'subject'
  | 'atmosphere';

export interface AiFusionReferenceWeight {
  coverId: string;
  weight: number; // 0..100 raw slider
  role: AiFusionRole;
}

export interface AiFusionPlanResponse {
  summaryRu: string;
  compositionPlan: string;
  lightingPlan: string;
  palette: [string, string, string, string];
  unifiedPromptRu: string;
  unifiedPromptEn: string;
  warnings: string[];
  modelUsed: string;
}

export type PixelMorphStyle =
  | 'crossfade'
  | 'double-exposure'
  | 'radial-wave'
  | 'horizontal-wipe'
  | 'diagonal-wipe'
  | 'luma-dissolve';

export interface HealthResponse {
  ok: boolean;
  model: string;
  fallbackModel: string;
  imageModel?: string;
  models: {
    primary: string;
    fallback: string;
    image?: string;
  };
  aiConfigured: boolean;
  externalUpscalerConfigured: boolean;
  publicAppUrlConfigured?: boolean;
}
