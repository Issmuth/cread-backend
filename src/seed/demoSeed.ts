/**
 * The Demo_Seed (Requirement 35.1, task 17.1): the Prototype's world in the Database, matching the
 * Mock_Backend's Seed_Data so the Contract_Suite reads the same answers from both. Each area's rows are
 * added with the task that serves it; until then the contract cases of that area fail by name.
 *
 * Seeded now: the signed-in account (`corvid_reads`, reader no. 004217, member since 30 March 2027).
 */
import { eq } from 'drizzle-orm';

import type { Auth } from '../auth/auth';
import type { Db } from '../db/client';
import { readers } from '../db/schema';

/** The account the Prototype signs in as (UI Requirement 76.7). */
export const DEMO_ACCOUNT = {
  email: 'corvid@mail.example',
  password: 'ravenquill9',
  name: 'corvid_reads',
  readerNo: 4217,
  memberSince: '2027-03-30',
  zone: 'Africa/Addis_Ababa',
} as const;

export interface SeededIds {
  /** The demo reader's id (their Better Auth user id). */
  readonly me: string;
}

export async function seedDemo(db: Db, auth: Auth): Promise<SeededIds> {
  const { user } = await auth.api.signUpEmail({
    body: { email: DEMO_ACCOUNT.email, password: DEMO_ACCOUNT.password, name: DEMO_ACCOUNT.name },
  });
  await db
    .update(readers)
    .set({
      name: DEMO_ACCOUNT.name,
      nameLower: DEMO_ACCOUNT.name.toLowerCase(),
      readerNo: DEMO_ACCOUNT.readerNo,
      memberSince: DEMO_ACCOUNT.memberSince,
      admitted: DEMO_ACCOUNT.memberSince,
      face: { kind: 'colour', colour: 'coal' },
      timeZone: DEMO_ACCOUNT.zone,
      onboardingDone: true,
    })
    .where(eq(readers.id, user.id));
  return { me: user.id };
}
