import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PERCENT } from "@/lib/format";
import { DEFAULT_CUT, type CutAccuracy } from "@/lib/insights";
import { cn } from "@/lib/utils";

/** Precision and recall of each score cut against good or bad labels; the default cut is highlighted. */
export function AccuracyTable({ rows }: { rows: CutAccuracy[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Score at or above</TableHead>
          <TableHead className="text-right">Precision</TableHead>
          <TableHead className="text-right">Recall</TableHead>
          <TableHead className="text-right">Good above</TableHead>
          <TableHead className="text-right">Bad above</TableHead>
          <TableHead className="text-right">Good below</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.cut} className={cn(row.cut === DEFAULT_CUT && "bg-muted/50 font-medium")}>
            <TableCell>{row.cut}</TableCell>
            <TableCell className="text-right tabular-nums">{row.precision === null ? "–" : PERCENT.format(row.precision)}</TableCell>
            <TableCell className="text-right tabular-nums">{row.recall === null ? "–" : PERCENT.format(row.recall)}</TableCell>
            <TableCell className="text-right tabular-nums">{row.truePositives}</TableCell>
            <TableCell className="text-right tabular-nums">{row.falsePositives}</TableCell>
            <TableCell className="text-right tabular-nums">{row.falseNegatives}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** Precision and recall of each score cut as a pair of bars; the default cut is in bold. */
export function AccuracyBars({ rows }: { rows: CutAccuracy[] }) {
  return (
    <div>
      <ul className="space-y-2">
        {rows.map((row) => (
          <li
            key={row.cut}
            className={cn(
              "grid grid-cols-[2.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1 text-sm sm:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,1fr)]",
              row.cut === DEFAULT_CUT && "font-medium",
            )}
          >
            <span className="row-span-2 tabular-nums text-muted-foreground sm:row-span-1">{row.cut}+</span>
            <AccuracyBar value={row.precision} color="bg-violet-500" />
            <AccuracyBar value={row.recall} color="bg-teal-500" />
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-violet-500" />
          Precision
        </span>
        <span className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm bg-teal-500" />
          Recall
        </span>
      </div>
    </div>
  );
}

function AccuracyBar({ value, color }: { value: number | null; color: string }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 flex-1 rounded-full bg-muted">
        <div className={cn("h-2 rounded-full", color)} style={{ width: `${(value ?? 0) * 100}%` }} />
      </div>
      <span className="w-10 text-right text-xs tabular-nums">{value === null ? "–" : PERCENT.format(value)}</span>
    </div>
  );
}
