import type { UiUxDesignSpecOutput } from '@aico/shared';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow, TableRowHeader } from '@aico/ui';
import { AnchorLink } from './anchor';
import { ANCHOR_TARGET, type DocSectionSpec, listSection, MUTED_LABEL, NoneListed, PROSE, TextList } from './document';
import { type RefContext, RefList } from './ref-list';

type Spec = UiUxDesignSpecOutput;

const SCREEN_ID = /^SC-\d+$/;
const screenAnchor = (id: string, index: number) => (SCREEN_ID.test(id) ? id : `screen-${index}`);
const componentAnchor = (index: number) => `component-${index}`;

function Screens({ screens, components, context }: { screens: Spec['screens']; components: Spec['components']; context: RefContext }) {
  const componentIndex = new Map(components.map((component, index) => [component.name, index]));
  return (
    <ol className="grid gap-4">
      {screens.map((screen, index) => {
        const anchor = screenAnchor(screen.id, index);
        return (
          <li key={anchor}>
            <article id={anchor} tabIndex={-1} aria-labelledby={`${anchor}-heading`} className={`grid gap-2 rounded-lg border border-border p-4 ${ANCHOR_TARGET}`}>
              <h3 id={`${anchor}-heading`} className="text-base font-semibold [overflow-wrap:anywhere]">
                <code className="font-mono text-sm">{screen.id}</code> · {screen.name}
              </h3>
              <dl className="grid gap-2 text-sm">
                <div className="grid gap-0.5">
                  <dt className={MUTED_LABEL}>Purpose</dt>
                  <dd className={PROSE}>{screen.purpose}</dd>
                </div>
                <div className="grid gap-0.5">
                  <dt className={MUTED_LABEL}>Layout</dt>
                  <dd className={PROSE}>{screen.layout}</dd>
                </div>
                <div className="grid gap-0.5">
                  <dt className={MUTED_LABEL}>Components</dt>
                  <dd>
                    {screen.components.length === 0 ? (
                      <NoneListed />
                    ) : (
                      <ul className="flex flex-wrap gap-x-3 gap-y-0.5">
                        {screen.components.map((name, i) => {
                          const target = componentIndex.get(name);
                          return (
                            <li key={i} className="[overflow-wrap:anywhere]">
                              {target === undefined ? (
                                name
                              ) : (
                                <AnchorLink targetId={componentAnchor(target)} className="inline-block py-0.5 underline underline-offset-4">
                                  {name}
                                </AnchorLink>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </dd>
                </div>
                <div className="grid gap-0.5">
                  <dt className={MUTED_LABEL}>States</dt>
                  <dd>{screen.states.length === 0 ? <NoneListed /> : <TextList items={screen.states} />}</dd>
                </div>
              </dl>
              <RefList label="Stories:" ids={screen.storyIds} context={context} />
            </article>
          </li>
        );
      })}
    </ol>
  );
}

function Components({ components }: { components: Spec['components'] }) {
  if (components.length === 0) return <NoneListed />;
  return (
    <Table containerLabel="Components">
      <TableHeader>
        <TableRow>
          <TableHead>Component</TableHead>
          <TableHead>Purpose</TableHead>
          <TableHead className="hidden sm:table-cell">Variants</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {components.map((component, index) => {
          const variants = component.variants.length > 0 ? component.variants.join(', ') : '—';
          return (
            <TableRow key={index}>
              <TableRowHeader id={componentAnchor(index)} tabIndex={-1} className={`align-top [overflow-wrap:anywhere] ${ANCHOR_TARGET}`}>
                <span className="grid gap-0.5">
                  <span className="font-medium">{component.name}</span>
                  <span className="text-xs text-muted-foreground sm:hidden">Variants: {variants}</span>
                </span>
              </TableRowHeader>
              <TableCell className={`min-w-40 align-top ${PROSE}`}>{component.purpose}</TableCell>
              <TableCell className="hidden align-top [overflow-wrap:anywhere] sm:table-cell">{variants}</TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** The UI/UX agent's design spec (Phase 4 ux §11.2). Nothing is collapsed, so screen and component anchors always land. */
export function designSpecSections(data: Spec, context: RefContext): DocSectionSpec[] {
  return [
    { id: 'summary', title: 'Summary', content: <p className={PROSE}>{data.summary}</p> },
    listSection('principles', 'Principles', data.principles),
    { id: 'screens', title: 'Screens', count: data.screens.length, content: data.screens.length === 0 ? <NoneListed /> : <Screens screens={data.screens} components={data.components} context={context} /> },
    { id: 'components', title: 'Components', count: data.components.length, content: <Components components={data.components} /> },
    listSection('accessibility', 'Accessibility', data.accessibility),
    listSection('open-questions', 'Open questions', data.openQuestions),
  ];
}

