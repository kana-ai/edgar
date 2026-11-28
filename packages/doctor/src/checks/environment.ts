import { EdgarVariables, type LoadedExtension, type Workspace } from '@edgar/configuration';
import {
  describeThrown,
  fromPromise,
  problem,
  type Environment,
  type Problems,
  type Result,
} from '@edgar/core';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { errors } from '../error';
import { failures, pass, skip, warning, type Check } from '../report/check';

const name = 'environment';

/** The schema of one variable Edgar itself reads. */
type VariableSchema = (typeof EdgarVariables.shape)[keyof typeof EdgarVariables.shape];

/** The workspace .env file: its variables and its permission bits. */
interface EnvironmentFile {
  readonly variables: Readonly<Record<string, string | undefined>>;
  readonly mode: number;
}

/**
 * Reads the workspace .env file and its mode.
 * @param root The workspace root.
 * @returns The file, undefined when there is none, or why it cannot be read, such as a folder named .env.
 */
async function readFile(root: string): Promise<Result<EnvironmentFile | undefined, Problems>> {
  const path = join(root, '.env');
  return fromPromise(
    async () => {
      const found = statSync(path, { throwIfNoEntry: false });
      if (found === undefined) return undefined;
      return { variables: parseEnv(await Bun.file(path).text()), mode: found.mode & 0o777 };
    },
    (thrown) => [
      problem(errors, 'error_environment_file_unreadable', { reason: describeThrown(thrown) }),
    ],
  );
}

/**
 * Builds one variable's row: set, missing or invalid, and where it came from, never its value, naming the variable it is about.
 * @param variable The variable.
 * @param schema Its schema, when Edgar itself reads it.
 * @param file The .env file's variables.
 * @param processEnvironment The process's own variables, which win over the file.
 * @returns The row.
 */
function row(
  variable: string,
  schema: VariableSchema | undefined,
  file: Readonly<Record<string, string | undefined>>,
  processEnvironment: Environment,
): readonly Check[] {
  const fromProcess = processEnvironment[variable];
  const value = fromProcess ?? file[variable];
  if (value === undefined || value === '')
    return [{ ...skip(name, `${variable} not set`), variable }];
  const source = fromProcess === undefined ? 'the .env file' : 'the process';
  const parsed = schema?.safeParse(value);
  if (parsed === undefined || parsed.success)
    return [{ ...pass(name, `${variable} set, from ${source}`), variable }];
  const reason = parsed.error.issues.map((issue) => issue.message).join('; ');
  return failures(name, [
    problem(errors, 'error_environment_variable_invalid', { variable, source, reason }),
  ]).map((check) => ({ ...check, variable }));
}

/**
 * Names the variables of the .env file nothing reads, ignoring every EDGAR_ name.
 * @param file The .env file.
 * @param read Every variable Edgar or a mount reads.
 * @returns A warning when there are any.
 */
function fileWarnings(file: EnvironmentFile, read: ReadonlySet<string>): readonly Check[] {
  const shared =
    (file.mode & 0o077) === 0
      ? []
      : [
          warning(
            name,
            problem(errors, 'error_environment_file_shared', { mode: file.mode.toString(8) }),
          ),
        ];
  const unread = Object.keys(file.variables).filter(
    (variable) => !read.has(variable) && !variable.startsWith('EDGAR_'),
  );
  return unread.length === 0
    ? shared
    : [
        ...shared,
        warning(
          name,
          problem(errors, 'error_environment_unread', { variables: unread.join(', ') }),
        ),
      ];
}

/**
 * Checks every variable Edgar or a mounted extension reads, and the workspace .env file itself.
 * @param root The workspace root.
 * @param workspace The workspace, when it loaded, for its database variables.
 * @param extensions The mounted extensions, when the configuration loaded.
 * @param processEnvironment The process's own variables.
 * @returns One row per variable, then a warning for a .env file open to others or holding variables nothing reads.
 */
export async function checkEnvironment(
  root: string,
  workspace: Workspace | undefined,
  extensions: readonly LoadedExtension[],
  processEnvironment: Environment,
): Promise<readonly Check[]> {
  const file = await readFile(root);
  if (!file.ok) return failures(name, file.error);
  const variables = file.value?.variables ?? {};
  const database = workspace === undefined ? [] : Object.values(workspace.file.database);
  const others = [...new Set([...database, ...extensions.flatMap((entry) => entry.variables)])];
  const rows = [
    ...Object.entries(EdgarVariables.shape).flatMap(([variable, schema]) =>
      row(variable, schema, variables, processEnvironment),
    ),
    ...others.map((variable) => row(variable, undefined, variables, processEnvironment)).flat(),
  ];
  const read = new Set([...Object.keys(EdgarVariables.shape), ...others]);
  return file.value === undefined ? rows : [...rows, ...fileWarnings(file.value, read)];
}
