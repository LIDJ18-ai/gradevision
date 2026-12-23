import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Coins,
  Database,
  ExternalLink,
  HardDrive,
  Languages,
  ScanText,
  ShieldCheck,
} from 'lucide-react';

interface LimitsPageProps {
  onScan: () => void;
}

const SOURCES = [
  {
    label: 'Cardmarket API help — access status',
    href: 'https://help.cardmarket.com/en/cardmarket-api',
  },
  {
    label: 'Cardmarket API 2.0 documentation',
    href: 'https://apiv2.cardmarket.com/ws/documentation',
  },
  {
    label: 'Cardmarket public Pokémon price guide (JSON)',
    href: 'https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json',
  },
  {
    label: 'TCGdex — free open card catalogue',
    href: 'https://tcgdex.dev/',
  },
  {
    label: 'Tesseract.js — open-source OCR',
    href: 'https://github.com/naptha/tesseract.js',
  },
  {
    label: 'Frankfurter — free ECB exchange rates',
    href: 'https://frankfurter.dev/',
  },
];

function SectionCard({
  icon,
  title,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="panel p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-ink-600 bg-ink-800 text-accent-400">
          {icon}
        </span>
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-white">{title}</h2>
          <div className="mt-3 space-y-3 text-sm leading-relaxed text-ink-300">{children}</div>
        </div>
      </div>
    </section>
  );
}

interface CoverageReport {
  generatedAt: string;
  tcgdex: {
    totals: {
      languageCodesChecked: number;
      languagesWithCards: number;
      setsInEnglish: number;
      completeSetsInEnglish?: number;
      cardsInEnglish: number;
      cardsWithMissingNumberInEnglish: number;
      cardsWithMissingArtworkBeforeImportsInEnglish?: number;
      cardsWithMissingArtworkInEnglish: number;
      cardsWithArtworkAllLanguages?: number;
      cardsAllLanguages?: number;
    };
    incompleteSetsEnglish: Array<{
      id: string;
      name: string;
      official: number | null;
      total: number | null;
      listed?: number;
      missing?: number;
      status?: string;
      note?: string;
    }>;
  };
  imports?: {
    printedNumberOverrides: number;
    artworkReferencesTotal: number;
  };
  cardmarket: {
    products: number;
    priceGuideRows: number;
    productsWithPriceGuideRows?: number | null;
    productsWithoutPriceGuideRows?: number | null;
    priceGuideCreatedAt: string | null;
    productsCreatedAt: string | null;
  };
  limitations: string[];
}

export default function LimitsPage({ onScan }: LimitsPageProps) {
  const [coverage, setCoverage] = useState<CoverageReport | null>(null);
  const [coverageError, setCoverageError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    const base = import.meta.env.BASE_URL ?? '/';
    void fetch(`${base}catalogue-coverage.json`, { headers: { Accept: 'application/json' } })
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<CoverageReport>;
      })
      .then((report) => {
        if (!cancelled) setCoverage(report);
      })
      .catch(() => {
        if (!cancelled) setCoverageError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6 lg:py-10">
      <div className="mb-6">
        <p className="eyebrow">Data &amp; limits</p>
        <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-white sm:text-3xl">
          What is free — and what is not
        </h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-ink-300">
          PokeScan uses no paid APIs, no API keys, no account and no server you have to pay for. That has one
          important limit, and you should know it before you trust a price.
        </p>
      </div>

      <div className="mb-6 rounded-2xl border border-amber-400/30 bg-amber-400/[0.08] p-5 sm:p-6">
        <p className="flex items-start gap-3 text-base font-bold tracking-tight text-amber-200 sm:text-lg">
          <AlertTriangle size={20} className="mt-0.5 shrink-0" />
          The exact Cardmarket lowest listing is not available for free.
        </p>
        <div className="mt-3 space-y-2.5 pl-0 text-sm leading-relaxed text-amber-50/80 sm:pl-8">
          <p>
            Cardmarket's official API can return individual offers, but access is restricted to approved accounts.
            Cardmarket's help page says it is not accepting new API applications (checked December 2026).
          </p>
          <p>
            Cardmarket does publish a <strong className="text-amber-100">free daily Price Guide</strong>. Its{' '}
            <span className="num">trend</span> value is the main guide value, and its <span className="num">low</span>{' '}
            value is shown separately. They cover a Cardmarket product in{' '}
            <strong className="text-amber-100">any condition and any language</strong>. There is no condition split,
            no language split and no stock count. Neither is a Lowest Listing for your selected card.
          </p>
          <p>
            Cardmarket product pages show real listings, but they ask you to log in (checked December 2026). The
            official downloadable product catalogue has product IDs but no product URLs, so PokeScan builds a product
            link only from the verified ID from TCGdex. If no ID exists, PokeScan opens a name search and says so.
          </p>
          <p>
            I found no authorised, free source that returns the current lowest offer for an exact language, variant
            and condition. Third-party listing services exist, but they are paid or unofficial, so PokeScan does not
            use them. PokeScan does not scrape Cardmarket or bypass access controls.
          </p>
        </div>
      </div>

      <div className="grid gap-5">
        <SectionCard icon={<Coins size={18} />} title="How PokeScan handles the price">
          <ol className="list-decimal space-y-2 pl-5 marker:text-ink-400">
            <li>
              <strong className="text-ink-100">Cardmarket Trend (default):</strong> PokeScan shows the Cardmarket Price Guide
              Trend for the verified card and variant, and labels it clearly as{' '}
              <span className="text-amber-300">Cardmarket Price Guide trend — not Lowest Listing</span>. The guide Low is
              shown separately in the details. The calculator uses Trend, so you can see a guide-based maximum. The
              result repeats the warning.
            </li>
            <li>
              <strong className="text-ink-100">Manual lowest listing:</strong> press{' '}
              <span className="font-semibold text-ink-200">OPEN CARDMARKET</span>, set the language, variant and
              condition filters yourself, and enter the lowest price you see. PokeScan labels it exactly{' '}
              <span className="font-semibold text-accent-300">MANUALLY VERIFIED CARDMARKET LISTING</span>, stores the
              price, condition and timestamp, and uses it for the calculator. PokeScan does not fetch or verify it.
            </li>
            <li>
              <strong className="text-ink-100">No price:</strong> if the Cardmarket product match is unverified or there is no
              usable Trend value, PokeScan shows{' '}
              <span className="font-mono text-xs text-rose-200">NO MATCHING CARDMARKET LISTING FOUND</span> and never
              shows €0. The calculator stays disabled until you enter a verified price.
            </li>
          </ol>
          <p>
            The Cardmarket Price Guide has no language or condition filter, so its values cannot be exact for the ones
            shown on the result page. Only your own price check on Cardmarket can be exact.
          </p>
        </SectionCard>

        <SectionCard icon={<Database size={18} />} title="Catalogue coverage report">
          {coverageError && (
            <p className="text-xs text-amber-200" data-testid="catalogue-coverage-error">
              The local coverage report could not be loaded. Run npm run catalogue:coverage to rebuild it.
            </p>
          )}
          {!coverage && !coverageError && (
            <p className="text-xs text-ink-400" data-testid="catalogue-coverage-loading">Loading the catalogue coverage report…</p>
          )}
          {coverage && (
            <div data-testid="catalogue-coverage-report">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-3 py-2">
                  <p className="num text-lg font-extrabold text-white">{coverage.tcgdex.totals.setsInEnglish}</p>
                  <p className="text-[10px] text-ink-400">English sets</p>
                </div>
                <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-3 py-2">
                  <p className="num text-lg font-extrabold text-white">{coverage.tcgdex.totals.cardsInEnglish.toLocaleString('en-GB')}</p>
                  <p className="text-[10px] text-ink-400">English cards</p>
                </div>
                <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-3 py-2">
                  <p className="num text-lg font-extrabold text-white">
                    {coverage.tcgdex.totals.languagesWithCards}/{coverage.tcgdex.totals.languageCodesChecked}
                  </p>
                  <p className="text-[10px] text-ink-400">Languages with cards</p>
                </div>
                <div className="rounded-lg border border-ink-700 bg-ink-950/50 px-3 py-2">
                  <p className="num text-lg font-extrabold text-white">{coverage.tcgdex.totals.cardsWithMissingArtworkInEnglish.toLocaleString('en-GB')}</p>
                  <p className="text-[10px] text-ink-400">English cards without artwork</p>
                </div>
              </div>
              <p className="text-xs text-ink-300">
                Checked {new Date(coverage.generatedAt).toLocaleDateString('en-GB')} from TCGdex. Missing collector
                numbers in English: {coverage.tcgdex.totals.cardsWithMissingNumberInEnglish}. Sets where the official
                count differs from all entries (often secret rares) are no longer treated as missing cards.{' '}
                {coverage.imports
                  ? `${coverage.imports.artworkReferencesTotal.toLocaleString('en-GB')} exact artwork references and ${coverage.imports.printedNumberOverrides} printed-number overrides were imported and verified.`
                  : ''}
              </p>
              <p className="text-xs text-ink-300">
                Artwork: {coverage.tcgdex.totals.cardsWithMissingArtworkBeforeImportsInEnglish?.toLocaleString('en-GB') ?? '—'}{' '}
                English cards lacked artwork before imports;{' '}
                {coverage.tcgdex.totals.cardsWithMissingArtworkInEnglish.toLocaleString('en-GB')} still lack it after
                imports. All languages: {coverage.tcgdex.totals.cardsWithArtworkAllLanguages?.toLocaleString('en-GB') ?? '—'}{' '}
                of {coverage.tcgdex.totals.cardsAllLanguages?.toLocaleString('en-GB') ?? '—'} cards have artwork.
              </p>
              <p className="text-xs text-ink-300">
                Sets that need attention:{' '}
                {coverage.tcgdex.incompleteSetsEnglish
                  .map(
                    (set) =>
                      `${set.name} (${set.id}: ${set.listed ?? set.official ?? 0}/${set.total ?? '?'} listed, ${set.missing ?? 0} not listed${set.status ? `, ${set.status}` : ''})`
                  )
                  .join('; ') || 'none'}.
              </p>
              <p className="text-xs text-ink-400">
                P-A Promos-A has {coverage.tcgdex.incompleteSetsEnglish.some((set) => set.id === 'P-A') ? 'listed gaps' : '100/100 cards listed'}
                {' '}and MEP Black Star Promos has{' '}
                {coverage.tcgdex.incompleteSetsEnglish.some((set) => set.id === 'mep') ? 'listed gaps' : '119/119 cards listed'}
                {' '}in TCGdex. The earlier 0/100 and 0/119 reading came from official-count metadata, not missing card
                lists. Use the detailed missing-card report for audit details.
              </p>
              <p className="text-xs text-ink-300">
                Cardmarket mirror: {coverage.cardmarket.products.toLocaleString('en-GB')} products and{' '}
                {coverage.cardmarket.priceGuideRows.toLocaleString('en-GB')} Price Guide rows. Guide date{' '}
                {coverage.cardmarket.priceGuideCreatedAt ?? 'unknown'}.
                {coverage.cardmarket.productsWithPriceGuideRows != null
                  ? ` ${coverage.cardmarket.productsWithPriceGuideRows.toLocaleString('en-GB')} products have at least one Price Guide row; ${(coverage.cardmarket.productsWithoutPriceGuideRows ?? 0).toLocaleString('en-GB')} do not.`
                  : ''}{' '}
                The product file has no collector numbers, so PokeScan matches only TCGdex product IDs that agree on name
                and expansion.
              </p>
              <ul className="list-disc space-y-1 pl-5 text-xs text-ink-400">
                {coverage.limitations.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          )}
        </SectionCard>

        <SectionCard icon={<Database size={18} />} title="What the app uses">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[620px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-ink-700 text-[11px] uppercase tracking-wider text-ink-400">
                  <th className="py-2 pr-4 font-semibold">Part</th>
                  <th className="py-2 pr-4 font-semibold">What it gives</th>
                  <th className="py-2 font-semibold">Cost / key</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-700/60 align-top">
                <tr>
                  <td className="py-3 pr-4 font-semibold text-ink-100">TCGdex catalogue</td>
                  <td className="py-3 pr-4 text-ink-300">
                    Card names, sets, numbers, rarity, languages, images and Cardmarket product IDs per variant. 14
                    language codes are checked; 11 have cards. Swedish has no TCGdex cards. Some images, collector-number
                    overrides and variant prices are missing.
                  </td>
                  <td className="py-3 text-ink-300">Free, no key, no account</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-ink-100">Cardmarket price guide</td>
                  <td className="py-3 pr-4 text-ink-300">
                    Daily product-level low, trend and averages, read through TCGdex's free API. Low covers all
                    conditions and languages.
                  </td>
                  <td className="py-3 text-ink-300">Free, no key</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-ink-100">Manual price</td>
                  <td className="py-3 pr-4 text-ink-300">
                    Your own manually verified Cardmarket listing for the selected language, variant and condition,
                    with the time you entered it.
                  </td>
                  <td className="py-3 text-ink-300">Free; you supply it</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-ink-100">Tesseract.js OCR</td>
                  <td className="py-3 pr-4 text-ink-300">
                    Reads the title strip and bottom number strip in your browser. Accuracy varies with angle, glare,
                    foil and stylised full-art names.
                  </td>
                  <td className="py-3 text-ink-300">Free, open source, on-device</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-ink-100">Frankfurter</td>
                  <td className="py-3 pr-4 text-ink-300">
                    EUR/SEK ECB reference rate. Cached for 12 hours; a saved rate is shown with a warning if the
                    service is unreachable.
                  </td>
                  <td className="py-3 text-ink-300">Free, no key</td>
                </tr>
                <tr>
                  <td className="py-3 pr-4 font-semibold text-ink-100">IndexedDB</td>
                  <td className="py-3 pr-4 text-ink-300">
                    Scan history in this browser: photo, card identity, language, variant, condition, reference, source,
                    percentage and buying price.
                  </td>
                  <td className="py-3 text-ink-300">Free, local only</td>
                </tr>
              </tbody>
            </table>
          </div>
        </SectionCard>

        <div className="grid gap-5 md:grid-cols-2">
          <SectionCard icon={<ScanText size={18} />} title="How identification works">
            <p>
              One front photo is enough. PokeScan crops the card on your device, reads the top title strip and the
              bottom collector-number strip with OCR, then searches the catalogue in the likely languages.
            </p>
            <p>
              Matches are ranked by name similarity, number and set total, language hints (rules text, script and
              codes such as “OBF EN 125”) and a light artwork comparison. PokeScan always asks you to confirm. It
              never silently accepts a match. If the read is wrong, use “Search the catalogue”.
            </p>
          </SectionCard>

          <SectionCard icon={<Languages size={18} />} title="Languages and variants">
            <p>
              Automatic OCR matching covers English, German, French, Spanish, Italian, Portuguese and Japanese. You
              can search every TCGdex language manually: Dutch, Polish, Russian, Korean, Chinese and Mexican Spanish
              too.
            </p>
            <p>
              Swedish is selectable, but TCGdex has no Swedish cards. PokeScan uses English metadata for the identity
              and labels the card Swedish. The Cardmarket guide low has no language filter anyway.
            </p>
            <p>
              Finish options come from the printings linked to the card: Normal, Holo, Reverse Holo and special
              editions. A photo-based foil hint is only a hint; it never auto-selects a finish when there is more than
              one option.
            </p>
          </SectionCard>

          <SectionCard icon={<ShieldCheck size={18} />} title="Privacy">
            <p>
              There is no PokeScan backend. Photos and history stay in this browser. The only network requests are to
              the free catalogue and image hosts, the free OCR language-data host, the exchange-rate service, and
              Cardmarket when you click OPEN CARDMARKET or another external link. Cardmarket may ask you to log in.
            </p>
            <p>No account, no analytics, no tracking pixels, no paid service, no API key.</p>
          </SectionCard>

          <SectionCard icon={<HardDrive size={18} />} title="Clearing your data">
            <p>
              Delete scans or clear the whole history in the History page. Clearing site data for this site in your
              browser also removes the history and cached settings. Nothing is stored anywhere else.
            </p>
          </SectionCard>
        </div>

        <SectionCard icon={<Camera size={18} />} title="Checked sources">
          <ul className="space-y-2">
            {SOURCES.map((source) => (
              <li key={source.href}>
                <a
                  href={source.href}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-start gap-1.5 text-ink-200 underline decoration-ink-600 underline-offset-4 transition-colors hover:text-accent-300"
                >
                  {source.label}
                  <ExternalLink size={13} className="mt-0.5 shrink-0" />
                </a>
              </li>
            ))}
          </ul>
          <p className="text-xs text-ink-400">
            Access status and data fields were checked on 20 December 2026. Services can change; the app labels the
            source and update time of every price it shows.
          </p>
        </SectionCard>
      </div>

      <div className="mt-8 flex flex-col items-center gap-3 text-center">
        <button type="button" className="btn-primary px-7" onClick={onScan}>
          <Camera size={18} />
          Scan a card
        </button>
        <p className="text-xs text-ink-400">Free, private and honest about its limits.</p>
      </div>
    </div>
  );
}
