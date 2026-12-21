import { useCallback, useEffect, useState } from 'react';
import Header, { type AppView } from '@/components/Header';
import ScanPage from '@/pages/ScanPage';
import MultiScanPage from '@/pages/MultiScanPage';
import HistoryPage from '@/pages/HistoryPage';
import LimitsPage from '@/pages/LimitsPage';
import RealBenchmarkPage from '@/pages/RealBenchmarkPage';
import BuyingListPage from '@/pages/BuyingListPage';
import BulkScanPage from '@/pages/BulkScanPage';
import type { PhotoInput } from '@/types';
import { initializeCardmarket, refreshCardmarketPrices } from '@/lib/cardmarketData';
import { openCameraStream, stopCameraStream } from '@/lib/camera';

function viewFromHash(): AppView {
  const hash = window.location.hash.replace(/^#\/?/, '');
  return hash === 'bulk-scan' || hash === 'buying-list' || hash === 'history' || hash === 'limits' || hash === 'benchmark'
    ? hash
    : 'scan';
}

export default function App() {
  const [view, setView] = useState<AppView>(() => viewFromHash());
  const [photo, setPhoto] = useState<PhotoInput | null>(null);
  const [autoOpenCamera, setAutoOpenCamera] = useState(false);

  useEffect(() => {
    const onHashChange = () => setView(viewFromHash());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // The camera stays ready during one-photo analysis, and stops when the user leaves the scanner.
  useEffect(() => {
    if (view !== 'scan') stopCameraStream();
  }, [view]);

  // Check the Cardmarket mirror when PokeScan opens. Fresh cache skips the network.
  useEffect(() => {
    void initializeCardmarket();
  }, []);

  // Keep automatic Cardmarket price updates running for long-lived sessions.
  useEffect(() => {
    const timer = window.setInterval(
      () => {
        void refreshCardmarketPrices().catch(() => {
          // A failed background refresh keeps the last good cached prices.
        });
      },
      6 * 60 * 60 * 1000
    );
    return () => window.clearInterval(timer);
  }, []);

  const setHash = (next: AppView) => {
    const target = `#/${next}`;
    if (window.location.hash !== target) window.location.hash = target;
  };

  const navigateView = (next: AppView) => {
    if (next !== 'scan') stopCameraStream();
    setView(next);
    setHash(next);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const scanNext = useCallback(() => {
    // Open the camera inside this click so mobile browsers treat it as a user gesture.
    void openCameraStream().catch(() => {
      // ScanPage shows a clear error with the upload fallback.
    });
    setPhoto(null);
    setAutoOpenCamera(true);
    setView('scan');
    setHash('scan');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  const handleNavigate = (next: AppView) => {
    if (next === 'scan' && view === 'scan' && photo) {
      // Tapping "Scanner" while results are open starts a fresh one-photo scan.
      scanNext();
      return;
    }
    navigateView(next);
  };

  const handlePhoto = (nextPhoto: PhotoInput) => {
    setPhoto(nextPhoto);
    setAutoOpenCamera(false);
    setView('scan');
    setHash('scan');
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  const handleRetake = () => {
    // One click returns to the live camera (or upload fallback) without
    // requiring a page reload. Any current photo is discarded.
    void openCameraStream().catch(() => {
      // ScanPage shows the camera error and the upload fallback.
    });
    setPhoto(null);
    setAutoOpenCamera(true);
    window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  };

  return (
    <div className="flex min-h-screen flex-col overflow-x-clip">
      <Header view={view} onNavigate={handleNavigate} />

      <main className="flex-1">
        {view === 'scan' &&
          (photo ? (
            <MultiScanPage photo={photo} onRetake={handleRetake} onOpenBulkScan={() => navigateView('bulk-scan')} />
          ) : (
            <ScanPage
              onPhoto={handlePhoto}
              autoIdentify
              autoStartCamera={autoOpenCamera}
              onAutoStartHandled={() => setAutoOpenCamera(false)}
              keepCameraAlive
            />
          ))}

        {view === 'bulk-scan' && <BulkScanPage />}
        {view === 'buying-list' && <BuyingListPage onScan={scanNext} />}
        {view === 'history' && <HistoryPage onScan={scanNext} />}
        {view === 'limits' && <LimitsPage onScan={scanNext} />}
        {view === 'benchmark' && <RealBenchmarkPage />}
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
