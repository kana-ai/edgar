export { invitedIdentity, resolveMember } from './request/member';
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
export { rolesOf, type Roles, type Standing } from './scope/grants';
