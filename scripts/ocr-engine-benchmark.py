#!/usr/bin/env python3
"""
PokeScan OCR engine benchmark.

Compares OCR engines on the SAME six labelled, perspective-corrected real card
photographs (the 900x1257 upright crops produced by PokeScan alignment).

Engines: tesseract.js (baseline, measured separately in the browser with the
app's existing pipeline), rapidocr (PP-OCRv4 ONNX), paddleocr (PP-OCRv5 mobile),
easyocr.

Usage:
  /tmp/ocrvenv/bin/python scripts/ocr-engine-benchmark.py --engine rapid --out .ocr-bench/results-rapid.json
  /tmp/ocrvenv/bin/python scripts/ocr-engine-benchmark.py --engine paddle --out .ocr-bench/results-paddle.json
  /tmp/ocrvenv/bin/python scripts/ocr-engine-benchmark.py --engine easy --out .ocr-bench/results-easy.json

The script first screens a small set of preprocessing variants on two
representative photos (low-contrast dark photo and a glare/binder photo), then
runs the best number variant and the title variants on all six photos.

Fairness rules:
  - Every engine gets identical preprocessed image files.
  - A collector number counts as correct only when the engine text itself
    contains the printed fraction (e.g. 2/130). Catalogue matching is not used.
  - A wrong fraction-shaped output counts as a false accepted number.
  - Missing fraction output counts as a miss, never as a correction.
"""
import argparse
import glob
import json
import os
import re
import resource
import sys
import time
import unicodedata

import cv2
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CROPS = os.path.join(ROOT, '.ocr-bench', 'crops')
WORK = os.path.join(ROOT, '.ocr-bench', 'inputs')

# Ground truth is read from the existing public manifest, never edited here.
def load_truth():
    with open(os.path.join(ROOT, 'public', 'benchmark', 'manifest.json')) as f:
        manifest = json.load(f)
    truth = {}
    for entry in manifest['entries']:
        if entry.get('kind') != 'real-photo':
            continue
        card = entry['cards'][0]
        truth[entry['id']] = {
            'name': card['name'],
            'number': card['collectorNumber'],
            'localId': card.get('localId') or card['collectorNumber'].split('/')[0],
            'setName': card.get('setName'),
            'language': card.get('language'),
        }
    return truth


def normalize(value):
    value = unicodedata.normalize('NFKC', str(value or '')).lower()
    return re.sub(r'[^a-z0-9]', '', value)


def norm_local(value):
    value = str(value or '').strip()
    prefix = re.match(r'^[A-Za-z]*', value).group(0).upper()
    digits = value[len(prefix):].lstrip('0') or '0'
    return prefix + digits


FRACTION_RE = re.compile(r'(?<![0-9A-Za-z])([A-Za-z]{0,4}\s?\d{1,4})\s*[/]\s*(\d{2,3})(?![0-9])')


def extract_fractions(lines):
    found = []
    for line in lines:
        for match in FRACTION_RE.finditer(line):
            local = re.sub(r'\s+', '', match.group(1))
            found.append(f'{local}/{match.group(2)}')
    return found


# ---------------------------------------------------------------------------
# Preprocessing (identical inputs for every engine)
# ---------------------------------------------------------------------------

def crop_box(img, box, out_width):
    w, h = img.size
    x0, y0, x1, y1 = box
    cropped = img.crop((int(w * x0), int(h * y0), int(w * x1), int(h * y1)))
    if out_width:
        ratio = out_width / cropped.width
        cropped = cropped.resize((out_width, max(1, int(round(cropped.height * ratio)))), Image.LANCZOS)
    return cropped


def to_gray_contrast(img):
    arr = np.array(img.convert('RGB'))
    gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
    lo, hi = np.percentile(gray, 2), np.percentile(gray, 98)
    if hi - lo < 8:
        hi = lo + 8
    norm = np.clip((gray.astype(np.float32) - lo) / (hi - lo) * 255, 0, 255).astype(np.uint8)
    # Unsharp mask keeps thin digit and slash strokes readable after upscaling.
    blur = cv2.GaussianBlur(norm, (0, 0), 1.0)
    sharp = cv2.addWeighted(norm, 1.45, blur, -0.45, 0)
    return Image.fromarray(sharp).convert('RGB')


def to_adaptive(img):
    arr = np.array(img.convert('RGB'))
    gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
    lo, hi = np.percentile(gray, 2), np.percentile(gray, 98)
    if hi - lo < 8:
        hi = lo + 8
    norm = np.clip((gray.astype(np.float32) - lo) / (hi - lo) * 255, 0, 255).astype(np.uint8)
    block = max(15, int(norm.shape[0] * 0.05) | 1)
    # Automatic polarity: choose the threshold that makes the minority of
    # pixels black, so light text on dark art and dark text on light borders
    # both become black text on white.
    dark_mean = float(norm.mean())
    if dark_mean < 110:
        # Bright text on dark background: invert first, then threshold.
        norm = 255 - norm
    binary = cv2.adaptiveThreshold(norm, 255, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY, block, 9)
    if binary.mean() < 127:
        binary = 255 - binary
    return Image.fromarray(binary).convert('RGB')


NUMBER_VARIANTS = {
    'bottom-full-plain': dict(box=(0.0, 0.84, 1.0, 1.0), width=None, mode='plain'),
    'bottom-full-3x-gray': dict(box=(0.0, 0.86, 1.0, 1.0), width=2700, mode='gray'),
    'bottom-right-3x-adaptive': dict(box=(0.55, 0.90, 1.0, 1.0), width=2400, mode='adaptive'),
    'number-line-3x-gray': dict(box=(0.55, 0.935, 1.0, 0.999), width=2400, mode='gray'),
    'number-line-3x-raw': dict(box=(0.55, 0.935, 1.0, 0.999), width=2400, mode='plain'),
}

TITLE_VARIANTS = {
    'title-band-plain': dict(box=(0.025, 0.02, 0.975, 0.235), width=1200, mode='plain'),
    'title-band-gray': dict(box=(0.025, 0.02, 0.975, 0.235), width=1200, mode='gray'),
}

SCREEN_IDS = ['real-blastoise-dark', 'real-charizard-binder']


def build_input(img, spec):
    crop = crop_box(img, spec['box'], spec['width'])
    if spec['mode'] == 'gray':
        return to_gray_contrast(crop)
    if spec['mode'] == 'adaptive':
        return to_adaptive(crop)
    return crop.convert('RGB')


def prepare_inputs(truth):
    os.makedirs(WORK, exist_ok=True)
    paths = {}
    for card_id in truth:
        img = Image.open(os.path.join(CROPS, card_id + '.jpg'))
        for group, variants in (('title', TITLE_VARIANTS), ('number', NUMBER_VARIANTS)):
            for label, spec in variants.items():
                out = build_input(img, spec)
                path = os.path.join(WORK, f'{card_id}__{group}__{label}.png')
                out.save(path)
                paths[(card_id, group, label)] = path
    return paths


# ---------------------------------------------------------------------------
# Engine wrappers
# ---------------------------------------------------------------------------

def run_rapid():
    from rapidocr_onnxruntime import RapidOCR
    engine = RapidOCR()

    def recognize(path):
        result, _ = engine(path)
        lines = []
        for box, text, score in result or []:
            b = [int(v) for v in box[0]] + [int(v) for v in box[2]]
            lines.append({'text': text, 'score': round(float(score), 3), 'box': b})
        return lines

    return engine, recognize, 'rapidocr-onnxruntime 1.4.4 (PP-OCRv4 det+rec ONNX)'


def run_easy():
    import easyocr
    reader = easyocr.Reader(['en'], gpu=False, verbose=False)

    def recognize(path):
        result = reader.readtext(path, detail=1, paragraph=False)
        lines = []
        for box, text, score in result:
            pts = np.array(box).reshape(-1, 2)
            b = [int(pts[:, 0].min()), int(pts[:, 1].min()), int(pts[:, 0].max()), int(pts[:, 1].max())]
            lines.append({'text': text, 'score': round(float(score), 3), 'box': b})
        return lines

    return reader, recognize, 'easyocr 1.7.2 (CRAFT + english_g2, CPU PyTorch)'


def run_paddle(model='PP-OCRv5_mobile', label=None):
    os.environ.setdefault('PADDLE_PDX_DISABLE_MODEL_SOURCE_CHECK', 'True')
    from paddleocr import PaddleOCR
    engine = PaddleOCR(
        lang='en',
        ocr_version='PP-OCRv5',
        text_detection_model_name=f'{model}_det',
        text_recognition_model_name=f'{model}_rec',
        use_doc_orientation_classify=False,
        use_doc_unwarping=False,
        use_textline_orientation=False,
        enable_mkldnn=False,
    )

    def recognize(path):
        result = engine.predict(path)
        lines = []
        for page in result:
            data = page if isinstance(page, dict) else page.json
            if isinstance(data, dict) and 'res' in data:
                data = data['res']
            texts = data.get('rec_texts', [])
            scores = data.get('rec_scores', [])
            boxes = data.get('rec_boxes', None)
            polys = data.get('rec_polys', None)
            for i, text in enumerate(texts):
                b = None
                if boxes is not None and i < len(boxes):
                    b = [int(v) for v in np.array(boxes[i]).reshape(-1)[:4]]
                elif polys is not None and i < len(polys):
                    pts = np.array(polys[i]).reshape(-1, 2)
                    b = [int(pts[:, 0].min()), int(pts[:, 1].min()), int(pts[:, 0].max()), int(pts[:, 1].max())]
                lines.append({
                    'text': text,
                    'score': round(float(scores[i]), 3) if i < len(scores) else 0,
                    'box': b,
                })
        return lines

    return engine, recognize, label or f'PaddleOCR 3.8.0 ({model} det+rec, PaddlePaddle CPU)'


def run_paddle_v6_small():
    return run_paddle('PP-OCRv6_small', 'PaddleOCR 3.8.0 (PP-OCRv6 small det+rec, PaddlePaddle CPU)')


def run_paddle_v6_tiny():
    return run_paddle('PP-OCRv6_tiny', 'PaddleOCR 3.8.0 (PP-OCRv6 tiny det+rec, PaddlePaddle CPU)')


ENGINES = {
    'rapid': run_rapid,
    'easy': run_easy,
    'paddle': run_paddle,
    'paddle6': run_paddle_v6_small,
    'paddle6tiny': run_paddle_v6_tiny,
}


def timed_recognize(recognize, path):
    start = time.perf_counter()
    lines = recognize(path)
    ms = (time.perf_counter() - start) * 1000
    return lines, ms


def evaluate_number(lines, truth):
    texts = [line['text'] for line in lines]
    fractions = extract_fractions(texts)
    expected = truth['number']
    exp_local, exp_total = expected.split('/')
    correct = any(
        norm_local(f.split('/')[0]) == norm_local(exp_local) and f.split('/')[1] == exp_total
        for f in fractions
    )
    wrong = [f for f in fractions if norm_local(f.split('/')[0]) != norm_local(exp_local) or f.split('/')[1] != exp_total]
    return {
        'fractions': fractions,
        'correct': correct,
        'wrongFractions': wrong,
        'falseAccepted': bool(wrong) and not correct,
        'texts': texts,
        'lines': lines,
    }


def evaluate_name(lines, truth):
    texts = [line['text'] for line in lines]
    expected = normalize(truth['name'])
    matches = [t for t in texts if expected and expected in normalize(t)]
    return {'found': bool(matches), 'matchedText': matches, 'texts': texts, 'lines': lines}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--engine', required=True, choices=sorted(ENGINES))
    parser.add_argument('--out', required=True)
    parser.add_argument('--reuse-inputs', action='store_true')
    args = parser.parse_args()

    truth = load_truth()
    paths = prepare_inputs(truth)

    start_total = time.perf_counter()
    engine, recognize, engine_name = ENGINES[args.engine]()
    load_ms = (time.perf_counter() - start_total) * 1000

    # Warm up once on a small neutral image so timed runs are warm runs.
    warm_path = paths[('real-blastoise-dark', 'number', 'bottom-full-plain')]
    recognize(warm_path)
    warm_call_ms = None
    for _ in range(2):
        _, ms = timed_recognize(recognize, warm_path)
        warm_call_ms = ms if warm_call_ms is None else min(warm_call_ms, ms)

    # Stage 1: screen number preprocessing on two representative photos.
    screening = {}
    for card_id in SCREEN_IDS:
        screening[card_id] = {}
        for label in NUMBER_VARIANTS:
            lines, ms = timed_recognize(recognize, paths[(card_id, 'number', label)])
            screening[card_id][label] = {
                'ms': round(ms, 1),
                **evaluate_number(lines, truth[card_id]),
            }

    # Pick the number variant with the most correct fractions, then fewest
    # false accepts, then fastest average time.
    def variant_rank(label):
        rows = [screening[card_id][label] for card_id in SCREEN_IDS]
        correct = sum(row['correct'] for row in rows)
        false = sum(row['falseAccepted'] for row in rows)
        avg_ms = sum(row['ms'] for row in rows) / len(rows)
        return (-correct, false, avg_ms)

    ranked_number = sorted(NUMBER_VARIANTS, key=variant_rank)
    selected_number = ranked_number[0]

    # Stage 2: run selected number variant and title variants on all six photos.
    results = {}
    for card_id, card_truth in truth.items():
        title_runs = {}
        for label in TITLE_VARIANTS:
            lines, ms = timed_recognize(recognize, paths[(card_id, 'title', label)])
            title_runs[label] = {'ms': round(ms, 1), **evaluate_name(lines, card_truth)}

        number_runs = {}
        for label in [selected_number] + [v for v in NUMBER_VARIANTS if v != selected_number]:
            lines, ms = timed_recognize(recognize, paths[(card_id, 'number', label)])
            number_runs[label] = {'ms': round(ms, 1), **evaluate_number(lines, card_truth)}

        results[card_id] = {
            'truth': card_truth,
            'title': title_runs,
            'number': number_runs,
            'selectedNumberVariant': selected_number,
        }

    # Summary metrics.
    def summarize(ids):
        name_found = 0
        num_correct = 0
        num_wrong_false = 0
        num_any = 0
        times = []
        for card_id in ids:
            row = results[card_id]
            best_title = row['title']['title-band-gray' if row['title']['title-band-gray']['found'] else 'title-band-plain']
            if best_title['found']:
                name_found += 1
            num = row['number'][selected_number]
            if num['correct']:
                num_correct += 1
            if num['falseAccepted']:
                num_wrong_false += 1
            if num['fractions']:
                num_any += 1
            times.append(min(best_title['ms'], 10 ** 9) + num['ms'])
        return {
            'photos': len(ids),
            'nameFound': name_found,
            'numberCorrect': num_correct,
            'numberFalseAccepted': num_wrong_false,
            'numberAnyFraction': num_any,
            'avgPipelineMs': round(sum(times) / len(times), 1) if times else None,
        }

    out = {
        'engineKey': args.engine,
        'engine': engine_name,
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        'loadMs': round(load_ms, 1),
        'warmMinMs': round(warm_call_ms, 1) if warm_call_ms is not None else None,
        'peakRssMb': round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024, 1),
        'screenIds': SCREEN_IDS,
        'numberScreening': screening,
        'numberVariantRanking': ranked_number,
        'selectedNumberVariant': selected_number,
        'titleVariants': list(TITLE_VARIANTS),
        'numberVariants': list(NUMBER_VARIANTS),
        'results': results,
        'summary': {
            'allSix': summarize(list(truth)),
            'screenedTwo': summarize(SCREEN_IDS),
        },
    }
    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, 'w') as f:
        json.dump(out, f, indent=2)
    print(f'[{args.engine}] selected={selected_number} summary={out["summary"]["allSix"]} loadMs={out["loadMs"]} warmMs={out["warmMinMs"]} rssMb={out["peakRssMb"]}')


if __name__ == '__main__':
    main()
