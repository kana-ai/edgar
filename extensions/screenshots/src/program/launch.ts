import { spawn } from 'node:child_process';
import type { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import type { Readable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

/** The most characters of what a server says that are read for its address. */
const heardLimit = 20_000;

/** The shell the lines of a project run in, named whole so that nothing a project leaves is run in its place. */
export const shell = '/bin/sh';

/** How long to wait for a server, and between two tries, in milliseconds. */
interface Patience {
  readonly ready: number;
  readonly every: number;
}

/**
 * Finds the loopback address a server says it answers at.
 * @param text What it said.
 * @returns The address, or undefined when it said none.
 */
export function addressIn(text: string): string | undefined {
  const plain = stripVTControlCharacters(text);
  const [, port] =
    /http:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{1,5})/.exec(plain) ?? [];
  return port === undefined ? undefined : `http://localhost:${port}`;
}

/**
 * Tells whether a server answers.
 * @param address Its address.
 * @returns True when it answers and did not fail.
 */
async function answers(address: string): Promise<boolean> {
  const answer = await fetch(address, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
  await answer?.body?.cancel();
  return answer !== undefined && answer.status < 500;
}

/**
 * Waits until a server answers, at the port it was given or at the address it says.
 * @param child The server's process, which ends with `close`.
 * @param output What it says.
 * @param port The port it was given.
 * @param patience How long to wait.
 * @returns Its address, or undefined when it ended or was not ready in time.
 */
export async function ready(
  child: EventEmitter,
  output: Readable,
  port: number,
  patience: Patience,
): Promise<string | undefined> {
  let heard = '';
  let ended = false;
  output.on('data', (chunk: Uint8Array) => {
    heard = (heard + new TextDecoder().decode(chunk)).slice(0, heardLimit);
  });
  child.once('close', () => {
    ended = true;
  });
  const until = Date.now() + patience.ready;
  while (!ended && Date.now() < until) {
    for (const address of new Set([`http://localhost:${port}`, addressIn(heard)]))
      if (address !== undefined && (await answers(address))) return address;
    await new Promise((resolve) => {
      setTimeout(resolve, patience.every);
    });
  }
  return undefined;
}

/**
 * Finds a port no one listens on.
 * @returns The port.
 */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  await new Promise((resolve) => {
    server.close(resolve);
  });
  return typeof address === 'object' && address !== null ? address.port : 0;
}

/**
 * Names the variables a project's command runs with: what a person's shell would have, told that no one watches, and never where this program leaves its answer.
 * @returns The variables.
 */
function variables(): NodeJS.ProcessEnv {
  const { EDGAR_OUTPUT: _, ...own } = process.env;
  return {
    ...own,
    CI: '1',
    NO_COLOR: '1',
    BROWSER: 'none',
    DO_NOT_TRACK: '1',
    STORYBOOK_DISABLE_TELEMETRY: '1',
  };
}

/**
 * Runs a command of the project, and keeps the end of what it says in this program's own output.
 * @param program The program.
 * @param given Its arguments.
 * @param folder The folder it runs in.
 * @returns Whether it ended well, or its program is not there.
 */
export function commanded(
  program: string,
  given: readonly string[],
  folder: string,
): Promise<'done' | 'failed' | 'missing'> {
  return new Promise((resolve) => {
    const child = spawn(program, given, {
      cwd: folder,
      env: variables(),
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    child.once('error', () => {
      resolve('missing');
    });
    child.once('close', (code) => {
      resolve(code === 0 ? 'done' : 'failed');
    });
  });
}

/**
 * Starts a project's own server, and keeps the end of what it says in this program's own output.
 * @param program The program that runs the script, or `sh` for a line of the shell.
 * @param script The script, or the line.
 * @param folder The folder it runs in.
 * @param patience How long to wait.
 * @returns Its address, or undefined when it ended or was not ready in time.
 */
export async function launched(
  program: string,
  script: string,
  folder: string,
  patience: Patience,
): Promise<string | undefined> {
  const port = await freePort();
  const [command, first] = program === 'sh' ? [shell, '-c'] : [program, 'run'];
  const child = spawn(command, [first, script], {
    cwd: folder,
    env: { ...variables(), PORT: String(port), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  child.once('error', () => {
    child.emit('close');
  });
  child.stdout.pipe(process.stderr);
  return ready(child, child.stdout, port, patience);
}
