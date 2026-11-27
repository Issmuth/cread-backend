/**
 * The Server_Clock (Requirement 8.1): the one source of the current time inside the Cread_API and the
 * Worker. Production reads the system clock; tests pin it and move it. Nothing else calls `Date.now()`.
 */
import type { Instant } from '@core/domain';

export interface ServerClock {
  now(): Instant;
}

export const systemClock: ServerClock = { now: () => Date.now() };

/** A clock tests set and move, as the app's pinned Mock_Clock does. */
export interface PinnedClock extends ServerClock {
  set(at: Instant): void;
  advance(ms: number): void;
}

export function pinnedClock(at: Instant): PinnedClock {
  let current = at;
  return {
    now: () => current,
    set: (next) => {
      current = next;
    },
    advance: (ms) => {
      current += ms;
    },
  };
}
