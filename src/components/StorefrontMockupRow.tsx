import { useState } from 'react';
import { Heart, MoreHorizontal, Play, SkipBack, SkipForward } from 'lucide-react';
import type { CoverAsset } from '../types/cover';
import { SafeImage } from './SafeImage';

type MockupSurface = 'list-64' | 'dark-shelf' | 'light-shelf' | 'mobile-player';

interface StorefrontMockupRowProps {
  items: Array<{ cover: CoverAsset; rankIndex: number }>;
  titleLine: string;
  artistLine: string;
  winnerId: string | null;
}

const SURFACES: ReadonlyArray<{ id: MockupSurface; label: string }> = [
  { id: 'list-64', label: 'Список 64×64' },
  { id: 'dark-shelf', label: 'Тёмная витрина' },
  { id: 'light-shelf', label: 'Светлая витрина' },
  { id: 'mobile-player', label: 'Плеер 1:1' },
];

/**
 * Lets artists evaluate silhouette, edge separation, and typography legibility across
 * real streaming-style surfaces (Spotify dark shelf, Apple Music light shelf, mobile player, 64px playlist).
 */
export function StorefrontMockupRow({
  items,
  titleLine,
  artistLine,
  winnerId,
}: StorefrontMockupRowProps) {
  const [surface, setSurface] = useState<MockupSurface>('list-64');
  const displayTitle = titleLine || 'Название релиза';
  const displayArtist = artistLine || 'Исполнитель';

  return (
    <section
      data-testid="storefront-mockup-section"
      className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[14px] font-semibold text-[#0F1419]">
            Тест на реальных витринах
          </h2>
          <p className="text-[11px] text-[#536471] mt-0.5">
            Проверка силуэта, контраста краёв и читаемости на тёмном и светлом фоне
          </p>
        </div>

        <div className="inline-flex flex-wrap items-center gap-1 p-0.5 bg-[#EFF1F4] border border-[#DFE3E8] rounded-md">
          {SURFACES.map((s) => (
            <button
              key={s.id}
              type="button"
              data-testid={`mockup-tab-${s.id}`}
              aria-pressed={surface === s.id}
              onClick={() => setSurface(s.id)}
              className={`h-7 px-2.5 text-[11px] font-medium rounded-[4px] whitespace-nowrap cursor-pointer ${
                surface === s.id
                  ? 'bg-[#FFFFFF] text-[#0F1419] shadow-xs'
                  : 'text-[#536471] hover:text-[#0F1419]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {surface === 'list-64' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {items.map(({ cover, rankIndex }) => (
            <div key={cover.id} className="flex items-center gap-3 py-1.5">
              <div className="w-16 h-16 rounded-[4px] overflow-hidden bg-[#14171C] shrink-0">
                <SafeImage
                  src={cover.src}
                  alt={cover.name}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] font-semibold text-[#0F1419] truncate">
                  {displayTitle}
                </div>
                <div className="text-[12px] text-[#536471] truncate">
                  {displayArtist}
                </div>
                <div className="text-[11px] font-mono text-[#536471] tabular-nums mt-0.5 truncate">
                  #{rankIndex + 1} · {cover.name}
                  {cover.id === winnerId ? ' · финал' : ''}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {surface === 'dark-shelf' && (
        <div className="rounded-md bg-[#121212] p-4 grid grid-cols-2 sm:grid-cols-4 gap-3.5">
          {items.map(({ cover, rankIndex }) => (
            <div
              key={cover.id}
              className="rounded-md bg-[#181818] p-2.5 space-y-2 border border-white/5"
            >
              <div className="aspect-square w-full rounded-[4px] overflow-hidden bg-black">
                <SafeImage
                  src={cover.src}
                  alt={cover.name}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-white truncate">
                  {displayTitle}
                </div>
                <div className="text-[11px] text-neutral-400 truncate">
                  {displayArtist} · #{rankIndex + 1}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {surface === 'light-shelf' && (
        <div className="rounded-md bg-[#FAFAFA] border border-neutral-200 p-4 grid grid-cols-2 sm:grid-cols-4 gap-3.5">
          {items.map(({ cover, rankIndex }) => (
            <div key={cover.id} className="space-y-1.5">
              <div className="aspect-square w-full rounded-[8px] overflow-hidden bg-neutral-200 shadow-sm border border-black/5">
                <SafeImage
                  src={cover.src}
                  alt={cover.name}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="min-w-0">
                <div className="text-[12px] font-semibold text-neutral-900 truncate">
                  {displayTitle}
                </div>
                <div className="text-[11px] text-neutral-500 truncate">
                  {displayArtist} · #{rankIndex + 1}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {surface === 'mobile-player' && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {items.slice(0, 3).map(({ cover, rankIndex }) => (
            <div
              key={cover.id}
              className="rounded-xl bg-gradient-to-b from-[#20242C] to-[#0E1014] p-4 text-white space-y-3 border border-white/10"
            >
              <div className="flex items-center justify-between text-[10px] text-white/60 font-mono">
                <span>СИНГЛ · #{rankIndex + 1}</span>
                <MoreHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
              </div>
              <div className="aspect-square w-full rounded-[6px] overflow-hidden shadow-lg bg-black">
                <SafeImage
                  src={cover.src}
                  alt={cover.name}
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-[13px] font-semibold text-white truncate">
                    {displayTitle}
                  </div>
                  <div className="text-[11px] text-white/65 truncate">
                    {displayArtist}
                  </div>
                </div>
                <Heart className="w-4 h-4 text-white/70 shrink-0" aria-hidden="true" />
              </div>
              <div className="space-y-1.5">
                <div className="h-1 w-full rounded-full bg-white/20 overflow-hidden">
                  <div className="h-full w-2/5 bg-white rounded-full" />
                </div>
                <div className="flex items-center justify-center gap-5 pt-0.5 text-white/90">
                  <SkipBack className="w-4 h-4" aria-hidden="true" />
                  <span className="w-8 h-8 rounded-full bg-white text-slate-900 inline-flex items-center justify-center">
                    <Play className="w-3.5 h-3.5 fill-current ml-0.5" aria-hidden="true" />
                  </span>
                  <SkipForward className="w-4 h-4" aria-hidden="true" />
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
