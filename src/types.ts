export type LanguageCode =
  | 'en'
  | 'de'
  | 'fr'
  | 'es'
  | 'it'
  | 'pt'
  | 'ja'
  | 'sv'
  | 'nl'
  | 'pl'
  | 'ru'
  | 'ko'
  | 'zh-tw'
  | 'zh-cn'
  | 'es-mx';

export type TcgdexLanguage =
  | 'en'
  | 'de'
  | 'fr'
  | 'es'
  | 'it'
  | 'pt'
  | 'ja'
  | 'nl'
  | 'pl'
  | 'ru'
  | 'ko'
  | 'zh-tw'
  | 'zh-cn'
  | 'es-mx';

export type Finish = 'normal' | 'holo' | 'reverse' | 'other';

/** PL is kept only for cards saved before the condition list changed to MP. */
export type ConditionCode = 'NM' | 'EX' | 'GD' | 'LP' | 'MP' | 'PO' | 'PL';

export interface ConditionDef {
  code: ConditionCode;
  label: string;
  name: string;
  description: string;
}

export interface LanguageDef {
  code: LanguageCode;
  label: string;
  short: string;
  /** TCGdex catalogue code. Null when the free catalogue has no cards in this language. */
  tcgdex: TcgdexLanguage | null;
  ocr: boolean;
}

export interface GuidePrice {
  idProduct: number;
  low: number | null;
  lowHolo: number | null;
  updated: string | null;
}

export interface VariantOption {
  id: string;
  finish: Finish;
  finishLabel: string;
  detail: string;
  cardmarketProductId?: number;
  guideLow: number | null;
  guideUpdated: string | null;
  priceField?: 'low' | 'low-holo';
  /** True when TCGdex explicitly links this finish to the product. Generated/other finishes are false. */
  finishMatch?: 'verified' | 'unverified';
  /** Clear note when the finish price column is only a general reference. */
  finishPriceNote?: string | null;
  /** Official Cardmarket Price Guide result for this printing, filled after verification. */
  cardmarketGuide?: VariantCardmarketGuide;
  /** Positive Cardmarket Trend in EUR for the selected column (same as cardmarketGuide.trend). */
  guideTrend?: number | null;
}

export interface IdentifiedCard {
  key: string;
  id: string;
  name: string;
  localId: string;
  language: LanguageCode;
  tcgdexLanguage: TcgdexLanguage;
  imageBase: string | null;
  setName: string;
  setId: string;
  setOfficial: number | null;
  setTotal: number | null;
  rarity: string | null;
  /** Normalised rarity label, separate from the finish/variant (for example Illustration Rare). */
  rarityLabel?: string | null;
  /** Normalised rarity code (IR, SIR, UR, HR, SAR, ...). */
  rarityCode?: string | null;
  category: string | null;
  /** TCGdex set abbreviation or set id (for example OBF, sv03, SV2a). */
  setCode?: string | null;
  variants: VariantOption[];
  matchScore: number;
  matchReasons: string[];
  confidence: 'high' | 'medium' | 'low';
  /** Match evidence exposed for the multi-pass verifier and result screen. */
  matchNameScore?: number;
  matchNumberScore?: number;
  artworkScore?: number | null;
  /** Composite visual-engine score (artwork + full-card layout + hashes). */
  visualScore?: number | null;
  /** Full-card layout similarity from the visual engine. */
  layoutScore?: number | null;
  /** Bottom collector-number / set-symbol band similarity (supporting evidence). */
  printingScore?: number | null;
  /** Bottom-corner set-symbol similarity (supporting evidence only). */
  setSymbolScore?: number | null;
  matchTotalMatched?: boolean;
  /** TCGdex stored collector number when a verified printed-number override applies (for example 30th Classic Collection). */
  catalogueLocalId?: string | null;
  /** Explanation shown with a verified printed-number override. */
  collectorNumberNote?: string | null;
}

export type ScriptGroup = 'latin' | 'japanese' | 'korean' | 'cyrillic' | 'han' | 'unknown';

export interface ParsedNumber {
  localId: string;
  total: string | null;
  raw: string;
  /** True when OCR noise digits had to be trimmed from the reading. */
  trimmed?: boolean;
  /** True for a slash-less compact read ("70111" for 70/111). Must be
   * checked against catalogue candidates before it is trusted. */
  slashless?: boolean;
  /** Other plausible local numbers for the same compact digit string. For
   * example "101130" can be 10/130 with the slash read as "1", or 101/130
   * with the slash dropped. Catalogue and artwork evidence must resolve it. */
  alternatives?: string[];
}

export interface OcrReading {
  topText: string;
  bottomText: string;
  confidence: number;
  /** Best collector number chosen from the focused number-zone passes, when those ran. */
  numberOverride?: ParsedNumber | null;
  /** Compact OCR text from the focused number zones, for the debug panel. */
  zoneDebug?: string;
  /** True when the quick wide-strip number read was used without focused zones. */
  fastNumberUsed?: boolean;
  /** All bottom information lines that were read, including printed set codes. */
  bottomContext?: string;
  /** Side of the upright card where the collector-number line was located. */
  numberSide?: 'left' | 'right' | null;
  /** Bounding box of the collector-number line in 0..1 card coordinates. */
  numberBox?: { x0: number; y0: number; x1: number; y1: number } | null;
}

export interface OcrParse {
  rawTop: string;
  rawBottom: string;
  cleanedLines: string[];
  nameQueries: string[];
  number: ParsedNumber | null;
  script: ScriptGroup;
  languageScores: Partial<Record<LanguageCode, number>>;
  explicitLanguage: LanguageCode | null;
  suggestedLanguage: LanguageCode | null;
  /** Printed set codes found in the bottom text, for example OBF or sv2a. */
  setCodeCandidates: string[];
  /** Optional rarity codes seen in the OCR text (IR, SIR, UR, HR, ...). */
  rarityHints?: string[];
  debug: string[];
}

export interface IdentifyResult {
  reading: OcrReading | null;
  parse: OcrParse | null;
  candidates: IdentifiedCard[];
  warnings: string[];
  ocrError: string | null;
  finishHint: { finish: Finish; note: string } | null;
  /** Expansion-symbol comparison result, when candidate sets were compared. */
  symbolEvidence?: {
    setId: string | null;
    score: number;
    strength: 'none' | 'weak' | 'supporting';
    reason: string;
  } | null;
}

export interface PhotoInput {
  dataUrl: string;
  width: number;
  height: number;
  /** Dimensions reported by the camera frame or source file before size capping. */
  originalWidth?: number;
  originalHeight?: number;
  orientation?: 'portrait' | 'landscape' | 'square';
  /** How the image was captured, for the local trace. */
  captureMethod?: 'camera-canvas' | 'file-bitmap' | 'file-img';
}

/** Local-only trace for one photo scan. No image bytes are included except optional debug thumbnails kept with the queue. */
export interface PhotoAnalysisTrace {
  captureId: string | null;
  photoWidth: number;
  photoHeight: number;
  originalWidth: number;
  originalHeight: number;
  orientation: 'portrait' | 'landscape' | 'square';
  fingerprint: string | null;
  captureMethod: string | null;
  detection: {
    method: string;
    source: string;
    score: number;
    borderContrast?: number;
    confidence: 'high' | 'medium' | 'low' | 'none';
    polygon: Array<{ x: number; y: number }>;
    box: { x: number; y: number; width: number; height: number };
    debug: string[];
  };
  perspective: {
    succeeded: boolean;
    outputWidth: number;
    outputHeight: number;
    rotation: number;
  };
  crop: {
    x: number;
    y: number;
    width: number;
    height: number;
    polygon: Array<{ x: number; y: number }>;
  };
  ocrInput: {
    source: 'perspective-corrected-card' | 'original-photo-fallback' | 'none';
    width: number;
    height: number;
    dataUrl?: string;
  };
  ocr: {
    engine: string;
    model: string;
    topText: string;
    bottomText: string;
    confidence: number | null;
  };
  candidates: Array<{
    id: string;
    name: string;
    setName: string;
    number: string;
    language: string;
    score: number;
    nameScore: number | null;
    numberScore: number | null;
    visualScore: number | null;
  }>;
  outcome: {
    status: string;
    selectedKey: string | null;
    reason: string | null;
  };
  timingsMs: {
    detect: number;
    enhance: number;
    ocr: number;
    catalogue: number;
    verify: number;
    total: number;
  };
}

export interface ManualReference {
  amountEur: number;
  checkedAt: string;
}

export interface PriceReference {
  kind: 'guide' | 'manual';
  amountEur: number;
  isExact: boolean;
  title: string;
  source: string;
  sourceUrl?: string;
  updatedAt: string | null;
  availability: string;
  caveat: string;
}

export interface ExchangeRate {
  base: 'EUR';
  quote: 'SEK';
  rate: number;
  rateDate: string;
  fetchedAt: string;
  source: string;
}

export interface ScanPreferences {
  condition: ConditionCode | null;
  percentageInput: string;
}

export interface BuyingListItem {
  id: string;
  createdAt: string;
  updatedAt: string;
  imageDataUrl: string;
  card: {
    id: string;
    name: string;
    fullName: string;
    setId: string;
    setName: string;
    localId: string;
    setOfficial: number | null;
    setTotal: number | null;
    rarity: string | null;
    rarityLabel?: string | null;
    rarityCode?: string | null;
    language: LanguageCode;
    languageLabel: string;
    variantId: string;
    variantLabel: string;
    finish: Finish;
    cardmarketProductId?: number;
  };
  condition: ConditionCode;
  guideLow: number | null;
  /** Official Cardmarket Price Guide Trend for new items. Older items do not have it. */
  guideTrend?: number | null;
  guideUpdatedAt: string | null;
  reference: {
    kind: 'guide' | 'manual';
    amountEur: number;
    isExact: boolean;
    title: string;
    source: string;
    updatedAt: string | null;
  };
  percentage: number;
  buyingPriceEur: number;
}

export interface BuyingListSummary {
  cardCount: number;
  totalReferenceEur: number;
  totalBuyingEur: number;
  totalSavingsEur: number;
}

export interface BulkScanEntry {
  id: string;
  createdAt: string;
  updatedAt: string;
  imageDataUrl: string;
  card: IdentifiedCard;
  variant: VariantOption;
  condition: ConditionCode;
  /** Null uses the Cardmarket guide low; otherwise a manually verified listing. */
  manual: ManualReference | null;
  quantity: number;
}

export interface MultiScanPoint {
  x: number;
  y: number;
}

export type MultiScanStatus =
  | 'pending'
  | 'analyzing'
  | 'verified'
  | 'uncertain'
  | 'needs-review'
  | 'confirmed'
  | 'unidentified'
  | 'card-back'
  | 'error';

export type CardKind = 'face' | 'back' | 'unknown';

export interface MultiScanPassLog {
  detection: string[];
  enhancement: string[];
  ocr: string[];
  artwork: string[];
  catalogue: string[];
  verification: string[];
}

/** One card found in a single photo, with every analysis pass attached. */
export interface MultiScanCard {
  id: string;
  index: number;
  corners: MultiScanPoint[];
  box: { x: number; y: number; width: number; height: number };
  center: MultiScanPoint;
  angleDeg: number;
  widthPx: number;
  heightPx: number;
  areaFraction: number;
  detectionScore: number;
  /** Average colour step across the card boundary (0..1), when measured. */
  borderContrast?: number;
  detectionSource: 'foreground' | 'hough-split' | 'fallback' | 'manual' | 'none';
  /** Face, card back, or unknown card-like object. */
  cardKind?: CardKind;
  /** True when only part of the card is visible and a side was inferred. */
  partial?: boolean;
  /** Rotation applied after perspective correction, when set by a manual crop. */
  cropRotation?: 0 | 90 | 180 | 270;
  /** True when the card boundary was not found and OCR was not run. */
  detectionFailed?: boolean;
  /** Perspective-corrected, upright crop used for display, OCR and Bulk Scan. */
  cropDataUrl: string;
  passLog: MultiScanPassLog;
  status: MultiScanStatus;
  reading: OcrReading | null;
  parse: OcrParse | null;
  candidates: IdentifiedCard[];
  /** Verified automatic match, or the candidate the user confirmed. */
  selectedKey: string | null;
  autoKey: string | null;
  confidence: 'high' | 'medium' | 'low' | null;
  warnings: string[];
  conflicts: string[];
  ocrError: string | null;
  finishHint: { finish: Finish; note: string } | null;
  /** Expansion-symbol comparison result, when candidate sets were compared. */
  symbolEvidence?: IdentifyResult['symbolEvidence'];
  processingMs: number;
  passTimingsMs: Partial<Record<'detect' | 'enhance' | 'ocr' | 'catalogue' | 'verify', number>>;
}

export interface MultiScanResult {
  id: string;
  createdAt: string;
  photo: PhotoInput;
  overlayDataUrl: string;
  cards: MultiScanCard[];
  totalFound: number;
  /** Overlapping or unclear card regions left out because boundaries were unreliable. */
  discardedCandidates?: number;
  method: string;
  totalMs: number;
  warnings: string[];
  debug: string[];
  /** Local-only trace that connects capture, crop, OCR input and decision. */
  trace?: PhotoAnalysisTrace;
}

export interface MultiScanProgress {
  stage: 'detect' | 'enhance' | 'ocr' | 'artwork' | 'catalogue' | 'verify' | 'complete';
  /** 0-based card index, or -1 for whole-photo stages. */
  cardIndex: number;
  cardCount: number;
  message: string;
  percent: number;
}

export interface BulkScanSession {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  paused: boolean;
  percentageInput: string;
  defaultCondition: ConditionCode;
  /** Catalogue language remembered for this bulk session. */
  language: LanguageCode;
  entries: BulkScanEntry[];
  /** Auto-add guard keys for photos already processed in this session. */
  processedAutoKeys?: string[];
}

export interface BulkSessionSummary {
  /** Number of physical cards, including every copy in the quantity fields. */
  scannedCards: number;
  /** Copies with a valid reference price. */
  pricedCards: number;
  /** Copies without a valid reference price. They stay out of all money totals. */
  unpricedCards: number;
  totalReferenceEur: number;
  totalBuyingEur: number;
  averageBuyingEur: number;
}

export interface ScanRecord {
  id: string;
  createdAt: string;
  savedAt: string;
  imageDataUrl: string;
  card: {
    id: string;
    name: string;
    fullName: string;
    setId: string;
    setName: string;
    localId: string;
    setOfficial: number | null;
    setTotal: number | null;
    rarity: string | null;
    rarityLabel?: string | null;
    rarityCode?: string | null;
    language: LanguageCode;
    languageLabel: string;
    variantId: string;
    variantLabel: string;
    finish: Finish;
    cardmarketProductId?: number;
  };
  condition: ConditionCode;
  reference: {
    kind: 'guide' | 'manual';
    amountEur: number;
    isExact: boolean;
    title: string;
    source: string;
    updatedAt: string | null;
  };
  percentage: number;
  buyingPriceEur: number;
  sek: {
    rate: number;
    rateDate: string;
    fetchedAt: string;
    referenceSek: number;
    buyingPriceSek: number;
  } | null;
}

/** One Cardmarket Price Guide row, stored with the original EUR values. */
export interface CardmarketPriceEntry {
  idProduct: number;
  idCategory: number | null;
  avg: number | null;
  low: number | null;
  trend: number | null;
  avg1: number | null;
  avg7: number | null;
  avg30: number | null;
  avgHolo: number | null;
  lowHolo: number | null;
  trendHolo: number | null;
  avg1Holo: number | null;
  avg7Holo: number | null;
  avg30Holo: number | null;
}

export interface CardmarketProduct {
  idProduct: number;
  name: string;
  idCategory: number | null;
  categoryName: string;
  idExpansion: number | null;
  idMetacard: number | null;
  dateAdded: string | null;
}

export type CardmarketMappingStatus = 'verified' | 'ambiguous' | 'unverified' | 'not-found';
export type CardmarketGuideStatus = CardmarketMappingStatus | 'unavailable';

/** Six values shown for the selected Cardmarket price column (regular or holo). */
export interface CardmarketGuideFields {
  trend: number | null;
  low: number | null;
  avg: number | null;
  avg1: number | null;
  avg7: number | null;
  avg30: number | null;
}

/** Official Cardmarket result attached to one printing after verification. */
export interface VariantCardmarketGuide {
  productId: number | null;
  mappingStatus: CardmarketGuideStatus;
  mappingReason: string;
  priceColumn: 'regular' | 'holo' | 'none';
  priceColumnReason: string;
  fields: CardmarketGuideFields | null;
  /** Positive Cardmarket Trend in EUR for the selected column. Null if missing or zero. */
  trend: number | null;
  /** Positive Cardmarket Low in EUR for the selected column. Null if missing or zero. */
  low: number | null;
  /** Cardmarket's own createdAt timestamp for the price guide file. */
  priceUpdatedAt: string | null;
  source: 'cardmarket-official';
  note: string;
}

export interface CardmarketMappingVariant {
  productId: number | null;
  finish: Finish;
  status: CardmarketMappingStatus;
  reason: string;
}

/** Persistent verified mapping between one TCGdex card and Cardmarket products. */
export interface CardmarketMappingRecord {
  key: string;
  cardId: string;
  name: string;
  localId: string;
  setId: string;
  setName: string;
  status: CardmarketMappingStatus;
  idExpansion: number | null;
  variants: CardmarketMappingVariant[];
  reason: string;
  verifiedAt: string;
  dataSourceKey: string;
}

export interface CardmarketMeta {
  gameId: 6;
  sourceKey: string;
  priceGuideCreatedAt: string;
  productsCreatedAt: string;
  priceGuideLastModified: string | null;
  productsLastModified: string | null;
  mirrorGeneratedAt: string | null;
  /** Last successful full import into this browser. */
  updatedAt: string;
  /** Last successful check of the mirror manifest. */
  lastCheckedAt: string;
  productCount: number;
  priceCount: number;
}

export interface CardmarketMirrorFile {
  file: string;
  bytes: number;
  sha256: string;
  createdAt: string;
  lastModified: string | null;
  entries: number;
}

export interface CardmarketMirrorManifest {
  mirrorVersion: 1 | 2;
  gameId: 6;
  sourceKey: string;
  generatedAt: string;
  priceGuide: CardmarketMirrorFile;
  products: CardmarketMirrorFile;
}

/** One actual seller listing from an approved Cardmarket listing provider. */
export interface CardmarketListing {
  id: string;
  productId: number | null;
  language: LanguageCode;
  finish: Finish;
  condition: ConditionCode;
  priceEur: number;
  currency: 'EUR';
  quantity: number | null;
  available: boolean;
  sellerName: string | null;
  sellerCountry: string | null;
  listingUrl: string | null;
}

export type ListingLookupStatus = 'pending' | 'ready' | 'no-listings' | 'not-configured' | 'unavailable' | 'error';

/** Result of a listing query after exact product, language, finish and condition filters. */
export interface ListingsLookupResult {
  status: ListingLookupStatus;
  provider: string;
  /** Listings that passed every filter, sorted by price, lowest first. */
  listings: CardmarketListing[];
  lowest: CardmarketListing | null;
  reason: string;
  checkedAt: string;
}

/** Cardmarket Price Guide values. They are averages and are never Lowest Listing. */
export interface CardmarketGuideQuote {
  productId: number | null;
  mappingStatus: CardmarketGuideStatus;
  priceColumn: 'regular' | 'holo' | 'none';
  trendEur: number | null;
  lowEur: number | null;
  avgEur: number | null;
  updatedAt: string | null;
  source: string;
  sourceUrl: string;
  label: string;
  caveat: string;
}

/** Minimal card identity used to verify Cardmarket products. */
export interface CardmarketMappingCard {
  cardId: string;
  name: string;
  localId: string;
  setId: string;
  setName: string;
  variants: Array<{
    finish: Finish;
    productId: number | null;
  }>;
}
