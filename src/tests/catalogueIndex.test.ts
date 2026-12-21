import { describe, expect, it } from 'vitest';
import { filterCardsByNumber, nameQueryScore, rankCardsByName } from '@/lib/catalogueIndex';
import type { TcgCardBrief } from '@/lib/tcgdex';

const CARDS: TcgCardBrief[] = [
  { id: 'base1-4', localId: '4', name: 'Charizard' },
  { id: 'base4-4', localId: '4', name: 'Charizard' },
  { id: 'sv03-125', localId: '125', name: 'Charizard ex' },
  { id: 'sv03.5-006', localId: '006', name: 'Charizard ex' },
  { id: 'basep-1', localId: '1', name: 'Pikachu' },
  { id: 'sv08.5-028', localId: '028', name: 'Pikachu ex' },
  { id: 'sv03.5-151', localId: '151', name: 'Mew ex' },
  { id: 'base1-10', localId: '10', name: 'Mewtwo' },
  { id: 'base1-22', localId: '22', name: 'Pidgeotto' },
];

describe('catalogue name search', () => {
  it('matches names case-insensitively and exactly', () => {
    expect(nameQueryScore('charizard', 'Charizard')).toBe(1);
    expect(nameQueryScore('PIKACHU', 'Pikachu')).toBe(1);
  });

  it('matches partial names and whole words', () => {
    expect(nameQueryScore('pika', 'Pikachu')).toBeGreaterThan(0.8);
    expect(nameQueryScore('Charizard', 'Charizard ex')).toBeGreaterThan(0.9);
    expect(nameQueryScore('Mew', 'Mewtwo')).toBeGreaterThanOrEqual(0.8);
  });

  it('tolerates one-letter typos for longer names', () => {
    expect(nameQueryScore('Charizrd', 'Charizard')).toBeGreaterThanOrEqual(0.72);
    expect(nameQueryScore('Mewto', 'Mewtwo')).toBeGreaterThanOrEqual(0.72);
  });

  it('does not match unrelated Pokémon names', () => {
    expect(nameQueryScore('Charizard', 'Pikachu')).toBe(0);
    expect(nameQueryScore('Charizard', 'Blastoise')).toBe(0);
    expect(nameQueryScore('Pikachu', 'Pidgeotto')).toBe(0);
  });

  it('returns every matching printing instead of one arbitrary result', () => {
    const ranked = rankCardsByName(CARDS, 'Charizard');
    expect(ranked.length).toBe(4);
    expect(ranked.every((item) => item.brief.name.startsWith('Charizard'))).toBe(true);
    expect(new Set(ranked.map((item) => item.brief.id)).size).toBe(4);
  });

  it('ranks exact names above expanded form names', () => {
    const ranked = rankCardsByName(CARDS, 'Pikachu');
    expect(ranked[0].brief.name).toBe('Pikachu');
    expect(ranked.some((item) => item.brief.name === 'Pikachu ex')).toBe(true);
  });

  it('ranks a typo search to real cards and excludes unrelated ones', () => {
    const ranked = rankCardsByName(CARDS, 'charizrd');
    expect(ranked.map((item) => item.brief.name).sort()).toEqual(['Charizard', 'Charizard', 'Charizard ex', 'Charizard ex']);
  });
});

describe('catalogue number filter', () => {
  it('filters strictly by collector number and ignores leading zeros', () => {
    expect(filterCardsByNumber(CARDS, '4').map((card) => card.id)).toEqual(['base1-4', 'base4-4']);
    expect(filterCardsByNumber(CARDS, '006').map((card) => card.id)).toEqual(['sv03.5-006']);
    expect(filterCardsByNumber(CARDS, '999')).toEqual([]);
  });
});
