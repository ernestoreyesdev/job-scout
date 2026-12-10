import { createClient } from "./supabase/server";

/**
 * Calls the Python agent from the server, forwarding the user's Supabase
 * access token so the agent can verify it and query under RLS.
 */
export async function callAgent<T>(path: string, init: { method: string; body?: unknown }): Promise<T> {
  const agentUrl = process.env.AGENT_URL;
  if (!agentUrl) throw new Error("AGENT_URL is not configured.");

  const supabase = await createClient();
  const session = supabase ? (await supabase.auth.getSession()).data.session : null;
  if (!session) throw new Error("Not signed in.");

  let response: Response;
  try {
    response = await fetch(`${agentUrl}${path}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        "Content-Type": "application/json",
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
    });
  } catch {
    throw new Error("Job Scout can't be reached right now. Try again in a few minutes.");
  }

  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw agentError(response.status, body);
  }

  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

/** The code the agent sends when it can't find a job from its link. */
export const JOB_LINK_UNREADABLE = "job_link_unreadable";
/** The codes the agent sends, with the job's `application_id`, when a job being added is on Jobs or may be. */
export const JOB_ALREADY_ADDED = "job_already_added";
export const JOB_POSSIBLE_DUPLICATE = "job_possible_duplicate";

/** An error response from the agent, with its HTTP status, the code it sent and the job it named, if any. */
export class AgentError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
    readonly applicationId: string | null = null,
  ) {
    super(message);
  }
}

/**
 * The AgentError for an error response's status and body: its message, or the
 * first field that failed the agent's checks, else a general one for the status, and its code and job when it sent them.
 */
export function agentError(status: number, body: unknown): AgentError {
  const { detail, code, application_id } = (body ?? {}) as { detail?: unknown; code?: unknown; application_id?: unknown };
  const [problem] = Array.isArray(detail) ? (detail as { loc?: unknown[]; msg?: unknown }[]) : [];
  const field = problem?.loc?.at(-1);
  const message =
    typeof detail === "string"
      ? detail
      : typeof problem?.msg === "string"
        ? `Check the ${typeof field === "string" ? field.replaceAll("_", " ") : "details"} and try again.`
        : status >= 500
          ? "Job Scout ran into a problem. Try again in a few minutes."
          : "This couldn't be completed. Try again.";
  return new AgentError(
    message,
    status,
    typeof code === "string" ? code : null,
    typeof application_id === "string" ? application_id : null,
  );
}
