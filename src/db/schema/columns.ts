/**
 * Column helpers that store values exactly as the Shared_Core types them (design, Data Models): ids are
 * text, an `Instant` is epoch milliseconds in a `bigint`, an `ISODate` is a `date` read as `YYYY-MM-DD`.
 */
import { bigint, date, text } from 'drizzle-orm/pg-core';

/** An id column (the Shared_Core's ids are strings). */
export const id = (name: string) => text(name);

/** An `Instant`: epoch milliseconds. 53-bit numbers, exact up to the year 287396. */
export const instant = (name: string) => bigint(name, { mode: 'number' });

/** An `ISODate`: a local calendar date as `YYYY-MM-DD`. */
export const isoDate = (name: string) => date(name, { mode: 'string' });
