/**
 * The one entry point of the image (Requirements 1.4, 34.1): runs the Cread_API or the Worker by
 * `ROLE` (`api`, `worker`, or `all` for both in one process), or by the first argument (`node dist/main.js api`), which the npm scripts use so they run
 * the same on Windows and Linux.
 */
import './tz';

import { configOrExit } from './config/config';
import { createLogger } from './config/logger';
import { startServer } from './server';
import { assertUtcProcess } from './services/zone';
import { startWorker } from './worker';

assertUtcProcess();

const role = process.argv[2] ?? process.env.ROLE;
const config = configOrExit({ ...process.env, ROLE: role });
const log = createLogger(config);

process.on('unhandledRejection', (reason) => log.error({ err: reason }, 'unhandled rejection'));

const fail = (what: string) => (error: unknown) => {
  log.fatal({ err: error }, `${what} failed to start`);
  process.exit(1);
};

if (config.ROLE === 'api') startServer(config, log).catch(fail('api'));
else if (config.ROLE === 'worker') startWorker(config, log).catch(fail('worker'));
// both in one process: the API migrates the Database first, then the Worker starts on it
else
  startServer(config, log)
    .then(() => startWorker(config, log))
    .catch(fail('api and worker'));
