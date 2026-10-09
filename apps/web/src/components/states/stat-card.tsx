import Link from 'next/link';
import { Card, CardContent } from '@aico/ui';

/** `detail` is plain supporting text; `link` (when given) is the destination-describing link label. */
export function StatCard({ label, value, detail, link }: { label: string; value: number; detail?: string; link?: { href: string; label: string } }) {
  return (
    <Card>
      <CardContent className="grid gap-1 pt-5">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-3xl font-semibold tabular-nums">{value}</p>
        {detail ? <p className="text-xs text-muted-foreground">{detail}</p> : null}
        {link ? (
          <Link href={link.href} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
            {link.label}
          </Link>
        ) : null}
      </CardContent>
    </Card>
  );
}
