import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

import { TONES, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";

/**
 * A titled card that groups one part of a page, with an optional colored icon badge beside the title. A collapsible card
 * starts open and folds to its title when the title is clicked; given `open` and `onToggle`, its parent decides.
 */
export function SectionCard({
  title,
  description,
  collapsible = false,
  icon,
  tone = "gray",
  open = true,
  onToggle,
  children,
}: {
  title: string;
  description?: ReactNode;
  collapsible?: boolean;
  icon?: ReactNode;
  tone?: Tone;
  open?: boolean;
  onToggle?: (open: boolean) => void;
  children: ReactNode;
}) {
  const heading = (
    <div className="flex min-w-0 items-start gap-3">
      {icon && (
        <span
          aria-hidden
          className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg [&>svg]:size-4.5", TONES[tone])}
        >
          {icon}
        </span>
      )}
      <div className="min-w-0">
        <h2 className="font-semibold">{title}</h2>
        {description && <p className="mt-1 text-sm text-muted-foreground">{description}</p>}
      </div>
    </div>
  );
  const cardClass = "rounded-xl border bg-card p-5 text-card-foreground shadow-xs";

  if (collapsible) {
    return (
      <details
        open={open}
        onToggle={onToggle && ((event) => onToggle(event.currentTarget.open))}
        className={cn("group", cardClass)}
      >
        <summary className="flex cursor-pointer list-none items-start justify-between gap-3 [&::-webkit-details-marker]:hidden">
          {heading}
          <ChevronDown
            aria-hidden
            className="mt-0.5 size-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="mt-4">{children}</div>
      </details>
    );
  }

  return (
    <section className={cardClass}>
      {heading}
      <div className="mt-4">{children}</div>
    </section>
  );
}
