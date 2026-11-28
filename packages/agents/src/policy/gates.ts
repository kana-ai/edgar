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

/** An approval policy; it has no remove field, so it can only add gates. */
export interface ApprovalPolicy {
  readonly name: string;
  readonly add: readonly PolicyGate[];
}

/**
 * Lists the gates in force: the human gates, plus every gate a policy adds.
 * @param policies The approval policies.
 * @returns The gates.
 */
export function gatesFor(policies: readonly ApprovalPolicy[]): ReadonlySet<PolicyGate> {
  return new Set<PolicyGate>([...humanGates, ...policies.flatMap((policy) => policy.add)]);
}
