"use client";

import { ChevronDown } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { CopyButton } from "@/components/copy-button";
import { cn } from "@/lib/utils";

export type TileStyle = { tile: string; text: string; ring: string; badge: string };

export type PanelTile = {
  id: string;
  style: TileStyle;
  icon: ReactNode;
  title: string;
  question: string;
  value: string;
  note: string;
  how: string;
  list: string;
  count: number;
  panelNote: string;
  panel: ReactNode;
};

/** A row of aligned tiles, where choosing one opens its list in a full-width panel below the row. */
export function TilePanels({ tiles }: { tiles: PanelTile[] }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const panelId = useId();
  const open = tiles.find((tile) => tile.id === openId && tile.count > 0);

  return (
    <>
      <div className="grid gap-4 lg:grid-cols-3">
        {tiles.map((tile) => {
          const selected = tile === open;
          return (
            <div
              key={tile.id}
              className={cn("row-span-4 grid grid-rows-subgrid gap-y-4 rounded-xl border p-5", tile.style.tile, selected && tile.style.ring)}
            >
              <div className="flex items-start gap-3">
                <span aria-hidden className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", tile.style.badge)}>
                  {tile.icon}
                </span>
                <div className="min-w-0">
                  <p className="font-semibold">{tile.title}</p>
                  <p className="text-sm text-muted-foreground">{tile.question}</p>
                </div>
              </div>
              <div>
                <p className={cn("text-3xl font-semibold tabular-nums", tile.count ? tile.style.text : "text-muted-foreground")}>{tile.value}</p>
                <p className="text-sm text-muted-foreground">{tile.note}</p>
              </div>
              <div>
                <p className={cn("text-sm font-medium", tile.style.text)}>How it&apos;s measured</p>
                <p className="mt-1 text-sm text-muted-foreground">{tile.how}</p>
              </div>
              <div className="self-end border-t pt-3">
                {tile.count > 0 ? (
                  <button
                    type="button"
                    aria-expanded={selected}
                    aria-controls={panelId}
                    onClick={() => setOpenId(selected ? null : tile.id)}
                    className={cn("flex w-full cursor-pointer items-center justify-between text-sm font-medium", tile.style.text)}
                  >
                    <span>
                      {selected ? "Hide" : "View"} {tile.list} ({tile.count})
                    </span>
                    <ChevronDown aria-hidden className={cn("size-4 transition-transform", selected && "rotate-180")} />
                  </button>
                ) : (
                  <p className="text-sm text-muted-foreground">Nothing to show</p>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {open && (
        <div id={panelId} className={cn("mt-4 rounded-xl border p-5", open.style.tile)}>
          <div className="flex items-center gap-3">
            <span aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", open.style.badge)}>
              {open.icon}
            </span>
            <p className="font-semibold">
              {open.title} <span className="font-normal text-muted-foreground">· {open.panelNote}</span>
            </p>
          </div>
          <ul className="mt-4 space-y-2 text-sm">{open.panel}</ul>
        </div>
      )}
    </>
  );
}

/** Error text clipped to two lines, with a toggle for the rest and a copy button for all of it. */
export function ErrorText({ text, toggleClassName }: { text: string; toggleClassName?: string }) {
  const [full, setFull] = useState(false);
  const long = text.length > 80 || text.includes("\n");

  return (
    <div className="mt-2">
      <div className="relative">
        <p
          className={cn(
            "rounded-md bg-background/60 p-2 pr-9 font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground",
            !full && "line-clamp-2",
          )}
        >
          {text}
        </p>
        <CopyButton text={text} label="Copy error" className="absolute top-1 right-1 text-muted-foreground" />
      </div>
      {long && (
        <button type="button" onClick={() => setFull(!full)} className={cn("mt-1.5 cursor-pointer text-xs font-medium hover:underline", toggleClassName)}>
          {full ? "Show less" : "Show full error"}
        </button>
      )}
    </div>
  );
}
