const REPOSITORY = "ernestoreyesdev/job-scout";
const WORKFLOWS = new Map([
  ["refresh", "refresh.yml"],
  ["evals", "evals.yml"],
]);

/** Starts a GitHub Actions workflow on main when Vercel Cron calls with the cron secret; used for the board refresh and evals. */
export async function GET(request: Request, { params }: { params: Promise<{ name: string }> }) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return new Response(null, { status: 401 });
  const workflow = WORKFLOWS.get((await params).name);
  if (!workflow) return new Response(null, { status: 404 });

  const response = await fetch(`https://api.github.com/repos/${REPOSITORY}/actions/workflows/${workflow}/dispatches`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${process.env.GITHUB_DISPATCH_TOKEN}`,
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ ref: "main" }),
    cache: "no-store",
  });
  if (response.ok) return new Response(null, { status: 204 });
  return new Response(`GitHub answered ${response.status}: ${await response.text()}`, { status: 502 });
}
