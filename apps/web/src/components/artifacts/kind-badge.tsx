import { Badge } from '@aico/ui';
import { kindLabel } from '@/lib/artifacts/format';

/** Kinds are words in an outline badge, never colour-coded (ux spec §0.4). */
export function KindBadge({ kind }: { kind: string }) {
  return <Badge variant="outline">{kindLabel(kind)}</Badge>;
}
