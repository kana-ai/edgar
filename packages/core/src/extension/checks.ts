import { z } from 'zod';
import { errors } from '../error';
import { skillName } from '../ids/schemas';
import { problem, type Problem } from '../result/problem';
import { reasonOf } from './capabilities';
import type { ExtensionMount, MountContext } from './types';

/** The part of a definition a define-time check refused. */
export type DefinitionRule =
  | 'title'
  | 'hosts'
  | 'links'
  | 'tools'
  | 'skills'
  | 'screens'
  | 'routes';

/** An extension definition that breaks the capability contract: a bug in the extension, found when it is defined. */
export class BrokenDefinition extends Error {
  readonly _tag = 'broken_definition';
  readonly rule: DefinitionRule;

  /**
   * Names the broken rule.
   * @param rule The part of the definition at fault.
   * @param message What is wrong, naming paths.
   */
  constructor(rule: DefinitionRule, message: string) {
    super(message);
    this.rule = rule;
  }
}

const callable = z.custom<() => unknown>((value) => typeof value === 'function');

const strictObject = z.custom<z.ZodObject>(
  (value) => value instanceof z.ZodObject && value.def.catchall instanceof z.ZodNever,
  { error: 'use a strict zod object' },
);

const role = z.enum(['viewer', 'operator', 'admin']);

const label = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?';

const segment = '([a-z]+(-[a-z]+)*|:[a-z][a-zA-Z]*Id)';

const relative = z
  .string()
  .max(256)
  .regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/, 'use a relative path')
  .refine((path) => path.split('/').every((part) => part !== '..' && part !== '.'), {
    error: 'use a path without . or .. segments',
  });

/** Hostnames a definition declares: exact ones, or `*.` and a name for one label under it, never an IP address. */
const hostnames = z
  .array(
    z
      .string()
      .max(253)
      .regex(
        new RegExp(`^(\\*\\.)?${label}(\\.${label})+$`),
        'use an exact hostname, or *. and a name for one label under it',
      )
      .refine((host) => !/^\d+$/.test(host.split('.').at(-1) ?? ''), {
        error: 'use a hostname, not an IP address',
      }),
  )
  .max(32);

const declarations = {
  hosts: hostnames,
  links: hostnames,
  title: z
    .string()
    .trim()
    .min(1)
    .max(60)
    .transform((title) => [title]),
  tools: z
    .array(
      z.strictObject({
        name: z
          .string()
          .max(48)
          .regex(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/, 'use snake_case'),
        description: z.string().min(1).max(1024),
        reads: z.literal(true, { error: 'a tool only reads' }),
        input: strictObject,
        run: callable,
      }),
    )
    .max(64)
    .transform((tools) => tools.map((tool) => tool.name)),
  skills: z
    .array(z.strictObject({ name: skillName, path: relative }))
    .max(64)
    .transform((skills) => skills.map((skill) => skill.name)),
  screens: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'use a lowercase slug'),
        label: z.string().min(1).max(60),
        icon: z
          .string()
          .max(64)
          .regex(/^[A-Z][A-Za-z0-9]*Icon$/, 'use a Hugeicons name'),
        role,
      }),
    )
    .max(32)
    .transform((screens) => screens.map((screen) => screen.id)),
  routes: z
    .array(
      z.strictObject({
        method: z.enum(['GET', 'POST']),
        path: z
          .string()
          .max(200)
          .regex(new RegExp(`^(/${segment})+$`), 'use /noun or /:nameId segments'),
        role,
        input: strictObject,
        output: z.instanceof(z.ZodType),
        handle: callable,
      }),
    )
    .max(64)
    .transform((routes) =>
      routes.map((route) => `${route.method} ${route.path.replace(/:[^/]+/g, ':')}`),
    ),
} satisfies Record<DefinitionRule, z.ZodType<readonly string[]>>;

const rules = [
  'title',
  'hosts',
  'links',
  'tools',
  'skills',
  'screens',
  'routes',
] as const satisfies readonly DefinitionRule[];

/**
 * Checks the declared title, hosts, links, tools, skills, screens and routes of a definition.
 * @param definition The definition as written.
 * @returns Nothing; a broken rule throws `BrokenDefinition`.
 */
export function checkDefinition(definition: Partial<Record<DefinitionRule, unknown>>): void {
  for (const rule of rules) {
    const declared = definition[rule];
    if (declared === undefined) continue;
    const parsed = declarations[rule].safeParse(declared);
    if (!parsed.success) throw new BrokenDefinition(rule, `${rule}: ${reasonOf(parsed.error)}`);
    const repeated = parsed.data.find((name, index) => parsed.data.indexOf(name) !== index);
    if (repeated !== undefined)
      throw new BrokenDefinition(rule, `${rule}: ${repeated} is declared twice`);
  }
}

const ports = {
  authentication: callable,
  feeder: z.object({ poll: callable }),
  tracker: z.object({ write: callable, find: callable, keyPrefixes: callable }),
  forge: z.object({
    head: callable,
    branch: callable,
    commit: callable,
    pull: callable,
    findPull: callable,
    openDraft: callable,
    checks: callable,
    rerun: callable,
    ready: callable,
  }),
  notifier: z.object({ post: callable, find: callable }),
  channel: z.object({ listen: callable, reply: callable }),
  logs: z.object({ read: callable }),
  releases: z.object({ running: callable }),
  evidence: z.object({ collect: callable }),
  slotEnvironment: z.object({ acquire: callable }),
  secrets: z.object({ provider: z.string(), read: callable }),
  membership: z.object({ admit: callable }),
  schedule: z.object({ everyMinutes: z.int().min(1).max(1440), run: callable }),
} as const;

/**
 * Builds each capability a mount declares and checks it against its port; a missing capability is fine.
 * @param mount The mount.
 * @param context The context to build with; a capability that cannot be built is reported by the variable checks.
 * @returns One problem per capability that does not match its port.
 */
export function capabilityProblems(mount: ExtensionMount, context: MountContext): Problem[] {
  return (
    [
      'authentication',
      'feeder',
      'tracker',
      'forge',
      'notifier',
      'channel',
      'logs',
      'releases',
      'evidence',
      'slotEnvironment',
      'secrets',
      'membership',
      'schedule',
    ] as const
  ).flatMap((slot) => {
    const built = mount[slot]?.(context);
    if (built === undefined) return [];
    if (!built.ok) return built.error.code === 'error_capability_invalid' ? [built.error] : [];
    const checked = ports[slot].safeParse(built.value);
    return checked.success
      ? []
      : [
          problem(errors, 'error_capability_invalid', {
            mount: mount.mountId,
            slot,
            reason: reasonOf(checked.error),
          }),
        ];
  });
}
