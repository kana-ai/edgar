import { protectedPaths } from '@edgar/core';
import { commandName, shellTools } from './wrappers';

/** What a rule does with a call that matches it. */
export type Effect = 'allow' | 'ask' | 'deny';

/** Path globs relative to a root, such as a project's never_edit paths in its slot. */
export interface PathGlobs {
  readonly root: string;
  readonly globs: readonly string[];
}

/** One permission rule: an effect on a tool, optionally narrowed by its leading arguments or, for a deny or an ask, by the paths its other words name, and why it exists, which a refused agent is told. */
export interface Rule {
  readonly effect: Effect;
  readonly tool: string;
  readonly args?: readonly string[];
  readonly paths?: PathGlobs;
  readonly reason?: string;
}

/** A session's permission rules; deny beats ask beats allow, and a call no allow covers is denied. */
export interface PermissionPolicy {
  readonly version: number;
  readonly rules: readonly Rule[];
}

/** A tool call as the guard reads it: the tool and its words, a shell command already lexed. */
export interface ParsedCall {
  readonly tool: string;
  readonly args: readonly string[];
}

const strictness = { allow: 0, ask: 1, deny: 2 } as const satisfies Record<Effect, number>;

/**
 * Tells whether a rule covers a call: an allow needs its words as the call's leading words, an ask or deny needs its first word first and the rest anywhere, and one with paths also a later word naming a path its globs match.
 * @param rule The rule.
 * @param call The call.
 * @returns Whether the rule matches.
 */
function matches(rule: Rule, call: ParsedCall): boolean {
  if (rule.tool !== call.tool) return false;
  const words = rule.args ?? [];
  if (rule.effect === 'allow') return words.every((word, index) => call.args[index] === word);
  const [first, ...rest] = words;
  if (first !== undefined && call.args[0] !== first && !namedBy(rule, call, first)) return false;
  if (!rest.every((word) => call.args.includes(word))) return false;
  const { paths } = rule;
  if (paths === undefined) return true;
  return protectedPaths(paths.root, paths.globs, call.args.slice(words.length)).length > 0;
}

/**
 * Tells whether a shell call names a rule's command by a path, such as `/usr/bin/curl` for `curl`; only an ask or deny reads it so, as an allow by path could run any file of that name.
 * @param rule The rule.
 * @param call The call.
 * @param first The rule's first word.
 * @returns Whether the call's command, by its last path part, is that word.
 */
function namedBy(rule: Rule, call: ParsedCall, first: string): boolean {
  return shellTools.has(rule.tool) && !first.includes('/') && commandName(call.args[0]) === first;
}

/**
 * Picks the stricter of two effects.
 * @param left One effect.
 * @param right The other.
 * @returns The one that refuses more.
 */
export function stricter(left: Effect, right: Effect): Effect {
  return strictness[left] >= strictness[right] ? left : right;
}

/**
 * Decides a call: deny beats ask beats allow, and a call no allow covers is denied, so an unknown tool is refused and an ask only narrows an allow.
 * @param policy The session's rules.
 * @param call The call.
 * @returns The effect.
 */
export function decide(policy: PermissionPolicy, call: ParsedCall): Effect {
  const effects = policy.rules.filter((rule) => matches(rule, call)).map((rule) => rule.effect);
  if (!effects.includes('allow')) return 'deny';
  return effects.reduce(stricter);
}

/**
 * Finds the first deny rule that covers a call, so a refusal can name it.
 * @param policy The session's rules.
 * @param call The call.
 * @returns The deny rule, or undefined when none covers the call.
 */
export function denyingRule(policy: PermissionPolicy, call: ParsedCall): Rule | undefined {
  return policy.rules.find((rule) => rule.effect === 'deny' && matches(rule, call));
}

/**
 * Derives a child's rules: every deny and ask of the parent, the denies and asks it adds, and only the delegated allows the parent itself covers.
 * @param parent The delegating session's rules.
 * @param delegated The rules the parent passes on.
 * @returns The child's rules, never looser than the parent's.
 */
export function deriveChild(
  parent: PermissionPolicy,
  delegated: readonly Rule[],
): PermissionPolicy {
  const kept = parent.rules.filter((rule) => rule.effect !== 'allow');
  const passed = delegated.filter(
    (rule) =>
      rule.effect !== 'allow' ||
      decide(parent, { tool: rule.tool, args: rule.args ?? [] }) !== 'deny',
  );
  return { version: parent.version, rules: [...kept, ...passed] };
}
