"use client";

import { ArrowLeft, ChevronDown, CircleAlert, FileText, PenLine, Plus } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { addOutsideJob, type AddJobResult } from "@/app/actions";
import { FileDrop } from "@/components/file-drop";
import { JobRow } from "@/components/job-row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MAX_JOB_PDF_MB, OUTSIDE_STATUSES, STATUS_LABELS } from "@/lib/db";
import { useAction } from "@/lib/use-action";

const FIELD = "h-9 w-full rounded-md border bg-transparent px-3 text-sm shadow-xs";
const LABEL = "font-normal text-muted-foreground";

type Way = "manual" | "pdf";

const WAYS: Record<Way, { title: string; icon: ReactNode }> = {
  manual: { title: "Manually add job", icon: <PenLine className="size-4" /> },
  pdf: { title: "Import job via PDF", icon: <FileText className="size-4" /> },
};

/**
 * Adds a job applied to outside the app, picked from two cards. Manually: its link first, then, only when the app
 * can't read the link, the job's title, company and description. Via PDF: a job description file, with an optional
 * title, company and link. What was typed stays until the job is added, which closes the card and shows the result
 * beside its title. A job that's on Jobs, or may be, shows below the form to add anyway, when it only may be, or cancel;
 * adding anyway carries on through the job details step when the app asks for them.
 */
export function AddJob() {
  const { run, pending, error } = useAction();
  const [way, setWay] = useState<Way | null>(null);
  const [last, setLast] = useState<AddJobResult | null>(null);
  const [needsDetails, setNeedsDetails] = useState(false);
  const [addingAnyway, setAddingAnyway] = useState(false);
  const [open, setOpen] = useState(false);
  const message = last?.ok ? (last.message ?? null) : null;
  const unreadLink = last?.ok === false && !!last.needsDetails;
  const duplicate = last?.ok === false ? last.duplicate : undefined;

  function choose(next: Way | null) {
    setWay(next);
    setLast(null);
    setNeedsDetails(false);
    setAddingAnyway(false);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formData = new FormData(event.currentTarget, (event.nativeEvent as SubmitEvent).submitter);
    const anyway = formData.get("add_anyway") === "true";
    run(() => addOutsideJob(formData), "Could not add the job.", (result) => {
      setLast(result);
      if (result.ok) {
        setOpen(false);
        setWay(null);
        setNeedsDetails(false);
      } else if (result.needsDetails) {
        setNeedsDetails(true);
        setAddingAnyway(anyway);
      }
    });
  }

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group mb-6 rounded-xl border bg-card px-4 py-3 text-sm shadow-xs"
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 font-medium select-none">
        <Plus className="size-4 text-muted-foreground" />
        Add a job
        {message && !open && <span className="font-normal text-muted-foreground">{message}</span>}
        <ChevronDown className="ml-auto size-4 text-muted-foreground transition-transform group-open:rotate-180" />
      </summary>
      {way === null ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <WayCard way="manual" onClick={() => choose("manual")}>
            Paste the job&apos;s link, or enter its details when it can&apos;t be read.
          </WayCard>
          <WayCard way="pdf" onClick={() => choose("pdf")}>
            Upload a job description, such as one a recruiter sent you.
          </WayCard>
        </div>
      ) : (
        <form key={way} onSubmit={submit} className="mt-3">
          <div className="flex items-center gap-3">
            <Button type="button" variant="link" size="sm" className="px-0 text-muted-foreground" onClick={() => choose(null)}>
              <ArrowLeft />
              Back
            </Button>
            <span className="h-4 border-l" />
            <span className="inline-flex items-center gap-2 font-medium">
              <span className="text-muted-foreground">{WAYS[way].icon}</span>
              {WAYS[way].title}
            </span>
          </div>
          {way === "manual" ? (
            <ManualFields
              needsDetails={needsDetails}
              onChangeLink={() => {
                setNeedsDetails(false);
                setAddingAnyway(false);
              }}
            />
          ) : (
            <PdfFields />
          )}
          {needsDetails && addingAnyway && <input type="hidden" name="add_anyway" value="true" />}
          <Section title="Application">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="status" className={LABEL}>
                  Status
                </Label>
                <select id="status" name="status" defaultValue="applied" className={FIELD}>
                  {OUTSIDE_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {STATUS_LABELS[status]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="applied_on" className={LABEL}>
                  Date applied, or leave empty for today
                </Label>
                <Input id="applied_on" name="applied_on" type="date" />
              </div>
            </div>
            {!duplicate && (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <Button type="submit" size="sm" disabled={pending}>
                  <Plus />
                  {pending ? "Adding…" : "Add to Jobs"}
                </Button>
                {error && last && !unreadLink && <span className="text-destructive">{error}</span>}
              </div>
            )}
          </Section>
          {duplicate && (
            <Section>
              <Warning>{error}</Warning>
              <ul>
                <JobRow job={duplicate.job} showNotes={false} currentResumeId={duplicate.resumeId} readOnly />
              </ul>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                {!duplicate.certain && (
                  <Button type="submit" name="add_anyway" value="true" size="sm" disabled={pending}>
                    <Plus />
                    {pending ? "Adding…" : "Add anyway"}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => {
                    setOpen(false);
                    choose(null);
                  }}
                >
                  Cancel
                </Button>
              </div>
            </Section>
          )}
        </form>
      )}
    </details>
  );
}

function WayCard({ way, onClick, children }: { way: Way; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex items-start gap-3 rounded-lg border p-4 text-left transition-colors hover:border-foreground/30 hover:bg-muted/50"
    >
      <span className="mt-0.5 text-muted-foreground">{WAYS[way].icon}</span>
      <span className="space-y-1">
        <span className="block font-medium">{WAYS[way].title}</span>
        <span className="block text-muted-foreground">{children}</span>
      </span>
    </button>
  );
}

/** A part of the form, with an optional title, set off from the one above by a divider. */
function Section({ title, note, children }: { title?: ReactNode; note?: string; children: ReactNode }) {
  return (
    <section className="mt-4 space-y-3 border-t pt-4">
      {title && (
        <div className="space-y-0.5">
          <h3 className="font-medium">{title}</h3>
          {note && <p className="text-xs text-muted-foreground">{note}</p>}
        </div>
      )}
      {children}
    </section>
  );
}

function ManualFields({ needsDetails, onChangeLink }: { needsDetails: boolean; onChangeLink: () => void }) {
  return (
    <>
      <Section
        title={
          <Label htmlFor="url" className="font-medium">
            Job link <span className="text-destructive">*</span>
          </Label>
        }
      >
        <div className="flex items-center gap-3">
          <Input
            id="url"
            name="url"
            type="url"
            required
            readOnly={needsDetails}
            className={needsDetails ? "text-muted-foreground" : undefined}
          />
          {needsDetails && (
            <Button type="button" variant="link" size="sm" className="px-0" onClick={onChangeLink}>
              Change
            </Button>
          )}
        </div>
      </Section>
      {needsDetails && (
        <Section title="Job details">
          <Warning>This link can&apos;t be read. Enter the job&apos;s details to save them with the link.</Warning>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="title" className={LABEL}>
                Job title <span className="text-destructive">*</span>
              </Label>
              <Input id="title" name="title" required />
            </div>
            <div className="space-y-1">
              <Label htmlFor="company" className={LABEL}>
                Company <span className="text-destructive">*</span>
              </Label>
              <Input id="company" name="company" required />
            </div>
          </div>
          <div className="space-y-1">
            <Label htmlFor="description" className={LABEL}>
              Job description <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="description"
              name="description"
              required
              rows={5}
              placeholder="Paste the full description. Your fit score comes from it."
            />
          </div>
        </Section>
      )}
    </>
  );
}

function PdfFields() {
  const [fileName, setFileName] = useState<string | null>(null);

  return (
    <>
      <Section
        title={
          <>
            Job description PDF <span className="text-destructive">*</span>
          </>
        }
      >
        <FileDrop
          name="pdf"
          accept="application/pdf,.pdf"
          prompt="Drop a PDF here, or choose a file"
          hint={`PDF, up to ${MAX_JOB_PDF_MB} MB`}
          fileName={fileName}
          onFileName={setFileName}
          className="gap-1 rounded-lg py-6"
        />
      </Section>
      <Section title="Details (optional)" note="Title and company are read from the PDF when left empty.">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="title" className={LABEL}>
              Job title
            </Label>
            <Input id="title" name="title" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="company" className={LABEL}>
              Company
            </Label>
            <Input id="company" name="company" />
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="url" className={LABEL}>
            Job link
          </Label>
          <Input id="url" name="url" type="url" />
        </div>
      </Section>
    </>
  );
}

function Warning({ children }: { children: ReactNode }) {
  return (
    <p className="flex items-start gap-2 rounded-md bg-amber-100 px-3 py-2 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
      <CircleAlert className="mt-0.5 size-4 shrink-0" />
      {children}
    </p>
  );
}
