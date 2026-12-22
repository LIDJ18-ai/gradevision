import { describe, expect, it } from 'vitest';
import { symbolMaskOverlap } from '@/lib/setSymbolRecognition';
import { resolveSetSymbolEvidence } from '@/lib/setSymbol';

function bitsFrom(pattern: string[]): Uint8Array {
  const bits = new Uint8Array(256);
  for (let y = 0; y < 16; y++) {
    for (let x = 0; x < 16; x++) {
      bits[y * 16 + x] = pattern[y]?.[x] === '#' ? 1 : 0;
    }
  }
  return bits;
}

function softFrom(bits: Uint8Array): Float32Array {
  const soft = new Float32Array(256);
  for (let i = 0; i < 256; i++) soft[i] = bits[i];
  return soft;
}

function plus(): string[] {
  const rows = Array.from({ length: 16 }, () => '................');
  for (let x = 2; x < 14; x++) rows[7] = rows[7].slice(0, x) + '#' + rows[7].slice(x + 1);
  for (let y = 2; y < 14; y++) rows[y] = rows[y].slice(0, 7) + '#' + rows[y].slice(8);
  return rows;
}

function bar(): string[] {
  const rows = Array.from({ length: 16 }, () => '................');
  for (let x = 2; x < 14; x++) rows[7] = rows[7].slice(0, x) + '#' + rows[7].slice(x + 1);
  return rows;
}

describe('Glyph-mask symbol comparison', () => {
  it('gives a high overlap score to the same shape and a low score to a different shape', () => {
    const plusBits = bitsFrom(plus());
    const barBits = bitsFrom(bar());
    const glyph = softFrom(plusBits);
    const same = symbolMaskOverlap(glyph, plusBits, 1, 1);
    const different = symbolMaskOverlap(glyph, barBits, 1, 1);
    expect(same).toBeGreaterThan(0.95);
    expect(different).toBeLessThan(0.6);
  });

  it('rejects a template whose aspect ratio is far from the printed glyph', () => {
    const bits = bitsFrom(plus());
    expect(symbolMaskOverlap(softFrom(bits), bits, 1.0, 3.0)).toBe(0);
  });

  it('keeps an unknown symbol unknown when the best match is weak or ambiguous', () => {
    const weak = resolveSetSymbolEvidence([{ setId: 'base4', score: 0.4 }, { setId: 'base1', score: 0.3 }]);
    expect(weak.strength).toBe('none');
    expect(weak.setId).toBeNull();
    const tied = resolveSetSymbolEvidence([{ setId: 'swsh4', score: 0.5 }, { setId: 'swsh1', score: 0.48 }]);
    expect(tied.strength).toBe('weak');
    expect(tied.setId).toBeNull();
    const clear = resolveSetSymbolEvidence([{ setId: 'swsh4', score: 0.75 }, { setId: 'swsh1', score: 0.45 }]);
    expect(clear.strength).toBe('supporting');
    expect(clear.setId).toBe('swsh4');
  });
});
