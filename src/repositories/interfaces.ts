import type {
  ArchivedFilter,
  NonTerminalTaskCounts,
  Project,
  CreateProjectDTO,
  Task,
  CreateTaskDTO,
  UpdateTaskDTO,
  TaskFilters,
  Dependency,
  CreateDependencyDTO,
  Comment,
  CreateCommentDTO,
} from '../types/task.js';
import type { User, ApiToken, UserUpsertInput } from '../types/identity.js';
import type { Fib, WsjfSource } from '../types/wsjf.js';
import type { MutationReceiptStore } from '../db/mutation-receipts.js';

/**
 * Bounded pagination options accepted by every list-style repository call.
 * Both fields are optional at the type level; repositories apply sensible
 * defaults when callers omit them (typically: limit=50, offset=0).
 */
export interface PaginationOptions {
  limit?: number;
  offset?: number;
}

/**
 * Result of `archive` / `unarchive`. `changed` is `true` only when the call
 * actually moved the project between states (the UPDATE touched a row), so a
 * caller can emit exactly one event per transition and none on a no-op
 * without reading the project first.
 */
export interface ProjectArchiveResult {
  project: Project;
  changed: boolean;
}

/** Connection identity lets services reject unowned outer transactions. */
export interface IMutationRepository {
  readonly transactionKey: object;
  readonly inTransaction: boolean;
  readonly mutationReceipts: MutationReceiptStore;
  runInTransaction<T>(work: () => T): T;
}

export interface IProjectRepository extends IMutationRepository {
  findTaskHierarchy(projectId: number, limit: number): TaskHierarchyNode[];
  hasCrossProjectTaskChildren(projectId: number): boolean;
  create(dto: CreateProjectDTO): Project;
  findById(id: number): Project | null;
  /**
   * One page of projects ordered by name. `archived` selects which projects
   * are listed and defaults to `exclude` (archived projects omitted).
   */
  findAll(pagination?: PaginationOptions, archived?: ArchivedFilter): Project[];
  findByName(name: string): Project | null;
  update(id: number, updates: Partial<CreateProjectDTO>): Project;
  delete(id: number): void;
  /**
   * Project count for the same `archived` filter as `findAll` (default
   * `exclude`), ignoring pagination. Used to build list envelopes.
   */
  count(archived?: ArchivedFilter): number;
  /**
   * Archive a project: stamps `archived_at` (now), `archived_by` and
   * `archive_reason` (trimmed; blank is stored as NULL) and bumps
   * `updated_at`. `archivedBy` is the authenticated caller. Archiving an
   * already archived project changes nothing — the first archive is kept and
   * `changed` is `false`. Preconditions (non-terminal tasks, `force`) are the
   * service's concern. Throws if the project does not exist.
   */
  archive(id: number, archivedBy: string, reason?: string | null): ProjectArchiveResult;
  /**
   * Unarchive a project: clears `archived_at`, `archived_by` and
   * `archive_reason` and bumps `updated_at`. A no-op with `changed: false`
   * on a project that is not archived. Throws if the project does not exist.
   */
  unarchive(id: number): ProjectArchiveResult;
}

export interface CompletionRangeFilters {
  start: string; // ISO8601 inclusive
  end: string; // ISO8601 inclusive
  project_id?: number;
  assignee?: string;
}

/** Minimal, unpaginated facts used to validate task hierarchy mutations. */
export interface TaskHierarchyNode {
  id: number;
  project_id: number;
  parent_task_id: number | null;
}

export interface ITaskRepository extends IMutationRepository {
  findHierarchyNode(id: number): TaskHierarchyNode | null;
  findHierarchyChildren(parentId: number, limit: number): TaskHierarchyNode[];
  create(dto: CreateTaskDTO, tags?: string[]): Task & { tags: string[] };
  findById(id: number): (Task & { tags: string[] }) | null;
  findAll(pagination?: PaginationOptions): Array<Task & { tags: string[] }>;
  update(id: number, updates: UpdateTaskDTO): Task & { tags: string[] };
  /**
   * Guaranteed-task-sizing (#987, design spec §2/§3): SIZE-ONLY write. Sets
   * `wsjf_job_size` and the `wsjf_source` provenance map (with `jobSize`
   * stamped `'auto'`) while leaving the three Cost-of-Delay component columns
   * (`wsjf_value`, `wsjf_time_criticality`, `wsjf_risk_opportunity`) and their
   * JSON metadata UNTOUCHED — so a fresh task stays unscored for ranking but
   * becomes routable. This is the column-write half of the no-bypass invariant
   * (#628); the service layer wraps it together with the `auto_size` history
   * append in ONE `db.transaction(...)`. NOT reachable from any client schema
   * (`CreateTaskClientSchema` / `WsjfWriteSchema` reject size-only payloads).
   */
  writeAutoJobSize(id: number, jobSize: Fib, source: WsjfSource): Task & { tags: string[] };
  /**
   * Guaranteed-task-sizing (#992, design spec §5): the boot-sweep candidate
   * scan. Returns the `{ id, estimated_minutes }` pairs for every task whose
   * `wsjf_job_size IS NULL` and whose status is NOT terminal (∉ {done,closed})
   * — the exact set the idempotent boot sweep backfills via
   * `TaskService.autoSizeTask`. Returns ONLY the two columns the sweep needs
   * (id to address the row, estimated_minutes to feed `minutesToTier`) so the
   * scan stays cheap on a large backlog and never has to inflate full rows.
   * A second invocation after a successful sweep returns `[]` (idempotence).
   */
  findIdsWithNullJobSize(): Array<{ id: number; estimated_minutes: number | null }>;
  delete(id: number): void;
  /**
   * Filter + paginate tasks. `filters.limit`/`filters.offset` ride along on
   * the TaskFilters object so callers (CLI, MCP, REST) all share one shape.
   *
   * Archived projects: with no `filters.project_id`, tasks of archived
   * projects are omitted unless `filters.archived` is `include` (return them
   * too) or `only` (return nothing else). With `filters.project_id` the
   * project's tasks are always returned, archived or not.
   */
  findByFilters(filters: TaskFilters): Array<Task & { tags: string[] }>;
  findChildren(parentId: number, pagination?: PaginationOptions): Array<Task & { tags: string[] }>;
  /**
   * Total match count for the same filter set, ignoring pagination — the
   * `archived` rule of `findByFilters` included. Powers the `total` field in
   * the {data,total,limit,offset} envelope. Called with NO argument it is the
   * raw count of every task, archived projects included.
   */
  count(filters?: TaskFilters): number;
  /**
   * Count of one project's non-terminal tasks (`open`, `in_progress`,
   * `blocked`, `backlogged`) per status. Every status is present in the
   * result, zero included. Backs the archive precondition.
   */
  countNonTerminalByStatus(projectId: number): NonTerminalTaskCounts;
  /**
   * Ids (ascending) of one project's `blocked` tasks that have at least one
   * blocker and whose blockers are ALL `done`, whatever project the blockers
   * are in. A task blocked by hand (no dependency edge) is not returned.
   * Backs the re-evaluation that follows an unarchive.
   */
  findUnblockableIds(projectId: number): number[];
  /**
   * Ids (ascending) of one project's `open` or `in_progress` tasks that have
   * at least one child and whose children are ALL `done`, whatever project
   * the children are in. Backs the re-evaluation that follows an unarchive.
   */
  findCompletableParentIds(projectId: number): number[];
  /** Total children count for a parent task, ignoring pagination. */
  countChildren(parentId: number): number;
  /**
   * Atomic claim. The trailing `assigneeUserId` is the Phase-31 FK companion
   * to the existing TEXT `assignee`. When provided (including `null`), the
   * repository writes `assignee_user_id` alongside `assignee` in the same
   * CAS UPDATE; when omitted, the FK column stays NULL (matches legacy
   * 2-arg callers).
   */
  claimTask(
    id: number,
    assignee: string,
    assigneeUserId?: number | null,
  ): (Task & { tags: string[] }) | null;
  /**
   * Task #1003: claim renewal (heartbeat). Refreshes `claimed_at` (and
   * `updated_at`) for a task the SAME assignee already holds `in_progress`,
   * extending the claim-TTL window without changing assignee or status.
   * Returns the refreshed task, or `null` when the (id, assignee,
   * in_progress) predicate no longer matches (claim lapsed or stolen).
   */
  renewClaim(id: number, assignee: string): (Task & { tags: string[] }) | null;
  findCompletedInRange(filters: CompletionRangeFilters): Array<Task & { tags: string[] }>;
}

export interface IDependencyRepository {
  create(dto: CreateDependencyDTO): Dependency;
  findAll(): Dependency[];
  findByTaskId(taskId: number): Dependency[];
  findBlockingTask(taskId: number): Dependency[];
  delete(taskId: number, blocksTaskId: number): boolean;
  deleteByTaskId(taskId: number): void;
}

export interface ICommentRepository {
  create(dto: CreateCommentDTO): Comment;
  findByTaskId(taskId: number, pagination?: PaginationOptions): Comment[];
  findById(id: number): Comment | null;
  delete(id: number): boolean;
  countByTaskId(taskId: number): number;
}

/**
 * Repository for the `users` table.
 *
 * Phase 27 shipped the read methods. Phase 28 (Plan 28-02) added the
 * `findByEmail` read method needed by the `tasks db mint-token` CLI
 * (`--user <id|email|displayName>` resolution). Write paths are still
 * deferred: identity-row writes land in Phase 29 (JIT OIDC provisioning)
 * and Phase 30 (CLI device-code flow).
 */
export interface IUserRepository {
  /** Lookup a single user by primary key. */
  findById(id: number): User | null;
  /** Lookup by the composite (oidc_provider, oidc_sub) identity. */
  findByOidcSub(provider: string, sub: string): User | null;
  /** Lookup by the Slack user identifier (e.g. `U0123ABC`). */
  findBySlackUserId(slackUserId: string): User | null;
  /** Lookup an `is_legacy=1` user by display_name — idempotency key for seeder. */
  findLegacyByDisplayName(displayName: string): User | null;
  /**
   * Lookup an `is_service_account=1` user by display_name. Used by the MCP
   * boot (`mcp-bot`) and Slack fallback (`slack-bot`) handlers to resolve
   * their service-account `users.id` once at startup. Returns null when no
   * row matches (and silently for null/undefined/empty input — these are
   * treated as "no such name"). Backed by the partial UNIQUE index
   * `idx_users_slack_bot` (covers any service-account display_name).
   */
  findServiceAccountByName(name: string): User | null;
  /**
   * Case-insensitive email lookup (`WHERE LOWER(email) = LOWER(?)`).
   * Returns the lowest-id row when duplicates exist (`ORDER BY id ASC LIMIT 1`);
   * v1.6 has no UNIQUE on `email`.
   *
   * @throws TypeError when `email` is null, undefined, or empty.
   */
  findByEmail(email: string): User | null;
  /** Admin: list every user, ordered by id ASC. */
  listAll(): User[];
  /**
   * Insert a new user provisioned by OIDC just-in-time. The row's
   * `oidc_provider` and `oidc_sub` columns are both set; `is_legacy` and
   * `is_service_account` default to 0. Returns the freshly-inserted row
   * with the database-assigned `id` and `created_at` populated.
   *
   * @throws TypeError when any required field is null/undefined/empty.
   * @throws better-sqlite3 SqliteError on UNIQUE violation
   *         (`oidc_provider`, `oidc_sub`) — caller handles the race with
   *         findByOidcSub.
   */
  insert(input: UserUpsertInput): User;
  /**
   * Apply email + displayName drift to an existing row. Either field may
   * be omitted from the patch (no-op for that column). Returns the fresh
   * row after update; returns `null` when `id` does not exist (no row
   * affected). Never mutates oidc_provider/oidc_sub/created_at/is_legacy/
   * is_service_account/disabled_at.
   *
   * @throws TypeError when `id` is non-positive.
   */
  updateProfile(id: number, patch: { email?: string | null; displayName?: string }): User | null;
}

/**
 * Repository for the `api_tokens` table.
 *
 * Phase 27 introduced the read-only methods; Phase 28 (Plan 28-02) added
 * the write methods (`insert`, `revoke`, `touchLastUsed`) that mint, revoke,
 * and observe PATs.
 */
export interface IApiTokenRepository {
  /** Lookup a single token row by primary key. */
  findById(id: number): ApiToken | null;
  /**
   * Lookup by SHA-256 hash. Does NOT pre-filter `revoked_at IS NULL` —
   * Phase 28's auth chain layers that check on top.
   */
  findByHash(hash: string): ApiToken | null;
  /** List all tokens owned by a user, newest first (`created_at DESC`). */
  listByUser(userId: number): ApiToken[];
  /**
   * Insert a fresh token row. Returns the inserted row, including the
   * autogenerated `id` and DB-defaulted `created_at`. `scopes` defaults to
   * `'[]'`; `expiresAt` defaults to NULL; `projectId` — the optional project
   * binding from Security Audit finding M1 / task #1635 — defaults to NULL,
   * which means "unbound / every project" (the pre-#1635 behaviour).
   *
   * Throws on FK violation (`userId` references a non-existent user, or
   * `projectId` references a non-existent project), on `InvalidScopeError`
   * (a scope outside the canonical taxonomy) and on
   * `InvalidProjectBindingError` (a binding that is not a positive integer).
   */
  insert(input: {
    userId: number;
    name: string;
    prefix: string;
    suffix: string;
    hash: string;
    scopes?: string;
    expiresAt?: string | null;
    projectId?: number | null;
  }): ApiToken;
  /**
   * Mark a token as revoked. Scoped by `user_id` so users cannot affect
   * each other's tokens. Returns `true` iff exactly one row was updated
   * (matches `(id, user_id)` AND is not already revoked); otherwise
   * `false`. By design, "wrong user" and "no such token" both return
   * `false` so callers cannot distinguish existence by response.
   */
  revoke(id: number, userId: number): boolean;
  /**
   * Best-effort observational write of `last_used_at = datetime('now')`.
   * No-op when `id` does not exist (no throw). The auth chain calls this
   * asynchronously after a successful PAT match; failures are logged but
   * never block the request. Plan 28-06 layers a debounce on top
   * (PAT-03).
   */
  touchLastUsed(id: number): void;
}

// Security Audit finding M1 (task #1620) — canonical PAT scope taxonomy,
// re-exported here so repository consumers (and the four downstream tasks
// that build on it: #1621, #1622, #1623, #1631, #1635) can import the
// scope constant set + `satisfies`-style predicate from this barrel
// alongside the repository interfaces they already depend on. The source
// of truth lives in `../schemas/pat-scope.schema.js`.
export {
  PAT_SCOPES,
  PatScopeSchema,
  isPatScope,
  findUnknownScopes,
  scopeSatisfies,
} from '../schemas/pat-scope.schema.js';
export type { PatScope } from '../schemas/pat-scope.schema.js';

/**
 * Security Audit finding M5 (task #1629): append-only writer + bounded
 * readers for the `audit_events` table (created by migration 018, task
 * #1628). The table itself enforces append-only via `BEFORE UPDATE` /
 * `BEFORE DELETE` triggers that `RAISE(ABORT, ...)` — see the migration's
 * doc comment. The type-level half of that guarantee lives HERE: this
 * interface exposes only `append` plus bounded, newest-first query helpers
 * and deliberately has NO `update`/`delete` member (not even a throwing
 * stub) so no caller can even compile a mutation call against it.
 */

/** One audit-event write. `metadata`, if present, is a JSON-serializable blob. */
export interface AuditEventRecord {
  actorType: string;
  actorId: string;
  tokenId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown> | null;
}

/** An audit-event row as read back (JSON `metadata` column parsed). */
export interface AuditEventRow {
  id: number;
  timestamp: string;
  actor_type: string;
  actor_id: string;
  token_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  request_id: string | null;
  metadata: Record<string, unknown> | null;
  /**
   * Hash-chain link columns (migration 019). `prev_hash` is the previous
   * row's `row_hash` (or the 64-zero genesis constant for the first row);
   * `row_hash` is the SHA-256 over this row's content plus `prev_hash`. Both
   * are NULL only for a row inserted around the repository, which
   * {@link IAuditEventRepository.verifyChain} reports as a break.
   */
  prev_hash: string | null;
  row_hash: string | null;
}

export interface IAuditEventRepository {
  /** Append one immutable audit-event row. Returns the new row id. */
  append(record: AuditEventRecord): number;
  /**
   * Walk the hash chain in `id` order. Returns the id of the first row whose
   * link or content hash does not verify, or `null` when the trail is intact.
   */
  verifyChain(): number | null;
  /** Bounded, newest-first (timestamp DESC, id DESC) trail for one actor. */
  findByActor(actorId: string, limit: number): AuditEventRow[];
  /** Bounded, newest-first (timestamp DESC, id DESC) trail for one resource. */
  findByResource(resourceType: string, resourceId: string, limit: number): AuditEventRow[];
  /**
   * Bounded, newest-first (timestamp DESC, id DESC) trail within an
   * inclusive ISO8601 `[start, end]` timestamp range.
   */
  findByTimeRange(start: string, end: string, limit: number): AuditEventRow[];
}
