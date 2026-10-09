'use client';

import { ChevronRight } from 'lucide-react';
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { Badge, cn } from '@aico/ui';
import type { DepartmentNode } from '@/lib/org-tree';

interface VisibleItem {
  id: string;
  parentId: string | null;
  hasChildren: boolean;
}

function visibleItems(nodes: DepartmentNode[], collapsed: ReadonlySet<string>, parentId: string | null = null): VisibleItem[] {
  return nodes.flatMap((node) => {
    const item = { id: node.department.id, parentId, hasChildren: node.children.length > 0 };
    return collapsed.has(node.department.id) ? [item] : [item, ...visibleItems(node.children, collapsed, node.department.id)];
  });
}

const agentsLabel = (count: number) => `${count} ${count === 1 ? 'agent' : 'agents'}`;

interface OrgChartProps {
  nodes: DepartmentNode[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  /** Moves focus to an item when `nonce` changes (used after a delete, when the old focus target is gone). */
  focusRequest?: { id: string; nonce: number } | null;
}

/** WAI-ARIA tree: one tab stop (roving tabindex), arrow/Home/End navigation, Enter/Space select. Items hold no interactive children. */
export function OrgChart({ nodes, selectedId, onSelect, focusRequest = null }: OrgChartProps) {
  // Track what the user collapsed, so departments that appear later (create, move) start expanded.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(selectedId);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const items = useMemo(() => visibleItems(nodes, collapsed), [nodes, collapsed]);
  const tabbableId = items.some((i) => i.id === focusedId) ? focusedId : (items[0]?.id ?? null);

  function moveFocus(id: string | undefined) {
    if (!id) return;
    setFocusedId(id);
    itemRefs.current.get(id)?.focus();
  }

  const requestNonce = focusRequest?.nonce;
  const requestId = focusRequest?.id;
  useEffect(() => {
    if (requestNonce === undefined || !requestId) return;
    setFocusedId(requestId);
    itemRefs.current.get(requestId)?.focus();
  }, [requestNonce, requestId]);

  function setOpen(id: string, open: boolean) {
    setCollapsed((current) => {
      const next = new Set(current);
      if (open) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function handleKeyDown(event: KeyboardEvent<HTMLLIElement>, item: VisibleItem) {
    if (event.target !== event.currentTarget) return;
    const index = items.findIndex((i) => i.id === item.id);
    const isOpen = !collapsed.has(item.id);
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
      const isOpen = !collapsed.has(id);
      const item = { id, parentId, hasChildren };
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
          aria-label={`${name}, ${agentsLabel(node.agents.length)}`}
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
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{name}</span>
            <Badge variant="neutral" aria-hidden="true">
              {node.agents.length}
            </Badge>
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
