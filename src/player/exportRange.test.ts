import { describe, expect, it } from 'vitest';
import {
  buildDefaultExportFilename,
  clampExportRange,
  MAX_EXPORT_DURATION_SEC,
  MIN_EXPORT_DURATION_SEC,
  setExportRangeEnd,
  setExportRangeStart,
  shiftExportRange,
} from './exportRange';

describe('exportRange', () => {
  it('clamps range cleanly near t=0 and near trip end', () => {
    expect(clampExportRange(2, 10, 20, 120)).toEqual({ startSec: 0, endSec: 22 });
    expect(clampExportRange(115, 10, 20, 120)).toEqual({ startSec: 105, endSec: 120 });
  });

  it('caps span at MAX_EXPORT_DURATION_SEC (300s)', () => {
    const r = clampExportRange(200, 180, 180, 600);
    expect(r.endSec - r.startSec).toBe(300);
  });

  it('formats default filenames using trip number and WIB offset timestamp', () => {
    expect(buildDefaultExportFilename(10, '2026-12-28T20:50:10', 20, 'mp4')).toBe(
      'DriveWay_Trip11_205030.mp4',
    );
    expect(buildDefaultExportFilename(2, null, 75, 'gpx')).toBe(
      'DriveWay_Trip3_75s.gpx',
    );
  });

  it('adjusts In handle with min span and 300s cap', () => {
    expect(setExportRangeStart({ startSec: 20, endSec: 50 }, 30.24, 600)).toEqual({
      startSec: 30.2,
      endSec: 50,
    });
    // Crossing past end pushes end forward by MIN_EXPORT_DURATION_SEC
    const crossed = setExportRangeStart({ startSec: 20, endSec: 30 }, 40, 100);
    expect(crossed).toEqual({ startSec: 40, endSec: 40 + MIN_EXPORT_DURATION_SEC });
    // Moving start earlier than end - 300 pulls end back to cap span at 300s
    const capped = setExportRangeStart({ startSec: 200, endSec: 450 }, 50, 600);
    expect(capped).toEqual({ startSec: 50, endSec: 50 + MAX_EXPORT_DURATION_SEC });
  });

  it('adjusts Out handle with min span and 300s cap', () => {
    expect(setExportRangeEnd({ startSec: 20, endSec: 50 }, 75.66, 600)).toEqual({
      startSec: 20,
      endSec: 75.7,
    });
    // Crossing before start pushes start backward by MIN_EXPORT_DURATION_SEC
    const crossed = setExportRangeEnd({ startSec: 20, endSec: 50 }, 10, 100);
    expect(crossed).toEqual({ startSec: 10 - MIN_EXPORT_DURATION_SEC, endSec: 10 });
    // Moving end past start + 300 pulls start forward to cap span at 300s
    const capped = setExportRangeEnd({ startSec: 20, endSec: 100 }, 400, 600);
    expect(capped).toEqual({ startSec: 400 - MAX_EXPORT_DURATION_SEC, endSec: 400 });
  });

  it('shifts range while preserving span and clamping at boundaries', () => {
    expect(shiftExportRange({ startSec: 20, endSec: 50 }, 15, 100)).toEqual({
      startSec: 35,
      endSec: 65,
    });
    expect(shiftExportRange({ startSec: 20, endSec: 50 }, -40, 100)).toEqual({
      startSec: 0,
      endSec: 30,
    });
    expect(shiftExportRange({ startSec: 20, endSec: 50 }, 80, 100)).toEqual({
      startSec: 70,
      endSec: 100,
    });
  });
});
