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

/**
 * Staging's clock (Requirement 37.2; decision I72): the system clock until pinned, as the Screen_Gallery's
 * pinned Mock_Clock is; `pinned` says where. Production never makes one.
 */
export interface AdjustableClock extends ServerClock {
  pinned(): Instant | null;
  pin(at: Instant | null): void;
}

export function adjustableClock(): AdjustableClock {
  let at: Instant | null = null;
  return {
    now: () => at ?? Date.now(),
    pinned: () => at,
    pin: (next) => {
      at = next;
    },
  };
}
