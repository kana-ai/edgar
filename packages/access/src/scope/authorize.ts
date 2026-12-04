import type { ProjectName, Role } from '@edgar/configuration';
import { err, ok, problem, type MemberId, type Problem, type Result } from '@edgar/core';
import { errors } from '../error';
import { holdsAnyRole, type Roles, type Standing } from './grants';

/** What a member may ask Edgar to do. */
export type Action =
  | 'read'
  | 'run.retry'
  | 'run.return'
  | 'run.cancel'
  | 'run.delete'
  | 'run.replay'
  | 'question.answer'
  | 'approval.decide'
  | 'memory.capture'
  | 'memory.accept'
  | 'settings.write';

/** The least role each action needs. */
export const leastRole = {
  read: 'viewer',
  'run.retry': 'operator',
  'run.return': 'operator',
  'run.cancel': 'operator',
  'run.delete': 'admin',
  'run.replay': 'admin',
  'question.answer': 'operator',
  'approval.decide': 'operator',
  'memory.capture': 'operator',
  'memory.accept': 'operator',
  'settings.write': 'admin',
} as const satisfies Record<Action, Role>;

const rank = { none: 0, viewer: 1, operator: 2, admin: 3 } as const satisfies Record<
  Standing,
  number
>;

/** Who a scope speaks for: a signed-in member, or the shell on Edgar's own machine through the local socket. */
export type Principal =
  | { readonly kind: 'member'; readonly member: MemberId; readonly email: string }
  | { readonly kind: 'local' };

/** The address shown for the local principal; `.invalid` is reserved, so it can never be a real member. */
export const localEmail = 'local@edgar.invalid';

/** Actions only a signed-in person may take: agents run on the same machine as the local socket, and a tool may hold a person's access token. */
const humanOnly: ReadonlySet<Action> = new Set([
  'question.answer',
  'approval.decide',
  'memory.accept',
]);

/** A signed-in member or the local principal, and their roles; only access creates one, and every query and action takes it. */
export class Scope {
  readonly #roles: Roles;
  readonly principal: Principal;
  /** True when a personal access token signed the member in, so no decision is taken in their name. */
  readonly viaToken: boolean;

  /**
   * Holds a principal and their roles.
   * @param principal Who the scope speaks for.
   * @param roles The roles from `[access]`, or Admin for the local principal.
   * @param viaToken Whether a personal access token signed the member in.
   */
  constructor(principal: Principal, roles: Roles, viaToken = false) {
    this.principal = principal;
    this.#roles = roles;
    this.viaToken = viaToken;
  }

  /**
   * The email shown for the principal.
   * @returns The member's verified email, or `localEmail`.
   */
  get email(): string {
    return this.principal.kind === 'member' ? this.principal.email : localEmail;
  }

  /**
   * A stable key per principal, for limits and logs.
   * @returns The member id, or `local`.
   */
  get key(): string {
    return this.principal.kind === 'member' ? this.principal.member : 'local';
  }

  /**
   * Reads the member's role in one project, or in the workspace.
   * @param project The project name, or undefined for the workspace.
   * @returns The project grant when there is one, else the workspace role.
   */
  roleIn(project: ProjectName | undefined): Standing {
    const granted = project === undefined ? undefined : this.#roles.projects.get(project);
    return granted ?? this.#roles.workspace;
  }

  /**
   * Tells whether the member holds a role anywhere.
   * @returns False when they have no workspace role and no project grant.
   */
  hasAnyRole(): boolean {
    return holdsAnyRole(this.#roles);
  }

  /**
   * Tells whether the member holds at least a role anywhere: in the workspace or in one project.
   * @param least The role.
   * @returns True when the workspace role or a project grant reaches it.
   */
  holdsAtLeast(least: Role): boolean {
    const held = [this.#roles.workspace, ...this.#roles.projects.values()];
    return held.some((role) => rank[role] >= rank[least]);
  }
}

/**
 * Opens the scope of a signed-in member; someone with no role anywhere is refused.
 * @param member The member's id.
 * @param email The verified email.
 * @param roles The roles from `[access]`.
 * @param viaToken Whether a personal access token signed them in.
 * @returns The scope, or `error_access_no_role`.
 */
export function openScope(
  member: MemberId,
  email: string,
  roles: Roles,
  viaToken = false,
): Result<Scope, Problem> {
  const scope = new Scope({ kind: 'member', member, email }, roles, viaToken);
  return scope.hasAnyRole() ? ok(scope) : err(problem(errors, 'error_access_no_role', { email }));
}

/**
 * Opens the scope of the local principal: whoever can reach the local socket, which only Edgar's own system user can.
 * @returns The scope, Admin in the workspace.
 */
export function localScope(): Scope {
  return new Scope({ kind: 'local' }, { workspace: 'admin', projects: new Map() });
}

/**
 * Checks an action against the member's role; settings are always checked against the workspace role.
 * @param scope The member's scope.
 * @param action The action.
 * @param project The project it touches, or undefined for the whole workspace.
 * @returns The same scope, `error_access_denied` naming the role it needs, `error_access_local_decision` when the local principal tries to answer or approve, or `error_access_token_decision` when a token sign-in does.
 */
export function authorize(
  scope: Scope,
  action: Action,
  project: ProjectName | undefined,
): Result<Scope, Problem> {
  if (scope.principal.kind === 'local' && humanOnly.has(action)) {
    return err(problem(errors, 'error_access_local_decision', { action }));
  }
  if (scope.viaToken && humanOnly.has(action)) {
    return err(problem(errors, 'error_access_token_decision', { action }));
  }
  const place = action === 'settings.write' ? undefined : project;
  const role = scope.roleIn(place);
  const least = leastRole[action];
  if (rank[role] >= rank[least]) return ok(scope);
  return err(
    problem(errors, 'error_access_denied', {
      role,
      place: place === undefined ? 'the workspace' : `project ${place}`,
      action,
      least,
    }),
  );
}
