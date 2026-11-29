/**
 * The Push_Service, Expo's push API (Requirement 29; design component 10): messages go in chunks of up to
 * 100 and come back as tickets in the same order; receipts are read later, up to 1,000 ids a call.
 */

/** What a notification carries for the app to open with `openScreen` (design component 10). */
export interface PushTarget {
  readonly screen: string;
  readonly params: Readonly<Record<string, string>>;
}

export interface PushMessage {
  readonly to: string;
  readonly title: string;
  readonly body: string;
  readonly data: PushTarget;
  /** The Android channel the app makes for these (`default`, "Friends, races and clubs"); without one
   *  Firebase files the notification under "Miscellaneous" (found on a device). */
  readonly channelId: string;
}

export type PushTicket = { readonly status: 'ok'; readonly id: string } | { readonly status: 'error'; readonly error?: string };
export type PushReceipt = { readonly status: 'ok' } | { readonly status: 'error'; readonly error?: string };

export interface PushService {
  /** Sends at most 100 messages; one ticket for each, in order. */
  send(messages: readonly PushMessage[]): Promise<PushTicket[]>;
  /** The receipts known for these ticket ids (at most 1,000); an id not ready yet is left out. */
  receipts(ids: readonly string[]): Promise<Record<string, PushReceipt>>;
}

export const SEND_CHUNK = 100;
export const RECEIPT_CHUNK = 1000;
/** The error a ticket or receipt names when the phone's token no longer works. */
export const NOT_REGISTERED = 'DeviceNotRegistered';

const EXPO = 'https://exp.host/--/api/v2/push';

interface ExpoTicket {
  status: 'ok' | 'error';
  id?: string;
  details?: { error?: string };
}

export function expoPushService(accessToken: string | undefined, fetchImpl: typeof fetch = fetch): PushService {
  const post = async <T>(path: string, body: unknown): Promise<T> => {
    const res = await fetchImpl(`${EXPO}/${path}`, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        ...(accessToken !== undefined ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify(body),
    });
    // a failed call throws, so the job retries with backoff (Requirement 30.3)
    if (!res.ok) throw new Error(`push service answered ${res.status}`);
    return ((await res.json()) as { data: T }).data;
  };
  return {
    async send(messages) {
      if (messages.length === 0) return [];
      const tickets = await post<ExpoTicket[]>(
        'send',
        messages.map((m) => ({ ...m, sound: 'default' })),
      );
      return tickets.map((t) =>
        t.status === 'ok' && t.id !== undefined
          ? { status: 'ok', id: t.id }
          : { status: 'error', ...(t.details?.error !== undefined ? { error: t.details.error } : {}) },
      );
    },
    async receipts(ids) {
      if (ids.length === 0) return {};
      const data = await post<Record<string, ExpoTicket>>('getReceipts', { ids });
      return Object.fromEntries(
        Object.entries(data).map(([id, r]) => [
          id,
          r.status === 'ok' ? { status: 'ok' } : { status: 'error', ...(r.details?.error !== undefined ? { error: r.details.error } : {}) },
        ]),
      );
    },
  };
}

/** Records what was sent; a test sets the receipts and which tokens are no longer registered. */
export function memoryPushService(): PushService & {
  readonly sent: PushMessage[];
  readonly gone: Set<string>;
  readonly ready: Map<string, PushReceipt>;
} {
  const sent: PushMessage[] = [];
  const gone = new Set<string>();
  const ready = new Map<string, PushReceipt>();
  let n = 0;
  return {
    sent,
    gone,
    ready,
    async send(messages) {
      if (messages.length > SEND_CHUNK) throw new Error('more than 100 messages in one call');
      sent.push(...messages);
      return messages.map((m) => (gone.has(m.to) ? { status: 'error', error: NOT_REGISTERED } : { status: 'ok', id: `ticket-${++n}` }));
    },
    async receipts(ids) {
      if (ids.length > RECEIPT_CHUNK) throw new Error('more than 1,000 ids in one call');
      return Object.fromEntries(ids.flatMap((id) => (ready.has(id) ? [[id, ready.get(id) as PushReceipt]] : [])));
    },
  };
}
