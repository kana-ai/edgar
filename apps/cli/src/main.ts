#!/usr/bin/env bun
import { describeThrown, fromThrowing } from '@edgar/core';
import { demoHoldLimitSeconds } from '@edgar/engine';
import { createClient, refused, type Client } from '@edgar/contracts';
import { sessionTokenVariable } from '@edgar/runtime';
import { parseArgs } from 'node:util';
import { doctor } from './commands/doctor';
import { events } from './commands/events';
import { guard } from './commands/guard';
import { init } from './commands/init';
import { inspectTools } from './commands/inspect';
import { matchCommand, runCommand, type CommandMatch } from './commands/routes';
import { runDemo } from './commands/run';
import { exitCodes, terminal } from './commands/terminal';
import { tools } from './commands/tools';

const usage = `Usage:
  edgar init <folder> [--preset starter|<file.toml>] [--force]   create a workspace
  edgar doctor [folder]                            check a workspace and its database
  edgar run demo [folder] [--hold <seconds>]       start a run of the built-in demo workflow
  edgar run card <projectId> <cardId> [--mount <id>]   start a run for one card, as its feeder would
  edgar events <run id> [folder]                   print a run's events in order
  edgar guard --socket <path> [--shell <tool>] [--checkout <folder>]   answer a Claude Code hook from stdin
  edgar tools --socket <path>                      serve a session's tools over stdin and stdout, for its agent program
  edgar inspect tools                              print the tool schemas served on /mcp
  edgar code outline|symbol|lines <file> ... [--root <folder>]   read code: an outline, one symbol, or line ranges
  edgar runs list [--json] ...                     every API route as a command (EDGAR_SOCKET, or EDGAR_URL and EDGAR_TOKEN)
  edgar credentials add --provider anthropic --kind subscription < token   store your own model credential`;

type Command = 'init' | 'doctor' | 'run' | 'events' | 'guard' | 'tools' | 'help';

interface Arguments {
  readonly positionals: readonly string[];
  readonly preset: string;
  readonly force: boolean;
  readonly hold: string;
  readonly socket: string | undefined;
  readonly shell: string;
  readonly checkout: string | undefined;
}

/**
 * Reads the command name.
 * @param name The first argument.
 * @returns The command, or undefined for an unknown one.
 */
function parseCommand(name: string | undefined): Command | undefined {
  switch (name) {
    case undefined:
    case 'help':
    case '--help':
      return 'help';
    case 'init':
    case 'doctor':
    case 'run':
    case 'events':
    case 'guard':
    case 'tools':
      return name;
    default:
      return undefined;
  }
}

/**
 * Prints the usage as a problem.
 * @param reason Why, when there is more to say.
 * @returns The usage exit code.
 */
function usageError(reason?: string): Promise<number> {
  terminal.fail(reason === undefined ? usage : `${reason}\n\n${usage}`);
  return Promise.resolve(exitCodes.usage);
}

const commands = {
  init: (parsed) => {
    const folder = parsed.positionals[0];
    return folder === undefined
      ? usageError('edgar init needs a folder.')
      : init({ folder, preset: parsed.preset, force: parsed.force }, terminal);
  },
  doctor: (parsed) => doctor(parsed.positionals[0] ?? '.', process.env, terminal),
  run: (parsed) => {
    const holdSeconds = Number(parsed.hold);
    if (parsed.positionals[0] !== 'demo') return usageError('edgar run knows one workflow: demo.');
    if (!Number.isInteger(holdSeconds) || holdSeconds < 0 || holdSeconds >= demoHoldLimitSeconds)
      return usageError(`--hold takes whole seconds from 0 to ${demoHoldLimitSeconds - 1}.`);
    return runDemo({ folder: parsed.positionals[1] ?? '.', holdSeconds }, process.env, terminal);
  },
  events: (parsed) => {
    const run = parsed.positionals[0];
    return run === undefined
      ? usageError('edgar events needs a run id.')
      : events({ run, folder: parsed.positionals[1] ?? '.' }, process.env, terminal);
  },
  guard: async (parsed) =>
    parsed.socket === undefined
      ? usageError('edgar guard needs --socket.')
      : guard(
          {
            socket: parsed.socket,
            shellTool: parsed.shell,
            hookInput: await Bun.stdin.text(),
            checkout: parsed.checkout,
          },
          terminal,
        ),
  tools: (parsed) =>
    parsed.socket === undefined
      ? usageError('edgar tools needs --socket.')
      : tools(
          {
            socket: parsed.socket,
            key: process.env[sessionTokenVariable] ?? '',
            lines: console,
          },
          terminal,
        ),
  help: () => {
    terminal.print(usage);
    return Promise.resolve(exitCodes.ok);
  },
} as const satisfies Record<Command, (parsed: Arguments) => Promise<number>>;

/**
 * Opens the API client: the local socket at `EDGAR_SOCKET` on Edgar's own machine, else `EDGAR_URL` with `EDGAR_TOKEN`; without either, every call answers how to set one, so `--help` still works.
 * @param environment The process environment.
 * @returns The client.
 */
function clientOf(environment: Readonly<Record<string, string | undefined>>): Client {
  const socket = environment['EDGAR_SOCKET'];
  if (socket !== undefined && socket !== '') {
    return createClient({ origin: 'http://localhost', socket });
  }
  const origin = environment['EDGAR_URL'];
  if (origin === undefined || origin === '') {
    const missing = refused(
      'unavailable',
      'No Edgar address is set.',
      "Set EDGAR_SOCKET to the local socket on Edgar's machine, or EDGAR_URL to its address (with EDGAR_TOKEN when a proxy asks for one).",
    );
    return {
      call: () => Promise.resolve(missing),
      invoke: () => Promise.resolve(missing),
      extension: () => Promise.resolve(missing),
    };
  }
  const token = environment['EDGAR_TOKEN'];
  return createClient(token === undefined || token === '' ? { origin } : { origin, token });
}

/**
 * Runs one API route against the edgard at `EDGAR_URL`, stopping the call on Ctrl-C.
 * @param match The route and the words after its command.
 * @returns The exit code.
 */
function remote(match: CommandMatch): Promise<number> {
  const interrupt = new AbortController();
  process.once('SIGINT', () => {
    interrupt.abort();
  });
  return runCommand(match, clientOf(process.env), terminal, interrupt.signal, () =>
    Bun.stdin.text(),
  );
}

/**
 * Runs one command.
 * @param argv The arguments after the program name.
 * @returns The exit code.
 */
async function main(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  const command = name === 'run' && rest[0] === 'card' ? undefined : parseCommand(name);
  if (command === undefined) {
    if (name === 'inspect' && rest[0] === 'tools') return inspectTools(terminal);
    if (name === 'code')
      return (await import('./commands/code')).code(rest, process.cwd(), terminal);
    const match = matchCommand(argv);
    return match === undefined ? usageError(`Unknown command "${name ?? ''}".`) : remote(match);
  }
  const parsed = fromThrowing(
    () =>
      parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          preset: { type: 'string', default: 'starter' },
          force: { type: 'boolean', default: false },
          hold: { type: 'string', default: '0' },
          socket: { type: 'string' },
          shell: { type: 'string', default: 'shell' },
          checkout: { type: 'string' },
        },
      }),
    describeThrown,
  );
  if (!parsed.ok) return usageError(parsed.error);
  const { positionals, values } = parsed.value;
  return commands[command]({
    positionals,
    preset: values.preset,
    force: values.force,
    hold: values.hold,
    socket: values.socket,
    shell: values.shell,
    checkout: values.checkout,
  });
}

process.exitCode = await main(Bun.argv.slice(2));
