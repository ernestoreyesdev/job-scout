import { describe, expect, it } from "vitest";

import { jobKey, otherJobOnSameSite } from "@/lib/job-key";

describe("jobKey", () => {
  it("matches the same job written differently, as the agent does", () => {
    expect(jobKey("Curai", "Sr Software Engineer, Full-Stack")).toBe(jobKey("Curai", "Senior Software Engineer, Full Stack"));
    expect(jobKey("ACME", "Sr. Software Engineer, Backend")).toBe(jobKey("Acme", "Senior Software Engineer Backend"));
  });

  it("keeps different companies and titles apart", () => {
    expect(jobKey("Acme", "Senior Software Engineer")).not.toBe(jobKey("Globex", "Senior Software Engineer"));
    expect(jobKey("Acme", "Software Engineer, Payments")).not.toBe(jobKey("Acme", "Software Engineer, Backend"));
  });
});

describe("otherJobOnSameSite", () => {
  it("reads different links on the same site as two jobs", () => {
    expect(otherJobOnSameSite("https://careers.example.com/job/1", "https://careers.example.com/job/2")).toBe(true);
  });

  it("leaves the same link, other sites and missing links to the title match", () => {
    expect(otherJobOnSameSite("https://careers.example.com/job/1", "https://careers.example.com/job/1")).toBe(false);
    expect(otherJobOnSameSite("https://careers.example.com/job/1", "https://boards.example.org/job/1")).toBe(false);
    expect(otherJobOnSameSite(null, "https://careers.example.com/job/1")).toBe(false);
  });
});
