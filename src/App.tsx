import { useCallback, useEffect, useState } from 'react';
import Header, { type AppView } from '@/components/Header';
import Stepper, { type WizardStage } from '@/components/Stepper';
import ScanPage from '@/pages/ScanPage';
import IdentifyPage from '@/pages/IdentifyPage';
import OptionsPage from '@/pages/OptionsPage';
import ResultPage from '@/pages/ResultPage';
import HistoryPage from '@/pages/HistoryPage';
import LimitsPage from '@/pages/LimitsPage';
import BuyingListPage from '@/pages/BuyingListPage';
import BulkScanPage from '@/pages/BulkScanPage';
import type {
  ConditionCode,
  IdentifiedCard,
  IdentifyResult,
  LanguageCode,
  ManualReference,
  PhotoInput,
  ScanPreferences,
  VariantOption,
} from '@/types';
import { changeCardLanguage } from '@/lib/cardCorrection';
import { enrichCardWithCardmarket } from '@/lib/cardmarketEnrich';
import { initializeCardmarket, refreshCardmarketPrices } from '@/lib/cardmarketData';
import { openCameraStream, stopCameraStream } from '@/lib/camera';
import { loadExchangeRate, type ExchangeRateResult } from '@/lib/currency';
import { parsePercentageInput } from '@/lib/calculator';
import {
  loadLanguagePreference,
  loadPreferences,
  saveLanguagePreference,
  savePreferences,
  shouldSkipOptions,
} from '@/lib/preferences';

type Stage = WizardStage;

function viewFromHash(): AppView {
  const hash = window.location.hash.replace(/^#\/?/, '');
  return hash === 'bulk-scan' || hash === 'buying-list' || hash === 'history' || hash === 'limits' ? hash : 'scan';
}

function makeRecordId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `scan-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export default function App() {
  const [view, setView] = useState<AppView>(() => viewFromHash());
  const [stage, setStage] = useState<Stage>('capture');

  const [photo, setPhoto] = useState<PhotoInput | null>(null);
  const [analysis, setAnalysis] = useState<IdentifyResult | null>(null);
  const [card, setCard] = useState<IdentifiedCard | null>(null);
  const [variant, setVariant] = useState<VariantOption | null>(null);
  const [condition, setCondition] = useState<ConditionCode | null>(() => loadPreferences().condition);
  const [manualRef, setManualRef] = useState<ManualReference | null>(null);
  const [percentageInput, setPercentageInput] = useState(() => loadPreferences().percentageInput);
  const [scanLanguage, setScanLanguage] = useState<LanguageCode>(() => loadLanguagePreference());
  const [recordId, setRecordId] = useState('');
  const [recordCreatedAt, setRecordCreatedAt] = useState('');
  const [autoOpenCamera, setAutoOpenCamera] = useState(false);

  const [fx, setFx] = useState<ExchangeRateResult>({ rate: null, stale: false, error: null });
  const [fxLoading, setFxLoading] = useState(true);

  useEffect(() => {
    const onHashChange = () => setView(viewFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // The camera stays ready during one scan flow, and stops when the user leaves it.
  useEffect(() => {
    if (view !== 'scan') stopCameraStream();
  }, [view]);

  // Check the Cardmarket mirror when PokeScan opens. Fresh cache skips the network.
  useEffect(() => {
    void initializeCardmarket();
  }, []);

  useEffect(() => {
    let active = true;
    loadExchangeRate()
      .then((result) => {
        if (active) setFx(result);
      })
      .finally(() => {
        if (active) setFxLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const scrollTop = () => window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });

  const setHash = (next: AppView) => {
    const target = `#/${next}`;
    if (window.location.hash !== target) window.location.hash = target;
  };

  const navigateView = (next: AppView) => {
    if (next !== 'scan') stopCameraStream();
    setView(next);
    setHash(next);
    scrollTop();
  };

  const updatePreferences = (partial: Partial<ScanPreferences>) => {
    savePreferences({ ...loadPreferences(), ...partial });
  };

  const clearScan = useCallback(() => {
    const saved = loadPreferences();
    setPhoto(null);
    setAnalysis(null);
    setCard(null);
    setVariant(null);
    // Keep the preferred condition and percentage for the next card.
    setCondition(saved.condition);
    setManualRef(null);
    setPercentageInput(saved.percentageInput);
    setRecordId('');
    setRecordCreatedAt('');
    setStage('capture');
    setView('scan');
    setHash('scan');
    window.scrollTo({ top: 0 });
  }, []);

  const resetScan = useCallback(() => {
    setAutoOpenCamera(false);
    stopCameraStream();
    clearScan();
  }, [clearScan]);

  // Start the next card straight away: keep preferences, reuse or open the camera
  // inside this click so mobile browsers treat it as a user gesture.
  const scanNext = useCallback(() => {
    void openCameraStream().catch(() => {
      // The scanner shows a clear error with the upload fallback.
    });
    setAutoOpenCamera(true);
    clearScan();
  }, [clearScan]);

  const handleNavigate = (next: AppView) => {
    if (next === 'scan') {
      if (view === 'scan' && stage !== 'capture') {
        resetScan();
      } else {
        navigateView('scan');
      }
      return;
    }
    navigateView(next);
  };

  const handlePhoto = (nextPhoto: PhotoInput) => {
    const saved = loadPreferences();
    setPhoto(nextPhoto);
    setAnalysis(null);
    setCard(null);
    setVariant(null);
    setCondition(saved.condition);
    setManualRef(null);
    setRecordId('');
    setRecordCreatedAt('');
    setPercentageInput(saved.percentageInput);
    setStage('identify');
    setView('scan');
    setHash('scan');
    scrollTop();
  };

  const handleAnalysis = useCallback((result: IdentifyResult) => {
    setAnalysis(result);
  }, []);

  const handleScanLanguageChange = (nextLanguage: LanguageCode) => {
    setScanLanguage(nextLanguage);
    saveLanguagePreference(nextLanguage);
    // Re-run the catalogue search in the newly selected language.
    if (stage === 'identify') setAnalysis(null);
  };

  const handleConfirm = (confirmed: IdentifiedCard) => {
    const saved = loadPreferences();
    const nextVariant = confirmed.variants.length === 1 ? confirmed.variants[0] : null;
    setCard(confirmed);
    setVariant(nextVariant);
    setCondition(saved.condition);
    setManualRef(null);

    // If the card has only one printing and a preferred condition is saved,
    // the user already confirmed the card. Skip the extra options screen.
    if (nextVariant && shouldSkipOptions(confirmed, saved)) {
      if (!recordId) {
        setRecordId(makeRecordId());
        setRecordCreatedAt(new Date().toISOString());
      }
      setPercentageInput(saved.percentageInput);
      setStage('result');
    } else {
      setStage('options');
    }
    scrollTop();
  };

  const handleOptionsContinue = (nextVariant: VariantOption, nextCondition: ConditionCode) => {
    const saved = loadPreferences();
    setVariant(nextVariant);
    setCondition(nextCondition);
    setManualRef(null);
    if (!recordId) {
      setRecordId(makeRecordId());
      setRecordCreatedAt(new Date().toISOString());
    }
    setPercentageInput(saved.percentageInput);
    setStage('result');
    scrollTop();
  };

  const handleConditionChange = (nextCondition: ConditionCode) => {
    setCondition(nextCondition);
    updatePreferences({ condition: nextCondition });
  };

  const handlePercentageChange = (value: string) => {
    setPercentageInput(value);
    if (parsePercentageInput(value) != null) {
      updatePreferences({ percentageInput: value.trim() });
    }
  };

  const handleLanguageChange = async (nextLanguage: LanguageCode) => {
    if (!card || nextLanguage === card.language) return;
    const changed = await changeCardLanguage(card, nextLanguage);
    const updated = await enrichCardWithCardmarket(changed);
    setCard(updated);
    setVariant((previous) => {
      const same = previous ? updated.variants.find((option) => option.id === previous.id) : null;
      if (same) return same;
      return updated.variants.length === 1 ? updated.variants[0] : null;
    });
    setManualRef(null);
  };

  const handleRefreshPrices = useCallback(async () => {
    await refreshCardmarketPrices();
    if (!card) return;
    const updated = await enrichCardWithCardmarket(card);
    setCard(updated);
    setVariant((previous) => {
      if (!previous) return updated.variants.length === 1 ? updated.variants[0] : null;
      return updated.variants.find((option) => option.id === previous.id) ?? previous;
    });
  }, [card]);

  const handleEditOptions = () => {
    setManualRef(null);
    setStage('options');
    scrollTop();
  };

  const handleEditCard = () => {
    setStage('identify');
    scrollTop();
  };

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip">
      <Header view={view} onNavigate={handleNavigate} />

      <main className="flex-1">
        {view === 'scan' && (
          <>
            {stage !== 'capture' && <Stepper current={stage} />}

            {stage === 'capture' && (
              <ScanPage
                onPhoto={handlePhoto}
                autoStartCamera={autoOpenCamera}
                onAutoStartHandled={() => setAutoOpenCamera(false)}
                keepCameraAlive
              />
            )}

            {stage === 'identify' && photo && (
              <IdentifyPage
                photo={photo}
                cached={analysis}
                onAnalysis={handleAnalysis}
                onConfirm={handleConfirm}
                onRetake={resetScan}
                language={scanLanguage}
                onLanguageChange={handleScanLanguageChange}
              />
            )}

            {stage === 'options' && card && (
              <OptionsPage
                card={card}
                variant={variant}
                condition={condition}
                finishHint={analysis?.finishHint ?? null}
                onVariant={setVariant}
                onCondition={handleConditionChange}
                onContinue={handleOptionsContinue}
                onBack={handleEditCard}
                onLanguageChange={handleLanguageChange}
              />
            )}

            {stage === 'result' && card && variant && condition && photo && (
              <ResultPage
                recordId={recordId}
                createdAt={recordCreatedAt}
                photo={photo}
                card={card}
                variant={variant}
                condition={condition}
                percentageInput={percentageInput}
                onPercentageChange={handlePercentageChange}
                onOpenBuyingList={() => handleNavigate('buying-list')}
                manual={manualRef}
                onManualChange={setManualRef}
                fx={fx}
                fxLoading={fxLoading}
                onRefreshPrices={handleRefreshPrices}
                onEditCard={handleEditCard}
                onEditOptions={handleEditOptions}
                onNewScan={scanNext}
              />
            )}
          </>
        )}

        {view === 'bulk-scan' && <BulkScanPage />}
        {view === 'buying-list' && <BuyingListPage onScan={scanNext} />}
        {view === 'history' && <HistoryPage onScan={scanNext} />}
        {view === 'limits' && <LimitsPage onScan={scanNext} />}
      </main>

      <footer className="mt-10 border-t border-ink-800/70">
        <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-5 text-xs text-ink-400 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>
            <span className="font-semibold tracking-[0.12em] text-ink-300">POKÉSCAN</span> · Private card scanner and
            buying calculator.
          </p>
          <p>Free · No account · No paid APIs · History stays in this browser</p>
        </div>
      </footer>
    </div>
  );
}
