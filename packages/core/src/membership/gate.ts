import type { VerifiedIdentity } from '../extension/types';
import type { Problem } from '../result/problem';
import type { Result } from '../result/value';

/** Why an identity is about to become a member: a first sign-in with no invitation, or a first sign-in that claims the invitation sent to its email. */
export type MembershipIntent = 'join' | 'accept_invitation';

/** Decides whether a verified identity may become a member of the workspace; it never gives a role, which comes only from `edgar.toml` and the database. */
export interface MembershipGate {
  /** Admits the identity, or refuses it; a gate that cannot decide, such as one whose provider does not answer, refuses, so a member is never let in by an outage. */
  readonly admit: (
    identity: VerifiedIdentity,
    intent: MembershipIntent,
  ) => Promise<Result<undefined, Problem>>;
}
