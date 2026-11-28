/** New row ids: a short kind prefix and a random UUID, never guessable from another id. */
import { randomUUID } from 'node:crypto';

export const newId = (prefix: string): string => `${prefix}-${randomUUID()}`;
