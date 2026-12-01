import type { Role } from '../schema/files';

/** One `[[access.grants]]` block of edgar.toml as written: its email, and the line of its role. */
interface GrantBlock {
  email: string;
  project: string | undefined;
  roleLine: number | undefined;
}

const grantHeader = /^\s*\[\[\s*access\.grants\s*\]\]\s*(#.*)?$/;
const tableHeader = /^\s*\[/;

/**
 * Reads one quoted string of a TOML line.
 * @param line The line.
 * @param key The key.
 * @returns The value, or undefined when the line does not set the key to a plain string.
 */
function stringOn(line: string, key: string): string | undefined {
  return new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`).exec(line)?.[1];
}

/**
 * Reads the `[[access.grants]]` blocks of edgar.toml, line by line.
 * shortcut: grants written inline as `grants = [...]` are not read; the block added for them is refused by the schema, so read them with a TOML parser when edgar.toml uses them.
 * @param lines The lines of edgar.toml.
 * @returns The grants in file order.
 */
function grantBlocks(lines: readonly string[]): readonly GrantBlock[] {
  const blocks: GrantBlock[] = [];
  let current: GrantBlock | undefined;
  lines.forEach((line, index) => {
    if (tableHeader.test(line)) {
      current = grantHeader.test(line)
        ? { email: '', project: undefined, roleLine: undefined }
        : undefined;
      if (current !== undefined) blocks.push(current);
      return;
    }
    if (current === undefined) return;
    current.email = stringOn(line, 'email')?.toLowerCase() ?? current.email;
    current.project = stringOn(line, 'project') ?? current.project;
    if (stringOn(line, 'role') !== undefined) current.roleLine = index;
  });
  return blocks;
}

/**
 * Gives an email a workspace role in edgar.toml, or takes every grant of theirs away with none; the rest of the file is kept as written.
 * shortcut: a grant block without a role line is not edited; the schema requires one, so a file that loads always has it.
 * @param content edgar.toml as saved.
 * @param email The email, in any case.
 * @param role The workspace role, or none to remove them.
 * @returns The new text.
 */
export function withGrant(content: string, email: string, role: Role | 'none'): string {
  const lines = content.split('\n');
  const wanted = email.toLowerCase();
  const own = grantBlocks(lines).filter(
    (grant) => grant.email === wanted && (role === 'none' || grant.project === undefined),
  );
  const roleLines = new Set(own.map((grant) => grant.roleLine));
  const edited = lines.map((line, index) => (roleLines.has(index) ? `role = "${role}"` : line));
  if (own.some((grant) => grant.project === undefined)) return edited.join('\n');
  const body = edited.join('\n').trimEnd();
  const block = `[[access.grants]]\nemail = ${JSON.stringify(wanted)}\nrole = "${role}"\n`;
  return body === '' ? block : `${body}\n\n${block}`;
}
