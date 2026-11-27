/**
 * Local days in a reader's Reader_Time_Zone (Requirement 8.3).
 *
 * The Shared_Core's `calendarDay` functions read an Instant in the process's own time zone, which is UTC
 * on the server (`TZ=UTC`, set by `src/main.ts` and the test setup). To count days in a reader's zone,
 * the services hand the engines a "wall instant": the Server_Clock instant shifted by the zone's offset
 * at that moment, so that reading it as UTC gives the reader's local date and time. Results the engines
 * return as wall instants (a local midnight) are shifted back with `fromWall`.
 */
import type { Instant, ISODate } from '@core/domain';
import { toISODate } from '@core/engines/calendarDay';

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (f === undefined) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, f);
  }
  return f;
}

/** The zone's offset from UTC at `at`, in milliseconds (positive east of Greenwich). */
export function zoneOffsetMs(zone: string, at: Instant): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(zone).formatToParts(new Date(at))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  const wall = Date.UTC(parts.year ?? 1970, (parts.month ?? 1) - 1, parts.day ?? 1, parts.hour ?? 0, parts.minute ?? 0, parts.second ?? 0);
  // the formatter drops milliseconds, so compare with `at` floored to its second
  return wall - Math.floor(at / 1000) * 1000;
}

/** The wall instant of `at` in `zone`: reading it in UTC gives the zone's local date and time. */
export function toWall(at: Instant, zone: string): Instant {
  return at + zoneOffsetMs(zone, at);
}

/** The real instant of a wall instant in `zone` (the later one when a clock change repeats it). */
export function fromWall(wall: Instant, zone: string): Instant {
  const guess = wall - zoneOffsetMs(zone, wall);
  return wall - zoneOffsetMs(zone, guess);
}

/** The reader's Local_Day holding `at`. */
export function localDay(at: Instant, zone: string): ISODate {
  return toISODate(toWall(at, zone));
}

/** The process must read dates in UTC for wall instants to work; `src/main.ts` sets it before anything runs. */
export function assertUtcProcess(): void {
  if (new Date(0).getTimezoneOffset() !== 0 || new Date(Date.UTC(2027, 6, 1)).getTimezoneOffset() !== 0) {
    throw new Error('The server must run with TZ=UTC');
  }
}
