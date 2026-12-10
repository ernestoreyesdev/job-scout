import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import { TONES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";

/** One headline number with its label and an optional note under it, on a colored tile with an icon when given a tone. */
export function StatTile({
  label,
  value,
  note,
  icon: Icon,
  tone,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
}) {
  return (
    <div className={cn("rounded-lg px-4 py-3", tone ? TONES[tone] : "bg-muted/50")}>
      {Icon && <Icon aria-hidden className="mb-2 size-5" />}
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums text-foreground">{value}</dd>
      {note && <dd className="mt-0.5 text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}
