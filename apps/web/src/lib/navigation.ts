import {
  Activity,
  FileText,
  FolderKanban,
  GitBranch,
  LayoutDashboard,
  type LucideIcon,
  MessagesSquare,
  Network,
  Settings,
  ShieldCheck,
  SquareKanban,
  Wallet,
} from 'lucide-react';

export interface NavItem {
  href: string;
  slug: string;
  label: string;
  icon: LucideIcon;
  /** null = available now; otherwise the label of the phase that delivers it, e.g. '2B' (rendered "Phase 2B"). */
  availableInPhase: string | null;
  summary: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', slug: '', label: 'Company Overview', icon: LayoutDashboard, availableInPhase: null, summary: 'Company status at a glance.' },
  { href: '/organization', slug: 'organization', label: 'Organization', icon: Network, availableInPhase: null, summary: 'Departments and AI agents.' },
  { href: '/projects', slug: 'projects', label: 'Projects', icon: FolderKanban, availableInPhase: null, summary: 'Submit project briefs and follow them through the AI organization.' },
  { href: '/tasks', slug: 'tasks', label: 'Task Board', icon: SquareKanban, availableInPhase: '2B', summary: 'Tasks created and delegated by agents, with their dependencies and status.' },
  { href: '/activity', slug: 'activity', label: 'Agent Activity', icon: Activity, availableInPhase: '2B', summary: 'Live execution: current task, tool calls, tokens, cost, logs and retries.' },
  { href: '/conversations', slug: 'conversations', label: 'Agent Conversations', icon: MessagesSquare, availableInPhase: '2B', summary: 'Agent, department, project and task channels with structured handoffs.' },
  { href: '/repositories', slug: 'repositories', label: 'Repositories', icon: GitBranch, availableInPhase: '4', summary: 'Connected GitHub repositories, branches and pull requests.' },
  { href: '/artifacts', slug: 'artifacts', label: 'Artifacts', icon: FileText, availableInPhase: '3', summary: 'Requirements, backlogs, designs and technical plans produced by agents.' },
  { href: '/approvals', slug: 'approvals', label: 'Approvals', icon: ShieldCheck, availableInPhase: '2B', summary: 'High-risk operations waiting for your decision.' },
  { href: '/budget', slug: 'budget', label: 'Budget and Usage', icon: Wallet, availableInPhase: '2B', summary: 'AI spend by project, department, agent and model, with enforced limits.' },
  { href: '/settings', slug: 'settings', label: 'Settings', icon: Settings, availableInPhase: null, summary: 'Members, invitations and audit log.' },
];

export const UPCOMING_SECTIONS: readonly NavItem[] = NAV_ITEMS.filter((item) => item.availableInPhase !== null);

export function findUpcomingSection(slug: string): NavItem | undefined {
  return UPCOMING_SECTIONS.find((item) => item.slug === slug);
}

export function isActivePath(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  return pathname === href || pathname.startsWith(`${href}/`);
}
