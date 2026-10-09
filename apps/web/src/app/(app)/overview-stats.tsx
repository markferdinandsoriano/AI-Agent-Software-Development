import type { MemberRole, Overview } from '@aico/shared';
import { StatCard } from '@/components/states/stat-card';
import { canManage } from '@/lib/permissions';

export function OverviewStats({ counts, memberRole }: { counts: Overview['counts']; memberRole: MemberRole }) {
  const manager = canManage(memberRole);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <StatCard label="Departments" value={counts.departments} link={{ href: '/organization', label: 'View organization' }} />
      <StatCard
        label="Agents"
        value={counts.agents}
        detail={`${counts.enabledAgents} enabled`}
        link={{ href: '/organization', label: 'View agents' }}
      />
      <StatCard
        label="Members"
        value={counts.members}
        link={{ href: '/settings/members', label: manager ? 'Manage members' : 'View members' }}
      />
      <StatCard
        label="Pending invitations"
        value={counts.pendingInvitations}
        link={manager ? { href: '/settings/invitations', label: 'Manage invitations' } : undefined}
      />
    </div>
  );
}
