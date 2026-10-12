import {
  Activity,
  Bug,
  FileText,
  FolderKanban,
  Gauge,
  GitBranch,
  LayoutDashboard,
  type LucideIcon,
  MessagesSquare,
  Network,
  Plug,
  Server,
  Settings,
  ShieldCheck,
  SquareKanban,
  Tag,
} from 'lucide-react';

export interface NavItem {
  href: string;
  slug: string;
  label: string;
  icon: LucideIcon;
  /** null = available now; otherwise the label of the phase that delivers it, e.g. '4' (rendered "Phase 4"). */
  availableInPhase: string | null;
  summary: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: '/', slug: '', label: 'Company Overview', icon: LayoutDashboard, availableInPhase: null, summary: 'Company status at a glance.' },
  { href: '/organization', slug: 'organization', label: 'Organization', icon: Network, availableInPhase: null, summary: 'Departments and AI agents.' },
  { href: '/projects', slug: 'projects', label: 'Projects', icon: FolderKanban, availableInPhase: null, summary: 'Submit project briefs and follow them through the AI organization.' },
  { href: '/tasks', slug: 'tasks', label: 'Task Board', icon: SquareKanban, availableInPhase: null, summary: 'Every task by status, across projects.' },
  {
    href: '/mcp',
    slug: 'mcp',
    label: 'MCP Servers',
    icon: Plug,
    availableInPhase: null,
    summary: 'External MCP servers this organization connects to: task boards to import from, and later tools for agents.',
  },
  { href: '/activity', slug: 'activity', label: 'Agent Activity', icon: Activity, availableInPhase: null, summary: 'Runs in progress and recent runs, with tokens, cost and each run’s events.' },
  { href: '/conversations', slug: 'conversations', label: 'Agent Conversations', icon: MessagesSquare, availableInPhase: null, summary: 'Every handoff between agents in a project, in order, with the documents each one carried.' },
  {
    href: '/repositories',
    slug: 'repositories',
    label: 'Repositories',
    icon: GitBranch,
    availableInPhase: null,
    summary: 'Each project’s code repository: pull requests, quality gates, reviews and merge state.',
  },
  {
    href: '/defects',
    slug: 'defects',
    label: 'Defects',
    icon: Bug,
    availableInPhase: null,
    summary: 'Problems found by security and QA reviews, the dependency audit and the secret scan, with what was fixed and what was accepted.',
  },
  {
    href: '/releases',
    slug: 'releases',
    label: 'Releases',
    icon: Tag,
    availableInPhase: null,
    summary: 'Versions cut from each project’s target branch: their checks, staging verification, production approval, deployments and downloadable report.',
  },
  {
    href: '/environments',
    slug: 'environments',
    label: 'Environments',
    icon: Server,
    availableInPhase: null,
    summary: 'Each project’s staging and production on this computer: what runs where, health, history, and deploy, roll back, stop and start.',
  },
  {
    href: '/artifacts',
    slug: 'artifacts',
    label: 'Artifacts',
    icon: FileText,
    availableInPhase: null,
    summary:
      'Documents written by agents: requirements, backlogs, technical plans, test plans, design specs and code-change summaries, with versions and Markdown downloads.',
  },
  {
    href: '/approvals',
    slug: 'approvals',
    label: 'Approvals',
    icon: ShieldCheck,
    availableInPhase: null,
    summary: 'Project plans, technical plans, quality-gate decisions and production releases, waiting for an owner or admin.',
  },
  {
    href: '/usage',
    slug: 'usage',
    label: 'Usage',
    icon: Gauge,
    availableInPhase: null,
    summary: 'How much of each AI subscription your agents have used, and usage by model, agent and project.',
  },
  {
    href: '/settings',
    slug: 'settings',
    label: 'Settings',
    icon: Settings,
    availableInPhase: null,
    summary: 'Members, invitations, plan approval, quality, release, scheduling and the audit log.',
  },
];

export const UPCOMING_SECTIONS: readonly NavItem[] = NAV_ITEMS.filter((item) => item.availableInPhase !== null);

export function findUpcomingSection(slug: string): NavItem | undefined {
  return UPCOMING_SECTIONS.find((item) => item.slug === slug);
}

/**
 * Routes that belong to another section's nav item: a pull request page sits under Repositories (Phase 4 ux §2), and
 * the retired /budget (a 308 to /usage) under Usage, so the redirect never shows a nav item with no current page
 * (Phase 7 ux §2.1).
 */
const SECTION_ALIASES: Readonly<Record<string, string>> = { '/pull-requests': '/repositories', '/budget': '/usage' };

const within = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

export function isActivePath(pathname: string, href: string): boolean {
  if (href === '/') return pathname === '/';
  if (within(pathname, href)) return true;
  return Object.entries(SECTION_ALIASES).some(([alias, target]) => target === href && within(pathname, alias));
}
