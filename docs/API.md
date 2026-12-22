# REST API Reference

Agents: start at [`AGENTS.md`](../AGENTS.md); the full read-order contract is in [`docs/AGENT_CONTEXT.md`](AGENT_CONTEXT.md).

Reference for the Wood Fired Tasks REST API. Covers the core
task/project/dependency/comment/WSJF/model surfaces; a few auxiliary routes
(e.g. `GET /api/v1/projects/:id/dependency-graph`, and the `/me`, `/auth`,
`/web` surfaces) are enumerated in [`docs/INTERFACES.md`](INTERFACES.md).

**Base URL:** `http://localhost:3000`

**API Version:** v1 (all endpoints under `/api/v1`)

## Authentication

All endpoints under `/api/v1` require authentication via a Personal Access Token (PAT) presented as the `Authorization: Bearer <pat>` header. The authenticated `/health/detailed` route also requires a Bearer PAT. In production, the Swagger UI (`/docs`, `/docs/json`) is gated — see [Production gating](#production-gating) below.

The only public, unauthenticated endpoint is `/health` (minimal liveness probe).

Mint a PAT via the web UI (`/me`), `tasks login` (OIDC device flow), or `tasks db mint-token` (headless bootstrap). A token from `tasks login` has the `read` and `write` scopes and expires after 90 days. PAT values start with `wft_pat_`. See [SETUP.md](SETUP.md) for the full minting and bootstrap flow.

### Example Request

```bash
curl -H "Authorization: Bearer wft_pat_your-token-here" \
  http://localhost:3000/api/v1/tasks
```

### Unauthorized Response

If the token is missing or invalid, you'll receive a 401 error:

```json
{
  "error": "UNAUTHORIZED",
  "message": "Missing or invalid Authorization header. Provide a Bearer PAT."
}
```

or

```json
{
  "error": "UNAUTHORIZED",
  "message": "Invalid token."
}
```

[IMPORTANT] At least one valid PAT must exist for the server to be usable. PATs are minted and revoked at runtime (web `/me`, `tasks login`, or `tasks db mint-token`) — there is no static key list in the environment and no "auth disabled" fallback mode.

### Scopes and project binding

PAT scopes are **enforced**. Every authenticated route declares a required tier from the closed taxonomy `read < write < admin` (`src/schemas/pat-scope.schema.ts`); a higher tier satisfies a lower one. As a rule, reads require `read`, mutations require `write`, and minting a token (`POST /api/v1/me/tokens`) and the audit trail (`GET /api/v1/audit-events`) require `admin`. `DELETE /api/v1/me/tokens/active` requires only `read`, so a token can always revoke itself whatever its scopes; it cannot revoke any other token.

- A PAT whose scopes are empty (or contain no recognised tier — tokens minted before the taxonomy existed) is treated as **full-tier**.
- Session-cookie (OIDC) requests carry no PAT scope restriction and are unaffected.
- Unknown scope strings (e.g. `reader`) are rejected at mint time with `400 VALIDATION_ERROR` (`details.invalidScopes`).

A PAT may also be **bound to one project**: pass an optional `projectId` when minting via `POST /api/v1/me/tokens` (session-authenticated; body `{ "name": "...", "scopes": ["write"], "projectId": 7 }`). A non-existent project is rejected at mint time with `400 VALIDATION_ERROR` (`details.invalidProjectId`). A bound token may only touch that project — including routes that reach it indirectly through a task id — and is refused on cross-project routes (e.g. `GET`/`POST /api/v1/projects`, `PUT /api/v1/settings/model-policy`, `GET /api/v1/audit-events`). Omitting `projectId` mints an unbound token (the default; `tasks db mint-token` always mints unbound tokens). Deleting the bound project also deletes the token.

### Forbidden Responses

An authenticated request that fails authorization receives `403`. Tier is checked before project binding:

```json
{
  "error": "insufficient_scope",
  "message": "This endpoint requires the 'write' scope."
}
```

```json
{
  "error": "project_scope_denied",
  "message": "This token is restricted to project 7."
}
```

The stdio MCP server applies the same tier check to its mutating tools (e.g. `create_task`/`update_task` need `write`; `delete_task`/`delete_project`/`delete_comment`/`set_model_defaults` need `admin`) based on the PAT in `WFT_API_KEY`.

## Error Handling

The API uses standard HTTP status codes and returns error details in JSON format.

### Common Status Codes

| Code | Meaning |
|------|---------|
| 200 | Success |
| 201 | Created |
| 204 | No Content (successful deletion) |
| 400 | Bad Request (validation error) |
| 401 | Unauthorized (missing or invalid Bearer PAT) |
| 403 | Forbidden (PAT lacks the route's required scope, or is bound to a different project) |
| 404 | Not Found |
| 409 | Conflict (claim already taken, invalid state transition) |
| 422 | Business rule violation (`BUSINESS_RULE_VIOLATION`), e.g. a write into an archived project |
| 500 | Internal Server Error |

### Error Response Format

```json
{
  "error": "ERROR_CODE",
  "message": "Human-readable error message"
}
```

### Validation Errors

For validation errors (400), the API uses Zod schemas and returns detailed error information:

```json
{
  "error": "VALIDATION_ERROR",
  "message": "Validation failed",
  "details": [
    {
      "path": ["title"],
      "message": "Title is required"
    }
  ]
}
```

### Business rule violations (422)

A request that is valid but breaks a rule is answered `422` with
`error: "BUSINESS_RULE_VIOLATION"`. The message opens with a stable code where
there is one, and some refusals also carry `details`:

| Message opens with | When | `details` |
|--------------------|------|-----------|
| `project_archived:` | Any write into an archived project (see [Archived projects](#archived-projects)) | — |
| `project_has_unfinished_tasks:` | Archiving a project that still has unfinished tasks, without `force` | `{ code, total, counts: { open, in_progress, blocked, backlogged } }` |

```json
{
  "error": "BUSINESS_RULE_VIOLATION",
  "message": "project_has_unfinished_tasks: project 7 has 3 unfinished tasks (open: 2, in_progress: 0, blocked: 1, backlogged: 0); finish or close them, or archive with force: true and a reason",
  "details": {
    "code": "project_has_unfinished_tasks",
    "total": 3,
    "counts": { "open": 2, "in_progress": 0, "blocked": 1, "backlogged": 0 }
  }
}
```

## Paginated list shape

All authenticated list endpoints (`GET /api/v1/tasks`, `GET /api/v1/projects`, `GET /api/v1/tasks/:id/subtasks`, `GET /api/v1/tasks/:id/comments`) return a paginated envelope rather than a bare array:

```json
{
  "data": [ /* array of items for this page */ ],
  "total": 137,
  "limit": 50,
  "offset": 0
}
```

| Field | Type | Meaning |
|-------|------|---------|
| `data` | array | Items for the current page. |
| `total` | number | Total matching rows across the full result set (independent of `limit`/`offset`). |
| `limit` | number | Effective page size (default `50`, max `500`). |
| `offset` | number | Effective offset (default `0`). |

**Bounds:**
- `limit` must be `1 <= limit <= 500`; values outside that range return `400 VALIDATION_ERROR`.
- `offset` must be `>= 0`; negative values return `400 VALIDATION_ERROR`.
- Paginate by advancing `offset` in `limit`-sized steps until `offset + data.length >= total`.

[NOTE] This is a breaking change for raw-array clients that predate the pagination rollout (task #192, commit `ee72306`). The CLI and MCP layers unwrap the envelope transparently and fall back to bare-array parsing for older servers; direct HTTP consumers must read `data` to access items.

## Health Endpoints

There are two health routes. `/health` is the public liveness probe; `/health/detailed` is an authenticated diagnostic endpoint that exposes component status and runtime statistics.

### GET /health

Minimal public health check. Pings the database (the only critical check on the public endpoint) and returns a fixed minimal payload so unauthenticated probes cannot fingerprint the deployment.

**Authentication:** None (public endpoint)

**Response:** 200 OK

```json
{
  "status": "healthy",
  "timestamp": "2026-02-14T12:00:00.000Z",
  "version": "1.0.0"
}
```

**Response:** 503 Service Unavailable (database ping failed) — same shape, with `status: "unhealthy"`.

**Example:**

```bash
curl http://localhost:3000/health
```

[NOTE] This endpoint deliberately omits component checks, SSE client counts, uptime, and event-bus statistics — those previously lived on `/health` and have moved to the authenticated `/health/detailed` route below so they are not exposed to unauthenticated callers. The public route is also allow-listed from global rate limiting so liveness/readiness probes never consume the request budget.

### GET /health/detailed

Authenticated diagnostic health check. Returns component-level status and runtime statistics for the database, the in-process event bus, and the SSE manager.

**Authentication:** Required (`Authorization: Bearer <pat>` header). Returns 401 if the token is missing or invalid.

**Response:** 200 OK

```json
{
  "status": "healthy",
  "timestamp": "2026-02-14T12:00:00.000Z",
  "version": "1.0.0",
  "checks": {
    "database": "ok",
    "eventBus": "ok",
    "sseManager": "ok"
  },
  "stats": {
    "eventBus": { "listenerCount": 8 },
    "sseManager": { "clientCount": 0, "uptime": 12345 }
  }
}
```

Field semantics:

| Field | Values | Meaning |
|-------|--------|---------|
| `database.projects` | number | Every project, archived ones included (an upgrade fingerprint to compare across a deploy). |
| `database.archived_projects` | number | How many of those projects are archived. |
| `checks.database` | `ok` \| `failed` | `SELECT 1` against the SQLite database succeeded or threw. |
| `checks.eventBus` | `ok` \| `degraded` \| `unknown` | In-process event bus liveness. |
| `checks.sseManager` | `ok` \| `degraded` \| `unknown` | SSE fan-out manager liveness. |
| `stats.eventBus.listenerCount` | number | Currently-subscribed listener count. |
| `stats.sseManager.clientCount` | number | Live SSE client connections. |
| `stats.sseManager.uptime` | number | SSE manager uptime in milliseconds. |

**Response:** 503 Service Unavailable (database ping failed) — same shape, with `status: "unhealthy"` and `checks.database: "failed"`.

**Example:**

```bash
curl http://localhost:3000/health/detailed \
  -H "Authorization: Bearer wft_pat_your-token"
```

[NOTE] `/health/detailed` is **not** gated off in production — it remains available behind a Bearer PAT so operators have a single uniform authenticated probe across environments. Only the unauthenticated `/health` route is intentionally minimal.

## Project Endpoints

Project writes accept `git`, `none`, or `auto` for `scm.backend`. Reads preserve legacy `perforce` charters. Omit `scm` to keep a charter or set it to `null` to clear it.

### POST /api/v1/projects

Create a new project.

**Request Body:**

```json
{
  "name": "string (required, max 100 chars)",
  "description": "string (optional, max 1000 chars)",
  "value_charter": "ValueCharter object (optional) — see Value charter below",
  "model_policy": "ModelPolicy | null (optional) — per-project model routing; see Models & model-policy Endpoints"
}
```

**Response:** 201 Created

```json
{
  "id": 1,
  "name": "My Project",
  "description": "Project description",
  "value_charter": null,
  "created_at": "2026-02-14T12:00:00.000Z",
  "updated_at": "2026-02-14T12:00:00.000Z"
}
```

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/projects \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{"name": "My Project", "description": "A test project"}'
```

[NOTE] `value_charter` is the per-project reference frame for WSJF Business-Value scoring (see [WSJF Endpoints](#wsjf-endpoints)). It is optional and defaults to `null`; projects with no charter behave exactly as before, sorting by `priority` then age. The field shape is documented under [Value charter](#value-charter).

[NOTE] `model_policy` is the optional per-project model-routing policy for the **Configurable Task Models** layer. It is accepted on create/update, returned on every project response, and `null` when unset (the global default from `GET /settings/model-policy` applies instead). See [Models & model-policy Endpoints](#models--model-policy-endpoints) for the shape and the resolver route.

### GET /api/v1/projects

List projects (paginated). Returns the envelope `{ data, total, limit, offset }` — see [Paginated list shape](#paginated-list-shape).

**Query Parameters (all optional):**

| Parameter | Type | Description |
|-----------|------|-------------|
| limit | number | Page size, default 50, max 500 |
| offset | number | Pagination offset, default 0 |
| archived | string | `exclude` (default: archived projects are omitted), `include` or `only`. `total` counts the filtered set. |

**Response:** 200 OK

```json
{
  "data": [
    {
      "id": 1,
      "name": "Project Alpha",
      "description": "First project",
      "created_at": "2026-02-14T12:00:00.000Z",
      "updated_at": "2026-02-14T12:00:00.000Z"
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

**Examples:**

```bash
# First page (default limit 50)
curl http://localhost:3000/api/v1/projects \
  -H "Authorization: Bearer wft_pat_your-token"

# Second page of 25
curl "http://localhost:3000/api/v1/projects?limit=25&offset=25" \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/projects/:id

Get a project by ID.

**Response:** 200 OK

```json
{
  "id": 1,
  "name": "Project Alpha",
  "description": "First project",
  "created_at": "2026-02-14T12:00:00.000Z",
  "updated_at": "2026-02-14T12:00:00.000Z"
}
```

**Example:**

```bash
curl http://localhost:3000/api/v1/projects/1 \
  -H "Authorization: Bearer wft_pat_your-token"
```

### PUT /api/v1/projects/:id

Update a project. All fields are optional (partial update).

**Request Body:**

```json
{
  "name": "string (optional, max 100 chars)",
  "description": "string (optional, max 1000 chars)",
  "value_charter": "ValueCharter object (optional) — see Value charter below",
  "model_policy": "ModelPolicy | null (optional) — per-project model routing; see Models & model-policy Endpoints"
}
```

The CLI `tasks project-set-models <id>` command merges a partial `model_policy` through this route.

**Response:** 200 OK

```json
{
  "id": 1,
  "name": "Updated Project Name",
  "description": "Updated description",
  "value_charter": null,
  "created_at": "2026-02-14T12:00:00.000Z",
  "updated_at": "2026-02-14T13:00:00.000Z"
}
```

**Example:**

```bash
curl -X PUT http://localhost:3000/api/v1/projects/1 \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{"name": "Updated Name"}'
```

[NOTE] Setting `value_charter` here bumps the charter's `interview_version` and snapshots the prior charter into `project_charter_history` (readable via [`GET /api/v1/projects/:id/charter-history`](#get-apiv1projectsidcharter-history)). See [Value charter](#value-charter) for the field shape.

### DELETE /api/v1/projects/:id

Delete a project after transactionally validating its entire task hierarchy. Invalid or oversized trees, including links that would cascade into another project, are refused without data changes or change events. The validation budget is 10,000 tasks and 100 parent links per path; existing records are never repaired. Successful `project.deleted` notifications carry the captured project after outer commit. Security attempt auditing is unchanged.

**Response:** 204 No Content

**Example:**

```bash
curl -X DELETE http://localhost:3000/api/v1/projects/1 \
  -H "Authorization: Bearer wft_pat_your-token"
```

### Archived projects

A finished project can be **archived** instead of deleted, and unarchived at
any time. Design of record:
[project-archived-state.md](design/project-archived-state.md).

- **Fields.** Every project response carries `archived` (boolean),
  `archived_at` (ISO timestamp), `archived_by` (the caller who archived it,
  never taken from the request body) and `archive_reason`; the last three are
  `null` on a project that is not archived.
- **Read-only.** Creating, updating, claiming or deleting a task, adding or
  removing a dependency where either task is in an archived project,
  `POST /projects/:id/rescore`, WSJF score writes and `PUT /projects/:id` are
  all refused with `422` and a message opening `project_archived:`. Reads by
  id keep working, comments can still be added, and the project can still be
  deleted.
- **Listings.** `GET /projects` and `GET /tasks` (without `project_id`) omit
  archived projects unless `archived=include` or `archived=only`.
  `GET /tasks?project_id=N` returns an archived project's tasks.
  `GET /tasks/completion-report` counts archived projects' tasks.
- **Events.** `project.archived` and `project.unarchived` (with the full
  project) on the [event stream](#get-apiv1events); `project.updated` is not
  sent for either.
- **Scope.** Both routes need the `write` scope; a token bound to a project
  may archive or unarchive only that project.

### POST /api/v1/projects/:id/archive

Archive a project. Archiving an already archived project returns it unchanged
(200, no event): the first archive's time, actor and reason are kept.

**Request Body (optional):**

```json
{
  "reason": "string (optional, 1-500 chars after trimming; required with force)",
  "force": "boolean (optional)"
}
```

While any task is `open`, `in_progress`, `blocked` or `backlogged`, the archive
is refused unless `force: true` is sent with a `reason`. A forced archive does
not change any task's status.

**Responses:**

| Status | When |
|--------|------|
| 200 | Archived (or already archived); body is the project |
| 400 | Invalid id or body; `force: true` without a `reason` (the message contains `archive_reason_required`); a whitespace-only `reason` |
| 403 | The token lacks `write`, or is bound to a different project |
| 404 | No project with this id |
| 422 | `project_has_unfinished_tasks`, with the counts in `details` (see [Business rule violations](#business-rule-violations-422)) |

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/projects/7/archive \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{"force": true, "reason": "Superseded by project 9"}'
```

### POST /api/v1/projects/:id/unarchive

Return an archived project to normal use. No request body.

**Response:** 200 OK: the project (with `archived: false` and the three
archive fields `null`) plus `"reevaluation_failed_task_ids": []`.

While a project is archived the workflow cascade skips its tasks, so the
unarchive then re-evaluates it once: `blocked` tasks whose blockers are all
`done` become `open`, and open or in-progress parents whose children are all `done` are
completed (`source: "workflow"`, usual events). Each task is re-evaluated on
its own; `reevaluation_failed_task_ids` names those that kept their old state
(empty on a clean pass). A response **without** the field (an older server)
means "unknown", not "nothing failed".

Unarchiving a project that is not archived returns it unchanged, sends no
event and does **not** re-run the pass: it only retries tasks that failed
earlier **in this server process**, or finishes a pass that a thrown candidate
query left unfinished. That throw answers the first unarchive with a 5xx
although the unarchive has committed; the next unarchive finishes the pass.
After a restart nothing is remembered; archive and unarchive again instead.
Project names stay unique while archived. Full rules:
[design §2.4](design/project-archived-state.md#24-unarchive).

| Status | When |
|--------|------|
| 200 | Unarchived (or not archived) |
| 400 | Invalid id |
| 403 | The token lacks `write`, or is bound to a different project |
| 404 | No project with this id |

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/projects/7/unarchive \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/projects/:id/topology

Classify a project as `FLAT` (parallelizable, `/tasks:loop`), `DAG` (wave-by-wave parallel dispatch, `/tasks:loop-dag`), or `DAG_CYCLIC` (BLOCKED) based on its `task_dependencies` graph (parent/child taxonomy edges are excluded). Delegates to `TopologyService.classify`; backs the `topology_check` MCP tool (including the remote MCP proxy).

**Response:** 200 OK — the body IS the `TopologyReport`.

```json
{
  "topology": "DAG",
  "edges": [
    { "from": 1, "to": 2 }
  ],
  "roots": [1],
  "leaves": [2],
  "advisory": "/tasks:loop-dag"
}
```

- `topology`: one of `FLAT`, `DAG`, `DAG_CYCLIC`.
- `edges`: `{ from, to }` rows where `from` blocks `to`.
- `roots`: task IDs with zero in-degree (sorted ascending).
- `leaves`: task IDs with zero out-degree (sorted ascending).
- `advisory`: one of `/tasks:loop`, `/tasks:loop-dag`, `BLOCKED`.

**Response:** 404 Not Found — project does not exist (ProblemDetails body).

**Example:**

```bash
curl http://localhost:3000/api/v1/projects/1/topology \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/projects/:id/resolve-model

Resolve the model for a pipeline role. Delegates to `ModelPolicyService.resolveModel(projectId, role, taskId?)` (project policy ?? global default, per-slot merge, jobSize→category routing when `task_id` is supplied). The body IS the resolver output **verbatim** — identical to the stdio/remote `resolve_model` MCP tool: `{ "model": "<id>" }`, `{ "model": "auto" }`, or a bare `null` (inherit). Read-only. Query: `role` (required, `execution|validation|planning`); `task_id` (optional positive int → routes by the task's WSJF power category). **Response:** 200 OK — the resolver output; 404 — project does not exist.

## Models & model-policy Endpoints

The **Configurable Task Models** layer exposes runtime model discovery and the database-wide default `ModelPolicy` over REST so the remote MCP proxy, the dashboard, and the [`/tasks:set-models`](#configurable-models) interview can read/write policy without a stdio MCP connection. Per-project policy rides on the project routes (`model_policy`); the global default lives here; resolution is `GET /projects/:id/resolve-model` above.

A `ModelPolicy` is a per-role (`execution | validation | planning`) object; each role may carry `byCategory` (one of the six power categories `minimal | light | moderate | strong | heavy | maximum` → a model ref), a `default` ref, and — for `planning` — a single `constant` ref. A model ref is a catalog model id or the `auto` sentinel.

### GET /api/v1/models

List the runtime-discovered Claude model catalog (Anthropic Models API, TTL-cached, static fallback when offline / no `ANTHROPIC_API_KEY`). Body is `{ models, stale }` — identical to the stdio `list_models` MCP tool; `stale: true` means the static fallback was served. NEVER throws; always 200.

```json
{ "models": [ { "id": "claude-opus-4-1", "display_name": "Claude Opus 4.1", "family": "opus", "created_at": "2025-08-05" } ], "stale": false }
```

### GET /api/v1/settings/model-policy

Get the database-wide model-policy default (`app_settings.model_policy_default`). **Response:** 200 OK — the stored `ModelPolicy`, or `null` when no default is configured.

### PUT /api/v1/settings/model-policy

Set (or, with a `null` body, clear) the database-wide model-policy default. Body is a `ModelPolicy` (or `null`); an invalid shape is rejected with **400** at the boundary. The 200 body echoes the persisted policy back.

## Task Endpoints

### POST /api/v1/tasks

Create a new task.

[IMPORTANT] The `status` field is NOT included in the request body. New tasks always start with status `open`.

[NOTE] When the project has a value charter, the four WSJF components may be auto-populated at task creation. WSJF fields are not set directly through this endpoint's request body — read and override them through the [WSJF Endpoints](#wsjf-endpoints) below.

**Request Body:**

```json
{
  "title": "string (required, max 255 chars)",
  "description": "string (optional, max 5000 chars)",
  "priority": "low|medium|high|urgent (optional, default: medium)",
  "project_id": "number (required, positive integer)",
  "parent_task_id": "number (optional, positive integer for subtasks)",
  "estimated_minutes": "number (optional, 0-10080)",
  "assignee": "string (optional, max 100 chars)",
  "created_by": "string (required, max 100 chars)",
  "due_date": "string (optional, ISO8601 format)",
  "tags": ["array of strings (optional, max 20 tags, each max 50 chars)"]
}
```

**Response:** 201 Created

```json
{
  "id": 42,
  "title": "Implement authentication",
  "description": "Add JWT authentication to API",
  "status": "open",
  "priority": "high",
  "project_id": 1,
  "parent_task_id": null,
  "estimated_minutes": 240,
  "assignee": "alice",
  "created_by": "bob",
  "due_date": "2026-02-20T00:00:00.000Z",
  "created_at": "2026-02-14T12:00:00.000Z",
  "updated_at": "2026-02-14T12:00:00.000Z",
  "tags": ["backend", "security"]
}
```

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/tasks \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{
    "title": "Fix login bug",
    "priority": "high",
    "project_id": 1,
    "created_by": "alice",
    "tags": ["bug", "urgent"]
  }'
```

### GET /api/v1/tasks

List tasks with optional filters (paginated). Returns the envelope `{ data, total, limit, offset }` — see [Paginated list shape](#paginated-list-shape).

**Query Parameters (all optional):**

| Parameter | Type | Description |
|-----------|------|-------------|
| project_id | number | Filter by project ID |
| status | string | Filter by status (open, in_progress, done, closed, blocked) |
| assignee | string | Filter by assignee name |
| tags | string | Filter by tags (comma-separated) |
| due_before | string | Tasks due before date (ISO8601) |
| due_after | string | Tasks due after date (ISO8601) |
| updated_before | string | Tasks last updated before date (ISO8601) |
| updated_after | string | Tasks last updated after date (ISO8601) |
| search | string | Search in title and description (max 200 chars, max 32 terms) |
| archived | string | Without `project_id`: `exclude` (default: tasks of archived projects are omitted), `include` or `only`. With `project_id` the project's tasks are returned whether it is archived or not. |
| limit | number | Page size, default 50, max 500 |
| offset | number | Pagination offset, default 0 |

**Response:** 200 OK

```json
{
  "data": [
    {
      "id": 42,
      "title": "Implement authentication",
      "description": "Add JWT authentication to API",
      "status": "in_progress",
      "priority": "high",
      "project_id": 1,
      "parent_task_id": null,
      "estimated_minutes": 240,
      "assignee": "alice",
      "created_by": "bob",
      "due_date": "2026-02-20T00:00:00.000Z",
      "created_at": "2026-02-14T12:00:00.000Z",
      "updated_at": "2026-02-14T13:00:00.000Z",
      "tags": ["backend", "security"]
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

[NOTE] Requests with `limit > 500` or `offset < 0` are rejected with `400 VALIDATION_ERROR`.

**Examples:**

```bash
# First page (default limit 50)
curl http://localhost:3000/api/v1/tasks \
  -H "Authorization: Bearer wft_pat_your-token"

# Second page of 25
curl "http://localhost:3000/api/v1/tasks?limit=25&offset=25" \
  -H "Authorization: Bearer wft_pat_your-token"

# Tasks for project 1
curl "http://localhost:3000/api/v1/tasks?project_id=1" \
  -H "Authorization: Bearer wft_pat_your-token"

# Open tasks assigned to alice
curl "http://localhost:3000/api/v1/tasks?status=open&assignee=alice" \
  -H "Authorization: Bearer wft_pat_your-token"

# Search for authentication tasks
curl "http://localhost:3000/api/v1/tasks?search=authentication" \
  -H "Authorization: Bearer wft_pat_your-token"

# Tasks with bug tag
curl "http://localhost:3000/api/v1/tasks?tags=bug" \
  -H "Authorization: Bearer wft_pat_your-token"

# Tasks updated since a given timestamp (incremental sync)
curl "http://localhost:3000/api/v1/tasks?updated_after=2026-01-01T00:00:00Z" \
  -H "Authorization: Bearer wft_pat_your-token"

# Tasks updated within a window
curl "http://localhost:3000/api/v1/tasks?updated_after=2026-01-01T00:00:00Z&updated_before=2026-02-01T00:00:00Z" \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/tasks/:id

Get a task by ID.

**Response:** 200 OK

```json
{
  "id": 42,
  "title": "Implement authentication",
  "description": "Add JWT authentication to API",
  "status": "in_progress",
  "priority": "high",
  "project_id": 1,
  "parent_task_id": null,
  "estimated_minutes": 240,
  "assignee": "alice",
  "created_by": "bob",
  "due_date": "2026-02-20T00:00:00.000Z",
  "created_at": "2026-02-14T12:00:00.000Z",
  "updated_at": "2026-02-14T13:00:00.000Z",
  "tags": ["backend", "security"]
}
```

**Example:**

```bash
curl http://localhost:3000/api/v1/tasks/42 \
  -H "Authorization: Bearer wft_pat_your-token"
```

### PUT /api/v1/tasks/:id

Update a task. All fields are optional (partial update). Parent links are validated against the stored project, including every retained child beyond list pages: the parent must exist in that project, must not be the task or a descendant, and must have an acyclic, terminating ancestor path of at most 100 links. Omit `parent_task_id` to retain it or pass `null` to clear it; valid reparenting preserves children. Create shares parent-path validation against its requested project and checks retained children of the allocated id before commit. Reparenting validates the deepest retained descendant against the same 100-link limit; retained subtrees are limited to 10,000 tasks. No project-move field is added; existing unknown-field handling and security attempt auditing are unchanged. Invalid hierarchies are refused atomically without task changes or change events.

[IMPORTANT] Status transitions are validated. See the status transitions table in README.md for allowed transitions.

**Request Body:**

```json
{
  "title": "string (optional, max 255 chars)",
  "description": "string (optional, max 5000 chars)",
  "status": "open|in_progress|done|closed|blocked (optional)",
  "priority": "low|medium|high|urgent (optional)",
  "parent_task_id": "number (optional, positive integer)",
  "estimated_minutes": "number (optional, 0-10080)",
  "assignee": "string (optional, max 100 chars)",
  "due_date": "string (optional, ISO8601 format)",
  "tags": ["array of strings (optional, max 20 tags, each max 50 chars)"],
  "blocked_by": ["array of task IDs (optional, 1-50; ONLY valid with status: 'blocked')"]
}
```

[NOTE] **Atomic block-with-dependency (task #1004):** pass `blocked_by: [taskIds]`
with `status: "blocked"` to add the blocking dependency edge(s) and flip the status
in ONE transaction (all-or-nothing — a nonexistent blocker, self-reference, or cycle
rolls the whole call back; already-existing edges are skipped). `blocked_by` without
`status: "blocked"` is rejected. Without an edge a blocked task never auto-unblocks
(the `blocked -> open` workflow transition fires only off a dependency edge).

**Response:** 200 OK

```json
{
  "id": 42,
  "title": "Implement authentication",
  "description": "Add JWT authentication to API",
  "status": "done",
  "priority": "high",
  "project_id": 1,
  "parent_task_id": null,
  "estimated_minutes": 240,
  "assignee": "alice",
  "created_by": "bob",
  "due_date": "2026-02-20T00:00:00.000Z",
  "created_at": "2026-02-14T12:00:00.000Z",
  "updated_at": "2026-02-14T15:00:00.000Z",
  "tags": ["backend", "security"]
}
```

**Example:**

```bash
curl -X PUT http://localhost:3000/api/v1/tasks/42 \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{"status": "done"}'
```

### DELETE /api/v1/tasks/:id

Delete a task after validating its complete descendant cascade. Valid trees retain existing cascade behavior. Malformed trees (including cycles and cross-project links), ancestor paths over 100 links, descendant depth over 100, or cascades exceeding 10,000 tasks are refused atomically without repairing or detaching records. Successful change notifications follow the managed outer commit; `task.deleted` carries the captured task row. Refusals and failed writes publish no change; security attempt auditing is unchanged.

**Response:** 204 No Content

**Example:**

```bash
curl -X DELETE http://localhost:3000/api/v1/tasks/42 \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/tasks/:id/subtasks

Get subtasks (children) of a parent task (paginated). Returns the envelope `{ data, total, limit, offset }` — see [Paginated list shape](#paginated-list-shape).

**Query Parameters (all optional):**

| Parameter | Type | Description |
|-----------|------|-------------|
| limit | number | Page size, default 50, max 500 |
| offset | number | Pagination offset, default 0 |

**Response:** 200 OK

```json
{
  "data": [
    {
      "id": 43,
      "title": "Subtask 1",
      "description": "First subtask",
      "status": "open",
      "priority": "medium",
      "project_id": 1,
      "parent_task_id": 42,
      "estimated_minutes": 60,
      "assignee": "alice",
      "created_by": "bob",
      "due_date": null,
      "created_at": "2026-02-14T12:00:00.000Z",
      "updated_at": "2026-02-14T12:00:00.000Z",
      "tags": []
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0
}
```

**Example:**

```bash
curl http://localhost:3000/api/v1/tasks/42/subtasks \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/tasks/completion-report

Dashboard report of tasks completed (`status=done`) within a time interval.
Supply **either** `days` (trailing window, 1-365) **or** both `start` and `end`
ISO8601 timestamps. Optional `project_id` and `assignee` filters narrow results.

**Query parameters:**

- `days` (optional, integer 1-365) — trailing window from now
- `start` (optional, ISO8601) — required with `end`
- `end` (optional, ISO8601) — required with `start`; must be `>= start`
- `project_id` (optional, positive integer) — filter by project
- `assignee` (optional, 1-100 chars) — filter by assignee

You must supply either `days` or both `start` and `end`. Mixing forms is
rejected with HTTP 400.

**Response:** 200 OK

```json
{
  "range": { "start": "2026-04-21T00:00:00.000Z", "end": "2026-05-21T00:00:00.000Z" },
  "total": 12,
  "rows": [
    {
      "id": 42,
      "title": "Ship completion report",
      "project_id": 1,
      "assignee": "alice",
      "priority": "high",
      "created_at": "2026-05-19T09:00:00.000Z",
      "completed_at": "2026-05-21T14:00:00.000Z",
      "time_to_complete_seconds": 190800
    }
  ],
  "by_project":   [{ "project_id": 1, "count": 8 }],
  "by_assignee":  [{ "assignee": "alice", "count": 5 }],
  "by_priority":  [{ "priority": "high", "count": 6 }],
  "daily_throughput": [{ "date": "2026-05-21", "count": 3 }]
}
```

**Examples:**

```bash
# Trailing 7 days
curl 'http://localhost:3000/api/v1/tasks/completion-report?days=7' \
  -H "Authorization: Bearer wft_pat_your-token"

# Explicit window, filtered by assignee
curl 'http://localhost:3000/api/v1/tasks/completion-report?start=2026-05-01T00:00:00Z&end=2026-05-21T23:59:59Z&assignee=alice' \
  -H "Authorization: Bearer wft_pat_your-token"
```

## Comment Endpoints

Comments are nested under tasks at `/api/v1/tasks/:id/comments`.

### POST /api/v1/tasks/:id/comments

Add a comment to a task.

**Request Body:**

```json
{
  "author": "string (required, max 100 chars)",
  "content": "string (required, max 5000 chars)"
}
```

**Response:** 201 Created

```json
{
  "id": 1,
  "task_id": 42,
  "author": "alice",
  "content": "This looks good, approved!",
  "created_at": "2026-02-14T12:00:00.000Z",
  "updated_at": null
}
```

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/tasks/42/comments \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{"author": "alice", "content": "Great progress!"}'
```

### GET /api/v1/tasks/:id/comments

Get comments for a task in chronological order (paginated). Returns the envelope `{ data, total, limit, offset }` — see [Paginated list shape](#paginated-list-shape).

**Query Parameters (all optional):**

| Parameter | Type | Description |
|-----------|------|-------------|
| limit | number | Page size, default 50, max 500 |
| offset | number | Pagination offset, default 0 |

**Response:** 200 OK

```json
{
  "data": [
    {
      "id": 1,
      "task_id": 42,
      "author": "alice",
      "content": "This looks good, approved!",
      "created_at": "2026-02-14T12:00:00.000Z",
      "updated_at": null
    },
    {
      "id": 2,
      "task_id": 42,
      "author": "bob",
      "content": "Thanks for the review!",
      "created_at": "2026-02-14T12:05:00.000Z",
      "updated_at": null
    }
  ],
  "total": 2,
  "limit": 50,
  "offset": 0
}
```

**Example:**

```bash
curl http://localhost:3000/api/v1/tasks/42/comments \
  -H "Authorization: Bearer wft_pat_your-token"
```

### DELETE /api/v1/tasks/:id/comments/:commentId

Delete a comment.

**Response:** 204 No Content

**Example:**

```bash
curl -X DELETE http://localhost:3000/api/v1/tasks/42/comments/1 \
  -H "Authorization: Bearer wft_pat_your-token"
```

## Dependency Endpoints

Dependencies are nested under tasks at `/api/v1/tasks/:id/dependencies`.

A dependency relationship means "task :id blocks task :blocksTaskId".

### POST /api/v1/tasks/:id/dependencies

Add a dependency relationship (this task blocks another task).

**Request Body:**

```json
{
  "blocks_task_id": "number (required, positive integer)"
}
```

**Response:** 201 Created

```json
{
  "id": 1,
  "task_id": 42,
  "blocks_task_id": 43,
  "created_at": "2026-02-14T12:00:00.000Z"
}
```

**Example:**

```bash
# Task 42 blocks task 43
curl -X POST http://localhost:3000/api/v1/tasks/42/dependencies \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{"blocks_task_id": 43}'
```

### GET /api/v1/tasks/:id/dependencies

Get all dependencies for a task (tasks it blocks and tasks that block it).

**Response:** 200 OK

```json
{
  "blocks": [
    {
      "id": 43,
      "title": "Deploy to production",
      "status": "blocked",
      "priority": "high"
    }
  ],
  "blocked_by": [
    {
      "id": 41,
      "title": "Write tests",
      "status": "in_progress",
      "priority": "high"
    }
  ]
}
```

**Example:**

```bash
curl http://localhost:3000/api/v1/tasks/42/dependencies \
  -H "Authorization: Bearer wft_pat_your-token"
```

### DELETE /api/v1/tasks/:id/dependencies/:blocksTaskId

Remove a dependency relationship.

**Response:** 204 No Content

**Example:**

```bash
# Remove dependency: task 42 no longer blocks task 43
curl -X DELETE http://localhost:3000/api/v1/tasks/42/dependencies/43 \
  -H "Authorization: Bearer wft_pat_your-token"
```

## WSJF Endpoints

WSJF (Weighted Shortest Job First) scores every task on its **Cost of Delay** (Business Value + Time Criticality + Risk/Opportunity-Enablement) divided by **Job Size**, so the autonomous loop runners can drain work by economic value rather than a hand-set `priority` label. Scoring is grounded in a per-project **value charter** and recorded with an append-only history. Projects with no charter and no scored tasks behave exactly as before (sort by `priority` then age).

The four WSJF components are Fibonacci tiers (`1, 2, 3, 5, 8, 13`). The LLM never emits a number: it classifies over closed enums and the server recomputes the components deterministically. A task is treated as scored only when **all four** components are set; otherwise every component is `null` (unscored).

Four of these endpoints back the remote MCP WSJF tools (see [`docs/MCP.md`](MCP.md)): `wsjf_ranking` → `GET /projects/:id/wsjf-ranking`, `wsjf_history` → `GET /tasks/:id/score-history`, `wsjf_health` → `GET /projects/:id/wsjf-health`, `rescore_project` → `POST /projects/:id/rescore`. The `charter-history`, `rescore-runs`, and `GET`/`PUT /tasks/:id/wsjf` endpoints are REST-only (no MCP tool proxy); the task WSJF get/set and charter history are also surfaced via the CLI.

**Authentication:** all WSJF endpoints require a Bearer PAT (same as every `/api/v1` route).

### Value charter

The `value_charter` object on a project (set via [`POST`](#post-apiv1projects) / [`PUT /api/v1/projects/:id`](#put-apiv1projectsid)) is the reference frame for Business-Value scoring:

```json
{
  "mission": "string",
  "value_themes": [
    { "name": "string", "weight": 5, "description": "string" }
  ],
  "time_context": "string",
  "risk_posture": "string",
  "out_of_scope": ["string"],
  "interview_version": 1,
  "updated_at": "2026-02-14T12:00:00.000Z"
}
```

Each `value_themes[].weight` must be a Fibonacci tier (`1, 2, 3, 5, 8, 13`); non-Fibonacci weights are rejected with `400 VALIDATION_ERROR`. `value_charter` is nullable — `null` means the project never ran the charter interview.

### GET /api/v1/projects/:id/wsjf-ranking

Rank a project's tasks by propagation-adjusted WSJF. Backs the `wsjf_ranking` MCP tool. Each task carries its four components, its base vs effective WSJF, and the downstream Cost-of-Delay `propagation` breakdown. Ranking is read-time only and never persisted.

**Query Parameters (optional):**

| Parameter | Type | Description |
|-----------|------|-------------|
| scope | string | `frontier` (default) excludes blocked / not-ready tasks; `all` ranks every task. |

**Response:** 200 OK

```json
{
  "project_id": 1,
  "scope": "frontier",
  "total": 1,
  "ranking": [
    {
      "taskId": 42,
      "scored": true,
      "baseWsjf": 8.0,
      "effectiveWsjf": 11.5,
      "components": { "value": 8, "timeCriticality": 5, "riskOpportunity": 3, "jobSize": 2 },
      "propagation": [
        { "dependentId": 43, "contribution": 7.0 }
      ],
      "evidence": { "value": "…", "timeCriticality": "…", "riskOpportunity": "…", "jobSize": "…" }
    }
  ]
}
```

- Field names are camelCase (`taskId`, `baseWsjf`, `effectiveWsjf`); `baseWsjf` is `null` for an unscored task, `evidence` and `components` are `null` when absent, and each `propagation` edge is `{ dependentId, contribution }` (the γ-decayed downstream Cost-of-Delay contribution).
- `effective_CoD = base_CoD + Σ dependents' base_CoD · γ^(dist−1)`, capped at `base_CoD · CAP` (γ = 0.5, CAP = 3).
- Sort: `effectiveWsjf` DESC, then `created_at` ASC, then `id` ASC.
- Unscored tasks fall back to `priorityFallbackScore` (urgent → 9, high → 6, medium → 3, low → 1) so scored and unscored tasks sort in one coherent space.

**Response:** 404 Not Found — project does not exist. A `DAG_CYCLIC` graph is rejected up front.

**Example:**

```bash
# Frontier ranking (default)
curl http://localhost:3000/api/v1/projects/1/wsjf-ranking \
  -H "Authorization: Bearer wft_pat_your-token"

# Rank every task
curl "http://localhost:3000/api/v1/projects/1/wsjf-ranking?scope=all" \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/projects/:id/wsjf-health

Lint a project's WSJF state for degeneracies and pitfalls. Backs the `wsjf_health` MCP tool. Non-blocking and advisory — empty findings means healthy.

**Response:** 200 OK

```json
{
  "project_id": 1,
  "healthy": false,
  "scored_task_count": 12,
  "findings": [
    {
      "check": "cod-no-anchor",
      "severity": "warning",
      "message": "No task anchors the Time Criticality column to the 1 tier.",
      "suggestion": "Re-anchor the lowest Time Criticality task to 1 so the column is relatively scaled.",
      "taskIds": [42, 43]
    }
  ]
}
```

`healthy` is `true` ⇔ `findings` is empty. Each finding carries a `severity` (`info` / `warning` / `critical`), a `suggestion`, and the `taskIds` it implicates. The eight checks are `degenerate-spread`, `cod-no-anchor`, `job-size-collapsed`, `stale-time-criticality`, `high-fallback-ratio`, `score-churn`, `auto-sized-pending`, and `blocked-by-archived-project`.

**Example:**

```bash
curl http://localhost:3000/api/v1/projects/1/wsjf-health \
  -H "Authorization: Bearer wft_pat_your-token"
```

### POST /api/v1/projects/:id/rescore

Deterministically rescore a project's already-scored tasks against the **current** value charter. Backs the `rescore_project` MCP tool. Opens a rescore run, writes one history row per changed task, and **skips locked components** (a locked component keeps its prior value). The component updates, history rows, and run record commit in a single transaction.

[IMPORTANT] This is a mutation. The body is `.strict()` — unknown keys are rejected (`400`). Well-formed but contradictory per-task submissions do not abort the batch; they are returned per-task in the top-level `errors[]` array (still `200`).

**Request Body:**

```json
{
  "submissions": [
    {
      "task_id": 42,
      "classification": { "theme": "checkout-reliability", "alignment": "core", "severity": "none", "decay": "flat", "jobSizeTier": 2 },
      "features": { "fanout": 3, "deadlineDays": null }
    }
  ],
  "actor_type": "user",
  "actor_id": "stuart"
}
```

`submissions` defaults to `[]`. `classification` / `features` are validated by the same `validateScoreSubmission` gate the stdio `rescore_project` tool runs (not re-implemented here). `actor_type` / `actor_id` are optional and default to the authenticated principal.

**Response:** 200 OK

```json
{
  "run_id": 7,
  "project_id": 1,
  "tasks_evaluated": 12,
  "tasks_changed": 4,
  "tasks_skipped_locked": 2,
  "results": [
    {
      "taskId": 42,
      "changed": true,
      "skippedLocked": ["value"],
      "components": { "value": 8, "timeCriticality": 5, "riskOpportunity": 3, "jobSize": 2 },
      "prevWsjfScore": 6.5,
      "newWsjfScore": 8.0
    }
  ],
  "errors": [
    { "taskId": 99, "errors": ["jobSize=1 contradicts value=13"] }
  ]
}
```

**Example:**

```bash
curl -X POST http://localhost:3000/api/v1/projects/1/rescore \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{"submissions": []}'
```

### GET /api/v1/projects/:id/charter-history

Project value-charter version history (oldest-first). One self-contained snapshot per `interview_version`. Also surfaced via the `tasks charter-history <id>` CLI command.

**Response:** 200 OK

```json
{
  "project_id": 1,
  "total": 1,
  "history": [
    {
      "id": 1,
      "project_id": 1,
      "interview_version": 1,
      "charter": { "mission": "...", "value_themes": [], "interview_version": 1 },
      "change_kind": "overwrite",
      "actor_type": "agent",
      "actor_id": "decompose",
      "changed_at": "2026-02-14T12:00:00.000Z"
    }
  ]
}
```

`change_kind` is `overwrite` or `partial_update` (nullable). Each row is the PRIOR charter snapshot that was replaced when the interview bumped to `interview_version`.

**Example:**

```bash
curl http://localhost:3000/api/v1/projects/1/charter-history \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/projects/:id/rescore-runs

Chronological `wsjf_rescore_run` rows (oldest-first), read-only projection.

**Response:** 200 OK

```json
{
  "project_id": 1,
  "total": 1,
  "runs": [
    {
      "id": 7,
      "project_id": 1,
      "triggered_at": "2026-02-14T12:00:00.000Z",
      "charter_version": 2,
      "actor_type": "agent",
      "actor_id": "rescore",
      "tasks_evaluated": 12,
      "tasks_changed": 4,
      "tasks_skipped_locked": 2,
      "summary": "..."
    }
  ]
}
```

**Example:**

```bash
curl http://localhost:3000/api/v1/projects/1/rescore-runs \
  -H "Authorization: Bearer wft_pat_your-token"
```

### GET /api/v1/tasks/:id/wsjf

Read a task's four WSJF components plus per-component lock flags. Also surfaced via the CLI.

**Response:** 200 OK

```json
{
  "task_id": 42,
  "scored": true,
  "components": { "value": 8, "timeCriticality": 5, "riskOpportunity": 3, "jobSize": 2 },
  "evidence": { "value": "…", "timeCriticality": "…", "riskOpportunity": "…", "jobSize": "…" },
  "locked": { "value": true, "timeCriticality": false, "riskOpportunity": false, "jobSize": false },
  "source": { "value": "manual", "timeCriticality": "auto", "riskOpportunity": "auto", "jobSize": "auto" },
  "classifications": { "…": "the LLM enum classifications behind the components" },
  "features": { "…": "the deterministic inputs (fan-out, parsed deadline, …)" }
}
```

An unscored task returns `scored: false` and every WSJF field (`components`, `evidence`, `locked`, `source`, `classifications`, `features`) as `null`.

**Example:**

```bash
curl http://localhost:3000/api/v1/tasks/42/wsjf \
  -H "Authorization: Bearer wft_pat_your-token"
```

### PUT /api/v1/tasks/:id/wsjf

Manual-override set/lock of the four WSJF components. Runs the enum + cross-component contradiction gate and writes a `manual` score-history row. A human can pin one component (recording `source: "manual"`) while agents keep estimating the rest; a subsequent rescore never overwrites a locked component.

[IMPORTANT] All four components must be supplied and each must be a Fibonacci tier (`1, 2, 3, 5, 8, 13`). Contradictory combinations (e.g. `jobSize = 1` with `value = 13`) are rejected with `400 VALIDATION_ERROR`. The body is `.strict()` — unknown keys are rejected. The optional `locked` object (booleans per component, **not** a string array) marks which components survive a rescore. `source` is forced to `manual` server-side for the components you set.

**Request Body:**

```json
{
  "value": 8,
  "timeCriticality": 5,
  "riskOpportunity": 3,
  "jobSize": 2,
  "evidence": { "value": "pinned by product owner", "timeCriticality": "…", "riskOpportunity": "…", "jobSize": "…" },
  "locked": { "value": true, "timeCriticality": false, "riskOpportunity": false, "jobSize": false }
}
```

`evidence` and `locked` are optional (and nullable). `locked` keys are `value`, `timeCriticality`, `riskOpportunity`, `jobSize`.

**Response:** 200 OK — same shape as [`GET /api/v1/tasks/:id/wsjf`](#get-apiv1tasksidwsjf).

**Example:**

```bash
curl -X PUT http://localhost:3000/api/v1/tasks/42/wsjf \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "Content-Type: application/json" \
  -d '{
    "value": 8,
    "timeCriticality": 5,
    "riskOpportunity": 3,
    "jobSize": 2,
    "locked": { "value": true, "timeCriticality": false, "riskOpportunity": false, "jobSize": false }
  }'
```

### GET /api/v1/tasks/:id/score-history

Append-only WSJF score-history timeline (oldest-first), each row carrying its actor, charter version, and rescore-run provenance plus the full LLM classifications and deterministic features (so any score is replayable without the model). Backs the `wsjf_history` MCP tool; also surfaced via the `tasks wsjf-history <id>` CLI command.

**Response:** 200 OK

```json
{
  "task_id": 42,
  "total": 1,
  "history": [
    {
      "id": 1,
      "task_id": 42,
      "project_id": 1,
      "changed_at": "2026-02-14T12:00:00.000Z",
      "trigger": "create",
      "actor_type": "agent",
      "actor_id": "decompose",
      "charter_version": 1,
      "rescore_run_id": null,
      "value": 8,
      "time_criticality": 5,
      "risk_opportunity": 3,
      "job_size": 2,
      "classifications": { "…": "LLM enum classifications" },
      "features": { "…": "deterministic inputs" },
      "evidence": { "value": "…", "timeCriticality": "…", "riskOpportunity": "…", "jobSize": "…" },
      "source": { "value": "auto", "timeCriticality": "auto", "riskOpportunity": "auto", "jobSize": "auto" },
      "locked": { "value": false, "timeCriticality": false, "riskOpportunity": false, "jobSize": false },
      "wsjf_score": 8.0,
      "prev_wsjf_score": null
    }
  ]
}
```

The stdio/remote `wsjf_history` MCP tool additionally annotates each row with a `deltas` map (per-component from→to); the raw REST timeline carries the snapshot columns shown above.

**Example:**

```bash
curl http://localhost:3000/api/v1/tasks/42/score-history \
  -H "Authorization: Bearer wft_pat_your-token"
```

## Claim Endpoint

### POST /api/v1/tasks/:id/claim

Atomically claim an unassigned task. Sets assignee and transitions status to `in_progress` in a single atomic operation using optimistic locking. Claim and renewal notifications follow the actual outer SQL commit; rolled-back claims publish no change.

**Request Body:**

```json
{
  "assignee": "string (required, 1-100 chars)"
}
```

**Request Headers (optional):**

| Header | Description |
|--------|-------------|
| X-Idempotency-Key | Unique key for retry safety (24h TTL). If the same key is reused, the original response is returned without re-executing. |

**Response:** 200 OK

```json
{
  "id": 42,
  "title": "Implement authentication",
  "status": "in_progress",
  "assignee": "agent-1",
  "version": 2,
  "claimed_at": "2026-02-14T12:00:00.000Z",
  ...
}
```

**Response:** 409 Conflict (task already claimed or not in valid state)

```json
{
  "error": "CONFLICT",
  "message": "Task is already assigned to another agent"
}
```

**Response:** 404 Not Found

```json
{
  "error": "NOT_FOUND",
  "message": "Task not found"
}
```

**Examples:**

```bash
# Claim a task (add the X-Idempotency-Key header to make retries safe)
curl -X POST http://localhost:3000/api/v1/tasks/42/claim \
  -H "Authorization: Bearer wft_pat_your-token" \
  -H "X-Idempotency-Key: claim-42-agent-1" \
  -H "Content-Type: application/json" \
  -d '{"assignee": "agent-1"}'
```

**Concurrency guarantees:**
- Uses CAS (Compare-And-Swap) with a `version` field for optimistic locking
- Uses `BEGIN IMMEDIATE` SQLite transactions to acquire write lock early
- Verified with 20 concurrent agents: exactly 1 success, 19 conflicts, 0 server errors
- Stale claims auto-released after 30 minutes of inactivity; the sweep emits
  a `task.claim_released` SSE event so the former holder can react

**Claim renewal (heartbeat):**

A claim call by the **same assignee** on a task they already hold `in_progress`
is a renewal, not a conflict: it refreshes `claimed_at` (restarting the 30-minute
TTL window) and returns 200 with the refreshed task. A different assignee still
receives 409. `GET /tasks/:id` surfaces `claim_ttl_minutes` and
`claim_remaining_seconds` (computed at read time, present only while a claim is
active) so holders know when to renew.

## Event Stream Endpoint

### GET /api/v1/events

Subscribe to real-time task and project change notifications via Server-Sent Events (SSE).

**Query Parameters (all optional):**

| Parameter | Type | Description |
|-----------|------|-------------|
| project_id | number | Only receive events for this project |
| event_types | string | Comma-separated event types to filter (e.g., `task.created,task.claimed`) |

**Request Headers (optional):**

| Header | Description |
|--------|-------------|
| Last-Event-ID | Resume from this event ID after reconnection |

**Event Types:**

| Type | Trigger |
|------|---------|
| task.created | New task created |
| task.updated | Task fields modified |
| task.deleted | Task deleted |
| task.status_changed | Task status transition |
| task.claimed | Task claimed by agent (also emitted on a same-assignee claim renewal) |
| task.claim_released | Stale claim auto-released by the TTL sweep; `data` carries `previous_assignee`, `expired_claimed_at`, `released_at` |
| project.created | New project created |
| project.updated | Project modified |
| project.deleted | Project deleted |
| project.archived | Project archived (not sent for a repeat archive); `data` is the full project |
| project.unarchived | Project unarchived (not sent for a repeat unarchive); `data` is the full project |

**Event Format:**

```
id: 42
event: task.created
data: {"eventType":"task.created","timestamp":"2026-02-14T12:00:00.000Z","data":{"id":42,"title":"New task",...},"metadata":{"source":"user"}}
```

**Heartbeat:**

The server sends a heartbeat comment every 30 seconds to keep the connection alive:

```
:heartbeat
```

**Examples:**

```bash
# Subscribe to all events
curl -N -H "Authorization: Bearer wft_pat_your-token" \
  http://localhost:3000/api/v1/events

# Filter by project
curl -N -H "Authorization: Bearer wft_pat_your-token" \
  "http://localhost:3000/api/v1/events?project_id=1"

# Filter by event type
curl -N -H "Authorization: Bearer wft_pat_your-token" \
  "http://localhost:3000/api/v1/events?event_types=task.created,task.claimed"

# Resume after reconnection
curl -N -H "Authorization: Bearer wft_pat_your-token" \
  -H "Last-Event-ID: 42" \
  http://localhost:3000/api/v1/events
```

**Reconnection:**

The server buffers up to 1000 events for 5 minutes. Include `Last-Event-ID` header when reconnecting to replay missed events. Events older than 5 minutes are discarded.

**Metadata:**

Each event includes a `metadata.source` field:
- `"user"` — triggered by a direct API call
- `"workflow"` — triggered by workflow automation (parent auto-complete or dependency auto-unblock)

## Audit Trail Endpoint

### GET /api/v1/audit-events

Read the append-only audit trail (`audit_events`, migrations 018/019). Rows are written by every authenticated, state-changing REST request (GET/HEAD are not recorded; refused attempts such as a `403` are recorded with their status) and by every mutating stdio MCP tool call, plus device sign-in's token issuance, revocation and denial (`device_sign_in.*`). Each row carries a SHA-256 hash chain (`prev_hash` → `row_hash`) so retroactive edits or deletions are detectable. See [SECURITY.md → Audit trail](../SECURITY.md#audit-trail).

**Requires the `admin` scope.** Refused for project-bound PATs. The surface is read-only — no write verb exists.

**Query Parameters:**

Specify **exactly one** filter mode; there is no unfiltered mode. Mixing modes, or supplying only half of a pair, returns `400 VALIDATION_ERROR`.

| Parameter | Type | Description |
|-----------|------|-------------|
| actor_id | string | Mode 1 — rows by this actor (`users.id` as a string) |
| resource_type | string | Mode 2 — with `resource_id`: rows for one resource (e.g. `tasks`, `projects`) |
| resource_id | string | Mode 2 — with `resource_type` |
| start | string (ISO-8601) | Mode 3 — with `end`: inclusive time window (whole-second resolution) |
| end | string (ISO-8601) | Mode 3 — with `start` |
| limit | number | Page size (default `50`, max `500`) |
| offset | number | Offset (default `0`); `offset + limit` must not exceed `500` — narrow the filter to see further back |

**Response:** `200 OK`, newest first. `count` is `data.length` (there is no whole-table `total`); a `count` equal to `limit` means more rows may exist.

```json
{
  "data": [
    {
      "id": 812,
      "timestamp": "2026-09-20 14:03:11",
      "actor_type": "user",
      "actor_id": "3",
      "token_id": "17",
      "action": "PUT /api/v1/tasks/:id",
      "resource_type": "tasks",
      "resource_id": "42",
      "request_id": "3f0c2a9e-6b1d-4c1e-9a53-2b7d8e4f1c20",
      "metadata": { "status": 200, "authMethod": "pat", "params": { "id": "42" } },
      "prev_hash": "9f2c…",
      "row_hash": "41ab…"
    }
  ],
  "limit": 50,
  "offset": 0,
  "count": 1
}
```

`actor_type` is `user` or `service_account`; `token_id` is the `api_tokens` row id (never token material); MCP rows use `action` `"MCP <tool_name>"`. Request bodies and headers are never recorded.

**Examples:**

```bash
# Everything actor 3 did
curl -H "Authorization: Bearer wft_pat_admin-token" \
  "http://localhost:3000/api/v1/audit-events?actor_id=3"

# History of task 42
curl -H "Authorization: Bearer wft_pat_admin-token" \
  "http://localhost:3000/api/v1/audit-events?resource_type=tasks&resource_id=42"

# A time window
curl -H "Authorization: Bearer wft_pat_admin-token" \
  "http://localhost:3000/api/v1/audit-events?start=2026-09-20T00:00:00Z&end=2026-09-21T00:00:00Z&limit=200"
```

## Interactive Documentation

Swagger UI is available at:

```
http://localhost:3000/docs
```

The raw OpenAPI 3 document is served at `/docs/json`.

The Swagger UI provides:

- Interactive "Try it out" functionality for all endpoints
- Complete request/response schemas
- Authentication support (Authorization: Bearer PAT header)
- Example values for all fields
- Full Zod schema validation details

### Production gating

Swagger UI is **disabled by default in every environment** (task #1612, not just production) — `@fastify/swagger-ui` transitively loads `@fastify/static` (unfixed HIGH advisory), so the opt-in below keeps that plugin from being registered at all, not just hidden. An absent `NODE_ENV` counts as production posture (task #1611), so `npm run dev` needs the opt-in too. The behaviour is:

| Environment | `ENABLE_SWAGGER_IN_PRODUCTION` | `/docs` and `/docs/json` |
|-------------|-------------------------------|--------------------------|
| any (including `NODE_ENV` unset) | unset / `false` (default) | **Not registered** — returns 404. |
| explicit `development` or `test` | `true` | Exposed, no auth required. |
| `production`, or `NODE_ENV` unset | `true` | Exposed, but a Bearer PAT is required (same canonical auth plugin as `/api/v1`). |

The in-process OpenAPI spec collector is always loaded so internal tests can introspect route schemas, but the HTTP routes — and the underlying `@fastify/swagger-ui`/`@fastify/static` plugins — are only mounted when the gate above allows it. Since task #1617 `@fastify/swagger-ui` is a **devDependency** loaded via a guarded dynamic import — it was the only path by which the vulnerable `@fastify/static` reached the production tree, so moving it out clears `npm audit --omit=dev --audit-level=high` by removing the package rather than suppressing the finding. The consequence: in a production install (`npm ci --omit=dev`, or the published tarball) the module is absent, so `/docs` **and `/docs/json`** return 404 even with the opt-in set — swagger-ui serves both routes, and the spec collector exposes no HTTP endpoint of its own. The server still boots normally and logs a warning. Reinstalling `@fastify/swagger-ui` restores the UI but re-introduces `@fastify/static` there.

[TIP] Use Swagger UI in development via `NODE_ENV=development ENABLE_SWAGGER_IN_PRODUCTION=true npm run dev` (a dev checkout has the devDependency installed; with `NODE_ENV` unset the opt-in still works but `/docs` requires a Bearer PAT). In a production install `/docs` and `/docs/json` stay 404 unless `@fastify/swagger-ui` has been explicitly installed, in which case they require a Bearer PAT.
