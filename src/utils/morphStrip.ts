import type { HybridConfig, ReleaseMetadata } from '../types/cover';
import { renderHybridCover } from './canvasEngine';

export type MorphGridMode = 'strip-5' | 'matrix-3x3';

export interface MorphSample {
  id: string;
  balance: number;
  colorWeight: number;
  label: string;
  dataUrl: string;
}

/**
 * Generates an instant offline canvas morph sequence between layer A and layer B:
 * - strip-5: 5 balanced steps from 15% to 85%
 * - matrix-3x3: 2D grid splitting structure weight (columns) and palette weight (rows)
 */
export async function generateCanvasMorphSamples(
  sources: { primary: string; secondary: string; accent?: string | null },
  baseConfig: HybridConfig,
  metadata: ReleaseMetadata,
  mode: MorphGridMode,
  thumbSize = 240
): Promise<MorphSample[]> {
  const steps =
    mode === 'strip-5'
      ? [15, 32, 50, 68, 85].map((v) => ({
          balance: v,
          colorWeight: v,
          label: `${100 - v}% A / ${v}% B`,
        }))
      : [20, 50, 80].flatMap((colorWeight) =>
          [20, 50, 80].map((balance) => ({
            balance,
            colorWeight,
            label: `Ф:${balance}% · Ц:${colorWeight}%`,
          }))
        );

  const canvas = document.createElement('canvas');
  canvas.width = thumbSize;
  canvas.height = thumbSize;
  const out: MorphSample[] = [];

  try {
    for (const step of steps) {
      await renderHybridCover(
        canvas,
        sources,
        {
          ...baseConfig,
          balance: step.balance,
          colorWeight: step.colorWeight,
          typographyPlacement: 'none',
        },
        metadata,
        thumbSize
      );
      out.push({
        id: `morph-${step.balance}-${step.colorWeight}`,
        balance: step.balance,
        colorWeight: step.colorWeight,
        label: step.label,
        dataUrl: canvas.toDataURL('image/jpeg', 0.84),
      });
    }
    return out;
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
