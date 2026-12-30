import { describe, expect, it } from 'vitest';
import { computeDownloadPercent } from './useAppUpdater';

describe('computeDownloadPercent', () => {
  it('computes rounded download percentage', () => {
    expect(computeDownloadPercent(0, 1000)).toBe(0);
    expect(computeDownloadPercent(256, 1000)).toBe(26);
    expect(computeDownloadPercent(1000, 1000)).toBe(100);
  });

  it('clamps values above 100% and below 0%', () => {
    expect(computeDownloadPercent(1500, 1000)).toBe(100);
    expect(computeDownloadPercent(-50, 1000)).toBe(0);
  });

  it('returns null when total length is missing or non-positive', () => {
    expect(computeDownloadPercent(100, null)).toBeNull();
    expect(computeDownloadPercent(100, 0)).toBeNull();
    expect(computeDownloadPercent(100, -10)).toBeNull();
  });

  it('returns null for non-finite inputs', () => {
    expect(computeDownloadPercent(Number.NaN, 100)).toBeNull();
    expect(computeDownloadPercent(50, Number.POSITIVE_INFINITY)).toBeNull();
  });
});
