import { z } from 'zod';
import { ErrorResponseSchema } from '../tasks/schemas.js';
import { ValueCharterSchema } from '../../../schemas/project.schema.js';
import { ModelPolicySchema } from '../../../schemas/model-policy.schema.js';
import { StoredScmCharterSchema } from '../../../schemas/scm-charter.schema.js';

export {
  DependencyGraphTreeResponseSchema,
  DependencyGraphGraphResponseSchema,
  DependencyGraphTextResponseSchema,
  DependencyGraphResponseSchema,
  DependencyGraphFormatSchema,
} from '../../../schemas/dependency-graph.schema.js';

/**
 * ProjectResponseSchema - Zod schema for project response
 */
export const ProjectResponseSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
  // WSJF (Phase 3.1): the parsed value charter rides on every project response
  // so the remote (REST + MCP proxy) path can read it back — re-interview
  // detection and post-write confirmation both depend on it. `null` when the
  // project has no charter. Optional so legacy callers / partial rows that omit
  // the column do not fail response serialization.
  value_charter: ValueCharterSchema.nullable().optional(),
  // Configurable Task Models (Task 13): the parsed per-project model policy
  // rides on every project response so the remote (REST + MCP proxy) path can
  // read it back after a create/update. `null` when the project has no policy
  // (the global `app_settings.model_policy_default` applies instead). Optional
  // so legacy callers / partial rows that omit the column do not fail response
  // serialization.
  model_policy: ModelPolicySchema.nullable().optional(),
  // Pluggable SCM (spec §6.3): the parsed per-project scm charter default rides
  // on every project response so the remote (REST + MCP proxy) `get_project`
  // path reads it back IDENTICALLY to the stdio surface — this parity is the
  // whole point of the field. `null` when the project has no scm default (the
  // precedence-2 fallback is then absent). Optional so legacy callers / partial
  // rows that omit the column do not fail response serialization.
  scm: StoredScmCharterSchema.nullable().optional(),
  // Archived project state (migration 021): `archived` is derived from
  // `archived_at` by the repository. All four are optional so a response from
  // an older server (which has none of them) still parses and reads as "not
  // archived". They MUST be listed here: this is a non-strict z.object, so any
  // field missing from it is silently stripped from every REST response.
  archived: z.boolean().optional(),
  archived_at: z.string().nullable().optional(),
  archived_by: z.string().nullable().optional(),
  archive_reason: z.string().nullable().optional(),
});

/**
 * POST /projects/:id/unarchive response (WFT #2542): the project plus the
 * ids of the tasks whose unarchive re-evaluation rolled back. Empty on a
 * clean pass. A non-empty list means the unarchive succeeded but those tasks
 * kept their old state; unarchiving again retries them.
 */
export const UnarchiveProjectResponseSchema = ProjectResponseSchema.extend({
  reevaluation_failed_task_ids: z
    .array(z.number().int())
    .describe(
      'Tasks whose re-evaluation after the unarchive rolled back and kept their old state. ' +
        'Empty on a clean pass. Unarchive again to retry them.',
    ),
});

/**
 * Client-side parse of the unarchive response: `reevaluation_failed_task_ids`
 * is optional so a response from a server older than WFT #2542 still parses.
 */
export const UnarchiveProjectClientResponseSchema = ProjectResponseSchema.extend({
  reevaluation_failed_task_ids: z.array(z.number().int()).optional(),
});

export const ProjectListResponseSchema = z.array(ProjectResponseSchema);

/**
 * Paginated project list envelope returned by GET /projects.
 * Shape: `{ data: ProjectResponse[], total, limit, offset }`.
 */
export const ProjectListPaginatedResponseSchema = z.object({
  data: z.array(ProjectResponseSchema),
  total: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  offset: z.number().int().nonnegative(),
});

// Re-export ErrorResponseSchema for convenience
export { ErrorResponseSchema };
