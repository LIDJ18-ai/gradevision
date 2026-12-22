import { describe, expect, it } from 'vitest';
import { cleanTitleLine, extractNameQueries, parseOcr, scoreCandidate } from '@/lib/ocrParse';
import { parseCollectorNumberText } from '@/lib/collectorNumber';
import { titleNeedsPaddleFallback } from '@/lib/cardReader';

describe('Phase 11 real-photo title recovery', () => {
  it('splits glued form suffixes read by PaddleOCR', () => {
    expect(cleanTitleLine('CharizardV')).toBe('Charizard V');
    expect(cleanTitleLine('PikachuVMAX')).toBe('Pikachu VMAX');
    expect(cleanTitleLine('MewtwoGX')).toBe('Mewtwo GX');
    expect(cleanTitleLine('Charizardex')).toBe('Charizard ex');
    expect(extractNameQueries([cleanTitleLine('CharizardV')])).toContain('Charizard V');
  });

  it('asks for a Paddle title second read only when Tesseract is weak or noisy', () => {
    expect(titleNeedsPaddleFallback({ accepted: false, confidence: 0, lines: [] })).toBe(true);
    expect(titleNeedsPaddleFallback({ accepted: true, confidence: 55, lines: ['charizard 120 er'] })).toBe(true);
    expect(titleNeedsPaddleFallback({ accepted: true, confidence: 74, lines: ['pr sered en, ty'] })).toBe(true);
    expect(titleNeedsPaddleFallback({ accepted: true, confidence: 79, lines: ['pikachu so hp'] })).toBe(false);
    expect(titleNeedsPaddleFallback({ accepted: true, confidence: 90, lines: ['Charizard V'] })).toBe(false);
  });

  it('reads Shiny Vault letter-prefixed collector numbers', () => {
    expect(parseCollectorNumberText('SV49/SV94')).toMatchObject({ localId: 'SV49', total: '94' });
  });

  it('keeps a plain Charizard below Charizard V when the title reads Charizard V', () => {
    const parse = parseOcr({ topText: "Charizard V", bottomText: '', confidence: 90 });
    const plain = scoreCandidate(parse, { name: 'Charizard', localId: '4', language: 'en', setOfficial: 130, setTotal: 130 }, undefined, 'en');
    const v = scoreCandidate(parse, { name: 'Charizard V', localId: '79', language: 'en', setOfficial: 73, setTotal: 73 }, 0.37, 'en');
    expect(v.score).toBeGreaterThan(plain.score);
  });

  it('does not let a candidate without artwork outrank a visually matched candidate', () => {
    const parse = parseOcr({ topText: 'Charizard', bottomText: '', confidence: 90 });
    const matched = scoreCandidate(
      parse,
      { name: 'Charizard', localId: '4', language: 'en', setOfficial: 130, setTotal: 130, setId: 'base4' },
      0.58,
      'en'
    );
    const noArtwork = scoreCandidate(
      parse,
      { name: 'Charizard', localId: '1', language: 'en', setOfficial: 160, setTotal: 160, setId: '2024sv' },
      undefined,
      'en'
    );
    expect(matched.score).toBeGreaterThan(noArtwork.score);
  });
});
