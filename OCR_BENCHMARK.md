# PokeScan OCR engine benchmark and selected reader

Date: 2026-12-21. Ground truth is unchanged: the six labelled real-photo entries
in `public/benchmark/manifest.json`.

## What was tested

All engines worked on the **same perspective-corrected upright crops** of the
six physical-card photos:

- Primary fair test: 900 x 1257 px crops produced by PokeScan alignment.
- Resolution test: 1800 x 2514 px crops of the same corners (needed because the
  printed fractions are only about 10 px tall in the 900 px crop).
- Screening: 5 number crops on 2 representative photos (dark Blastoise and
  glare/binder Charizard), then the best number crop on all 6 photos.

A number is correct only when the engine's own text contains the printed
fraction (for example `2/130`). Catalogue matching is not used to score it. A
wrong fraction-shaped output is a false accepted number. Missing output is a
miss. Script: `scripts/ocr-engine-benchmark.py`. Raw output for every photo,
crop and engine: `scripts/ocr-engine-results/`.

## Comparison table

| Engine | Name accuracy | Number accuracy (900 px) | Number accuracy (1800 px) | Exact fraction (900 / 1800 px) | False accepted numbers | Avg number-read time | Model size | Mobile / browser | Selected |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tesseract.js 6.0.1 (current baseline, app pipeline) | 6/6 | 1/6 accepted | not re-run | 1/6 | 0/6 | 4.64 s whole scan (existing measurement) | ~4 MB English traineddata + ~2.9 MB WASM core | Yes, WASM in browser | No (kept for card names and fallback) |
| RapidOCR 1.4.4 (PP-OCRv4 det+rec ONNX) | 5/6 on title band | 4/6 | 5/6 | 4/6 / 5/6 | 0/6 | 1.19 s (900 px band), 1.02 s (1800 px band), Python CPU | 16.2 MB (det 4.7 + rec 10.9 + cls 0.6) | Python side-car; browser port not built or tested | No |
| PaddleOCR 3.8.0, PP-OCRv5 mobile | 5/6 on title band | 3/6 | not tested | 3/6 | 0/6 (the low-res plain variant once read `0/130` for Mewtwo) | 2.87 s (900 px band), Python CPU | 21.8 MB | Official PaddleOCR.js supports this preset | No |
| PaddleOCR 3.8.0, PP-OCRv6 small | 5/6 on title band | 4/6 | 5/6 | 4/6 / 5/6 | 0/6 | 1.65 s (900 px band), 2.98 s (1800 px band); browser 3.18 s warm | 31.2 MB (det 9.9 + rec 21.3) + 23.9 MiB ONNX Runtime WASM | Yes, official PaddleOCR.js 0.4.2, WASM; tested in headless Chromium on desktop, not on a phone | **Yes, for collector numbers** |
| PaddleOCR 3.8.0, PP-OCRv6 tiny | 5/6 on title band | 2/6 | not tested | 2/6 | 0/6 | 0.36 s (900 px band), Python CPU | 6.3 MB | Yes, PaddleOCR.js | No (accuracy too low) |
| EasyOCR 1.7.2 (CRAFT + english_g2, PyTorch CPU) | 5/6 on title band | 1/6 | not tested | 1/6 | 0/6 | 8.8 s band, 11.0 s pipeline; peak 2.15 GB RAM | 98.3 MB models + PyTorch | No practical browser/mobile path (PyTorch, ~2 GB RAM) | No |

Licences: Tesseract.js, RapidOCR, PaddleOCR and EasyOCR code/weights are
Apache-2.0 (EasyOCR's CRAFT detector is MIT). PaddleOCR.js is Apache-2.0 and
ONNX Runtime Web is MIT. No paid API, account or API key was used.

## Actual number text per engine and photo

Best number crop per engine (900 px test). Only the digit-bearing short lines
are shown; full line lists are in the raw JSON.

| Photo (truth) | Tesseract.js baseline | RapidOCR | PaddleOCR v5 mobile | PaddleOCR v6 small | EasyOCR |
| --- | --- | --- | --- | --- | --- |
| Pikachu (`70/111`) | none | `25` | `T0110` | `70111` | `7711}` |
| Blastoise case (`2/130`) | none | `2/130*` | missed | `2/130★` | `4` |
| Blastoise dark (`2/130`) | `2130` -> `2/130` (slash-less rule) | `2/130` | `2/130` | `2/130*` | `2/130` |
| Mewtwo (`10/130`) | none | `101130★` | missed | `101130*` | missed |
| Charizard binder (`4/130`) | `21` rejected | `4/130` | `4130` | `4/130` | missed |
| Charizard upside down (`4/130`) | `01` rejected | `4/130+` | `4/130` | `4/130★` | `"130 +` |

On the 1800 px crops, RapidOCR read `10/130` for Mewtwo and PaddleOCR v6 small
read `10/130` in the browser. Both still missed Pikachu (`70/111`): that number
is out of focus and very low contrast in the source photo. No engine produced a
correct slash for it.

## Selected technology and reasons

Selected: **hybrid**. Keep Tesseract.js for the card name and as number
fallback. Add the official **PaddleOCR.js SDK (PP-OCRv6 small, ONNX Runtime Web,
WASM)** as the dedicated collector-number reader.

Reasons, based on the measurements above:

- PaddleOCR v6 small read 5/6 complete fractions on the high-resolution bottom
  band with 0 false accepted numbers. It beat EasyOCR (1/6), PaddleOCR v5 mobile
  (3/6), PaddleOCR v6 tiny (2/6), and matched RapidOCR (5/6).
- PaddleOCR has an official browser SDK, Apache-2.0 code and weights, and runs
  fully on the device with WASM. EasyOCR needs PyTorch and about 2.1 GB RAM.
  RapidOCR's Python package read well, but a browser port would need custom
  ONNX/CTC code that is not built or tested.
- The SDK accepts a canvas and returns line boxes, text and scores. It can be
  loaded lazily so the rest of the app does not wait for it.
- Tesseract.js still gives 6/6 card names and works offline as a fallback. A
  second engine is not used for names because title OCR was not the weak part.

Model and runtime files are served from the app itself:
`public/ocr-models/PP-OCRv6_small_det.tar` (9.9 MB),
`public/ocr-models/PP-OCRv6_small_rec.tar` (21.3 MB) and
`public/ort/ort-wasm-simd-threaded.jsep.{mjs,wasm}` (ONNX Runtime Web 1.24.3,
23.9 MiB WASM). No API key or paid service is used.

## What was implemented

- `src/lib/paddleOcr.ts`: lazy browser wrapper around PaddleOCR.js. First call
  downloads the self-hosted models and WASM once; later calls reuse the engine.
- `src/lib/cardReader.ts`:
  - Stage 0 collector-number reader: builds a 2700 px wide plain-colour bottom
    band (84% to 100% of card height) and reads it with PaddleOCR.js.
  - Accepts a number only when the engine text parses as a complete fraction
    with usable confidence. It strips trailing symbols such as `*` and `★`.
    It does not invent digits, does not add a missing slash, rejects short bare
    numbers, and records raw reads in the debug log.
  - If PaddleOCR fails or returns no accepted fraction, the existing Tesseract
    number stages run as fallback.
  - Title reading and number reading run at the same time.
- `src/lib/multiScan.ts`: makes an extra 1800 px upright warp for the number
  reader (the 900 px crop stays for display and matching), and rotates it with
  the card for the 180° fallback.
- Catalogue validation and exact-printing verification are unchanged: a card
  is auto-verified only when the printed name and collector number agree with
  the selected printing.
- Continuous camera, Cardmarket background enrichment, local storage, Bulk
  Scan, Buying List, History and Real Tests were left in place.

## Integrated browser result (six real photos)

Measured in the browser with `skipCardmarket: true`. The first photo includes
PaddleOCR engine start (models were already in the browser cache in this run);
a completely cold load also compiles the WASM and can take about 10-17 s.

| Photo | Expected | Title read (Tesseract.js) | PaddleOCR number output | Accepted number | Status | Time |
| --- | --- | --- | --- | --- | --- | --- |
| Pikachu | `en:neo1-70`, 70/111 | `i pikachu pe / i pikachu` | `701110` (no slash, rejected) | none | needs review | 10.17 s (first, cold) |
| Blastoise case | `en:base4-2`, 2/130 | `2. blastoise / ry plastoise` | `2/130` (95%) | 2/130 | verified | 6.65 s |
| Blastoise dark | `en:base4-2`, 2/130 | `3 blastoise / 3 3lastoise` | `2/130*` (97%) | 2/130 | verified | 5.74 s |
| Mewtwo | `en:base4-10`, 10/130 | `mewtwo 50 hf / mewtwo 60 he` | `10/130` (94%) | 10/130 | verified | 5.92 s |
| Charizard binder | `en:base4-4`, 4/130 | `charmeleon put / charizard` | `4/130*` (90%) | 4/130 | verified | 5.92 s |
| Charizard upside down | `en:base4-4`, 4/130 | `y 4%» charizard tr / charizard` | `4/130` (99%) | 4/130 | verified | 6.40 s |

Totals on these six physical photos:

- Card name read: 6/6.
- Collector number accepted and correct: 5/6 (was 1/6).
- Exact fraction read: 5/6 (was 1/6).
- False accepted numbers: 0/6 (was 0/6).
- Automatic verification: 5/6 (was 1/6).
- Top-1 exact printing: 6/6 (was 6/6).
- Warm scan time: 5.74-6.65 s, mean 6.12 s. First scan: 10.17 s with cached
  engine files.
- Language: English 6/6.

## Follow-up: worker, frame reuse, speed and Pikachu (same six photos)

No OCR engine, model or recognition flow was replaced. The hybrid stays:
Tesseract.js for card names, PaddleOCR PP-OCRv6 small for collector numbers,
then catalogue verification.

### Changes tested

- **PaddleOCR in a Web Worker.** The SDK now starts in a dedicated module
  worker (`public/ort/paddle-worker.js`, the SDK's own worker bundle). It loads
  once and is reused for later numbers. If the worker cannot start, the same
  engine falls back to the main thread. The engine is preloaded when the
  camera starts, so the first card does not pay the whole start cost.
- **Skip repeated OCR on an unchanged view.** The continuous scanner builds a
  32 x 32 luma signature (`frameSignature`) for the chosen frame. If it is
  nearly the same as the last processed frame (mean difference <= 6 of 255),
  OCR is skipped and the loop checks again in 220 ms. The camera stays on.
  Measured difference between the six card photos: 43-99; a 10% brightness
  shift of the same frame: 13.8. So the threshold is conservative.
- **Timeout and camera preparation.** Analysis timeout raised from 12 s to
  30 s so a cold first scan on a slower phone is not cut off. Camera tests
  below are synthetic or desktop only.

### Crop and alignment attempts (rejected or kept)

All tests used the same six physical photos and the same PaddleOCR v6 small
engine. A change is kept only if all five readable fractions stay correct.

| Variant | Pikachu | Case | Dark | Mewtwo | Binder | Upside-down | Fraction count | Decision |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Full band 0.84-1.0 at 2700 px (current) | `701110` (rejected) | `2/130` | `2/130*` | `10/130` | `4/130*` | `4/130` | 5/6 | Kept |
| Right crop x 0.72-1.0, y 0.84-1.0 at 1600 px | `25|70111` | `1` (miss) | `2/130` | `10/130` | `4/130*` | `4/130` | 4/6 | Rejected: case lost |
| Tighter right crops x 0.75/0.78/0.80 | none useful | miss | partly | fragile | miss | miss | < 4/6 | Rejected |
| Full band 2300 px / 2000 px wide | rejected | `2/130` | `2/130*` | not scored (long text) | not scored (long text) | not scored (long text) | not scored | Rejected: no clear speed gain |
| Band y 0.88-1.0 at 2700 px | rejected | no text (miss) | `2/130*` | `10/130` | `4/130*` | `4/130` | 4/6 | Rejected: case lost |
| Full band 2700 px from a 2700 px warp (one resample) | `701110` | not re-run | not re-run | not re-run | not re-run | not re-run | no change on Pikachu | Not adopted |

The full 2700 px band is kept because narrower crops and shorter bands lost
Mewtwo, Blastoise case or Charizard binder. Detection takes about 1.6-2.0 s
and recognition about 1.6-2.6 s on the test machine; the band size is the
main cost.

### Pikachu 70/111 investigation

The Pikachu card is only about 225 x 337 source pixels inside the 1600 x 2400
photo. The printed fraction is about 6 pixels tall in the source. The photo
is also blurred and low contrast. A 1800 px warp is therefore an upscale, and
the slash is not clearly present in the pixels (see `pikachu-number.png`).

Tested on the same photo: 1800, 2700, 3600 and 5400 px warps; direct band at
2700 px; 3600 px tight number crops; slightly inset and expanded corners
(0.97 and 1.03); grayscale contrast stretch; unsharp mask; combinations. Best
engine outputs were `70r111` (slash misread as `r`), `70111`, `701110` and
`T0111`. No variant produced `70/111` with a slash. The result stays **needs
review**; no slash is inserted and no digit is invented.

### Integrated results after the change (deployed Preview, upload path)

Measured in the deployed Preview build in the browser, one photo at a time
through the scanner upload button. Engine files were already cached.

| Photo | Expected | Result | Accepted number | Time |
| --- | --- | --- | --- | --- |
| Pikachu | 70/111 | needs review (best candidate Pikachu, Neo Genesis 70/111) | none | 6.92 s (first upload) |
| Blastoise case | 2/130 | verified Blastoise, Base Set 2 2/130 | 2/130 | 6.45 s |
| Blastoise dark | 2/130 | verified Blastoise, Base Set 2 2/130 | 2/130 | 5.75 s |
| Mewtwo | 10/130 | verified Mewtwo, Base Set 2 10/130 | 10/130 | 6.12 s |
| Charizard binder | 4/130 | verified Charizard, Base Set 2 4/130 | 4/130 | 5.58 s |
| Charizard upside down | 4/130 | verified Charizard, Base Set 2 4/130 | 4/130 | 6.62 s |

- Warm scan time: 5.58-6.62 s, mean 6.10 s (all six 6.24 s). This is about the
  same as before the worker change. Warm scan speed did not improve in a
  measurable way.
- First scan with cached engine files: 6.92 s. A completely cold first load
  also downloads about 55 MB of models/WASM and compiles them, which took
  about 10-17 s in earlier desktop tests. Not tested on a mobile network.
- OCR accuracy is unchanged on the six photos: exact fraction 5/6, accepted
  correct number 5/6, false accepted numbers 0/6, auto-verified 5/6, top-1
  exact printing 6/6.
- Duplicate prevention: uploading Blastoise case then Blastoise dark (same
  printing) was blocked with "Blastoise is still in view". This is intended
  for the live camera, but it also applies to the upload button inside one
  session.

### Responsiveness and camera checks (synthetic, not a physical phone)

- During a direct 4.4 s worker OCR call, the longest main-thread pause was
  0.24 s. On the main thread before this change, the same call blocked the
  page for about 4 s.
- Synthetic camera test in headless Chromium (fake canvas video stream, no
  real phone): rear-camera request path, auto start, continuous video track
  stayed `live`, a Blastoise card entering the view was identified and added
  automatically in 4.8 s, it stayed one entry during 10 s with the same card
  visible (no duplicate, no repeated OCR), and switching to a Charizard card
  started a new scan automatically in 6.6 s and saved it to Needs review.
- The largest main-thread pause in that synthetic run was about 1.3-1.7 s,
  from non-OCR stages (frame detection, warping, artwork and catalogue).
- Camera permission handling and rear-camera selection were checked in code
  and error messages, not on a real handset.
- **No physical smartphone test was performed.** Rear-camera choice, iOS and
  Android permission prompts, real focus/exposure, continuous operation,
  phone speed and phone memory remain unverified.

## Follow-up: upload duplicates, diagnostics and device preparation

- **Uploads are no longer blocked by duplicate prevention.** `decideFairCardAddition`
  in `src/lib/fairScan.ts` now separates the two sources. Live camera frames keep
  the existing rule: the same card is blocked while it stays in view and for a
  short window after it leaves. A manual upload is never blocked and does not
  change the camera duplicate state. Tests cover camera blocking, camera
  different-card acceptance, repeated uploads, and camera protection after
  uploads.
- **Verified on deployed Preview:** uploading the same Charizard binder photo
  twice in one session added two entries (6.79 s and 5.63 s). Before the fix the
  second upload was blocked with "still in view".
- **Local diagnostics view:** a "Diagnostics" button on the scanner opens a
  panel with camera status, resolution, facing and track state, OCR worker and
  model loading status, runtime used (Web Worker or main-thread fallback),
  browser support, heap memory when the browser exposes it, current scanning
  stage, last scan duration and outcome, whether a frame was skipped as a
  duplicate, and whether an unchanged view was skipped. It reads local state
  only and uploads or saves nothing. It is hidden until opened.
- **Verified diagnostics on deployed Preview:** panel showed Ready, Web Worker,
  models loaded, camera error on the headless desktop (no camera), last scan
  `5.36 s · upload · verified Charizard (upload)` and the local-only note.
- **Synthetic camera test (headless Chromium, not a phone):** auto camera, a
  Blastoise card added automatically, video track stayed `live`, the same card
  stayed one entry with no repeated OCR, and diagnostics showed the camera
  state, live 1600 x 1200 video and unchanged-frame skips.

### Physical device checklist

No physical iPhone or Android device test was done. These items were checked
in code, in desktop headless Chromium, or on the deployed Preview only:

| Check | What was checked | Real device status |
| --- | --- | --- |
| Camera permission | Error messages for denied, missing, busy, timeout and unsupported cases; secure-context check; HTTPS Preview | Not tested on a phone |
| Rear camera | `facingMode: environment` request plus label-based rear-camera upgrade; synthetic stream reported `unknown` facing | Not tested on iPhone Safari or Android Chrome |
| Focus and quality | Continuous focus, exposure and white balance requested when supported; burst of 4 frames, sharpness/brightness/contrast/glare checks | Not tested with a real camera and lighting |
| Continuous camera | Loop, pause/resume, camera-ended listener, stream kept live | Synthetic desktop stream only |
| Auto card detection | No button press needed; synthetic Blastoise added in about 5 s | Not tested with real cards |
| Scanning with camera active | Worker OCR keeps stream live; synthetic track stayed `live` | Not tested on a phone |
| Duplicate prevention | Unit tests for camera block and upload allow; synthetic same card added once | Real-device movement and focus cases not tested |
| Memory usage | Diagnostics shows heap when the browser exposes it (desktop test showed 183.7 MB of 4192 MB); session image compaction keeps the newest 6 images | Phone memory not measured |
| Worker startup / fallback | Web Worker ready on deployed Preview; main-thread fallback exists if worker start fails | Fallback not forced on a phone |
| First-load download | About 66 MB once for models, WASM and worker script; engine preloads when camera starts | Phone network download time not measured |

## Remaining problems

- The Pikachu photo's collector number is blurred and still cannot be read
  reliably. It stays "needs review". The Tesseract fallback also makes that
  hard card slower (10 s).
- The 1-2 s warm-scan target is not met. PaddleOCR detection and recognition
  take about 3.2-4.4 s per bottom band in this browser (WASM, one thread).
  Shorter or narrower number crops were faster but lost accuracy on Blastoise
  case, Mewtwo or Charizard binder. Warm scan time stayed about 6.1 s.
- PaddleOCR.js now runs in a Web Worker, so the camera stream and page stay
  responsive during OCR. Non-OCR stages can still pause the main thread for
  about 1.3-1.7 s on the test machine.
- First use downloads about 66 MB (31 MB models + 24 MiB WASM + 11 MB worker
  script) once. This was not tested on a mobile connection or phone browser.
- A real phone test is still needed. No mobile test has passed yet.
- Pikachu 70/111 is still unreadable with a slash because the source photo
  gives only about 6 pixels of glyph height. It needs a new, sharper photo.
- Only six physical photos exist, all English, all vintage-style layouts. The
  full requested physical test sets (20 ordinary, 10 small-number, 10 similar,
  10 same-Pokémon, 10 sleeved/toploader) and Japanese physical cards were not
  available, so no claim is made for those.
- No real-device camera test was possible in this environment. The continuous
  camera loop was only typechecked and build-checked here.

## Major rebuild benchmark — 2026-12-22 (uncommitted work, Preview only)

Environment: cloud browser (desktop-class), warm models, `skipCardmarket: true`.
These numbers are NOT real phone numbers.

### What changed
- Era-aware layout profiles (`src/lib/cardLayout.ts`): classic/DP/Platinum/HGSS/BW/XY
  use right-side number; Sun & Moon/SwSh/SV/Mega Evolution use left-side number.
- Fast first-stage number reader: one PaddleOCR pass on the two bottom corners
  (1540x394) before the old full bottom strip. Full strip and Tesseract remain
  as fallbacks.
- Set index (`public/set-index-en.json`, 221 English sets) with official
  abbreviations and symbol URLs. Verified `CRI` = Chaos Rising = `me04`
  (Phantump `me04-038`), not Crimson Invasion (CIN).
- Manual search parses `CRI 038`, `Phantump CRI038`, etc. (unit tested; UI flow
  not clicked through on the deployed Preview).
- Expansion-symbol template matcher (`src/lib/setSymbolRecognition.ts`) is wired
  as a diagnostic/supporting check only. It never adds score or changes ranking.
- One-card selection uses the central, clearest card when several are detected
  (`chooseScanTarget`; unit tested, not measured on a live multi-card camera).
- Medium-confidence matches now auto-add as `uncertain` with a visible marker.
  Bare collector numbers without `/total` are rejected (stops `#150`, `220`,
  `#112` from becoming fake numbers).
- Needs Review: every card has Confirm (when a candidate exists) and Delete.
  Added Clear All + Undo, review count, Remove card, Clear session (History and
  Buying List untouched).

### Measured results (26 images: 20 catalogue composites + 6 real photos)
- Exact printing top-1: 26/26 (all 20 composites + all 6 real photos). No wrong
  auto-added printing was measured in this sample.
- Auto-added (verified or uncertain): 16/20 composites, 6/6 real photos.
- Verified exact: 7/20 composites; 4/6 real photos (Mewtwo figurine verified on
  Preview upload at full resolution; needs-review in the 1400 px benchmark).
- Needs review (composites): #05 (number read `S8/102`), #10 (no number),
  #17 dp1-1 (no reliable text), #19 base4-1 (no reliable text).
- Collector number read correctly with fraction: 7/20 composites; 4/6 real
  photos. Pikachu 70/111 and Mewtwo figurine still gave no usable fraction.
- Expansion symbol: supporting-and-agreed 0/26. One wrong support occurred
  (composite-single-15 swsh4-44, matcher favoured swshp); it was therefore
  removed from ranking. Symbol recognition is NOT yet a reliable signal.
- Warm scan time: clear readable real cards 2.75-3.94 s (4 cards, average
  3.30 s); all six real photos average 4.14 s; composites average 4.11 s.
  Slow unreadable cases: 5.3-8.1 s. Target 1-2 s NOT reached; full-strip
  fallback is the main slow path.
- Tested generations: only Base/Neo vintage layouts physically. DP/Platinum/XY/
  Sun & Moon/Sword & Shield/Mega Evolution layout parsing was tested only with
  catalogue composites, not physical cards. No real Scarlet & Violet, Mega
  Evolution, Japanese or sleeve/toploader photos exist in the workspace.
- Typecheck, lint, tests (209/209 in 19 files) and production build pass.
- Deployed to Preview only: https://gradevision-3o7zbz-preview.freebuff.site
  UI check on Preview: Blastoise auto-added; Charizard showed Uncertain marker;
  Needs review Delete, Clear All and Undo worked; Clear session button visible.
  Real camera loop, physical multi-card frames and phone speed remain unverified.

## Phase 2 — symbol library, symbol accuracy, speed, Preview checks (2026-12-22)

### Set-symbol recognition rebuild
- Built a local reference library from verified TCGdex symbol images with
  `scripts/build-symbol-library.mjs`: `public/symbol-library-en.json`.
  147 of 221 sets have a usable symbol mask (16x16 ink mask + aspect ratio).
  Missing: 74 sets, mostly sets with no symbol in TCGdex (`base1`, many newer
  promos/energy/McDonald's sets) or HTTP 404 / unsupported PNG (`sv06.5`, some
  Trainer Kits). These stay unknown; no fake symbol is used.
- New matcher (`src/lib/setSymbolRecognition.ts` + `symbolLibrary.ts`):
  - uses the 1400 px upright card canvas (not the 900 px display crop),
  - finds compact ink glyph groups in the era symbol area (left for SM/SwSh/SV/ME,
    right for classic/DP/Platinum/XY), merges nearby parts into one glyph,
  - normalises each glyph to a 16x16 mask and compares by mask overlap (IoU)
    with aspect gating, against the candidate sets only,
  - returns "unknown" below 0.45 overlap or below 0.08 margin.
  - The symbol still does NOT change ranking or add score. After ranking it is
    reported as supporting only when it agrees with the name/number/artwork
    leader; otherwise it is logged as unused/weak.
- Measured on the 26 benchmark images (20 composites + 6 real photos):
  - correct supporting symbol (agreed with the correct top card): 4 / 26
    (base2, swsh4, sm12, pl4 composites). On physical photos: 0 / 6.
  - incorrect forced symbol: 0 / 26 (wrong or ambiguous matches stay unknown).
  - unknown: 22 / 26 (6 / 6 physical).
  - confidence calibration is weak: correct supports scored 0.46-0.76, while
    some rejected/unknown glyphs also scored up to 0.75. The 0.45 threshold is
    therefore only a safety gate, not a calibrated probability.
  - DP/XY right-side layouts and tiny/blurred physical symbols usually stay
    unknown (number/symbol not segmented cleanly). This is still not a strong
    symbol classifier.

### Speed changes
- Fast single-card detection path: when one-card mode already has a clean
  foreground card, skip the Hough/quad passes. Composite detection dropped from
  about 800 ms to about 50-70 ms. Real photos with a busy background or case
  still need Hough (about 0.5-1.1 s).
- Number corner band narrowed from 750 px to 640 px per corner and the
  high-resolution number warp from 1800 px to 1400 px.
- Warm results (cloud desktop browser, Cardmarket skipped, not a phone):
  - composites average 3.39 s (20 images); readable fast composites 1.86-2.84 s;
    slow unreadable composites 5.2-7.5 s.
  - all 6 physical photos average 3.89 s; the four verified clear physical
    photos average 2.97 s (2.22-3.91 s).
  - first scan after page reload in this browser: about 6.5 s (models and HTTP
    cache warm). A truly cold first load (download ~66 MB) was not measured.
  - 1-2 s target still not reached.

### Final recognition benchmark (26 images)
- Exact printing top-1: 20/20 composites; 6/6 physical photos. False
  identification: 0/26 in this small sample.
- Automatic addition: composites 17/20 (7 verified + 10 uncertain); needs
  review 3/20 (c05 wrong read S8/102, c14 unreadable noise, c17 DP text/noise).
  Physical 6/6 automatic (4 verified + 2 uncertain); needs review 0/6.
- Collector number correct fraction: 7/20 composites; 4/6 physical.
- Test collection reality:
  - physical photographs: 6 labelled single-card photos (all English vintage
    Base/Neo layouts) + 6 unlabelled stress photos (card backs, piles, shelves).
  - catalogue composites: 20 single-card + 6 multi-card/ten-card, labelled.
  - synthetic images: none generated.
  - NOT available: 50 physical photos; any physical Diamond & Pearl, Platinum,
    HeartGold & SoulSilver, Black & White, XY, Sun & Moon, Sword & Shield,
    Scarlet & Violet or Mega Evolution photos; sleeve/toploader series; Japanese
    physical cards. No claim is made for those.
- Tests/checks: typecheck, lint, 213/213 tests (20 files), production build pass.
- Preview deploy: https://gradevision-3o7zbz-preview.freebuff.site
  UI checks on Preview:
  - uploaded DP1-1 Dialga composite -> Needs review with Confirm and Delete.
  - manual search inside review: "CRI 038" and "Phantump CRI038" both returned
    only Phantump, Chaos Rising 038/86; clicking it confirmed the card.
  - two review cards: count showed 2; Delete removed one; Clear All removed the
    rest and showed Undo; Undo restored one; Clear session button visible.
  - Manual search checks (dev browser): CRI 038, Phantump CRI038, Pikachu VMAX
    VIV 044, SV03 125, Blastoise 2/130, Mewtwo 51/108, Pikachu 70/111 each
    returned the exact single printing tested (1 result each).

## Phase 3 — collector-number stage, physical dataset status, speed (2026-12-22)

### Collector-number improvements
- Added a fast second number pass: tight contrast-stretched bottom-right
  corner (900 px wide, ~0.3-0.6 s), run only when the first corner band does
  not accept a number. It sits before the expensive full bottom strip.
- Extended compact slash-less repair for tiny vintage numbers where the slash
  vanishes: "70111" -> 70/111, "871130" -> 87/130, "4130" -> 4/130.
  These reads are marked `slashless` and are trusted only when a ranked
  catalogue candidate has the same local number and printed set total.
  A slash-less read that disagrees with every candidate is dropped as noise
  and stays unknown (for example a damaged "11130-" read was dropped).
- Trailing punctuation noise ("11130-") is rejected. Wrong full-fraction reads
  are still never auto-verified.

### Speed (warm models, cloud desktop browser, Cardmarket skipped, not a phone)
- Catalogue composites (20): average 3.42 s, median 2.37 s.
  14 readable/fast composites: average 2.28 s (1.82-2.83 s).
  6 hard/unreadable composites: average 6.06 s (4.85-7.51 s).
- Physical photographs (6): average 4.02 s, median 3.63 s.
  Four clear verified photos: average 3.00 s (2.29-3.81 s).
  Two hard photos (figurine background, tiny Neo number): 6.51 s, 5.61 s.
- First scan after page reload (fresh page state, HTTP cache warm, models
  initialised on that call): 4.85 s (c01) and 9.41 s (real-charizard-binder).
  A true cold browser-cache load (~66 MB models) was not measured.
- The 1-2 s target for clear cards is not reached. Clear cards are about
  2-3 s in this browser.

### Phase 3 recognition results (separate datasets)
Catalogue composites (20 single-card, not physical):
- Exact printing top-1: 20/20. False identification: 0 measured.
- Collector number correct: 9/20 (c02, c04, c06, c11, c12, c13, c15, c16, c20).
  Wrong number accepted: 1/20 (c05 read "S8/102" for 58/102; sent to Needs
  Review, not auto-added). No number: 10/20.
- Automatic add: 19/20 (9 verified + 10 uncertain). Needs Review: 1/20.
- Set symbol: 4/20 correct supporting (base2, swsh4, sm12, pl4), 0 forced
  incorrect, 16 unknown/weak. Symbols never changed ranking.

Physical photographs (6 labelled single-card):
- Exact printing top-1: 6/6. False identification: 0 measured.
- Collector number correct: 4/6 (2/130, 2/130, 4/130 slash-less, 4/130).
  Wrong number accepted: 0/6. No number: 2/6 (figurine photo, Neo Pikachu).
- Automatic add: 6/6 (4 verified + 2 uncertain). Needs Review: 0/6.
- Set symbol: 0/6 correct supporting, 0 forced incorrect, 6 unknown/weak.

Combined symbol result (26 images): 4 correct supporting, 0 incorrect forced,
22 unknown/weak. This remains a weak, conservative classifier.

### Physical benchmark organisation and missing coverage
- `public/benchmark/real/manifest.json` now lists the real physical photos and
  the missing generations. Physical labelled single-card photos: 6.
  Physical unlabelled stress photos: 6 (card backs, piles, shelves).
  Catalogue composites: 20 single-card + 6 multi-card composites, kept separate.
- Missing physical photos: no Diamond & Pearl, Platinum, HeartGold &
  SoulSilver, Black & White, XY, Sun & Moon, Sword & Shield, Scarlet & Violet
  or Mega Evolution physical cards. No Japanese physical cards, no formal
  lighting/angle matrix, no sleeve/toploader series. Target of 50 physical
  photos is not met. No accuracy claim is made for missing coverage.

### Mobile camera validation
- No real mobile device was available in this environment. Rear-camera
  selection, continuous loop reuse, duplicate prevention, focus/exposure
  recovery and real phone speed remain untested on hardware.

## Phase 4 — mobile camera preparation (2026-12-22)

No physical phone was available in this environment. No mobile camera results
were measured, so none are reported here. Desktop, physical-photo and composite
results above are unchanged and separate.

Code changes for phone reliability (not measured on a phone):
- Added an exact rear-camera (`facingMode: environment`) fallback before the
  basic camera fallback.
- Scanner now stops the camera stream on unmount. When the tab goes to the
  background, the in-flight scan is cancelled; returning uses the same live
  stream.
- A timed-out or failed scan clears the unchanged-frame signature so the same
  view can be retried.
- Reused one small canvas and lowered the quality sample from 480 px to 320 px
  for the live frame check, to reduce work per camera frame.
- Mobile preview uses a taller 3:4 frame; the Review count opens Needs review;
  the status badge shows a spinner while identifying.

Manual phone test procedure: [MOBILE_TEST_PROCEDURE.md](MOBILE_TEST_PROCEDURE.md).

## Phase 5 — iPhone OCR failure fix and diagnostics (2026-12-22)

### Reported real-iPhone failure (previous Preview build)
A real iPhone test of the previous Preview reported in Local Diagnostics:
OCR worker status Failed, model loading Failed, error "no available backend
found", and runtime error "wasm RangeError: Out of memory". The camera ran,
but cards were often wrong or sent to Needs Review, and scanning was slow.
That build loaded the 31 MB PP-OCRv6 small pair and 24 MB ORT WASM in a worker
with no memory circuit breaker. No physical iPhone was available in this
environment, so the Phase 5 fix is NOT verified on a real iPhone.

### Changes
- Phones (iOS, Android, or low-memory device) use PP-OCRv6 tiny det+rec
  (1.8 MB + 4.4 MB) instead of the 31 MB small pair. Desktop keeps small.
- Only one model pair is loaded. The worker is tried first; if it fails, the
  main thread is tried once with the same models. After that the Paddle engine
  stays failed (no reload on each camera frame) and card reading uses
  Tesseract.js free OCR. Local Diagnostics has a safe "Retry OCR engine" button.
- Number OCR predict calls run one at a time.
- Phones use one Tesseract worker per language instead of four, and camera
  frames are captured at 1600 px instead of 2400 px.
- Local Diagnostics now shows: device profile, worker attempt, runtime/backend,
  model loading, recovery attempts, memory-failure flag, number OCR reads,
  OCR error text, and last scan duration.
- Diagnostics query override `?ocrProfile=mobile` allows the compact profile to
  be tested on desktop. It does not replace real phone testing.

### Desktop Preview tests of the compact (mobile) profile (not real iPhone)
Tested on the deployed Preview in the cloud desktop browser with
`?ocrProfile=mobile`:
- Engine load in worker: about 3 s; model 1.8 MB det + 4.4 MB rec.
- Real physical Charizard binder photo (1400 px, upload): identified as
  Charizard, Base Set 2 4/130. Added as Uncertain because tiny OCR did not
  confirm the number. Scan 8.33 s (number OCR last read 1.37 s). Desktop small
  model on the same photo: verified in 5.67 s.
- Failure path with model downloads blocked: worker and main thread each
  attempted once, status became "Failed — free OCR fallback active", recovery
  attempts and error text appeared. The card was still read by Tesseract and
  added with the amber Uncertain marker, not verified. Second scan made no new
  model requests (4 total from the first attempt). Tapping "Retry OCR engine"
  after restoring downloads returned the engine to Ready (Web Worker).
- These are desktop timings for the compact profile. They are not iPhone
  timings.

### Identification safety
- Verified still requires name/number/artwork rules with the exact printing;
  a collector number that disagrees with the candidate blocks verification and
  goes to Needs Review. Missing number with a clearly read name stays medium
  confidence (Uncertain marker), never verified.
- Set symbol remains supporting evidence only.

### Real iPhone results
None measured in this environment. Follow the OCR section in
MOBILE_TEST_PROCEDURE.md on your iPhone and record the Diagnostics rows.

## Phase 6 — stale-frame guard and stricter candidate evidence (2026-12-22)

### Pipeline audit findings
- Scan flow: camera frame -> detect/warp -> OCR (Paddle number + Tesseract
  name/number) -> TCGdex catalogue lookup -> ranking/verification -> auto-add.
- Each continuous scan already ran one at a time, but a result could be added
  after the presented card had changed while OCR was running. The old frame's
  result then looked like a stale card.
- Candidate scoring gave visual similarity a large weight. A visual-only
  candidate could be medium confidence and could be shown as best in review
  (for example an unrelated card such as Erika's Maids against a Ninetales
  photo).
- Automatic uncertain additions allowed an exact-number match even when the
  OCR name disagreed.
- Catalogue is TCGdex live data with full per-language lists cached in memory
  and card details/sets cached. There is no separate local full-card database.
  BoosterLab data was not accessible in this workspace, so it was not reused or
  compared. TCGdex remains the source of truth.
- Bulk Scan still analyzes one photo as one card. Multi-card photo analysis
  exists in Multi-card Scan (1-10 cards, separate crops) but was not merged
  into Bulk Scan in this phase.
- Detection of digital game interfaces/screens as cards was not solved. It
  remains a known gap.

### Changes
- Every scan now carries a unique scan id and frame id (shown in Local
  Diagnostics as "Last scan / frame ID").
- Stale-frame guard: after OCR finishes, the live camera image is compared
  with the captured frame. If the view changed a lot (new card or empty view),
  the result is discarded and the new frame is scanned. No old card is added
  after a new card appears.
- Visual-only candidates cannot outrank name/number evidence: candidate score
  is capped when a visual match has low name score and no strong number match.
- Automatic uncertain add no longer accepts an exact number when a card name
  was read and disagrees with the candidate.
- A clearly read name that disagrees with the top candidate adds a hard
  conflict, so the card goes to Needs Review and is not verified.
- The scan/frame id and the stricter checks are active on Preview.

### Measured checks (desktop Preview, uploads, not iPhone)
- Physical Charizard binder photo -> Charizard, Base Set 2 4/130, verified
  (frame 1, Ready Web Worker).
- Composite c11 -> Pikachu, Base Set 2 87/130, verified in 2.43 s (frame 2).
- No real-iPhone run was available. Recognition of the reported iPhone cases
  (Fletchling, Riolu, Quilava, Ninetales, Reshiram) was not re-tested here.
- Typecheck, lint, 213 tests and production build pass.

## Bulk Scan multi-card flow (Phase 7, 2026-12-22)

Audit findings:
- Bulk Scan used the single-card ScanPage/IdentifyPage flow. One photo produced one card result and saved the full photo as the entry image.
- `multiScan.ts` used one OCR cache key (`reading-v2`) for every card in a photo. Card 2..N reused card 1's OCR reading. The key is now per detected card (`reading-v3:<index>:<detectionId>`).
- No bulk batch result model, per-card crop display, removal, correction or duplicate guard existed.

Changes:
- Bulk Scan now sends the photo to `analyzeSinglePhoto` (up to 10 cards), shows progress (detecting, crops, identifying card X of N, finalising), and renders one result row per detected card with its own crop, catalogue artwork, name, set, number, language and confidence status.
- Verified exact printings auto-add from the card crop. Uncertain and needs-review cards stay visible and need a user action. Auto-add is guarded by a photo fingerprint + card index + detection id + candidate key, so the same card twice in one photo adds two copies while reprocessing the same photo does not add them again. Older photo results are discarded by a generation counter.
- Users can accept a candidate, add as Uncertain, search the catalogue to correct a card, remove a false detection, remove an added card, add all verified cards, and see detected / identified / added / left-for-review counts.

Synthetic tests (`src/tests/bulkBatch.test.ts`, 12 tests): one card, two side by side, four grid, close cards, rotations, overlap review, poor light, non-card object, one good + one difficult card, same card twice, conflict blocking, false-detection removal. These test the batch rules, not camera or OCR recognition.

Preview checks:
- `composite-multi-3.jpg` (synthetic catalogue collage, 3 cards): detected 3, identified 3 (Charizard Base Set 2 4/130, Blastoise 2/130, Mewtwo 10/130), 0 auto-added (all Uncertain), 3 left for review, each with its own crop. Processing time about 48 s in the VM cloud browser with three real OCR passes. The detected names/numbers match the collage cards.
- Real-photo and iPhone checks: see final report. Desktop tests do not verify iPhone camera behaviour.

## Phase 8 — Bulk Scan speed and accuracy audit (2026-12-22)

### Profiling method

Profiled the production pipeline modules in the cloud VM browser through the Vite dev
server (`analyzeSinglePhoto`, with per-card `passTimingsMs` and direct PaddleOCR
pass timings). Times below are browser wall time in this VM, not an iPhone.
The Preview UI numbers are from the deployed Preview in the same cloud browser.

### Where the 48 s / 3-card time was spent (before)

`composite-multi-3.jpg` (synthetic catalogue collage), same VM browser, before any
Phase 8 change:

| Stage | Measurement |
| --- | --- |
| Card detection | 502 ms for 3 cards (debug `DETECT_MS`) |
| Perspective / crops | 311–343 ms per card (built unused single-card scan zones) |
| OCR | 3.40 s, 10.78 s, 13.13 s per card (3-card total 15.4 s cold / 15.6 s warm) |
| Catalogue + artwork | 0.57–1.28 s per card when warm; 2.6–4.6 s per card after a cold page reload |
| Verification / Cardmarket enrichment | under 0.3 s in the profile runs |
| Result rendering | not separately measurable; results render in the same UI update after the last card |
| PaddleOCR passes | corner band 1.0–1.4 s, tight deep-right 0.4 s, full bottom band 2.2–3.1 s, serialized on one engine queue |
| Tesseract number fallback | about 5–10 s per card when PaddleOCR did not accept a number |

The actual bottleneck was **OCR, not detection or rendering**: PaddleOCR read the
composite numbers as `4130*`, `20130*` and `101130*` (slash missing or read as `0`/`1`,
trailing `*`). The compact slash-less parser only matched digits at the end of the
line, so it rejected these reads, and every card that missed ran the full Tesseract
number fallback. One card also accepted a bogus bare `766` from `76 6`, which stopped
the later Paddle crops early.

### Changes

- `collectorNumber.ts` / `cardReader.ts`: compact slash-less parser strips trailing
decoration (`*`, `★`) and splits at the printed 3-digit set total. When the slash was
read as `0` or `1`, both plausible local numbers are kept (`localId` plus
`alternatives`, e.g. `101130` -> `101` or `10`). Low confidence is still rejected.
- `ocrParse.ts` / `identify.ts` / `collectorNumber.ts`: alternative local numbers are
used in number search, candidate scoring, total checks and slash-less agreement, so
catalogue + name + artwork evidence must resolve the ambiguity. The verifier still
requires a high-confidence, matching name, matching number + total and artwork.
- `cardReader.ts`: pure-digit bare numbers without a set total no longer enter the
accept/conflict pool (they were always rejected later). PaddleOCR stages only stop
when a complete number (with total) is accepted, so a bare fragment cannot hide a
better deep crop.
- `multiScan.ts`: removed the unused `prepareCardCanvas` work from multi-card crops
(light finish hint only). Concurrency is now 3 cards on desktop and 1 card on phones
(was up to 4 on all devices; PaddleOCR predictions are serialized). Per-card OCR
cache keys stay `reading-v3:<index>:<detectionId>`; no card reuses another card's
reading. Added `AbortSignal` support so a cancelled batch stops scheduling cards.
- `paddleOcr.ts` / `ScanPage.tsx`: `warmPaddleOcr()` preloads the shared engine when
the camera starts; a failed load still stays failed until the Diagnostics retry.
- `BulkScanPage.tsx` / `BulkBatchResults.tsx`: cancel button during processing, the
same `AbortController` cancels the batch, and "Session cards" shows the real session
entry count even when the duplicate guard blocks an auto-add.
- Tests: `src/tests/bulkPerformance.test.ts` (6 pure regression tests for compact
slash-less numbers, alternative resolution and concurrency limits). Total suite:
231 tests in 22 files.

### Before / after (same VM browser, `composite-multi-3.jpg`, 3 cards)

| | Before | After |
| --- | --- | --- |
| Total, warm | 15.6 s (15.4 s cold) | 7.7–7.9 s |
| Total after cold page reload (catalogue cold) | not measured | 10.2 s |
| Card 1 OCR | 3.06–3.40 s | 2.7 s |
| Card 2 OCR | 10.71–10.78 s | 5.1–6.2 s (shared Paddle queue) |
| Card 3 OCR | 13.13–13.57 s | 4.4–5.1 s |
| Crop prep per card | 311–343 ms | 147–205 ms |
| Result | 0 verified, 3 uncertain | 3 verified |
| Exact top-1 printing | 3/3 top names matched, no number accepted | 3/3 verified (Charizard 4/130, Blastoise 2/130, Mewtwo 10/130) |

Deployed Preview UI (upload through Bulk Scan, cloud browser):
- `composite-multi-3.jpg`: 15.9 s from upload to results, 3 detected, 3 identified,
  3 added as Verified, 0 left for review. Previously about 48 s and 0 added.
- `real-charizard-binder.jpg`: first upload 15.0 s (cold page), 1 detected, 1 Verified,
  1 added; duplicate re-upload after Retake 4.3 s, 1 detected, 0 auto-added, button
  "Add verified Charizard" shown, session kept 1 card.

### Real single-card photos (physical photographs, dev VM browser, warm)

All six labelled physical photos in `public/benchmark/real/manifest.json`:

| Photo | Expected | Result | Time |
| --- | --- | --- | --- |
| real-charizard-binder.jpg | base4-4 | verified Charizard, Base Set 2 4/130 | 5.05 s |
| real-blastoise-case.jpg | base4-2 | verified Blastoise, Base Set 2 2/130 | 3.35 s |
| real-blastoise-dark.jpg | base4-2 | verified Blastoise, Base Set 2 2/130 | 3.03 s |
| real-mewtwo-figurine.jpg | base4-10 | verified Mewtwo, Base Set 2 10/130 | 3.34 s |
| real-pikachu-neo-genesis.jpg | neo1-70 | verified Pikachu, Neo Genesis 70/111 (slash-less `70111`) | 2.07 s |
| real-charizard-upside-down.png | base4-4 | verified Charizard, Base Set 2 4/130 | 3.65 s |

Exact top-1 printing: 6/6. Verified: 6/6. In this run the corner band read `70111`
for Pikachu and the compact parser accepted it because the name, total and artwork
agree. Pikachu 70/111 was in Needs Review in the earlier Phase 6 table.

### Synthetic multi-card catalogue composites (not real photos)

| Image | Layout | Detected | Exact top-1 | Verified | Uncertain / review / unidentified | Time |
| --- | --- | --- | --- | --- | --- | --- |
| composite-multi-3.jpg | 1 row, 3 cards | 3/3 | 3/3 | 3 | 0 / 0 / 0 | 7.9 s |
| composite-multi-4.jpg | 2x2 grid | 4/4 | 3/4 | 2 | 2 / 0 / 0 | 18.8 s |
| composite-multi-5.jpg | 5 cards, mixed eras | 5/5 | 5/5 | 2 | 1 / 2 / 0 | 16.6 s |
| composite-multi-6.jpg | 6 cards, mixed eras | 6/6 | 6/6 | 3 | 3 / 0 / 0 | 20.0 s |
| composite-multi-8.jpg | 3+3+2 grid | 8/8 | 8/8 | 5 | 2 / 1 / 0 | 20.3 s |
| composite-ten-cards.jpg | 2 rows of 5 | 10/10 | 9/10 | 6 | 3 / 0 / 1 | 36.7 s |

Notes: `composite-multi-4` card 2 is expected `lc-3` but the top candidate was
`base4-4` (same Charizard artwork, Base Set 2) and stayed Uncertain, not verified.
`composite-ten-cards` card 2 (expected Blastoise `base4-2`) was Unidentified with a
wrong top candidate; it was not verified. No wrong printing was verified in these
runs. All composites are catalogue images on plain backgrounds, not physical photos.

### Real multi-card photographs (unlabelled stress set)

These are real physical photographs in `public/benchmark/real/stress`, but they are
unlabelled, heavily overlapped, rotated, in sleeves/cases, with glare and hands in
frame. Exact expected printing counts are not labelled.

| Photo | What is visible | Detected | Result | Time |
| --- | --- | --- | --- | --- |
| px-8811594.jpg | 2 cards on a shelf, strong glare | 2 | 1 Uncertain Charizard-GX, 1 Unidentified | 17.3 s |
| px-9343494.jpg | 2 cards in hand, rotated | 3 | all Unidentified (1 extra detection) | 17.1 s |
| px-9661252.jpg | about 4 fanned cards in hand | 2 | 1 Needs review, 1 Unidentified (2 fanned cards missed) | 13.4 s |
| px-9661254.jpg | 4 overlapping cards on wood table | 3 | 1 verified Base Set 2 Charizard 4/130, 2 Unidentified | 22.4 s |
| px-9661256.jpg | cards in sleeves on white table | 2 | all Unidentified (overlapped cards missed) | 14.9 s |
| px-37743085.png | pile of card backs | 0 (fallback one whole-frame check) | Unidentified, no card guessed | 12.2 s |

These results show the remaining real-world gap: heavily overlapped, rotated or
glared physical cards are often missed by detection or not read by OCR. They stay
visible for manual correction and are never auto-verified by guesswork.

### Remaining limitations

- No physical iPhone or Android test was done. Mobile concurrency, memory, camera
  responsiveness and real phone speed are unverified on hardware; the desktop VM
  browser timings above are not iPhone timings.
- Composite images are synthetic catalogue collages and are not proof of physical
  multi-card performance. Real multi-card photos in this workspace are the hard
  unlabelled stress set only.
- Fanned/overlapping cards can be missed by detection, and rotated cards in hand can
  get wrong crops or extra detections. Nine of the ten cards in the synthetic
  ten-card composite were exact top-1; one was wrong.
- When PaddleOCR misses a tiny collector number, the Tesseract number fallback is still
  slow (several seconds per card). Cards where PaddleOCR reads the number take about
  1.5–3 s for the OCR stage; fallback cards take longer.
- Slash-less numbers can be ambiguous (`101130` -> `10/130` or `101/130`). The scanner
  keeps both and requires catalogue + name + artwork to resolve; it does not guess
  when evidence disagrees.
- Symbol recognition remains a weak supporting check. Catalogue data is still TCGdex;
  no BoosterLab dataset was available in this workspace.

### Verification

- TypeScript (`tsc --noEmit -p tsconfig.app.json`): pass.
- Lint (`eslint .`): pass.
- Tests (`vitest run`): 231 passed in 22 files (new `bulkPerformance.test.ts` has 6 tests).
- Production build (`vite build`): pass, normal large-chunk warning only.
- Preview deployment only; Production was not deployed.

## Phase 9 — Physical multi-card detection

### Detection-only measurements on the six physical stress photos (dev VM browser)

Detection runs on the 900 px working image; times exclude OCR. "Actual cards" are the visible card faces assessed by eye. These photos are unlabelled hard cases, not a labelled physical test set.

| Photo | Actual card faces | Old detected (correct / false) | Phase 9 detected (correct / false) | Correct crops now | Notes |
| --- | --- | --- | --- | --- | --- |
| px-37743085.png | 0 faces (pile of card backs) | 1 fallback (0 / 1) | 1 (0 / 1) | 0 / 1 | Card-back pile still gives one non-face crop; OCR returns unidentified. |
| px-8811594.jpg | 2 cards on stand | 2 (2 / 0, minor neighbour intrusion) | 2 (2 / 0) | 2 / 0 | Both cards now tight; left glare card kept via three strong sides plus density exception; stand false positive removed by confidence filter. |
| px-9343494.jpg | 2 cards in hand | 3 (1 / 2 fragments) | 2 (2 / 0) | 2 / 0 | Both rotated cards full; phantom hand/background quad removed. |
| px-9661252.jpg | 4 fanned cards | 2 (1 / 1 merged) | 1 (1 / 0) | 1 / 0 | Base Set front card correct; 3 fanned inner cards still missed, merged duplicate rejected. |
| px-9661254.jpg | 4 overlapped cards | 3 (1 / 2) | 1 (1 / 0) | 1 / 0 | Front Base Set 2 card correct; 3 overlapped left cards still missed, duplicate/merged quads rejected. |
| px-9661256.jpg | 4 cards in sleeves | 2 (0 / 2 wrong) | 1 (1 / 0) | 1 / 0 | Front Base Set Charizard full card now detected correctly (2S opposite short edges, white-table foreground exception); other 3 missed. |

Totals across the six photos: correct detected cards 5 -> 7; false detections 8 -> 1. Hedged limitation: 6 of 11 actual card faces still missed, mostly fan/overlap inner cards; the one card-back photo still yields one non-face crop. Detection times 0.37–0.71 s per photo (old detector 0.4–1.8 s).

### Full-pipeline run on the six stress photos (OCR, skipCardmarket, warm dev VM browser)

| Photo | Cards detected | Correct identification | Result (top candidate / status) | Total time |
| --- | --- | --- | --- | --- |
| px-37743085.png | 1 | 0 | unidentified | 12.3 s |
| px-8811594.jpg | 2 | 0 | left unidentified; right unconfirmed Prism Tower (wrong) | 13.2 s |
| px-9343494.jpg | 2 | 0 | left needs-review Charizard McDonald's 2024 1/15 (wrong); right unidentified | 13.3 s |
| px-9661252.jpg | 1 | 0 | needs-review Charizard McDonald's 2024 1/15 (wrong) | 6.9 s |
| px-9661254.jpg | 1 | 1 | uncertain Charizard Base Set 2 4 (correct, unconfirmed) | 4.0 s |
| px-9661256.jpg | 1 | 0 | needs-review Charizard McDonald's 2024 1/15 (wrong) | 6.9 s |

Correct identifications: 1/7 detected crops (uncertain, Base Set 2 4/130); 0 verified. OCR identification on these hard photos remains unreliable (glare, rotation, sleeve reflections, tiny text). The 1252/1254/1256 photos produced a wrong "McDonald's Collection 2024 1/15" candidate shown only in review, never auto-verified.

### Synthetic composite detection regression (not physical photos)

The detection layer alone finds the exact card count on every synthetic composite: multi-3 3/3, multi-4 4/4, multi-5 5/5, multi-6 6/6, multi-8 8/8, ten-cards 10/10, all via foreground components, 0.40–0.50 s each. Full OCR pipeline timings for composites were not re-run in Phase 9; Phase 8 full-pipeline results above remain the last full run and the detection stage is unchanged for these images (sources still foreground).

### UI and debug mode

- `?debug=detect` or the header Debug mode button shows all detected numbered boundaries, every individual crop with source/score/angle/size/partial tag, and the detection debug log.
- When overlapping or unclear candidates are dropped or boundaries are unreliable, the result page shows a visible warning with Retake the photo, while preserving every detected card below.
- Detected cards with only part visible (inferred side or clipped at the frame edge) get a "Partially visible" badge and note that missing text is not guessed.
- Tested in the Preview dev page by uploading `px-9661256.jpg`: debug panel showed overlay + 1 crop, warning had retake button, no partial badge on the full front card.

### Phase 9 verification

- TypeScript (`npx tsc --noEmit -p tsconfig.app.json`): pass.
- Lint (`npm run lint`): pass.
- Tests (`npm test -- --run`): 234 passed in 23 files (new `cardDetectPhase9.test.ts`, 3 tests).
- Production build (`npm run build`): pass, normal large-chunk warning only.
- Preview deployment only; Production was not deployed.
- No physical iPhone/Android test was done; all timings are from the desktop VM browser.

## Phase 10 — Assisted multi-card scanning, card backs and manual crop

### What changed

- Automatic face detection was **not** replaced or loosened. The Phase 9 hybrid detector (Hough + foreground/topology candidates) stays as the automatic layer; changing thresholds did not recover the fanned/overlapped inner cards reliably.
- Added a separate card-kind classifier (`src/lib/cardKind.ts`): **face**, **back**, **unknown**. A crop is classified as **back** only when it has a blue field with warm/orange logo fields at both top and bottom, low warm colour in the middle band, and high overall vividness. Card backs short-circuit before OCR and catalogue matching, get status `card-back`, zero candidates and no reading. The classifier was checked on every detected crop from the six stress photos, six single-card real photos and six synthetic composites (53 crops total): only the `px-37743085` card-back crop classified as back; all face crops, including the blue Charizard front in the ten-card composite, stayed face.
- Added **assisted manual cropping** inside Bulk Scan (`CardCropEditor.tsx`): full original photo, draw a rectangle or move the four quadrilateral corners (touch pointer events, corner selection, fine nudge arrows), rotate the crop left/right in 90° steps, live warped card preview, confirm through the same `analyzeDetectedCard` path via `analyzeManualCard`, or cancel processing without closing the editor. The editor locks page scrolling while open.
- A manually confirmed crop is appended as a **Manual crop** item in the existing batch; other batch cards are preserved. It gets its own image, OCR, candidates, status and cache key, and goes through card-back classification first.
- `card-back` UI was added to Bulk Scan and single-photo results: a “Card back · not identified” badge and message, with no add, suggestion, search or correction actions that could assign a front-face card.

### Automatic detection on the same six physical photos (unchanged from Phase 9, plus card kind)

| Photo | Actual visible cards | Automatic result | Correct / false detections | Total pipeline time (Phase 10, skipCardmarket) |
| --- | --- | --- | --- | --- |
| px-37743085.png | 1 pile of card backs (0 faces) | 1 crop classified **card-back**, 0 candidates, no OCR/guess | 0 faces / 0 false faces (card back now correct) | 0.60 s |
| px-8811594.jpg | 2 card faces | 2 detected faces; both unidentified (one unconfirmed Prism Tower candidate) | 2 / 0 | 13.44 s |
| px-9343494.jpg | 2 card faces | 2 detected faces; 1 needs-review wrong Charizard McDonald's 2024, 1 unidentified | 2 / 0 | 13.02 s |
| px-9661252.jpg | 4 fanned faces | 1 detected face; needs-review wrong Charizard McDonald's 2024; 3 missed | 1 / 0 | 7.27 s |
| px-9661254.jpg | 4 overlapped faces | 1 detected face; uncertain Charizard Base Set 2 4/130 (correct, unconfirmed); 3 missed | 1 / 0 | 3.79 s |
| px-9661256.jpg | 4 sleeved faces | 1 detected face; needs-review wrong Charizard McDonald's 2024; 3 missed | 1 / 0 | 6.59 s |

- **Automatic face detections: 7 correct, 1 false (the card-back pile was previously counted as a false face), 9 of 16 visible faces missed** (3 inner cards each in 1252, 1254 and 1256). Automatic identification: 1 of 7 detected faces correct and unconfirmed (Base Set 2 4/130), 6 wrong/unidentified. No automatic recovery is claimed for hidden or overlapped inner cards.
- Card-back handling: `px-37743085` went from 1 unidentified face after 12.3 s to **1 card-back, 0 candidates, 0.60 s**. Manual-crop pipeline on the same card back also returned `card-back` in 0.20 s.
- Synthetic regression (detection-only): multi-3 3/3, multi-4 4/4, multi-5 5/5, multi-6 6/6, multi-8 8/8, ten-cards 10/10, all classified `face`, 0.45–0.63 s each. No synthetic detection regression.

### User-assisted manual crop results (separate from automatic)

- **Correct manual crop: 1 of 1 tested.** `px-9661252` leftmost Charizard V card (one of the 3 automatically missed cards) was cropped with an approximate source quad `[(424,656),(552,528),(704,752),(592,888)]` through `analyzeManualCard`: the warped crop clearly showed the Charizard V title and card body (with a small sleeve/hand edge). It took 8.44 s and returned `unidentified`; no card was guessed or verified (a wrong Banette review candidate was not confirmed). It was not OCR-identified.
- **Incorrect manual crops: 0** in this limited test (one crop only; this is not a broad accuracy measurement).
- The two manual crops tested (one missed face and one card back) both produced valid crops and neither was auto-assigned a Pokémon card. Manual cropping recovers a **usable card image** for review/search; OCR on the rotated, overlapped physical card remained unidentified.

### Mobile UI and cancellation (browser simulation, no physical phone)

- **Deployed Preview, 375×812 viewport:** Bulk Scan card-back upload `px-37743085.png` completed in 2.06 s including upload; result showed `Card back · not identified`, counts `1 detected / 0 identified / 0 added / 1 left for review`, with 0 suggestion/add buttons and 1 “Crop missing card” button.
- **Deployed Preview, manual editor:** at 375×812 the editor filled 375×812 with a 50 px corner handle (68 px at 500 px viewport), and rotate/nudge controls present. Dragging a corner with pointer input changed the live preview and page `scrollY` did not change (640 → 640).
- **Cancel:** after Confirm, Cancel processing kept the editor open, cleared the processing state, showed “Processing cancelled. Your crop is still here.”, re-enabled Confirm and preserved the current crop. Confirming again added the manual crop as Card 2 while preserving Card 1 (final counts: 2 detected, 0 identified, 0 added, 2 left for review).
- **Dev browser, 375×812:** synthetic touch PointerEvents moved a corner and updated the preview; handle hit area measured about 74 px; rotating showed `Rotation 90° right`; nudge changed the quad; Confirm appended a manual item while keeping the existing detected card.
- **Limitation:** no physical iPhone/Android hardware was available; touch was verified with synthetic PointerEvents and desktop mouse at the iPhone viewport. Cancelling stops the editor wait immediately and discards the result, but an already-started OCR worker call may finish in the background. No auto-add of verified manual crops was added; manual cards stay in the batch for review/add like other cards.

### Phase 10 verification

- TypeScript (`npx tsc --noEmit -p tsconfig.app.json`): pass.
- Lint (`npm run lint`): pass.
- Tests (`npm test -- --run`): 241 passed in 24 files (new `src/tests/cardKind.test.ts`, 7 tests for card-back features, manual crop geometry/detection and bulk card-back/manual-index handling).
- Production build (`npm run build`): pass, normal large-chunk warning only.
- Preview deployment only; Production was not deployed. Preview URL: `https://gradevision-3o7zbz-preview.freebuff.site`.

## Phase 11 — Real-photo OCR diagnosis and conditional fallbacks

Starting commit: `330a96b75756ff4f8b95ca2f009151a40eb51b41`. No scanner/UI redesign, no new model, no paid API, and no verification threshold was lowered.

### Diagnosis on the real images

- **Tesseract title reads** failed on real photographs: sleeve reflections, low contrast, rotation and glare gave garbage lines (`"chormsieon"`, `"labiur a"`, `"rom charaseteon"`, `"ie Charizard ex"`). Tesseract was not reading the correct title on most physical crops before matching was touched.
- **PaddleOCR title reads** on the same crops were accurate: manual Charizard V crop `"CharizardV" [99%]`, real singles `"blastoise"`, `"charizard"`, `"mewtwo"`, `"pikachu so hp"`, `px-9343494` left `"CharizardG" [100%]` and the hidden-fates card `"Charizard"`.
- **Collector numbers**: `px-9661254` read `4/130★` at 95%. `px-8811594` right card reads `SV49/SV94` only in a wide full-bottom Paddle band (2200 px); a 1200–1800 px strip read `SV49/5V94`. `px-9661252` Base Set 2 `4/130` is visible but tiny/blurred near the bottom edge and still cannot be read reliably. `px-9661256` bottom-right is optically blurred/overexposed; the number is not resolvable in the photo. `px-9343494` left number is hidden; right title is clipped by the detected crop. These are capture limits, not threshold failures.
- **Japanese/English**: the physical stress set is English except one inner Japanese card in `px-9661252` (わるいリザードン); it is overlapped and was not among the detected crops, so no physical Japanese OCR accuracy is claimed. Japanese OCR path is unchanged.
- **Card backs**: `px-37743085.png` is still classified `card-back` with no OCR and no candidates.

### Preprocessing and matching changes

- **Conditional Paddle title fallback** (`cardReader.ts`): run a targeted title-strip Paddle read only when Tesseract title is missing/not accepted, confidence < 75, or the line has suspicious characters/too many words. Clean synthetic cards skip it. Added `titleNeedsPaddleFallback` and `readPaddleTitle`.
- **Glued suffix cleaning** (`ocrParse.ts`): splits `CharizardV` → `Charizard V`, `PikachuVMAX` → `Pikachu VMAX`, `CharizardGX` → `Charizard GX`, and glued lowercase `ex`.
- **Truncated GX repair** (`cardReader.ts`): adds a `GX` query for a trailing `G` read (`CharizardG` / `Charizard G`). Catalogue validation decides whether such a card exists, so no name is invented.
- **Form-suffix specificity** (`ocrParse.ts`): when the leading OCR title has an explicit form suffix (`V`, `VMAX`, `VSTAR`, `GX`, `ex`, `BREAK`, …), a candidate without that suffix is capped, so plain `Charizard` cannot beat `Charizard V` through a generic fallback query.
- **Wide-bottom collector-number fallback** (`cardReader.ts`): after normal corner/deep/full bottom passes fail, a full-width bottom band at 2200 px is read with Paddle. Tested widths: 1200, 1500, 1800 and 2200 px; only 2200 px read `SV49/SV94` reliably.
- **Name-pool shortlist** (`identify.ts`): when no reliable collector number was read, always shortlist up to 24 candidates from the name pool by artwork (expanded from only 8 when the visual index was short), then fetch missing details for the top 10. 24 was chosen because comparing all 170 took over 100 s.
- **Consistent scoring weights** (`ocrParse.ts`): one weighting scheme for visual and unvisualized candidates (name 0.42, number 0.36, language 0.03, set 0.05, rarity 0.02, artwork/visual 0.12, exact-number bonus 0.05). Missing artwork uses neutral 0.5; a candidate with real artwork above 0.5 now outranks an otherwise equal unvisualized candidate. Full text match still scores >0.95 and the messy Charizard ex read still scores >0.9.
- **Same-artwork reprint guard** (`multiScan.ts`): when no collector number was read and another same-name printing has artwork within 0.06 (and ≥0.4), the card stays `needs-review` with no auto-selected key instead of being auto-added as uncertain.

### Final real single-card measurements (physical photos; dev VM browser, skipCardmarket)

| Photo | OCR name correct | Collector number read | Top-1 card match | Status | Time |
| --- | --- | --- | --- | --- | --- |
| real-blastoise-case.jpg | yes (`blastoise`) | `2/130` | Blastoise · Base Set 2 2 | verified | 5.01 s |
| real-blastoise-dark.jpg | yes (`blastoise`) | `2/130` | Blastoise · Base Set 2 2 | verified | 4.92 s |
| real-charizard-binder.jpg | yes (`charizard` in queries; raw line had `charmeleon`) | `4/130` | Charizard · Base Set 2 4 | verified | 4.72 s |
| real-charizard-upside-down.png | yes (`charizard`) | `4/130` | Charizard · Base Set 2 4 | verified | 5.33 s |
| real-mewtwo-figurine.jpg | yes (`mewtwo`) | `10/130` | Mewtwo · Base Set 2 10 | verified | 4.13 s |
| real-pikachu-neo-genesis.jpg | yes (`pikachu so hp`) | none (Paddle read 70/110, rejected) | Pikachu · Neo Genesis 70 | uncertain | 2.79 s |

- OCR name accuracy: **6/6 (100%)** (correct card name present in the OCR reading/queries).
- Collector-number accuracy: **5/6 (83.3%)**; Pikachu number was not reliably read.
- Exact top-1 card match: **6/6 (100%)**, including Pikachu Neo Genesis 70.
- Verified **5/6 (83.3%)**, uncertain **1/6 (16.7%)**, needs-review **0/6**, unidentified **0/6**.
- Processing time range **2.79–5.33 s**, average **4.48 s** (desktop VM browser; includes Paddle title fallback on some photos).
- Phase 10 baseline on the same six singles: 5 verified / 1 uncertain; no identity regression, times about 1–2 s longer on hard titles.

### Final stress-photo measurements (physical photos, automatic detection, skipCardmarket)

| Photo | Detected | Final result | Time |
| --- | --- | --- | --- |
| px-37743085.png | 1 card back | `card-back`, no candidates | 0.60 s |
| px-8811594.jpg | 2 faces | left `unidentified`; right **verified** Charizard-GX · Hidden Fates Shiny Vault SV49 (`SV49/94`, score 0.94) | 15.42 s |
| px-9343494.jpg | 2 faces | left `uncertain` top Charizard-GX · Hidden Fates Shiny Vault SV49 (score 0.75, visual 0.76, no number); right `unidentified` | 19.89 s |
| px-9661252.jpg | 1 face (front Base Set 2 card) | `needs-review` top Charizard · Base Set 2 4 (score 0.73, visual 0.58; same-artwork reprint guard) | 10.43 s |
| px-9661254.jpg | 1 face | **verified** Charizard · Base Set 2 4 (`4/130`, score 0.98) | 5.13 s |
| px-9661256.jpg | 1 face | `needs-review` top Charizard · Dragon 100 (score 0.73, visual 0.54; wrong/low candidate, no auto-select) | 10.48 s |

- Among **7 automatically detected face crops** across the five face photos: verified **2/7 (28.6%)**, uncertain **1/7 (14.3%)**, needs-review **2/7 (28.6%)**, unidentified **2/7 (28.6%)**. Correct top-1 card (including uncertain/needs-review) **4/7 (57.1%)**: 881 right, 934 left, 1252 front, 1254. The 1256 top candidate is wrong and is shown only for review.
- Against all **16 visible card faces** in the six-photo set: 2 verified (12.5%), 1 uncertain, 2 needs-review, 2 unidentified; **9 inner/hidden faces were not automatically detected**, unchanged from Phase 10. No partially hidden card is claimed as detected.
- Card-back handling remains correct: 1/1 pile classified `card-back`, 0 false faces.
- Hard cases take **10–20 s** on the desktop VM because Paddle number/title calls are serialized; mobile tiny profile and model assets are unchanged, and no physical phone timing was measured.

### Manually cropped Charizard V (exact Phase 10 quad)

- Quad `[(424,656),(552,528),(704,752),(592,888)]`, rotation 0, from `px-9661252.jpg`.
- OCR name: **recovered** — Paddle title `"CharizardV" [99%]` → `Charizard V` (query `charizard v`). Tesseract still failed on the rotated/sleeved crop.
- Collector number: **not readable** in the crop (none in the quad/number zone), so status is `needs-review`; no verification threshold was lowered.
- Top candidates are now Charizard V printings: SWSH Black Star Promos SWSH050 (0.71, visual 0.34) and Champion's Path 79 (0.70, visual 0.32), followed by Brilliant Stars 017, Crown Zenith 018, Darkness Ablaze 19. The correct card **name/form exists in the catalogue** (many Charizard V printings), but the **exact printing remains unresolved** from this crop without the collector number; no auto-selection or price is claimed.
- Time: **11.8 s** (including catalogue lookups), down from 15.4 s before the form-suffix scoring fix; status `needs-review`.

### Limitations

- No physical iPhone/Android hardware; all timings are desktop VM browser timings. Paddle is still the compact mobile profile and no new model downloads were added.
- Optically blurred/exposed collector numbers (`px-9661256`, `px-9661252` Base Set 2, `px-9343494`) cannot be recovered honestly by OCR preprocessing; they need a sharper photo or manual entry. Glare/overexposure on 881/1256 was not fully removable.
- Automatic detection still misses inner/fanned/overlapped cards; manual crop remains necessary for those.
- The Charizard V exact printing is not verified; only its name/form is recovered.
- Physical Japanese OCR accuracy was not measured (the only Japanese card is an overlapped inner card not detected automatically).

## Phase 12 — Comprehensive real-world validation (baseline at `34d9a8e`)

This phase is a validation pass. No recognition, preprocessing, scoring or threshold change was made. The only new tracked file is `public/benchmark/real/phase12-test-set.json` (ground truth and explicit missing-ground-truth record) plus this report. All measurements below are from the desktop VM browser using the existing full profile, unless they are in the separate mobile-profile section. Synthetic/composite images are not included in any physical accuracy figure.

### Test set: 12 physical photographs, 22 visible card faces + 1 card-back pile

- **6 single-card photos** (all English, exact identity confirmed):
  - Blastoise · Base Set 2 `2/130` (hard case, tilted, cut edge)
  - Blastoise · Base Set 2 `2/130` (dark lighting)
  - Charizard · Base Set 2 `4/130` (binder page, sleeved, holo glare)
  - Charizard · Base Set 2 `4/130` (upside-down in case on card backs)
  - Mewtwo · Base Set 2 `10/130` (figurine/cluttered background)
  - Pikachu · Neo Genesis `70/111` (sleeved, dark surface, angled, small number)
- **6 multi-card photos** (5 with visible faces + 1 card-back pile):
  - `px-37743085.png`: 0 faces, 1 card-back pile.
  - `px-8811594.jpg`: 2 faces, toploaders and glare. Right card exact **Charizard-GX · Hidden Fates Shiny Vault `SV49/SV94`**. Left card exact printing **missing** (glare obscures title/number).
  - `px-9343494.jpg`: 2 hand-held toploader faces, Charizard GX 250 HP and Charizard V 220 HP; exact printings **missing** (collector numbers covered/not visible).
  - `px-9661252.jpg`: 4 fanned faces. Front exact **Charizard · Base Set 2 `4/130`**. Inner left English Charizard V, inner Japanese わるいリザードン and inner Charizard GX: exact printings **missing**.
  - `px-9661254.jpg`: 4 overlapped toploader faces. Front exact **Charizard · Base Set 2 `4/130`**. Three rear cards: exact printings **missing**.
  - `px-9661256.jpg`: 4 sleeved/toploader faces under overexposure. Front visible Charizard 120 HP and Japanese わるいリザードン + Charizard GX 250 HP behind; exact printings **missing** (front collector number is optically blurred/overexposed).
- **Ground truth totals**: 9 faces confirmed exact (`en:base4-2` x2, `en:base4-4` x4, `en:base4-10` x1, `en:neo1-70` x1, `en:sma-SV49` x1: 6 singles + 881 right + 1252 front + 1254 front). **13 faces have missing exact ground truth** and are excluded from exact-printing accuracy. `phase12-test-set.json` records every card and the missing fields.
- **Coverage**: vintage Base Set 2 (1999–2000), Neo Genesis (2000), modern Sword & Shield-era V and GX cards, English and Japanese, sleeves/hard case/toploaders/binder, dark lighting, holo glare, overexposure, upside-down rotation, angled/single/multi/fanned/overlapped shots.
- **Coverage gaps (not present in available physical photos)**: no physical **VMAX** card, no physical **VSTAR** card, no confirmed full-art/illustration rare, no physical photos from Diamond & Pearl, Platinum, HeartGold & SoulSilver, Black & White, XY, Sun & Moon, Scarlet & Violet or Mega Evolution, no formal lighting/angle matrix, and no real phone camera test.

### Complete pipeline results — single-card photos (6 photos, 6 visible faces)

| Photo | Detected | OCR name | Collector number read | Exact top-1 | Status | Time |
| --- | --- | --- | --- | --- | --- | --- |
| real-blastoise-case.jpg | 1/1 | yes | `2/130` | confirmed | verified | 12.68 s (first scan, cold) |
| real-blastoise-dark.jpg | 1/1 | yes | `2/130` | confirmed | verified | 4.47 s |
| real-charizard-binder.jpg | 1/1 | yes (`charizard` in queries; raw first line also read `charmeleon`) | `4/130` | confirmed | verified | 4.97 s |
| real-charizard-upside-down.png | 1/1 | yes | `4/130` | confirmed | verified | 5.14 s |
| real-mewtwo-figurine.jpg | 1/1 | yes | `10/130` | confirmed | verified | 3.95 s |
| real-pikachu-neo-genesis.jpg | 1/1 | yes | none (`70/110` read, rejected against `70/111`) | confirmed | uncertain | 3.01 s |

- Detection recall **6/6 (100%)**; false detections **0**.
- OCR name accuracy **6/6 (100%)**; collector-number accuracy **5/6 (83.3%)**; exact top-1 **6/6 (100%)**.
- Verified **5/6 (83.3%)**, uncertain **1/6 (16.7%)**, Needs Review **0/6**, unidentified **0/6**.
- Verified correctness: **5/5 (100%)** of verified results are exact correct printings.
- Time: **3.01–5.14 s** warm (5-photo average 4.31 s); first cold scan 12.68 s (model/Tesseract cold start).

### Complete pipeline results — multi-card photos (6 photos, 16 visible faces + 1 card-back pile)

| Photo | Visible faces | Detected faces | Result | Time |
| --- | --- | --- | --- | --- |
| px-37743085.png | 0 (1 back pile) | 1 back crop | `card-back`, 0 candidates, no OCR | 0.45 s |
| px-8811594.jpg | 2 | 2 (2/2) | left `unidentified`; right **verified** Charizard-GX · Hidden Fates Shiny Vault `SV49/SV94` | 15.06 s |
| px-9343494.jpg | 2 | 2 (2/2) | left `uncertain` top Charizard-GX · Hidden Fates Shiny Vault SV49 (exact ground truth missing; not counted); right `unidentified` (crop clipped title) | 18.87 s |
| px-9661252.jpg | 4 | 1 (1/4) | front `needs-review` top Charizard · Base Set 2 4 (confirmed exact; reprint guard, no number); 3 inner cards missed | 9.59 s |
| px-9661254.jpg | 4 | 1 (1/4) | front **verified** Charizard · Base Set 2 4 (`4/130`); 3 rear cards missed | 4.62 s |
| px-9661256.jpg | 4 | 1 (1/4) | `needs-review` top Charizard · Dragon 100 (inconsistent with vintage card; exact printing ground truth missing; not auto-added); 3 inner cards missed | 9.65 s |

- Detection recall on visible multi-card faces: **7/16 (43.8%)**; false face detections **0**; card-back pile classified correctly **1/1** (0 false faces from it).
- Among **7 detected face crops**: verified **2/7 (28.6%)**, uncertain **1/7 (14.3%)**, Needs Review **2/7 (28.6%)**, unidentified **2/7 (28.6%)**.
- Among **16 visible multi-card faces**: verified **2/16 (12.5%)**, uncertain **1/16 (6.3%)**, Needs Review **2/16 (12.5%)**, auto-unidentified **2/16 (12.5%)**, **not detected 9/16 (56.3%)**.
- Exact top-1 among the 3 multi-card faces with confirmed exact ground truth: **3/3 (100%)** (881 right, 1252 front, 1254 front). Verified among those confirmed cards: **2/3 (66.7%)**; 1 needs-review.
- OCR name accuracy on detected multi-card crops with confirmed name ground truth: **5/6 (83.3%)**; the failure is the right card in `px-9343494` (crop clipped the title, raw OCR garbage). The unconfirmed left card in 881 is excluded from name accuracy, and the 9 undetected inner cards had no OCR.
- Collector-number accuracy on multi-card faces with confirmed numbers: **2/3 (66.7%)** (881 `SV49/94` correct; 1254 `4/130` correct; 1252 front number not read). Other inner cards have missing number ground truth.
- Time on face multi photos: **4.62–18.87 s** (average 11.55 s); card-back photo 0.45 s.
- **Japanese separate**: 2 visible Japanese cards (わるいリザードン in 1252 and 1256); automatic detection **0/2 (0%)**; no Japanese OCR was run automatically; 0 false Japanese matches. A manual crop of the 1252 Japanese card returned `needs-review`: OCR title `わるいリザー` (partial), top candidate Japanese わるいリザード · ロケット団 `015` (score 0.69), no collector number, not verified, 10.13 s. Exact Japanese printing is unconfirmed; no accuracy percentage is claimed.

### Combined physical totals (22 visible faces; card back separate)

- Detection recall **13/22 (59.1%)**; false detections **0**.
- OCR name accuracy on detected faces with confirmed name ground truth **11/12 (91.7%)** (singles 6/6 + multi 5/6).
- Collector-number accuracy on faces with confirmed printed numbers **7/9 (77.8%)** (singles 5/6 + multi 2/3).
- Exact top-1 printing among confirmed exact faces **9/9 (100%)**.
- Verified **7/22 (31.8%)** of all visible faces, or **7/13 (53.8%)** of detected faces; uncertain **2/13** detected (15.4%), Needs Review **2/13** (15.4%), auto-unidentified **2/13** (15.4%). Nine faces were not detected.
- **Verified identification accuracy: 7/7 verified results are correct exact printings (100%). No incorrect printing was automatically verified. No incorrect printing was auto-added.**

### False / unresolved top-1 candidates investigated

1. **`px-9661256` front — top Charizard · Dragon 100 (score 0.73, visual 0.538), `needs-review`.** Evidence wrong/missing: collector number was not read (optically blurred/overexposed); artwork similarity was low-quality because the crop is washed out; the name OCR was correct (`charizard`), so this is an artwork-ranking error among same-name cards, not a wrong name. The same-artwork reprint guard and low confidence kept it in Needs Review. It was **not** auto-added or verified. Exact printing of this front card is missing ground truth; Dragon 100 is inconsistent with the visible vintage Base Set-style layout.
2. **Manual Charizard V crop from `px-9661252` (exact Phase 10 quad) — top Charizard V · SWSH Black Star Promos SWSH050 (0.71), second Champion's Path 79 (0.70), `needs-review`.** Name/form recovered (`CharizardV` → `Charizard V`), but collector number is outside/occluded and artwork scores were weak (0.34 / 0.32). Exact printing remains unresolved; not auto-selected or verified.
3. **`px-9343494` right — unidentified.** Crop clipped the title; raw OCR was garbage; no top candidate. Evidence missing was title OCR/detection geometry, not catalogue scoring; no wrong match.
4. **`px-8811594` left — unidentified.** Glare obscured title and number; no candidate. No false match.
5. **`px-9343494` left — uncertain top SV49.** Name OCR correct (`charizard gx`); collector number hidden; visual 0.758 supported SV49 but exact ground truth is missing. It stayed uncertain and was not verified; not counted as exact accuracy.

### Mobile profile test (desktop Chromium, 375x812, `?ocrProfile=mobile` forced)

- No physical phone was available. The compact mobile Paddle profile (`PP-OCRv6 tiny`, about 6 MB models) was selected explicitly; Tesseract worker pool stays reduced on a phone-identifying user agent. These are desktop VM browser measurements, not iPhone/Android timings.
- Paddle tiny cold load: **4.75 s**, worker mode, one successful load (`Worker: ready`), no repeated model loads. Model archives on disk: tiny detector 1.8 MB + tiny recognizer 4.4 MB; shared runtime assets are worker 11 MB + WASM about 24 MB on first use.
- Main-thread JS heap (`performance.memory`, excludes worker/native memory): 77 MB before load, 94 MB after model load, 107 MB after first single scan, peak **234 MB** after the 2-card `px-8811594` run. No out-of-memory failure; this is not a measure of total phone memory.
- Timings: first single scan after load **7.59 s** (cold Tesseract/initialization); second single (`px-9661254`) **2.93 s**; 2-card `px-8811594` **11.17 s** total (per-card OCR 8.17 s and 8.94 s, serialized Paddle calls).
- Compact-profile accuracy differed from full profile in repeated runs: `px-9661254` raw number was read `41/130` by tiny Paddle, but the parser's alternative `4` matched `en:base4-4` and verified the correct printing (UI shows candidate number `4/130`); `px-8811594` right card did **not** verify as SV49 and went to Needs Review with a wrong McDonald's candidate. This is a mobile-profile quality gap, not fixed by lowering thresholds and not hidden in the full-profile tables.
- At 375x812 viewport the scanner page had `scrollWidth = innerWidth = 375` (no horizontal overflow); visual layout was not screenshot-reviewed in this phase.

### User workflow results (browser, development build; physical photos uploaded)

- **FairScan upload flow**: uploading `real-blastoise-dark.jpg` reached `Identified Blastoise` (Base Set 2 2/130) in 7.67 s and added 1 entry; uploading `px-9661252.jpg` produced `Needs review: Charizard` (not auto-added); uploading the card-back pile produced `Needs review: card not identified` (no guess; continuous-scanner UI does not show the Bulk `card-back` badge).
- **Needs Review**: confirming the 1252 candidate moved it to the added list (`3 Added`); Clear reviews changed Review 1→0 and showed Undo; Finish produced a session summary with 3 cards.
- **Duplicate protection**: manual uploads of the same file are deliberately allowed and added two copies; this is the documented upload rule. Camera duplicate blocking was verified by unit tests (`decideFairCardAddition`: same key while present and within the 4 s window is blocked; upload never changes camera state) and with a synthetic canvas camera stream: the scanner stayed live, detected a card, queued Needs review, and did not add repeated frames while the same card stayed in view (counts stayed at 5 scanned / 2 review). This was not a real phone camera; focus, heat, battery and camera smoothness were not tested.
- **Bulk Scan**: `px-9661254` produced 1 detected, 1 identified, 1 added verified card (Base Set 2 4/130, price shown); `px-9661252` took 10.92 s and produced 1 detected, 1 identified, 0 added, 1 left for review. Manual crop editor opened with 4 handles and live preview. Confirm started processing; Cancel processing kept the editor, preview and crop, showed “Processing cancelled. Your crop is still here.”; Confirm again appended the manual crop as a second card (2 detected, 1 identified, 0 added, 2 left for review). Card-back upload `px-37743085.png` took 2.87 s and showed `Card back · not identified`, 0 identified, 0 added, 1 left for review, no suggestion/add button.
- **Continuous camera scan simulation**: a desktop Chromium canvas captureStream fake camera started the FairScan loop, detected cards, kept scanning, queued review candidates and blocked duplicate frames. It is not a physical camera validation.
- **One-photo flow**: `real-charizard-binder.jpg` reached `multi-results` in 14.18 s, verified Base Set 2 4/130, value €190.22. Add to list only added one Buying List row; the button became disabled and a second click did not duplicate it. Save to history added a History row. One-photo card-back upload took 3.78 s and showed `Card back · not identified` with no buying/suggestion action.
- **History / Buying List**: both pages rendered the saved card; Buying List had 1 row with total 1, History had the new row (plus an older row from earlier sessions in this browser).
- **Cancel and retry**: verified on Bulk manual-crop processing (cancel keeps crop/editor; retry succeeds and appends the card). No recognition code was changed from this test.

### Before / after measurements

No recognition, preprocessing, scoring, verification or threshold changes were made in Phase 12. Before = after at commit `34d9a8e`; the measurements above re-validate that baseline. The only tracked additions are the Phase 12 physical test-set manifest and this report.

### Remaining limitations and weaknesses

- Automatic detection recall on physical multi-card photos is the largest weakness: 7/16 visible faces (43.8%); 9 inner/fanned/overlapped cards were missed. No hidden-card recovery is claimed.
- Physical test coverage is small (12 photos, 22 faces) and lacks VMAX, VSTAR, confirmed full-art/illustration rares and most modern generations; no physical Japanese card was auto-detected.
- No physical phone/camera validation: all timings are desktop VM browser; mobile results are a forced compact-profile simulation. Mobile tiny model showed a real quality gap on the hard SV49 card and raw-number misread on 1254 (canonical alternative still verified).
- Overexposed/blurred collector numbers cannot be recovered honestly without a sharper photo.
- Continuous scanner treats card backs as unidentified Needs Review rather than showing the Bulk `card-back` label; considered a UX gap for a future phase, not changed here.
- Compliance with exact-printing verification and the reprint guard was preserved throughout; no verification threshold was lowered.

---

## Phase 13 — Multi-card detection, Japanese OCR and mobile profile

All Phase 12 images and ground truth in `public/benchmark/real/phase12-test-set.json` were kept unchanged. No new card identity was confirmed from these photos, so the manifest was not extended. Every comparison below uses the same 12 physical photographs and the same original files.

### Root causes (measured before implementation)

1. **Multi-card detection dropped real inner cards after finding them.** On `px-9661252`, `px-9661254` and `px-9661256` the Hough stage produced real quads for the inner cards, but later stages removed them:
   - `dedupeDetected` used axis-aligned box overlap (`intersection / smaller area > 0.58`, `intersection / union > 0.45`). Overlapped cards have large box overlap even when their card quads are distinct (measured quad overlap 0.26–0.56 on separate overlapped cards versus 0.93–1.00 on duplicate frames). Genuinely overlapped cards were therefore merged away.
   - A merged envelope candidate (score 0.72) could replace a higher-scoring real inner card (score 0.79) because the tie-break allowed a 0.08 score difference.
   - The final multi-card trust filter required edge quads with `score >= 0.92` (and foreground coverage >= 0.5). Real partially covered inner-card quads scored 0.74–0.91 and were thrown away. Foreground blobs merged whole piles (fill 0.39–0.49, invalid), so Hough quads were the only source for inner cards.
   - Result in Phase 12: only the top/front card was kept in 1252/1254/1256 (7/16 visible faces detected, 9 missed).
2. **Japanese cards were missed for three separate reasons.**
   - In 1252 the detected Japanese card quad was rotated/misaligned across the Japanese card and the neighbouring GX card. The crop showed the title vertically; OCR returned `ーーン` (noise), and 90/180/270° rotation did not recover a readable title.
   - The Latin pass accepted a neighbouring English `charizard`/`charizard x` line, so the Japanese profile was never tried even when the crop text contained kana. Japanese title normalization did not join glyph gaps, and the plausible-name check accepted `ーーン`.
   - Japanese name matching had a tie (`わるいリザー` scored 0.6914 against both `わるいリザード` and `わるいリザードン`). TCGdex has `PMCG4-017 わるいリザードン`; the tie was not broken by the missing final glyph.
   - In 1256 the overexposed left Japanese card was not detected at all in Phase 12. In Phase 13 it is detected after the geometry fixes, but glare still prevents a usable Japanese title read.
3. **Mobile OCR profile lost collector-number tails and slash glyphs.** With the compact `PP-OCRv6 tiny` model:
   - The wide number band on the confirmed 881 right card (`SV49/SV94`) returned `*sV49/SV` / `*sV49/5V9` (missing tail or distorted total). The full profile read `SV49/SV94` correctly. Corner and deep-bottom stages read noise. Re-cropping tightly around the wide-band number line at higher source resolution made the tiny model read `SV49/SV94`.
   - On the binder Charizard (`4/130`), tiny OCR read `4WI30`, `4U130`, `4W130` in the corner/wide bands. The parser correctly refused to invent a number. A tight crop around the corner line read `4130*`, which the existing slash-less parser accepted as `4/130` against the candidate's set total (no threshold was lowered).
   - Raising the shared number warp to 1800 px made the full profile read `SV49/5V94` and fail, so the shared wide-band warp was kept at 1400 px. A separate 2000 px warp is used only for the tight retry.

### Changes implemented

- `src/lib/cardDetect.ts`
  - Added convex polygon intersection helpers (`quadIntersectionArea`, `quadOverlapFraction`) and `isMergedEnvelope`.
  - Replaced axis-aligned duplicate overlap with quad-overlap dedupe (threshold > 0.62); replacement of a lower-scoring candidate now requires a score within 0.02.
  - Added `shouldKeepMultiCardCandidate` for the final trust gate: foreground coverage >= 0.5, edge quad score >= 0.74, merged envelopes rejected.
- `src/lib/cardReader.ts`
  - Added `tightNumberCropBox` and `makePaddleTightNumberCrop`; Stage 0d runs the same compact engine on a tight crop at higher source resolution (up to 3 number-like lines from wide band or number corners).
  - Added `normalizeJapaneseTitle` (NFKC half-width conversion, joins spaces between CJK glyphs) and a stricter Japanese plausible-name check that rejects surface-only noise such as `ーーン`.
- `src/lib/multiScan.ts`
  - Added `shouldRunJapaneseReader`: the Japanese profile runs when the Latin text contains Japanese script or when both name and collector number were rejected; if Latin accepted a kana line it prefers the Japanese result when the number is accepted or the Japanese text has more letters / higher confidence.
  - Keeps the 1400 px number warp for the wide band and prepares a separate 2000 px tight-number source canvas; all paths (including 180° rotation) pass it to `readCardText`.
- `src/tests/phase13.test.ts`: 9 regression tests covering separate overlapped quads vs duplicate/frame quads, merged envelope rejection, 0.79 edge-quad trust vs 0.70 rejection, Japanese title normalization, Japanese reader trigger, Japanese query parsing, tight-crop bounds and edge clamping.

No verification threshold was lowered, no API keys/billing were changed, and no existing feature was removed.

### Phase 12 vs Phase 13 detection (same 12 photos)

| Metric | Phase 12 | Phase 13 |
| --- | --- | --- |
| Single-card visible faces detected | 6/6 | 6/6 |
| Multi-card visible faces detected | 7/16 (43.8%) | **15/16 (93.8%)** |
| All visible faces detected | 13/22 (59.1%) | **21/22 (95.5%)** |
| Missed multi-card faces | 9 | **1** (`px-9661256` middle inner card) |
| False face detections | 0 | 2 (see below) |
| Duplicate crops | 0 | 0 |
| Card-back photo handled as back, not face | 1/1 | 1/1 |

Per-photo detection and final result (desktop full OCR profile, browser VM, warm engine):

| Photo | Visible faces | Detected (true) | False / duplicate | Final results | Time |
| --- | --- | --- | --- | --- | --- |
| px-37743085.png | 0 (1 back pile) | 0 | 0 / 0 | `card-back`, no guess | 0.55 s |
| px-8811594.jpg | 2 | 2/2 | 0 / 0 | left `unidentified` (glare); right **verified** Charizard-GX · Hidden Fates Shiny Vault `SV49/SV94` | 17.71 s |
| px-9343494.jpg | 2 | 2/2 | 1 / 0 | left `uncertain` top SV49 (ground truth missing; not counted); right `unidentified`; false hand crop `unidentified` | 28.94 s |
| px-9661252.jpg | 4 | 4/4 | 0 / 0 | V-left `unidentified`; Japanese `needs-review` (wrong English top, not auto-added); GX `unidentified`; front `needs-review` top Base Set 2 4 (correct, reprint guard) | 38.57 s |
| px-9661254.jpg | 4 | 4/4 | 1 / 0 | front **verified** Base Set 2 4 (`4/130`); GX `needs-review` (wrong McDonald's top, not auto-added); rear two `unidentified`; false table crop `unidentified` (read neighbour text `4/130` but was rejected: number/name conflict) | 37.44 s |
| px-9661256.jpg | 4 | 3/4 | 0 / 0 | left Japanese partial `unidentified`; middle missed; GX `unidentified`; front `needs-review` top Charizard Dragon 100 (wrong, not auto-added) | 43.12 s |

- Recall is measured against confirmed visible faces in the manifest, including faces whose exact printing is unconfirmed. The two false face detections are the bottom-right table/front fragment in 1254 and the hand/wrist region in 934. Neither was identified or added; the 1254 false crop was rejected because its number/name evidence conflicted.

### A. Single-card photographs (desktop full profile, Phase 13)

| Photo | Detection | Name | Number | Top-1 exact | Status | Time |
| --- | --- | --- | --- | --- | --- | --- |
| real-blastoise-case.jpg | 1/1 | Blastoise | `2/130` | confirmed | verified | 8.17 s (first scan after page load) |
| real-blastoise-dark.jpg | 1/1 | Blastoise | `2/130` | confirmed | verified | 5.04 s |
| real-charizard-binder.jpg | 1/1 | Charizard | `4/130` | confirmed | verified | 4.82 s |
| real-charizard-upside-down.png | 1/1 | Charizard | `4/130` | confirmed | verified | 5.71 s |
| real-mewtwo-figurine.jpg | 1/1 | Mewtwo | `10/130` | confirmed | verified | 4.38 s |
| real-pikachu-neo-genesis.jpg | 1/1 | Pikachu | none (`70/110` rejected against `70/111`) | confirmed | uncertain | 2.69 s |

- Detection recall **6/6**; false detections **0**.
- Name accuracy **6/6 (100%)**; collector-number accuracy **5/6 (83.3%)**; exact top-1 **6/6 (100%)**; verified correctness **5/5 (100%)**.
- Verified **5/6**, uncertain **1/6**, Needs Review **0**, unidentified **0**.
- Time: warm 5-photo average **4.53 s** (4.38–5.71 s), median **5.04 s**; all-6 median **4.93 s**; first scan 8.17 s.

### B. Multi-card photographs (desktop full profile, Phase 13)

- Visible-face detection recall **15/16 (93.8%)**; missed faces **1** (middle card in 1256); false detections **2**; duplicate detections **0**.
- Status among the **15 true detected faces**: verified **2**, uncertain **1**, Needs Review **4**, unidentified **8**. Unidentified includes glare/overlapped cards with unusable text. Auto-added: **3** (2 verified + 1 uncertain); no wrong card was auto-verified.
- Among the 3 faces with confirmed exact ground truth: top-1 correct **3/3**; verified **2/3** (1254 front, 881 right); 1252 front stayed Needs Review because the number was not read.
- Among the **2 false face crops**: both `unidentified`, neither added (0 false verified, 0 false added).
- Name accuracy on detected crops with confirmed name ground truth: **5/6** (934 right crop still clips the title; left 881 has missing ground truth). Collector-number accuracy on confirmed numbers: **2/3** (881 `SV49/94`, 1254 `4/130`; 1252 front number not read).
- Time on face multi photos: 17.71–43.12 s (average **33.15 s**); card-back photo 0.55 s. Multi-card time increased because 2–5 cards now run full OCR instead of 1.
- Combined physical totals: verified **7/21 detected true faces** (7/22 visible faces; the 2 false crops were unidentified and not counted), verified correctness **7/7 (100%)**, exact top-1 on confirmed faces **9/9 (100%)**, and no incorrect printing auto-added.

### C. Language: English vs Japanese

- **English** (20 visible faces: 6 single + 14 multi): all 6 singles identified top-1 (5 verified, 1 uncertain); multi confirmed-exact top-1 3/3 with 2 verified. Multi English detected 13/14 (the missed middle card in 1256 is English). No English card was auto-verified wrongly.
- **Japanese** (2 visible faces: わるいリザードン in 1252 and 1256): detected **2/2** (1252 full quad, 1256 partial left card; Phase 12 was 0/2). Japanese OCR/matching was run or enabled when Latin failed or returned kana, but neither card was correctly identified or verified:
  - 1252: the detected quad is rotated across the Japanese card and neighbour. Latin text read `charizard x`; Japanese pass read noise `ーーン`. Final status `needs-review` with wrong English top candidate (McDonald's Collection 2024 1), not auto-added. Exact Japanese printing remains unconfirmed.
  - 1256: left card detected but overexposed; Japanese profile produced no usable catalogue match. Final status `unidentified`, not auto-added.
  - Japanese auto-verified **0/2**; Japanese auto-added **0/2**; wrong Japanese match **0**. No Japanese accuracy percentage is claimed because exact Japanese printing ground truth is missing.

### D. Device profile: Desktop vs Mobile profile (same photos, desktop Chromium; NOT real iPhone)

All mobile rows were forced with `?ocrProfile=mobile` on the same desktop VM Chromium; this is a compact-profile test, not real-device validation.

| Set | Desktop full | Mobile compact (tiny) |
| --- | --- | --- |
| Single detection | 6/6, 0 false | 6/6, 0 false |
| Single verified / uncertain / NR / unid | 5 / 1 / 0 / 0 | 5 / 1 / 0 / 0 |
| Single top-1 / name / number | 6/6 / 6/6 / 5/6 | 6/6 / 6/6 / 5/6 |
| Single times | warm avg 4.53 s, median 5.04 s (all-6 median 4.93 s) | avg 5.61 s, median 5.55 s (after 1.99 s engine init) |
| Multi detection | 15/16, 2 false, 0 dup | 15/16, 2 false, 0 dup |
| Multi true-face status (verified / uncertain / NR / unid) | 2 / 1 / 4 / 8 | 1 / 2 / 4 / 8 |
| Multi confirmed top-1 / verified correctness | 3/3 / 2/2 | 3/3 / 1/1 |
| Multi times (face photos) | 17.71–43.12 s | 10.70–22.73 s |

- Model/engine: compact `PP-OCRv6 tiny` (about 6 MB on first use: detector ~1.8 MB + recognizer ~4.4 MB), worker mode, one load attempt. Initialization measured **1.99 s**; no repeated model download/init in the runs (one `Worker: ready`). Full profile uses the small model; no desktop-sized model is loaded on the mobile profile.
- Main-thread JS heap (`performance.memory`, excludes worker/native memory) on the mobile-profile page: 453 MB before load, 453 MB after load, 732 MB after the full scan batch. This VM browser had prior page state; it is not comparable to the Phase 12 isolated 77→234 MB measurement and is not total phone memory.
- Mobile fixes verified: 881 right now verifies `SV49/94` (tiny wide read `*sV49/SV`; tight retry read `SV49/SV94` from the same tiny engine); binder Charizard now verifies `4/130` from tight corner read `4130*` accepted as slash-less `4/130`; 1254 front became `uncertain` (tiny read `41130`, parser kept alternative `4`, name score low) instead of verified — the remaining compact-profile gap is not hidden.
- Failures remain visible in Diagnostics pass logs (`paddle-tight-*` labels) and failed cards stay Needs Review/Uncertain; no failed OCR was shown as verified.

### E. Image conditions (desktop, Phase 13)

| Condition | Photos | Faces detected | Notes |
| --- | --- | --- | --- |
| Overlapping / fanned | 1252, 1254, 1256 | 11/12 | 1252 4/4, 1254 4/4, 1256 3/4 (middle missed); 2 false crops in 1254/934 overall |
| Sleeves / toploaders | 1252, 1254, 1256, 881, 934, binder, pikachu, upside-down | all cards found | 881 left glare prevented reading; 1256 overexposed inner cards mostly unreadable |
| Glare / dark / overexposure | blastoise-dark, binder, 881, 1256 | 1/1, 1/1, 2/2, 3/4 | dark and glare single photos verified; 1256 inner cards overexposed |
| Rotated | upside-down Charizard | 1/1 | verified via 180° path |
| Cluttered background | mewtwo-figurine | 1/1 | verified |
| Card back | 37743085 | 1 back crop | classified `back`, no OCR/guess |

### Remaining Phase 13 limitations

- One visible face is still missed (middle card in 1256) and two false face detections remain (table/front fragment in 1254, hand/wrist in 934). They cannot be separated reliably with the current edge/coverage features without dropping real overlapped cards.
- Japanese cards are now detected but not yet read/matched correctly. The 1252 detected quad for the Japanese card is still misaligned; the Japanese reader needs a better per-card quad and a real Japanese catalogue match for partial titles. No Japanese card can be auto-verified from this test set.
- Mobile compact profile still has a quality gap: 1254 front became uncertain (desktop verified), and 1252/1256 Japanese readings differ from desktop. The 881 and binder fixes were verified on desktop Chromium with forced mobile profile, not on an iPhone.
- No physical iPhone/Android test was performed; see `MOBILE_TEST_PROCEDURE.md` for the exact tests that remain.
- Multi-card OCR time is 17–43 s for 2–4 cards on the VM (serialized by design to avoid memory spikes); real-device timing and heat remain untested.

---

## Phase 14 — Japanese identification, multi-card speed and false-detection reduction

All Phase 12 images and ground truth in `public/benchmark/real/phase12-test-set.json` were kept unchanged. Phase 13 geometry fixes (polygon-overlap dedupe, merged-envelope rejection and the multi-card trust gate) were preserved. A dedicated Japanese physical-card benchmark was added at `public/benchmark/real/japanese-phase14-test-set.json` using only the two existing physical photos. It records the confirmed language/name (`わるいリザードン`) and keeps the exact printing unconfirmed because the collector number and part of the title are hidden; no ground truth was invented.

### Root causes found

1. **Japanese OCR and matching**
   - `foldText` applied Unicode NFD and then stripped all combining marks. Japanese voiced kana use the same combining marks (`ザ` → `サ` + dakuten), so `リザード` became `リサート`. Garbage OCR query `リサート` then matched `リザード` with score 1.00 and pushed the correct `わるいリザ…` query out of the candidate list. This also made `わるいリザサー` unable to match `わるいリザードン` as a partial prefix.
   - The first OCR line (`らるいリサートシら森林モッスす`) filled all query slots in `extractNameQueries`, so the real partial title `わるいリザー` never became a search query. Queries are now built in two passes: core title queries from every line first, then Japanese kana-run fragments.
   - Japanese title crops included the stage stamp and neighbouring card edge, producing stamp noise. Two tight Japanese-only title bands (`x 0.18–0.98, y 0.08–0.22`, gray and inverted, no padding) were added; only the Japanese profile runs them.
   - On `px-9661252` the real Japanese inner card quad (QC_5, score 0.81, partial, side support 0.97/0.73/0.49/0.98) overlapped the larger wrong V-shaped quad by 0.91 and was removed by dedupe. It is now kept as a separate partial rotated quad while inner artwork frames of one card are still dropped. The merged-envelope gate skips larger quads, so the correct inner quad is not treated as the envelope of the wrong larger quad.
   - Japanese second pass reused the expensive collector-number reading from the first pass (unless the first pass rejected a bare number, which Japanese title/number format may accept). This avoids running the same Paddle/Tesseract number stages twice for the same card crop.
2. **Multi-card OCR time**
   - Profiling showed per-card ocr time dominated by the collector-number pipeline: on the wrong/partial 1252 crop, Paddle stages took 5.87 s, coarse Tesseract 1.01 s, layout bands 0.67 s and compact corner 0.66 s, with title reading in parallel. Unreadable inner cards run all fallback stages.
   - The Japanese profile switch re-ran the same number stages on every card that contained any Japanese glyph or failed Latin reading. Reusing that reading removed about 10 s per such card in `px-9661252`: the same photo went from 45.9 s to about 36 s on the same VM. Desktop concurrency and per-card cache keys/isolation were not changed.
3. **False face detections**
   - Both Phase 13 false positives were low-score edge quads with one almost unsupported side: hand/wrist on `px-9343494` (score 0.78, support 1.00/0.87/0.23/0.81) and table fragment on `px-9661254` (score 0.80, support 0.62/0.77/0.69/0.20).
   - A geometry/border gate rejects only edge quads with score < 0.81 and minimum side support < 0.26. Real partial cards with a weak side have either score ≥ 0.81 or minimum support ≥ 0.35 (measured 0.79/0.37, 0.81/0.49, 0.83/0.08, 0.84/0.08) and remain.
4. **Mobile compact profile**
   - On `px-9661254` the tiny Paddle model read the confirmed Base Set 2 Charizard number as slash-less `41130`; the parser already produced `41/130` with alternative `4`, and the candidate `4/130` verified when the clean Latin title `charizard` was kept.
   - The multi-scan profile chooser replaced that clean Latin reading with the Japanese second pass because the Latin text contained one stray kana (`心`) and the reused number was accepted. A clean Latin title line (Latin letters, confidence ≥ 55) now keeps the Latin reading while Japanese OCR still runs independently. No threshold was lowered; the compact model and memory-safe one-worker setup are unchanged.

### Changes by file

- `src/lib/cardDetect.ts`: keep `sideSupport` on detected quads; skip larger quads in `isMergedEnvelope`; allow a partial rotated quad next to a full quad without keeping inner frames; add `isWeakBorderQuad` gate; remove verbose temporary debug lines.
- `src/lib/cardReader.ts`: tighter Japanese title bands and optional zero-padding; `foldText` fix is in `ocrParse.ts`; allow Japanese bare numbers; stage timing logs in Diagnostics; `numberReading` reuse option.
- `src/lib/ocrParse.ts`: Latin-only diacritic stripping in `foldText`; Japanese partial prefix evidence in `nameQueryScore`/`nameSimilarity`; two-pass Japanese query extraction.
- `src/lib/catalogueIndex.ts`: Japanese shared-prefix partial score (0.86) without letting a subtype win by length.
- `src/lib/multiScan.ts`: reuse collector-number reading in the Japanese second pass; keep clean Latin title line over mixed Japanese garbage.
- `src/tests/phase14.test.ts`: 10 regression tests (false-detection gate on measured quads, partial/strong real-card preservation, envelope smaller-quad behaviour, kana folding, Japanese prefix scoring, query extraction, Japanese tie/wrong-number/no-number safety).
- `public/benchmark/real/japanese-phase14-test-set.json`: dedicated Japanese physical-card benchmark (2 photos, confirmed name only, exact printing unconfirmed).
- `OCR_BENCHMARK.md`: this Phase 14 section.

### 1. Japanese benchmark results (2 physical faces, same photos)

| Photo | Japanese face | Detection | OCR / catalogue evidence | Final outcome |
| --- | --- | --- | --- | --- |
| px-9661252.jpg | inner Dark Charizard | **1/1 correct partial inner quad** (QC_5) | Partial title `わるいリザサー`/`わるいリザザー`; top candidates `ja:PMCG4-015 わるいリザード` and `ja:PMCG4-017 わるいリザードン` tied at name 80%, match 64%; no collector number read | `needs-review`, auto top `ja:PMCG4-015`, **not verified**, no English substituted |
| px-9661256.jpg | overexposed left card | detected partial face | OCR `cv esse`, no usable Japanese title or number | `unidentified`, **not verified** |

- Japanese exact verified **0/2**; Japanese auto-added **0/2**; Japanese wrong-English auto-added **0**; Japanese correct-family candidate surfaced in review for **1/2** (`1252`).
- Exact printing remains unconfirmed for both Japanese faces because the collector number/title tail is hidden. The partial title is real evidence but does not separate `PMCG4-015` from `PMCG4-017`; the tie is intentionally left for manual review.
- No Japanese success or exact-printing accuracy percentage is claimed.

### 2. Multi-card detection results (same 12 photos, desktop)

| Metric | Phase 13 | Phase 14 |
| --- | --- | --- |
| Single visible faces detected | 6/6 | **6/6** |
| Multi visible faces detected | 15/16 (93.8%) | **15/16 (93.8%)** |
| All visible faces detected | 21/22 (95.5%) | **21/22 (95.5%)** |
| Missed multi faces | 1 (`1256` middle) | **1** (`1256` middle) |
| False face detections | 2 | **0** |
| Duplicate crops | 0 | **0** |
| Card-back photo handled as back | 1/1 | **1/1** |
| Multi true-face status (verified / uncertain / NR / unid) | 2 / 1 / 4 / 8 | **2 / 1 / 4 / 8** |
| Multi confirmed top-1 / verified correctness | 3/3 / 2/2 | **3/3 / 2/3** (1252 front remains Needs Review) |

Per-photo desktop result (full profile):

| Photo | Visible faces | Detected (true) | False / dup | Final results | Time |
| --- | --- | --- | --- | --- | --- |
| px-37743085.png | 0 (back pile) | 0 | 0 / 0 | `card-back`, no guess | 0.59 s |
| px-8811594.jpg | 2 | 2/2 | 0 / 0 | left `unidentified` (glare); right **verified** `en:sma-SV49` `SV49/SV94` | 14.77 s |
| px-9343494.jpg | 2 | 2/2 | 0 / 0 | left `uncertain` top SV49 (ground truth unconfirmed, not counted); right `unidentified`; hand false crop **removed** | 19.99 s |
| px-9661252.jpg | 4 | 4/4 | 0 / 0 | V `unidentified`; Japanese `needs-review` (ja PMCG4-015/017 tie, not verified); GX `unidentified`; front `needs-review` top `en:base4-4` | 36.41 s |
| px-9661254.jpg | 4 | 4/4 | 0 / 0 | front **verified** `en:base4-4` `4/130`; GX `needs-review` wrong top (not added); two rear `unidentified`; table false crop **removed** | 29.65 s |
| px-9661256.jpg | 4 | 3/4 | 0 / 0 | left `unidentified`; middle missed; front/GX `needs-review` wrong top (not added); other `unidentified` | 34.24 s |

- Confirmed exact ground-truth faces detected: 881 right **verified**, 1254 front **verified**, 1252 front **Needs Review top-1 correct** → top-1 **3/3**, verified **2/3**. No incorrect printing was auto-added or verified.

### 3. False detections and missed cards

- False face detections: **2 → 0** (hand/wrist removed on 934; table fragment removed on 1254). Both were `unidentified`/not added in Phase 13; neither was counted as correct.
- Missed cards: **1 → 1** (middle card on 1256). No new missed card was introduced by the false-detection gate; all 15 previously detected true faces remain detected, and the 1252 Japanese face now uses its correct inner quad instead of the wrong neighbour-including quad.
- No hidden card area was invented; partial cards still appear as partial detections for review.

### 4. Desktop vs mobile profile (same photos, desktop Chromium with forced mobile UA/profile — NOT a real iPhone)

| Metric | Desktop full | Mobile compact (tiny) |
| --- | --- | --- |
| Single verified / uncertain / NR / unid | 5 / 1 / 0 / 0 | **5 / 1 / 0 / 0** |
| Single top-1 / name / number | 6/6 / 6/6 / 5/6 | **6/6 / 6/6 / 5/6** |
| Single times | cold 8.68 s; warm avg 4.52 s, median 4.64 s | cold 9.16 s; warm avg 6.04 s, median 5.05 s |
| Multi detection | 15/16, 0 false, 0 dup | **15/16, 0 false, 0 dup** |
| Multi true-face status (verified / uncertain / NR / unid) | 2 / 1 / 4 / 8 | **2 / 1 / 4 / 8** |
| Multi confirmed top-1 / verified correctness | 3/3 / 2/3 | **3/3 / 2/3** |
| Multi face-photo times | 14.77–36.41 s, avg 27.01 s, median 29.65 s | 17.37–32.53 s, avg 26.34 s, median 25.90 s |

- Phase 13 gap on `1254` front is closed in the compact-profile test: tiny Paddle read `41130`, parser kept alternative `4`, clean `charizard` title kept, and `en:base4-4` (`4/130`) verifies on both profiles. No threshold was lowered; compact model, one-worker mobile OCR and memory-safe init are unchanged.
- Mobile compact still shows mixed/noisy title text on several overlapping inner cards (`awry`, `chariza`, `basie char`) and stays unidentified/Needs Review; these failures are visible in Diagnostics.
- Multi-photo mobile timings above were measured in short browser page batches on the VM; the first photo in each fresh page includes engine initialization. Real iPhone time, heat and memory were not measured.

### 5. OCR timing before and after (same VM, same photos)

| Measurement | Phase 13 | Phase 14 | Change |
| --- | --- | --- | --- |
| Desktop multi face-photo average | 33.15 s | **27.01 s** | **−18.5%** |
| Desktop multi face-photo range | 17.71–43.12 s | **14.77–36.41 s** | faster |
| Desktop `px-9661252` | 38.57 s | **36.41 s** | −2.16 s (also adds correct Japanese quad) |
| Desktop single cold first scan | 8.17 s | **8.68 s** | not improved |
| Desktop single warm average | 4.53 s | **4.52 s** | unchanged |
| Mobile compact single warm average | 5.61 s | 6.04 s | slower on VM batch |
| Mobile compact multi face average | not recorded as average (range 10.70–22.73 s) | 26.34 s | slower on VM batch |

- Cold means first scan after a fresh page load (models downloaded/initialized); warm means later scans in the same page/worker pool. No speed target is claimed for the mobile profile; the desktop multi-card improvement is measured and comes mainly from not repeating the collector-number stages in the Japanese second pass. Per-card cache keys, OCR isolation, cancellation and stale-result guards are unchanged.

### 6. Test and build results

- `npx tsc --noEmit -p tsconfig.app.json`: passed.
- `npm run lint`: passed.
- `npm test -- --run`: passed (265 tests, 27 files; includes 10 new Phase 14 tests and all 255 Phase 13/baseline tests).
- `npm run build`: passed.
- Existing regression coverage for Single, Multi, Japanese, English, backs, overlapping/fanned geometry, duplicate protection, continuous camera, Needs Review, Manual Crop, History, Buying List and Cardmarket pricing was kept; no existing test was removed or weakened.

### 7. Remaining limitations

- Japanese exact printing is still **not identified or verified** for either physical Japanese card. `px-9661252` surfaces the correct Japanese family in Needs Review but the hidden number cannot separate `PMCG4-015` from `PMCG4-017`; `px-9661256` remains unreadable. No confirmed Japanese collector number exists in the current physical test set.
- One visible face is still missed (`px-9661256` middle card). The false-detection gate is tuned on measured edge scores/side support; a hand or table object with four strong borders and score ≥ 0.81 could still pass.
- Mobile compact title OCR remains weak on overlapped/glare cards; several inner cards stay unidentified. Only `1254` front was recovered in this dataset.
- Mobile timings on the VM did not improve; real-device performance, memory and heat remain unknown.
- No real iPhone validation was done; all mobile results come from desktop Chromium with a forced mobile user agent/profile.

### 8. Tests that still require a physical iPhone

- Rear-camera continuous scanning, focus/exposure and frame-rate behaviour on real iPhone hardware.
- Memory use, thermal throttling and multi-card scan time with the compact `PP-OCRv6 tiny` model on a real low-memory phone.
- iOS Safari IndexedDB Tesseract language cache, first-load time and model re-use after reload.
- Japanese OCR with the iPhone camera on a physical card whose collector number is visible, to confirm exact Japanese printing (not testable from this photo set).
- Camera permission flows, safe-area/layout, rotation/background interruptions, Diagnostics log visibility and share/save behaviour on iOS.

## Phase 15 — real-world quality, Japanese candidates, mobile readiness (2026-12-22)

Baseline: Phase 14 commit `0bd82b9`. No verification threshold was lowered;
no ground-truth file was changed (`public/benchmark/real/phase12-test-set.json`
and `japanese-phase14-test-set.json` are untouched). All measurements below use
the same physical photos on the same cloud VM, through the browser module API
(`analyzeSinglePhoto`, warm models, `skipCardmarket: true`) unless stated.
Desktop = desktop profile. “Mobile” = desktop Chromium with a forced iPhone user
agent and `?ocrProfile=mobile` (one-worker compact profile). **No physical
iPhone was tested.**

### Root causes investigated and changes

1. **Japanese title/noise handling** — the old Latin-first title reader tried
too many variants on every card, and meaningful Japanese lines could be mixed
with neighbour text or a noisy pass. `src/lib/cardReader.ts` now stages title
variants: Latin `title-gray` + `title-invert` first, with lower variants only
when no accepted title exists or maximum confidence is below 35; Japanese runs
tight gray/invert bands first and generic upper bands only if needed. A noisy
Japanese pass cannot overwrite a clean Latin title. Tight Paddle number retries
now accept only number-shaped lines (`looksLikeTightNumberCandidate`) and
dedupe repeated boxes. `src/lib/ocrParse.ts` and `src/lib/collectorNumber.ts`
normalise full-width Japanese digits and slash with NFKC. Lazy warp getters in
`src/lib/cardReader.ts` / `src/lib/multiScan.ts` avoid building unused 2000 px
and expanded-title warps.
2. **Repeated OCR work** — after a completed PaddleOCR corner read, the old
fixed Tesseract layout-band and compact-corner retries ran even when the
coarse Tesseract pass had already failed to find a number. Those two retries
now run only when PaddleOCR did not complete a read (Paddle unavailable,
offline fallback, or engine failure), while the coarse Tesseract pass and full
fallback remain. Japanese second-pass number reading was already reused from
Phase 14. Per-card cache keys, OCR worker isolation, cancellation and
stale-result protection are unchanged. No parallel OCR was added.
3. **Continuous scanning** — `isStaleCameraResult` is extracted in
`src/lib/frameQuality.ts` and used in `FairScanPage.tsx`. The capture loop wraps
`processFrame` in try/catch, records the error and clears the skipped-frame
signature so an OCR failure never stops the loop; `lastScanError` is tracked in
Diagnostics. The stale guard discards an OCR result when the live frame changed
substantially while OCR was running.
4. **Bulk Scan clarity** — `src/lib/bulkBatch.ts` adds `bulkFilterItems` (All /
Review uncertain cards together / Verified) and `bulkConfidenceExplanation`
(plain-language name/number/artwork evidence, explicit printing-confirmed
state, named tie between printings). `src/components/BulkBatchResults.tsx` shows
filter chips, an explicit Printing confirmed / Printing not confirmed line, a
confidence explanation, an “Open uncertain card” button that opens correction
and search, remove/dismiss false detections, and add/accept controls. Added
verified and uncertain cards stay visibly distinct (`Added · Verified` vs
`Added · Uncertain`).
5. **iPhone readiness** — `index.html` adds `viewport-fit=cover`; `src/index.css`
adds safe-area padding; `src/components/Header.tsx` nav targets are 44 px high;
Needs Review confirm/delete buttons in `FairScanPage.tsx` are 44 px high.
`src/components/ScannerDiagnostics.tsx` adds a concise summary: active OCR
profile/device, worker status, model status, last scan duration/outcome, last
OCR error, successful identifications in this session and Needs Review count.

Files changed: `src/lib/cardReader.ts`, `src/lib/multiScan.ts`,
`src/lib/ocrParse.ts`, `src/lib/collectorNumber.ts`, `src/lib/frameQuality.ts`,
`src/lib/bulkBatch.ts`, `src/pages/FairScanPage.tsx`,
`src/components/ScannerDiagnostics.tsx`, `src/components/BulkBatchResults.tsx`,
`src/components/Header.tsx`, `index.html`, `src/index.css`,
`src/tests/phase15.test.ts` (11 new tests), `OCR_BENCHMARK.md` (this section).

### Japanese identification results (same 2 physical faces)

| Photo | Japanese face | Detected | Evidence | Desktop result | Mobile compact result |
| --- | --- | --- | --- | --- | --- |
| `px-9661252.jpg` | inner Dark Charizard | yes (correct inner quad; desktop also surfaces the known misaligned neighbour-including quad) | partial title evidence; top `ja:PMCG4-015 わるいリザード` tied with `ja:PMCG4-017 わるいリザードン`; no collector number | `needs-review`, top `ja:PMCG4-015`, both tied candidates kept, **not verified**, no English substituted | `needs-review` on inner card, same `ja:PMCG4-015`/`017` candidate, **not verified** |
| `px-9661256.jpg` | overexposed left card | partial face | OCR still garbage (`cv esse`/no usable title); no number | `unidentified`, **not verified** | `unidentified`, **not verified** |

- Japanese exact verified **0/2**; Japanese auto-added **0/2**; Japanese wrong
  English auto-added **0**; a useful Japanese family candidate is surfaced in
  Needs Review for **1/2** faces on both profiles.
- The Japanese tie between `PMCG4-015` and `PMCG4-017` is preserved in the
  candidate list because the visible partial title cannot separate them. TCGdex
  has no artwork for these old printings, so no visual tie-break exists. No
  new Japanese benchmark ground truth was created: no additional physical
  Japanese card with a confirmed identity and visible collector number exists.
- A clean English title is still kept on English cards; Japanese candidates are
  never converted into an English guess.

### Single-card results (same 6 English physical photos)

| Profile | Verified | Uncertain | Needs Review / Unid | Name | Number | Top-1 exact printing | Cold first scan | Warm average (range) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Desktop full | **5/6** | 1/6 (Pikachu) | 0 / 0 | 6/6 | 5/6 | **6/6** | **8.18 s** | **4.52 s** (3.07–5.50 s) |
| Mobile compact | **5/6** | 1/6 (Pikachu) | 0 / 0 | 6/6 | 5/6 | **6/6** | **4.46 s** | **5.37 s** (3.01–8.16 s) |

- Pikachu `70/111` still stays uncertain because the tiny blurred number is not
  accepted; no fake slash or digit is inserted. Verified correctness remains
  **100%** (no wrong printing automatically verified or added).
- Phase 14 comparison: desktop single cold 8.68 s → 8.18 s, warm avg 4.52 s →
  4.52 s (unchanged); mobile compact cold 9.16 s → 4.46 s (first scan after fresh
  page load with HTTP-cached models; VM/cache variance affects cold), warm avg
  6.04 s → 5.37 s (−11.1%).

### Multi-card performance before and after (same photos)

All four multi photos were measured warm on the desktop profile (after page
warm-up) and on the mobile compact profile. “2-card” is `px-8811594.jpg`;
“4-card” are `px-9661252`, `1254`, `1256` (1256 detects 3 faces).

| Photo | Cards detected | Desktop Phase 14 | Desktop Phase 15 | Change | Mobile compact Phase 15 |
| --- | --- | --- | --- | --- | --- |
| `px-8811594.jpg` | 2/2 | 14.77 s | **14.65 s** | −0.8% | **10.85 s** |
| `px-9661252.jpg` | 4/4 | 36.41 s | **29.45 s** | **−19.1%** | **25.24 s** |
| `px-9661254.jpg` | 4/4 | 29.65 s | **26.00 s** | **−12.3%** | **19.14 s** |
| `px-9661256.jpg` | 3/4 | 34.24 s | **33.13 s** | −3.2% | **18.04 s** |
| Four-photo average | — | 28.77 s (same four photos) | **25.81 s** | **−10.3%** | **18.32 s** |
| Four-photo median | — | 31.95 s (same four photos) | **27.73 s** | — | **18.59 s** |

- Phase 14 report average for its wider set was 27.01 s desktop and 26.34 s
  mobile (median 25.90 s). On the same four multi photos now measured, mobile
  compact average is **18.32 s vs 26.34 s (−30.4%)** and median **18.59 s vs
  25.90 s (−28.2%)**. Desktop same-photo average is 25.81 s vs 28.77 s
  (−10.3%). VM load varies between runs; repeated `1252` desktop runs in this
  phase were 29.45 s, 32.14 s and 35.89 s against a same-VM pre-change baseline
  of 38.98 s, so the direction is consistent but exact times are not phone
  times.
- Per-crop OCR times (illustrative, mobile compact `px-9661252`): card 1 5.22 s,
  card 2 6.74 s, card 3 4.87 s, card 4 4.04 s (total 25.24 s). Desktop
  `px-9661252`: card 1 19.54 s, card 2 18.37 s (number reused), card 3 21.15 s,
  card 4 7.65 s (total 29.45 s; cards overlap in the desktop pool). The largest
  remaining costs are PaddleOCR number stages on unreadable inner cards; the
  gains come from skipping redundant Tesseract layout/compact retries after a
  completed Paddle read, lazy warps, and fewer title variants.
- Desktop multi detection preserved: **13/14 true detected faces** across the
  four multi photos, **0 false detections**, **0 duplicate crops**, 1 missed
  face (`1256` middle). Status counts across detected cards: verified 2, Needs
  Review 5, unidentified 6. Confirmed ground-truth faces: top-1 **3/3**
  (`881` right `en:sma-SV49 SV49/SV94` verified, `1254` front `en:base4-4
  4/130` verified, `1252` front `en:base4-4` Needs Review top-1);
  automatically verified correctness **2/2 = 100%**.
- Mobile compact multi preserved the same detection counts (13/14, 0 false,
  0 duplicate; `1256` middle missed), same two verified cards (`881` right,
  `1254` front `4/130`), and surfaced the Japanese `ja:PMCG4-015`/`017` tie in
  Needs Review on `1252`. No wrong printing was auto-added on either profile.
- Cold vs warm: single cold is first scan after a fresh page load (models
  already HTTP-cached; worker/model compile/init included). First scan after a
  completely cold browser cache also downloads models/WASM and was not
  re-measured on mobile.

### Continuous scanning — synthetic camera simulation (NOT a physical iPhone)

Headless Chromium with a fake canvas video stream (1200×1800 portrait, 12 fps,
real card photos drawn into the frame); a synthetic stream, not a real camera
or phone. Same desktop profile and dev build.

- Camera stayed live during all steps; After the dev-server StrictMode mount
  cancelled the first auto-open, clicking Start camera recovered and the video
track stayed live.
- Card A (`real-blastoise-dark.jpg`) stayed in view: auto-detected and added as
  **verified Blastoise, Base Set 2 2/130 in 5.99 s**; kept in view for 5 more
  seconds → still **1 added**, 0 review, no duplicate add, camera still live.
- Fast replace / in-flight scan: card B (`real-charizard-binder.jpg`) began
  identifying 1.19 s after presentation; card C (`real-mewtwo-figurine.jpg`)
  replaced it 0.25 s later. The in-flight B result was discarded (status returned
  to “Detecting card. Hold the new card inside the frame.”), then C was
  auto-detected and added as **verified Mewtwo, Base Set 2 10/130 in 7.78 s**
  after the swap. Session entries were Blastoise + Mewtwo only; **Charizard was
  not added under Mewtwo**, review stayed 0, camera stayed live.
- Diagnostics summary in the same simulation: profile “Desktop full · model
  small · desktop device”, worker “Ready (Web Worker)”, model “PP-OCRv6 small
  (about 31 MB on first use) loaded”, last scan “4.13 s · verified Mewtwo
  (camera)”, last OCR error “None”, identified “2 cards in this session”,
  review “0 waiting in review”.
- Pause/resume, real background/foreground transitions and real OCR engine
  failure were not exercised in a live browser run; their pure decisions are
  covered by tests (`phase15.test.ts`, `fairScan.test.ts`) and the loop’s
  try/catch + error state were verified by unit checks and code inspection.

### Bulk Scan usability — browser check

Uploaded `px-9661254.jpg` (4 cards) to Bulk Scan on the desktop profile. UI
reported **4 detected · 2 identified · 1 added · 3 left for review**, with the
new filter chips `All cards (4)`, `Review uncertain cards together (3)`,
`Verified (1)`. Clicking Review showed 3 cards; clicking Verified showed only
the verified Charizard; All restored 4 cards. Each card showed its crop,
name/set/number/language, status chip, confidence explanation and an explicit
“Printing confirmed” / “Printing not confirmed” line. The verified card said
“Printing confirmed by your selection.” The ambiguous partial Charizard showed
the named tie between McDonald’s Collection 2024 and 30th Classic Collection
with “Printing not confirmed.” The unidentified Clefable showed “Printing not
confirmed. Best candidate … (name 0%, number 50%, artwork 53%)” and remained
out of the session. “Open uncertain card” opened the correction/search input;
remove/dismiss and add/accept controls were present. No uncertainty was hidden
behind a green success state.

### Test and build results

- `npx tsc --noEmit -p tsconfig.app.json`: passed.
- `npm run lint`: passed.
- `npm test -- --run`: **276 passed / 276 tests, 28 files** (includes 11 new
  Phase 15 tests: full-width Japanese numbers, Japanese tie preservation, clean
  English title priority, mobile compact alternative, tight-number candidate
  filter, stale camera guard, duplicate/upload rules, Bulk confidence/tie/filter
  helpers; all previous 265 tests preserved).
- `npm run build`: passed (normal large-chunk warnings only).
- Not run in this phase: physical browser camera, real iPhone, real-background
  transition, live OCR engine failure injection, and new physical benchmark
  photos. Those remain open items.

### Remaining limitations

- Japanese exact printing remains unverified 0/2; `1252` only surfaces the
  tied `PMCG4-015`/`PMCG4-017` family in Needs Review, and `1256` Japanese face
  remains unreadable. No confirmed Japanese collector number is available.
- One multi-card face is still missed (`1256` middle). Pikachu `70/111` remains
  uncertain because the source photo has only ~6 px glyph height.
- Warm multi-card scan is still ~25.8 s desktop / ~18.3 s mobile compact on the
  VM; PaddleOCR number stages on unreadable inner cards dominate. No 1–2 s
  target is claimed.
- Mobile numbers come from forced mobile UA/profile in desktop Chromium, not a
  phone. Thermal, memory and Safari behaviour are unknown.
- No new Japanese benchmark ground truth was added because physical identities
  could not be confirmed beyond name; existing benchmark JSON was not modified.

### Tests still requiring a physical iPhone

- Real iOS Safari camera permission prompt, rear-camera selection, resolution,
  autofocus/exposure and continuous live video while scanning and between cards.
- Real iPhone first-load download/model caching in IndexedDB, worker/model
  initialization, reload recovery and memory use with the compact model.
- Real background/foreground interruptions and resume recovery.
- Safe-area layout, scrolling, touch targets and Diagnostics summary on a real
  iPhone screen.
- Physical Japanese card with a visible collector number to test exact Japanese
  printing identification end to end.

## Phase 16 — final mobile hardening and real-device test readiness (2026-12-22)

Baseline: Phase 15 commit `f53aebf`. No verification threshold was lowered;
no ground-truth file was changed. All benchmark photos are the same Phase 14/15
physical photos, measured through the same browser module API
(`analyzeSinglePhoto`, `skipCardmarket: true`) on the same cloud VM. Desktop =
desktop full profile. “Mobile compact” = desktop Chromium with the forced mobile
compact profile (`?ocrProfile=mobile`); in this run the iPhone user-agent
override did not take effect, so these are compact-profile timings only and
**do not imply iOS Safari behaviour**. **No physical iPhone or real-device
camera was tested.**

### Root causes found

1. **Camera selection and stale camera state** — the old constraint fallback
   list ended with `video: true`, which could silently land on the front camera,
   and there was no UI warning when that happened. `getLiveCameraStream` also
   accepted a muted (non-delivering) track as usable. On tab return, a dead or
   muted track could leave a frozen preview with no clear recovery path.
2. **Safari playback and interruption gaps** — the continuous scanner did not
   have a tap-to-play overlay for rejected autoplay, did not handle `pageshow`,
   muted/unmuted track events or a track ending while idle, and did not surface
   a camera notice. The one-photo scanner had no visibility resume check.
3. **Diagnostics gaps** — the summary did not show the selected camera/facing
   mode, browser profile, whether the last result was discarded as stale, or a
   model-cache indicator. Some raw technical errors could reach the user, and
   several camera/diagnostics controls were smaller than 44 px. The sticky
   header did not pad for the top safe area, and there were no coarse-pointer
   touch-target rules or `100dvh` fallback.
4. **Model cache visibility** — model archive downloads happen inside the OCR
   worker. Desktop Chromium does not expose those worker resource-timing entries
   to the main thread, so the model-cache value is `null` when the browser does
   not report it. Diagnostics now shows this explicitly instead of guessing.
5. **`px-9661256` missed middle card** — debug detection over 16 Q2 candidates
   found the middle overexposed face has an invalid foreground blob (fill 0.40)
   and no clean isolated quad. The only large nearby candidate is a merged
   envelope overlapping the front Charizard and is correctly replaced in
   dedupe. Changing the detection gate to keep it would add false or duplicate
   crops, so no threshold or detection code was changed.
6. **Japanese evidence** — no new physical Japanese card with a visible collector
   number was available. The existing partial title still cannot separate the
   tied `ja:PMCG4-015` / `ja:PMCG4-017` printings, so Japanese normalisation,
   tie handling and verification thresholds were left unchanged.

### Exact files changed

- `src/lib/camera.ts` — removed the silent `video: true` fallback;
  `describeCameraTrack` and `cameraSelectionNotice`; live/muted track handling
  in `getLiveCameraStream`.
- `src/lib/diagnosticText.ts` (new) — pure `plainScanError`,
  `browserProfileLabel`, `modelCacheFromEntries`.
- `src/lib/paddleOcr.ts` — `modelLoadedFromCache: boolean | null`,
  `refreshPaddleModelCacheStatus`, `detectModelCache`.
- `src/components/ScannerDiagnostics.tsx` — summary rows for camera status and
  selected camera, browser/device profile, OCR worker, model, model cache, last
  scan duration, plain-language last error, identified cards, review count and
  stale-discard status; stored local data row; 44 px buttons.
- `src/pages/FairScanPage.tsx` — camera notice banner, tap-to-start preview
  overlay, muted/unmuted and track-ended handling, visibility/pageshow restart
  and recovery, clearer status dot text, stale-discard timestamp, 44 px actions.
- `src/pages/ScanPage.tsx` — camera selection notice, visibility/pageshow
  live-track check with recovery message, 44 px camera actions.
- `src/index.css` — header top safe-area padding, `100dvh`, text-size-adjust,
  `touch-action: manipulation`, and coarse-pointer 44 px target rules.
- `src/tests/phase16.test.ts` (new, 5 tests) — camera notices, model-cache
  parsing, plain error text, browser profile labels, 15-second duplicate hold
  and rapid card-change rules.
- `OCR_BENCHMARK.md` — this Phase 16 section.

No changes: all OCR/verification thresholds, Japanese candidate/tie rules,
multi-card detector, ground-truth JSON, existing features and user workflows.

### Improvements made

- **iPhone Safari readiness (code audit + desktop simulation):** rear camera is
  requested first; there is no silent `video:true` fallback; if only a front
  camera is available the UI now states that clearly in the scanner and in
  Diagnostics. A muted or non-live track is stopped and reopened. The continuous
  scanner rechecks the track on `visibilitychange` / `pageshow`, restarts it
  when dead, shows “Camera interrupted · waiting to resume” on `mute`, recovers
  on `unmute`, stops with a clear error and Start camera button when the track
  ends, and offers “Tap to start the camera preview” when autoplay is rejected.
  The one-photo scanner verifies the track on return and explains how to recover.
  Safe-area top/bottom/left/right, `100dvh`, text scaling and 44 px touch
  targets are covered in CSS.
- **Diagnostics:** shows `Live · Back camera` / `Front camera` / `facing
  unknown`, browser profile (for example `iPhone · iOS 18.2 · Safari 18.2` on
  real iOS), OCR profile/device, worker status, model status, model-cache value,
  last scan duration and outcome, plain-language last error, successful
  identifications, cards awaiting review, stale-discard Yes/No with time, and
  local IndexedDB/local storage state. Raw errors are translated to normal-user
  wording.
- **Continuous scanning:** stale-result discard is recorded in Diagnostics;
  duplicate/rapid-change rules are verified by unit and synthetic-camera tests.
  No detection, retry or OCR policy was changed.

### Phase 15 versus Phase 16 benchmark comparison (English)

Single cards (same 6 photos):

| Profile | Verified | Uncertain | Name | Number | Top-1 printing | Cold first scan P15 → P16 | Warm average P15 → P16 (P16 range) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Desktop full | 5/6 → **5/6** | 1/6 → **1/6** (Pikachu) | 6/6 | 5/6 | 6/6 | 8.18 s → 10.06 s | 4.52 s → **5.33 s** (3.53–7.55 s) |
| Mobile compact | 5/6 → **5/6** | 1/6 → **1/6** (Pikachu) | 6/6 | 5/6 | 6/6 | 4.46 s → 7.64 s | 5.37 s → **5.66 s** (3.40–7.68 s) |

All six top-1 printings and five of six collector numbers are unchanged. Pikachu
`70/111` still stays uncertain. Phase 16 warm times are 0.3–0.8 s slower on
these runs; no OCR code changed in Phase 16, so this is VM/run variance, not a
speedup claim. Verified correctness remains 100% (no wrong printing added).

Multi-card photos:

| Photo | Cards detected P15 → P16 | Desktop P15 | Desktop P16 | Change | Mobile compact P15 | Mobile compact P16 | Change |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `px-8811594.jpg` | 2/2 → **2/2** | 14.65 s | **16.47 s** | +12.4% | 10.85 s | **9.36 s** | −13.8% |
| `px-9661252.jpg` | 4/4 → **4/4** | 29.45 s | **31.25 s** | +6.1% | 25.24 s | **15.56 s** | −38.4% |
| `px-9661254.jpg` | 4/4 → **4/4** | 26.00 s | **27.29 s** | +5.0% | 19.14 s | **14.32 s** | −25.2% |
| `px-9661256.jpg` | 3/4 → **3/4** | 33.13 s | **34.45 s** | +4.0% | 18.04 s | **16.95 s** | −6.0% |
| Four-photo average | 13/14 | 25.81 s | **27.36 s** | +6.0% | 18.32 s | **14.05 s** | −23.3% |
| Four-photo median | — | 27.73 s | **29.27 s** | +5.6% | 18.59 s | **14.94 s** | −19.6% |

Times vary between runs (Phase 15 already reported repeated `1252` desktop runs
of 29.45–35.89 s). No OCR speed change was made in Phase 16; the mobile compact
Timings were faster on this VM run while desktop was slightly slower. Treat
these as same-VM comparisons only, not phone timings. Per-card OCR-stage
timings recorded by the worker pool (they overlap across the desktop pool) were:
desktop `1256` 17.70 / 25.48 / 32.39 s and mobile compact `1256` 8.85 / 9.54 /
15.30 s; no retry policy was changed.

### English and Japanese results separately

- **English:** Verified 5/6 singles and all confirmed multi-card ground truth
  preserved: `881` right `en:sma-SV49` `SV49/SV94` verified, `1254` front
  `en:base4-4` `4/130` verified (mobile compact read `41130` with alternative
  `4`, still verified), `1252` front top-1 `en:base4-4` in Needs Review. No
  incorrect English printing was verified or auto-added on either profile.
- **Japanese:** Exact verified **0/2**; Japanese auto-added **0/2**; wrong
  English substituted **0**. `px-9661252` surfaces the tied
  `ja:PMCG4-015 わるいリザード` / `ja:PMCG4-017 わるいリザードン` in Needs Review
  on both desktop and mobile compact, with no collector number read.
  `px-9661256` Japanese face remains `unidentified`. No Japanese normalization or
  title-matching rule was changed because no new physical evidence was found.

### Multi-card detection and false detections

- Desktop and mobile compact both detected **13/14 true faces**, **0 false
  detections**, **0 duplicate crops**, with the same single miss (`1256` middle)
  as Phase 15. The table-fragment false crop on `1254` and hand/wrist crop on
  `934` stay removed.
- Status counts across the 13 detected faces in this Phase 16 run were
  **verified 2, Needs Review 4, unidentified 7** (Phase 15 was 2 / 5 / 6). One
  wrong-top ambiguous crop in `1256` came back `unidentified` instead of
  `needs-review`; it was not added in either phase, so automatic-add safety is
  unchanged.
- The `1256` middle-card investigation (above) found no safe threshold change;
  the detector is intentionally unchanged to avoid false or duplicate crops.

### Continuous scanning — synthetic camera simulation (NOT a physical iPhone)

Headless Chromium with a fake canvas video stream (1200×1800, 12 fps, real card
photos drawn into the frame). Same desktop profile and dev build.

- **15-second hold:** `real-blastoise-dark.jpg` was added as verified Blastoise,
  Base Set 2 `2/130` in 11.63 s (first scan after fresh page load). Kept in view
  for 15 s: still **1 entry**, 0 review, status “Identified Blastoise”, camera
  live, no duplicate.
- **Card change during OCR:** `real-charizard-binder.jpg` reached “Detecting card
  and identifying…” 1.30 s after presentation; `real-mewtwo-figurine.jpg`
  replaced it 0.22 s later. The Charizard result was discarded as stale
  (Diagnostics: “Yes · last at …”), and Mewtwo was added as verified Base Set 2
  `10/130` in 8.56 s after the swap. Entries were Blastoise + Mewtwo only;
  Charizard was not added under Mewtwo, review stayed 0, camera stayed live.
- **Several rapid changes:** three photos presented 350 ms apart (Charizard
  binder → Mewtwo figurine → Blastoise case); only the final card was added as
  verified Base Set 2 `2/130` after 17.67 s on a fresh page, with 1 entry,
  0 review, stale discard Yes, worker Ready, last error None.
- **Interruptions:** synthetic track `mute` → status “Camera interrupted.
  Waiting for the camera to resume.” with detail “The camera stays open…”, then
  `unmute` → “Detecting card…” live. `document.hidden` true→false +
  `visibilitychange` resumed to “Detecting card…” live. Track `ended` → camera
  panel “Camera not available / Camera stopped. Check camera permission or close
  other camera apps, then start it again.” with Start camera button; clicking
  Start camera reopened a fresh stream and reached live detecting again.
- **Camera selection:** a fake stream labelled “Front Camera” with facingMode
  `user` showed the banner “The front camera is in use because no rear camera
  was found. Turn the phone around to show the card, or use a browser with
  rear-camera access.” and Diagnostics showed “Front camera · Front Camera” plus
  the same notice. It did not pretend to be the rear camera.
- **Diagnostics in simulation:** camera “Live · Camera facing unknown” (fake
  stream has no facing setting), browser “macOS · Chrome 158.0.0.0”, profile
  “Desktop full · model small · desktop device”, worker “Ready (Web Worker)”,
  model “PP-OCRv6 small (about 31 MB on first use) loaded”, model cache “Not
  reported by this browser”, last scan “12.96 s · needs review … (camera)”, last
  error “None”, identified “2 cards in this session”, review “1 waiting in
  review”, stale “Yes · last at …”.
- Pause/resume behavior was simulated by events on the fake track. Real camera
  hardware interruption, real iOS backgrounding and live OCR engine failure
  injection were not run in a browser.

### iPhone Safari compatibility findings (audit + simulation, no physical iPhone)

- Requesting `facingMode: { ideal: 'environment' }` with high ideal resolution and
  continuous autofocus/exposure when the device exposes them is preserved. iOS
  may still return a front camera when no rear camera is available; this is now
  disclosed instead of silent, and a front-camera track is reported in
  Diagnostics.
- `muted`, `playsInline` and `autoPlay` are set on the preview video; a rejected
  `play()` now shows a tap-to-start overlay. Track-end, mute/unmute,
  visibilitychange and pageshow recovery are implemented and covered by
  synthetic tests. Camera permission and unsupported-browser errors remain
  user-facing plain text.
- IndexedDB / local-storage session recovery and Diagnostics local-data status
  are implemented and unit-tested; reload recovery was not run on a real iPhone.
- Model-cache detection is a best-effort resource-timing heuristic. In desktop
  Chromium worker-loaded model archives are not exposed, so the screen honestly
  says “Not reported by this browser”; the function can report `loaded from
  cache` when the browser exposes entries (for example a main-thread fallback).
- Safe-area padding, `100dvh`, text-size adjustment, tap-highlight removal and
  coarse-pointer 44 px targets were added. Layout/scroll behaviour on a real
  iPhone screen was not visually verified.

### Bulk Scan UI check

Uploaded `px-9661254.jpg` in desktop Chromium after creating a new Bulk session.
UI reported **4 cards detected · 2 identified · 1 added · 3 left for review**,
chips `All cards (4)`, `Review uncertain cards together (3)`, `Verified (1)`,
showed “Printing confirmed” and “Printing not confirmed” states and
`Added · Verified`, and “Open uncertain card” opened the correction controls
 with visible card-name and number search fields. No existing Bulk workflow was
removed.

### Test and build results

- `npx tsc --noEmit -p tsconfig.app.json`: **passed**.
- `npm run lint`: **passed**.
- `npm test -- --run`: **281 passed / 281 tests, 29 files** (includes 5 new
  Phase 16 tests; all previous 276 tests preserved).
- `npm run build`: **passed** (normal large-chunk warnings only).
- Synthetic continuous-camera, front-camera notice, Diagnostics and Bulk Scan
  checks: **passed** as detailed above.
- Failed tests: **none** in the final run.
- Not tested: physical iPhone/iOS Safari, real rear camera hardware, real-device
  permissions/autofocus/exposure, real background app switch, live OCR engine
  failure injection, real iPhone first-load model caching/memory, and a physical
  Japanese card with a visible collector number.

### Tests still requiring a physical iPhone

- Real iOS Safari camera permission prompt (allow, deny, revoke) and rear-camera
  selection with a real multi-camera device; confirm the front-camera banner
  appears only when iOS really falls back to the front camera.
- Real video playback/autoplay, `playsInline` behaviour, resolution, focus,
  exposure and thermal throttling during continuous scanning.
- Real app background/foreground switches, incoming calls, Camera Control /
  other app camera takeover, and muted/ended track recovery.
- Real iPhone first-load worker/model downloading, HTTP/IndexedDB cache state,
  reload recovery, memory use and cleanup with the compact model.
- Safe-area layout, scrolling and 44 px touch targets on a real notched iPhone,
  including the tap-to-start preview overlay and Diagnostics screen.
- Physical Japanese card with a visible collector number to verify exact
  Japanese printing end to end; physical multi-card photo set on a real iPhone.
