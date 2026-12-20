import { useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Info, Loader2, Sparkles } from 'lucide-react';
import type { ConditionCode, Finish, IdentifiedCard, LanguageCode, VariantOption } from '@/types';
import { CONDITIONS, LANGUAGES, languageLabel } from '@/data/languages';
import { cardNumberLabel, formatEur } from '@/lib/format';
import { variantLabel } from '@/lib/variants';
import { rarityDisplay } from '@/lib/rarity';
import CardImage from '@/components/CardImage';

interface OptionsPageProps {
  card: IdentifiedCard;
  variant: VariantOption | null;
  condition: ConditionCode | null;
  finishHint: { finish: Finish; note: string } | null;
  onVariant: (variant: VariantOption) => void;
  onCondition: (condition: ConditionCode) => void;
  onContinue: (variant: VariantOption, condition: ConditionCode) => void;
  onBack: () => void;
  onLanguageChange: (language: LanguageCode) => Promise<void>;
}

const HINT_FINISH_LABEL: Record<Finish, string> = {
  normal: 'Normal',
  holo: 'Holo',
  reverse: 'Reverse Holo',
  other: 'Special',
};

export default function OptionsPage({
  card,
  variant,
  condition,
  finishHint,
  onVariant,
  onCondition,
  onContinue,
  onBack,
  onLanguageChange,
}: OptionsPageProps) {
  const [langBusy, setLangBusy] = useState(false);
  const [langError, setLangError] = useState<string | null>(null);

  const handleLanguage = async (next: LanguageCode) => {
    if (next === card.language) return;
    setLangBusy(true);
    setLangError(null);
    try {
      await onLanguageChange(next);
    } catch (error) {
      setLangError(error instanceof Error ? error.message : 'The language could not be changed.');
    } finally {
      setLangBusy(false);
    }
  };

  const hintFinish = finishHint?.finish ?? null;
  // Only show a photo hint when this card actually has that finish as an option.
  const showHint =
    Boolean(finishHint) &&
    card.variants.length > 1 &&
    card.variants.some((option) => option.finish === hintFinish);
  const hintMatchesSelection = Boolean(variant && hintFinish && variant.finish === hintFinish);
  const canContinue = Boolean(variant && condition);

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6">
        <p className="eyebrow">Finish &amp; condition</p>
        <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">Choose the printing</h1>
        <p className="mt-2 max-w-2xl text-sm text-ink-300">
          Finish and condition change the price. PokeScan never grades condition from a photo.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[330px_minmax(0,1fr)]">
        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          <div className="panel p-5">
            <div className="mx-auto w-44 sm:w-48">
              <CardImage imageBase={card.imageBase} alt={card.name} size="high" eager />
            </div>
            <h2 className="mt-4 text-center text-xl font-bold tracking-tight text-white">{card.name}</h2>
            <p className="mt-1 text-center text-sm text-ink-300">
              {card.setName} · {cardNumberLabel(card.localId, card.setOfficial, card.setTotal)}
            </p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              <span className="chip">{languageLabel(card.language)}</span>
              <span className="chip">{rarityDisplay(card)}</span>
            </div>

            <div className="mt-5 border-t border-ink-700/70 pt-4">
              <label htmlFor="card-language" className="label">
                Card language
              </label>
              <div className="relative">
                <select
                  id="card-language"
                  className="field appearance-none pr-9"
                  value={card.language}
                  disabled={langBusy}
                  onChange={(event) => void handleLanguage(event.target.value as LanguageCode)}
                  data-testid="card-language"
                >
                  {LANGUAGES.map((language) => (
                    <option key={language.code} value={language.code}>
                      {language.label}
                    </option>
                  ))}
                </select>
                {langBusy && (
                  <Loader2 size={16} className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-accent-400" />
                )}
              </div>
              {langError && (
                <p role="alert" className="mt-2 text-xs leading-relaxed text-amber-200">
                  {langError}
                </p>
              )}
              {card.language === 'sv' && (
                <p className="mt-2 text-xs leading-relaxed text-ink-400">
                  The free TCGdex catalogue has no Swedish cards. Swedish uses English catalogue metadata. Cardmarket
                  guide prices have no language filter.
                </p>
              )}
              {card.language !== 'sv' && (
                <p className="mt-2 text-xs leading-relaxed text-ink-400">
                  The card name and set follow this language. Open the Cardmarket link by the card name if the local
                  name differs.
                </p>
              )}
            </div>

            <button type="button" className="btn-ghost mt-3 w-full" onClick={onBack}>
              <ArrowLeft size={15} />
              Wrong card? Identify again
            </button>
          </div>
        </aside>

        <div className="min-w-0 space-y-5">
          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">Finish / variant</h2>
                <p className="mt-1 text-sm text-ink-400">Only printings listed for this card are shown.</p>
              </div>
              <span className="text-xs text-ink-400">{card.variants.length} {card.variants.length === 1 ? 'option' : 'options'}</span>
            </div>

            {showHint && finishHint && (
              <div className="mt-4 flex items-start gap-2.5 rounded-xl border border-accent-500/20 bg-accent-500/[0.06] px-4 py-3 text-sm">
                <Sparkles size={16} className="mt-0.5 shrink-0 text-accent-400" />
                <p className="leading-relaxed text-ink-200">
                  <span className="font-semibold text-accent-300">
                    Photo hint: {HINT_FINISH_LABEL[finishHint.finish]}
                    {hintMatchesSelection ? ' (matches your choice)' : ''}.
                  </span>{' '}
                  {finishHint.note}
                </p>
              </div>
            )}

            <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
              {card.variants.map((option) => {
                const active = variant?.id === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onVariant(option)}
                    data-testid={`variant-${option.finish}`}
                    className={`relative flex items-start gap-3 rounded-xl border p-4 text-left transition-colors ${
                      active
                        ? 'border-accent-500/70 bg-accent-500/[0.08] ring-1 ring-accent-500/20'
                        : 'border-ink-700 bg-ink-900/50 hover:border-ink-500 hover:bg-ink-800/70'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                        active ? 'border-accent-400 bg-accent-400 text-ink-950' : 'border-ink-500'
                      }`}
                    >
                      {active && <Check size={13} strokeWidth={3} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-white">{option.finishLabel}</span>
                        {showHint && hintFinish === option.finish && (
                          <span className="rounded-full border border-accent-500/25 bg-accent-500/10 px-2 py-0.5 text-[10px] font-semibold text-accent-300">
                            Photo hint
                          </span>
                        )}
                      </span>
                      {option.detail && option.detail !== 'Standard' && (
                        <span className="mt-0.5 block text-xs leading-relaxed text-ink-300">{option.detail}</span>
                      )}
                      <span className="mt-2 block text-xs">
                        {option.guideTrend != null || option.guideLow != null ? (
                          <span className="text-ink-300">
                            Cardmarket Trend{' '}
                            <span className="num font-semibold text-ink-100">
                              {formatEur(option.guideTrend ?? option.guideLow ?? 0)}
                            </span>{' '}
                            · Price Guide, not exact
                          </span>
                        ) : option.cardmarketGuide?.mappingStatus === 'verified' ? (
                          <span className="text-amber-300/90">Cardmarket Trend missing or zero</span>
                        ) : (
                          <span className="text-amber-300/90">No verified Cardmarket price</span>
                        )}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>

            <p className="mt-4 flex items-start gap-2 text-xs leading-relaxed text-ink-400">
              <Info size={14} className="mt-0.5 shrink-0" />
              Normal, Holo and Reverse Holo are different printings. Cardmarket Price Guide values are not separated
              by condition or language, and they are not Lowest Listings.
            </p>
          </section>

          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">Condition</h2>
                <p className="mt-1 text-sm text-ink-400">Choose the condition yourself. There is no automatic grading.</p>
              </div>
              {condition && (
                <span className="chip border-accent-500/25 bg-accent-500/10 text-accent-300">
                  {CONDITIONS.find((item) => item.code === condition)?.label} ({condition})
                </span>
              )}
            </div>

            <div className="mt-4 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
              {CONDITIONS.map((item) => {
                const active = condition === item.code;
                return (
                  <button
                    key={item.code}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onCondition(item.code)}
                    data-testid={`condition-${item.code}`}
                    className={`flex items-start gap-3 rounded-xl border p-4 text-left transition-colors ${
                      active
                        ? 'border-accent-500/70 bg-accent-500/[0.08] ring-1 ring-accent-500/20'
                        : 'border-ink-700 bg-ink-900/50 hover:border-ink-500 hover:bg-ink-800/70'
                    }`}
                  >
                    <span
                      className={`num flex h-8 w-9 shrink-0 items-center justify-center rounded-lg border text-xs font-bold ${
                        active
                          ? 'border-accent-400 bg-accent-400 text-ink-950'
                          : 'border-ink-600 bg-ink-800 text-ink-200'
                      }`}
                    >
                      {item.code}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-white">{item.label}</span>
                      <span className="mt-1 block text-xs leading-relaxed text-ink-400">{item.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <div className="panel flex flex-col items-stretch justify-between gap-4 p-5 sm:flex-row sm:items-center sm:p-6">
            <div className="text-sm">
              {canContinue && variant && condition ? (
                <p className="text-ink-200">
                  <span className="font-semibold text-white">{variantLabel(variant)}</span> ·{' '}
                  {CONDITIONS.find((item) => item.code === condition)?.label} ({condition})
                </p>
              ) : (
                <p className="text-ink-400">
                  {!variant && !condition
                    ? 'Select a finish and a condition to continue.'
                    : !variant
                      ? 'Select a finish to continue.'
                      : 'Select a condition to continue.'}
                </p>
              )}
              <p className="mt-1 text-xs text-ink-400">Next: Cardmarket reference and your buying price.</p>
            </div>
            <button
              type="button"
              className="btn-primary min-h-[48px] shrink-0 px-6"
              disabled={!canContinue}
              onClick={() => {
                if (variant && condition) onContinue(variant, condition);
              }}
              data-testid="options-continue"
            >
              See the price
              <ArrowRight size={17} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
