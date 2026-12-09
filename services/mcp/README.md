# Job Scout MCP server

A local MCP server that lets Claude Desktop or Claude Code read and update your Job Scout jobs. It runs on your machine and acts as you: database reads and writes go through Supabase with your own session, so row-level security applies as it does in the browser, and adding or analyzing a job goes through the agent with the same session.

## Tools

- `list_jobs`: your Jobs or Tracker, best fit first, with the Jobs page's filters (status, company, hide closed, minimum salary).
- `get_job`: one job in full, with its description, score, strengths, gaps, gap analysis, notes and status history.
- `update_job`: change a job's status or notes, or mark it not a duplicate.
- `delete_job`: delete a job from Jobs or the Tracker for good.
- `add_job`: add a job applied to elsewhere by its link. A possible duplicate comes back as a message naming the job it may duplicate.
- `analyze_job`: run a gap analysis against your resume.
- `start_search` and `get_search`: start a search and follow it; its matches land on the Tracker.
- `get_resume`: your primary resume's text.
- `edit_job`: set your own title, company or description for a job.
- `list_lessons`, `add_lesson`, `delete_lesson` and `refresh_lessons`: what scoring takes into account about you.
- `hide_company`: hide a company from your searches, or show it again.
- `list_searches`, `rerun_search` and `set_daily_email`: your recent searches, re-running a failed one, and the daily email.
- `rescore_jobs`, `stop_run` and `clear_tracker`: score again, stop a run, and empty the Tracker.
- `get_rejections` and `find_rejection_issues`: your rejection numbers and the issues shared by rejected jobs, and looking for them again.

## Settings

Three environment variables, all public values:

- `JOB_SCOUT_SUPABASE_URL`: `https://epvfupppjzvgaqqrijvf.supabase.co`
- `JOB_SCOUT_SUPABASE_KEY`: the project's publishable key, from Supabase's API keys settings.
- `JOB_SCOUT_AGENT_URL`: the agent's URL, the web app's `AGENT_URL`.

For the local stack, use `http://127.0.0.1:54321`, the publishable key from `npx supabase status --workdir infra` and `http://127.0.0.1:8001`.

## Sign in

```bash
cd services/mcp
JOB_SCOUT_SUPABASE_URL=... JOB_SCOUT_SUPABASE_KEY=... JOB_SCOUT_AGENT_URL=... uv run job-scout-mcp login
```

Enter your Job Scout email. The usual sign-in email arrives; copy its link without opening it, since opening it uses it up, and paste it. The session is saved in `~/.config/job-scout/session.json`, readable only by you, and refreshed as it expires. Run `login` again if a tool says the session has ended.

## Add it to Claude

Claude Code:

```bash
claude mcp add job-scout --scope user \
  -e JOB_SCOUT_SUPABASE_URL=... -e JOB_SCOUT_SUPABASE_KEY=... -e JOB_SCOUT_AGENT_URL=... \
  -- uv run --directory /path/to/job-finder/services/mcp job-scout-mcp
```

Claude Desktop, in `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "job-scout": {
      "command": "uv",
      "args": ["run", "--directory", "/path/to/job-finder/services/mcp", "job-scout-mcp"],
      "env": {
        "JOB_SCOUT_SUPABASE_URL": "...",
        "JOB_SCOUT_SUPABASE_KEY": "...",
        "JOB_SCOUT_AGENT_URL": "..."
      }
    }
  }
}
```

## Checks

```bash
uv run ruff check . && uv run pyright job_scout_mcp tests && uv run pytest
```
