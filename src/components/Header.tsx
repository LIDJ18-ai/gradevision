import { ClipboardList, FlaskConical, History, Layers, ScanLine, ShieldCheck, ShoppingCart } from 'lucide-react';

export type AppView = 'scan' | 'cart' | 'bulk-scan' | 'buying-list' | 'history' | 'limits' | 'benchmark';

interface HeaderProps {
  view: AppView;
  onNavigate: (view: AppView) => void;
}

export default function Header({ view, onNavigate }: HeaderProps) {
  const navClass = (active: boolean) =>
    `inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-lg px-2 py-2 text-sm font-semibold transition-colors sm:px-3 ${
      active ? 'bg-ink-700 text-white' : 'text-ink-300 hover:bg-ink-800 hover:text-white'
    }`;

  return (
    <header className="sticky top-0 z-40 border-b border-ink-800/80 bg-ink-950/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-2 px-4 sm:px-6">
        <button type="button" className="flex min-h-[44px] shrink-0 items-center gap-2.5" onClick={() => onNavigate('scan')} aria-label="PokeScan scanner">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-accent-500/30 bg-accent-500/10 text-accent-400">
            <ScanLine size={19} strokeWidth={2.2} />
          </span>
          <span className="text-[15px] font-extrabold tracking-[0.16em] text-white">POKÉSCAN</span>
        </button>

        <nav className="flex min-w-0 items-center gap-0.5 overflow-x-auto sm:gap-1" aria-label="Main navigation">
          <button
            type="button"
            className={navClass(view === 'scan')}
            onClick={() => onNavigate('scan')}
            aria-label="Photo scan"
            data-testid="nav-scan"
          >
            <ScanLine size={16} />
            <span className="hidden sm:inline">Photo scan</span>
          </button>
          <button
            type="button"
            className={`inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-sm font-bold transition-colors sm:px-3 ${
              view === 'cart'
                ? 'border-accent-300 bg-accent-400 text-ink-950'
                : 'border-accent-500/35 bg-accent-500/10 text-accent-200 hover:bg-accent-500/20'
            }`}
            onClick={() => onNavigate('cart')}
            aria-label="Cart"
            data-testid="nav-cart"
          >
            <ShoppingCart size={16} />
            <span>Cart</span>
          </button>
          <button
            type="button"
            className={navClass(view === 'bulk-scan')}
            onClick={() => onNavigate('bulk-scan')}
            aria-label="Bulk scan"
            data-testid="nav-bulk-scan"
          >
            <Layers size={16} />
            <span className="hidden sm:inline">Bulk scan</span>
          </button>
          <button
            type="button"
            className={navClass(view === 'buying-list')}
            onClick={() => onNavigate('buying-list')}
            aria-label="Buying list"
            data-testid="nav-buying-list"
          >
            <ClipboardList size={16} />
            <span className="hidden sm:inline">Buying list</span>
          </button>
          <button
            type="button"
            className={navClass(view === 'history')}
            onClick={() => onNavigate('history')}
            aria-label="History"
          >
            <History size={16} />
            <span className="hidden sm:inline">History</span>
          </button>
          <button
            type="button"
            className={navClass(view === 'limits')}
            onClick={() => onNavigate('limits')}
            aria-label="Data & limits"
          >
            <ShieldCheck size={16} />
            <span className="hidden md:inline">Data &amp; limits</span>
          </button>
          <button
            type="button"
            className={navClass(view === 'benchmark')}
            onClick={() => onNavigate('benchmark')}
            aria-label="Real-photo benchmark"
            data-testid="nav-benchmark"
          >
            <FlaskConical size={16} />
            <span className="hidden lg:inline">Real tests</span>
          </button>
        </nav>
      </div>
    </header>
  );
}
