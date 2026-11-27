import { toISODate, startOfLocalDay } from '@core/engines/calendarDay';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { assertUtcProcess, fromWall, localDay, toWall, zoneOffsetMs } from '../src/services/zone';

const ZONES = ['UTC', 'Africa/Addis_Ababa', 'America/New_York', 'Europe/London', 'Asia/Kolkata', 'Pacific/Chatham', 'Australia/Lord_Howe'];

describe('Reader_Time_Zone days (Requirement 8.3)', () => {
  it('runs in UTC', () => {
    expect(() => assertUtcProcess()).not.toThrow();
  });

  it('knows fixed and seasonal offsets', () => {
    expect(zoneOffsetMs('Africa/Addis_Ababa', Date.UTC(2027, 0, 1))).toBe(3 * 3600_000);
    expect(zoneOffsetMs('Asia/Kolkata', Date.UTC(2027, 0, 1))).toBe(5.5 * 3600_000);
    expect(zoneOffsetMs('America/New_York', Date.UTC(2027, 0, 15))).toBe(-5 * 3600_000);
    expect(zoneOffsetMs('America/New_York', Date.UTC(2027, 6, 15))).toBe(-4 * 3600_000);
  });

  it('puts an instant on the local day of the zone', () => {
    // 22:30 UTC on 12 April is 01:30 on 13 April in Addis Ababa and 18:30 on 12 April in New York
    const at = Date.UTC(2027, 3, 12, 22, 30);
    expect(localDay(at, 'Africa/Addis_Ababa')).toBe('2027-04-13');
    expect(localDay(at, 'America/New_York')).toBe('2027-04-12');
    expect(localDay(at, 'UTC')).toBe('2027-04-12');
  });

  it('agrees with Intl on the local date for any instant and zone', () => {
    fc.assert(
      fc.property(fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) }), fc.constantFrom(...ZONES), (at, zone) => {
        const expected = new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
        expect(localDay(at, zone)).toBe(expected);
      }),
    );
  });

  it('round-trips through the wall clock outside clock changes, and local midnight starts the local day', () => {
    fc.assert(
      fc.property(fc.integer({ min: Date.UTC(2000, 0, 1), max: Date.UTC(2100, 0, 1) }), fc.constantFrom(...ZONES), (at, zone) => {
        const wall = toWall(at, zone);
        fc.pre(zoneOffsetMs(zone, at - 86_400_000) === zoneOffsetMs(zone, at + 86_400_000));
        expect(fromWall(wall, zone)).toBe(at);
        const midnight = fromWall(startOfLocalDay(wall), zone);
        expect(midnight).toBeLessThanOrEqual(at);
        expect(toISODate(toWall(midnight, zone))).toBe(localDay(at, zone));
      }),
    );
  });
});
