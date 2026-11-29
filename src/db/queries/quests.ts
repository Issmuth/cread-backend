/**
 * The three daily quests, counted since the reader's last local midnight (UI Requirement 29.1), shared by
 * the quest and reading services. The read-together partner is the friend with the longest current
 * Friend_Streak (ties by id), and its target three times the daily goal (decision I42); a reader with no
 * friend gets it with no partner and no progress.
 */
import type { DailyQuest, Instant, ReaderId } from '@core/domain';
import { nextLocalMidnight, startOfLocalDay } from '@core/engines/calendarDay';
import { friendStreak } from '@core/engines/streak';

import { fromWall, localDay, toWall } from '../../services/zone';
import { checkpointsPassedBetween, pagesOn } from './daily';
import { readerSummaries } from './readers';
import { friendIds } from './social';
import { loadStreakState, type Executor } from './streak';

export const READ_TOGETHER_GOALS = 3;

/** The instants that start and end the reader's Local_Day holding `now`. */
export function localDayBounds(now: Instant, zone: string): [Instant, Instant] {
  const wall = toWall(now, zone);
  return [fromWall(startOfLocalDay(wall), zone), fromWall(nextLocalMidnight(wall), zone)];
}

export async function dailyQuests(q: Executor, reader: ReaderId, now: Instant, zone: string, dailyGoal: number): Promise<DailyQuest[]> {
  const today = localDay(now, zone);
  const [from, to] = localDayBounds(now, zone);
  const self = await pagesOn(q, reader, today);
  const quests: DailyQuest[] = [
    { kind: 'readGoal', progress: self, target: dailyGoal },
    { kind: 'passCheckpoint', progress: await checkpointsPassedBetween(q, reader, from, to), target: 1 },
  ];
  // without a friend there is no one to read with: nothing counts yet, so a lone reader's pages do not
  // complete it (found on a device: a new reader's showed 60 of 30 with a blank partner)
  const together: DailyQuest = { kind: 'readTogether', progress: 0, target: READ_TOGETHER_GOALS * dailyGoal };
  const friends = (await friendIds(q, reader)).sort();
  if (friends.length > 0) {
    const mine = await loadStreakState(q, reader);
    const wall = toWall(now, zone);
    let best = { id: friends[0] ?? '', days: -1 };
    for (const id of friends) {
      const days = friendStreak(mine, await loadStreakState(q, id), wall);
      if (days > best.days) best = { id, days };
    }
    // the partner's pages of the reader's own day
    const partnerPages = await pagesOn(q, best.id, today);
    const partner = (await readerSummaries(q, [best.id], reader)).get(best.id);
    if (partner !== undefined) {
      Object.assign(together, { partner, progress: self + partnerPages, selfProgress: self, partnerProgress: partnerPages });
    }
  }
  quests.push(together);
  return quests;
}
