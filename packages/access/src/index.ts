export { resolveMember, type ResolvedMember } from './request/member';
export { markSeen } from './request/seen';
export { resolveScope, withAccess, type AccessDependencies } from './request/handler';
export {
  authorize,
  localEmail,
  localScope,
  openScope,
  type Action,
  type Principal,
  type Scope,
} from './scope/authorize';
export { holdsAnyRole, rolesOf, type Roles, type Standing } from './scope/grants';
export { seedRoles, storedAccess, storedRoles, type StoredMember } from './scope/stored';
