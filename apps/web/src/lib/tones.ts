/** Soft background and matching foreground classes for a colored tile or icon badge, in light and dark. */
export const TONES = {
  blue: "bg-sky-100 text-sky-700 dark:bg-sky-950/70 dark:text-sky-300",
  violet: "bg-violet-100 text-violet-700 dark:bg-violet-950/70 dark:text-violet-300",
  teal: "bg-teal-100 text-teal-700 dark:bg-teal-950/70 dark:text-teal-300",
  amber: "bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300",
  rose: "bg-rose-100 text-rose-700 dark:bg-rose-950/70 dark:text-rose-300",
  gray: "bg-muted text-muted-foreground",
} as const;

export type Tone = keyof typeof TONES;
