"use client";

import Link from "next/link";
import { useState } from "react";

import { JobRow } from "@/components/job-row";
import { RATED_PATH, type SkillRow, type TrackedJob } from "@/lib/db";

/**
 * The jobs on one page of the Tracker or Jobs, one card each. On the Tracker's new jobs, a job moved past new or
 * rated leaves the list, and a note above it says where it went.
 */
export function JobsTable({
  jobs,
  showNotes,
  onTracker,
  currentResumeId,
  resumeUploadedAt,
  skills,
}: {
  jobs: TrackedJob[];
  showNotes: boolean;
  onTracker: boolean;
  currentResumeId: string | null;
  resumeUploadedAt: string | null;
  skills: SkillRow[];
}) {
  const [moved, setMoved] = useState<{ title: string; to: "jobs" | "rated" } | null>(null);

  return (
    <>
      {moved && (
        <p role="status" className="mb-3 flex flex-wrap items-center gap-x-3 rounded-lg bg-muted/60 px-3 py-2 text-sm">
          <span>
            {moved.title} moved to {moved.to === "rated" ? "Rated" : "Jobs"}.
          </span>
          <Link href={moved.to === "rated" ? RATED_PATH : "/jobs"} className="font-medium underline">
            {moved.to === "rated" ? "Open Rated" : "Open Jobs"}
          </Link>
          <button type="button" onClick={() => setMoved(null)} className="ml-auto text-muted-foreground hover:text-foreground">
            Dismiss
          </button>
        </p>
      )}
      <ul className="space-y-3">
        {jobs.map((job) => (
          <JobRow
            key={job.id}
            job={job}
            showNotes={showNotes}
            onLeftTracker={onTracker ? (to) => setMoved({ title: job.posting.title, to }) : undefined}
            currentResumeId={currentResumeId}
            resumeUploadedAt={resumeUploadedAt}
            skills={skills}
          />
        ))}
      </ul>
    </>
  );
}
