'use client';

import { ChevronRight } from 'lucide-react';
import { type KeyboardEvent, useId, useMemo, useRef, useState } from 'react';
import { Badge, cn } from '@aico/ui';
import type { DepartmentNode } from '@/lib/org-tree';

interface VisibleItem {
  id: string;
  parentId: string | null;
  hasChildren: boolean;
}

function allIds(nodes: DepartmentNode[]): string[] {
  return nodes.flatMap((node) => [node.department.id, ...allIds(node.children)]);
}

function visibleItems(nodes: DepartmentNode[], expanded: ReadonlySet<string>, parentId: string | null = null): VisibleItem[] {
  return nodes.flatMap((node) => {
    const item = { id: node.department.id, parentId, hasChildren: node.children.length > 0 };
    return expanded.has(node.department.id) ? [item, ...visibleItems(node.children, expanded, node.department.id)] : [item];
  });
}

const agentsLabel = (count: number) => `${count} ${count === 1 ? 'agent' : 'agents'}`;

interface OrgChartProps {
  nodes: DepartmentNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

/** WAI-ARIA tree: one tab stop (roving tabindex), arrow/Home/End navigation, Enter/Space select. Items hold no interactive children. */
export function OrgChart({ nodes, selectedId, onSelect }: OrgChartProps) {
  const idPrefix = useId();
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(allIds(nodes)));
  const [focusedId, setFocusedId] = useState<string | null>(selectedId);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const items = useMemo(() => visibleItems(nodes, expanded), [nodes, expanded]);
  const tabbableId = items.some((i) => i.id === focusedId) ? focusedId : (items[0]?.id ?? null);

  function moveFocus(id: string | undefined) {
    if (!id) return;
    setFocusedId(id);
    itemRefs.current.get(id)?.focus();
  }

  function setOpen(id: string, open: boolean) {
    setExpanded((current) => {
      const next = new Set(current);
      if (open) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLLIElement>, item: VisibleItem) {
    if (event.target !== event.currentTarget) return;
    const index = items.findIndex((i) => i.id === item.id);
    const isOpen = expanded.has(item.id);
    const handlers: Record<string, () => void> = {
      ArrowDown: () => moveFocus(items[index + 1]?.id),
      ArrowUp: () => moveFocus(items[index - 1]?.id),
      Home: () => moveFocus(items[0]?.id),
      End: () => moveFocus(items.at(-1)?.id),
      ArrowRight: () => {
        if (!item.hasChildren) return;
        if (isOpen) moveFocus(items[index + 1]?.id);
        else setOpen(item.id, true);
      },
      ArrowLeft: () => {
        if (item.hasChildren && isOpen) setOpen(item.id, false);
        else moveFocus(item.parentId ?? undefined);
      },
      Enter: () => onSelect(item.id),
      ' ': () => onSelect(item.id),
    };
    const handler = handlers[event.key];
    if (!handler) return;
    event.preventDefault();
    handler();
  }

  function renderNodes(level: DepartmentNode[], parentId: string | null) {
    return level.map((node) => {
      const { id, name } = node.department;
      const hasChildren = node.children.length > 0;
      const isOpen = expanded.has(id);
      const item = { id, parentId, hasChildren };
      const labelId = `${idPrefix}-${id}`;
      return (
        <li
          key={id}
          ref={(element) => {
            if (element) itemRefs.current.set(id, element);
            else itemRefs.current.delete(id);
          }}
          role="treeitem"
          aria-level={node.depth + 1}
          aria-expanded={hasChildren ? isOpen : undefined}
          aria-selected={selectedId === id}
          aria-labelledby={labelId}
          tabIndex={tabbableId === id ? 0 : -1}
          onKeyDown={(event) => handleKeyDown(event, item)}
          onFocus={(event) => {
            if (event.target === event.currentTarget) setFocusedId(id);
          }}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(id);
            moveFocus(id);
          }}
          className="rounded-md outline-none focus-visible:[&>div]:outline-2 focus-visible:[&>div]:outline-ring"
        >
          <div
            id={labelId}
            className={cn(
              'flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1.5 text-sm hover:bg-muted',
              selectedId === id && 'bg-muted font-medium',
            )}
            style={{ paddingLeft: `${0.5 + node.depth * 1.25}rem` }}
          >
            {/* Decorative, pointer-only affordance: keyboard users expand and collapse with Left/Right as the tree pattern specifies. */}
            <span
              aria-hidden="true"
              data-chevron
              className={cn('flex size-4 shrink-0 items-center justify-center', !hasChildren && 'invisible')}
              onClick={(event) => {
                event.stopPropagation();
                setOpen(id, !isOpen);
                moveFocus(id);
              }}
            >
              <ChevronRight className={cn('size-3.5 transition-transform', isOpen && 'rotate-90')} />
            </span>
            <span className="min-w-0 flex-1 break-words">{name}</span>
            <Badge variant="neutral" aria-hidden="true">
              {node.agents.length}
            </Badge>
            <span className="sr-only">, {agentsLabel(node.agents.length)}</span>
          </div>
          {hasChildren && isOpen ? (
            <ul role="group" className="grid gap-0.5">
              {renderNodes(node.children, id)}
            </ul>
          ) : null}
        </li>
      );
    });
  }

  return (
    <ul role="tree" aria-label="Departments" className="grid gap-0.5">
      {renderNodes(nodes, null)}
    </ul>
  );
}
