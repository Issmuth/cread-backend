/**
 * The Demo_Seed (Requirement 35.1, task 17.1): the Prototype's world in the Database, mapped from the
 * Mock_Backend's Seed_Data graph that the app exports (`scripts/generated/demo-seed.json`), so the
 * Contract_Suite reads the same answers from the Cread_API as from the Mock_Backend. The catalogue comes
 * from the Ingest_Tool's import, which runs first.
 *
 * The demo reader keeps the Seed_Data's id (`corvid`), with their Better Auth user linked by `user_id`,
 * so every reference in the graph holds. Readers the graph gives no number get one from 900000; seeded
 * kudos counts become kudos from other readers. What the server derives (race standings, quests, seal
 * progress, profile totals) is derived from these rows, as for any reader.
 */
import { weekEndAfter } from '../rules/weekClose';
import { DEMO_EMAIL } from '../services/demo';
import type {
  AccountSettings,
  ClubDue,
  ClubMeeting,
  FeedEvent,
  InboxItem,
  ISODate,
  MessageParts,
  PaperCondition,
  PublicPlace,
  ReaderAvatar,
  RaceRules,
  SpineSpec,
  CoverRef,
} from '@core/domain';
import { addDays } from '@core/engines/calendarDay';
import { and, eq, lte } from 'drizzle-orm';

import type { Auth } from '../auth/auth';
import type { Db } from '../db/client';
import { huntLineId, weekOf } from '../db/queries/hunt';
import type { Executor } from '../db/queries/streak';
import {
  activeMinutes,
  checkpointAnswers,
  checkpoints,
  clubMembers,
  clubs,
  feedItems,
  feedKudos,
  friendRequests,
  friendships,
  huntFound,
  hunts,
  inboxItems,
  noteKudos,
  notes,
  pageLog,
  paperBooks,
  raceReaders,
  raceResults,
  races,
  readAlongMembers,
  readAlongRead,
  readAlongs,
  readers,
  readingStates,
  savedPlaces,
  savedWords,
  sealsPressed,
  settings,
  shelfEntries,
  streakDays,
  streaks,
  swapRequests,
  weeklyXp,
} from '../db/schema';
import { fromWall, localDay } from '../services/zone';
import type { SwapOpening } from './demoOpenings';

/** The account the Prototype signs in as (UI Requirement 76.7). */
export const DEMO_ACCOUNT = {
  email: DEMO_EMAIL,
  password: 'ravenquill9',
  name: 'corvid_reads',
  readerNo: 4217,
  memberSince: '2027-03-30',
  zone: 'Africa/Addis_Ababa',
} as const;

/** The parts of the exported Seed_Data graph the Demo_Seed reads. */
export interface DemoGraph {
  readonly demoInstant: number;
  readonly zone: string;
  readonly userId: string;
  readonly readers: readonly { id: string; name: string; avatar: ReaderAvatar; readerNo?: number; memberSince?: ISODate }[];
  readonly account: {
    card: {
      name: string;
      readerNo: number;
      memberSince: ISODate;
      admitted: ISODate;
      face: { kind: 'colour'; colour: 'coal' } | { kind: 'photo' };
    };
  };
  readonly library: { reading: string[]; finished: { bookId: string; finishedOn: ISODate }[]; upNext: { day: string[]; night: string[] } };
  readonly reading: readonly { bookId: string; furthestPage: number; positionOffset: number; lastTurnAt?: number; dailyParts?: boolean }[];
  readonly readerReading: Readonly<
    Record<string, readonly { bookId: string; furthestPage: number; positionOffset: number; lastTurnAt?: number; finishedOn?: ISODate }[]>
  >;
  readonly pageLog: readonly { date: ISODate; bookId: string; pages: number }[];
  readonly activeMinutes: readonly { date: ISODate; minutes: number }[];
  readonly borrowedOn: Readonly<Record<string, ISODate>>;
  readonly streak: { lit: ISODate[]; frozen: ISODate[]; freezes: number; longest: number; xpBalance: number };
  readonly readerDays: Readonly<Record<string, { lit: ISODate[]; frozen: ISODate[] }>>;
  readonly friendships: readonly (readonly [string, string])[];
  readonly friendRequests: readonly { id: string; from: string; at: number }[];
  readonly inbox: readonly InboxItem[];
  readonly feed: readonly {
    id: string;
    from: string;
    event: FeedEvent;
    pagesToday?: number;
    at: number;
    kudos: { count: number; given: boolean };
  }[];
  readonly races: readonly {
    id: string;
    bookId: string;
    startedBy: string;
    length: 'twoWeeks' | 'fourWeeks' | 'noDeadline';
    rules: RaceRules;
    state: 'waiting' | 'running' | 'finished';
    startedOn?: ISODate;
    endsOn?: ISODate;
    endedOn?: ISODate;
    winner?: string;
    readers: { reader: { id: string }; startPage?: number; joinedOn?: ISODate; finishedOn?: ISODate }[];
    invited: { id: string }[];
  }[];
  readonly raceResults: readonly {
    raceId: string;
    place: number;
    daysFirstToLast: number;
    xpEarned: number;
    checkpointsPassed: number;
    questionsSet: number;
  }[];
  readonly league: {
    name: 'paper' | 'cloth' | 'leather' | 'gilt';
    weekEndsAt: number;
    rows: { readerId: string; xp: number }[];
    lastWeek?: { rank: number; from: 'paper'; to: 'paper' };
  };
  readonly clubs: {
    all: {
      id: string;
      name: string;
      bookId: string;
      tagline?: string;
      week: string;
      due: ClubDue;
      founder: string;
      meeting?: ClubMeeting;
      openToAnyone: boolean;
    }[];
    members: Readonly<Record<string, readonly { readerId: string }[]>>;
    mine: string[];
    notifyNewNotes: Readonly<Record<string, boolean>>;
  };
  readonly readAlongs: readonly {
    id: string;
    bookId: string;
    title: string;
    description: string;
    startsOn: ISODate;
    joined: boolean;
    clubId?: string;
    entries: { date: ISODate; title: string; place: string; minutes: number; mark?: string; read?: boolean }[];
  }[];
  readonly notes: readonly {
    id: string;
    bookId: string;
    page: number;
    author: string;
    audience: 'club' | 'friends' | 'me' | 'race' | 'everyone';
    text: string;
    lastPage?: boolean;
    createdAt: number;
    kudos: { count: number; given: boolean };
  }[];
  readonly checkpoints: {
    all: {
      id: string;
      bookId: string;
      page: number;
      setBy?: string;
      question: string;
      answers: [string, string, string];
      rightIndex: 0 | 1 | 2;
      explanation: string;
      answerPage: number;
    }[];
    answered: { id: string; answer: number; right: boolean; at: number }[];
  };
  readonly savedWords: readonly { word: string; bookId: string; page: number; savedOn: ISODate; due: ISODate }[];
  readonly exchange: {
    paperBooks: {
      id: string;
      owner: string;
      catalogueId?: string;
      title: string;
      author: string;
      year?: number;
      condition: PaperCondition;
      edition?: string;
      openToSwap: boolean;
      spine: SpineSpec;
      cover?: CoverRef;
      addedOn: ISODate;
    }[];
    requests: { id: string; from: string; to: string; book: string; madeAt: number }[];
    /** Scripted swap chat openings; the server plays its copy (`demoOpenings.ts`, kept equal by a test). */
    openings: readonly SwapOpening[];
  };
  readonly places: { saved: { place: PublicPlace; savedOn: ISODate }[] };
  readonly seals: readonly { id: string; pressed: boolean }[];
  readonly settings: AccountSettings;
  readonly hunt: { lines: { id: string; found: boolean }[] };
}

export interface SeededIds {
  /** The demo reader's id (`corvid`). */
  readonly me: string;
}

/** An instant inside a Local_Day in the demo zone (09:00), for rows the graph dates by day only. */
const dayInstant = (day: ISODate, zone: string): number => fromWall(Date.parse(`${day}T09:00:00Z`), zone);

export async function seedDemo(db: Db, auth: Auth, graph: DemoGraph): Promise<SeededIds> {
  // the demo account, its reader re-keyed to the Seed_Data's id
  const { user } = await auth.api.signUpEmail({
    body: { email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password, name: DEMO_ACCOUNT.name },
  });
  return seedWorld(db, graph, { userId: user.id, world: '' });
}

/** Where `seedWorld` writes: the demo account's user, and the world its readers, clubs and read-alongs live in. */
export interface WorldTarget {
  readonly userId: string;
  /** `''` for the shared demo; a Demo_World's tag, with `graph` already carrying its ids (`demoWorld.ts`). */
  readonly world: string;
}

/** Writes the Seed_Data graph's world around the demo account's user (its reader is replaced). */
export async function seedWorld(db: Executor, graph: DemoGraph, { userId, world }: WorldTarget): Promise<SeededIds> {
  const me = graph.userId;
  const zone = graph.zone;
  const now = graph.demoInstant;
  const today = localDay(now, zone);

  await db.delete(readers).where(eq(readers.userId, userId));
  const card = graph.account.card;
  let spare = 900000;
  await db.insert(readers).values(
    graph.readers.map((r) => ({
      id: r.id,
      world,
      userId: r.id === me ? userId : null,
      name: r.id === me ? card.name : r.name,
      nameLower: (r.id === me ? card.name : r.name).toLowerCase(),
      readerNo: r.id === me ? card.readerNo : (r.readerNo ?? spare++),
      memberSince: r.id === me ? card.memberSince : (r.memberSince ?? '2027-01-01'),
      admitted: r.id === me ? card.admitted : (r.memberSince ?? '2027-01-01'),
      face: r.id === me ? card.face : { kind: 'colour' as const, colour: 'coal' as const },
      avatar: r.avatar,
      timeZone: zone,
      onboardingDone: r.id === me,
      createdAt: now,
    })),
  );
  const others = graph.readers.map((r) => r.id).filter((id) => id !== me);

  // shelves and reading
  const finishedOn = new Map(graph.library.finished.map((f) => [f.bookId, f.finishedOn]));
  const states = new Map(graph.reading.map((r) => [r.bookId, r]));
  const bookIds = new Set([...states.keys(), ...finishedOn.keys()]);
  await db.insert(readingStates).values(
    [...bookIds].map((bookId) => {
      const s = states.get(bookId);
      return {
        reader: me,
        bookId,
        furthestPage: s?.furthestPage ?? 0,
        positionOffset: s?.positionOffset ?? 0,
        lastTurnAt: s?.lastTurnAt ?? null,
        finishedOn: finishedOn.get(bookId) ?? null,
        dailyParts: s?.dailyParts === true,
        borrowedOn: graph.borrowedOn[bookId] ?? null,
      };
    }),
  );
  const shelfRows = [
    ...graph.library.reading.map((bookId, position) => ({
      reader: me,
      bookId,
      shelf: 'reading' as const,
      variant: 'all' as const,
      position,
      addedAt: now,
    })),
    ...graph.library.finished.map((f, position) => ({
      reader: me,
      bookId: f.bookId,
      shelf: 'finished' as const,
      variant: 'all' as const,
      position,
      addedAt: now,
    })),
    ...(['day', 'night'] as const).flatMap((variant) =>
      graph.library.upNext[variant].map((bookId, position) => ({
        reader: me,
        bookId,
        shelf: 'upNext' as const,
        variant,
        position,
        addedAt: now,
      })),
    ),
  ];
  await db.insert(shelfEntries).values(shelfRows);
  for (const [reader, list] of Object.entries(graph.readerReading)) {
    if (list.length > 0) {
      await db.insert(readingStates).values(
        list.map((s) => ({
          reader,
          bookId: s.bookId,
          furthestPage: s.furthestPage,
          positionOffset: s.positionOffset,
          lastTurnAt: s.lastTurnAt ?? null,
          finishedOn: s.finishedOn ?? null,
        })),
      );
    }
  }
  if (graph.pageLog.length > 0)
    await db.insert(pageLog).values(graph.pageLog.map((l) => ({ reader: me, day: l.date, bookId: l.bookId, pages: l.pages })));
  if (graph.activeMinutes.length > 0)
    await db.insert(activeMinutes).values(graph.activeMinutes.map((m) => ({ reader: me, day: m.date, minutes: m.minutes })));

  // streaks
  const yesterday = addDays(today, -1);
  await db.insert(streaks).values({
    reader: me,
    freezes: graph.streak.freezes,
    longest: graph.streak.longest,
    xpBalance: graph.streak.xpBalance,
    closedThrough: yesterday,
  });
  const days = [
    { reader: me, lit: graph.streak.lit, frozen: graph.streak.frozen },
    ...Object.entries(graph.readerDays).map(([reader, d]) => ({ reader, lit: d.lit, frozen: d.frozen })),
  ];
  for (const d of days) {
    const rows = [
      ...d.lit.map((day) => ({ reader: d.reader, day, kind: 'lit' as const })),
      ...d.frozen.map((day) => ({ reader: d.reader, day, kind: 'frozen' as const })),
    ];
    if (rows.length > 0) await db.insert(streakDays).values(rows);
  }

  // friends, requests, settings
  await db.insert(friendships).values(graph.friendships.map(([x, y]) => (x < y ? { a: x, b: y, since: now } : { a: y, b: x, since: now })));
  if (graph.friendRequests.length > 0)
    await db
      .insert(friendRequests)
      .values(graph.friendRequests.map((r) => ({ id: r.id, from: r.from, to: me, at: r.at, state: 'open' as const })));
  await db.insert(settings).values({ reader: me, privacy: graph.settings.privacy, notifications: graph.settings.notifications });

  // the inbox and the feed, kudos counts from other readers
  await db.insert(inboxItems).values(
    graph.inbox.map((i) => ({
      id: i.id,
      reader: me,
      from: i.from?.id ?? null,
      kind: i.kind,
      message: i.message as MessageParts,
      detail: i.detail ?? null,
      action: i.action,
      at: i.createdAt,
      read: i.read,
    })),
  );
  const kudosFrom = (exclude: string, n: number, given: boolean) =>
    [...(given ? [me] : []), ...others.filter((o) => o !== exclude)].slice(0, n);
  for (const f of graph.feed) {
    await db.insert(feedItems).values({ id: f.id, actor: f.from, event: f.event, pagesToday: f.pagesToday ?? null, at: f.at });
    const fans = kudosFrom(f.from, f.kudos.count, f.kudos.given);
    if (fans.length > 0) await db.insert(feedKudos).values(fans.map((reader) => ({ item: f.id, reader })));
  }

  // league: this week's global ranking; earlier reaching keeps the stored order for equal XP
  const weekEnd = weekEndAfter(now);
  await db
    .insert(weeklyXp)
    .values(graph.league.rows.filter((r) => r.xp > 0).map((r, seat) => ({ reader: r.readerId, weekEnd, xp: r.xp, reachedAt: now - 1000 + seat })));

  // clubs and read-alongs
  const readerSet = new Set(graph.readers.map((r) => r.id));
  for (const c of graph.clubs.all) {
    await db.insert(clubs).values({
      id: c.id,
      name: c.name,
      bookId: c.bookId,
      tagline: c.tagline ?? null,
      week: c.week,
      due: c.due,
      founder: readerSet.has(c.founder) ? c.founder : null,
      meeting: c.meeting ?? null,
      openToAnyone: c.openToAnyone,
      createdAt: now,
      world,
    });
    const members = new Set((graph.clubs.members[c.id] ?? []).map((m) => m.readerId).filter((id) => readerSet.has(id)));
    if (graph.clubs.mine.includes(c.id)) members.add(me);
    const ordered = [...members];
    if (ordered.length > 0) {
      await db.insert(clubMembers).values(
        ordered.map((reader, i) => ({
          club: c.id,
          reader,
          joinedAt: now + i,
          notifyNewNotes: reader === me ? (graph.clubs.notifyNewNotes[c.id] ?? false) : false,
        })),
      );
    }
  }
  for (const r of graph.readAlongs) {
    await db.insert(readAlongs).values({
      id: r.id,
      club: r.clubId ?? null,
      bookId: r.bookId,
      title: r.title,
      description: r.description,
      startsOn: r.startsOn,
      world,
      entries: r.entries.map(({ date, title, place, minutes, mark }) => ({
        date,
        title,
        place,
        minutes,
        ...(mark !== undefined ? { mark } : {}),
      })),
    });
    if (r.joined) await db.insert(readAlongMembers).values({ readAlong: r.id, reader: me });
    // the entries the demo account has read (a read-along under way shows read, missed and today's)
    const read = r.entries.filter((e) => e.read === true);
    if (r.joined && read.length > 0)
      await db.insert(readAlongRead).values(read.map((e) => ({ readAlong: r.id, reader: me, date: e.date })));
  }

  // races, written Checkpoints and answers
  for (const r of graph.races) {
    await db.insert(races).values({
      id: r.id,
      bookId: r.bookId,
      startedBy: r.startedBy,
      length: r.length,
      rules: r.rules,
      state: r.state,
      createdAt: now,
      startedOn: r.startedOn ?? null,
      endsOn: r.endsOn ?? null,
      endedOn: r.endedOn ?? null,
      winner: r.winner ?? null,
    });
    await db.insert(raceReaders).values([
      ...r.readers.map((x) => ({
        race: r.id,
        reader: x.reader.id,
        joined: true,
        joinedOn: x.joinedOn ?? r.startedOn ?? null,
        startPage: x.startPage ?? 0,
        finishedOn: x.finishedOn ?? null,
      })),
      ...r.invited.map((x) => ({ race: r.id, reader: x.id, joined: false })),
    ]);
  }
  for (const res of graph.raceResults) {
    await db.insert(raceResults).values({
      race: res.raceId,
      reader: me,
      place: res.place,
      daysFirstToLast: res.daysFirstToLast,
      xpEarned: res.xpEarned,
      checkpointsPassed: res.checkpointsPassed,
      questionsSet: res.questionsSet,
    });
  }
  for (const c of graph.checkpoints.all) {
    // a written Checkpoint belongs to the race on its book that its writer is in
    const race = graph.races.find((r) => r.bookId === c.bookId && r.readers.some((x) => x.reader.id === c.setBy));
    await db.insert(checkpoints).values({ ...c, setBy: c.setBy ?? null, race: race?.id ?? null, automatic: false, createdAt: now });
  }
  const known = new Set((await db.select({ id: checkpoints.id }).from(checkpoints)).map((r) => r.id));
  const answers = graph.checkpoints.answered.filter((a) => known.has(a.id));
  for (const a of answers) {
    await db
      .insert(checkpointAnswers)
      .values({ checkpoint: a.id, reader: me, passedAt: a.right ? a.at : null, misses: a.right ? 0 : 1 })
      .onConflictDoNothing();
  }
  // The graph holds only the User's answers, but a race counts a reader's pages only past the checkpoints
  // they passed: a rival seeded at page 158 has passed the book's own questions up to it, or every rival
  // stood still at the first one and the User led every race (found on a device)
  for (const r of graph.races) {
    if (r.state === 'waiting') continue;
    for (const x of r.readers) {
      if (x.reader.id === me) continue;
      const [state] = await db
        .select({ furthest: readingStates.furthestPage })
        .from(readingStates)
        .where(and(eq(readingStates.reader, x.reader.id), eq(readingStates.bookId, r.bookId)));
      if (state === undefined) continue;
      const passed = await db
        .select({ id: checkpoints.id })
        .from(checkpoints)
        .where(and(eq(checkpoints.bookId, r.bookId), eq(checkpoints.automatic, true), lte(checkpoints.page, state.furthest)));
      for (const c of passed) {
        await db
          .insert(checkpointAnswers)
          .values({ checkpoint: c.id, reader: x.reader.id, passedAt: now, misses: 0 })
          .onConflictDoNothing();
      }
    }
  }

  // notes, a club note filed under its author's club for the book
  for (const n of graph.notes) {
    const club =
      n.audience === 'club'
        ? graph.clubs.all.find(
            (c) =>
              c.bookId === n.bookId &&
              ((graph.clubs.members[c.id] ?? []).some((m) => m.readerId === n.author) ||
                (n.author === me && graph.clubs.mine.includes(c.id))),
          )
        : undefined;
    await db.insert(notes).values({
      id: n.id,
      bookId: n.bookId,
      page: n.page,
      author: n.author,
      audience: n.audience,
      club: club?.id ?? null,
      text: n.text,
      lastPage: n.lastPage === true,
      createdAt: n.createdAt,
    });
    const fans = kudosFrom(n.author, n.kudos.count, n.kudos.given);
    if (fans.length > 0) await db.insert(noteKudos).values(fans.map((reader) => ({ note: n.id, reader })));
  }

  // words, places, seals
  if (graph.savedWords.length > 0) {
    await db.insert(savedWords).values(
      graph.savedWords.map((w) => ({
        reader: me,
        word: w.word,
        bookId: w.bookId,
        page: w.page,
        savedOn: w.savedOn,
        due: w.due,
        rating: 'saved' as const,
        ratedOn: w.savedOn,
      })),
    );
  }
  for (const p of graph.places.saved)
    await db.insert(savedPlaces).values({ reader: me, name: p.place.name, place: p.place, savedAt: dayInstant(p.savedOn, zone) });
  const pressed = graph.seals.filter((s) => s.pressed);
  if (pressed.length > 0)
    await db
      .insert(sealsPressed)
      .values(pressed.map((s) => ({ reader: me, seal: s.id, pressedOn: card.memberSince })))
      .onConflictDoNothing();

  // the exchange
  for (const b of graph.exchange.paperBooks) {
    await db
      .insert(paperBooks)
      .values({ ...b, catalogueId: b.catalogueId ?? null, year: b.year ?? null, edition: b.edition ?? null, cover: b.cover ?? null });
  }
  for (const r of graph.exchange.requests)
    await db.insert(swapRequests).values({ id: r.id, from: r.from, to: r.to, book: r.book, madeAt: r.madeAt, state: 'open' });

  // the hunt of the Demo_Date's week, with the lines the Seed_Data has found
  const week = weekOf(today);
  const [curated] = await db.select({ lines: hunts.lines }).from(hunts).orderBy(hunts.week).limit(1);
  if (curated !== undefined) {
    await db
      .insert(hunts)
      .values({ week, lines: curated.lines.map((l) => ({ ...l, id: huntLineId(week, l.id) })) })
      .onConflictDoNothing();
    const found = graph.hunt.lines.filter((l) => l.found).map((l) => huntLineId(week, l.id));
    if (found.length > 0)
      await db
        .insert(huntFound)
        .values(found.map((line) => ({ reader: me, line, at: now - 86_400_000 })))
        .onConflictDoNothing();
  }
  return { me };
}
