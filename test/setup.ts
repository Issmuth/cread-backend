import fc from 'fast-check';

// at least 100 runs for every property test (Requirement 38.2)
fc.configureGlobal({ numRuns: 100 });
