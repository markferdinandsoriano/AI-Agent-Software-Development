import { MEMBER_ROLES, type MemberRole } from '@aico/shared';

/** Mirrors the API's rules so the UI only offers changes the API will accept. The API remains the authority. */
export function assignableRoles(actorRole: MemberRole, targetRole: MemberRole): MemberRole[] {
  if (actorRole === 'OWNER') return [...MEMBER_ROLES];
  if (actorRole === 'ADMIN' && targetRole !== 'OWNER') return ['ADMIN', 'VIEWER'];
  return [];
}

export function invitableRoles(actorRole: MemberRole): MemberRole[] {
  if (actorRole === 'OWNER') return [...MEMBER_ROLES];
  if (actorRole === 'ADMIN') return ['ADMIN', 'VIEWER'];
  return [];
}

/** Revoking an OWNER invitation is owner-only (the API answers 403 to admins). */
export function canRevokeInvitation(actorRole: MemberRole, invitationRole: MemberRole): boolean {
  if (actorRole === 'OWNER') return true;
  return actorRole === 'ADMIN' && invitationRole !== 'OWNER';
}
