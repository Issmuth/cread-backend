/**
 * The services the Cread_API serves, one per repository of the contract. Each task that implements a
 * repository adds it here; a repository not listed answers `unavailable` (design component 4).
 */
import type { ServiceRegistry } from '../rpc/dispatch';

export const SERVICES: ServiceRegistry = {};
