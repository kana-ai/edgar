import { err, ok, problem, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';

/** One redirection of a command: its operator, without a file descriptor number, and its target word; a here-document's target is its delimiter. */
export interface Redirect {
  readonly operator: string;
  readonly target: string;
}

/** One simple command of a shell line: its words, quotes removed, grouped short flags expanded, and its redirections. */
export interface ShellCommand {
  readonly words: readonly string[];
  readonly redirects: readonly Redirect[];
}

/** A here-document whose body the lexer reads after the line's next newline. */
interface Heredoc {
  readonly delimiter: string;
  readonly strip: boolean;
  readonly quoted: boolean;
}

interface Cursor {
  readonly text: string;
  at: number;
  readonly heredocs: Heredoc[];
}

type Lexed<T> = Result<T, Problem>;

const operators = ['&&', '||', ';', '|', '&', '\n'] as const;

const blanks = new Set([' ', '\t', '\r']);

const groupedFlags = /^-[A-Za-z]{2,}$/;

const redirection = /^\d*(&>>|&>|>>|>\||>&|<&|<>|>|<)/;

/**
 * Builds the failure for a construct the lexer refuses.
 * @param cursor Where the lexer stopped.
 * @param reason What it found.
 * @returns The failed result.
 */
function refuse(cursor: { readonly at: number }, reason: string): Lexed<never> {
  return err(problem(errors, 'error_shell_unparseable', { at: cursor.at, reason }));
}

/**
 * Reads the control operator at the cursor, if one starts there.
 * @param cursor The cursor.
 * @returns The operator, or undefined.
 */
function operatorAt(cursor: Cursor): string | undefined {
  return operators.find((operator) => cursor.text.startsWith(operator, cursor.at));
}

/**
 * Skips blanks, line continuations and a comment.
 * @param cursor The cursor, moved past them.
 * @returns Nothing.
 */
function skipBlanks(cursor: Cursor): void {
  for (;;) {
    const char = cursor.text[cursor.at];
    if (char !== undefined && blanks.has(char)) cursor.at += 1;
    else if (cursor.text.startsWith('\\\n', cursor.at)) cursor.at += 2;
    else if (char === '#') {
      const end = cursor.text.indexOf('\n', cursor.at);
      cursor.at = end === -1 ? cursor.text.length : end;
    } else return;
  }
}

/**
 * Expands a group of short flags: the group is kept and each flag follows it, so a rule can name either.
 * @param word One word.
 * @returns The words it stands for.
 */
export function expandFlags(word: string): readonly string[] {
  if (!groupedFlags.test(word)) return [word];
  return [
    word,
    ...word
      .slice(1)
      .split('')
      .map((letter) => `-${letter}`),
  ];
}

/**
 * Reads a command substitution, `$( )` or backticks, or a process substitution, `<( )` or `>( )`, and keeps the commands it runs.
 * @param cursor The cursor at the `$`, the backtick, or the `<` or `>`.
 * @param nested Where the inner commands go.
 * @returns The substitution's source text.
 */
function readSubstitution(cursor: Cursor, nested: ShellCommand[]): Lexed<string> {
  const start = cursor.at;
  const backtick = cursor.text[start] === '`';
  if (!backtick && cursor.text.startsWith('$((', start)) return readArithmetic(cursor, nested);
  cursor.at += backtick ? 1 : 2;
  const inner = lexCommands(cursor, backtick ? '`' : ')');
  if (!inner.ok) return inner;
  cursor.at += 1;
  nested.push(...inner.value);
  return ok(cursor.text.slice(start, cursor.at));
}

/**
 * Reads an arithmetic expansion, `$(( ))`, as text; the substitutions inside it still run, so their commands are kept.
 * @param cursor The cursor at the `$`.
 * @param nested Where the commands of substitutions go.
 * @returns The expansion's source text.
 */
function readArithmetic(cursor: Cursor, nested: ShellCommand[]): Lexed<string> {
  const start = cursor.at;
  let depth = 0;
  cursor.at += 3;
  for (;;) {
    const char = cursor.text[cursor.at];
    if (char === undefined || depth < 0)
      return refuse({ at: start }, 'an arithmetic expansion is not closed');
    if (depth === 0 && cursor.text.startsWith('))', cursor.at)) {
      cursor.at += 2;
      return ok(cursor.text.slice(start, cursor.at));
    }
    if ((char === '$' && cursor.text[cursor.at + 1] === '(') || char === '`') {
      const inner = readSubstitution(cursor, nested);
      if (!inner.ok) return inner;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    cursor.at += 1;
  }
}

/**
 * Reads a subshell, `( )`, or a group, `{ ...; }`, at the start of a command, and keeps the commands it runs.
 * shortcut: inside a group every `}` ends a word, so `${name}` there is refused; read parameter expansions if a project's lines need them.
 * @param cursor The cursor at the start of a command.
 * @param commands Where the inner commands go.
 * @returns True when one was read, false when none starts here.
 */
function readGroup(cursor: Cursor, commands: ShellCommand[]): Lexed<boolean> {
  const char = cursor.text[cursor.at];
  const after = cursor.text[cursor.at + 1] ?? '';
  const brace = char === '{' && (blanks.has(after) || after === '\n');
  if (char !== '(' && !brace) return ok(false);
  cursor.at += 1;
  const inner = lexCommands(cursor, brace ? '}' : ')');
  if (!inner.ok) return inner;
  if (inner.value.length === 0) return refuse(cursor, 'a subshell or group runs nothing');
  cursor.at += 1;
  commands.push(...inner.value);
  return ok(true);
}

/**
 * Reads a single-quoted string, kept exactly.
 * @param cursor The cursor at the opening quote.
 * @returns The text between the quotes.
 */
function readSingle(cursor: Cursor): Lexed<string> {
  const end = cursor.text.indexOf("'", cursor.at + 1);
  if (end === -1) return refuse(cursor, 'a single quote is not closed');
  const text = cursor.text.slice(cursor.at + 1, end);
  cursor.at = end + 1;
  return ok(text);
}

/**
 * Reads a double-quoted string: a backslash escapes only $, backtick, quote, backslash and newline; substitutions still run.
 * @param cursor The cursor at the opening quote.
 * @param nested Where the commands of substitutions go.
 * @returns The text between the quotes.
 */
function readDouble(cursor: Cursor, nested: ShellCommand[]): Lexed<string> {
  const opening = cursor.at;
  let text = '';
  cursor.at += 1;
  for (;;) {
    const char = cursor.text[cursor.at];
    const next = cursor.text[cursor.at + 1];
    if (char === undefined) return refuse({ at: opening }, 'a double quote is not closed');
    if (char === '"') {
      cursor.at += 1;
      return ok(text);
    }
    if ((char === '$' && next === '(') || char === '`') {
      const substitution = readSubstitution(cursor, nested);
      if (!substitution.ok) return substitution;
      text += substitution.value;
    } else if (char === '\\' && next !== undefined && '$`"\\\n'.includes(next)) {
      text += next === '\n' ? '' : next;
      cursor.at += 2;
    } else {
      text += char;
      cursor.at += 1;
    }
  }
}

/**
 * Reads one piece of a word: a quoted string, an escape, a substitution or one plain character.
 * @param cursor The cursor at the piece.
 * @param nested Where the commands of substitutions go.
 * @returns The piece's text.
 */
function readPiece(cursor: Cursor, nested: ShellCommand[]): Lexed<string> {
  const char = cursor.text[cursor.at] ?? '';
  const next = cursor.text[cursor.at + 1];
  if (char === "'") return readSingle(cursor);
  if (char === '"') return readDouble(cursor, nested);
  if ((char === '$' || char === '<' || char === '>') && next === '(')
    return readSubstitution(cursor, nested);
  if (char === '`') return readSubstitution(cursor, nested);
  if (char === '(' || char === ')') return refuse(cursor, 'a subshell or group inside a word');
  if (char === '<' && next === '<') return refuse(cursor, 'a here-document');
  if (char === '\\') {
    if (next === undefined) return refuse(cursor, 'the line ends with a backslash');
    cursor.at += 2;
    return ok(next === '\n' ? '' : next);
  }
  cursor.at += 1;
  return ok(char);
}

/**
 * Reads one word up to a blank, an operator or the closer.
 * @param cursor The cursor at the word.
 * @param closer The character that ends the enclosing substitution, if any.
 * @param nested Where the commands of substitutions go.
 * @returns The word.
 */
function readWord(
  cursor: Cursor,
  closer: string | undefined,
  nested: ShellCommand[],
): Lexed<string> {
  let word = '';
  for (;;) {
    const char = cursor.text[cursor.at];
    if (char === undefined || blanks.has(char) || char === closer) return ok(word);
    if ((char === '<' || char === '>') && cursor.text[cursor.at + 1] !== '(') return ok(word);
    if (operatorAt(cursor) !== undefined) return ok(word);
    const piece = readPiece(cursor, nested);
    if (!piece.ok) return piece;
    word += piece.value;
  }
}

/**
 * Reads a here-document operator, `<<` or `<<-`, and its delimiter; the body is read after the line's next newline.
 * @param cursor The cursor at the operator.
 * @param operator The operator as written, with any file descriptor number.
 * @param closer The character that ends the enclosing substitution, if any.
 * @param nested Where the commands of substitutions go.
 * @returns The redirection, whose target is the delimiter, or why it cannot be read.
 */
function readHeredoc(
  cursor: Cursor,
  operator: string,
  closer: string | undefined,
  nested: ShellCommand[],
): Lexed<Redirect> {
  cursor.at += operator.length;
  skipBlanks(cursor);
  const start = cursor.at;
  const delimiter = readWord(cursor, closer, nested);
  if (!delimiter.ok) return delimiter;
  const raw = cursor.text.slice(start, cursor.at);
  if (delimiter.value === '' || /[$`]/.test(raw))
    return refuse(cursor, 'a here-document has no plain delimiter');
  const strip = operator.endsWith('-');
  cursor.heredocs.push({ delimiter: delimiter.value, strip, quoted: /['"\\]/.test(raw) });
  return ok({ operator: strip ? '<<-' : '<<', target: delimiter.value });
}

/**
 * Skips one here-document body up to its delimiter line; the body is data, but an unquoted one still runs its substitutions, so one holding `$(` or a backtick is refused.
 * @param cursor The cursor at the body's first line, moved past the delimiter line.
 * @param heredoc The here-document.
 * @returns Nothing, or why the body cannot be read.
 */
function skipBody(cursor: Cursor, heredoc: Heredoc): Lexed<undefined> {
  const opening = cursor.at;
  for (;;) {
    if (cursor.at >= cursor.text.length)
      return refuse({ at: opening }, `the here-document ${heredoc.delimiter} is not closed`);
    const end = cursor.text.indexOf('\n', cursor.at);
    const stop = end === -1 ? cursor.text.length : end;
    const line = cursor.text.slice(cursor.at, stop);
    cursor.at = end === -1 ? stop : end + 1;
    if ((heredoc.strip ? line.replace(/^\t+/, '') : line) === heredoc.delimiter)
      return ok(undefined);
    if (!heredoc.quoted && /\$\(|`/.test(line))
      return refuse({ at: opening }, 'an unquoted here-document runs a substitution');
  }
}

/**
 * Skips the bodies of the here-documents the line just ended opened, in order.
 * @param cursor The cursor just past the newline.
 * @returns Nothing, or why a body cannot be read.
 */
function skipBodies(cursor: Cursor): Lexed<undefined> {
  for (const heredoc of cursor.heredocs.splice(0)) {
    const skipped = skipBody(cursor, heredoc);
    if (!skipped.ok) return skipped;
  }
  return ok(undefined);
}

/**
 * Reads a redirection at the cursor, `[n]>`, `>>`, `>|`, `&>`, `[n]>&m`, `<` and the like, with its target word.
 * @param cursor The cursor.
 * @param closer The character that ends the enclosing substitution, if any.
 * @param nested Where the commands of substitutions go.
 * @returns The redirection, undefined when none starts here, or why it cannot be read.
 */
function readRedirect(
  cursor: Cursor,
  closer: string | undefined,
  nested: ShellCommand[],
): Lexed<Redirect | undefined> {
  const rest = cursor.text.slice(cursor.at);
  if (/^\d*<<</.test(rest)) return refuse(cursor, 'a here-string');
  const heredoc = /^\d*<<-?/.exec(rest);
  if (heredoc !== null) return readHeredoc(cursor, heredoc[0], closer, nested);
  if (/^[<>]\(/.test(rest)) return ok(undefined);
  const match = redirection.exec(rest);
  if (match?.[1] === undefined) return ok(undefined);
  cursor.at += match[0].length;
  skipBlanks(cursor);
  const target = readWord(cursor, closer, nested);
  if (!target.ok) return target;
  if (target.value === '') return refuse(cursor, `${match[1]} has no target`);
  return ok({ operator: match[1], target: target.value });
}

/** What `lexCommands` holds of the command it is reading. */
interface Pending {
  words: string[];
  redirects: Redirect[];
  grouped: boolean;
  dangling: string | undefined;
}

/**
 * Ends the command being read at an operator: it joins the list, and what follows starts a new one.
 * @param cursor The cursor at the operator.
 * @param operator The operator.
 * @param pending The command being read, reset here.
 * @param commands The list.
 * @returns Nothing, or why the operator cannot stand there.
 */
function endCommand(
  cursor: Cursor,
  operator: string,
  pending: Pending,
  commands: ShellCommand[],
): Lexed<undefined> {
  const empty = pending.words.length === 0 && pending.redirects.length === 0;
  if (empty && !pending.grouped && operator !== '\n')
    return refuse(cursor, `nothing comes before ${operator}`);
  if (!empty) commands.push({ words: pending.words, redirects: pending.redirects });
  pending.words = [];
  pending.redirects = [];
  pending.grouped = false;
  pending.dangling = ['&&', '||', '|'].includes(operator) ? operator : undefined;
  cursor.at += operator.length;
  return operator === '\n' ? skipBodies(cursor) : ok(undefined);
}

/**
 * Ends the list at the end of the line or at the closer; a group's `}` must follow an operator or a newline.
 * @param cursor The cursor at the end or the closer.
 * @param closer The character that ends the enclosing substitution or group, if any.
 * @param pending The command being read.
 * @param commands The list.
 * @returns Every command, or why the list cannot end here.
 */
function endList(
  cursor: Cursor,
  closer: string | undefined,
  pending: Pending,
  commands: ShellCommand[],
): Lexed<ShellCommand[]> {
  const char = cursor.text[cursor.at];
  if (char === undefined && closer !== undefined) return refuse(cursor, `${closer} is not closed`);
  if (cursor.heredocs.length > 0) return refuse(cursor, 'a here-document has no body');
  const open = pending.words.length > 0 || pending.redirects.length > 0;
  if (open && closer === '}') return refuse(cursor, 'a } that does not follow ; or a newline');
  if (open) commands.push({ words: pending.words, redirects: pending.redirects });
  else if (pending.dangling !== undefined && !pending.grouped)
    return refuse(cursor, `nothing follows ${pending.dangling}`);
  return ok(commands);
}

/**
 * Lexes a list of commands joined by operators, up to the end or the closer.
 * @param cursor The cursor.
 * @param closer The character that ends the enclosing substitution or group, if any.
 * @returns Every command, substitutions and groups first, in reading order.
 */
function lexCommands(cursor: Cursor, closer: string | undefined): Lexed<ShellCommand[]> {
  const commands: ShellCommand[] = [];
  const pending: Pending = { words: [], redirects: [], grouped: false, dangling: undefined };
  for (;;) {
    skipBlanks(cursor);
    const char = cursor.text[cursor.at];
    if (char === undefined || char === closer) return endList(cursor, closer, pending, commands);
    const redirect = readRedirect(cursor, closer, commands);
    if (!redirect.ok) return redirect;
    if (redirect.value !== undefined) {
      pending.redirects.push(redirect.value);
      pending.dangling = undefined;
      continue;
    }
    const operator = operatorAt(cursor);
    if (operator !== undefined) {
      const ended = endCommand(cursor, operator, pending, commands);
      if (!ended.ok) return ended;
      continue;
    }
    const fresh = pending.words.length === 0 && pending.redirects.length === 0;
    if (pending.grouped) return refuse(cursor, 'a word follows a subshell or group');
    const group = fresh ? readGroup(cursor, commands) : ok(false);
    if (!group.ok) return group;
    pending.dangling = undefined;
    if (group.value) {
      pending.grouped = true;
      continue;
    }
    const word = readWord(cursor, closer, commands);
    if (!word.ok) return word;
    pending.words.push(...expandFlags(word.value));
  }
}

/**
 * Lexes a shell line into the simple commands it runs; anything the lexer cannot read is a failure, so the guard denies it.
 * @param line The shell line.
 * @returns The commands, those inside substitutions included, or why the line cannot be read.
 */
export function lexShell(line: string): Result<readonly ShellCommand[], Problem> {
  const lexed = lexCommands({ text: line, at: 0, heredocs: [] }, undefined);
  if (lexed.ok && lexed.value.length === 0) return refuse({ at: 0 }, 'the line holds no command');
  return lexed;
}
