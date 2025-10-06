# Spec: “Update This” — Chrome → AI Code Agent → Build Orchestrator

## 0) Goal & Scope (MVP)

Enable a developer to right-click any element in a web app, choose **Update this…**, type a prompt (e.g., “Make this button green and add a loading spinner”), and have:

1. the element context + screenshot captured,
2. a backend agent (Claude Code) apply code changes in the project repo,
3. the dev/build process paused during edits, then restarted,
4. logs collected and summarized,
5. automatic re-attempts if the build fails (loop until success or limits).

> **Out of scope (MVP):** multi-tab orchestration, auth federation, multi-repo workspaces, and CI integration (tracked for Phase 2).

---

## 1) High-Level Architecture

**Client (Chrome Extension, MV3)**

* Content Script (CS): captures clicked element metadata, DOM snapshot, bounding box, computed styles, nearest component hints, live console logs.
* Background Service Worker (BG): owns context menu, permission checks, message routing, request signing, retry.
* (Optional) DevTools Panel: live stream logs, show diffs, allow manual “retry/fix” and rollback.

**Backend**

* API Gateway (HTTPS): receives prompt jobs, streams progress, secures uploads.
* Orchestrator (Job Runner): coordinates the Agent, VCS/Diff applier, and Build Controller; manages state machine.
* Agent (Claude Code “tools” wrapper): repo search/edit/patch, reason over logs, iterative repair loop.
* Build Controller: start/stop/restart project dev/build (e.g., `npm run dev`/`next dev`) with stdout/stderr capture.
* Artifact Store: screenshots, DOM context, logs, patches, summaries.
* DB: projects, prompts, runs, states, limits, audit.

**Data Flow (happy path)**

1. User right-clicks element → **Update this…**
2. CS gathers context & screenshot → BG posts **Create Prompt Run** to API.
3. Orchestrator pauses build (if running) → Agent edits code → Orchestrator restarts build → captures logs.
4. If build succeeds → return summary, diffs, and logs to extension.
5. If build fails → Agent iterates with logs until success or limit.

---

## 2) User Stories & Acceptance Criteria

* **US1: Trigger from page**

  * As a dev, I can right-click an element and choose **Update this…**.
  * AC: A modal appears to enter a prompt; the prompt is sent with element context & screenshot.

* **US2: Context fidelity**

  * AC: Payload includes robust selectors, DOM path, visible text, computed styles, bounding box, surrounding HTML snippet, and page URL.

* **US3: Screenshot accuracy**

  * AC: Server receives a PNG clipped to the element (with padding), plus a full-page thumbnail for reference.

* **US4: Build pause & resume**

  * AC: When a prompt run starts, build/dev server is gracefully stopped; after code edits, it’s restarted.

* **US5: Autorepair on failure**

  * AC: If restart/build logs indicate errors, the system re-invokes the Agent with logs up to **N** times (configurable), then surfaces failure details.

* **US6: Observability**

  * AC: Console logs (from the running page) and server build logs are attached to the run and summarized for the user.

* **US7: Safety**

  * AC: All changes are proposed/applied as diffs with a rollback link/download; no secrets are leaked in logs or prompts.

---

## 3) Chrome Extension (MV3) Specification

### 3.1 Manifest (key permissions)

```json
{
  "manifest_version": 3,
  "name": "Update This",
  "version": "0.1.0",
  "permissions": ["activeTab", "scripting", "contextMenus", "tabs", "storage"],
  "host_permissions": ["<all_urls>"],
  "background": { "service_worker": "bg.js" },
  "action": { "default_popup": "popup.html" },
  "content_scripts": [{
    "matches": ["<all_urls>"],
    "js": ["content.js"],
    "run_at": "document_idle"
  }],
  "devtools_page": "devtools.html",
  "icons": { "16": "icon16.png", "48": "icon48.png", "128": "icon128.png" }
}
```

### 3.2 Context menu

* BG registers: `chrome.contextMenus.create({ id:"update-this", title:"Update this…", contexts:["all"] })`.
* CS listens to `contextmenu` to cache **lastTarget** (DOM `Event.target` info) in memory.
* On menu click, BG sends `getElementContext` to CS; CS returns context for **lastTarget**.

### 3.3 Element context capture (CS)

* Fields:

  * `selectors`: best-effort unique CSS selector, short selector, XPath.
  * `domPath`: array of tag/ids/classes up to root.
  * `htmlSnippet`: outerHTML truncated with safe elision (~10–20 KB cap).
  * `textContent`: trimmed visible text (length-capped).
  * `computedStyles`: selected CSS properties relevant to layout & visuals (e.g., color, background, font, display, position).
  * `box`: boundingClientRect + scroll offsets + device pixel ratio.
  * `frameworkHints`: e.g., React: `data-reactroot`, displayName via optional React DevTools hook if available; Vue/Svelte hints when detectable.
  * `url`, `title`, `viewport` (w×h), `userAgent`.
* **Privacy guard:** never include input values from password/credit-card fields; redact obvious secrets.

### 3.4 Screenshot capture (CS)

* Use `chrome.tabs.captureVisibleTab` for a full-viewport bitmap; crop client-side to `box` (+ padding) via `OffscreenCanvas`, output PNG (limit size).
* Include both `elementPng` and `pagePngLowRes` (scaled).

### 3.5 Console log capture (CS)

* Inject a lightweight script that proxies `console.*` to `window.postMessage`; CS forwards to BG (throttled). Toggleable per tab.
* Attach last N log lines to the prompt payload; continue streaming during a run (optional).

### 3.6 UX

* Modal (HTML/CSS inside CS or a small React micro-UI injected):

  * Textarea for prompt, “Send”, “Cancel”.
  * Disclosure: “Sends code context & screenshots to your configured server.”
  * Progress toast: “Updating… (step X of Y)”
  * Result panel: summary, patch preview (unified diff), build status, “Apply/Undo”, “Download patch”, “Retry with note”.
* Options page: server URL, auth token, privacy toggles (e.g., capture console logs/screenshots).

---

## 4) Backend API & Data Contracts

### 4.1 Authentication

* Extension includes a user-scoped **Bearer** token (from Options).
* All endpoints require HTTPS + token.

### 4.2 Endpoints

* `POST /v1/runs`

  * Creates a new **Run** (job).
  * Body:

    ```json
    {
      "projectId": "uuid",
      "prompt": "Make the CTA button green and add loading state",
      "page": { "url": "...", "title": "...", "viewport": {"w":1440,"h":900}, "userAgent":"..." },
      "element": { "selectors": {...}, "domPath": [...], "htmlSnippet":"...", "textContent":"...", "computedStyles": {...}, "box": {...}, "frameworkHints": {...} },
      "artifacts": { "elementPng": "data:image/png;base64,...", "pagePngLowRes":"data:image/png;base64,..." },
      "consoleSample": ["log line 1", "warn ...", "error ..."],
      "clientMeta": { "extensionVersion":"0.1.0", "tabId": 123 }
    }
    ```
  * Response: `{ "runId":"uuid", "status":"queued" }`

* `GET /v1/runs/{runId}`

  * Returns status, step, summaries, artifacts links, diffs, build logs, iteration count.

* `GET /v1/runs/{runId}/stream` (SSE or WebSocket)

  * Server pushes step transitions, partial summaries, and tail logs.

* `POST /v1/runs/{runId}/apply`

  * (Optional) Apply or rollback a diff set if not already applied.

* `POST /v1/projects/{projectId}/build/{action}`

  * `action ∈ {start, stop, restart, status}` – for manual override/debug.

### 4.3 Run State Machine

`queued → preparing → build:stop → agent:edit → build:start → build:verify → (success | repair:iterate | failed:max-retries)`

* **Max iterations**: default 3 (configurable per project).
* **Time limits**: per edit loop (e.g., 90–180s agent compute budget).

### 4.4 Storage & Schemas (DB)

* `projects(id, name, repo_path, build_cmd, start_cmd, stop_cmd, env, created_at, updated_at)`
* `runs(id, project_id, prompt, status, current_step, iterations, created_at, updated_at)`
* `artifacts(id, run_id, type, url, bytes, created_at)` // screenshots, diffs, summaries
* `logs(id, run_id, source, chunk, ts)` // `source ∈ {build, console, agent}`
* `patches(id, run_id, file_path, diff, applied, created_at)`

---

## 5) Orchestrator & Build Controller

### 5.1 Build Controller

* Pluggable adapters:

  * **Dev server**: `start_cmd` (e.g., `npm run dev`), health probe (port/http check).
  * **Stop**: SIGINT/SIGTERM with grace period; force kill if needed.
  * **Restart**: stop → start → wait for health.
* Log capture:

  * STDOUT/STDERR tail to `logs` table and stream to client.
* File locks:

  * Ensure process fully stopped before file mutations (Windows compatibility considered).

### 5.2 Orchestrator Flow

1. **preparing**: hydrate repo workspace (ensure clean), fetch project config.
2. **build:stop**: stop dev server if running.
3. **agent:edit**:

   * Provide the Agent with:

     * Prompt text
     * Element context + screenshots
     * Recent console/build logs
     * Project structure (tree), key configs (package.json, next.config.js, etc.)
   * Receive proposed edits as diffs/patches; apply with safety checks.
4. **build:start**: start dev server.
5. **build:verify**:

   * Watch logs for success criteria (compiled successfully, listening on port X).
   * If errors, collect logs and transition to **repair:iterate**.
6. **repair:iterate**:

   * Re-prompt Agent with the exact failure logs + current diffs.
   * Repeat up to **N** iterations.
7. **success/failed**: persist summary & artifacts; notify client.

---

## 6) Agent (Claude Code) Tooling Contract

* **Tools exposed to the model** (guard-railed):

  * `read_file(path)`, `write_file(path, content)`, `apply_patch(unified_diff)`, `list_files(glob)`, `run_cmd(cmd, timeout)`.
  * **No network** beyond whitelisted registries (optional).
* **System prompt (sketch)**:

  * You are editing a web project given a UI element context and developer prompt.
  * Prefer minimal, targeted changes; preserve conventions.
  * After edits, ensure the project compiles and the UI change is plausibly implemented.
  * If build errors occur, read logs and fix precisely. Stop after solution or max attempts.
* **Inputs**: user prompt, element context, screenshots, project overview, last build/console logs.
* **Outputs**: diffs, rationale, testable verification steps, short summary.

---

## 7) Security, Privacy, Compliance

* **Transport & Auth**: HTTPS only, Bearer tokens (rotate in Options UI), short TTL.
* **Data minimization**: redact secrets from DOM; bound screenshot area; cap log sizes.
* **Workspace isolation**: per-project sandbox (e.g., temp clones); no cross-project file access.
* **Audit**: record all applied patches, who/when, and summaries.
* **Secrets**: .env values never sent to the model; mask in logs.
* **CCPA ready**: enable data export & deletion per user/project.

---

## 8) Non-Functional Requirements

* **Performance**: create run < 1s server-side; per iteration budget ≤ 3 min (config).
* **Reliability**: job queue with retry (idempotent `POST /runs` via client-generated `requestId`).
* **Scalability**: 1 queue per project to serialize edits; concurrency across projects.
* **Observability**: structured logs, metrics (runs, success rate, mean iterations), traces across steps.

---

## 9) Error Handling & Edge Cases

* **Element detached** between right-click and capture → CS re-queries via coordinates; if missing, prompt user to retry.
* **Large pages** → downscale page screenshot; always keep element crop native DPI.
* **Build never stops** → force kill after timeout; mark in run notes.
* **Port conflicts** on restart → auto-select fallback port or fix config via Agent.
* **Max iterations reached** → return failure with actionable summary and the last diffs.
* **Network loss** from extension → BG buffers console logs locally and re-uploads when back online (size-capped).

---

## 10) Configurability

Per **project**:

* `repo_path` or `repo_url` (if the server clones)
* `start_cmd`, `stop_cmd`, `health_url`, `build_success_regex`
* `max_iterations`, `agent_model`, `tool_limits`
* Ignore globs for search/patch (e.g., `node_modules/**`)

Per **user (extension Options)**:

* Server URL, token
* Include screenshots? Include console logs?
* Show diffs before apply (on/off)

---

## 11) Telemetry & UI Reporting

**Run Summary (returned to extension):**

```json
{
  "status": "success",
  "iterations": 2,
  "summary": "Updated Button component color and added a LoadingSpinner. Adjusted tests.",
  "patches": [{ "file": "components/Button.tsx", "diff": "..." }],
  "buildLogTail": ["ready - started server on 0.0.0.0:3000 ..."],
  "consoleHighlights": ["Warning: deprecated prop ..."],
  "artifacts": { "before": "...png", "after": "...png (optional)" }
}
```

* Extension displays summary + collapsible diffs with “Apply/Undo” if using staged mode.

---

## 12) Test Plan (MVP)

* **E2E Happy Path**: change button color + spinner on a Next.js demo app; build succeeds first try.
* **Repair Loop**: introduce a TypeScript error; verify 1–2 AI iterations fix and rebuild.
* **Selector Robustness**: nested element, dynamic IDs; ensure stable CSS selector generation.
* **Permissions**: confirm context menu present, screenshots captured, and no PII leakage.
* **Concurrency**: queue two prompts; ensure serialized runs per project.
* **Failure Surfaces**: network outage mid-run; show clear error & resume instructions.

---

## 13) Implementation Notes (pragmatic)

* **Tech choices (suggested)**:

  * Extension: TypeScript, MV3, Vite build, tiny React for the modal; strict CSP.
  * Backend: Node.js (NestJS/Express) + BullMQ (Redis) for runs; Prisma + Postgres; child_process for build; Anthropic SDK for Claude Code.
* **Diff application**: prefer `git apply --3way` to reduce conflicts; keep a branch per run.
* **Health check**: for Next.js, watch “compiled successfully” log line or probe `/_next/static/…` asset.
* **Heuristics to map element→code** (Agent aides):

  * Search repo for innerText, `data-testid`, `aria-label`, nearest CSS class; leverage source maps if available; scan component library usage; semantic code search embeddings (optional).

---

## 14) Deliverables

* Extension package (MV3) with Options page, BG, CS, DevTools panel.
* Backend service with:

  * `/v1/runs` API + SSE/WebSocket stream
  * Orchestrator + Build Controller + Agent tools
  * Postgres schema & migrations
* Admin/Config docs + Runbook (ports, env vars, operational limits).

---

## 15) Phase 2 (nice-to-have)

* Visual diff (before/after screenshot compare).
* CI integration to open PRs with summaries.
* Multi-tab/multi-frame support; SPA route change detection.
* Auth via OAuth device code flow.
* Fine-grained policy: paths the Agent may edit; max file size; test commands.

---

### Assumptions (made to move fast)

* The project can be run server-side (or mirrored) so the Build Controller has full control.
* It’s acceptable to pause dev server during edits to avoid partial recompiles.
* Sending element-cropped screenshots is permitted in your privacy posture.
* Anthropic “Claude Code” model supports tool-use with patch-level edits (we’ll wrap as tools).

If you want, I can turn this into a Jira-ready set of epics/stories and a JSON OpenAPI stub for the `/v1` endpoints.

