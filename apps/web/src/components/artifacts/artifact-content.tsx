import { parseAgentOutput } from '@aico/shared';
import { backlogSections } from './backlog-document';
import { codeChangeSections } from './code-change-document';
import { designSpecSections } from './design-spec-document';
import { type DocSectionSpec, DocumentSections, RawDocument } from './document';
import type { RefContext } from './ref-list';
import { requirementsSections, requirementsV1Sections } from './requirements-document';
import { technicalPlanSections } from './technical-plan-document';

function sectionsFor(schemaId: string, content: unknown, context: RefContext): DocSectionSpec[] | null {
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
      return codeChangeSections(parsed.data, parsed.delivery);
    default:
      return null;
  }
}

/**
 * An artifact's content per kind, parsed with the shared parser (C-1). Everything renders as React text; links exist
 * only where the app built them from validated ids. Content that doesn't parse is shown as JSON text.
 */
export function ArtifactContent({ schemaId, content, ...context }: { schemaId: string; content: unknown } & RefContext) {
  const sections = sectionsFor(schemaId, content, context);
  return sections ? <DocumentSections sections={sections} /> : <RawDocument content={content} />;
}
