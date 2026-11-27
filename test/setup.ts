// the server runs in UTC (src/tz.ts); tests read dates the same way on any machine
process.env.TZ = 'UTC';

import fc from 'fast-check';

// at least 100 runs for every property test (Requirement 38.2)
fc.configureGlobal({ numRuns: 100 });
