import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "./route";

const github = vi.fn<typeof fetch>();

function call(name: string, authorization?: string) {
  const headers = authorization ? { authorization } : undefined;
  return GET(new Request(`https://example.com/api/workflows/${name}`, { headers }), { params: Promise.resolve({ name }) });
}

describe("GET /api/workflows/[name]", () => {
  beforeEach(() => {
    vi.stubEnv("CRON_SECRET", "a-cron-secret-for-tests");
    vi.stubEnv("GITHUB_DISPATCH_TOKEN", "a-github-token");
    vi.stubGlobal("fetch", github.mockResolvedValue(new Response(null, { status: 204 })));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    github.mockReset();
  });

  it("refuses a missing or wrong secret without calling GitHub", async () => {
    const statuses = [(await call("refresh")).status, (await call("refresh", "Bearer wrong")).status];

    expect(statuses).toEqual([401, 401]);
    expect(github).not.toHaveBeenCalled();
  });

  it("refuses a workflow it doesn't know", async () => {
    expect((await call("constructor", "Bearer a-cron-secret-for-tests")).status).toBe(404);
    expect(github).not.toHaveBeenCalled();
  });

  it("asks GitHub to start the named workflow on main", async () => {
    const response = await call("evals", "Bearer a-cron-secret-for-tests");

    const [url, init] = github.mock.calls[0];
    expect(response.status).toBe(204);
    expect(url).toBe("https://api.github.com/repos/ernestoreyesdev/job-scout/actions/workflows/evals.yml/dispatches");
    expect([init?.method, init?.body, new Headers(init?.headers).get("authorization")]).toEqual(["POST", '{"ref":"main"}', "Bearer a-github-token"]);
  });

  it("reports GitHub's refusal as a failure", async () => {
    github.mockResolvedValue(new Response("Bad credentials", { status: 401 }));

    const response = await call("refresh", "Bearer a-cron-secret-for-tests");

    expect([response.status, await response.text()]).toEqual([502, "GitHub answered 401: Bad credentials"]);
  });
});
