/**
 * The scripted opening of a demo swap's chat (the app's `SWAP_0007`, carried in the Demo_Seed graph as
 * `exchange.openings`). When the demo account agrees to PixelPioneer's request for its Dracula, the swap
 * is no. 0007 and its chat opens with PixelPioneer's message, the demo account's answer and a meet-up
 * proposal, as the Mock_Backend plays it; a sample reader never writes on their own, so without it the
 * swap chat and the Meet_Sheet stayed empty on Staging (user review, 2 Dec). Only the seeded request
 * has an opening, so no other swap is touched. `test/seed/demoOpenings.test.ts` keeps it equal to the graph.
 */
import type { ISODate, PublicPlace, ReaderId } from '@core/domain';
import { addDays } from '@core/engines/calendarDay';

import { inWorld, splitWorld } from '../services/demo';

export type OpeningEntry =
  | { readonly kind: 'message'; readonly from: ReaderId; readonly text: string; readonly afterMin: number }
  | {
      readonly kind: 'proposal';
      readonly from: ReaderId;
      /** The meet-up day: the first such weekday after the day the swap is agreed (0 is Sunday). */
      readonly weekday: number;
      readonly time: string;
      readonly place: PublicPlace;
      readonly note: string;
      readonly afterMin: number;
    };

export interface SwapOpening {
  readonly requestId: string;
  /** The swap number on its slip. */
  readonly no: string;
  readonly entries: readonly OpeningEntry[];
}

export const DEMO_OPENINGS: readonly SwapOpening[] = [
  {
    requestId: 'req-pixel-dracula',
    no: '0007',
    entries: [
      { kind: 'message', from: 'pixel' as ReaderId, text: "Deal! I'm at Night Shift on Sunday. Could you bring it then?", afterMin: 0 },
      { kind: 'message', from: 'corvid' as ReaderId, text: 'Sunday works. Before or after the meeting?', afterMin: 3 },
      {
        kind: 'proposal',
        from: 'pixel' as ReaderId,
        weekday: 0,
        time: '15:00',
        place: { name: 'Corner Café', street: 'Station Road', type: 'café' },
        note: 'Corner Café, before Night Shift',
        afterMin: 3,
      },
    ],
  },
];

/**
 * The scripted opening of the seeded request `requestId`, if it is one. A Demo_World's copy of the
 * request (`req-pixel-dracula~{world}`) plays it between that world's readers.
 */
export function openingFor(requestId: string): SwapOpening | undefined {
  const { base, world } = splitWorld(requestId);
  const opening = DEMO_OPENINGS.find((o) => o.requestId === base);
  if (opening === undefined || world === '') return opening;
  return {
    ...opening,
    requestId,
    entries: opening.entries.map((e) => ({ ...e, from: inWorld(e.from, world) as ReaderId })),
  };
}

const weekdayOf = (day: ISODate): number => new Date(`${day}T00:00:00Z`).getUTCDay();

/** The first `weekday` after `from`. */
export function nextWeekday(from: ISODate, weekday: number): ISODate {
  let day = addDays(from, 1);
  while (weekdayOf(day) !== weekday) day = addDays(day, 1);
  return day;
}
