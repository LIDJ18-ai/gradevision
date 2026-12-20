import { describe, expect, it } from 'vitest';
import { rarityDisplay, rarityInfo } from '@/lib/rarity';

describe('rarityInfo', () => {
  it('normalizes the main modern rarity labels', () => {
    expect(rarityInfo('Illustration Rare')).toMatchObject({ label: 'Illustration Rare', code: 'IR' });
    expect(rarityInfo('Special Illustration Rare')).toMatchObject({
      label: 'Special Illustration Rare',
      code: 'SIR',
    });
    expect(rarityInfo('Ultra Rare')).toMatchObject({ label: 'Ultra Rare', code: 'UR' });
    expect(rarityInfo('Hyper Rare')).toMatchObject({ label: 'Hyper Rare', code: 'HR' });
    expect(rarityInfo('Secret Rare')).toMatchObject({ label: 'Secret Rare', code: 'SAR' });
  });

  it('keeps rarity separate from finish wording like holo or reverse holo', () => {
    expect(rarityInfo('Rare Holo').code).toBe('RH');
    expect(rarityInfo('Reverse Holo')).toMatchObject({ code: null, label: 'Reverse Holo' });
    expect(rarityInfo(null)).toMatchObject({ label: 'Rarity not listed', code: null });
  });
});

describe('rarityDisplay', () => {
  it('uses stored normalized rarity and falls back to the raw value', () => {
    expect(
      rarityDisplay({ rarity: 'Special Illustration Rare', rarityLabel: 'Special Illustration Rare', rarityCode: 'SIR' })
    ).toBe('Special Illustration Rare (SIR)');
    expect(rarityDisplay({ rarity: 'Illustration Rare', rarityLabel: null, rarityCode: null })).toBe(
      'Illustration Rare (IR)'
    );
    expect(rarityDisplay({ rarity: null, rarityLabel: null, rarityCode: null })).toBe('Rarity not listed');
  });
});
