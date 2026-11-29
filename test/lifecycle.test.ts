import { afterAll, describe, expect, it, vi } from 'vitest';

import { createLogger } from '../src/config/logger';
import { onShutdown } from '../src/lifecycle';

describe('Graceful shutdown with both roles in one process (decision I79)', () => {
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
  afterAll(() => exit.mockRestore());

  it('runs the API’s and the Worker’s handlers once each, in order, then exits', async () => {
    const log = createLogger({ LOG_LEVEL: 'fatal', ROLE: 'all', ENVIRONMENT: 'development' });
    const ran: string[] = [];
    onShutdown(log, [async () => void ran.push('api server'), async () => void ran.push('api pool')]);
    onShutdown(log, [
      async () => {
        throw new Error('a step fails');
      },
      async () => void ran.push('worker queue'),
    ]);
    process.emit('SIGTERM');
    process.emit('SIGTERM');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
    expect(ran).toEqual(['api server', 'api pool', 'worker queue']);
    expect(exit).toHaveBeenCalledTimes(1);
  });
});
