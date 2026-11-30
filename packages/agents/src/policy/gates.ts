/** The four gates that always belong to a person, whatever the policies say. */
export const humanGates = [
  'merge_default_branch',
  'production_deploy',
  'secrets_or_access',
  'destructive_op',
] as const;

/** A gate only a person can clear. */
export type HumanGate = (typeof humanGates)[number];

/** A gate a policy can put in front of an action. */
export type PolicyGate =
  | HumanGate
  | 'open_pr'
  | 'push_branch'
  | 'create_agent'
  | 'project_memory_write';

/** A project's `[approvals]`: the gates it adds; it has no field that removes one, so configuration only adds gates. */
export interface Approvals {
  readonly add: readonly PolicyGate[];
}

/**
 * Lists the gates in force: the human gates, plus every gate a project's `[approvals]` adds.
 * @param approvals The project's `[approvals]`.
 * @returns The gates.
 */
export function gatesFor(approvals: Approvals): ReadonlySet<PolicyGate> {
  return new Set<PolicyGate>([...humanGates, ...approvals.add]);
}
