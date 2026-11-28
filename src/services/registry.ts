/**
 * The services the Cread_API serves, one per repository of the contract. Each task that implements a
 * repository adds it here; a repository not listed answers `unavailable` (design component 4).
 */
import type { RateLimiter } from '../api/rateLimit';
import type { Auth } from '../auth/auth';
import type { ServiceRegistry } from '../rpc/dispatch';
import { authService } from './auth';
import { catalogueService } from './catalogue';
import { leagueService } from './league';
import { profileService } from './profile';
import { readingService } from './reading';
import { shelfService } from './shelf';
import { streakService } from './streak';

export interface ServiceDeps {
  readonly auth: Auth;
  readonly limiter: RateLimiter;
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
  };
}
