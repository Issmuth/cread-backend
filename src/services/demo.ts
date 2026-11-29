/**
 * The shared demo account judges and reviewers sign in to (launch task 3.6; decision I83). On Staging it
 * can be read and played with like any account, but not deleted and not given another email or password,
 * so one visitor cannot lock the others out; `npm run seed:demo -- --reset` puts its story back. Elsewhere
 * (the Contract_Suite, development) it is an ordinary account.
 */
export const DEMO_EMAIL = 'corvid@mail.example';

export const isDemoEmail = (email: string): boolean => email.trim().toLowerCase() === DEMO_EMAIL;
