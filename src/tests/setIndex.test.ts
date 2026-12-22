import { describe, expect, it } from 'vitest';
import {
  filterCardsBySet,
  findSetsByCode,
  parseManualCardQuery,
  type SetIndexEntry,
} from '@/lib/setIndex';
import {
  buildInkField,
  scoreSymbolMask,
  trimInkMask,
  type SymbolMask,
} from '@/lib/setSymbolRecognition';

const index: SetIndexEntry[] = [
  {
    id: 'me04',
    name: 'Chaos Rising',
    abbreviation: 'CRI',
    tcgOnline: null,
    symbol: 'https://assets.tcgdex.net/univ/me/me04/symbol',
    serie: 'Mega Evolution',
  },
  {
    id: 'me01',
    name: 'Mega Evolution',
    abbreviation: 'MEG',
    tcgOnline: null,
    symbol: 'https://assets.tcgdex.net/univ/me/me01/symbol',
    serie: 'Mega Evolution',
  },
  {
    id: 'sm4',
    name: 'Crimson Invasion',
    abbreviation: 'CIN',
    tcgOnline: 'CIN',
    symbol: 'https://assets.tcgdex.net/univ/sm/sm4/symbol',
    serie: 'Sun & Moon',
  },
];

describe('Set code search', () => {
  it('resolves CRI to Chaos Rising (me04) and card 038 to Phantump', () => {
    const sets = findSetsByCode(index, 'CRI');
    expect(sets.map((set) => set.id)).toEqual(['me04']);
    const parsed = parseManualCardQuery('CRI 038', '', index);
    expect(parsed.setIds).toEqual(['me04']);
    expect(parsed.number).toBe('038');
    expect(parsed.nameQuery).toBe('');
    expect(parsed.setCodes).toEqual(['CRI']);
    expect(parsed.total).toBe('');
  });

  it('resolves a set id with digits (SV03) and keeps a typed fraction total', () => {
    const setIndexWithSv: SetIndexEntry[] = [
      ...index,
      { id: 'sv03', name: 'Obsidian Flames', abbreviation: 'OBF', tcgOnline: null, symbol: null, serie: 'Scarlet & Violet' },
    ];
    const sv = parseManualCardQuery('SV03 125', '', setIndexWithSv);
    expect(sv.setIds).toEqual(['sv03']);
    expect(sv.number).toBe('125');
    expect(sv.nameQuery).toBe('');
    const fraction = parseManualCardQuery('Blastoise 2/130', '', index);
    expect(fraction.nameQuery).toBe('Blastoise');
    expect(fraction.number).toBe('2');
    expect(fraction.total).toBe('130');
  });

  it('keeps a typed card name and resolves a set code or number in the same query', () => {
    const parsed = parseManualCardQuery('Phantump CRI038', '', index);
    expect(parsed.nameQuery).toBe('Phantump');
    expect(parsed.setIds).toEqual(['me04']);
    expect(parsed.number).toBe('038');
    const split = parseManualCardQuery('Pikachu', '70', index);
    expect(split.nameQuery).toBe('Pikachu');
    expect(split.number).toBe('70');
    expect(split.setIds).toEqual([]);
  });

  it('does not treat a normal card-name word as a set code', () => {
    const parsed = parseManualCardQuery('Mew ex', '', index);
    expect(parsed.nameQuery).toBe('Mew ex');
    expect(parsed.setIds).toEqual([]);
  });

  it('filters catalogue cards by set and collector number with leading zeros ignored', () => {
    const cards = [
      { id: 'me04-038', localId: '038', name: 'Phantump' },
      { id: 'me04-039', localId: '039', name: 'Trevenant' },
      { id: 'me01-038', localId: '038', name: 'Other' },
    ];
    const found = filterCardsBySet(cards, ['me04'], '38', '', () => 1);
    expect(found.map((item) => item.brief.id)).toEqual(['me04-038']);
  });
});

function plusMask(width: number, height: number): SymbolMask {
  const ink = new Uint8Array(width * height);
  const midX = Math.floor(width / 2);
  const midY = Math.floor(height / 2);
  for (let x = 1; x < width - 1; x++) ink[midY * width + x] = 1;
  for (let y = 1; y < height - 1; y++) ink[y * width + midX] = 1;
  const trimmed = trimInkMask(ink, width, height);
  if (!trimmed) throw new Error('empty mask');
  return { setId: 'test', ...trimmed };
}

function barMask(width: number, height: number): SymbolMask {
  const ink = new Uint8Array(width * height);
  const midY = Math.floor(height / 2);
  for (let x = 1; x < width - 1; x++) ink[midY * width + x] = 1;
  const trimmed = trimInkMask(ink, width, height);
  if (!trimmed) throw new Error('empty mask');
  return { setId: 'test', ...trimmed };
}

describe('Expansion-symbol template matching', () => {
  it('scores the matching symbol higher than a different symbol on the same crop', () => {
    const width = 44;
    const height = 16;
    const gray = new Float32Array(width * height).fill(0.95);
    // Dark plus sign drawn in the field.
    for (let x = 10; x < 22; x++) gray[8 * width + x] = 0.1;
    for (let y = 4; y < 13; y++) gray[y * width + 16] = 0.1;
    const field = buildInkField(gray, width, height);
    const plusScore = scoreSymbolMask(field, width, height, plusMask(13, 13));
    const barScore = scoreSymbolMask(field, width, height, barMask(13, 13));
    expect(plusScore).toBeGreaterThan(0.6);
    expect(plusScore).toBeGreaterThan(barScore + 0.1);
  });

  it('trims an empty mask to null', () => {
    expect(trimInkMask(new Uint8Array(16), 4, 4)).toBeNull();
  });
});
