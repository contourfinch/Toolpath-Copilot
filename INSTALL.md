# Install with a coding agent

Follow these steps when the user requests installation. Use a standard Windows x64 account. Review the [permissions](docs/trust.md). No API key, agent login export, installer executable, virtual machine or cloud worker is needed. The user's coding client provides the model.

1. Work from a trusted copy of this repository. When given a URL, clone that URL into a persistent empty folder such as `$HOME\.toolpath-copilot\repository`. Reuse an existing checkout after verifying the remote. Preserve local changes. Keep the checkout in place after installation. Git is also needed for local job history.
2. Locate the user's Makera Studio installation through the environment, installed applications or normal install locations. Supply a custom path with `-Studio`. The user supplies the licensed application. The executable SHA-256 must equal `976d91960ca0a517d8d2b5bad54fdacd0d9e28798c7149632527dc08af8430ae`. Both binary checks are in [the stock module](native/simulation-stock.mjs). Stop on an unsupported version. Never bypass the pins.
3. Check Git, Node.js 24.20+ with npm, and 64-bit Python 3.11+ with venv and pip. Node 24 and Python 3.13 are the tested combination. Use Windows Package Manager for missing prerequisites when authorized. With Git already available, `-Bootstrap` asks winget for missing host packages. Check PATH again after installation. If an embedded Node comes without npm, select a complete Node distribution first. Do not edit unrelated runtimes.
4. Pick Codex or Claude for the current client. Use Both only when requested. In PowerShell, from the checkout, run the following, adjusting the harness and omitting -Studio if auto-detection works.

```powershell
.\install.ps1 -Harness Codex -Studio 'D:\Programs\Makera\Makera Studio\MakeraStudio.exe'
.\doctor.ps1
```

The installer uses the npm lockfile, a checkout-local .venv and a per-account registration in `~/.toolpath-copilot/install.json`. It installs a small routing skill under `~/.agents/skills/toolpath-copilot` for Codex or `~/.claude/skills/toolpath-copilot` for Claude Code. The doctor verifies the registration, dependencies, executable hashes and MCP tool discovery without opening Studio. Report the verified checkout and any limitations. The user may need a new client session for skill discovery. No global MCP server is attached to arbitrary working folders.

## Starting or resuming a project

When given a STEP, select the supplied file and optional brief. The following commands show what the agent runs. Default location is `~/Documents/CAM Projects/<filename without extension>`.

```powershell
.\project.ps1 -Step 'D:\Models\Housing.step'
.\project.ps1 -Step 'D:\Models\Housing.step' -Brief 'D:\Models\brief.md' -Project 'D:\CAM Projects\Housing'
.\project.ps1 -Project 'D:\CAM Projects\Housing' -Refresh
```

Use a dedicated empty directory outside this checkout for each job. Matching inputs at the default path resume the job. A different input needs another directory. Refresh after moving a job, changing computers or upgrading Toolpath Copilot. Keep the entire job folder, including .git and artifacts. Refresh regenerates the dashboard and machine-specific integration files. It checks the input digest, protects known local edits and backs up older integration files on first migration. It leaves native saves and job history intact.

Each project has its own .codex/config.toml and .mcp.json with absolute local paths. Inspect the generated settings before trusting a project. Use the project workspace for connected MCP operations. Clients that support stdio can use the generated makera command, arguments and environment. For intake without a connected MCP, use the installed checkout's `node scripts/interactive-client.mjs "<absolute project folder>" cam_project_status` or run `.\cam.cmd cam_project_status` in the project. Read the project's AGENTS.md. Never use another project's server. Initialize Studio's CAM/Design view before live work.

## Maintenance

- Diagnose with `.\doctor.ps1`. Re-run install with the same harness and `-Repair` to recreate Node dependencies and check the Python environment. Close active jobs first. Inspect conflicts and preserve custom skills.
- On an update request, use `.\update.ps1` from the registered clean checkout with a trusted upstream. It pulls fast-forward only and reruns the installer. If any step fails report the previous revision, preserve edits and repair before resuming. For a local checkout without an upstream, use a trusted new revision supplied by the user. Refresh jobs individually.
- On an uninstall request, use `.\uninstall.ps1`. It removes only the managed entry skills and registration. It preserves projects, project-local MCP configurations, workshop defaults in ~/.makera-cam, and the checkout with its environments. To disconnect an existing job, disable its project-local MCP in the client. Never delete user projects.
- `-UserRoot` selects an isolated account directory for testing entry skill registration and default job placement. It does not change Windows identity or workshop storage. Use the same parameter consistently.

Run `npm test` for offline regression tests. On Windows with a supported Studio installation use `.\tests\install-test.ps1 -Studio <exe>` to exercise registration, project creation, relocation and uninstall in a temporary directory. Neither workflow issues a machining command.
