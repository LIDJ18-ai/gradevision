import { describe, expect, it } from 'vitest';
import { scoreCardShape } from '@/lib/cardDetect';

describe('Phase 9 card shape gate', () => {
  it('accepts a solid card-proportioned object', () => {
    const fit = scoreCardShape({ area: 0.9 * 630 * 880, major: 880, minor: 630, imageArea: 1000 * 1400 });
    expect(fit.valid).toBe(true);
    expect(fit.aspect).toBeCloseTo(63 / 88, 2);
    expect(fit.score).toBeGreaterThan(0.8);
  });

  it('rejects a wide strip and a tiny object', () => {
    expect(scoreCardShape({ area: 0.9 * 250 * 700, major: 700, minor: 250, imageArea: 1000 * 1400 }).valid).toBe(false);
    expect(scoreCardShape({ area: 40 * 60, major: 60, minor: 40, imageArea: 1000 * 1400 }).valid).toBe(false);
  });

  it('rejects a card-shaped but ragged object', () => {
    const fit = scoreCardShape({ area: 0.4 * 630 * 880, major: 880, minor: 630, imageArea: 1000 * 1400 });
    expect(fit.valid).toBe(false);
    expect(fit.reason).toMatch(/rectangular/);
  });
});
