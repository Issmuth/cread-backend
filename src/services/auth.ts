/**
 * AuthRepo (Requirements 6, 7.2, 7.3; design component 6) over Better Auth's server API. Served outside a
 * dispatcher transaction, because Better Auth writes through its own connection.
 *
 * - Sign-ins answer the Shared_Core's `Session` and put the Session_Token in `Set-Auth-Token` (decision I17).
 * - Failed sign-ins are limited per email and per address (Requirement 6.6); successful ones are not counted.
 * - Links and resets answer the same for unknown emails, and are only sent to accounts that exist.
 * - Email changes wait for the new address to confirm; `accountEmail` reports the unconfirmed one meanwhile.
 *
 * Ported from the Reference_Implementation (`vendor/cread/src/data/mock/repos/auth.ts`) for the
 * argument checks and answers.
 */
import { DEMO_ACCOUNT } from '../seed/demoSeed';
import { createDemoWorld } from '../seed/demoWorld';
import { isDemoEmail } from './demo';
import type { Repositories } from '@core/data/repositories';
import type { AccountDeletionSummary, AccountEmail, AccountUpdate, AuthProvider, ProviderEntry, ReaderId, Session } from '@core/domain';
import { MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@core/engines/authForm';
import { isValidEmail } from '@core/engines/format';
import { computeStreak } from '@core/engines/streak';
import { isAPIError } from 'better-auth/api';
import { and, count, countDistinct, eq } from 'drizzle-orm';

import { LIMITS, type RateLimiter } from '../api/rateLimit';
import { APP_RETURN_PATH, CONFIRMED_PAGE_PATH, RESET_PAGE_PATH, placeholderName, type Auth } from '../auth/auth';
import { loadStreakState } from '../db/queries/streak';
import { authSessions, authUsers, notes, readers, sealsPressed, shelfEntries } from '../db/schema';
import { RepoError } from '../rpc/errors';
import { outsideTransaction, type OutsideTransaction, type PlainContext } from './context';
import { requireReader } from './profile';
import { toWall } from './zone';

export const SESSION_TOKEN_HEADER = 'Set-Auth-Token';
export const PROVIDER_TOKEN_HEADER = 'x-provider-token';

export const normaliseEmail = (email: string): string => email.trim().toLowerCase();

function checkEmail(email: string): string {
  const trimmed = email.trim();
  if (trimmed.length > MAX_EMAIL_LENGTH || !isValidEmail(trimmed)) throw new RepoError('invalid_input', 'The email is not valid');
  return trimmed;
}

function checkPassword(password: string): void {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new RepoError('invalid_input', `The password needs ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`);
  }
}

/** Better Auth's error code (`USER_ALREADY_EXISTS`, `INVALID_PASSWORD`…), or undefined for any other error. */
function authCode(error: unknown): string | undefined {
  if (!isAPIError(error)) return undefined;
  const body = (error as { body?: { code?: unknown } }).body;
  return typeof body?.code === 'string' ? body.code : 'UNKNOWN';
}

/** Better Auth's message on an API error ("signup disabled", "account not linked", ...). */
function authMessage(error: unknown): string | undefined {
  if (!isAPIError(error)) return undefined;
  const body = (error as { body?: { message?: unknown } }).body;
  return typeof body?.message === 'string' ? body.message : undefined;
}

export interface AuthServiceDeps {
  readonly auth: Auth;
  readonly limiter: RateLimiter;
  /** Staging's shared demo account keeps its email and password and is never deleted (decision I83). */
  readonly lockDemo?: boolean;
  /** Staging: signing in to the shared demo account opens a fresh Demo_World instead (`seed/demoWorld.ts`). */
  readonly demoWorlds?: boolean;
}

export function authService(deps: AuthServiceDeps): OutsideTransaction<'auth'> {
  return outsideTransaction((ctx) => createAuthRepo(deps, ctx));
}

function createAuthRepo({ auth, limiter, lockDemo = false, demoWorlds = false }: AuthServiceDeps, ctx: PlainContext): Repositories['auth'] {
  const locked = (email: string) => lockDemo && isDemoEmail(email);
  const { db } = ctx;
  const bearer = (): Headers => new Headers({ authorization: ctx.request.header('authorization') ?? '' });

  /** The Session of a signed-in user, with its token sent back in the header. */
  async function issue(userId: string, email: string, token: string | null | undefined): Promise<Session> {
    if (token === null || token === undefined) throw new RepoError('unavailable', 'The session could not be started');
    ctx.reply.header(SESSION_TOKEN_HEADER, token);
    const [row] = await db
      .select({ onboardingDone: readers.onboardingDone, deletedAt: readers.deletedAt })
      .from(readers)
      .where(eq(readers.userId, userId));
    if (row === undefined || row.deletedAt !== null) throw new RepoError('invalid_input', 'The email and password match no account');
    return { signedIn: true, onboardingDone: row.onboardingDone, email };
  }

  async function failedSignInGate(email: string): Promise<void> {
    const now = ctx.clock.now();
    for (const [key, rule] of [
      [`signin-email:${normaliseEmail(email)}`, LIMITS.failedSignInEmail],
      [`signin-addr:${ctx.request.address}`, LIMITS.failedSignInAddress],
    ] as const) {
      const decision = await limiter.check(key, rule, now);
      if (!decision.allowed) throw new RepoError('limit_reached', 'Too many tries. Wait a few minutes and try again');
    }
  }

  async function recordFailedSignIn(email: string): Promise<void> {
    const now = ctx.clock.now();
    await limiter.hit(`signin-email:${normaliseEmail(email)}`, LIMITS.failedSignInEmail, now);
    await limiter.hit(`signin-addr:${ctx.request.address}`, LIMITS.failedSignInAddress, now);
  }

  async function me(): Promise<{ reader: ReaderId; userId: string; email: string; pendingEmail: string | null }> {
    const reader = requireReader(ctx);
    const [row] = await db
      .select({ userId: authUsers.id, email: authUsers.email, pendingEmail: readers.pendingEmail })
      .from(readers)
      .innerJoin(authUsers, eq(authUsers.id, readers.userId))
      .where(eq(readers.id, reader));
    if (row === undefined) throw new RepoError('not_found', 'The signed-in account was not found');
    return { reader, ...row };
  }

  /** Opens a new Demo_World and signs in to its account (a few a hour per address: each writes the whole demo). */
  async function openDemoWorld(): Promise<Session> {
    const key = `demo-world-addr:${ctx.request.address}`;
    const now = ctx.clock.now();
    if (!(await limiter.check(key, LIMITS.demoWorldAddress, now)).allowed)
      throw new RepoError('limit_reached', 'Too many demos opened. Wait a while and try again');
    await limiter.hit(key, LIMITS.demoWorldAddress, now);
    const world = await createDemoWorld(db, auth);
    const result = await auth.api.signInEmail({ body: { email: world.email, password: world.password } });
    return issue(result.user.id, result.user.email, result.token);
  }

  async function accountExists(email: string): Promise<boolean> {
    const [row] = await db
      .select({ id: authUsers.id })
      .from(authUsers)
      .where(eq(authUsers.email, normaliseEmail(email)))
      .limit(1);
    return row !== undefined;
  }

  return {
    async signUp(email: string, password: string): Promise<Session> {
      const trimmed = checkEmail(email);
      checkPassword(password);
      try {
        // the name is replaced by the reader's placeholder in the user-create hook; Better Auth requires one
        const result = await auth.api.signUpEmail({ body: { email: trimmed, password, name: placeholderName(0) } });
        return await issue(result.user.id, result.user.email, result.token);
      } catch (error) {
        const code = authCode(error);
        if (code === 'USER_ALREADY_EXISTS' || code === 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL') {
          throw new RepoError('conflict', 'An account with this email exists');
        }
        if (code !== undefined) throw new RepoError('invalid_input', 'The account could not be created');
        throw error;
      }
    },

    async logIn(email: string, password: string): Promise<Session> {
      if (email.trim() === '' || password === '') throw new RepoError('invalid_input', 'The email and password match no account');
      await failedSignInGate(email);
      // "Explore the demo" on Staging: a fresh, private copy of the demo, so no visitor sees another's changes
      if (demoWorlds && isDemoEmail(email) && password === DEMO_ACCOUNT.password) return openDemoWorld();
      try {
        const result = await auth.api.signInEmail({ body: { email: email.trim(), password } });
        return await issue(result.user.id, result.user.email, result.token);
      } catch (error) {
        if (authCode(error) === undefined && !(error instanceof RepoError)) throw error;
        await recordFailedSignIn(email);
        throw new RepoError('invalid_input', 'The email and password match no account');
      }
    },

    async signInWithProvider(provider: AuthProvider, from: ProviderEntry = 'signUp'): Promise<Session> {
      // the first release is Android only: Sign in with Apple comes with the iOS release (Requirement 6.2)
      if (provider !== 'google') throw new RepoError('invalid_input', 'Sign in with Apple is not available yet');
      const idToken = ctx.request.header(PROVIDER_TOKEN_HEADER);
      if (idToken === undefined || idToken === '') throw new RepoError('invalid_input', 'The Google sign-in did not finish');
      try {
        // "Log in" signs in existing readers only; new accounts start from "Create a reader card"
        const result = await auth.api.signInSocial({
          body: { provider: 'google', idToken: { token: idToken }, requestSignUp: from !== 'logIn' },
        });
        if (!('token' in result) || !('user' in result)) throw new RepoError('invalid_input', 'The Google sign-in did not finish');
        return await issue(result.user.id, result.user.email, result.token);
      } catch (error) {
        if (error instanceof RepoError) throw error;
        const code = authCode(error);
        if (code === 'PROVIDER_NOT_FOUND') throw new RepoError('unavailable', 'Google sign-in is not set up yet');
        const message = authMessage(error);
        if (message === 'signup disabled') throw new RepoError('not_found', 'No account uses this Google address');
        // a password account with the same email that has not confirmed it: Better Auth will not link them
        if (message === 'account not linked') throw new RepoError('conflict', 'This email has an account with a password');
        if (code !== undefined) throw new RepoError('invalid_input', 'The Google sign-in did not finish');
        throw error;
      }
    },

    async requestPasswordReset(email: string): Promise<void> {
      const trimmed = checkEmail(email);
      // Better Auth itself answers the same for unknown emails and sends nothing to them
      await auth.api.requestPasswordReset({ body: { email: trimmed, redirectTo: RESET_PAGE_PATH } });
    },

    async requestSignInLink(email: string): Promise<void> {
      const trimmed = checkEmail(email);
      // the same answer either way; a link goes only to an account that exists
      if (!(await accountExists(trimmed))) return;
      await auth.api.signInMagicLink({ body: { email: trimmed, callbackURL: APP_RETURN_PATH }, headers: new Headers() });
    },

    async updateAccount(update: AccountUpdate): Promise<void> {
      const email = checkEmail(update.email);
      if (update.newPassword !== undefined) checkPassword(update.newPassword);
      const account = await me();
      // the shared demo keeps its email and password, so every visitor can sign in (decision I83)
      if (locked(account.email) && (update.newPassword !== undefined || !isDemoEmail(email)))
        throw new RepoError('conflict', 'The demo account keeps its email and password');
      // nothing changes without the password the account has now (UI review)
      try {
        await auth.api.verifyPassword({ body: { password: update.currentPassword }, headers: bearer() });
      } catch (error) {
        if (authCode(error) === undefined) throw error;
        throw new RepoError('invalid_input', 'The current password is wrong');
      }
      const changing = normaliseEmail(email) !== normaliseEmail(account.email);
      if (changing && (await accountExists(email))) throw new RepoError('conflict', 'An account with this email exists');

      // the email first: a password change replaces this phone's Session_Token
      if (changing) {
        await auth.api.changeEmail({ body: { newEmail: email, callbackURL: CONFIRMED_PAGE_PATH }, headers: bearer() });
        await db.update(readers).set({ pendingEmail: email }).where(eq(readers.id, account.reader));
      } else if (account.pendingEmail !== null) {
        // typing the current email back calls off a pending change
        await db.update(readers).set({ pendingEmail: null }).where(eq(readers.id, account.reader));
      }
      if (update.newPassword !== undefined) {
        // ends every other session (Requirement 6.5); Better Auth gives this phone a new token
        const { token } = await auth.api.changePassword({
          body: { currentPassword: update.currentPassword, newPassword: update.newPassword, revokeOtherSessions: true },
          headers: bearer(),
        });
        if (token !== null) ctx.reply.header(SESSION_TOKEN_HEADER, token);
      }
      ctx.events.invalidate([account.reader], ['auth']);
    },

    async accountEmail(): Promise<AccountEmail> {
      const account = await me();
      return account.pendingEmail !== null && normaliseEmail(account.pendingEmail) !== normaliseEmail(account.email)
        ? { email: account.pendingEmail, confirmed: false }
        : { email: account.email, confirmed: true };
    },

    async requestExport(): Promise<void> {
      const reader = requireReader(ctx);
      const at = ctx.clock.now();
      ctx.jobs.enqueue({ name: 'export-build', data: { reader, requestedAt: at }, key: `export-build:${reader}:${at}` });
    },

    async deletionSummary(): Promise<AccountDeletionSummary> {
      const reader = requireReader(ctx);
      const [shelved, seals, written, streak] = await Promise.all([
        db
          .select({ n: countDistinct(shelfEntries.bookId) })
          .from(shelfEntries)
          .where(eq(shelfEntries.reader, reader)),
        db.select({ n: count() }).from(sealsPressed).where(eq(sealsPressed.reader, reader)),
        db.select({ n: count() }).from(notes).where(eq(notes.author, reader)),
        loadStreakState(db, reader),
      ]);
      return {
        booksOnShelves: shelved[0]?.n ?? 0,
        streak: computeStreak(streak, toWall(ctx.clock.now(), ctx.zone)).current,
        seals: seals[0]?.n ?? 0,
        notes: written[0]?.n ?? 0,
      };
    },

    async deleteAccount(): Promise<void> {
      const account = await me();
      if (locked(account.email)) throw new RepoError('conflict', 'The demo account cannot be deleted');
      const at = ctx.clock.now();
      // the reader leaves every list now (Requirement 7.4) and every session ends at once (7.3);
      // the Worker deletes the rows within 30 days
      await db.transaction(async (tx) => {
        await tx
          .update(readers)
          .set({ deletedAt: at })
          .where(and(eq(readers.id, account.reader)));
        await tx.delete(authSessions).where(eq(authSessions.userId, account.userId));
      });
      ctx.jobs.enqueue({ name: 'account-delete', data: { reader: account.reader }, key: `account-delete:${account.reader}`, delayMs: 0 });
    },
  };
}
