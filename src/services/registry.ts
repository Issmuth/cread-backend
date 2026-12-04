/**
 * The services the Cread_API serves, one per repository of the contract. Each task that implements a
 * repository adds it here; a repository not listed answers `unavailable` (design component 4).
 */
import type { RateLimiter } from '../api/rateLimit';
import type { Auth } from '../auth/auth';
import type { BookTextLoader } from '../storage/bookText';
import type { PlaceSearch } from './placeSearch';
import type { ServiceRegistry } from '../rpc/dispatch';
import { authService } from './auth';
import { catalogueService } from './catalogue';
import { chatService } from './chat';
import { checkpointService } from './checkpoint';
import { clubService } from './club';
import { exchangeService } from './exchange';
import { feedService } from './feed';
import { friendService } from './friend';
import { inboxService } from './inbox';
import { leagueService } from './league';
import { noteService } from './note';
import { placeService } from './place';
import { profileService } from './profile';
import { questService } from './quest';
import { raceService } from './race';
import { readingService } from './reading';
import { sealService } from './seal';
import { settingsService } from './settings';
import { shelfService } from './shelf';
import { streakService } from './streak';
import { swapService } from './swap';
import type { WordSource } from '../storage/wiktionary';
import { wordService } from './word';

export interface ServiceDeps {
  readonly auth: Auth;
  readonly limiter: RateLimiter;
  readonly texts: BookTextLoader;
  readonly places: PlaceSearch;
  /** Defines words the dictionary table lacks (decision I84); without it they are not_found. */
  readonly words?: WordSource;
  /** Staging only: the shared demo account is locked (decision I83). */
  readonly lockDemo?: boolean;
  /** Staging only: signing in to the shared demo account opens a fresh Demo_World (`seed/demoWorld.ts`). */
  readonly demoWorlds?: boolean;
}

export function createServices(deps: ServiceDeps): ServiceRegistry {
  return {
    auth: authService(deps),
    profile: profileService,
    catalogue: catalogueService,
    shelf: shelfService,
    reading: readingService,
    streak: streakService,
    league: leagueService,
    race: raceService,
    quest: questService,
    seal: sealService,
    inbox: inboxService,
    settings: settingsService,
    friend: friendService,
    feed: feedService,
    note: noteService,
    club: clubService(deps),
    word: wordService(deps.words),
    place: placeService(deps),
    exchange: exchangeService,
    swap: swapService,
    chat: chatService,
    checkpoint: checkpointService(deps),
  };
}
