/**
 * The one entry point of the image (Requirements 1.4, 34.1): runs the Cread_API or the Worker by
 * `ROLE`, or by the first argument (`node dist/main.js api`), which the npm scripts use so they run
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

if (config.ROLE === 'api') {
  startServer(config, log).catch((error: unknown) => {
    log.fatal({ err: error }, 'api failed to start');
    process.exit(1);
  });
} else
  startWorker(config, log).catch((error: unknown) => {
    log.fatal({ err: error }, 'worker failed to start');
    process.exit(1);
  });
