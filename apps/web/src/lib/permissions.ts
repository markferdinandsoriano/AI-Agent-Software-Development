import { hasAtLeastRole, type MemberRole } from '@aico/shared';

export const canManage = (role: MemberRole) => hasAtLeastRole(role, 'ADMIN');
export const isOwner = (role: MemberRole) => role === 'OWNER';
