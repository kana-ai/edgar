import { fromPromise, fromThrowing, problem, type Problem, type Result } from '@edgar/core';
import type { ClearedBy, ToolDecided } from '../port/types';
import { errors } from '../error';
import { lexShell, type Redirect } from './lexer';
import {
  decide,
  denyingRule,
  stricter,
  type Effect,
  type ParsedCall,
  type PermissionPolicy,
} from './policy';
import {
  GuardRequest,
  decodeLine,
  denied,
  encodeLine,
  requestLimit,
  type GuardAnswer,
} from './protocol';

/** The tools whose `command` input is a shell line, read by the lexer. */
export const shellTools: ReadonlySet<string> = new Set([
  'shell',
  'shell.readonly',
  'shell.scratch',
]);

/** What judges an `ask` call: the auto reviewer, or a person in interactive mode; its reason, such as the reviewer's caution, reaches the agent. */
export type Asker = (
  request: GuardRequest,
  signal: AbortSignal,
) => Promise<{
  readonly decision: 'allow' | 'deny';
  readonly clearedBy: Exclude<ClearedBy, 'policy'>;
  readonly reason?: string;
}>;

/** One check a project declares: its command, and the folder inside the checkout it runs from when it names one. */
export interface DeclaredCheck {
  readonly run: string;
  readonly cwd?: string | undefined;
}

/** The checks a project declares and the checkout they run in, which a session may run as they are. */
export interface DeclaredChecks {
  readonly folder: string;
  readonly commands: readonly DeclaredCheck[];
}

/** How a session's guard decides and where its decisions go; `checks` are shell lines it allows without the policy or the asker. */
export interface GuardOptions {
  readonly socket: string;
  readonly policy: PermissionPolicy;
  readonly ask: Asker;
  readonly record: (event: ToolDecided, reason: string) => void;
  readonly askTimeoutMilliseconds: number;
  readonly checks?: DeclaredChecks;
}

/** A listening guard; disposing it stops listening. */
export interface GuardServer extends AsyncDisposable {
  readonly socket: string;
}

/**
 * Reads the calls a request makes: each command of a shell line with the file its redirections read or write, or the tool itself with the file it names.
 * @param request The request.
 * @returns The calls, or why the shell line cannot be read.
 */
export function callsOf(request: GuardRequest): Result<readonly ParsedCall[], Problem> {
  if (!shellTools.has(request.tool))
    return { ok: true, value: [{ tool: request.tool, args: fileOf(request.input) }] };
  const command = request.input['command'];
  if (typeof command !== 'string')
    return {
      ok: false,
      error: problem(errors, 'error_shell_unparseable', {
        at: 0,
        reason: 'the command is not text',
      }),
    };
  const commands = lexShell(command);
  if (!commands.ok) return commands;
  return {
    ok: true,
    value: commands.value.flatMap((parsed) => [
      { tool: request.tool, args: withoutAssignments(parsed.words) },
      ...parsed.redirects.flatMap(redirectCall),
    ]),
  };
}

/** The input keys a file tool names its file by: Claude's file tools, then Edgar's own. */
const fileKeys = ['file_path', 'notebook_path', 'path'] as const;

/**
 * Reads the file a file tool's input names, so a rule can match it.
 * @param input The tool's input.
 * @returns The file as the call's one word, or no word.
 */
function fileOf(input: GuardRequest['input']): readonly string[] {
  const named = fileKeys.map((key) => input[key]).find((value) => typeof value === 'string');
  return typeof named === 'string' ? [named] : [];
}

/**
 * Drops the variable assignments that lead a command, so `A=1 git push` is read as `git push`.
 * @param words The command's words.
 * @returns The words from the command name on.
 */
function withoutAssignments(words: readonly string[]): readonly string[] {
  const name = words.findIndex((word) => !/^[A-Za-z_][A-Za-z0-9_]*=/.test(word));
  return name === -1 ? [] : words.slice(name);
}

/**
 * Tells whether a path is a plain path in the session's `/tmp`, which the session unit's `PrivateTmp` makes its own, so writing there never touches the slot.
 * @param path The redirection's target.
 * @returns Whether it is in the private `/tmp`.
 */
function inPrivateTmp(path: string): boolean {
  return /^\/tmp\/[A-Za-z0-9._/-]+$/.test(path) && !path.split('/').includes('..');
}

/**
 * Reads a redirection as the file access it makes: `<` reads its target, the others write it; a file descriptor copy, a here-document, /dev/null and the private `/tmp` touch no slot file.
 * @param redirect The redirection.
 * @returns The file call, or none.
 */
function redirectCall(redirect: Redirect): readonly ParsedCall[] {
  const duplicate =
    (redirect.operator === '>&' || redirect.operator === '<&') && /^(\d+|-)$/.test(redirect.target);
  const heredoc = redirect.operator.startsWith('<<');
  if (duplicate || heredoc || redirect.target === '/dev/null' || inPrivateTmp(redirect.target))
    return [];
  return [{ tool: redirect.operator === '<' ? 'fs.read' : 'fs.edit', args: [redirect.target] }];
}

/**
 * Asks the asker, denying when it fails or takes longer than the timeout.
 * @param options The guard's options.
 * @param request The call.
 * @returns The answer.
 */
async function askInTime(options: GuardOptions, request: GuardRequest): Promise<GuardAnswer> {
  const controller = new AbortController();
  const late = Promise.withResolvers<GuardAnswer>();
  const timer = setTimeout(() => {
    controller.abort();
    late.resolve(denied('nobody answered in time'));
  }, options.askTimeoutMilliseconds);
  const asked = fromPromise(
    () => options.ask(request, controller.signal),
    () => undefined,
  ).then((result): GuardAnswer => {
    if (!result.ok) return denied('the asker failed');
    const { decision, clearedBy, reason } = result.value;
    const said = reason ?? `${decision === 'allow' ? 'cleared' : 'refused'} by the ${clearedBy}`;
    return { decision, clearedBy, reason: clip(said) };
  });
  const answer = await Promise.race([asked, late.promise]);
  clearTimeout(timer);
  return answer;
}

/**
 * Cuts a reason to what the guard's answer holds.
 * @param reason The reason.
 * @returns At most 500 characters of it.
 */
function clip(reason: string): string {
  return reason.length <= 500 ? reason : `${reason.slice(0, 497)}...`;
}

/**
 * Says why the policy decided a request as it did: the deny rule that matched and its reason, or the call no rule allows.
 * @param policy The session's rules.
 * @param calls The request's calls, or why they cannot be read.
 * @param effect The policy's effect.
 * @returns The reason.
 */
function policyReason(
  policy: PermissionPolicy,
  calls: Result<readonly ParsedCall[], Problem>,
  effect: Effect,
): string {
  if (!calls.ok) return calls.error.message;
  const refused = calls.value.find((call) => decide(policy, call) === 'deny');
  if (effect !== 'deny' || refused === undefined) return `policy ${effect}`;
  const rule = denyingRule(policy, refused);
  if (rule === undefined)
    return clip(
      `policy deny: no rule allows ${[refused.tool, ...refused.args.slice(0, 1)].join(' ')}`,
    );
  const words = [rule.tool, ...(rule.args ?? [])].join(' ');
  return clip(`policy deny: ${words}${rule.reason === undefined ? '' : `: ${rule.reason}`}`);
}

/**
 * Tells whether a request runs a check the project declares: a shell tool the policy allows, with a command equal to the check's, or to `cd <its folder> && ` and the check's, its folder being the checkout or, for a check that names one, its `cwd` as written, quoted or under the checkout.
 * @param options The guard's options, with the declared checks.
 * @param request The call.
 * @returns Whether it is a declared check.
 */
function declaredCheck(options: GuardOptions, request: GuardRequest): boolean {
  const command = request.input['command'];
  const checks = options.checks;
  if (checks === undefined || typeof command !== 'string' || !shellTools.has(request.tool))
    return false;
  const allowed = options.policy.rules.some(
    (rule) => rule.effect === 'allow' && rule.tool === request.tool && rule.args === undefined,
  );
  const lines = checks.commands.flatMap(({ run, cwd }) => {
    const folders =
      cwd === undefined ? [checks.folder] : [cwd, `'${cwd}'`, `${checks.folder}/${cwd}`];
    return [run, ...folders.map((folder) => `cd ${folder} && ${run}`)];
  });
  return allowed && lines.includes(command.trim());
}

/**
 * Judges one request: a check the project declares is allowed as it is; otherwise the strictest effect over its calls, an `ask` sent to the asker; the decision is recorded with its reason.
 * @param options The guard's options.
 * @param request The call.
 * @returns The answer.
 */
export async function judge(options: GuardOptions, request: GuardRequest): Promise<GuardAnswer> {
  const calls = callsOf(request);
  const effect = calls.ok
    ? calls.value.map((call) => decide(options.policy, call)).reduce(stricter)
    : 'deny';
  const answer: GuardAnswer = declaredCheck(options, request)
    ? { decision: 'allow', clearedBy: 'policy', reason: 'a check the project declares' }
    : effect === 'ask'
      ? await askInTime(options, request)
      : {
          decision: effect,
          clearedBy: 'policy',
          reason: policyReason(options.policy, calls, effect),
        };
  options.record(
    {
      type: 'tool.decided',
      callId: request.callId,
      decision: answer.decision,
      clearedBy: answer.clearedBy,
    },
    answer.reason,
  );
  return answer;
}

/** The decisions a guard already made, by call id, with the input each was made for. */
type Decided = Map<string, { readonly input: string; readonly answer: Promise<GuardAnswer> }>;

/**
 * Answers one request line; a call id asked again with the same input gets the same answer, judged and recorded once, and with another input is denied; a malformed line is denied and, having no call id, not recorded.
 * @param options The guard's options.
 * @param decided The decisions so far.
 * @param line The request line.
 * @returns The answer line.
 */
async function answerLine(options: GuardOptions, decided: Decided, line: string): Promise<string> {
  const request = decodeLine(GuardRequest, line);
  if (!request.ok) return encodeLine(denied('the request is malformed'));
  const input = JSON.stringify(request.value.input);
  const earlier = decided.get(request.value.callId);
  if (earlier !== undefined)
    return encodeLine(
      earlier.input === input
        ? await earlier.answer
        : denied('this call id was already decided for another input'),
    );
  const answer = judge(options, request.value);
  decided.set(request.value.callId, { input, answer });
  return encodeLine(await answer);
}

/**
 * Starts a session's guard on a unix socket: one request line per connection, one answer line back; a guard bug answers deny, then crashes the process.
 * @param options The guard's options.
 * @returns The listening guard, or why the socket could not be opened.
 */
export function startGuard(options: GuardOptions): Result<GuardServer, string> {
  const decided: Decided = new Map();
  const listening = fromThrowing(
    () =>
      Bun.listen<{ buffer: string }>({
        unix: options.socket,
        socket: {
          open: (socket) => {
            socket.data = { buffer: '' };
          },
          data: (socket, chunk) => {
            socket.data.buffer += chunk.toString();
            const end = socket.data.buffer.indexOf('\n');
            if (end === -1 && socket.data.buffer.length <= requestLimit) return;
            const line = end === -1 ? '' : socket.data.buffer.slice(0, end);
            socket.data.buffer = '';
            answerLine(options, decided, line).then(
              (answer) => socket.end(answer),
              (thrown: unknown) => {
                socket.end(encodeLine(denied('the guard failed')));
                throw thrown;
              },
            );
          },
        },
      }),
    (thrown) => (thrown instanceof Error ? thrown.message : String(thrown)),
  );
  if (!listening.ok) return listening;
  const server = listening.value;
  return {
    ok: true,
    value: {
      socket: options.socket,
      [Symbol.asyncDispose]: () => {
        server.stop(true);
        return Promise.resolve();
      },
    },
  };
}
