/** The version `GET /version` reports (Requirement 2.4): this service's, and the Shared_Core commit it serves. */
import pkg from '../../package.json';
import { CORE_COMMIT } from './coreCommit';

export const VERSION = Object.freeze({ service: pkg.version, core: CORE_COMMIT });
