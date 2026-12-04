/**
 * Bounds for the lists that grow (Requirement 32.4). The contract's list methods take no cursor, so each
 * returns its newest items up to a fixed cap, and the Database reads no more than that.
 */
export const LIST_CAPS = {
  /** Inbox_Items kept per reader (Requirement 25.2). */
  inbox: 200,
  /** Feed_Items when the caller names no limit. */
  feed: 50,
  /** Index cards of a catalogue search. */
  search: 50,
  /** Books of the whole catalogue ("All books"). */
  catalogue: 2000,
  /** Readers of a reader search. */
  readerSearch: 30,
  /** Notes of one book visible to a reader. */
  notes: 500,
  /** Messages of one swap chat. */
  chat: 500,
} as const;

/** A caller's limit clamped to 1..`cap`. */
export function clampLimit(limit: number | undefined, cap: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return cap;
  return Math.max(1, Math.min(cap, Math.floor(limit)));
}
