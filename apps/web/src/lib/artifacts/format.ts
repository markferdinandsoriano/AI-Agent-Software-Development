import {
  type AgentRole,
  type ArtifactKind,
  blockedReasonForRole,
  type Estimate,
  type RequirementPriority,
  STABLE_ID_PATTERNS,
  type TaskBlockedReason,
} from '@aico/shared';

/** One word per kind, used in badges, headings, link text and announcements (ux spec §0.4). Kinds are not colour-coded. */
const KIND_LABELS: Record<ArtifactKind, string> = {
  requirements: 'Requirements',
  backlog: 'Backlog',
  technical_plan: 'Technical plan',
  design_spec: 'Design spec',
  code_change: 'Code change',
};

export function kindLabel(kind: string): string {
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind as ArtifactKind] : kind;
}

/** The kind word inside a sentence ("New technical plan: …"). Unknown kinds stay as their raw value. */
export function kindLower(kind: string): string {
  return Object.hasOwn(KIND_LABELS, kind) ? KIND_LABELS[kind as ArtifactKind].toLowerCase() : kind;
}

/** "Requirements, version 1": the link text for an artifact reference. */
export function artifactRefLabel(ref: { kind: string; version: number }): string {
  return `${kindLabel(ref.kind)}, version ${ref.version}`;
}

export const PRIORITY_LABELS: Record<RequirementPriority, string> = { must: 'Must', should: 'Should', could: 'Could', wont: 'Won’t' };

export function estimateLabel(estimate: Estimate): string {
  return `Estimate: ${estimate.toUpperCase()}`;
}

/**
 * The phase a task blocked "until Phase 4/5" waits for; null for every other reason (including legacy Phase 3). `4`
 * only appears on legacy rows written before engineering roles ran (A-3): callers word it as a legacy record.
 */
export function phaseForReason(reason: TaskBlockedReason | null): 4 | 5 | null {
  if (reason === 'role_not_runnable_until_phase_4') return 4;
  if (reason === 'role_not_runnable_until_phase_5') return 5;
  return null;
}

/** The phase a later-phase role runs in (security, QA: 5); null for roles that run now (UI/UX, frontend and backend since Phase 4). */
export function phaseForRole(role: AgentRole): 4 | 5 | null {
  return phaseForReason(blockedReasonForRole(role));
}

/** "A", "A and B", "A, B and C". */
export function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Which artifact kind holds a stable id, or null when the id doesn't match a stable-id pattern. */
function kindHolding(id: string): ArtifactKind | null {
  if (STABLE_ID_PATTERNS.requirementRef.test(id)) return 'requirements';
  if (STABLE_ID_PATTERNS.story.test(id) || STABLE_ID_PATTERNS.epic.test(id)) return 'backlog';
  return null;
}

/**
 * The link for a cross-reference (ux spec §4.3), built by the app from an artifact UUID the API returned and an id
 * that matched its stable-id pattern; never from agent text. `#{id}` when this artifact holds it, null when the
 * holding artifact is unknown (the id then renders as plain text).
 */
export function referenceHref(
  id: string,
  context: { selfKind: string; inputs: readonly { id: string; kind: string; version: number }[] },
): string | null {
  const kind = kindHolding(id);
  if (!kind) return null;
  if (context.selfKind === kind) return `#${id}`;
  const holder = context.inputs.filter((input) => input.kind === kind).sort((a, b) => b.version - a.version)[0];
  return holder ? `/artifacts/${holder.id}#${id}` : null;
}

/** "{e} epics and {s} stories: {m} must, {sh} should, {c} could, {w} won’t." (a count, computed by the app). */
export function backlogCountSentence(backlog: { epics: readonly { stories: readonly { priority: RequirementPriority }[] }[] }): string {
  const stories = backlog.epics.flatMap((epic) => epic.stories);
  const count = (priority: RequirementPriority) => stories.filter((story) => story.priority === priority).length;
  return `${plural(backlog.epics.length, 'epic', 'epics')} and ${plural(stories.length, 'story', 'stories')}: ${count('must')} must, ${count('should')} should, ${count('could')} could, ${count('wont')} won’t.`;
}

const LEGACY_PHASE_4: TaskBlockedReason = 'role_not_runnable_until_phase_4';

/** Engineering tasks that run in this phase, wait for Phase 5, or are legacy rows recorded before their role ran. */
function phaseCounts(tasks: readonly { role: AgentRole; blockedReason?: TaskBlockedReason | null }[]) {
  let now = 0;
  let phase5 = 0;
  let legacy = 0;
  for (const task of tasks) {
    if (task.blockedReason === LEGACY_PHASE_4) legacy += 1;
    else if (phaseForRole(task.role) === 5) phase5 += 1;
    else now += 1;
  }
  return { now, phase5, legacy };
}

const runVerb = (n: number) => (n === 1 ? 'runs' : 'run');

/** The technical plan's "Engineering tasks" intro; zero parts are left out. */
export function engineeringTasksIntro(tasks: readonly { role: AgentRole }[]): string {
  const head = plural(tasks.length, 'engineering task', 'engineering tasks');
  const { now, phase5 } = phaseCounts(tasks);
  const parts: string[] = [];
  if (now > 0) parts.push(`${now} for UI/UX, Frontend and Backend ${runVerb(now)} in this phase`);
  if (phase5 > 0) parts.push(`${phase5} for Security and QA ${runVerb(phase5)} in Phase 5`);
  return parts.length === 0 ? `${head}.` : `${head}: ${parts.join(', and ')}.`;
}

/** The line above the engineering tasks on the project page (Phase 4 ux spec §7.2); zero parts are left out. */
export function projectEngineeringIntro(tasks: readonly { role: AgentRole; blockedReason?: TaskBlockedReason | null }[]): string {
  const head = `${plural(tasks.length, 'engineering task', 'engineering tasks')} proposed in the technical plan`;
  const { now, phase5, legacy } = phaseCounts(tasks);
  const parts: string[] = [];
  if (now > 0) parts.push(`${now} ${runVerb(now)} in this phase`);
  if (legacy > 0) parts.push(`${legacy} recorded before their roles could run`);
  if (phase5 > 0) parts.push(parts.length === 0 ? `${phase5} ${runVerb(phase5)} in Phase 5` : `${phase5} in Phase 5`);
  return parts.length === 0 ? `${head}.` : `${head}: ${joinWords(parts)}.`;
}

/** A filter result for a paged list: "N artifacts." or, when a next page exists, "25 artifacts shown, more on the next page." */
export function pageCountSentence(count: number, more: boolean, one: string, many: string): string {
  return more ? `${plural(count, one, many)} shown, more on the next page.` : `${plural(count, one, many)}.`;
}
