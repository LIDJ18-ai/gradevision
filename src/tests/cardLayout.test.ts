import { describe, expect, it } from 'vitest';
import {
  generationFromSerie,
  generationFromSetId,
  profileForGeneration,
  profileForNumberSide,
  symbolSearchRegion,
} from '@/lib/cardLayout';
import { chooseScanTarget } from '@/lib/cardDetect';

describe('Era-aware card layout profiles', () => {
  it('maps every requested generation series to its layout side', () => {
    expect(generationFromSerie('Diamond & Pearl')).toBe('diamond-pearl');
    expect(generationFromSerie('Platinum')).toBe('platinum');
    expect(generationFromSerie('HeartGold & SoulSilver')).toBe('heartgold-soulsilver');
    expect(generationFromSerie('Black & White')).toBe('black-white');
    expect(generationFromSerie('XY')).toBe('xy');
    expect(generationFromSerie('Sun & Moon')).toBe('sun-moon');
    expect(generationFromSerie('Sword & Shield')).toBe('sword-shield');
    expect(generationFromSerie('Scarlet & Violet')).toBe('scarlet-violet');
    expect(generationFromSerie('Mega Evolution')).toBe('mega-evolution');
    expect(generationFromSerie('Base')).toBe('classic');
    // Collector number side: classic through XY is bottom-right, modern is bottom-left.
    expect(profileForGeneration('classic').numberSide).toBe('right');
    expect(profileForGeneration('diamond-pearl').numberSide).toBe('right');
    expect(profileForGeneration('platinum').numberSide).toBe('right');
    expect(profileForGeneration('heartgold-soulsilver').numberSide).toBe('right');
    expect(profileForGeneration('black-white').numberSide).toBe('right');
    expect(profileForGeneration('xy').numberSide).toBe('right');
    expect(profileForGeneration('sun-moon').numberSide).toBe('left');
    expect(profileForGeneration('sword-shield').numberSide).toBe('left');
    expect(profileForGeneration('scarlet-violet').numberSide).toBe('left');
    expect(profileForGeneration('mega-evolution').numberSide).toBe('left');
    expect(profileForGeneration('mega-evolution').printedSetCode).toBe(true);
    expect(profileForGeneration('classic').printedSetCode).toBe(false);
  });

  it('falls back to set id families when the series name is missing', () => {
    expect(generationFromSetId('dp1')).toBe('diamond-pearl');
    expect(generationFromSetId('pl4')).toBe('platinum');
    expect(generationFromSetId('hgss2')).toBe('heartgold-soulsilver');
    expect(generationFromSetId('bw5')).toBe('black-white');
    expect(generationFromSetId('xy12')).toBe('xy');
    expect(generationFromSetId('sm12')).toBe('sun-moon');
    expect(generationFromSetId('swsh4')).toBe('sword-shield');
    expect(generationFromSetId('sv03')).toBe('scarlet-violet');
    expect(generationFromSetId('me04')).toBe('mega-evolution');
    expect(generationFromSetId('base4')).toBe('classic');
  });

  it('puts the symbol window on the observed number side', () => {
    const right = symbolSearchRegion('right', { x0: 0.82, y0: 0.955, x1: 0.9, y1: 0.98 });
    expect(right.x0).toBeGreaterThan(0.9);
    expect(right.x1).toBeGreaterThan(right.x0);
    const left = symbolSearchRegion('left', { x0: 0.14, y0: 0.94, x1: 0.22, y1: 0.97 });
    expect(left.x0).toBeLessThan(0.05);
    expect(left.x1).toBeLessThan(0.14);
    expect(profileForNumberSide('left').numberSide).toBe('left');
    expect(profileForNumberSide('right').numberSide).toBe('right');
  });
});

function cardAt(cx: number, cy: number, areaFraction: number, detectionScore = 0.9) {
  return {
    center: { x: cx, y: cy },
    box: { x: cx - 50, y: cy - 70, width: 100, height: 140 },
    detectionScore,
    areaFraction,
  };
}

describe('Central scan target selection', () => {
  it('chooses the card held in the central scanning area over background cards', () => {
    const background = cardAt(200, 180, 0.22, 0.95);
    const center = cardAt(500, 400, 0.16, 0.86);
    const other = cardAt(820, 610, 0.2, 0.9);
    expect(chooseScanTarget([background, center, other], 1000, 800)).toBe(center);
  });

  it('returns the only card when one card is detected', () => {
    const only = cardAt(100, 100, 0.05, 0.5);
    expect(chooseScanTarget([only], 1000, 800)).toBe(only);
  });
});
