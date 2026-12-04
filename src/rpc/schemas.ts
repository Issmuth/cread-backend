/**
 * The argument schema of every Repository_Contract method (Requirement 4.3): a tuple of the method's
 * parameters, checked at run time before a service is called. `schemas.typecheck.ts` makes the compiler
 * prove that each tuple's type is the method's `Parameters`, so a schema cannot drift from the contract.
 *
 * Text limits are Requirement 31.3's and the Shared_Core's own (reader names, emails, passwords); ids
 * and free-text queries carry generous bounds so an oversized body is refused before any query runs.
 */
import { MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@core/engines/authForm';
import { z } from 'zod';

/** An id of the Shared_Core (all are strings). */
const id = z.string().min(1).max(128);
const ids = z.array(id).max(200).readonly();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected HH:MM');
const page = z.number().int().min(0).max(100_000);
const query = z.string().max(200);
const email = z.string().max(MAX_EMAIL_LENGTH);
const password = z.string().max(MAX_PASSWORD_LENGTH);
const newPassword = z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH);
/**
 * The reader-name limit of UI Requirement 22, counted as the app counts it (code points). Kept here
 * rather than imported: the engine that holds it (`onboardingSetup`) type-imports app state modules the
 * backend does not install. `test/schemas.test.ts` pins both to the engine's values.
 */
export const MAX_NAME_LENGTH = 18;
/** A swap-chat message is 1 to 240 characters (UI Requirement 60.4). */
export const MAX_CHAT_LENGTH = 240;
export const nameLength = (trimmed: string): number => [...trimmed].length;
const readerName = z.string().refine((value) => nameLength(value.trim()) <= MAX_NAME_LENGTH, `at most ${MAX_NAME_LENGTH} characters`);

const contentVariant = z.enum(['day', 'night']);
const drawerId = z.enum(['short', 'gothic', 'russian', 'mystery', 'adventure', 'poetry']);
const faceChoice = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('colour'), colour: z.enum(['coal', 'oxblood', 'moss', 'inkBlue', 'brass', 'russet']) }),
  z.object({ kind: z.literal('photo') }),
]);
const answerIndex = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const paperCondition = z.enum(['Good', 'Worn', 'Well loved']);
const hex = z.string().regex(/^#[0-9a-f]{6}$/i, 'expected #rrggbb');
const publicPlace = z.object({
  name: z.string().min(1).max(120),
  street: z.string().max(200),
  type: z.enum(['café', 'library', 'bookshop', 'museum']),
});
const raceRules = z.object({ evenStart: z.boolean(), ghostPace: z.boolean() });
const questionText = z.string().trim().min(1).max(300);
const answerText = z.string().trim().min(1).max(120);

export const SCHEMAS = {
  auth: {
    signUp: z.tuple([email, newPassword]),
    logIn: z.tuple([email, password]),
    signInWithProvider: z.tuple([z.enum(['google', 'apple']), z.enum(['signUp', 'logIn']).optional()]),
    requestPasswordReset: z.tuple([email]),
    requestSignInLink: z.tuple([email]),
    updateAccount: z.tuple([z.object({ email, newPassword: newPassword.optional(), currentPassword: password })]),
    accountEmail: z.tuple([]),
    requestExport: z.tuple([]),
    deletionSummary: z.tuple([]),
    deleteAccount: z.tuple([]),
  },
  profile: {
    checkName: z.tuple([readerName]),
    saveCard: z.tuple([z.object({ name: readerName, face: faceChoice })]),
    getCard: z.tuple([]),
    getMyProfile: z.tuple([]),
    finishOnboarding: z.tuple([]),
  },
  catalogue: {
    getBook: z.tuple([id]),
    getBooks: z.tuple([ids]),
    getBookDetail: z.tuple([id]),
    firstBookOptions: z.tuple([contentVariant]),
    featured: z.tuple([contentVariant]),
    drawer: z.tuple([drawerId, contentVariant]),
    search: z.tuple([query]),
    bestMatch: z.tuple([query]),
    listAll: z.tuple([]),
  },
  shelf: {
    getLibrary: z.tuple([contentVariant]),
    addToReading: z.tuple([id]),
    addToUpNext: z.tuple([id]),
    removeFromUpNext: z.tuple([id]),
    markFinished: z.tuple([id]),
  },
  reading: {
    // a turn kept offline carries when it was read (UI review: reading offline)
    recordPageTurn: z.tuple([id, page, z.number().int().min(0).optional()]),
    savePosition: z.tuple([id, z.number().int().min(0).max(50_000_000)]),
    getState: z.tuple([id]),
    listStates: z.tuple([]),
    todaySummary: z.tuple([]),
    friendsInBook: z.tuple([id]),
    chapterDone: z.tuple([id, z.number().int().min(0).max(10_000)]),
    finishedSummary: z.tuple([id]),
    setDailyParts: z.tuple([id, z.boolean()]),
    dailyPart: z.tuple([id]),
  },
  streak: {
    getStreak: z.tuple([]),
    spendFreeze: z.tuple([]),
    buyFreeze: z.tuple([]),
    friendStreak: z.tuple([id]),
  },
  quest: {
    getBoard: z.tuple([]),
    markHuntLineFound: z.tuple([id]),
  },
  inbox: {
    list: z.tuple([]),
    unreadCount: z.tuple([]),
    markRead: z.tuple([ids]),
  },
  race: {
    list: z.tuple([]),
    get: z.tuple([id]),
    create: z.tuple([
      z.object({
        bookId: id,
        readers: z.array(id).min(1).max(29),
        length: z.enum(['twoWeeks', 'fourWeeks', 'noDeadline']),
        rules: raceRules,
      }),
    ]),
    join: z.tuple([id]),
    decline: z.tuple([id]),
    result: z.tuple([id]),
  },
  checkpoint: {
    get: z.tuple([id]),
    forBook: z.tuple([id]),
    answer: z.tuple([id, answerIndex]),
    passages: z.tuple([id]),
    draft: z.tuple([id]),
    verify: z.tuple([
      z.object({
        raceId: id,
        bookId: id,
        passage: z.object({ from: page, to: page }),
        question: questionText,
        rightAnswer: answerText,
        wrongAnswers: z.tuple([answerText, answerText]),
      }),
    ]),
    set: z.tuple([
      z.object({
        raceId: id,
        bookId: id,
        passage: z.object({ from: page, to: page }),
        question: questionText,
        rightAnswer: answerText,
        wrongAnswers: z.tuple([answerText, answerText]),
      }),
    ]),
  },
  league: {
    getStanding: z.tuple([]),
    getLeague: z.tuple([]),
    dismissWeekResult: z.tuple([]),
  },
  note: {
    forBook: z.tuple([id]),
    add: z.tuple([
      z.object({
        bookId: id,
        page,
        audience: z.enum(['club', 'friends', 'me', 'race', 'everyone']),
        text: z.string().trim().min(1).max(500),
        lastPage: z.boolean().optional(),
      }),
    ]),
    setKudos: z.tuple([id, z.boolean()]),
  },
  word: {
    dictionary: z.tuple([]),
    lookup: z.tuple([z.string().min(1).max(60)]),
    listSaved: z.tuple([]),
    save: z.tuple([z.string().min(1).max(60), id, page]),
    remove: z.tuple([z.string().min(1).max(60)]),
    rate: z.tuple([z.string().min(1).max(60), z.enum(['learning', 'known'])]),
  },
  club: {
    listMine: z.tuple([]),
    get: z.tuple([id]),
    listOpen: z.tuple([]),
    join: z.tuple([id]),
    leave: z.tuple([id]),
    create: z.tuple([
      z.object({
        name: z.string().trim().min(1).max(40),
        bookId: id,
        pace: z.enum(['chapterADay', 'fourChaptersAWeek']),
        meetingPlace: z.string().max(120).optional(),
        readers: z.array(id).max(50),
        openToAnyone: z.boolean(),
      }),
    ]),
    setNotifyNewNotes: z.tuple([id, z.boolean()]),
    getReadAlong: z.tuple([id]),
    nextReadAlong: z.tuple([]),
    joinReadAlong: z.tuple([id]),
    mates: z.tuple([]),
    markEntryRead: z.tuple([id, isoDate]),
  },
  friend: {
    list: z.tuple([]),
    requests: z.tuple([]),
    answerRequest: z.tuple([id, z.boolean()]),
    profile: z.tuple([id]),
    suggestions: z.tuple([]),
    searchReaders: z.tuple([query]),
    sendRequest: z.tuple([id]),
    remove: z.tuple([id]),
    report: z.tuple([id]),
    block: z.tuple([id]),
    unblock: z.tuple([id]),
    blocked: z.tuple([]),
    createInviteLink: z.tuple([]),
  },
  feed: {
    list: z.tuple([z.number().int().min(0).max(100).optional()]),
    setKudos: z.tuple([id, z.boolean()]),
    nudge: z.tuple([z.object({ to: id, bookId: id.optional() })]),
  },
  exchange: {
    myShelf: z.tuple([]),
    addPaperBook: z.tuple([
      z.object({
        catalogueId: id.optional(),
        title: z.string().trim().min(1).max(60),
        author: z.string().trim().min(1).max(40),
        condition: paperCondition,
        edition: z.string().max(60).optional(),
        openToSwap: z.boolean(),
        coverUri: z.string().max(2048).optional(),
        spineColours: z.object({ cloth: hex, title: hex }).optional(),
      }),
    ]),
    updatePaperBook: z.tuple([id, z.object({ condition: paperCondition.optional(), openToSwap: z.boolean().optional() })]),
    removePaperBook: z.tuple([id]),
    shelvesToBrowse: z.tuple([]),
    theirShelf: z.tuple([id]),
    incoming: z.tuple([]),
    outgoing: z.tuple([]),
    getRequest: z.tuple([id]),
    ask: z.tuple([id, id]),
    withdraw: z.tuple([id]),
    answer: z.tuple([
      id,
      z.discriminatedUnion('accept', [z.object({ accept: z.literal(true), pickedBookId: id }), z.object({ accept: z.literal(false) })]),
    ]),
    recordHandover: z.tuple([id, z.enum(['me', 'them'])]),
  },
  swap: {
    list: z.tuple([]),
    get: z.tuple([id]),
    callOff: z.tuple([id]),
  },
  chat: {
    get: z.tuple([id]),
    send: z.tuple([id, z.string().trim().min(1).max(MAX_CHAT_LENGTH)]),
    propose: z.tuple([id, z.object({ day: isoDate, time: clockTime, place: publicPlace, saveToMyPlaces: z.boolean() })]),
    agree: z.tuple([id, id]),
    declineProposal: z.tuple([id, id]),
    meetPlaces: z.tuple([id]),
  },
  place: {
    search: z.tuple([query]),
    saved: z.tuple([]),
    save: z.tuple([publicPlace]),
    remove: z.tuple([z.string().min(1).max(120)]),
    clubPlaces: z.tuple([]),
  },
  seal: {
    list: z.tuple([]),
  },
  settings: {
    get: z.tuple([]),
    setPrivacy: z.tuple([z.enum(['showPageToFriends', 'friendsSetCheckpoints', 'appearInLeague', 'showPaperShelf']), z.boolean()]),
    setNotification: z.tuple([z.enum(['nudges', 'checkpoints', 'kudos', 'swaps']), z.boolean()]),
  },
} as const;

export type Schemas = typeof SCHEMAS;
