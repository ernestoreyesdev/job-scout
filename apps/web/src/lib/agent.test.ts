import { describe, expect, it } from "vitest";

import { agentError, JOB_ALREADY_ADDED, JOB_LINK_UNREADABLE } from "@/lib/agent";

describe("agentError", () => {
  it("keeps the message and the code the agent sent", () => {
    const error = agentError(422, { detail: "Couldn't find this job from its link.", code: JOB_LINK_UNREADABLE });

    expect([error.message, error.status, error.code]).toEqual(["Couldn't find this job from its link.", 422, JOB_LINK_UNREADABLE]);
  });

  it("keeps the job a duplicate warning names", () => {
    const body = { detail: "This job is already in Jobs.", code: JOB_ALREADY_ADDED, application_id: "app-1" };

    expect(agentError(409, body).applicationId).toBe("app-1");
  });

  it("names the field that failed the agent's checks, without a code", () => {
    const body = { detail: [{ loc: ["body", "title"], msg: "String should have at most 300 characters", type: "string_too_long" }] };

    const error = agentError(422, body);

    expect([error.message, error.code]).toEqual(["Check the title and try again.", null]);
  });

  it("falls back to a general message for the status when the body says nothing", () => {
    expect(agentError(502, undefined).message).toBe("Job Scout ran into a problem. Try again in a few minutes.");
    expect(agentError(400, undefined).message).toBe("This couldn't be completed. Try again.");
  });
});
