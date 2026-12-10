"use client";

import { useState, type ComponentProps } from "react";

import { SectionCard } from "@/components/section-card";

/** Two collapsible cards side by side that fold and open together. */
export function CollapsiblePair({ cards }: { cards: [PairedCard, PairedCard] }) {
  const [open, setOpen] = useState(true);
  return (
    <div className="grid gap-6 md:grid-cols-2">
      {cards.map((card) => (
        <SectionCard key={card.title} {...card} collapsible open={open} onToggle={setOpen} />
      ))}
    </div>
  );
}

type PairedCard = Omit<ComponentProps<typeof SectionCard>, "collapsible" | "open" | "onToggle">;
