# Update This — Visual-Agentic Dev Toolkit

## 1. Overview

“Update This” delivers an end-to-end workflow that lets developers right-click any element in a web app, describe the change they want, and have an AI code agent apply and verify the modification. The implementation is split into two cooperating subsystems:

- **Chrome extension (MV3)** that captures DOM context, screenshots, console logs, and user prompts, then streams run updates back into a popup and DevTools panel.
- **Node.js orchestrator service** that serializes work per project, invokes the Claude Code headless CLI to produce diffs, applies patches, restarts the local build, and persists results to a SQLite database.

The solution follows the MVP requirements in `SPEC.md`, adding durable storage and a concrete Claude integration so runs can survive restarts and produce real code edits.

## 2. Architecture

### 2.1 Component Topology

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│                               Chrome Browser                                │
│ ┌──────────────┐   message passing   ┌────────────────┐   streaming (SSE)  │
│ │ Content      │◄────────────────────►│ Background SW │◄───────────────────┐│
│ │ Script       │                     │  (context menu)│                    ││
│ │  • DOM capture│   prompt payload   │  • Run queue    │   RUN_STATE events ││
│ │  • Screenshot │────────────────────►│  • SSE bridge  │───────────────────┘│
│ │  • Console tap│                     │  • Popup/DevTools ports             │
│ └──────────────┘                     └────────────────┘                    │
│         │                                              ▲                  │
│         ▼                                              │                  │
│  Shadow DOM modal (user prompt)                        │                  │
└─────────┬──────────────────────────────────────────────┴───────────────────┘
          │ HTTPS POST / SSE                                                     
          ▼                                                                      
┌─────────────────────────────────────────────────────────────────────────────┐
│                             Node.js Orchestrator                            │
│ ┌────────────────┐   ┌────────────────┐   ┌────────────────┐   ┌──────────┐ │
│ │ Express API    │   │ Project Queue │   │ Claude Agent   │   │ SQLite DB│ │
│ │  /v1/projects  │──►│  (per project)│──►│  Runner (CLI)  │──►│  runs +   │ │
│ │  /v1/runs      │   │                │   │ apply patches  │   │  artifacts│ │
│ │  SSE streams   │   └────────────────┘   └────────────────┘   └──────────┘ │
│ │  Auth middleware│          │                     │ apply git diff         │
│ └────────────────┘          ▼                     ▼                         │
│                       ┌────────────────┐   ┌────────────────┐               │
│                       │ Build Controller│   │ Run Store      │               │
│                       │  • pause/start  │   │  • persistence │               │
│                       │  • log capture  │   │  • event emit  │               │
│                       └────────────────┘   └────────────────┘               │
└─────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Prompt Run Sequence

```text
1. User right-clicks element → selects "Update this…".
2. Content script captures DOM metadata, screenshots, console logs, then shows modal.
3. Background service worker posts payload to POST /v1/runs with bearer token.
4. Orchestrator enqueues job in project-specific FIFO queue.
5. Build controller pauses the dev server (stop command or SIGINT).
6. Agent runner executes `claude code --json` (configurable) inside repo:
     - prompt + context streamed on stdin
     - unified diff JSON parsed from stdout
7. git apply --3way patch → restart build → wait for health/regex.
8. Run state, log tail, and diffs persisted to SQLite; SSE emits RUN_STATE.
9. Extension popup + DevTools receive updates; user can review or reuse artifacts.
```

## 3. Backend Implementation

### 3.1 Express API (`server/src/index.ts`)
- Loads configuration via `loadEnv()` (port, auth token, SQLite path, Claude CLI command).
- Registers middleware: JSON body parsing, CORS, bearer-token (+ `?token=`) auth guard.
- Exposes REST endpoints:
  - `POST /v1/projects` & `GET /v1/projects/:id` use `ProjectRegistry` for configs.
  - `POST /v1/runs` validates payload (`zod` schema) and creates queued jobs.
  - `GET /v1/runs`, `GET /v1/runs/:id`, `GET /v1/runs/:id/events` stream run metadata.

### 3.2 Run Persistence (`server/src/storage/run-store.ts`)
- Uses `sql.js` to embed SQLite; database stored at `./data/update-this.sqlite` (default).
- Maintains an in-memory cache synced with the database tables; `create`/`update` emit events for SSE consumers.
- Column `data` stores the full JSON snapshot (`RunRecord`) to preserve flexible structure while keeping schema migrations simple.

### 3.3 Orchestration Pipeline (`server/src/orchestrator/orchestrator.ts`)
- Validates project, normalises console log entries, and enqueues processing in a `ProjectQueue` (single active job per repo).
- State machine per run:
  1. Pause build via `BuildController` (stop command or SIGINT + wait).
  2. Invoke `AgentRunner` for each iteration until success or `maxIterations` reached.
  3. Apply patches using `git apply --3way`; restart build and collect log tail.
  4. When build passes, capture working tree diff and persist artifacts.
- Any failure (CLI error, patch conflict, build timeout) records `failureReason` and leaves artifacts for inspection.

### 3.4 Claude CLI Integration (`server/src/services/agent-runner.ts`)
- Command defaults to `claude code --json`, optionally extended with `--model` drawn from project config.
- Streams structured prompt (selectors, DOM path, styles, console highlights) on `stdin`.
- Parses first JSON object from stdout, expecting `{ summary, rationale[], patches[] }`.
- On error (non-zero exit code or invalid JSON) writes fallback context file under `.update-this/runs/` and flags run as failed with helpful rationale.

### 3.5 Build Supervision (`server/src/services/build-controller.ts`)
- Launches the configured `startCmd` in the repo (shell command, inherits env).
- Supports optional `stopCmd`; otherwise sends SIGINT/SIGKILL safety net.
- Polls for success using regex match against logs or HTTP health probe.
- Maintains rolling log buffer (tail) for inclusion in run summaries and diagnostics.

## 4. Extension Implementation

### 4.1 Manifest & Assets
- MV3 manifest grants `activeTab`, `contextMenus`, `scripting`, `storage`, `tabs`, and `<all_urls>` host permissions.
- Background service worker manages context menu lifecycle, settings store, API calls, and SSE EventSource connections.
- Web-accessible resources include modal markup/styles and console hook script.

### 4.2 Content Script (`extension/content.js`)
- Captures rich element context: unique CSS selector, XPath, DOM path, bounding box, computed styles, framework hints.
- Redacts sensitive input fields, truncates HTML/text to avoid oversized payloads.
- Creates a shadow-DOM prompt modal; supports keyboard shortcuts (Esc, Cmd/Ctrl+Enter).
- Injects `console-hook.js` to proxy console output/unhandled rejections back to the background script; lightweight toast system surfaces errors to the user.

### 4.3 Background Service Worker (`extension/background.js`)
- Validates configuration (server URL, token, project ID) and orchestrates screenshot capture via `chrome.tabs.captureVisibleTab` + `OffscreenCanvas` cropping.
- Posts prompt payloads to `/v1/runs`, keeps a `runState` cache, and broadcasts updates to popup & DevTools runtime ports.
- Subscribes to SSE stream (`run.streamUrl`) with token appended as `?token=` for auth compatibility.
- Manages per-tab console log buffers (bounded) to accompany prompt context.

### 4.4 UI Surfaces
- **Popup (`popup.html/js/css`)**: shows connection status and ten most recent runs pulled from background cache.
- **Options page**: edits server URL, token, project ID, and capture preferences (`chrome.storage.sync`).
- **DevTools panel**: lists runs, displays summary, build logs, and aggregated diffs for inspection.

## 5. Persistence & Artifacts
- SQLite database stores every `RunRecord`, including iteration history, log tails, patch metadata, and CLI output. File path configurable via `DATABASE_PATH` or `RUN_DB_PATH`.
- Mock agent fallback writes human-readable Markdown into `.update-this/runs/` to preserve prompt context when automated editing fails.
- `.gitignore` excludes generated SQLite files and server-side data directory.

## 6. Setup Instructions

### 6.1 Prerequisites
- Node.js 18+
- `pnpm` package manager (`npm install -g pnpm`)
- Git CLI in PATH (for patch application)
- Claude Code headless CLI (`claude` binary) configured with API credentials as described in [Claude documentation](https://docs.claude.com/en/docs/claude-code/headless)
- Chrome or Chromium-based browser supporting Manifest V3

### 6.2 Backend Setup
1. **Install dependencies**
   ```bash
   cd server
   pnpm install
   ```
2. **Configure environment** (examples shown with `.env` or shell export)
   ```bash
   export PORT=4000
   export AUTH_TOKEN="YOUR_SHARED_TOKEN"
   export CLAUDE_CODE_CMD="claude code --json --model claude-3-5-sonnet-20241022"
   export DATABASE_PATH="./data/update-this.sqlite"
   # Optional: export PROJECT_CONFIG_PATH=/path/to/projects.json
   ```
3. **Register a project** (once per repo – via API or config file)
   ```bash
   curl -X POST "http://localhost:4000/v1/projects" \
     -H "Authorization: Bearer $AUTH_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{
       "id": "my-next-app",
       "repoPath": "/abs/path/to/repo",
       "startCmd": "pnpm dev",
       "stopCmd": "pnpm stop",
       "workingDirectory": "/abs/path/to/repo",
       "healthUrl": "http://localhost:3000",
       "buildSuccessRegex": "compiled successfully",
       "maxIterations": 3
     }'
   ```
4. **Run the orchestrator**
   ```bash
   pnpm dev
   # or for production
   pnpm build
   pnpm start
   ```

### 6.3 Chrome Extension Setup
1. Navigate to `chrome://extensions` and enable **Developer mode**.
2. Click **Load unpacked** and choose the `extension/` directory.
3. Open the extension popup → click **Options** → enter:
   - Server URL (e.g. `http://localhost:4000`)
   - API token (matches `AUTH_TOKEN`)
   - Project ID configured earlier
   - Toggle screenshots / console log capture as desired.

### 6.4 Claude CLI Verification
- Ensure the `claude` binary is on PATH and `claude code --json --help` executes successfully.
- When using custom flags (e.g., organization or workspace), include them in `CLAUDE_CODE_CMD`.
- The CLI must emit a single JSON object containing unified diffs for the orchestrator to accept the run.

## 7. Usage Workflow
1. Start the orchestrator (`pnpm dev`) – confirm `/healthz` returns `{ status: "ok" }`.
2. Launch the target web application served by your local dev server.
3. Right-click an element → **Update this…**; describe the desired change in the modal.
4. Background worker submits run, attaches element screenshot (if enabled) and logs.
5. Review run progress via extension popup or DevTools panel. Successful runs list summaries, iterations, diff patches, and build log tails.
6. Apply diff manually (if not auto-applied) or inspect `.update-this/runs/` fallback when Claude fails.

## 8. Failure Handling & Troubleshooting
- **CLI errors**: run marked failed; check DevTools panel for rationale, inspect stderr logs in server output. Verify CLAUDE_CODE_CMD and CLI authentication.
- **Patch conflicts**: `git apply --3way` failure stops the run; resolve conflicts then re-run or adjust prompt.
- **Build never healthy**: controller logs tail into run; adjust `buildSuccessRegex` or `healthUrl`. Increase process timeout if necessary.
- **Auth issues**: ensure popup options include matching token; SSE uses `?token=` parameter appended automatically.
- **Database reset**: stop server, delete `./data/update-this.sqlite`, restart – history cleared.

## 9. Next Steps
- Extend DevTools panel with retry/rollback buttons and visual diff comparisons.
- Layer in Claude tool streaming (real-time status) or alternative agents via adapter pattern.
- Swap embedded SQLite for external Postgres/Prisma when multi-user scaling or analytics demand richer querying.
- Introduce integration tests (mock CLI + repo fixtures) to exercise orchestration loop end-to-end.

---
For additional context and future roadmap ideas, consult `SPEC.md` and `BACKGROUND.txt`.
