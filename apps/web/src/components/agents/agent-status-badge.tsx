import { Badge } from '@aico/ui';
import { agentStatusBadge } from '@/lib/agent-status';

export function AgentStatusBadge(props: { enabled: boolean; archived: boolean; suspended: boolean }) {
  const { label, variant } = agentStatusBadge(props);
  return <Badge variant={variant}>{label}</Badge>;
}
