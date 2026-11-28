/**
 * The "former reader" (Requirement 7.3; decision I68): who keeps what a deleted reader leaves to others
 * (Swaps, notes, chat entries, races they started), and who is shown in their place from the moment the
 * reader asks to be deleted (Requirement 7.4).
 */
import type { ReaderId } from '@core/domain';

export const FORMER_READER = 'former-reader' as ReaderId;
export const FORMER_READER_NAME = 'A former reader';
