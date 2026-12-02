/**
 * The Auth_Service (Requirement 6, design component 6): Better Auth with its Drizzle adapter over our
 * Database, bearer Session_Tokens for the phone, email and password, emailed sign-in links, password
 * resets and email changes confirmed from the new address. Google sign-in is configured when its
 * credentials exist; Sign in with Apple waits for the iOS release.
 *
 * Every new Better Auth user gets a reader row in the same breath (`databaseHooks`), so each account
 * has its reader number, name and time zone from the start (Requirement 6.7).
 */
import { toISODate } from '@core/engines/calendarDay';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { bearer } from 'better-auth/plugins/bearer';
import { magicLink } from 'better-auth/plugins/magic-link';
import { oneTimeToken } from 'better-auth/plugins/one-time-token';
import { and, eq, sql } from 'drizzle-orm';

import type { Db } from '../db/client';
import { authAccounts, authSessions, authUsers, authVerifications, readers } from '../db/schema';
import type { SessionReader } from '../rpc/dispatch';
import type { ServerClock } from '../services/clock';
import { EMAILS, type EmailSender } from './email';

export interface AuthConfig {
  readonly secret: string;
  /** The public base URL of the Cread_API; links in emails point here. */
  readonly baseUrl: string;
  readonly google?: { readonly clientId: string; readonly clientSecret: string };
}

/** A session lasts 60 days and is renewed on use, at most once a day (Requirement 6.5). */
export const SESSION_SECONDS = 60 * 24 * 60 * 60;
const RENEW_SECONDS = 24 * 60 * 60;
/** Emailed links work once and for 15 minutes (Requirement 6.3). */
export const LINK_SECONDS = 15 * 60;
export const BASE_PATH = '/auth';
/** Where the sign-in link lands after Better Auth verifies it; hands the session to the app. */
export const APP_RETURN_PATH = `${BASE_PATH}/app-return`;
/** The password-reset page the emailed link opens (served by `authRoutes`). */
export const RESET_PAGE_PATH = `${BASE_PATH}/reset`;
/** The page a used email-confirmation link opens. */
export const CONFIRMED_PAGE_PATH = `${BASE_PATH}/confirmed`;
/** Sign-in codes handed to the app in the deep link last 3 minutes and work once. */
export const APP_CODE_MINUTES = 3;

/** The first reader name of a new account, before the Card_Screen sets one: unique by its reader number. */
export function placeholderName(readerNo: number): string {
  return `reader_${String(readerNo).padStart(6, '0')}`;
}

export function createAuth(db: Db, config: AuthConfig, email: EmailSender, clock: ServerClock) {
  return betterAuth({
    secret: config.secret,
    baseURL: config.baseUrl,
    basePath: BASE_PATH,
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: { user: authUsers, session: authSessions, account: authAccounts, verification: authVerifications },
    }),
    // the app talks to the API from a native client, not a browser on our origin
    trustedOrigins: ['cread://'],
    // the Cread_API's own Rate_Limiter covers every route, across instances (Requirement 6.6)
    rateLimit: { enabled: false },
    session: { expiresIn: SESSION_SECONDS, updateAge: RENEW_SECONDS },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      autoSignIn: true,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: LINK_SECONDS,
      sendResetPassword: async ({ user, url }) => email.send({ to: user.email, ...EMAILS.passwordReset(url) }),
    },
    emailVerification: {
      expiresIn: LINK_SECONDS,
      sendVerificationEmail: async ({ user, url }) => email.send({ to: user.email, ...EMAILS.confirmEmail(url) }),
      // a confirmed email change clears the reader's pending address (Requirement 6.4)
      afterEmailVerification: async (user) => {
        await db.update(readers).set({ pendingEmail: null }).where(eq(readers.userId, user.id));
      },
    },
    user: { changeEmail: { enabled: true } },
    ...(config.google === undefined
      ? {}
      : {
          socialProviders: {
            // new accounts only when the app asks (Sign_Up_Screen); "Log in" never creates one
            google: { clientId: config.google.clientId, clientSecret: config.google.clientSecret, disableImplicitSignUp: true },
          },
        }),
    plugins: [
      bearer(),
      magicLink({
        expiresIn: LINK_SECONDS,
        allowedAttempts: 1,
        // links sign in existing accounts only; new accounts start from "Create account"
        disableSignUp: true,
        sendMagicLink: async ({ email: to, url }) => email.send({ to, ...EMAILS.signInLink(url) }),
      }),
      // codes are made only by the app-return page on the server, never asked for by a client
      oneTimeToken({ expiresIn: APP_CODE_MINUTES, disableClientRequest: true, storeToken: 'hashed' }),
    ],
    databaseHooks: {
      user: {
        update: {
          // a confirmed email change lands here: the pending address is now the account's (Requirement 6.4)
          after: async (user) => {
            await db
              .update(readers)
              .set({ pendingEmail: null })
              .where(and(eq(readers.userId, user.id), sql`lower(${readers.pendingEmail}) = ${user.email.toLowerCase()}`));
          },
        },
        create: {
          after: async (user) => {
            const now = clock.now();
            // node-postgres and PGlite both answer execute() with { rows }
            const { rows } = (await db.execute(sql`select nextval('reader_no_seq') as n`)) as unknown as { rows: { n: string | number }[] };
            const readerNo = Number(rows[0]?.n);
            const name = placeholderName(readerNo);
            await db.insert(readers).values({
              id: user.id,
              userId: user.id,
              name,
              nameLower: name,
              readerNo,
              memberSince: toISODate(now),
              admitted: toISODate(now),
              face: { kind: 'colour', colour: 'coal' },
              avatar: { kind: 'self' },
              timeZone: 'UTC',
              createdAt: now,
            });
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;

/** Resolves a bearer Session_Token to its reader (Requirement 4.6); deleted readers have no session. */
export function sessionReader(auth: Auth, db: Db) {
  return async (token: string): Promise<SessionReader | null> => {
    const found = await auth.api.getSession({ headers: new Headers({ authorization: `Bearer ${token}` }) });
    if (found === null) return null;
    const [row] = await db
      .select({
        id: readers.id,
        timeZone: readers.timeZone,
        dailyGoal: readers.dailyGoal,
        dailyPartTime: readers.dailyPartTime,
        deletedAt: readers.deletedAt,
      })
      .from(readers)
      .where(eq(readers.userId, found.user.id));
    if (row === undefined || row.deletedAt !== null) return null;
    return {
      reader: row.id,
      timeZone: row.timeZone,
      dailyGoal: row.dailyGoal,
      dailyPartTime: row.dailyPartTime,
      email: found.user.email,
    };
  };
}
