import { fromPromise } from '@edgar/core';
import type { Logger } from './logger';

/** Tells systemd once that the worker is alive, through its notify socket, and resolves the exit code; injected so unit tests stay in process. */
export type Notify = (socket: string) => Promise<number>;

/** How long one notify may take before it is killed. */
const notifyMilliseconds = 10_000;

/**
 * Runs `systemd-notify WATCHDOG=1` with the unit's notify socket; a program that cannot start exits 127.
 * @param socket The NOTIFY_SOCKET systemd gave the process.
 * @returns The exit code.
 */
async function notifySystemd(socket: string): Promise<number> {
  const ran = await fromPromise(
    () =>
      Bun.spawn(['systemd-notify', 'WATCHDOG=1'], {
        env: { PATH: '/usr/bin:/bin', NOTIFY_SOCKET: socket },
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
        timeout: notifyMilliseconds,
        killSignal: 'SIGKILL',
      }).exited,
    () => 127,
  );
  return ran.ok ? ran.value : ran.error;
}

/**
 * Builds the ping of a worker that runs under a systemd unit with `WatchdogSec`, which restarts a worker that stops pinging; outside such a unit there is nothing to ping.
 * @param variables The process's variables, where systemd puts NOTIFY_SOCKET and WATCHDOG_USEC.
 * @param logger Where a failed ping is logged.
 * @param notify Tells systemd; tests pass a fake.
 * @returns The ping, or undefined outside a watched unit.
 */
export function watchdogOf(
  variables: Readonly<Record<string, string | undefined>>,
  logger: Logger,
  notify: Notify = notifySystemd,
): (() => Promise<void>) | undefined {
  const socket = variables.NOTIFY_SOCKET;
  if (socket === undefined || socket === '' || variables.WATCHDOG_USEC === undefined)
    return undefined;
  return async () => {
    const code = await notify(socket);
    if (code !== 0) logger.log('warn', 'watchdog not told', { code });
  };
}

/**
 * Logs that systemd's watchdog restarted a worker; it tells nobody, since the fault is EDGAR's own and the logs keep it.
 * @param killed The invocation id of the worker the watchdog killed, from EDGAR_WATCHDOG_KILLED.
 * @param logger Where it is logged.
 */
export function reportRestart(killed: string, logger: Logger): void {
  logger.log('warn', 'restarted by the watchdog', { killed });
}
