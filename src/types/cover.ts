export type WorkspaceTab = 'generate' | 'analyze' | 'hybrid' | 'compare' | 'rules';

export type FeatPrefix = 'feat.' | 'feat' | 'Feat' | 'ft';

export interface ReleaseMetadata {
  /** Comma-separated main artist names as submitted in the distributor form */
  mainArtists: string;
  /** Optional comma-separated featured artist names */
  featuredArtists: string;
  /** Standard approved featuring prefix (no quotes) */
  featPrefix: FeatPrefix;
  /** Release title as submitted in the distributor form */
  releaseTitle: string;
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
  /** Edge border detection score 0..100 (higher means likely flat outer border/frame) */
  borderScore: number;
  /** Estimated thin border thickness in % of image width */
  estimatedBorderPercent: number;
  /** Laplacian variance sharpness index (0..100 normalized) */
  sharpnessScore: number;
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

export interface CoverAsset {
  id: string;
  name: string;
  src: string;
  source: CoverSource;
  createdAt: number;
  mimeType: string;
  fileSizeBytes: number | null;
  /** Original prompt or blend description */
  prompt?: string;
  /** Reported or manually entered text visibly placed on the cover */
  coverText: string;
  /** Whether the user intentionally left text off the cover */
  textFree: boolean;
  /** Pre-measured or measured technical metrics */
  metrics: TechnicalMetrics | null;
  /** User legal checklist attestation */
  attestation: LegalAttestation;
  /** Latest free Gemini multimodal audit result */
  aiAudit: AiModerationResult | null;
  /** Optional demo note (e.g. explaining the SHAMONXE spaced-letters case) */
  note?: string;
}

export interface ModerationReport {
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
  /** Optional provider label for generated raster image */
  generatedProvider?: string;
  /** Whether the free raster image may contain a bottom-right provider badge */
  hasProviderBadge?: boolean;
  /** Optional edge/bottom trim percentage (0..12) to clean outer borders or corners */
  imageTrimPercent?: number;
  baseImageId: string | null;
  baseImageOpacity: number; // 0..100
  svgOverlay: string | null;
  svgBlendMode: GlobalCompositeOperation;
  svgOpacity: number; // 0..100
  typographyPlacement: TypographyPlacement;
  includeArtist: boolean;
  includeTitle: boolean;
  textColor: 'auto' | 'light' | 'dark';
  textScale: number; // 70..140
  /** Safe uppercase toggle (never inserts spaces between characters!) */
  textUppercase: boolean;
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
  | 'color-transfer';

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
  balance: number; // 0..100 secondary weight
  accentOpacity: number; // 0..60
  feather: number; // 0..100
  splitAngle: number; // -60..60
  portalSize: number; // 28..76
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
