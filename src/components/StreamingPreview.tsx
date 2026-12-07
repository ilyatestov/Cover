import type { ReleaseMetadata } from '../types/cover';
import { buildCompliantCoverLines } from '../utils/coverRules';
import { SafeImage } from './SafeImage';

interface StreamingPreviewProps {
  src: string;
  alt: string;
  metadata: ReleaseMetadata;
}

export function StreamingPreview({ src, alt, metadata }: StreamingPreviewProps) {
  const { artistLine, titleLine } = buildCompliantCoverLines(metadata);
  const displayTitle = titleLine || 'Название релиза';
  const displayArtist = artistLine || 'Исполнитель';

  return (
    <div className="pt-4 border-t border-[#DFE3E8]">
      <div className="flex items-baseline justify-between mb-3">
        <span className="text-[12px] font-semibold text-[#0F1419]">
          Читаемость на витринах
        </span>
        <span className="text-[11px] font-mono tabular-nums text-[#536471]">
          48 px · 96 px · 144 px
        </span>
      </div>

      <div className="flex flex-wrap items-end gap-5">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-12 h-12 rounded-[3px] overflow-hidden bg-[#14171C] shrink-0">
            <SafeImage src={src} alt={alt} className="w-full h-full object-cover" />
          </div>
          <div className="min-w-0 max-w-[120px]">
            <div className="text-[12px] font-medium text-[#0F1419] truncate">
              {displayTitle}
            </div>
            <div className="text-[11px] text-[#536471] truncate">{displayArtist}</div>
          </div>
        </div>

        <div>
          <div className="w-24 h-24 rounded-[4px] overflow-hidden bg-[#14171C]">
            <SafeImage src={src} alt={alt} className="w-full h-full object-cover" />
          </div>
          <div className="mt-1 text-[11px] text-[#536471] font-mono tabular-nums">
            Плейлист 96×96
          </div>
        </div>

        <div className="hidden sm:block">
          <div className="w-36 h-36 rounded-[4px] overflow-hidden bg-[#14171C]">
            <SafeImage src={src} alt={alt} className="w-full h-full object-cover" />
          </div>
          <div className="mt-1 text-[11px] text-[#536471] font-mono tabular-nums">
            Витрина 144×144
          </div>
        </div>
      </div>
    </div>
  );
}
