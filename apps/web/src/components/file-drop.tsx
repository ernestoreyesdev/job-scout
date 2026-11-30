"use client";

import { FileUp } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";

import { cn } from "@/lib/utils";

/**
 * A required file field drawn as a dashed area a file can be dropped on or picked from. It shows `fileName` once one
 * is chosen and reports each choice to `onFileName`.
 */
export function FileDrop({
  name,
  accept,
  prompt,
  hint,
  fileName,
  onFileName,
  className,
}: {
  name: string;
  accept: string;
  prompt: string;
  hint: string;
  fileName: string | null;
  onFileName: (fileName: string | null) => void;
  className?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  function drop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const files = event.dataTransfer.files;
    if (!files.length || !inputRef.current) return;
    inputRef.current.files = files;
    onFileName(files[0].name);
  }

  return (
    <label
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={drop}
      className={cn(
        "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors hover:border-foreground/30",
        dragging && "border-primary bg-primary/5",
        className,
      )}
    >
      <FileUp className="size-6 text-muted-foreground" />
      <span className="font-medium">{fileName ?? prompt}</span>
      <span className="text-sm text-muted-foreground">{hint}</span>
      <input
        ref={inputRef}
        name={name}
        type="file"
        required
        className="sr-only"
        accept={accept}
        onChange={(event) => onFileName(event.target.files?.[0]?.name ?? null)}
      />
    </label>
  );
}
