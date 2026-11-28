/**
 * The services the Cread_API serves, one per repository of the contract. Each task that implements a
 * repository adds it here; a repository not listed answers `unavailable` (design component 4).
 */
import type { RateLimiter } from '../api/rateLimit';
import type { Auth } from '../auth/auth';
import type { BookTextLoader } from '../storage/bookText';
import type { ServiceRegistry } from '../rpc/dispatch';
import { authService } from './auth';
import { catalogueService } from './catalogue';
import { checkpointService } from './checkpoint';
import { clubService } from './club';
import { feedService } from './feed';
import { friendService } from './friend';
import { inboxService } from './inbox';
import { leagueService } from './league';
import { noteService } from './note';
import { profileService } from './profile';
import { questService } from './quest';
import { raceService } from './race';
import { readingService } from './reading';
import { sealService } from './seal';
import { settingsService } from './settings';
import { shelfService } from './shelf';
import { streakService } from './streak';

export interface ServiceDeps {
  readonly auth: Auth;
  readonly limiter: RateLimiter;
  readonly texts: BookTextLoader;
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
    checkpoint: checkpointService(deps),
  };
}
