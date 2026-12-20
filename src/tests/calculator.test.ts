import { describe, expect, it } from 'vitest';
import {
  calculateBuyingPrice,
  convertEurToSek,
  parsePercentageInput,
  parsePriceInput,
} from '@/lib/calculator';

describe('buying calculator', () => {
  it('uses the required reference x percentage / 100 formula', () => {
    expect(calculateBuyingPrice(100, 70)).toBe(70);
    expect(calculateBuyingPrice(100, 75)).toBe(75);
    expect(calculateBuyingPrice(100, 80)).toBe(80);
    expect(calculateBuyingPrice(100, 85)).toBe(85);
    expect(calculateBuyingPrice(100, 90)).toBe(90);
  });

  it('rounds to whole cents without floating point noise', () => {
    expect(calculateBuyingPrice(0.1, 70)).toBe(0.07);
    expect(calculateBuyingPrice(109.99, 75)).toBe(82.49);
    expect(calculateBuyingPrice(109.99, 80)).toBe(87.99);
    expect(calculateBuyingPrice(7.77, 85)).toBe(6.6);
    expect(calculateBuyingPrice(145, 82.5)).toBe(119.63);
  });

  it('never turns a missing or invalid reference into a price', () => {
    expect(calculateBuyingPrice(0, 80)).toBeNull();
    expect(calculateBuyingPrice(-5, 80)).toBeNull();
    expect(calculateBuyingPrice(Number.NaN, 80)).toBeNull();
    expect(calculateBuyingPrice(Number.POSITIVE_INFINITY, 80)).toBeNull();
  });

  it('rejects percentages outside 1–100', () => {
    expect(calculateBuyingPrice(100, 0)).toBeNull();
    expect(calculateBuyingPrice(100, -10)).toBeNull();
    expect(calculateBuyingPrice(100, 100.01)).toBeNull();
    expect(calculateBuyingPrice(100, 100)).toBe(100);
  });

  it('parses custom percentages with a dot or comma', () => {
    expect(parsePercentageInput('80')).toBe(80);
    expect(parsePercentageInput(' 82,5 ')).toBe(82.5);
    expect(parsePercentageInput('100')).toBe(100);
    expect(parsePercentageInput('0')).toBeNull();
    expect(parsePercentageInput('101')).toBeNull();
    expect(parsePercentageInput('80.555')).toBeNull();
    expect(parsePercentageInput('abc')).toBeNull();
    expect(parsePercentageInput('')).toBeNull();
  });

  it('parses manual listing prices and rejects zero or malformed values', () => {
    expect(parsePriceInput('124.99')).toBe(124.99);
    expect(parsePriceInput('124,5')).toBe(124.5);
    expect(parsePriceInput(' 0.02 ')).toBe(0.02);
    expect(parsePriceInput('0')).toBeNull();
    expect(parsePriceInput('-1')).toBeNull();
    expect(parsePriceInput('')).toBeNull();
    expect(parsePriceInput('1.999')).toBeNull();
    expect(parsePriceInput('12 euros')).toBeNull();
  });

  it('converts EUR to SEK only with a valid rate', () => {
    expect(convertEurToSek(100, 11.3088)).toBe(1130.88);
    expect(convertEurToSek(0.1, 11.3088)).toBe(1.13);
    expect(convertEurToSek(100, 0)).toBeNull();
    expect(convertEurToSek(100, -1)).toBeNull();
    expect(convertEurToSek(-1, 11.3)).toBeNull();
  });
});
