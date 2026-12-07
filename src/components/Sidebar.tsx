import { useState } from 'react';
import type { DragEvent } from 'react';
import { Award, ChevronDown, ChevronUp, Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { CoverAsset, FeatPrefix, ReleaseMetadata } from '../types/cover';
import {
  ALLOWED_FEAT_PREFIXES,
  buildCompliantCoverLines,
  evaluateCoverModeration,
} from '../utils/coverRules';
import { SafeImage } from './SafeImage';

interface SidebarProps {
  metadata: ReleaseMetadata;
  onChangeMetadata: (next: ReleaseMetadata) => void;
  covers: CoverAsset[];
  loading?: boolean;
  selectedCoverId: string | null;
  winnerId: string | null;
  onSelectCover: (id: string) => void;
  onDeleteCover: (id: string) => void;
  onUploadFiles: (files: FileList | File[]) => void;
  onResetDemo: () => void;
  onTriggerUpload: () => void;
}

export function Sidebar({
  metadata,
  onChangeMetadata,
  covers,
  loading = false,
  selectedCoverId,
  winnerId,
  onSelectCover,
  onDeleteCover,
  onUploadFiles,
  onResetDemo,
  onTriggerUpload,
}: SidebarProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [mobileExpanded, setMobileExpanded] = useState(false);

  const previewLines = buildCompliantCoverLines(metadata);

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onUploadFiles(e.dataTransfer.files);
    }
  };

  return (
    <aside
      aria-label="Данные релиза и медиатека обложек"
      className="w-full lg:w-[276px] lg:shrink-0 bg-[#FFFFFF] border-b lg:border-b-0 lg:border-r border-[#DFE3E8] flex flex-col"
    >
      {/* Compact mobile toggle so the artwork stage is visible above the fold */}
      <button
        type="button"
        onClick={() => setMobileExpanded((prev) => !prev)}
        aria-expanded={mobileExpanded}
        className="lg:hidden w-full px-4 py-3 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-[#F5F6F8]"
      >
        <div className="min-w-0">
          <div className="text-[13px] font-semibold text-[#0F1419] truncate">
            {previewLines.artistLine || 'Артист'} · {previewLines.titleLine || 'Релиз'}
          </div>
          <div className="text-[11px] text-[#536471] tabular-nums">
            Форма релиза и медиатека ({loading ? '…' : covers.length})
          </div>
        </div>
        {mobileExpanded ? (
          <ChevronUp className="w-4 h-4 text-[#536471] shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="w-4 h-4 text-[#536471] shrink-0" aria-hidden="true" />
        )}
      </button>

      <div className={`${mobileExpanded ? 'flex' : 'hidden'} lg:flex flex-col flex-1 border-t lg:border-t-0 border-[#DFE3E8]`}>
      {/* Release Form Metadata */}
      <section className="p-4 border-b border-[#DFE3E8]">
        <div className="flex items-baseline justify-between mb-3">
          <h2 className="text-[13px] font-semibold text-[#0F1419]">
            Данные формы релиза
          </h2>
          <span className="text-[11px] text-[#536471]">Эталон проверки</span>
        </div>

        <div className="space-y-2.5">
          <div>
            <label
              htmlFor="release-main-artists"
              className="block text-[12px] font-medium text-[#536471] mb-1"
            >
              Основные артисты
            </label>
            <input
              id="release-main-artists"
              type="text"
              value={metadata.mainArtists}
              onChange={(e) =>
                onChangeMetadata({ ...metadata, mainArtists: e.target.value })
              }
              placeholder="SHAMONXE"
              className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
            />
          </div>

          <div className="grid grid-cols-[1fr_76px] gap-2">
            <div>
              <label
                htmlFor="release-feat-artists"
                className="block text-[12px] font-medium text-[#536471] mb-1"
              >
                Приглашённый (фит)
              </label>
              <input
                id="release-feat-artists"
                type="text"
                value={metadata.featuredArtists}
                onChange={(e) =>
                  onChangeMetadata({
                    ...metadata,
                    featuredArtists: e.target.value,
                  })
                }
                placeholder="Необязательно"
                className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
              />
            </div>

            <div>
              <label
                htmlFor="release-feat-prefix"
                className="block text-[12px] font-medium text-[#536471] mb-1"
              >
                Префикс
              </label>
              <select
                id="release-feat-prefix"
                value={metadata.featPrefix}
                onChange={(e) =>
                  onChangeMetadata({
                    ...metadata,
                    featPrefix: e.target.value as FeatPrefix,
                  })
                }
                className="w-full h-9 px-2 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white cursor-pointer"
              >
                {ALLOWED_FEAT_PREFIXES.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label
              htmlFor="release-title"
              className="block text-[12px] font-medium text-[#536471] mb-1"
            >
              Название релиза
            </label>
            <input
              id="release-title"
              type="text"
              value={metadata.releaseTitle}
              onChange={(e) =>
                onChangeMetadata({ ...metadata, releaseTitle: e.target.value })
              }
              placeholder="Ночной сигнал"
              className="w-full h-9 px-2.5 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white"
            />
          </div>

          {previewLines.warnings.length > 0 ? (
            <p className="text-[11px] leading-snug text-[#B45309] pt-0.5">
              {previewLines.warnings[0]}
            </p>
          ) : (
            <p className="text-[11px] leading-snug text-[#536471] pt-0.5 truncate">
              Формат: {previewLines.artistLine || 'без артиста'}
              {previewLines.titleLine ? ` · ${previewLines.titleLine}` : ''}
            </p>
          )}
        </div>
      </section>

      {/* Cover Library */}
      <section
        className={`flex-1 flex flex-col p-4 transition-colors ${
          isDragging ? 'bg-[#1D4ED8]/6' : ''
        }`}
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-[13px] font-semibold text-[#0F1419] tabular-nums">
            Медиатека · {covers.length}
          </h2>
          <button
            type="button"
            onClick={onTriggerUpload}
            className="inline-flex items-center gap-1 text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Добавить</span>
          </button>
        </div>

        {isDragging && (
          <div className="mb-3 py-4 px-3 border border-dashed border-[#1D4ED8] rounded-md text-center text-[12px] font-medium text-[#1D4ED8]">
            Отпустите изображения (JPG, PNG, WEBP)
          </div>
        )}

        {loading ? (
          <div className="py-6 text-[12px] text-[#536471]">
            Загрузка обложек…
          </div>
        ) : covers.length === 0 ? (
          <div className="py-8 px-3 text-center border border-dashed border-[#DFE3E8] rounded-md space-y-3">
            <p className="text-[13px] text-[#536471]">
              Медиатека пуста. Загрузите файлы или верните стартовые обложки.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={onTriggerUpload}
                className="h-9 px-3 bg-[#0F1419] text-white text-[12px] font-medium rounded-md hover:bg-[#1F2937] cursor-pointer"
              >
                Загрузить картинки
              </button>
              <button
                type="button"
                onClick={onResetDemo}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3 text-[#0F1419] border border-[#DFE3E8] text-[12px] font-medium rounded-md hover:bg-[#F5F6F8] cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Вернуть примеры</span>
              </button>
            </div>
          </div>
        ) : (
          <ul
            data-testid="cover-library-list"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-1.5"
          >
            {covers.map((cover) => {
              const isSelected = cover.id === selectedCoverId;
              const isWinner = cover.id === winnerId;
              const report = evaluateCoverModeration(cover, metadata);
              const statusLabel =
                report.overall === 'pass'
                  ? 'Ок'
                  : report.failCount > 0
                  ? `${report.failCount} ошиб.`
                  : `${report.warnCount} замеч.`;
              const statusColor =
                report.overall === 'pass'
                  ? 'text-[#15803D]'
                  : report.failCount > 0
                  ? 'text-[#DC2626]'
                  : 'text-[#B45309]';

              const dimText = cover.metrics
                ? `${cover.metrics.width}×${cover.metrics.height}`
                : '…';

              return (
                <li
                  key={cover.id}
                  className={`group flex items-center gap-2.5 p-1.5 rounded-md border ${
                    isSelected
                      ? 'bg-[#F5F6F8] border-[#0F1419]'
                      : 'border-transparent hover:bg-[#F5F6F8]/80'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectCover(cover.id)}
                    aria-label={`Выбрать обложку ${cover.name}`}
                    className="flex items-center gap-2.5 flex-1 min-w-0 text-left cursor-pointer"
                  >
                    <div className="relative w-11 h-11 rounded-[4px] overflow-hidden shrink-0 bg-[#14171C]">
                      <SafeImage
                        src={cover.src}
                        alt={cover.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1">
                        <span className="text-[13px] font-medium text-[#0F1419] truncate">
                          {cover.name}
                        </span>
                        {isWinner && (
                          <Award
                            className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0"
                            aria-label="Выбрана финальной"
                          />
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 text-[11px] text-[#536471] font-mono tabular-nums truncate">
                        <span>{dimText}</span>
                        <span aria-hidden="true">·</span>
                        <span className={`font-sans font-medium ${statusColor}`}>
                          {statusLabel}
                        </span>
                      </div>
                    </div>
                  </button>

                  {confirmDeleteId === cover.id ? (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteCover(cover.id);
                          setConfirmDeleteId(null);
                        }}
                        aria-label={`Подтвердить удаление ${cover.name}`}
                        className="px-1.5 py-1 text-[11px] font-medium text-[#DC2626] hover:bg-[#DC2626]/10 rounded cursor-pointer"
                      >
                        Удал.
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        aria-label="Отменить удаление"
                        className="px-1 py-1 text-[11px] text-[#536471] hover:text-[#0F1419] cursor-pointer"
                      >
                        Нет
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(cover.id)}
                      aria-label={`Удалить обложку ${cover.name}`}
                      className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1.5 text-[#536471] hover:text-[#DC2626] rounded cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        <p className="mt-auto pt-4 text-[11px] leading-relaxed text-[#536471]">
          Перетащите JPG, PNG или WEBP сюда. Всё хранится локально в браузере.
        </p>
      </section>
      </div>
    </aside>
  );
}
