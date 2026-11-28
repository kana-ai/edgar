import {
  describeThrown,
  err,
  fromPromise,
  isEdgarConfiguration,
  ok,
  problem,
  type Environment,
  type Problems,
  type Result,
  type ExtensionMount,
} from '@edgar/core';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { errors } from '../error';
import { checkMounts, type LoadedExtension } from './check';

/** Resolves an `@edgar/*` import to the module the running Edgar has loaded, so brands match and no module is read from disk, even inside a compiled binary; undefined when it ships none. */
export type ResolveHostModule = (specifier: string) => object | undefined;

/** The global the bundled configuration reads the host's modules from. */
const hostKey = Symbol.for('edgar.configuration.host');

/** The host modules handed to bundled configurations, by specifier. */
const hostModules = new Map<string, object>();

/**
 * Writes the module that stands for one host module: it re-exports every export of the module the host already loaded.
 * @param specifier The import, such as `@edgar/core`.
 * @param module The host's module.
 * @returns The module's JavaScript.
 */
export function hostShim(specifier: string, module: object): string {
  const source = `globalThis[Symbol.for(${JSON.stringify(hostKey.description)})].get(${JSON.stringify(specifier)})`;
  const names = Object.keys(module).filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
  return [
    `const host = ${source};`,
    ...names.map((name) =>
      name === 'default' ? 'export default host.default;' : `export const ${name} = host.${name};`,
    ),
  ].join('\n');
}

/** A workspace's code configuration after its checks. */
export interface LoadedConfiguration {
  readonly found: boolean;
  readonly extensions: readonly LoadedExtension[];
  readonly mounts: readonly ExtensionMount[];
}

/**
 * Bundles `edgar.config.ts` with every `@edgar/*` import the host ships replaced by a module that reads the host's own one.
 * @param path The configuration file.
 * @param resolveHost Resolves an `@edgar/*` import.
 * @returns The bundled code, or why it does not build.
 */
async function bundle(
  path: string,
  resolveHost: ResolveHostModule,
): Promise<Result<string, Problems>> {
  const built = await Bun.build({
    entrypoints: [path],
    target: 'bun',
    format: 'esm',
    throw: false,
    plugins: [
      {
        name: 'edgar-host',
        setup(build) {
          build.onResolve({ filter: /^@edgar\// }, (args) => {
            const module = resolveHost(args.path);
            if (module === undefined) return undefined;
            hostModules.set(args.path, module);
            return { path: args.path, namespace: 'edgar-host' };
          });
          build.onLoad({ filter: /.*/, namespace: 'edgar-host' }, (args) => ({
            loader: 'js',
            contents: hostShim(args.path, hostModules.get(args.path) ?? {}),
          }));
        },
      },
    ],
  });
  const output = built.outputs[0];
  if (!built.success || output === undefined) {
    const reason = built.logs.map((log) => log.message).join('; ');
    return err([problem(errors, 'error_configuration_unbuildable', { reason })]);
  }
  return ok(await output.text());
}

/**
 * Writes bundled code under the workspace's private `.edgar/` folder, imports it and returns its default export.
 * @param root The workspace root.
 * @param code The bundled code.
 * @returns The default export, or why writing or importing failed.
 */
async function importBundle(root: string, code: string): Promise<Result<unknown, Problems>> {
  const folder = join(root, '.edgar', 'configuration');
  const file = join(folder, `${Bun.hash(code).toString(16)}.js`);
  const failed = (thrown: unknown): Problems => [
    problem(errors, 'error_configuration_failed', { reason: describeThrown(thrown) }),
  ];
  const written = await fromPromise(async () => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await Bun.write(file, code);
  }, failed);
  if (!written.ok) return written;
  Reflect.set(globalThis, hostKey, hostModules);
  const imported = await fromPromise(
    (): Promise<unknown> => import(pathToFileURL(file).href),
    failed,
  );
  if (!imported.ok) return imported;
  const module = imported.value;
  return ok(
    typeof module === 'object' && module !== null && 'default' in module
      ? module.default
      : undefined,
  );
}

/**
 * Loads `edgar.config.ts` from a workspace, then checks every extension's options and variables.
 * @param root The workspace root.
 * @param environment The workspace's variables.
 * @param resolveHost Resolves an `@edgar/*` import to the host's own module.
 * @returns The checked extensions, `found: false` when there is no file, or every problem.
 */
export async function loadConfiguration(
  root: string,
  environment: Environment,
  resolveHost: ResolveHostModule,
): Promise<Result<LoadedConfiguration, Problems>> {
  const path = join(root, 'edgar.config.ts');
  if (!(await Bun.file(path).exists())) return ok({ found: false, extensions: [], mounts: [] });
  const code = await bundle(path, resolveHost);
  if (!code.ok) return code;
  const exported = await importBundle(root, code.value);
  if (!exported.ok) return exported;
  if (!isEdgarConfiguration(exported.value)) {
    return err([problem(errors, 'error_configuration_undefined')]);
  }
  const checked = checkMounts(exported.value.extensions, environment);
  return checked.problems.length > 0
    ? err(checked.problems)
    : ok({ found: true, extensions: checked.extensions, mounts: checked.mounts });
}

/**
 * Makes a host resolver from the modules the host has loaded.
 * @param modules Each module by the specifier a configuration imports it with.
 * @returns A resolver that answers undefined for any other specifier.
 */
export function hostResolver(modules: Readonly<Record<string, object>>): ResolveHostModule {
  return (specifier) => (Object.hasOwn(modules, specifier) ? modules[specifier] : undefined);
}
