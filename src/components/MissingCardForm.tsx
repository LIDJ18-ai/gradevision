import { useState } from 'react';
import { Plus, Save } from 'lucide-react';
import type { Finish, LanguageCode } from '@/types';
import { LANGUAGES } from '@/data/languages';
import { RARITY_CHOICES } from '@/lib/cardAttributes';
import {
  saveVerifiedMissingCard,
  type CustomCatalogueRecord,
} from '@/lib/customCatalogue';

const SEARCHABLE_LANGUAGES = LANGUAGES.filter((language) => language.tcgdex != null);

type FinishChoice = '' | Finish;

/**
 * Add a user-verified card that is absent from the free TCGdex catalogue.
 * The record is saved once by a deterministic key; repeating the same details
 * updates the existing record instead of creating a duplicate.
 */
export default function MissingCardForm({
  defaultLanguage,
  defaultName,
  defaultNumber,
  onSaved,
}: {
  defaultLanguage: LanguageCode;
  defaultName?: string;
  defaultNumber?: string;
  onSaved: (record: CustomCatalogueRecord) => Promise<void> | void;
}) {
  const [name, setName] = useState(defaultName ?? '');
  const [setNameText, setSetNameText] = useState('');
  const [setCode, setSetCode] = useState('');
  const [number, setNumber] = useState(defaultNumber ?? '');
  const [setTotal, setSetTotal] = useState('');
  const [setOfficial, setSetOfficial] = useState('');
  const [language, setLanguage] = useState<LanguageCode>(defaultLanguage);
  const [rarity, setRarity] = useState('Not selected');
  const [finish, setFinish] = useState<FinishChoice>('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const submit = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const saved = await saveVerifiedMissingCard({
        name,
        setName: setNameText,
        setCode,
        localId: number,
        setOfficial: setOfficial || null,
        setTotal: setTotal || null,
        language,
        rarity: rarity === 'Not selected' ? null : rarity,
        finish: finish || null,
        note,
      });
      setMessage(
        saved.duplicate
          ? 'This missing card already exists. The saved record was reused, so no duplicate was created.'
          : 'Missing card saved and chosen for this photo. No price is invented.'
      );
      await onSaved(saved.record);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'The missing card could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="mt-2 border-t border-ink-800 pt-2" data-testid="photo-missing-card-form">
      <summary className="flex min-h-[44px] cursor-pointer items-center gap-1.5 text-xs font-semibold text-ink-300">
        <Plus size={13} /> Card missing from the catalogue? Add it once
      </summary>
      <p className="mt-1 text-[10px] leading-relaxed text-ink-500">
        Use only the details printed on the card. PokeScan saves this as a user-verified record. It never invents
        artwork, a Cardmarket product link or a price.
      </p>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Card name
          <input
            className="field mt-1 h-11 w-full text-xs"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Charizard"
            data-testid="missing-card-name"
          />
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Set name
          <input
            className="field mt-1 h-11 w-full text-xs"
            value={setNameText}
            onChange={(event) => setSetNameText(event.target.value)}
            placeholder="30th Classic Collection"
            data-testid="missing-card-set-name"
          />
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Collector number
          <input
            className="field mt-1 h-11 w-full text-xs"
            value={number}
            onChange={(event) => setNumber(event.target.value)}
            placeholder="4"
            data-testid="missing-card-number"
          />
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Printed set total
          <input
            className="field mt-1 h-11 w-full text-xs"
            inputMode="numeric"
            value={setTotal}
            onChange={(event) => setSetTotal(event.target.value)}
            placeholder="30"
            data-testid="missing-card-set-total"
          />
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Set code (optional)
          <input
            className="field mt-1 h-11 w-full text-xs"
            value={setCode}
            onChange={(event) => setSetCode(event.target.value)}
            placeholder="30CBS"
            data-testid="missing-card-set-code"
          />
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Official card count (optional)
          <input
            className="field mt-1 h-11 w-full text-xs"
            inputMode="numeric"
            value={setOfficial}
            onChange={(event) => setSetOfficial(event.target.value)}
            placeholder="30"
            data-testid="missing-card-set-official"
          />
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Language
          <select
            className="field mt-1 h-11 w-full text-xs"
            value={language}
            onChange={(event) => setLanguage(event.target.value as LanguageCode)}
            data-testid="missing-card-language"
          >
            {SEARCHABLE_LANGUAGES.map((item) => (
              <option key={item.code} value={item.code}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Rarity
          <select
            className="field mt-1 h-11 w-full text-xs"
            value={rarity}
            onChange={(event) => setRarity(event.target.value)}
            data-testid="missing-card-rarity"
          >
            <option value="Not selected">Not selected</option>
            {RARITY_CHOICES.map((item) => (
              <option key={item.code} value={item.label}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400">
          Finish / Variant
          <select
            className="field mt-1 h-11 w-full text-xs"
            value={finish}
            onChange={(event) => setFinish(event.target.value as FinishChoice)}
            data-testid="missing-card-finish"
          >
            <option value="">Not selected</option>
            <option value="normal">Non-Holo / Normal</option>
            <option value="holo">Holo</option>
            <option value="reverse">Reverse Holo</option>
            <option value="other">Other special finish</option>
          </select>
        </label>
        <label className="block text-[10px] font-semibold uppercase tracking-wide text-ink-400 sm:col-span-2">
          Verification note (optional)
          <input
            className="field mt-1 h-11 w-full text-xs"
            value={note}
            onChange={(event) => setNote(event.target.value)}
            placeholder="Checked against the printed card / official checklist"
            data-testid="missing-card-note"
          />
        </label>
      </div>
      {error && (
        <p className="mt-1.5 text-xs text-rose-300" role="alert" data-testid="missing-card-error">
          {error}
        </p>
      )}
      {message && (
        <p className="mt-1.5 text-xs text-accent-200" role="status" data-testid="missing-card-message">
          {message}
        </p>
      )}
      <button
        type="button"
        className="btn-primary mt-2 min-h-[44px] px-3 text-xs"
        onClick={() => void submit()}
        disabled={busy}
        data-testid="missing-card-save"
      >
        {busy ? <Save size={14} className="animate-pulse" /> : <Save size={14} />}
        {busy ? 'Saving…' : 'Save missing card and use it'}
      </button>
    </details>
  );
}
