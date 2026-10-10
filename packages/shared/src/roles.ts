export const MEMBER_ROLES = ['OWNER', 'ADMIN', 'VIEWER'] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

export const MEMBER_ROLE_LABELS: Record<MemberRole, string> = {
  OWNER: 'Owner',
  ADMIN: 'Admin',
  VIEWER: 'Viewer',
};

const ROLE_RANK: Record<MemberRole, number> = { VIEWER: 0, ADMIN: 1, OWNER: 2 };

export function hasAtLeastRole(actual: MemberRole, required: MemberRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}
