import { hasAtLeastRole, type MemberRole } from '@aico/shared';

/** The caller's role in the active organization, or undefined when signed out or without one. */
export function getActiveRole(me: { ok: true; data: { activeOrganization: { role: MemberRole } | null } } | { ok: false }): MemberRole | undefined {
  return me.ok ? (me.data.activeOrganization?.role ?? undefined) : undefined;
}

export const canManage = (role: MemberRole) => hasAtLeastRole(role, 'ADMIN');
export const isOwner = (role: MemberRole) => role === 'OWNER';
