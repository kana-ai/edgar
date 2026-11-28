import { routes, type Client, type Outcome, type Route, type RouteName } from '@edgar/contracts';
import { err, ok, type Result } from '@edgar/core';
import { z } from 'zod';
import { exitCodes, type Output } from './terminal';

/** The route a command line names, and the words after its command. */
export interface CommandMatch {
  readonly name: RouteName;
  readonly rest: readonly string[];
}

const names = new Set<string>(Object.keys(routes));

/**
 * Tells whether a string names a route.
 * @param name The candidate.
 * @returns True for a route name.
 */
function isRouteName(name: string): name is RouteName {
  return names.has(name);
}

const commands = Object.entries(routes)
  .flatMap(([name, route]) =>
    route.cli === false || !isRouteName(name) ? [] : [{ name, words: route.cli.command, route }],
  )
  .toSorted((left, right) => right.words.length - left.words.length);

/**
 * Finds the route whose command words start the arguments, the longest first.
 * @param argv The arguments after the program name.
 * @returns The route and the remaining words, or undefined.
 */
export function matchCommand(argv: readonly string[]): CommandMatch | undefined {
  const found = commands.find(({ words }) => words.every((word, index) => argv[index] === word));
  return found === undefined
    ? undefined
    : { name: found.name, rest: argv.slice(found.words.length) };
}

/**
 * Names the secret field a route's command reads from stdin, if any.
 * @param name The route.
 * @returns The field, or undefined.
 */
function stdinOf(name: RouteName): string | undefined {
  const cli: Route['cli'] = routes[name].cli;
  return cli === false ? undefined : cli.stdin;
}

/** The input fields of a route: their names, JSON types and whether they are required. */
interface Field {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
}

const Properties = z.object({
  properties: z.record(z.string(), z.object({ type: z.string().optional() })).default({}),
  required: z.array(z.string()).default([]),
});

/**
 * Lists a route's input fields from its schema.
 * @param name The route.
 * @returns The fields, in schema order.
 */
function fieldsOf(name: RouteName): readonly Field[] {
  const schema = Properties.parse(
    z.toJSONSchema(routes[name].input, { io: 'input', unrepresentable: 'any' }),
  );
  return Object.entries(schema.properties).map(([field, property]) => ({
    name: field,
    type: property.type ?? 'string',
    required: schema.required.includes(field),
  }));
}

/**
 * Turns a flag's text into the value its field takes.
 * @param text The flag's text.
 * @param type The field's JSON type.
 * @returns The value.
 */
function valueOf(text: string, type: string): unknown {
  if (type === 'integer' || type === 'number') return Number(text);
  if (type === 'boolean') return text === 'true';
  return text;
}

/**
 * Splits a list flag's text on commas, so `--tags a,b` and `--tags a --tags b` both give two entries.
 * @param text The flag's text.
 * @returns The non-empty entries, trimmed.
 */
function entriesOf(text: string): readonly string[] {
  return text
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/**
 * Turns `--expected-version` into `expectedVersion`.
 * @param flag The flag without its dashes.
 * @returns The field name.
 */
function fieldName(flag: string): string {
  return flag.replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase());
}

/** What a command line asks for: the route input, and whether to print JSON or help. */
interface Request {
  readonly input: Readonly<Record<string, unknown>>;
  readonly json: boolean;
  readonly help: boolean;
}

/**
 * Lists the path parameters of a route, in path order.
 * @param name The route.
 * @returns The parameter names.
 */
function parametersOf(name: RouteName): readonly string[] {
  return routes[name].path
    .split('/')
    .flatMap((part) => (part.startsWith(':') ? [part.slice(1)] : []));
}

/**
 * Reads the words after a command: path parameters as positionals, fields as `--flag value` or `--flag=value`.
 * @param name The route.
 * @param rest The words after the command.
 * @returns What the command line asks for, or why it does not parse.
 */
export function parseCommand(name: RouteName, rest: readonly string[]): Result<Request, string> {
  const fields = new Map(fieldsOf(name).map((field) => [field.name, field]));
  const positionals = [...parametersOf(name)];
  const input: Record<string, unknown> = {};
  const lists = new Map<string, readonly string[]>();
  const flags = { json: false, help: false };
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index] ?? '';
    if (word === '--json' || word === '--help') {
      flags[word === '--json' ? 'json' : 'help'] = true;
      continue;
    }
    if (!word.startsWith('--')) {
      const parameter = positionals.shift();
      if (parameter === undefined) return err(`Unexpected argument "${word}".`);
      input[parameter] = word;
      continue;
    }
    const [flag = '', inline] = word.slice(2).split(/=(.*)/s);
    const field = fields.get(fieldName(flag));
    if (field !== undefined && field.name === stdinOf(name))
      return err(`--${flag} is read from stdin, never from an argument.`);
    if (field === undefined) return err(`Unknown flag --${flag}.`);
    const text = inline ?? rest[(index += 1)];
    if (text === undefined) return err(`--${flag} needs a value.`);
    if (field.type === 'array')
      lists.set(field.name, [...(lists.get(field.name) ?? []), ...entriesOf(text)]);
    else input[field.name] = valueOf(text, field.type);
  }
  return ok({ input: { ...input, ...Object.fromEntries(lists) }, ...flags });
}

/**
 * Builds the usage line of a route's command from its schema.
 * @param name The route.
 * @returns The usage line.
 */
export function helpOf(name: RouteName): string {
  const route = routes[name];
  const words = route.cli === false ? [] : route.cli.command;
  const parameters = parametersOf(name);
  const stdin = stdinOf(name);
  const flags = fieldsOf(name)
    .filter((field) => !parameters.includes(field.name) && field.name !== stdin)
    .map((field) => {
      const flag = `--${field.name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)} <${field.type}>`;
      return field.required ? flag : `[${flag}]`;
    });
  return [
    'edgar',
    ...words,
    ...parameters.map((parameter) => `<${parameter}>`),
    ...flags,
    '[--json]',
    ...(stdin === undefined ? [] : [`< ${stdin} on stdin`]),
  ].join(' ');
}

/**
 * Prints an outcome: as JSON when asked, else the value or the refusal and its fix.
 * @param outcome The outcome.
 * @param json Whether to print the outcome as it came.
 * @param output Where to write.
 * @returns The exit code: 0 when accepted, 1 when refused.
 */
function printOutcome(outcome: Outcome<unknown>, json: boolean, output: Output): number {
  if (json) output.print(JSON.stringify(outcome));
  else if (outcome.ok) output.print(JSON.stringify(outcome.value, null, 2));
  else
    output.fail(
      outcome.error.fix === undefined
        ? outcome.error.message
        : `${outcome.error.message}\nfix: ${outcome.error.fix}`,
    );
  return outcome.ok ? exitCodes.ok : exitCodes.failed;
}

/**
 * Runs the command of one route through the API.
 * @param match The route and the words after its command.
 * @param client The API client.
 * @param output Where to write.
 * @param signal Stops the call when the person interrupts.
 * @param readStdin Reads standard input, for a route with a secret field.
 * @returns The exit code: 0, 1 for a refusal, 2 for a usage problem, 130 when interrupted.
 */
export async function runCommand(
  match: CommandMatch,
  client: Client,
  output: Output,
  signal: AbortSignal,
  readStdin: () => Promise<string> = () => Promise.resolve(''),
): Promise<number> {
  const request = parseCommand(match.name, match.rest);
  if (!request.ok) {
    output.fail(`${request.error}\n\nUsage: ${helpOf(match.name)}`);
    return exitCodes.usage;
  }
  if (request.value.help) {
    output.print(`Usage: ${helpOf(match.name)}`);
    return exitCodes.ok;
  }
  const stdin = stdinOf(match.name);
  const input =
    stdin === undefined
      ? request.value.input
      : { ...request.value.input, [stdin]: (await readStdin()).trim() };
  const parsed = routes[match.name].input.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    output.fail(
      `${issue?.path.map(String).join('.') ?? 'input'}: ${issue?.message ?? 'invalid'}\n\nUsage: ${helpOf(match.name)}`,
    );
    return exitCodes.usage;
  }
  const outcome = await client.invoke(match.name, input, signal);
  if (signal.aborted) return exitCodes.interrupted;
  return printOutcome(outcome, request.value.json, output);
}
