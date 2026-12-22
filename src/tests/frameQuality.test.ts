import { describe, expect, it } from 'vitest';
import {
  FRAME_SAME_THRESHOLD,
  FRAME_SIGNATURE_SIZE,
  frameSignatureDifference,
  framesLookSame,
} from '@/lib/frameQuality';

function signature(value: number, overrides: Record<number, number> = {}): Uint8Array {
  const out = new Uint8Array(FRAME_SIGNATURE_SIZE * FRAME_SIGNATURE_SIZE).fill(value);
  for (const [index, next] of Object.entries(overrides)) out[Number(index)] = next;
  return out;
}

describe('camera frame comparison', () => {
  it('treats two captures of the same view as the same frame', () => {
    const a = signature(100);
    const b = signature(102);
    expect(frameSignatureDifference(a, b)).toBe(2);
    expect(framesLookSame(a, b)).toBe(true);
  });

  it('treats a clearly different view as a new frame', () => {
    const a = signature(80);
    const b = signature(140);
    expect(frameSignatureDifference(a, b)).toBe(60);
    expect(framesLookSame(a, b)).toBe(false);
  });

  it('detects a new card area in the frame', () => {
    const a = signature(120);
    const overrides: Record<number, number> = {};
    for (let i = 0; i < 32; i++) overrides[i] = 0;
    for (let i = 32; i < 64; i++) overrides[i] = 255;
    const b = signature(120, overrides);
    expect(frameSignatureDifference(a, b)).toBeGreaterThan(FRAME_SAME_THRESHOLD);
    expect(framesLookSame(a, b)).toBe(false);
  });

  it('never treats missing or different-sized signatures as the same', () => {
    expect(framesLookSame(new Uint8Array(0), new Uint8Array(0))).toBe(false);
    expect(framesLookSame(signature(100), new Uint8Array(4))).toBe(false);
  });
});
