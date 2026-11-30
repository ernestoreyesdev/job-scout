"use client";

import { useRef, useState } from "react";

import { uploadResume } from "@/app/actions";
import { FileDrop } from "@/components/file-drop";
import { Button } from "@/components/ui/button";
import { MAX_RESUME_MB, RESUME_TYPES } from "@/lib/db";
import { useAction } from "@/lib/use-action";

const ACCEPT = Object.entries(RESUME_TYPES).flatMap(([extension, type]) => [`.${extension}`, type]).join(",");

/**
 * Uploads a PDF or .docx as the new primary resume, then asks the agent to extract its text. A file can be dropped
 * on the card or picked from it; Upload appears once one is chosen.
 */
export function ResumeUpload() {
  const { run, pending, error } = useAction();
  const [fileName, setFileName] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  function upload(formData: FormData) {
    run(() => uploadResume(formData), "Could not upload the resume.", (result) => {
      if (result.ok) {
        formRef.current?.reset();
        setFileName(null);
      }
    });
  }

  return (
    <form ref={formRef} action={upload} className="space-y-3">
      <FileDrop
        name="file"
        accept={ACCEPT}
        prompt="Drop your resume here, or choose a file"
        hint={`PDF or Word (.docx), up to ${MAX_RESUME_MB} MB`}
        fileName={fileName}
        onFileName={setFileName}
      />
      {fileName && (
        <div className="flex justify-end">
          <Button type="submit" disabled={pending}>
            {pending ? "Uploading…" : "Upload"}
          </Button>
        </div>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </form>
  );
}
