import { useId } from 'react';
import { Badge } from '@aico/ui';

export function NotYetActive({ title, phase, description, items }: { title: string; phase: number; description: string; items?: string[] }) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="grid gap-3 rounded-lg border border-dashed border-border p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        <Badge variant="outline">Available in Phase {phase}</Badge>
      </div>
      <p className="text-sm text-muted-foreground">{description}</p>
      {items && items.length > 0 ? (
        <ul className="grid gap-1 text-sm text-muted-foreground sm:grid-cols-2">
          {items.map((item) => (
            <li key={item}>{item}: not yet active</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
