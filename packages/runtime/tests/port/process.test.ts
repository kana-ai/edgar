import { describe, expect, test } from 'bun:test';
import { err, ok, problem, runId } from '@edgar/core';
import { errors } from '../../src/error';
import { binaryMissing, runtimeFailure } from '../../src/port/failure';
import {
  cutMark,
  keepEnd,
  launchTurn,
  processTurn,
  readFailure,
  readOutcome,
  removeSlot,
  stderrLimit,
  unitProcesses,
  type ProcessHandle,
  type UnitWiring,
} from '../../src/port/process';
import type { RuntimeEvent } from '../../src/port/types';

const name = 'edgar-session-00000000-0000-4000-8000-000000000001';

/**
 * Builds a process whose stdout never ends.
 * @param killed Where its own kill is recorded.
 * @returns The process.
 */
function hanging(killed: string[]): ProcessHandle {
  return {
    lines: (async function* () {
      yield '{"type":"system"}';
      await new Promise(() => undefined);
    })(),
    stderr: Promise.resolve(''),
    exited: new Promise(() => undefined),
    kill: () => {
      killed.push('client');
      return Promise.resolve();
    },
  };
}

/**
 * Builds unit wiring over fakes.
 * @param ran Where systemctl calls are recorded.
 * @param overrides Wiring to replace.
 * @returns The wiring.
 */
function wiring(ran: string[], overrides: Partial<UnitWiring> = {}): UnitWiring {
  return {
    runtime: 'claude-code',
    name,
    unitOf: (command) =>
      ok({
        name,
        argv: ['sudo', '-n', '/usr/local/sbin/edgar-session-run', '--', ...command],
        environmentFile: { path: `/srv/sessions/${name}.env`, text: '' },
      }),
    spawn: () => ok(hanging(ran)),
    run: (argv) => {
      ran.push(argv.join(' '));
      return Promise.resolve(0);
    },
    ...overrides,
  };
}

/**
 * Collects a turn, aborting after the first line was read.
 * @param events The turn.
 * @param controller Aborted once the turn started.
 * @returns The events.
 */
async function collect(
  events: AsyncIterable<RuntimeEvent>,
  controller: AbortController,
): Promise<RuntimeEvent[]> {
  const seen: RuntimeEvent[] = [];
  setTimeout(() => {
    controller.abort();
  }, 10);
  for await (const event of events) seen.push(event);
  return seen;
}

describe('session processes on a systemd unit', () => {
  test('a cancel kills the client, then the whole unit through the launcher', async () => {
    const ran: string[] = [];
    const controller = new AbortController();
    const processes = unitProcesses(wiring(ran));
    const events = await collect(
      launchTurn(
        processes,
        ['claude', '-p'],
        () => ({ events: [], ended: null }),
        () => {
          throw new Error('unreachable');
        },
        controller.signal,
      ),
      controller,
    );
    expect(events).toEqual([{ type: 'turn.ended', outcome: 'cancelled' }]);
    expect(ran).toEqual([
      'client',
      `sudo -n /usr/local/sbin/edgar-session-run stop 00000000-0000-4000-8000-000000000001`,
    ]);
  });

  test('disposal stops the unit even with no turn running', async () => {
    const ran: string[] = [];
    await unitProcesses(wiring(ran)).stop();
    expect(ran).toEqual([
      `sudo -n /usr/local/sbin/edgar-session-run stop 00000000-0000-4000-8000-000000000001`,
    ]);
  });

  test('a unit the host cannot enforce refuses the launch and spawns nothing', () => {
    const spawned: string[] = [];
    const processes = unitProcesses(
      wiring([], {
        unitOf: () =>
          err(problem(errors, 'error_sandbox_unenforceable', { property: 'IPAddressDeny' })),
        spawn: (unit) => {
          spawned.push(unit.name);
          return ok(hanging([]));
        },
      }),
    );
    expect(processes.launch(['claude'])).toMatchObject({
      ok: false,
      error: { code: 'error_sandbox_unenforceable', progress: 'not_sent' },
    });
    expect(spawned).toEqual([]);
  });

  test('a turn the proxy refused at the cap ends budget_stopped', async () => {
    const failure = runtimeFailure('error_runtime_budget_stopped', {
      runtime: 'claude-code',
      operation: 'turn',
      retry: 'permanent',
      progress: 'refused',
      vendorCode: undefined,
      cause: undefined,
    });
    const handle: ProcessHandle = {
      ...hanging([]),
      lines: (async function* () {
        yield '{"type":"result"}';
      })(),
    };
    const events: RuntimeEvent[] = [];
    for await (const event of processTurn(
      handle,
      () => ({ events: [], ended: { outcome: 'failed', failure } }),
      () => failure,
      AbortSignal.timeout(1_000),
    ))
      events.push(event);
    expect(events).toEqual([{ type: 'turn.ended', outcome: 'budget_stopped', failure }]);
  });
});

describe('removeSlot', () => {
  test('asks the launcher to remove the run slot, and rejects when it cannot', async () => {
    const slotRun = runId.parse('0190f5e2-7c1a-7000-8000-000000000001');
    const ran: string[] = [];
    const runWith = (code: number) => async (argv: readonly string[]) => {
      ran.push(argv.join(' '));
      return code;
    };
    await removeSlot(runWith(0), slotRun);
    const refused = await removeSlot(runWith(64), slotRun).then(
      () => 'removed',
      () => 'refused',
    );
    const call = `sudo -n /usr/local/sbin/edgar-session-run remove ${slotRun}`;
    expect([ran, refused]).toEqual([[call, call], 'refused']);
  });
});

describe('launchTurn and the size of a command line', () => {
  const unused = (): never => {
    throw new Error('unreachable');
  };

  test('ends the turn with error_runtime_command_too_large and launches nothing when one argument or the whole command is past what Linux takes', async () => {
    const launched: string[][] = [];
    const processes = {
      launch: (command: readonly string[]) => {
        launched.push([...command]);
        return { ok: false as const, error: binaryMissing('claude', 'claude', undefined) };
      },
      stop: () => Promise.resolve(),
    };
    const ended = async (command: readonly string[]) => {
      const events: RuntimeEvent[] = [];
      for await (const event of launchTurn(
        processes,
        command,
        unused,
        unused,
        new AbortController().signal,
      ))
        events.push(event);
      return events.map((event) =>
        event.type === 'turn.ended' ? event.failure?.code : event.type,
      );
    };
    expect(await ended(['claude', '-p', 'x'.repeat(131_072)])).toEqual([
      'error_runtime_command_too_large',
    ]);
    expect(
      await ended(['claude', ...Array.from({ length: 9 }, () => 'y'.repeat(120_000))]),
    ).toEqual(['error_runtime_command_too_large']);
    expect(launched).toEqual([]);
    expect(errors.error_runtime_command_too_large.kind).toBe('invalid');
  });
});

describe('readFailure', () => {
  test.each([
    [
      'a kill at the limit',
      { code: 137, killed: true, stderr: '' },
      'it ran past 10 minutes and was killed',
    ],
    [
      'a kill with stderr',
      { code: 137, killed: true, stderr: 'go: downloading' },
      'it ran past 10 minutes and was killed: go: downloading',
    ],
    ['an exit code', { code: 1, killed: false, stderr: '' }, 'it exited 1'],
    [
      'an exit code with stderr',
      { code: 2, killed: false, stderr: 'no such module' },
      'it exited 2: no such module',
    ],
  ])('says %s', (_case, ended, reason) => {
    expect(readFailure(ended)).toBe(reason);
  });
});

/**
 * Builds a byte stream from texts, one chunk each.
 * @param chunks The texts.
 * @returns The stream.
 */
function streamOf(chunks: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start: (controller) => {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

describe('keepEnd and a session process stderr', () => {
  test('keeps a short stderr whole, with no mark', async () => {
    expect(await keepEnd(streamOf(['first ', 'second']))).toBe('first second');
    expect(await keepEnd(streamOf([]))).toBe('');
  });

  test('keeps only the last bytes of a long stderr and says its start was cut', async () => {
    const middle = 'm'.repeat(stderrLimit);
    const kept = await keepEnd(streamOf(['START', middle, 'END']));
    expect(kept.startsWith(cutMark)).toBe(true);
    expect(kept.endsWith('END')).toBe(true);
    expect(kept).not.toContain('START');
    expect(new TextEncoder().encode(kept.slice(cutMark.length)).byteLength).toBe(stderrLimit);
  });

  test('keeps a stderr of exactly the limit whole', async () => {
    const whole = 'x'.repeat(stderrLimit);
    expect(await keepEnd(streamOf([whole]))).toBe(whole);
  });
});

describe('readOutcome', () => {
  test('gives the output of a command that exited 0', () => {
    expect(readOutcome({ code: 0, signalCode: null, output: '2.1.0\n', stderr: '' })).toEqual(
      ok('2.1.0\n'),
    );
  });

  test('says a command killed at the time limit ran too long', () => {
    expect(readOutcome({ code: 137, signalCode: 'SIGKILL', output: '', stderr: '' })).toEqual(
      err('it ran past 10 minutes and was killed'),
    );
  });

  test('gives the exit code and the end of stderr of a command that failed', () => {
    expect(readOutcome({ code: 2, signalCode: null, output: '', stderr: 'no such flag' })).toEqual(
      err('it exited 2: no such flag'),
    );
  });
});
