/**
 * The shared demo account judges and reviewers sign in to (launch task 3.6; decision I83). On Staging it
 * can be read and played with like any account, but not deleted and not given another email or password,
 * so one visitor cannot lock the others out; `npm run seed:demo -- --reset` puts its story back. Elsewhere
 * (the Contract_Suite, development) it is an ordinary account.
 *
 * On Staging, signing in to it with its password opens a Demo_World instead (`seed/demoWorld.ts`): a fresh,
 * private copy of the whole demo (corvid_reads and every sample reader, race, club and swap) on a new
 * account `corvid+{world}@mail.example`, so no visitor ever sees what another one did.
 */
export const DEMO_EMAIL = 'corvid@mail.example';

export const isDemoEmail = (email: string): boolean => email.trim().toLowerCase() === DEMO_EMAIL;

/** The account of a Demo_World. */
export const demoWorldEmail = (world: string): string => `corvid+${world}@mail.example`;

const DEMO_WORLD_EMAIL = /^corvid(?:\+[a-z0-9]+)?@mail\.example$/;

/** The shared demo account or a Demo_World's: the accounts that live on Staging's pinned Demo_Date. */
export const isDemoWorldEmail = (email: string): boolean => DEMO_WORLD_EMAIL.test(email.trim().toLowerCase());

/** Joins a Demo_World's tag to the ids of its copies (`iris~k3f9q2`); the shared world (`''`) keeps them. */
export const WORLD_SEP = '~';

export const inWorld = (id: string, world: string): string => (world === '' ? id : `${id}${WORLD_SEP}${world}`);

/** The id a Demo_World's copy was made from, and the world. */
export function splitWorld(id: string): { base: string; world: string } {
  const at = id.lastIndexOf(WORLD_SEP);
  return at < 0 ? { base: id, world: '' } : { base: id.slice(0, at), world: id.slice(at + 1) };
}
