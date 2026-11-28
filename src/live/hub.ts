/**
 * The Live_Channel's fan-out (Requirements 28.2, 28.3; design component 7): Invalidation_Events go to the
 * Redis channel `live:{readerId}` of each addressed reader, and every Cread_API instance subscribes to the
 * channels of the readers connected to it, once a reader however many phones they have open there. An
 * event names Query_Layer areas only, never data (decision D7).
 */
import type { QueryArea } from '../services/context';

/** What a connection is sent: an Invalidation_Event, or a heartbeat. */
export type LiveMessage = { readonly areas: readonly QueryArea[] } | { readonly heartbeat: number };

/** The two Redis connections a hub needs: one to publish on, one in subscriber mode. */
export interface LiveRedis {
  publish(channel: string, message: string): Promise<unknown>;
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: 'message', listener: (channel: string, message: string) => void): unknown;
}

export const channelOf = (reader: string): string => `live:${reader}`;

export interface LiveHub {
  /** Sends `areas` to every connection of `readers`, on any instance. */
  publish(readers: readonly string[], areas: readonly string[]): Promise<void>;
  /** Registers a connection; the returned function disconnects it. */
  connect(reader: string, send: (message: LiveMessage) => void): Promise<() => Promise<void>>;
  /** Readers connected to this instance, for tests and metrics. */
  connected(): number;
}

/** Publishing alone, for a process with no connections of its own (the Worker). */
export function livePublisher(publisher: Pick<LiveRedis, 'publish'>): Pick<LiveHub, 'publish'> {
  return {
    async publish(readers, areas) {
      if (areas.length === 0) return;
      const body = JSON.stringify({ areas: [...new Set(areas)] });
      await Promise.all([...new Set(readers)].map((reader) => publisher.publish(channelOf(reader), body)));
    },
  };
}

export function createLiveHub(publisher: Pick<LiveRedis, 'publish'>, subscriber: Omit<LiveRedis, 'publish'>): LiveHub {
  const sockets = new Map<string, Set<(message: LiveMessage) => void>>();

  subscriber.on('message', (channel, raw) => {
    if (!channel.startsWith('live:')) return;
    const listeners = sockets.get(channel.slice('live:'.length));
    if (listeners === undefined) return;
    let message: LiveMessage;
    try {
      message = JSON.parse(raw) as LiveMessage;
    } catch {
      return;
    }
    for (const send of listeners) send(message);
  });

  return {
    publish: livePublisher(publisher).publish,

    async connect(reader, send) {
      let listeners = sockets.get(reader);
      if (listeners === undefined) {
        listeners = new Set();
        sockets.set(reader, listeners);
        await subscriber.subscribe(channelOf(reader));
      }
      listeners.add(send);
      let open = true;
      return async () => {
        if (!open) return;
        open = false;
        const current = sockets.get(reader);
        current?.delete(send);
        if (current !== undefined && current.size === 0) {
          sockets.delete(reader);
          await subscriber.unsubscribe(channelOf(reader));
        }
      };
    },

    connected: () => sockets.size,
  };
}
