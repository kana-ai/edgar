import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import { createLogger } from '../../src/process/logger';
import { watchdogOf } from '../../src/process/watchdog';

const watched = { NOTIFY_SOCKET: '/run/systemd/notify', WATCHDOG_USEC: '600000000' };

/**
 * Builds a logger whose lines a test reads back.
 * @returns The logger and its parsed lines.
 */
function recorded() {
  const lines: string[] = [];
  const logger = createLogger((line) => {
    lines.push(line);
  });
  const read = () =>
    lines.map((line) =>
      z.object({ message: z.string(), code: z.number().optional() }).parse(JSON.parse(line)),
    );
  return { logger, read };
}

describe('watchdogOf', () => {
  test.each([
    ['no socket', { WATCHDOG_USEC: '600000000' }],
    ['an empty socket', { NOTIFY_SOCKET: '', WATCHDOG_USEC: '600000000' }],
    ['no watchdog interval', { NOTIFY_SOCKET: '/run/systemd/notify' }],
  ])('has nothing to ping with %s', (_name, variables) => {
    expect(watchdogOf(variables, recorded().logger, async () => 0)).toBeUndefined();
  });

  test('tells systemd through the unit socket, and logs nothing when it took the ping', async () => {
    const sockets: string[] = [];
    const { logger, read } = recorded();
    const ping = watchdogOf(watched, logger, async (socket) => {
      sockets.push(socket);
      return 0;
    });
    await ping?.();
    expect(sockets).toEqual(['/run/systemd/notify']);
    expect(read()).toEqual([]);
  });

  test('logs the exit code of a ping that failed', async () => {
    const { logger, read } = recorded();
    await watchdogOf(watched, logger, async () => 127)?.();
    expect(read()).toMatchObject([{ message: 'watchdog not told', code: 127 }]);
  });
});
