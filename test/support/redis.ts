/**
 * The in-memory Redis substitute (Requirement 38.1): ioredis-mock, which speaks the ioredis API for
 * commands and pub/sub. It runs no Lua, so BullMQ is exercised with real Redis outside the test suite.
 */
import RedisMock from 'ioredis-mock';
import type { Redis } from 'ioredis';

export function testRedis(): Redis {
  return new RedisMock() as unknown as Redis;
}
