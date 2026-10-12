import { parseAgentOutput } from '@aico/shared';
import { backlogSections } from './backlog-document';
import { codeChangeSections } from './code-change-document';
import { designSpecSections } from './design-spec-document';
import { type DocSectionSpec, DocumentSections, RawDocument } from './document';
import type { RefContext } from './ref-list';
import { requirementsSections, requirementsV1Sections } from './requirements-document';
import { technicalPlanSections } from './technical-plan-document';
import { type PlanTaskRef, testPlanSections } from './test-plan-document';

export interface ContentExtras {
  /** `test_plan`: the technical plan's engineering tasks, in order (group titles). */
  planTasks?: readonly PlanTaskRef[];
  /** `code_change`: the merged pull request (review links of the quality record). */
  pullRequestId?: string | null;
}

function sectionsFor(schemaId: string, content: unknown, context: RefContext, extras: ContentExtras): DocSectionSpec[] | null {
  const parsed = parseAgentOutput(schemaId, content);
  if (!parsed) return null;
  switch (parsed.schemaId) {
    case 'business_analyst.requirements':
      return parsed.version === 2 ? requirementsSections(parsed.data) : requirementsV1Sections(parsed.data);
    case 'product_manager.backlog':
      return backlogSections(parsed.data, context);
    case 'engineering_lead.technical_plan':
      return technicalPlanSections(parsed.data, context);
    case 'ui_ux.design_spec':
      return designSpecSections(parsed.data, context);
    case 'engineer.code_change':
      return codeChangeSections(parsed.data, parsed.delivery, { noChange: parsed.noChange ?? null, quality: parsed.quality ?? null, pullRequestId: extras.pullRequestId ?? null });
    case 'qa.test_plan':
      return testPlanSections(parsed.data, context, extras.planTasks ?? []);
    default:
      return null;
  }
}

/**
 * An artifact's content per kind, parsed with the shared parser (C-1). Everything renders as React text; links exist
 * only where the app built them from validated ids. Content that doesn't parse is shown as JSON text.
 */
export function ArtifactContent({
  schemaId,
  content,
  planTasks,
  pullRequestId,
  ...context
}: { schemaId: string; content: unknown } & RefContext & ContentExtras) {
  const sections = sectionsFor(schemaId, content, context, { ...(planTasks ? { planTasks } : {}), pullRequestId: pullRequestId ?? null });
  return sections ? <DocumentSections sections={sections} /> : <RawDocument content={content} />;
}
