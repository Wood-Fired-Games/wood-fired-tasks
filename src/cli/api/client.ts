import { TopologyReportSchema, type TopologyReport } from '../../schemas/topology.schema.js';
import { env } from '../config/env.js';
import { withSpinner } from '../output/spinner.js';
import { resolveAuth } from '../auth/credentials.js';
import { NotAuthenticatedError } from './errors.js';
import {
  parseTaskResponse,
  parseProjectResponse,
  parseUnarchiveProjectResponse,
  parseTaskListResponse,
  parseProjectListResponse,
} from '../../api/api-response.js';
import type {
  TaskResponse,
  CreateTaskInput,
  UpdateTaskInput,
  TaskFilters,
  ApiErrorResponse,
  ProjectResponse,
  UnarchiveProjectResponse,
  CreateProjectInput,
  UpdateProjectInput,
  ArchiveProjectOptions,
  DependencyResponse,
  DependencyListResponse,
  CreateDependencyInput,
  CommentResponse,
  CreateCommentInput,
  HealthResponse,
  PaginatedResponse,
  PaginationParams,
  ProjectListParams,
} from './types.js';
import type { ModelPolicyNullable } from '../../schemas/model-policy.schema.js';
import type { ModelCatalogEntry } from '../../schemas/model-catalog.schema.js';

/**
 * Accept either the new pagination envelope `{ data, total, limit, offset }`
 * or a bare array (older servers that pre-date pagination), and normalize
 * to a plain `T[]`. CLI list commands operate on arrays for terminal
 * rendering — `total` is consulted separately for the JSON envelope.
 *
 * NOTE (task #774): task / project / subtask lists no longer use this loose
 * normalizer — they go through `parseTaskListResponse` /
 * `parseProjectListResponse`, which schema-validate every row. This helper now
 * serves ONLY the deliberately-deferred comment list paths (see the comment
 * section below). Its silent "unexpected shape → []" fallback is retained for
 * those paths' backward compatibility.
 */
function unwrapPage<T>(payload: PaginatedResponse<T> | T[]): T[] {
  if (Array.isArray(payload)) return payload;
  if (
    payload &&
    typeof payload === 'object' &&
    Array.isArray((payload as PaginatedResponse<T>).data)
  ) {
    return (payload as PaginatedResponse<T>).data;
  }
  // Unexpected shape: behave as empty rather than crashing the CLI.
  return [];
}

/**
 * Normalize either an envelope OR a bare array into a synthetic envelope.
 * Older servers that return bare arrays still work — `total` falls back to
 * `data.length` and pagination knobs default to sensible values.
 */
function asPage<T>(payload: PaginatedResponse<T> | T[]): PaginatedResponse<T> {
  if (Array.isArray(payload)) {
    return { data: payload, total: payload.length, limit: payload.length, offset: 0 };
  }
  if (
    payload &&
    typeof payload === 'object' &&
    Array.isArray((payload as PaginatedResponse<T>).data)
  ) {
    return payload as PaginatedResponse<T>;
  }
  return { data: [], total: 0, limit: 0, offset: 0 };
}

/**
 * Custom error class for API client errors.
 * Includes HTTP status code, parsed API error response, and optional request ID for tracing.
 */
export class ApiClientError extends Error {
  public requestId?: string;
  constructor(
    message: string,
    public statusCode: number,
    public apiError: ApiErrorResponse,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiClientError';
    if (requestId !== undefined) {
      this.requestId = requestId;
    }
  }
}

/** Stores the request ID from the most recent API call */
let _lastRequestId: string | undefined;

/** Get the request ID from the most recent API call */
export function getLastRequestId(): string | undefined {
  return _lastRequestId;
}

/**
 * Internal API request helper with authentication, timeout, and error handling.
 */
async function apiRequest<T>(endpoint: string, options?: RequestInit): Promise<T> {
  // env.API_BASE_URL resolves the precedence chain: explicit CLI flag (none
  // wired yet) > API_BASE_URL env (incl. repo .env) > credentials.active.server
  // > http://localhost:3000 default. See resolveBaseUrl() in config/env.ts —
  // this is what keeps the data plane and `tasks whoami` pointed at the same
  // server after a `tasks setup --local`/`--remote` mode conversion.
  const url = `${env.API_BASE_URL}${endpoint}`;

  // Create abort controller for 10-second timeout
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);

  try {
    // Walk the auth precedence chain (--token flag > credentials file >
    // NotAuthenticatedError). Bearer PAT is the only supported scheme — the
    // CLI never sends X-API-Key.
    const auth = await resolveAuth();
    const headers: Record<string, string> = {};
    if (auth.kind === 'bearer') {
      headers['Authorization'] = `Bearer ${auth.token}`;
    } else {
      throw new NotAuthenticatedError();
    }
    // Only set Content-Type for requests that have a body
    if (options?.body) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
      headers: {
        ...headers,
        ...options?.headers,
      },
    });

    // Extract request ID from response for tracing
    const requestId = response.headers.get('x-request-id') || undefined;
    _lastRequestId = requestId;

    // Handle non-OK responses
    if (!response.ok) {
      let errorBody: ApiErrorResponse;
      try {
        errorBody = await response.json();
      } catch {
        // If response body is not JSON, create a generic error
        errorBody = {
          error: 'HTTP_ERROR',
          message: `HTTP ${response.status}: ${response.statusText}`,
        };
      }
      throw new ApiClientError(
        errorBody.message || `Request failed with status ${response.status}`,
        response.status,
        errorBody,
        requestId,
      );
    }

    // 204 No Content has no body to parse
    if (response.status === 204) {
      return undefined as T;
    }

    return await response.json();
  } catch (error) {
    // Network errors (fetch throws before response)
    if (error instanceof TypeError && error.message.includes('fetch')) {
      throw new Error(`Cannot reach API server at ${url}. Is it running?`);
    }
    // Re-throw ApiClientError and AbortError as-is
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function getProjectTopology(projectId: number): Promise<TopologyReport> {
  const report = await apiRequest<unknown>(`/api/v1/projects/${projectId}/topology`);
  return TopologyReportSchema.parse(report);
}

/**
 * Create a new task.
 */
export async function createTask(data: CreateTaskInput): Promise<TaskResponse> {
  const endpoint = '/api/v1/tasks';
  const payload = await apiRequest<unknown>(endpoint, {
    method: 'POST',
    body: JSON.stringify(data),
  });
  // Trust boundary: validate the server's task body against the shared Zod
  // schema (task #774) rather than blindly casting `response.json() as T`.
  return parseTaskResponse(payload, `POST ${endpoint}`);
}

/**
 * List tasks with optional filters and pagination.
 *
 * Server returns `{ data, total, limit, offset }`. Callers that only need
 * the rows can use this function; callers that need the envelope (e.g. JSON
 * output mode) should use {@link listTasksPaginated}.
 *
 * Backward-compat: if a legacy server returns a bare array, `unwrapPage`
 * normalizes it without throwing.
 */
export async function listTasks(filters?: TaskFilters): Promise<TaskResponse[]> {
  const endpoint = buildTaskListEndpoint(filters);
  const payload = await apiRequest<unknown>(endpoint);
  // Trust boundary (task #774): validate every row + envelope shape.
  return parseTaskListResponse(payload, `GET ${endpoint}`).data;
}

/**
 * List tasks and return the full pagination envelope.
 */
export async function listTasksPaginated(
  filters?: TaskFilters,
): Promise<PaginatedResponse<TaskResponse>> {
  const endpoint = buildTaskListEndpoint(filters);
  const payload = await apiRequest<unknown>(endpoint);
  // Trust boundary (task #774): validate every row + envelope shape.
  return parseTaskListResponse(payload, `GET ${endpoint}`);
}

function buildTaskListEndpoint(filters?: TaskFilters): string {
  let endpoint = '/api/v1/tasks';
  if (filters) {
    const params = new URLSearchParams();
    Object.entries(filters).forEach(([key, value]) => {
      if (value !== undefined) {
        params.append(key, String(value));
      }
    });
    const queryString = params.toString();
    if (queryString) {
      endpoint += `?${queryString}`;
    }
  }
  return endpoint;
}

/**
 * Get a single task by ID.
 */
export async function getTask(id: number): Promise<TaskResponse> {
  const endpoint = `/api/v1/tasks/${id}`;
  const payload = await apiRequest<unknown>(endpoint);
  return parseTaskResponse(payload, `GET ${endpoint}`);
}

/**
 * Update a task by ID.
 */
export async function updateTask(id: number, data: UpdateTaskInput): Promise<TaskResponse> {
  const endpoint = `/api/v1/tasks/${id}`;
  const payload = await apiRequest<unknown>(endpoint, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return parseTaskResponse(payload, `PUT ${endpoint}`);
}

/**
 * Delete a task by ID.
 */
export async function deleteTask(id: number): Promise<void> {
  await apiRequest<void>(`/api/v1/tasks/${id}`, {
    method: 'DELETE',
  });
}

// ── Project CRUD functions ──────────────────────────────────

/**
 * Create a new project.
 */
export async function createProject(data: CreateProjectInput): Promise<ProjectResponse> {
  const endpoint = '/api/v1/projects';
  const payload = await apiRequest<unknown>(endpoint, {
    method: 'POST',
    body: JSON.stringify(data),
  });
  return parseProjectResponse(payload, `POST ${endpoint}`);
}

/**
 * List projects (paginated). Returns the rows only.
 */
export async function listProjects(pagination?: ProjectListParams): Promise<ProjectResponse[]> {
  const endpoint = buildProjectListEndpoint(pagination);
  const payload = await apiRequest<unknown>(endpoint);
  // Trust boundary (task #774): validate every row + envelope shape.
  return parseProjectListResponse(payload, `GET ${endpoint}`).data;
}

/**
 * List projects and return the full pagination envelope.
 */
export async function listProjectsPaginated(
  pagination?: ProjectListParams,
): Promise<PaginatedResponse<ProjectResponse>> {
  const endpoint = buildProjectListEndpoint(pagination);
  const payload = await apiRequest<unknown>(endpoint);
  // Trust boundary (task #774): validate every row + envelope shape.
  return parseProjectListResponse(payload, `GET ${endpoint}`);
}

function buildProjectListEndpoint(pagination?: ProjectListParams): string {
  let endpoint = '/api/v1/projects';
  if (pagination) {
    const params = new URLSearchParams();
    if (pagination.limit !== undefined) params.append('limit', String(pagination.limit));
    if (pagination.offset !== undefined) params.append('offset', String(pagination.offset));
    // Archived project state (WFT #2478): omitted means the server default.
    if (pagination.archived !== undefined) params.append('archived', pagination.archived);
    const qs = params.toString();
    if (qs) endpoint += `?${qs}`;
  }
  return endpoint;
}

/**
 * Get a single project by ID.
 */
export async function getProject(id: number): Promise<ProjectResponse> {
  const endpoint = `/api/v1/projects/${id}`;
  const payload = await apiRequest<unknown>(endpoint);
  return parseProjectResponse(payload, `GET ${endpoint}`);
}

/**
 * Update a project by ID.
 */
export async function updateProject(
  id: number,
  data: UpdateProjectInput,
): Promise<ProjectResponse> {
  const endpoint = `/api/v1/projects/${id}`;
  const payload = await apiRequest<unknown>(endpoint, {
    method: 'PUT',
    body: JSON.stringify(data),
  });
  return parseProjectResponse(payload, `PUT ${endpoint}`);
}

/**
 * Archive a project (WFT #2477). The server refuses with 422
 * `project_has_unfinished_tasks` while tasks are unfinished, unless `force`
 * comes with a `reason`; an already archived project comes back unchanged.
 * `archived_by` is the authenticated caller, never sent.
 */
export async function archiveProject(
  id: number,
  options: ArchiveProjectOptions = {},
): Promise<ProjectResponse> {
  const endpoint = `/api/v1/projects/${id}/archive`;
  const payload = await apiRequest<unknown>(endpoint, {
    method: 'POST',
    body: JSON.stringify(options),
  });
  return parseProjectResponse(payload, `POST ${endpoint}`);
}

/**
 * Unarchive a project (WFT #2477). A project that is not archived comes back
 * unchanged. `reevaluation_failed_task_ids` names the tasks whose
 * re-evaluation rolled back (WFT #2542).
 */
export async function unarchiveProject(id: number): Promise<UnarchiveProjectResponse> {
  const endpoint = `/api/v1/projects/${id}/unarchive`;
  const payload = await apiRequest<unknown>(endpoint, { method: 'POST' });
  return parseUnarchiveProjectResponse(payload, `POST ${endpoint}`);
}

/**
 * Delete a project by ID.
 */
export async function deleteProject(id: number): Promise<void> {
  await apiRequest<void>(`/api/v1/projects/${id}`, {
    method: 'DELETE',
  });
}

// ── Dependency management functions ─────────────────────────

/**
 * Add a dependency (task blocks another task).
 */
export async function addDependency(
  taskId: number,
  data: CreateDependencyInput,
): Promise<DependencyResponse> {
  return apiRequest<DependencyResponse>(`/api/v1/tasks/${taskId}/dependencies`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/**
 * Remove a dependency relationship.
 */
export async function removeDependency(taskId: number, blocksTaskId: number): Promise<void> {
  await apiRequest<void>(`/api/v1/tasks/${taskId}/dependencies/${blocksTaskId}`, {
    method: 'DELETE',
  });
}

/**
 * Get all dependencies for a task.
 */
export async function getDependencies(taskId: number): Promise<DependencyListResponse> {
  return apiRequest<DependencyListResponse>(`/api/v1/tasks/${taskId}/dependencies`);
}

// ── Comment management functions ────────────────────────────
//
// DEFERRED (task #774): comment responses are NOT yet schema-validated at the
// client boundary — they still cast `response.json() as CommentResponse` and
// route lists through the loose `unwrapPage`/`asPage` helpers below. Comments
// are a lower-risk, lower-traffic shape (5 flat fields, no enums) than
// task/project responses, so runtime validation was scoped out per the task's
// "highest-risk adapters only" directive. When tightened, mirror the
// `parseTaskResponse` pattern with a `CommentResponseSchema`.

/**
 * Add a comment to a task.
 */
export async function addComment(
  taskId: number,
  data: CreateCommentInput,
): Promise<CommentResponse> {
  return apiRequest<CommentResponse>(`/api/v1/tasks/${taskId}/comments`, {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

/**
 * Get comments for a task (paginated). Returns the rows only.
 */
export async function getComments(
  taskId: number,
  pagination?: PaginationParams,
): Promise<CommentResponse[]> {
  const endpoint = buildCommentsEndpoint(taskId, pagination);
  const payload = await apiRequest<PaginatedResponse<CommentResponse> | CommentResponse[]>(
    endpoint,
  );
  return unwrapPage(payload);
}

/**
 * Get comments and return the full pagination envelope.
 */
export async function getCommentsPaginated(
  taskId: number,
  pagination?: PaginationParams,
): Promise<PaginatedResponse<CommentResponse>> {
  const endpoint = buildCommentsEndpoint(taskId, pagination);
  const payload = await apiRequest<PaginatedResponse<CommentResponse> | CommentResponse[]>(
    endpoint,
  );
  return asPage(payload);
}

function buildCommentsEndpoint(taskId: number, pagination?: PaginationParams): string {
  let endpoint = `/api/v1/tasks/${taskId}/comments`;
  if (pagination) {
    const params = new URLSearchParams();
    if (pagination.limit !== undefined) params.append('limit', String(pagination.limit));
    if (pagination.offset !== undefined) params.append('offset', String(pagination.offset));
    const qs = params.toString();
    if (qs) endpoint += `?${qs}`;
  }
  return endpoint;
}

/**
 * Delete a comment by ID.
 * Note: REST API route is nested under tasks (/tasks/:taskId/comments/:commentId)
 * but server only uses commentId for deletion.
 */
export async function deleteComment(taskId: number, commentId: number): Promise<void> {
  await apiRequest<void>(`/api/v1/tasks/${taskId}/comments/${commentId}`, {
    method: 'DELETE',
  });
}

// ── Subtask management functions ────────────────────────────

/**
 * Create a subtask under a parent task.
 * Subtasks are regular tasks with parent_task_id set.
 */
export async function createSubtask(
  parentTaskId: number,
  data: CreateTaskInput,
): Promise<TaskResponse> {
  const endpoint = '/api/v1/tasks';
  const payload = await apiRequest<unknown>(endpoint, {
    method: 'POST',
    body: JSON.stringify({ ...data, parent_task_id: parentTaskId }),
  });
  return parseTaskResponse(payload, `POST ${endpoint} (subtask)`);
}

/**
 * Get subtasks (children) of a parent task (paginated). Returns the rows only.
 */
export async function getSubtasks(
  parentTaskId: number,
  pagination?: PaginationParams,
): Promise<TaskResponse[]> {
  const endpoint = buildSubtasksEndpoint(parentTaskId, pagination);
  const payload = await apiRequest<unknown>(endpoint);
  // Trust boundary (task #774): validate every row + envelope shape.
  return parseTaskListResponse(payload, `GET ${endpoint}`).data;
}

/**
 * Get subtasks and return the full pagination envelope.
 */
export async function getSubtasksPaginated(
  parentTaskId: number,
  pagination?: PaginationParams,
): Promise<PaginatedResponse<TaskResponse>> {
  const endpoint = buildSubtasksEndpoint(parentTaskId, pagination);
  const payload = await apiRequest<unknown>(endpoint);
  // Trust boundary (task #774): validate every row + envelope shape.
  return parseTaskListResponse(payload, `GET ${endpoint}`);
}

function buildSubtasksEndpoint(parentTaskId: number, pagination?: PaginationParams): string {
  let endpoint = `/api/v1/tasks/${parentTaskId}/subtasks`;
  if (pagination) {
    const params = new URLSearchParams();
    if (pagination.limit !== undefined) params.append('limit', String(pagination.limit));
    if (pagination.offset !== undefined) params.append('offset', String(pagination.offset));
    const qs = params.toString();
    if (qs) endpoint += `?${qs}`;
  }
  return endpoint;
}

// ── Claim functions ─────────────────────────────────────────

/**
 * Claim a task atomically.
 * Sets assignee and transitions status to in_progress in a single operation.
 */
export async function claimTask(
  taskId: number,
  assignee: string,
  idempotencyKey?: string,
): Promise<TaskResponse> {
  const headers: Record<string, string> = {};
  if (idempotencyKey) {
    headers['X-Idempotency-Key'] = idempotencyKey;
  }
  const endpoint = `/api/v1/tasks/${taskId}/claim`;
  const payload = await apiRequest<unknown>(endpoint, {
    method: 'POST',
    body: JSON.stringify({ assignee }),
    headers,
  });
  return parseTaskResponse(payload, `POST ${endpoint}`);
}

// ── Configurable Task Models (Task 12) ──────────────────────

/**
 * One discovered catalog model — the server's `GET /models` row (task #930:
 * the shape is declared once in `src/schemas/model-catalog.schema.ts` and
 * re-exported here for CLI consumers).
 */
export type { ModelCatalogEntry };

/** The `{ models, stale }` envelope returned by `GET /models`. */
export interface ModelCatalogResponse {
  models: ModelCatalogEntry[];
  stale: boolean;
}

/**
 * Fetch the runtime-discovered Claude model catalog. `stale: true` means the
 * static fallback was served (no API key / unreachable Models API).
 */
export async function listModels(): Promise<ModelCatalogResponse> {
  return apiRequest<ModelCatalogResponse>('/api/v1/models');
}

/**
 * Get the database-wide model-policy default (`ModelPolicy | null`).
 */
export async function getModelPolicyDefault(): Promise<ModelPolicyNullable> {
  return apiRequest<ModelPolicyNullable>('/api/v1/settings/model-policy');
}

/**
 * Set (or, with `null`, clear) the database-wide model-policy default.
 * Echoes the persisted policy back.
 */
export async function setModelPolicyDefault(
  policy: ModelPolicyNullable,
): Promise<ModelPolicyNullable> {
  return apiRequest<ModelPolicyNullable>('/api/v1/settings/model-policy', {
    method: 'PUT',
    body: JSON.stringify(policy),
  });
}

// ── Health check functions ──────────────────────────────────

/**
 * Check service health status.
 * Note: Health endpoint is public (no auth required), but CLI still sends API key.
 */
export async function checkHealth(): Promise<HealthResponse> {
  return apiRequest<HealthResponse>('/health');
}

// ── Spinner-wrapped API calls ───────────────────────────────

/**
 * Wrap an API call with a spinner.
 * The spinner description should match the operation (e.g., "Fetching tasks...").
 */
export async function withApiSpinner<T>(message: string, fn: () => Promise<T>): Promise<T> {
  return withSpinner(message, fn);
}
