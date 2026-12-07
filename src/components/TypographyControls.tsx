import type {
  CoverFontFamily,
  CoverFontWeight,
  TextBackdropStyle,
  TypographyPlacement,
} from '../types/cover';
import { COVER_FONT_OPTIONS } from '../utils/canvasEngine';

export interface TypographyValues {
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
}

interface TypographyControlsProps {
  value: TypographyValues;
  onChange: (patch: Partial<TypographyValues>) => void;
  idPrefix: string;
}

const PLACEMENT_OPTIONS: Array<{ id: TypographyPlacement; label: string }> = [
  { id: 'none', label: 'Без текста' },
  { id: 'bottom-left', label: 'Низ слева' },
  { id: 'bottom-center', label: 'Низ центр' },
  { id: 'top-left', label: 'Верх слева' },
  { id: 'top-center', label: 'Верх центр' },
  { id: 'center', label: 'Центр' },
];

const WEIGHT_OPTIONS: CoverFontWeight[] = [500, 600, 700, 800];

const BACKDROP_OPTIONS: Array<{ id: TextBackdropStyle; label: string }> = [
  { id: 'scrim', label: 'Градиент' },
  { id: 'shadow', label: 'Тень' },
  { id: 'plate', label: 'Плашка' },
  { id: 'none', label: 'Нет' },
];

export function TypographyControls({
  value,
  onChange,
  idPrefix,
}: TypographyControlsProps) {
  const activeFont: CoverFontFamily = value.textFont ?? 'Manrope';
  const activeWeight: CoverFontWeight = value.textWeight ?? 700;
  const activeBackdrop: TextBackdropStyle = value.textBackdrop ?? 'scrim';
  const trackingEm = Number((value.textTrackingEm ?? 0).toFixed(2));
  const hasTrackingRisk = trackingEm > 0.03;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {PLACEMENT_OPTIONS.map((p) => {
          const active = value.typographyPlacement === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => onChange({ typographyPlacement: p.id })}
              className={`h-8 px-2.5 text-[12px] font-medium rounded-md border cursor-pointer transition-colors ${
                active
                  ? 'bg-[#0F1419] text-white border-[#0F1419]'
                  : 'bg-white text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
              }`}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {value.typographyPlacement !== 'none' && (
        <div className="space-y-3 pt-1">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[#0F1419] cursor-pointer">
              <input
                type="checkbox"
                checked={value.includeArtist}
                onChange={(e) => onChange({ includeArtist: e.target.checked })}
                className="accent-[#1D4ED8]"
              />
              <span>Артист</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[#0F1419] cursor-pointer">
              <input
                type="checkbox"
                checked={value.includeTitle}
                onChange={(e) => onChange({ includeTitle: e.target.checked })}
                className="accent-[#1D4ED8]"
              />
              <span>Название</span>
            </label>
            <label className="inline-flex items-center gap-1.5 text-[12px] text-[#0F1419] cursor-pointer">
              <input
                type="checkbox"
                checked={value.textUppercase}
                onChange={(e) => onChange({ textUppercase: e.target.checked })}
                className="accent-[#1D4ED8]"
              />
              <span>Прописные</span>
            </label>

            <div className="flex items-center gap-1 ml-auto">
              {(
                [
                  { id: 'auto', label: 'Авто' },
                  { id: 'light', label: 'Светлый' },
                  { id: 'dark', label: 'Тёмный' },
                ] as const
              ).map((tone) => (
                <button
                  key={tone.id}
                  type="button"
                  onClick={() => onChange({ textColor: tone.id })}
                  className={`h-7 px-2 text-[11px] font-medium rounded border cursor-pointer ${
                    value.textColor === tone.id
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-white text-[#536471] border-[#DFE3E8]'
                  }`}
                >
                  {tone.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label
                htmlFor={`${idPrefix}-font`}
                className="block text-[11px] font-medium text-[#536471] mb-1"
              >
                Шрифт (кириллица)
              </label>
              <select
                id={`${idPrefix}-font`}
                value={activeFont}
                onChange={(e) =>
                  onChange({ textFont: e.target.value as CoverFontFamily })
                }
                className="w-full h-8 px-2 text-[12px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer"
                style={{ fontFamily: `"${activeFont}", system-ui, sans-serif` }}
              >
                {COVER_FONT_OPTIONS.map((font) => (
                  <option key={font.id} value={font.id}>
                    {font.label} — {font.note}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <span className="block text-[11px] font-medium text-[#536471] mb-1">
                Начертание (вес)
              </span>
              <div className="grid grid-cols-4 gap-1">
                {WEIGHT_OPTIONS.map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => onChange({ textWeight: w })}
                    className={`h-8 text-[11px] font-mono tabular-nums rounded-md border cursor-pointer ${
                      activeWeight === w
                        ? 'bg-[#0F1419] text-white border-[#0F1419]'
                        : 'bg-white text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                    }`}
                  >
                    {w}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <span className="block text-[11px] font-medium text-[#536471] mb-1">
              Подложка и тень
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {BACKDROP_OPTIONS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onChange({ textBackdrop: b.id })}
                  className={`h-7 px-2 text-[11px] font-medium rounded border cursor-pointer ${
                    activeBackdrop === b.id
                      ? 'bg-[#0F1419] text-white border-[#0F1419]'
                      : 'bg-white text-[#536471] border-[#DFE3E8] hover:text-[#0F1419]'
                  }`}
                >
                  {b.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-[#536471]">Кегль текста</span>
                <span className="font-mono tabular-nums text-[#0F1419]">
                  {value.textScale}%
                </span>
              </div>
              <input
                type="range"
                min={70}
                max={135}
                value={value.textScale}
                onChange={(e) => onChange({ textScale: Number(e.target.value) })}
                className="w-full accent-[#1D4ED8]"
              />
            </label>

            <label className="block">
              <div className="flex justify-between text-[11px] mb-1">
                <span className="text-[#536471]">Межбуквенный интервал</span>
                <span
                  className={`font-mono tabular-nums ${
                    hasTrackingRisk ? 'text-[#B45309] font-semibold' : 'text-[#0F1419]'
                  }`}
                >
                  {trackingEm.toFixed(2)}em
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={12}
                step={1}
                value={Math.round(trackingEm * 100)}
                onChange={(e) =>
                  onChange({ textTrackingEm: Number(e.target.value) / 100 })
                }
                data-testid={`${idPrefix}-tracking-slider`}
                className="w-full accent-[#1D4ED8]"
              />
            </label>
          </div>

          {hasTrackingRisk && (
            <p
              data-testid={`${idPrefix}-tracking-warning`}
              className="text-[11px] leading-snug text-[#B45309] bg-[#B45309]/8 border border-[#B45309]/25 rounded-md px-2.5 py-2"
            >
              Внимание: разрядка {trackingEm.toFixed(2)}em (выше 0.03em) может быть
              воспринята модерацией как пробелы между буквами (например,{' '}
              <span className="font-mono">S H A M O N X E</span> вместо{' '}
              <span className="font-mono">SHAMONXE</span>).
            </p>
          )}
        </div>
      )}
    </div>
  );
}
