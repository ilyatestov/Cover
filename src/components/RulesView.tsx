import { useState } from 'react';
import { Check, Copy, Wand2 } from 'lucide-react';
import type { DistributorProfileId, ReleaseMetadata } from '../types/cover';
import {
  DISTRIBUTOR_PROFILES,
  getDistributorProfile,
} from '../../shared/rulesProfiles';
import { RULEBOOK_SECTIONS } from '../data/seedCovers';
import {
  detectSpacedTokenMismatch,
  findForbiddenSymbols,
  sanitizeCoverText,
  splitArtistList,
} from '../utils/coverRules';

interface RulesViewProps {
  metadata: ReleaseMetadata;
  onChangeMetadata?: (next: ReleaseMetadata) => void;
}

export function RulesView({ metadata, onChangeMetadata }: RulesViewProps) {
  const activeProfile = getDistributorProfile(metadata.profileId);
  const [draft, setDraft] = useState(
    'S H A M O N X E x KIRA - «Ночной сигнал» (new single)'
  );
  const [copied, setCopied] = useState(false);

  const mainList = splitArtistList(metadata.mainArtists);
  const featList = splitArtistList(metadata.featuredArtists);
  const allowedNames = [...mainList, ...featList, metadata.releaseTitle].filter(Boolean);

  const spacedIssue = allowedNames
    .map((token) => detectSpacedTokenMismatch(draft, token))
    .find(Boolean);
  const badSymbols = findForbiddenSymbols(draft, allowedNames);
  const result = sanitizeCoverText(draft, metadata);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(result.sanitized);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted iframe
    }
  };

  return (
    <div className="max-w-[1040px] mx-auto space-y-10">
      <div className="space-y-2">
        <h1 className="text-[28px] sm:text-[32px] font-bold tracking-[-0.03em] text-[#0F1419]">
          Правила и нормализатор текста
        </h1>
        <p className="text-[15px] text-[#536471] max-w-2xl leading-relaxed">
          Полный свод требований дистрибуции к обложкам. Пороги загружаются из
          конфига профилей и автоматически применяются во всех вкладках.
        </p>
      </div>

      {/* Active distributor profile switcher & threshold readout */}
      <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-semibold text-[#0F1419]">
              Профиль дистрибьютора · {activeProfile.name}
            </h2>
            <p className="text-[13px] text-[#536471] mt-0.5">
              {activeProfile.description}
            </p>
          </div>
          {onChangeMetadata && (
            <select
              aria-label="Выбрать профиль правил дистрибьютора"
              value={activeProfile.id}
              onChange={(e) =>
                onChangeMetadata({
                  ...metadata,
                  profileId: e.target.value as DistributorProfileId,
                })
              }
              className="h-9 px-3 text-[13px] text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md cursor-pointer shrink-0"
            >
              {DISTRIBUTOR_PROFILES.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[#DFE3E8] text-[12px]">
          <div>
            <span className="text-[#536471] block">Мин. размер</span>
            <span className="font-mono font-semibold tabular-nums text-[#0F1419]">
              {activeProfile.technical.minSize}×{activeProfile.technical.minSize} px
            </span>
          </div>
          <div>
            <span className="text-[#536471] block">Альфа-канал</span>
            <span className="font-medium text-[#0F1419]">
              {activeProfile.technical.forbidAlpha ? 'Запрещён (RGB)' : 'Допустим'}
            </span>
          </div>
          <div>
            <span className="text-[#536471] block">Порог рамки / резкости</span>
            <span className="font-mono font-semibold tabular-nums text-[#0F1419]">
              {activeProfile.quality.borderScoreFail} / {activeProfile.quality.sharpnessScoreFail}
            </span>
          </div>
          <div>
            <span className="text-[#536471] block">QR / Разрядка</span>
            <span className="font-medium text-[#0F1419]">
              {activeProfile.quality.checkQrCodes ? 'jsQR' : 'Выкл.'} ·{' '}
              {activeProfile.text.strictLetterSpacingZero ? '0 px' : 'Свободно'}
            </span>
          </div>
        </div>
      </section>

      {/* Real moderator rejection breakdown */}
      <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-6">
        <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2 pb-4 border-b border-[#DFE3E8]">
          <h2 className="text-[16px] font-semibold text-[#0F1419]">
            Разбор реального комментария модератора
          </h2>
          <span className="text-[12px] font-medium text-[#DC2626]">
            Типичная причина отказа
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 py-5">
          <div>
            <div className="text-[12px] text-[#536471] mb-1">
              Было на обложке (отклонено)
            </div>
            <div className="font-mono text-[20px] font-semibold text-[#DC2626] tracking-normal">
              S H A M O N X E
            </div>
            <p className="text-[13px] text-[#536471] mt-1.5 leading-relaxed">
              Визуальная разрядка через пробелы считывается как другое написание,
              отличное от карточки релиза.
            </p>
          </div>
          <div>
            <div className="text-[12px] text-[#536471] mb-1">
              В данных формы (правильно)
            </div>
            <div className="font-mono text-[20px] font-semibold text-[#15803D]">
              SHAMONXE
            </div>
            <p className="text-[13px] text-[#536471] mt-1.5 leading-relaxed">
              Слитное написание. Буква <span className="font-mono text-[#0F1419]">X</span>{' '}
              внутри собственного имени артиста разрешена — запрещена только{' '}
              <span className="font-mono text-[#0F1419]">X</span> как разделитель
              (например, «Артист X Артист»).
            </p>
          </div>
        </div>
      </section>

      {/* Interactive Text Normalizer */}
      <section className="bg-[#FFFFFF] border border-[#DFE3E8] rounded-lg p-6 space-y-4">
        <div>
          <h2 className="text-[16px] font-semibold text-[#0F1419]">
            Интерактивный нормализатор текста обложки
          </h2>
          <p className="text-[13px] text-[#536471] mt-1">
            Вставьте черновик надписи — инструмент уберёт разрядку пробелами,
            запрещённые символы (<span className="font-mono">&amp;, «», -, X, ()</span>),
            служебные пометки и приведёт префикс фита к стандарту.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="space-y-2">
            <label
              htmlFor="rules-draft-input"
              className="block text-[12px] font-medium text-[#536471]"
            >
              Черновик текста на обложке
            </label>
            <textarea
              id="rules-draft-input"
              rows={3}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              className="w-full p-3 text-[14px] font-mono text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md focus:bg-white resize-none"
            />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
              {spacedIssue && (
                <span className="text-[#DC2626]">
                  Разрядка: {spacedIssue.onCover} → {spacedIssue.inForm}
                </span>
              )}
              {badSymbols.length > 0 && (
                <span className="text-[#DC2626]">
                  Запрещённые символы: {badSymbols.join(' ')}
                </span>
              )}
              {!spacedIssue && badSymbols.length === 0 && draft.trim() && (
                <span className="text-[#15803D]">
                  Критичных нарушений символов не найдено
                </span>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-medium text-[#536471]">
                Безопасный вариант для обложки
              </span>
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setDraft(result.sanitized)}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer whitespace-nowrap"
                >
                  <Wand2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Применить</span>
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-[#0F1419] hover:opacity-70 cursor-pointer whitespace-nowrap"
                >
                  {copied ? (
                    <Check className="w-3.5 h-3.5 text-[#15803D]" aria-hidden="true" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{copied ? 'Скопировано' : 'Копировать'}</span>
                </button>
              </div>
            </div>
            <pre
              data-testid="sanitized-output"
              className="w-full min-h-[86px] p-3 text-[14px] font-mono text-[#0F1419] bg-[#F5F6F8] border border-[#DFE3E8] rounded-md whitespace-pre-wrap"
            >
              {result.sanitized || '—'}
            </pre>
            {result.changes.length > 0 && (
              <p className="text-[12px] text-[#536471] leading-snug">
                Изменения: {result.changes.join(' · ')}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* Complete 6-section editorial rulebook */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-x-10 gap-y-8 pt-2">
        {RULEBOOK_SECTIONS.map((section) => (
          <section
            key={section.id}
            className="pt-5 border-t border-[#DFE3E8] space-y-3"
          >
            <div>
              <h3 className="text-[17px] font-semibold text-[#0F1419]">
                {section.number}. {section.title}
              </h3>
              <p className="text-[13px] text-[#536471] mt-0.5">{section.subtitle}</p>
            </div>
            <dl className="space-y-2.5">
              {section.items.map((item) => (
                <div key={item.label}>
                  <dt className="text-[13px] font-semibold text-[#0F1419]">
                    {item.label}
                  </dt>
                  <dd className="text-[13px] text-[#536471] leading-relaxed">
                    {item.detail}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
    </div>
  );
}
