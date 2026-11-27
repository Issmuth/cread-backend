/**
 * Transactional email (Requirements 6.3, 6.4, 7.1) behind one interface, so the provider is one adapter:
 * Resend now, Ferry Send later (requirements, Scope decisions). Tests use the recording sender.
 */
import { Resend } from 'resend';

export interface Email {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
}

export interface EmailSender {
  send(email: Email): Promise<void>;
}

export function resendSender(apiKey: string, from: string): EmailSender {
  const client = new Resend(apiKey);
  return {
    async send(email) {
      const { error } = await client.emails.send({ from, to: email.to, subject: email.subject, text: email.text });
      if (error !== null) throw new Error(`Resend refused the email: ${error.message}`);
    },
  };
}

/** Keeps every email instead of sending it, for tests and local runs. */
export function recordingSender(): EmailSender & { readonly sent: Email[] } {
  const sent: Email[] = [];
  return { sent, send: async (email) => void sent.push(email) };
}

/** The emails the service sends, in the app's plain voice. */
export const EMAILS = {
  signInLink: (url: string): Omit<Email, 'to'> => ({
    subject: 'Your Cread sign-in link',
    text: `Open this link on your phone to sign in to Cread:\n\n${url}\n\nIt works once and for 15 minutes. If you did not ask for it, you can ignore this email.`,
  }),
  passwordReset: (url: string): Omit<Email, 'to'> => ({
    subject: 'Reset your Cread password',
    text: `Open this link to choose a new password:\n\n${url}\n\nIt works once and for 15 minutes. If you did not ask for it, your password stays as it is.`,
  }),
  confirmEmail: (url: string): Omit<Email, 'to'> => ({
    subject: 'Confirm your new Cread email',
    text: `Open this link to make this address your Cread email:\n\n${url}\n\nUntil you do, Cread keeps using your old address.`,
  }),
  exportReady: (url: string): Omit<Email, 'to'> => ({
    subject: 'Your Cread data is ready',
    text: `Your reading data is ready to download:\n\n${url}\n\nThe link works for 7 days.`,
  }),
};
