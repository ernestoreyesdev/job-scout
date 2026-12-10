"use client";

import { Clipboard, ClipboardCheck } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";

/** An icon button that copies `text` to the clipboard and briefly shows a check. */
export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Button variant="ghost" size="icon-xs" aria-label={copied ? "Copied" : label} title={label} onClick={copy} className={className}>
      {copied ? <ClipboardCheck aria-hidden /> : <Clipboard aria-hidden />}
    </Button>
  );
}
