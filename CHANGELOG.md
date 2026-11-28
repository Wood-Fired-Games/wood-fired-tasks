# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Each release groups changes under `Added`, `Changed`, `Fixed`, and `Security`.
Security-relevant items (auth, secret handling, network exposure, dependency
vulnerabilities, supply-chain pinning) are always called out under `Security`.

## [Unreleased]

### Fixed
- `tasks logout` now revokes tokens issued by `tasks login`: `DELETE /api/v1/me/tokens/active` lets a token revoke itself whatever its scopes, and logout reports success only when the server confirms (WFT #2679).

## [2.10.0] - 2026-11-25

### Upgrade notes
- **Migration 021** adds three nullable columns to `projects`
  (`archived_at`, `archived_by`, `archive_reason`). No table rewrite, no
  backfill, no project becomes archived. Rolling back drops the columns and
  with them any archive state (see `docs/RELEASE.md`).

### Added
- **Archived project state.** A finished project can be archived instead of
  deleted: it stays readable by id, leaves default listings and refuses every
  write except comments and deleting the project (422 `project_archived`)
  until it is unarchived.
  - REST `POST /api/v1/projects/:id/archive` (body `{reason?, force?}`) and
    `POST /api/v1/projects/:id/unarchive`, `write` scope; a project-bound
    token may archive only its own project.
  - MCP `archive_project` and `unarchive_project`, on stdio and remote (33
    tools in total).
  - CLI `tasks project-archive <id> [--reason <text>] [--with-unfinished]`
    and `tasks project-unarchive <id>`. `--with-unfinished` requires
    `--reason`; the global `--force` only skips prompts and never forces an
    archive.
  - Slack `/tasks project-archive <id> [reason]` and
    `/tasks project-unarchive <id>`, for a Slack user mapped to a tracker
    user only. There is no force from Slack.
  - `archived` listing filter (`exclude` default, `include`, `only`) on
    `GET /projects`, `GET /tasks`, `list_projects`, `list_tasks`; CLI
    `--include-archived` / `--archived-only` on `project-list` and `list`.
    Naming a project's id always returns its tasks.
  - `project.archived` and `project.unarchived` events on SSE and as
    `wft-router` `on:` values; `archived_projects` in `/health/detailed`.
- **Archiving is refused while tasks are unfinished** (`open`,
  `in_progress`, `blocked`, `backlogged`): 422
  `project_has_unfinished_tasks` with the counts per status in `details`.
  `force: true` with a `reason` archives anyway without changing any task.
- **Unarchive re-evaluates the project**: blocked tasks whose blockers all
  finished meanwhile are opened and parents whose children are all done are
  completed. The result carries `reevaluation_failed_task_ids` on REST, both
  MCP transports, the CLI and Slack; the CLI exits 0 and warns on stderr
  when it is non-empty. A repeated unarchive retries only those tasks (or
  finishes a pass a thrown query left unfinished), and only within the same
  server process; after a restart, archive and unarchive again.

### Changed
- **Device sign-in:** `tasks login` tokens have `read`/`write` scopes and a 90-day expiry; the approval page names the requesting machine and offers Deny; issuance is audited; Windows credentials files are owner-only.
- **`wft-router` sweeps skip archived projects.** A rule with a numeric
  `project:` is skipped when the project is archived; a failed project
  lookup logs `wft_router_sweep_project_lookup_failed` and runs the rule
  (fail open).
- **Bash completion is per command.** It offers only the flags of the
  command being completed plus the global flags, and completes the
  subcommands of `db`, `docs`, `service` and `models` and then their flags.

## [2.9.0] - 2026-10-21

Install-hygiene release. `npm i -g wood-fired-tasks` no longer prints any
`npm warn deprecated` lines, and CI now fails if one comes back. **The minimum
Node.js version rises to 22.14.0** — see the upgrade notes.

### Upgrade notes
- **Node.js 22.14.0 or newer is required** (was any 22.x). better-sqlite3 13's
  prebuilt binaries need Node-API 10, which first shipped in Node 22.14.0;
  on older 22.x releases `new Database()` crashes. Check with `node --version`
  before upgrading. No database or configuration changes are needed.

### Added
- **CI fails if a global install prints a deprecation warning.** The
  cross-OS `global-install-smoke` job now checks the output of
  `npm i -g` of the freshly packed tarball and fails on any
  `npm warn deprecated` line, printing each one with its `npm ls`
  dependency path. Other npm warnings (e.g. Windows `npm warn cleanup`
  EPERM noise) are shown but not counted.

### Changed
- **Umzug replaced by an in-house migration runner** (`src/db/migrate.ts`).
  No user action: it reads the same `_migrations` table, so existing
  databases see nothing pending. Removing umzug drops the `lodash.get` and
  `lodash.isequal` deprecation warnings from `npm i -g wood-fired-tasks`.
- **better-sqlite3 12 → 13.** `npm i -g wood-fired-tasks` no longer prints the
  `prebuild-install` deprecation warning: 13.x ships its prebuilt binaries in
  the package itself. Those binaries need Node-API 10, so `engines.node` is
  now `>=22.14.0` (older 22.x releases crash on `new Database()`). The bundled
  `wft-router` package moves to the same versions.
- **Contributor `npm ci` needs npm 11.21.1 or newer.** npm drops
  better-sqlite3's `gypfile: false` when installing from a lockfile and
  compiles it from source instead (npm/cli#9837), which fails on machines
  without a C++ toolchain. `package.json` `allowScripts` denies that synthetic
  build; older npm ignores the field. CI runs every `npm ci` through npm 11.21.1
  (`npx --yes npm@11.21.1 ci`); global installs still use the runner's stock
  npm, matching what Node 22 users have.
- Contributor `npm ci` no longer warns about the deprecated `whatwg-encoding`:
  a dev-only `overrides` entry moves cheerio's `encoding-sniffer` to 1.0.2,
  which uses `@exodus/bytes` instead.

## [2.8.0] - 2026-10-20

Maintenance and security release. Updates runtime dependencies past one
critical and one high advisory, restores nightly mutation testing, and fixes the
web tokens page's expiry timezone. **One API input became stricter** — see the
upgrade notes.

### Upgrade notes
- **Date-time inputs must include seconds.** `2026-10-20T10:00Z` is now
  rejected with 400; send `2026-10-20T10:00:00Z`. This applies to the task
  list filters (`due_before`, `due_after`, `updated_before`, `updated_after`)
  over REST, MCP and the CLI, and to `expiresAt` on `POST /api/v1/me/tokens`.
  Values produced by `Date.prototype.toISOString()` are unaffected.

### Changed
- **REST date-time inputs now require seconds.** zod 4.6 aligns
  `datetime()` with RFC 3339, so the `due_before` / `due_after` /
  `updated_before` / `updated_after` task filters and the `expiresAt` field of
  `POST /api/v1/me/tokens` reject minute-precision values such as
  `2026-10-20T10:00Z`; send `2026-10-20T10:00:00Z`. The OpenAPI `pattern` for
  every `date-time` field is updated to match.
- Dev toolchain: Stryker 10, @fast-check/vitest 0.5, Biome 2.5.15,
  dependency-cruiser 18.6. vitest stays on 4.x: Stryker 10's vitest runner
  selects tests by space-joined names, but vitest 5 matches `" > "`-joined
  names, so under vitest 5 no test ran for most mutants and they were scored
  as survived. TypeScript stays on 6.x until dependency-cruiser supports
  TypeScript 7. Dependabot ignores major updates to both. The `@babel/core` 7.x security override
  is dropped: its only consumer, Stryker 10, uses Babel 8, and forcing 7.x
  crashed the instrumenter.

### Fixed
- **Web tokens page: "Expires at" is now UTC regardless of the server's
  timezone** (task #2110). The `datetime-local` value was parsed in the
  server's local timezone, so the stored expiry was off by the server's UTC
  offset. The field is now labelled UTC, parsed as UTC, and malformed or
  rolled-over values (e.g. month 13) are rejected with 400.
- CI `host-manifests` no longer fails on systemd diagnostics about the runner
  image's own units (newer systemd flags `CPUAccounting=` there); diagnostics
  about the wft-router unit still fail the job.
- Nightly mutation testing completes again: the api-core shard (and three
  shards close to the cap) are split so every shard fits the 300-minute job
  limit (src/config/env.ts is split by line range), and Stryker's dry-run
  timeout is raised from 5 to 20 minutes.

### Security
- Runtime dependencies: `@modelcontextprotocol/sdk`, `fastify`,
  `proxy-addr`, `fast-uri`, `ip-address` and `smol-toml` updated past
  published advisories. zod 4.6, @fastify/formbody 9.
  One moderate advisory remains (`sprintf-js`, reached only through umzug's
  CLI argument parser; no patched release exists).

## [2.7.0] - 2026-09-25

Security release. Lands the remediation of the 2.5.0 security audit: PAT scopes become a real authorization boundary on every surface, mutations are recorded to a tamper-evident audit trail, and several controls that failed open when `NODE_ENV` was unset now fail closed. **Read the upgrade notes before deploying** — some defaults changed.

### Upgrade notes
- **`NODE_ENV` unset now means production posture.** Security controls that
  previously keyed off `NODE_ENV === 'production'` (session cookie `Secure`
  flag, Swagger UI) treat an absent `NODE_ENV` as hardened. Set
  `NODE_ENV=development` explicitly for a local development server.
- **Non-loopback `HOST` requires production posture.** An explicit
  `NODE_ENV=development|test` combined with a routable `HOST` (e.g. `0.0.0.0`)
  is now a boot-time configuration error (exit 78). Use a loopback `HOST`, or
  set `NODE_ENV=production` for a real deployment.
- **PAT scopes are enforced.** A token's scopes (`read` < `write` < `admin`)
  now gate REST routes and stdio MCP tools; out-of-scope requests get `403`.
  Tokens minted before this release with no (or unrecognized) scopes keep full
  access, and session-cookie auth is unaffected. Minting a token with a scope
  outside the taxonomy is now rejected (`400` / non-zero CLI exit).
- **`WFT_STRICT_EVIDENCE` defaults on.** `update_task` now rejects fabricated-
  looking verification evidence unless `WFT_STRICT_EVIDENCE=false` is set.
- **Swagger UI requires an explicit opt-in and a dev install.**
  `ENABLE_SWAGGER_IN_PRODUCTION=true` is required in every environment, and
  `@fastify/swagger-ui` is now a devDependency, so an npm production install
  serves no `/docs` at all.
- **wft-router webhooks** refuse link-local targets (`169.254.0.0/16`, incl.
  cloud metadata endpoints) unless `WFT_ROUTER_ALLOW_LINK_LOCAL` is set, and
  no longer follow redirects transparently.
- **Migrations 018–020 run automatically on first start and are forward-only**
  in practice: take a database backup before upgrading so a rollback to 2.6.x
  is a file restore.
- Installs created before this release may hold world-readable secret files;
  run `tasks doctor` to find them and `chmod 600` what it reports.

### Added
- Tamper-evident audit trail: append-only `audit_events` table (migration 018)
  with a SHA-256 hash chain (migration 019) and a `verifyChain()` check.
  Every authenticated REST mutation and every stdio MCP mutation appends one
  row (principal, action, resource, status).
- `GET /api/v1/audit-events` — admin-scoped, read-only query surface
  filterable by actor, resource, or time range; limit-bounded, no unfiltered dump.
- Optional per-PAT project binding (`projectId` on `POST /me/tokens`,
  migration 020), enforced alongside the scope tier: a bound token gets `403`
  on any other project.
- `tasks doctor` flags group/other-readable secret-bearing files (database and
  its `-wal`/`-shm` sidecars, `.claude.json` and its `.bak`/`.tmp` siblings).
- `tasks whoami` shows the calling PAT's scopes and project binding, read from a
  new `token` block on `GET /api/v1/me` (PAT callers only).

### Changed
- Canonical PAT scope taxonomy (`read`/`write`/`admin`) validated at mint time
  across API, device-flow and CLI (`tasks db mint-token --scopes`).
- Every authenticated route declares its required scope; a drift guard fails
  the build when a route is added without one.
- Rate limiting is two-tier: an IP-keyed layer before auth keeps brute-force
  protection, and a principal-keyed layer after auth gives each token/user its
  own bucket instead of collapsing everyone behind a proxy into one.

### Security
- Stdio MCP enforced no per-call authorization — any configured key could run
  every mutating tool. It now enforces PAT scopes on all 13 mutating tools.
- Fail-closed posture flag: an absent `NODE_ENV` no longer silently serves
  unauthenticated Swagger UI or sends the session cookie without `Secure`.
- wft-router: redirect targets are re-validated on every hop (max 5), closing
  an SSRF bypass of the webhook allowlist; link-local targets refused by default.
- Database file and WAL/SHM sidecars created `0600`; `.claude.json`
  `.tmp`/`.bak` writes tightened to `0600`.
- `@fastify/static` (unfixed HIGH advisory) removed from the production
  dependency tree; the four fixable HIGH production advisories remediated.
  `npm audit --omit=dev` reports zero vulnerabilities.
- Dev-only: vitest family 4.1.10 → 4.1.11 (Vitest mocker path-traversal
  advisory); full `npm audit` reports zero vulnerabilities.
- SECURITY.md corrected: Slack runs in Socket Mode, so there is no inbound
  signed-request endpoint in scope.

## [2.6.0] - 2026-09-09

### Added
- Native Codex setup through `wood-fired-tasks setup --target codex`, including
  a skills-only mode, 17 discoverable workflows, bundled shared references,
  and local/remote MCP configuration that preserves existing servers.
- Ownership-aware Codex skill refresh during setup and self-update, preserving
  user edits and unrelated skills. Documented installation, invocation, reload,
  migration, and limits for workflows requiring delegation or specific models.
- Packaged installation, reinstall, and real self-update checks for Codex on
  Linux, macOS, and Windows, including isolated paths containing spaces.

### Fixed
- Align the development TypeScript compiler with dependency-cruiser's supported
  range so architecture checks inspect source modules instead of passing empty scans.
- Reject Codex skill conflicts before remote authentication can replace saved
  credentials; recovery instructions identify the appropriate agent target.
- Respect npm's successful exit status when Windows native-module cleanup emits
  a permission warning, while retaining fatal handling for failed updates.
- Replace a brittle fixed MCP startup delay in tests with bounded readiness polling.

### Security
- Numeric `TRUST_PROXY` hop counts now ignore forwarded headers, matching the
  upstream spoofing fix. Deployments using integers must switch to explicit
  trusted proxy IP/CIDR allowlists; the default remains untrusted.
- Refresh production dependencies to resolve all currently reported production
  advisories; the production dependency audit reports zero vulnerabilities.
- Pin non-secret MCP database/credential paths for filtered host environments;
  isolate smoke credentials and reject managed skill symlinks and user-file conflicts.

## [2.5.0] - 2026-07-19

### Added
- **Pluggable source control (git / perforce / none).** Source-control actions
  are no longer git-only. A single adapter CLI — `tasks scm <verb>` — resolves a
  per-repo backend and dispatches every SCM primitive (`detect`, `baseline`,
  `status`, `changed-files`, `stage`, `record`, `change-id`, `publish`,
  `open-review`, `isolate`, `teardown-isolation`, `reset-hard`) through one
  chokepoint, printing a single-line JSON envelope with stable error codes and a
  fixed exit-code convention. Backend selection is a committed, repo-local
  `.tasks/scm.json` (Zod-`.strict()`-validated) with precedence
  file → project-charter `scm` → auto-detect (`.git` → git, `.p4config` →
  perforce, else none); an invalid config is a hard error, never a silent
  fallback. Backends: **git** (byte-for-byte parity, never `git add -A`),
  **perforce** (commit = submit = publish collapse, per-context numbered
  changelists, post-submit renumber capture, accept-safe conflict retry-once),
  and **none** (no VCS ops; a per-context digest manifest under `.tasks/.scm/`
  drives baseline/diff verification, with empty change-ids a legitimate evidence
  state). A central exclusion list guards `stage`/`record` across all backends,
  and cross-repo runs resolve per-repo with isolation capability taken as the MIN
  across touched repos. Fully opt-in and backward compatible: repos with no
  `.tasks/scm.json` auto-detect to git and behave exactly as before. See
  [`docs/SCM.md`](docs/SCM.md) and the design spec at
  `docs/superpowers/specs/2026-07-16-pluggable-scm-design.md`.
- **Perforce experimental-backend warning surfaced to tooling.** When the
  resolved backend is perforce, the `tasks scm <verb>` envelope's
  `warnings[]` now carries a stable `perforce backend is experimental — see
  docs/SCM.md` string (git/none emit none), so downstream tooling consumers
  see the label without having to read the docs.
- **CI: nightly + `workflow_dispatch` real-p4d suite.** A new workflow runs
  the env-gated real-p4d integration suite
  (`WFG_TESTS_REAL_P4=1 perforce-real-p4d.test.ts`) against a real `p4d`
  server on a schedule and on demand — never a required PR check, so it
  can't block merges — installing `p4` via a sha-pinned Helix Command-Line
  binary. This is the perforce graduation gate (see below).

### Changed
- **Pluggable-SCM hardening.** Follow-up robustness pass over the adapter
  (preflight memoization, none-mode empty-change-id evidence handling,
  git-parity byte-identical smoke coverage, and skill migrations off raw
  `git` onto `tasks scm` read verbs). The **perforce backend is
  experimental** and graduates once the real-p4d integration suite (added
  to CI above) runs green in CI. `docs/SCM.md` now has a Quickstart with a
  worked example per backend.
- **Setup mode-conversion is now a real conversion, not an accretion.**
  Switching `tasks setup` between `--remote` and `--local` used to leave
  both modes' MCP entries in `~/.claude.json`, leave the other mode's
  credentials authenticating the CLI, and never actually create a database
  for "local" mode. Setup into mode X now removes mode Y's claim on every
  shared surface: the other mode's `~/.claude.json` server entry is removed
  atomically, stale non-loopback credentials are reconciled (interactive
  prompt to delete, loud warning under `--no-input`, never a silent
  deletion), and `--local` eagerly bootstraps and migrates the local
  database at the resolved path.
- **CLI base-URL precedence now honors `credentials.active.server`.** Order
  is flag > `API_BASE_URL` env (incl. `.env`) > `credentials.active.server`
  > localhost default, closing the split-brain where `tasks whoami` and the
  data-plane client could disagree with each other after a mode conversion.
  `tasks setup --mode local|remote` is now a discoverable alias for the
  existing switch flags.
- **Post-conversion local setup guides you to log in.** If a fresh or
  converted local setup ends with no usable loopback credential, setup now
  prints next-step login guidance (`tasks login` / `--token` /
  `mint-token`) instead of leaving the next command to fail with a silent
  401. Interactive TTY offers to run login immediately; `--no-input` prints
  guidance only; setup itself never blocks.
- **MCP validation errors now name the failing field(s).** A validation
  failure surfaces the failing field name(s) and detail (first 3, 300-char
  cap, `(+N more)` tag) in the `McpError` message text instead of a bare
  "Validation failed", fixing opaque errors like the `wsjf.jobSize` mismatch
  class; `data.fieldErrors` is unchanged for structured consumers.
- **Doc-drift guards hardened.** The REST-route drift guard now discovers
  route files recursively under `src/api/routes/` instead of trusting a
  hard-coded list; a new agent-context manifest-completeness guard (rule 8)
  walks `docs/**/*.md` and fails when a doc ships untracked by the manifest
  and its allowlist; new recipe-count/duplicate-row guards (rules 9-10)
  keep README/AGENTS.md/llms.txt recipe counts and tables from silently
  rotting; a forbidden-content scan (rule 7) rejects secret shapes,
  machine-absolute paths, and non-project emails in checked-in docs.
- **`docs/SCM.md` accuracy + full indexing pass.** Contradictions, stale
  perforce wording, and the precedence description are fixed; the doc now
  ships in the npm tarball and is indexed in `DOCS_CATALOG`, `llms.txt`,
  the docs index, the agent-context manifest, `CLI.md`, and `REPO_MAP`.
- **Stale hand-counts fixed across README/docs** (migration count,
  docs/README tool count, AGENTS.md/llms.txt recipe counts), now enforced
  by the new consistency guards above so they can't silently rot again.
- **Dev toolchain: TypeScript upgraded to the 7.0 native port** (7.0.2),
  alongside grouped Dependabot dependency refreshes (the `npm-patch` and
  `npm-minor` update groups). The project compiles and its full test suite
  passes on TypeScript 7; no REST, MCP, or CLI runtime surface changed. This
  is a dev-dependency/build-toolchain change only — installed package
  consumers are unaffected.

### Fixed
- **Nightly mutation testing restored on TypeScript 7.** The TypeScript 7
  native port removed `ts.parseConfigFileTextToJson`, which Stryker's sandbox
  tsconfig preprocessor and its `typescript` checker both call, so every
  mutation shard died at startup with
  `TypeError: ts.parseConfigFileTextToJson is not a function` — no Stryker
  release (≤ 9.6.1, the latest) supports the TS 7 compiler API yet. `tsc` and
  the main CI/build stayed green, so mutation testing was the only casualty.
  `stryker.config.js` now drops the `typescript` checker and keeps
  `tsconfig.json` out of Stryker's sandbox via `ignorePatterns`, which no-ops
  the crashing preprocessor path while retaining sandbox mode and leaving the
  sharded nightly, aggregate scoring, and threshold gate unchanged. The
  now-unused `@stryker-mutator/typescript-checker` dev dependency was removed.
  Trade-off: mutants that would previously be filtered as compile errors now
  run through vitest and are scored as killed/survived like any other mutant —
  revert both changes once Stryker supports TypeScript 7.

### Upgrade notes
- **A repo with both `.git` and a Perforce marker now fails closed.** If a
  repo root has both `.git` and a Perforce marker (including a matching
  `$P4CONFIG`) and no `.tasks/scm.json`, backend auto-detect now refuses
  the ambiguity with `CONFIG_INVALID` (exit 2) instead of silently
  defaulting to git. If this affects you, commit an explicit
  `.tasks/scm.json` naming the intended backend.

## [v2.4.0] - 2026-07-09

Quality release for the `/tasks:*` skill pipeline (decompose → loop → loop-dag →
audit → tasks-verifier → integration-auditor). Raises the accuracy, verifiability,
and consistency of the pipeline's output across any model in any role. All changes
are backward compatible — no REST, MCP, or CLI surface changed.

### Added
- **§S execution ledger** — mandatory per-step tracking mirrored into the harness
  todo list across all four orchestrators (loop, loop-dag, decompose, audit), so a
  skipped step is a visible defect rather than a silent omission.
- **§T decomposition artifact reuse** — executors reuse a `/tasks:decompose` run's
  `## Recon Summary`, `## Candidates`, and `## Dependency Edges` to seed worker
  briefs instead of re-deriving context from scratch.
- **Per-AC evidence map in worker reports** — every acceptance criterion maps to
  concrete, re-checkable evidence (`path:line`, command exit, git ref), and no AC may
  be omitted to hide a gap.
- **Verifier self-validation CLI** — `npm run -s validate:evidence` validates a
  verifier's emitted JSON against the authoritative `VerificationEvidenceSchema`
  before it is written back; unavailability is detected by output shape, not npm's
  suppressed `Missing script` text.
- **Audit grade-up-to-cap + Verdict Drift** — the `/tasks:audit` cost cap grades the
  highest-signal subset under the $5 ceiling (`budget_count = 16`) instead of halting
  at zero, and a `## Verdict Drift` section surfaces audit-vs-loop disagreements
  (cost-cap-deferred tasks excluded to avoid spurious `PASS → PARTIAL` rows).
- **Decompose grounding + checks** — candidate tasks carry `target_files` hints, a
  Step 3b AC-checkability lint, and a Step 4b predicted-file-overlap check that feeds
  the topology's dependency edges.
- **loop-dag mandatory per-wave build+test on the integrated tree** — each wave is
  validated on the integrated worktree before the next frontier is computed.
- **Verdict-enum unification + cross-field guards** — `VerifierVerdictSchema` is
  derived from the single-source `VERIFICATION_VERDICTS`, and a `superRefine` rejects
  contradictory audit entries (`cost_cap_deferred`/`no_acceptance_criteria` with a
  populated `verifier_verdict`).

### Fixed
- **Validator-unavailable detection** — the verifier fallback now keys on output
  shape (non-zero exit without an `INVALID VerificationEvidence:` line), fixing the
  case where `npm run -s` suppressed the marker in foreign repos.
- **Per-check `.strict()`** on `VerificationEvidence` items — unknown per-check keys
  are now rejected, matching the §G repair-protocol contract.
- **Hermetic disk stats in doctor tests** — a `doctorDiskDefaults.statfs` injection
  seam stops a nearly-full host disk from flipping unrelated exit-code assertions.
- **§6c NOT_VERIFIED split** — verifier-emitted NOT_VERIFIED stays `in_progress`
  while dispatch-failure NOT_VERIFIED goes to `blocked`, removing the prior
  contradiction.
- **§A→§L anti-fabrication cross-references** corrected in `loop.md`.
- **Always-on `additional_observations`** carries the orchestrator's Step-5 results
  the verifier cites instead of re-running the suite; the input-vs-output naming
  collision was resolved (assessment now emitted as a dedicated check).
- **`base_sha` base-integrity check** documented in the verifier contract, with the
  exit-1 (not a descendant) vs exit-128 (base unknown in a shallow clone) distinction.
- **Design-gate tests** now pin mandated actions (not just section labels), and §S
  names a concrete `## Ledger Defects` artifact anchor.

### Security
- Bumped dev-only transitive dependencies via `overrides` — `undici` → 7.28.0,
  `esbuild` → 0.28.1, `@babel/core` → 7.29.6 — clearing 8 Dependabot alerts (2 high,
  2 medium, 4 low). The production dependency tree was already clean
  (`npm audit --omit=dev` reported 0), so no runtime surface was affected.

## [v2.3.0] - 2026-06-27

Security-hardening release remediating issues #74, #72, and #75 (reported by the
Stafficy agent). All changes are backward compatible — defaults reproduce prior
behavior.

### Added
- **Proxy-aware rate limiting** (#75). New `TRUST_PROXY` env var (default **off**;
  accepts `true`, an integer hop count, or a comma-separated IP/CIDR allowlist)
  wired into the Fastify factory so `request.ip` derives from `X-Forwarded-For`
  only when a proxy is trusted. The rate limiter gains an explicit `keyGenerator`
  that keys on the authenticated principal when present, else `request.ip`.
- **Per-route auth/device rate limits** (#75). `/auth/login`, `/auth/callback`,
  `/auth/device/code`, and `/auth/device/verify` get a tighter budget
  (`RATE_LIMIT_AUTH_MAX`, default 10); `/auth/device/token` gets a looser one for
  CLI polling (`RATE_LIMIT_DEVICE_TOKEN_MAX`, default 30). `RATE_LIMIT_MAX` and
  `RATE_LIMIT_TIME_WINDOW` are now part of the validated `src/config/env.ts`
  schema instead of raw `process.env` reads.

### Security
- **Slack mrkdwn injection** (#74). User-controlled task/project/comment text
  (titles, descriptions, names, comment author + body, assignee, tags) is now
  escaped via a new `escapeSlackMrkdwn` helper before being placed in Slack
  mrkdwn — including the broadcast notification path. Prevents injected Slack
  mentions (`<!channel>`) and spoofed links from appearing in trusted-looking
  notifications. System-owned fields (ids, status/priority enums) are unaffected.
- **`triggers.yaml` trust boundary enforced** (#72, wft-router). The router now
  rejects its `triggers.yaml` at startup if it is group/other-accessible
  (`mode & 0o077`) or, on POSIX, not owned by the router user — the path is
  realpath-resolved so a benign symlink to an attacker-writable target is also
  rejected. Closes the gap where `docs/event-router-design.md` documented `0600`
  enforcement that did not exist. Windows skips the check (documented deployment
  requirement). Since `triggers.yaml` can run `shell_exec` and arbitrary webhook
  egress, this restores the documented edit-equals-code-execution trust boundary.
- **Rate-limit hardening for auth routes** (#75). Sensitive auth/device endpoints
  no longer share the broad global budget, narrowing brute-force and
  user-code-enumeration surface; proxy-aware keying prevents all clients behind a
  reverse proxy from collapsing into one bucket (accidental DoS / uneven
  protection).

## [v2.2.0] - 2026-06-11

### Added
- **Guaranteed task sizing.** Every task now carries a server-derived job size
  so the Configurable-Task-Models `resolve_model` size routing (shipped in
  v2.1.0) engages on the live backlog, while each task stays honestly
  *unscored* for WSJF ranking: a deterministic `minutesToTier` mapping,
  `auto_size` / `boot_sweep` history triggers, a server-internal size-only
  write path, a `decomp-*` submission-contract gate, auto-sizing of WSJF-less
  creates, a minutes-vs-jobSize conflict gate, recompute on `update_task` when
  `estimated_minutes` changes (manual sizes are never clobbered), an idempotent
  **boot sweep** that backfills NULL job sizes on every server start, and a
  `wsjf_health` auto-sized-pending finding.
- **`wft list --status all`** explicit sentinel and a `statusFilter` echo in
  `--json` output (task #1006). The default `wft list` view already returns
  every status — open, in_progress, blocked, done, and closed — and the
  `--help` text now states this plainly so machine consumers don't read a
  status transition (e.g. open → blocked) as a deleted task. `--status all`
  is accepted as a self-documenting way to ask for "every status", and the
  JSON envelope's `metadata.statusFilter` names the effective filter
  (`all` or the requested status). The default view is unchanged.

### Changed
- **Configurable Task Models hardening** (PR-#55 review follow-ups, #928–#933):
  `resolve_model` parity hardening for missing-project and foreign/nonexistent
  `task_id`; single-sourced `PIPELINE_ROLES` / `FAMILY_LADDER` /
  `DEFAULT_MODEL_MAP` with a code-level `resolveAuto`; the `modelPolicyService`
  is now wired once in `createApp` with a memoized global policy and a prepared
  resolver lookup; the model-catalog wire shape, model-tool definitions, and
  JSON-column parser are single-sourced.
- **wft-router**: real-event age gauge, start time, by-kind split, debug
  pings, and stale-subscription resubscribe; plus an opt-in cold-start sweep
  that dispatches pre-existing open backlogs so a freshly started router does
  not miss work created while it was down.

### Fixed
- **SSE**: close the stream on every server-initiated eviction and align the
  buffer TTL with the connection age window, so long-lived clients no longer
  silently go deaf at the eviction boundary (#1001).
- **Claims**: same-assignee renewal, a `task.claim_released` event, and TTL
  visibility — long-running workers no longer lose their claim without a signal
  (#1003).
- **Atomic block-with-dependency** via `update_task blocked_by`: a `blocked`
  status without a blocking edge is rejected rather than becoming a dead end
  (#1004).
- **Non-interactive `tasks create` / `tasks comment-add` default attribution to
  the logged-in identity** (task #1007). Scripted runs no longer fail with
  "Missing required field: created-by" (or `author`) when `--created-by` /
  `--author` is omitted but credentials are present — the value defaults to the
  credentials display name (email fallback), the same identity `tasks whoami`
  reports. The original error is preserved only when no identity can be resolved
  (no credentials file).
- **wft-router**: spell the NUL label-separator as a `\u0000` escape rather than
  a raw byte.

## [v2.1.1] - 2026-06-09

### Fixed
- **`tasks self-update` now re-syncs bundled skills/agents into `~/.claude`**
  (PR #57, task #934). The command previously only ran
  `npm i -g wood-fired-tasks@latest`, so a release that added or changed a
  skill (first hit: v2.1.0's `/tasks:set-models`) left self-updaters with
  stale `~/.claude/commands/tasks/` while reporting success — violating the
  README's "keep it up to date" contract. After a clean install, self-update
  now runs the same idempotent `copySkills()`/`copyAgents()` sync `tasks
  setup` uses, reports what it refreshed, and exits non-zero with a
  `tasks setup` remediation hint if the sync itself fails. A contract test
  pins the default sync to setup's own implementation so the update and
  onboarding paths cannot drift.

## [v2.1.0] - 2026-06-09

### Added
- **Configurable Task Models** (PR #55, project 39 — 17 tasks). Route the
  `/tasks:loop` worker (`execution`), verifier (`validation`), and planning
  agents — decompose / audit / integration-auditor (`planning`) — to different
  Anthropic models via a per-project + database-default `model_policy`.
  - **Policy model:** six power categories (`minimal…maximum`, a 1:1 relabel of
    the WSJF jobSize Fibonacci tiers) plus an `auto` sentinel; per-role
    `byCategory` routing with a uniform `byCategory → constant → default →
    null` slot walk, two-layer per-slot merge (`project ?? global`). Migration
    016 adds `projects.model_policy` and the `app_settings` singleton.
  - **Runtime model catalog:** live discovery via the Anthropic Models API
    (set the optional `ANTHROPIC_API_KEY`) with a static fallback marked
    `stale: true` — the read path never throws.
  - **MCP:** four new tools — `list_models`, `resolve_model`,
    `get_model_defaults`, `set_model_defaults` — on **both** the stdio and
    remote servers (tool count 27 → 31).
  - **REST:** `GET /models`, `GET|PUT /settings/model-policy`,
    `GET /projects/:id/resolve-model`, and `model_policy` on project
    create/update/get.
  - **CLI:** `tasks models list`, `tasks project-set-models <id>`, and
    `tasks settings-set-models` — the set-models commands fetch-merge-write
    client-side, so incremental invocations never destroy earlier role config.
  - **Skills:** a `/tasks:set-models` interview (one four-stage checklist
    question per role, fixed option order, catalog-only options) and a
    canonical, telemetry-grounded **Default Model Map** in `loop-shared.md` §R
    that makes `auto` resolution deterministic (execution
    sonnet/sonnet/opus/fable across the category ladder, validation
    haiku/sonnet/opus/opus, planning opus). Optional
    `--execution-model` / `--validation-model` / `--planning-model` run-arg
    overrides ride LOOP-RUN frontmatter for replay provenance.

### Fixed
- **Test suite no longer launches the developer's real browser.**
  `setup.remote.test.ts` drove the device flow with `openBrowser: true`, so
  every `npm test` on a DISPLAY-set desktop spawned `xdg-open` at a mock
  server. `runDeviceLogin` now takes an injectable `opener` seam (defaulting to
  the real `openBrowser`); tests inject a stub instead of relying on a global
  env flag that, if leaked, would silently disable browser login for real users.
- **Documentation counts drift.** README / `docs/INTERFACES.md` / `docs/MCP.md`
  had stale tool (27 vs 31), route (52/45 vs 59/52), and CLI command (42 vs 45)
  counts, plus a stale "model tools are stdio-only" claim from before remote
  parity landed; the `interfaces-counts` drift guard now covers the model-tools
  file so the next addition cannot dodge it.

### Security
- No security-relevant changes. The new `/models`, `/settings/model-policy`,
  and `resolve-model` routes inherit the standard `/api/v1` auth chain; the
  optional `ANTHROPIC_API_KEY` is only ever sent to the Anthropic Models API
  and is never echoed in responses or logs.

## [v2.0.6] - 2026-06-08

### Added
- **`tasks login --token <pat>` — a manual-PAT login path.** `tasks login` was
  device-flow only and **dead-ended on a remote non-`https` server**: the OAuth
  device flow can't complete where Google rejects the non-`https` redirect URI,
  and there was no way to supply a PAT instead. `login` now accepts `--token`
  (validated against `GET /api/v1/me`, then persisted to the credentials file)
  and, like `tasks setup`, applies the `canUseBrowserSso` gate — on a plain-`http`
  non-localhost server it prints the `https`-required / how-to-mint-a-PAT
  guidance and (on a TTY) prompts for one instead of launching a flow that can't
  finish. The shared manual-PAT logic now lives in one module so `login` and
  `setup` can't drift. (#857)

### Fixed
- **`tasks setup --remote --token <pat>` now actually authenticates you.** The
  non-interactive `--token` path wrote the PAT to an **orphaned cache file that
  no code reads** and never to the credentials file, so it reported success while
  leaving *both* the CLI ("Not authenticated. Run: tasks login") and the remote
  MCP bridge unauthenticated — the likely root cause of "remote MCP shows 0
  projects" reports. The path now validates the PAT against `GET /api/v1/me` and
  persists it to the credentials file (the same writer the device flow uses); the
  bridge resolves its bearer token from there at runtime. The dead `remote-token`
  cache (`cachePat`/`patCachePath`) was removed — the credentials file is the
  single source of truth. (#858)
- **The interactive "Paste a personal access token:" prompt no longer hangs on a
  real terminal.** `promptSecret` enables TTY raw mode to suppress echo, which
  disables CR→LF translation, so the Enter key delivers a bare `\r` (0x0D) — but
  the line reader only terminated on `\n`, so the read blocked forever (pasted
  PAT buffered, Enter never recognized). Hit on Windows PowerShell during
  `tasks setup --remote` manual-PAT entry; platform-independent. The reader now
  treats `\r`, `\n`, or `\r\n` as the line terminator. (#856)

### Security
- The `--remote --token` PAT is now stored only in the `0600` credentials file
  and is still **never** embedded in `~/.claude.json` (the remote MCP entry stays
  URL-only, #810). The removed `remote-token` cache eliminates a second on-disk
  copy of the secret.

## [v2.0.5] - 2026-06-08

### Changed
- **`tasks setup` → Remote now tells you the truth about what a server needs for
  browser login.** When the server reports OIDC ready but you entered a
  **plain-http, non-localhost URL**, browser/device login via Google SSO can
  never complete — identity providers reject non-`https` OAuth redirect URIs
  except for `localhost`. Previously setup would launch the device flow anyway
  and the verification page dead-ended at the IdP callback ("unable to connect").
  Setup now detects this up front and explains it: it tells you to either re-run
  with an **https** URL (front the server with a TLS reverse proxy / real domain
  so Google SSO completes) or **paste a personal access token**, and prints the
  exact on-host command to mint one (`tasks db mint-token --user <email-or-id>`),
  then drops straight into manual-PAT entry. `https` and `http://localhost`
  servers are unaffected and complete browser login as before. New exported
  helper `canUseBrowserSso()`.

## [v2.0.4] - 2026-06-08

### Fixed
- **Device-flow `verification_uri` now points at the address the client actually
  connected to, not `localhost`.** `POST /auth/device/code` built the URL the
  user opens in a browser from a STATIC configured origin (`OIDC_REDIRECT_URI`'s
  origin), which is typically `http://localhost:3000`. A CLI that reached the
  server over the LAN (e.g. `http://192.168.x.x:3000`) was told to open a
  `localhost` URL pointing at its OWN machine — a dead end. The origin is now
  derived per-request from the `Host` header (honoring `X-Forwarded-Host` /
  `X-Forwarded-Proto` from a trusted reverse proxy), falling back to the
  configured origin only when no `Host` is present. This is not a
  host-header-injection vector: the `verification_uri` is returned only to the
  same client that made the request. (Note: a Google-backed server whose OAuth
  callback is `http://localhost` still can't complete the *browser login* leg
  for a remote client — Google forbids non-`localhost` `http` redirect URIs — so
  remote clients should use `tasks setup --remote <url> --token <pat>` or an
  HTTPS domain. This fix makes the verification URL correct for properly
  routable servers.)

## [v2.0.3] - 2026-06-08

### Fixed
- **`tasks setup` device-flow login no longer fails with `invalid_client` on
  servers backed by a real IdP.** The RFC 8628 device-flow `client_id` was
  validated against `OIDC_CLIENT_ID` — the *IdP's* OAuth client id used for the
  browser SSO leg — while the CLI sends a logical `'wft-cli'`. On any server
  using e.g. Google, those never matched, so `POST /auth/device/code` returned
  `400 invalid_client` and setup crashed. The device-flow client id is now a
  **separate** setting, `OIDC_DEVICE_CLIENT_ID` (defaults to `'wft-cli'` on both
  server and CLI), decoupled from `OIDC_CLIENT_ID` and not part of the
  all-or-nothing OIDC group — so the stock CLI authenticates against a stock
  server with no configuration. Operators who customize it set the same value
  on both sides.
- **Remote onboarding degrades gracefully when the device flow can't start.**
  A failed/throwing `POST /auth/device/code` (e.g. `invalid_client`, or a
  network error) previously aborted `tasks setup` with a raw stack-trace-style
  error. It now logs the reason and falls back to manual personal-access-token
  entry, so onboarding can still complete.

### Changed
- New optional env var **`OIDC_DEVICE_CLIENT_ID`** (default `'wft-cli'`),
  documented in `docs/SETUP.md`. No action required for existing deployments
  using the default CLI.

## [v2.0.2] - 2026-06-08

### Fixed
- **`tasks setup` remote onboarding now reaches the automated device-flow login
  instead of always falling back to manual PAT entry.** The onboarding probe
  read the server's OIDC state from `GET /health/detailed`, but v2.0's identity
  cutover put that endpoint behind Bearer-PAT auth — so an unauthenticated probe
  (the only kind possible *before* you have a token) always got `401`, the OIDC
  state was "undeterminable", and setup fell back to asking you to paste a
  personal access token. The probe now targets the **public** `GET /auth/login`
  endpoint (`redirect: 'manual'`): a `3xx` redirect to the IdP means browser
  login is available (`ready`), a `501` means OIDC is disabled (`manual-pat`).
  Verified against a live OIDC-ready server: the probe now resolves `ready`
  where it previously 401'd, so the device-flow browser login launches as
  intended.

## [v2.0.1] - 2026-06-08

### Fixed
- **`tasks setup` interactive "Remote" selection no longer crashes.** Choosing
  option **3) Remote** from the interactive setup menu threw
  `remote onboarding requires a --remote <url> base URL.` because the menu set
  the mode but never captured the server URL — only the `--remote <url>` flag
  did. The interactive remote path now prompts for the base URL when it is not
  supplied as a flag, guarded by a TTY check so non-interactive/CI callers still
  fail fast with the same clear message instead of hanging on stdin.
- **DB-path legacy-adopt tests are now hermetic.** `migrate-db-path.test.ts` and
  `config-path-e2e.test.ts` exercise the "adopt `./data/tasks.db` when the OS
  app-data DB is absent" precedence, but probed the real filesystem and so
  failed on any dev machine where the `tasks` CLI had already created
  `~/.local/share/wood-fired-tasks/tasks.db` (they passed on clean CI by luck).
  `resolveMigrateDbPath`/`migrateCli` now forward the resolver's existing
  injectable `exists` seam (default `fs.existsSync`, no behavior change), and the
  tests inject a probe that hides the app-data DB — making the precedence-2
  cases deterministic regardless of the developer's local state.

## [v2.0.0] - 2026-06-07

The **identity auth cutover** — a breaking major. The legacy `X-API-Key`
shared-secret auth path is **removed**; every API call now authenticates with a
per-user **Bearer personal access token (PAT)** minted through the identity
system. Onboarding gains an OIDC device flow and explicit setup modes, and the
CLI grows `statusline` and `link-project` commands. **No credential migration is
required** — pre-identity (`is_legacy=1`) rows are left **inert** and read back
unchanged — and the one schema migration that touches existing data
(migration 005) was hardened to preserve child rows (see _Fixed_).

### Changed
- **Auth is now Bearer-PAT only.** Every authenticated REST/MCP request carries
  `Authorization: Bearer <pat>`; the previously-supported `X-API-Key` shared-key
  header is no longer accepted. PATs are per-user, revocable, and optionally
  expiring (see [`docs/SETUP.md`](docs/SETUP.md)). This is the breaking change
  that makes v2.0 a major.
- **`setup` gains explicit Local/Service/Remote modes + an OIDC device flow.**
  Running `wood-fired-tasks setup` with no args on a TTY presents a
  Local/Service/Remote menu; `--local` / `--service` / `--remote <url>` pick a
  path non-interactively. `setup --remote <url>` probes the server's OIDC state
  and picks **device-flow** (OIDC ready) vs **manual-PAT** (OIDC
  disabled/degraded) automatically, replacing the old key-paste onboarding. The
  remote MCP entry is **URL-only** — the PAT is cached in the CLI credentials
  file, never written into `~/.claude.json` (#810).
- **`API_KEYS` is no longer an auth method.** It only seeds inert `is_legacy=1`
  identity rows; the dead production boot-gate that required it was removed.

### Added
- **OIDC device-flow onboarding** for `setup --remote`, minting a PAT without a
  hand-copied shared key when the server has OIDC enabled.
- **`statusline` CLI command** for a compact at-a-glance status line, and
  **`link-project`** to write a `.wft/project` marker that pins the working
  directory to a project (consumed by `statusline` and CLI project resolution).
- **`/tasks:update` slash command** (the packaged `/tasks:*` skill set is now 19).
- **Update-available notifier** with an opt-out: set `WFT_NO_UPDATE_CHECK=1`
  (env) or `update_check = false` (CLI config) to disable the best-effort
  "newer version available" check.

### Fixed
- **Unified DB-path resolution — fixes silent data loss on upgrade.** `serve`/the
  API defaulted `DATABASE_PATH` to the OS app-data dir while `migrate` and the
  `tasks db*` commands hardcoded `./data/tasks.db`; with `DATABASE_PATH` unset
  they could open **different** databases, silently abandoning an upgrading
  user's `./data/tasks.db`. A single `resolveDbPath()`
  ([`src/config/db-path.ts`](src/config/db-path.ts)) is now the source of truth:
  explicit `DATABASE_PATH` (or the `DB_PATH` alias) > adopt an existing legacy
  `./data/tasks.db` > app-data default.
- **Migration 005 no longer cascade-deletes data.** `PRAGMA foreign_keys = OFF`
  is a no-op inside a transaction, so 005's table rebuild CASCADE-deleted
  `task_comments` / `dependencies` / `tags` when run against a populated pre-005
  database. The migration now snapshots and restores child rows around the
  rebuild (covered by a populated-DB round-trip test).

### Security
- **Removed the `X-API-Key` shared-secret auth path entirely** (the v2.0
  cutover). A single long-lived shared key was the broadest part of the auth
  surface; replacing it with per-user, individually-revocable Bearer PATs scopes
  credentials to a user, makes revocation surgical, and bounds blast radius on
  leak. Legacy `is_legacy=1` rows are left inert — **no credential migration is
  required**.
- **Closed an upgrade-time data-loss path** (the migration-005 cascade delete;
  see _Fixed_) — a data-integrity fix for anyone upgrading across migration 005
  with populated tables.

## [v1.18.2] - 2026-06-06

A patch release: a Windows `self-update` fix plus two install-experience
follow-ups.

### Fixed
- **`wood-fired-tasks self-update` no longer crashes on Windows** (#793). It
  spawned `npm` (which is `npm.cmd`) without a shell; since the CVE-2024-27980
  hardening, Node refuses to spawn a `.cmd`/`.bat` directly and threw
  `spawn EINVAL` (errno -4071). The npm spawn now passes `shell: true` on
  Windows only (its args are constant — no quoting/injection hazard), with a
  win32 regression test. Workaround on 1.18.0/1.18.1: run
  `npm i -g wood-fired-tasks@latest` directly.

### Added
- **PATH remediation hint after global install** (#792). A child process can't
  change the parent shell's PATH, so a fresh `npm i -g` is sometimes not
  resolvable until a new shell. `setup` and the postinstall notice now detect
  this (npm global bin dir vs the process PATH — no `which`/`where` shell-out)
  and print a copy-pasteable fix per platform/shell: `hash -r` (bash, dir on
  PATH but stale cache), `export PATH=…` + persist (posix, dir off PATH), or the
  PowerShell `$env:Path` refresh (Windows). The postinstall path is
  try/catch-guarded so it can never fail an install.

### Changed
- **Documented the harmless npm deprecation warnings** (#789). `prebuild-install`
  (via `better-sqlite3`, latest still uses it) and `lodash.get`/`lodash.isequal`
  (via `umzug` → `@rushstack/ts-command-line` → `z-schema@5`) are upstream
  transitives — install succeeds and `npm audit` is clean. Recorded in
  `docs/SETUP.md` with the dependency chains; eliminating the lodash pair via a
  `z-schema@12` override is deferred (it must not risk the migration path).

## [v1.18.1] - 2026-06-06

A patch release fixing two regressions shipped in v1.18.0.

### Fixed
- **`tasks health` no longer crashes** (#790). The CLI's `formatHealthStatus`
  read `health.checks.database` unconditionally, but `checkHealth()` calls the
  basic `/health` endpoint, whose body omits `checks` (that field is only on the
  authenticated `/health/detailed`). `tasks health` exited with "Cannot read
  properties of undefined (reading 'database')" against any server — local or
  remote (`setup --remote`). The formatter now guards `health.checks?.database`,
  `HealthResponse.checks` is correctly typed optional, and the Database line
  renders only when detailed checks are present. Adds a regression test.
- **`deploy/upgrade.sh` ships `scripts/`** (#791). The v1.18 `postinstall` hook
  (`node scripts/postinstall.cjs`, #752) made `npm ci` in the deploy dir fail
  with `MODULE_NOT_FOUND` because the upgrade script copied only `package.json` +
  the lockfile, not `scripts/` — aborting the upgrade *after* the service was
  already stopped. The script now refreshes `scripts/` alongside the package
  files. (Remaining deploy hardening — pinning `DATABASE_PATH` so the checkout
  deploy doesn't inherit v1.18's OS-app-data DB default — tracked in #791.)

## [v1.18] - 2026-06-06

A **distribution + quality** release. The headline is frictionless single-command
npm distribution (#31); alongside it the codebase quality floor was raised with
evidence-backed, incremental compiler/lint/boundary gates (#32). No change to the
public MCP/REST/migration surface — still **27 MCP tools and 15 migrations** — the
new surface is the CLI (`wood-fired-tasks` / `wft` bins and their subcommands).

### Added
- **Frictionless npm distribution** (#31). `wood-fired-tasks` is now installable,
  configurable, updatable, and runnable from a single npm command with no `git
  clone` and no admin privileges, identically on Windows/Linux/macOS. Adds the
  `wood-fired-tasks` + `wft` bin aliases, ships the `/tasks:*` skills inside the
  tarball, defaults the database to the OS app-data dir, and migrates-on-start.
  New CLI subcommands:
  - `serve` (#733) — run the API with migrate-on-start + app-data DB default.
  - `mcp` (#734) — local stdio MCP server and remote bridge.
  - `setup` (#737) — merge `~/.claude.json` + copy skills, with `--fix-npm-prefix`;
    `--remote`/`--token` for a remote MCP entry + PAT cache (#738).
  - `update` (#739) — self-update with no-sudo EACCES remediation.
  - `service` (#740) — install/uninstall/status; Linux systemd `--user`, macOS
    launchd + Windows Scheduled-Task backends (#741), opt-in `--system`
    elevation variant (#742).
  - `docs` (#749) — list/show/path/open the shipped docs.
  Installer-parity hardening (#752): absolute MCP entry path, `0600` perms on the
  cached credential, a Node-version warning, and a postinstall notice.
- **API/CLI response validation** (#774). The CLI and remote MCP proxy now
  Zod-validate task/project/list REST responses against the same server schemas
  (single source of truth) instead of casting `response.json() as T`, turning a
  malformed/version-skewed body into a clear "bad response from server" error
  rather than a downstream `undefined`.
- **Advisory cognitive-complexity report** (#771) — `npm run quality:complexity`,
  continue-on-error in CI (calibration-first, gates only egregious outliers).
- **Benchmark / perf-regression policy** (#773) — `docs/BENCHMARK_POLICY.md`;
  fixed a vitest-bench worktree N+1 discovery bug.
- **Mutation-survivor tests** (#772) — killed the `cascadeDepth--` survivors;
  mutation-run policy documented.
- **Async-safety lint coverage audit + gate decision** (#785, F1) — documented
  audit of the #762 Biome floating/misused-promise gate; recorded the Biome-only
  decision and the fire-and-forget `void` convention
  (`docs/ASYNC_PROMISE_LINTING.md`).
- **Lint-posture calibration + decision** (#788, F5) — measured Biome
  `recommended:true` against the production tree (493 findings across 18 rules)
  and recorded the stay-minimal decision with rationale.

### Changed
- **Compiler strictness ratchets — all now ON, behaviour-preserving** (#32):
  `noPropertyAccessFromIndexSignature` (#763, 210 sites dot→bracket),
  `exactOptionalPropertyTypes` (#778→#779→#780, via an `omitUndefined` helper and
  a clean Fastify generic-variance fix), and `noUncheckedIndexedAccess`
  (#781→#784, 30 errors guarded with guard-and-bind / tuple / empty-state — no
  blanket `!`).
- **`client-package/` retired** (#743) — converted `install.sh`/`install.ps1` to
  deprecation shims; the skills it mirrored now ship in the npm tarball and via
  `tasks setup`.
- **Retired 4 pre-existing blanket non-null index assertions** (#786, F2) in
  `slack/` + `events/sse-manager`, bringing the no-blanket-`!` rule to 100% across
  the index-access surface. Runtime behaviour unchanged.

### Fixed
- **Windows ESM migration loading** — migrations are imported via a `file://` URL
  (`5f8e167`) and the migration glob resolves with POSIX separators (`d6f4150`),
  fixing `npm run serve`/migrate on Windows; the global-install smoke shell-spawns
  the installed `.cmd` bin on Windows (`7eab2ab`).
- **Vendor-neutrality exempt marker re-scoped** (#787, F3) — the
  `WFT-NEUTRALITY-EXEMPT-LINE` marker on the wft-router `cursor_gap` SSE log was
  tightened to the exact violating line.

### Security
- **Cached credential file hardened to `0600`** (#752) as part of installer-parity
  hardening, so a PAT cached by `tasks setup --remote` is not world-readable.

## [v1.17] - 2026-06-04

A **reliability + process-hardening** release in two halves, with no change to
the public API/MCP/CLI/migration surface (still 27 MCP tools and 15 migrations).

**1. New-user first-run reliability.** A new-user first-run audit + remediation
pass: every gap that could break a fresh-clone or fresh-install experience was
fixed, the Quick Start was made to work verbatim from a clean checkout, and
guards were added so the documented first-run path can't silently drift again.

**2. Loop / decompose process-hardening.** The `/tasks:loop`, `/tasks:loop-dag`,
and `/tasks:decompose` skills gained structural guards — derived from the
[2026-06-01 WSJF remote-MCP-parity retrospective](docs/retrospectives/2026-06-01-wsjf-remote-parity-planning-gap.md)
— that stop the "every task PASSed but the feature is unreachable in production"
failure class: planning now carries a surface-coverage matrix, decompose
auto-emits remote-parity coverage tasks, and the loops refuse to declare a clean
"drained → done" until an end-to-end reachability + parity audit is green.

### Fixed
- **`DATABASE_PATH` now honored when starting the API server** (#703). Starting
  the server (`npm start`) previously ignored `DATABASE_PATH` and opened the
  default DB, so a new user who set it saw their data land in the wrong file.
  The start path now resolves `DATABASE_PATH` consistently with the rest of the
  toolchain.
- **`npm run migrate` honors `DATABASE_PATH`** (#704), defaulting to
  `./data/tasks.db` when unset — so migrations and the running server now agree
  on which database file is in use. (#705) adds end-to-end regression coverage
  asserting the config path is honored across migrate + server start.
- **Expected-error test log noise downgraded** (#709). Routes that deliberately
  exercise client-error (4xx) paths in tests no longer emit error-level logs for
  those expected outcomes; genuine 5xx server errors still log at error level.
- **PAT `touchLastUsed` guarded against a shutdown race** (#710). Last-used
  bookkeeping on personal access tokens no longer attempts to write to an
  already-closed database during server shutdown, removing a spurious error on
  exit.
- **Decompose WSJF schema-drift dogfood finding** (#712). The live `create_task`
  MCP tool input (`CreateTaskClientSchema.extend({ wsjf_submission, wsjf_trigger })`)
  exposes *two* WSJF paths — the classified, gate-enforced `wsjf_submission` +
  `wsjf_trigger` envelope, and a raw pre-computed `wsjf` object (`WsjfWriteSchema`,
  the manual-override path). `skills/tasks/decompose.md` documented only the
  former, so an agent inspecting the raw schema could mistake the bare `wsjf`
  object for the decompose contract and bypass the column-anchored batch gate.
  Clarified the skill with an explicit "use `wsjf_submission`, NOT the raw `wsjf`
  object" callout disambiguating the two paths. Runtime behavior unchanged — the
  tool schema and scoring flow were already correct; only the skill text drifted.
  Added a `create_task` opt-out test asserting that omitting `wsjf_submission`
  materializes an unscored task (no history row, null components).
- **`docs/CLI.md` `--json` output paths corrected** (#716). The documented JSON
  paths for `--json` command output had drifted (e.g. `.data.id`); the examples
  now match the actual emitted shape.

### Added
- **Decompose surface-coverage matrix + invariant-rider** (#649). New
  `docs/superpowers/PLAN-TEMPLATE.md` plan/spec template carries a
  **surface-coverage matrix** — every capability is mapped across the 8 canonical
  deployment surfaces (`stdio MCP, remote MCP, REST, CLI, skills, client-package
  mirror, docs/tool-count, migration/backfill`), and every non-N/A cell must
  yield a task. `/tasks:decompose` gained a Step 8c **invariant-rider** pass that
  detects which surfaces a change touches and auto-emits the paired coverage
  tasks / AC riders (e.g. a new stdio MCP tool auto-emits a remote-proxy parity
  task) so a surface missing from the plan can't silently drop through
  decomposition. Documented in `docs/tasks-decompose-design.md`; gated by content
  tests.
- **Loop terminal completeness gate** (#650). `/tasks:loop` and `/tasks:loop-dag`
  no longer treat "0 open tasks" as sufficient to declare a backlog drained.
  Before exit they run a terminal **invariant + reachability audit** (loop-shared
  `§O`): the structural `stdio ⊆ remote` MCP parity test plus a reachability
  smoke that exercises newly-added MCP tools through the **real remote proxy
  path** (`dist/mcp/remote`), not in-process. On a detected gap the loop
  materializes a remediation task (an explicit, documented carve-out to the
  "don't create tasks during the loop" rule) and surfaces it in a new
  `## Coverage Gaps` LOOP-RUN.md section instead of declaring success.
- **Fresh-clone smoke recipe** (#708). `npm run smoke` boots a temporary server
  against an isolated `DATABASE_PATH`, runs the documented Quick Start flow
  (migrate → build → start → create project → create task → list) end-to-end,
  and tears the temp DB down — a one-command check that the new-user path works.
- **README Quick Start drift guard** (#713). A vitest spec
  (`src/__tests__/readme-quickstart-drift.test.ts`, runs in `npm test`) asserts
  the README Quick Start keeps using the in-tree `npm run cli --` invocation and
  never reintroduces a broken first-run pattern (e.g. a bare global `tasks`
  command or an assumed project id 1).
- **Codex CLI user-level MCP setup docs** (#711). `docs/MCP.md` now documents
  registering the server with `codex mcp add … -- ~/.local/bin/wft-mcp`,
  including that Codex stores the entry user-level and the launcher resolves the
  API key at spawn time.

### Changed
- **README Quick Start rewritten to work from a fresh clone** (#706). The Quick
  Start now runs entirely via `npm run cli -- <args>` with no `npm link` / no
  global `tasks` binary required, sets `DATABASE_PATH`, clarifies the separate
  `API_KEYS` (server) vs `API_KEY` (client) vars, and explicitly tells users to
  create a project and use the returned id rather than assuming id 1.
- **SETUP.md and CLI.md aligned with the fixed Quick Start** (#707). The CLI
  reference now frames every `tasks <command>` example as a documented alias for
  `npm run cli -- <command>`, with `npm link` called out as optional.
- **README CLI Summary notes the `tasks-cmd` alias** (#718). The CLI summary now
  records that `tasks-cmd` is an alias for the in-tree `npm run cli` invocation.

### Internal

- Test discovery excludes `.claude/worktrees/` so isolated-worktree subagent
  checkouts don't balloon or hang `npm test` (#717); removed a duplicated comment
  block in `src/api/start.ts` (#719). No runtime behavior change.

## [v1.16] - 2026-06-03

Ships **WSJF (Weighted Shortest Job First) economic prioritization**. Every task can be scored on its Cost of Delay (Business Value + Time Criticality + Risk/Opportunity-Enablement) divided by Job Size, so `/tasks:loop` and `/tasks:loop-dag` drain work by economic value rather than a hand-set `priority` enum. Scores are computed autonomously at task-creation time against a per-project **value charter**, every score carries a verbatim evidence trail plus append-only history, and a non-blocking degeneracy linter catches the classic WSJF anti-patterns. Fully backward-compatible: projects with no charter and no scores sort by `priority` then age exactly as before.

### Added
- **4 new WSJF MCP tools, with full stdio↔remote parity** (identical names, descriptions, and input schemas):
  - `wsjf_ranking` — rank a project's tasks by propagation-adjusted WSJF; `scope="frontier"` (default) excludes blocked/not-ready tasks, `scope="all"` ranks every task; returns the ordered list with components, base vs effective WSJF, and the downstream Cost-of-Delay `propagation` breakdown.
  - `wsjf_history` — a task's append-only WSJF score-history timeline (oldest-first), each entry annotated with a `deltas` map of per-component from→to changes vs the previous entry.
  - `rescore_project` *(mutation)* — deterministically rescore a project's already-scored tasks against the current value charter; opens a rescore run, writes one history row per changed task, skips locked components, returns evaluated/changed/skipped-locked counts.
  - `wsjf_health` — lint a project's WSJF state for degeneracies/pitfalls (non-blocking): near-identical scores, missing CoD `1` anchor, collapsed Job Size, past-deadline stale Time Criticality, high priority-fallback ratio, and score-churn. Empty findings ⇔ healthy.
  - Registered on both transports — stdio (`src/mcp/tools/wsjf-tools.ts`, wired in `src/mcp/server.ts`) and remote proxy (`src/mcp/remote/register-tools.ts`). MCP tool count rises from 23 to **27** on both transports. See [`docs/MCP.md`](docs/MCP.md).
- **New REST endpoints** (base scope `/api/v1`). See [`docs/API.md`](docs/API.md).
  - Task-scoped (`src/api/routes/tasks/wsjf.ts`): `GET /tasks/:id/wsjf` (read the four WSJF components + locks), `PUT /tasks/:id/wsjf` (manual-override set/lock of the four components; runs the enum + cross-component contradiction gate and writes a `manual` score-history row), `GET /tasks/:id/score-history` (append-only timeline with actor/charter/rescore-run provenance; backs `wsjf_history`).
  - Project-scoped (`src/api/routes/projects/wsjf.ts`): `GET /projects/:id/charter-history`, `GET /projects/:id/rescore-runs`, `GET /projects/:id/wsjf-ranking` (backs `wsjf_ranking`), `GET /projects/:id/wsjf-health` (backs `wsjf_health`), `POST /projects/:id/rescore` *(mutation, backs `rescore_project`)*.
- **New CLI commands** (`src/cli/commands/wsjf.ts`), all read commands emitting bare JSON:
  - `tasks wsjf-history <id>` — a task's append-only WSJF score history (oldest-first).
  - `tasks wsjf-set <id> --value <fib> --time-criticality <fib> --risk-opportunity <fib> --job-size <fib> [--lock <keys>]` — manual set/lock of a task's four components; all four flags required, each a Fibonacci tier (1,2,3,5,8,13); `--lock` takes comma-separated keys from `value,timeCriticality,riskOpportunity,jobSize`; runs the same enum + contradiction gate as REST/MCP.
  - `tasks charter-history <id>` — a project's value-charter history (oldest-first). See [`docs/CLI.md`](docs/CLI.md).
- **Migrations 013/014/015** (`src/db/migrations/`), bringing the migration count from 12 to **15**:
  - `013-wsjf-fields.ts` — adds the four nullable Fibonacci-CHECK component columns (`wsjf_value`, `wsjf_time_criticality`, `wsjf_risk_opportunity`, `wsjf_job_size`) plus five JSON metadata columns (`wsjf_evidence`, `wsjf_locked`, `wsjf_source`, `wsjf_classifications`, `wsjf_features`) on `tasks`. An all-four-or-none invariant is enforced at the Zod write boundary, not by a SQLite constraint.
  - `014-value-charter.ts` — adds the nullable JSON `value_charter` column on `projects`.
  - `015-wsjf-audit.ts` — adds three append-only audit tables: `wsjf_rescore_run`, `wsjf_score_history` (one immutable row per score write, storing classifications + features for LLM-free replay), and `project_charter_history`.
- **`value_charter` on projects + per-project setup interview.** The `/tasks:new-project` skill runs a STOP-and-wait, one-question-at-a-time interview capturing the project's value charter (mission, 2–4 Fibonacci-weighted value themes, time context, risk posture, out-of-scope). Skipping is valid — no charter is written and scoring falls back to the `priority` enum. The charter is the reference frame for User-Business-Value scoring.
- **Autonomous evidence-backed WSJF scoring at decompose/create.** `/tasks:decompose` (Step 8a) batch-scores the whole candidate set one Cost-of-Delay column at a time against the charter, anchoring the lowest candidate per column to the `1` tier. The LLM never emits a number: it submits classifications over closed enums (`theme + alignment`, `severity`, `decay`, a server-banded `jobSizeTier`) plus a verbatim evidence span per component, and the server (`validateScoreSubmission` in `src/services/wsjf.service.ts`) recomputes the four Fibonacci components deterministically and rejects degenerate batches (no `1` anchor, sub-floor variance).
- **`/tasks:loop` and `/tasks:loop-dag` select work by effective WSJF.** When a project has ≥ 1 scored task, the priority+ID sort is replaced by `wsjf_ranking` order (descending `effectiveWsjf`, unscored tasks slotted via a `priorityFallbackScore` map). Ranking gates on the ready frontier and propagates downstream Cost of Delay onto blockers (`effective_CoD = base_CoD + Σ dependents' base_CoD · γ^(dist−1)`, γ=0.5, capped at 3×), so a boring prerequisite that unblocks a large high-value subtree rises to the top. The ranking snapshot is written into `LOOP-RUN.md` for reproducibility, and `wsjf_health` is surfaced at loop start.

## [v1.15] - 2026-05-31

Makes the `wft-router` automation daemon actually reachable by npm users. It was advertised as a shipped feature since v1.13 but was a separate, never-published package (`@wood-fired-games/wft-router`), so it reached nobody via npm. It now ships **inside** the `wood-fired-tasks` package.

### Added
- **`wft-router` now ships in the `wood-fired-tasks` package.** Its built output and a `wft-router` bin are bundled into the published tarball; run it with `wft-router` / `npx wft-router` after install. The standalone `@wood-fired-games/wft-router` package is dropped (marked private). `pino` and `yaml` are now core runtime dependencies.

### Fixed
- **`wft-router` bin was a silent no-op when installed.** Its entry-point guard compared `import.meta.url` (symlink-resolved real path) against `process.argv[1]` (the `node_modules/.bin/wft-router` symlink path), which never matched, so `main()` never ran. The guard now resolves `argv[1]` to its real path. Regression-tested via `isEntryPoint`.

## [v1.14] - 2026-05-31

Ships loop-evidence anti-fabrication guardrails for `/tasks:loop` and `/tasks:loop-dag`. (First npm release since 1.12.0 — the 1.13.0 changeset was tagged `v1.13` but never published to npm, so this release also delivers everything under `[v1.13]` below.)

### Added
- **Loop evidence anti-fabrication guardrails** (#608): defense-in-depth against `/tasks:loop[-dag]` agents closing tasks on fabricated evidence. (1) Opt-in server gate `WFT_STRICT_EVIDENCE` (**default off**) — `update_task` rejects `verification_evidence` whose `verifier_session_id` is empty, equals the task assignee or the calling identity, or matches a self-grading pattern (`^orchestrator`/`^self`/`^main-loop`), and rejects placeholder/empty check evidence text (`src/services/evidence-validation.ts`). (2) Optional client-side `PreToolUse` reference hook `docs/hooks/validate-sha.mjs` that blocks evidence citing git SHAs unknown to the local repo. (3) Anti-fabrication / one-state-mutation-per-turn / separate-verifier discipline in the loop skills. Full rationale and honest scope in [`docs/RELIABILITY.md`](docs/RELIABILITY.md).

### Security
- Closes a trust gap where an orchestrating agent could self-grade `verification_evidence` (writing `verifier_session_id="orchestrator-…"` instead of dispatching a separate verifier) or cite nonexistent commit SHAs, leaving a live regression behind a `PASS`. Pieces A + B make these structural fabrications deterministically blockable when enabled; numeric truthfulness remains discipline-governed (not machine-enforceable) — stated explicitly in `docs/RELIABILITY.md`.

## [v1.13] - 2026-05-31

Ships the `wft-router` event-driven automation daemon, a `wait_for_unblock` MCP long-poll tool, and a `qs` DoS fix.

### Added
- **`wft-router` automation daemon** (`packages/wft-router`): a vendor-neutral service that subscribes to task lifecycle events over SSE and dispatches configured handlers. Includes a `triggers.yaml` Zod schema with a `--validate` flag, a predicate evaluator with templating, an idempotency store + dispatch state machine, a fetch-based SSE client with resume + watchdog, rate-limit/debounce/graceful-shutdown primitives, a pino logger, a cross-platform default path resolver, and a Prometheus `/metrics` endpoint (loopback by default).
- **`wft-router` handlers**: `create_task_in_project`, `webhook_post` (TLS posture guard), `shell_exec` (env scrubbing), and `agent_session_dispatch` (adapter extension), all on a shared handler contract.
- **`wait_for_unblock` MCP tool**: a long-poll tool to await dependency unblocking, available locally and SSE-backed on the remote server.
- `events.subscribeOnce` helper with deterministic teardown.
- **`wft-router` packaging**: OCI `Containerfile` + multi-arch `oci-build` CI job, host-platform manifests (systemd, launchd, Windows), reference adapters, deploy assets, and an example config.
- npm publish wiring: `prepublishOnly` gate (build + test + lint:deps + audit + pack-check) and a `pack-smoke` CI job.

### Changed
- README now leads with the AI-orchestration framing.
- `wft-router` assignee where-predicate to scope unblock dispatches.
- Stryker mutation CI re-sharded (api/mcp split, 7-way by mutant count).

### Fixed
- `wft-router` SSE client yields events incrementally instead of buffering until close, and applies an idle/read timeout so half-open sockets reconnect.
- `deploy/upgrade.sh` smoke test no longer hangs on a sudo TTY prompt.
- CI host-manifests systemd verify step no longer aborts under `errexit`.

### Security
- Forced `qs >= 6.15.2` to close GHSA-q8mj-m7cp-5q26 (prototype-pollution DoS).
- `wft-router` owner-uid hardening on adapter directory resolution; the `http://` posture guard is documented as a literal-host-only SSRF boundary.
- `wft-router` vendor-neutrality CI gate + denylist.
- `wft-router` pino logger redacts secret key-names and filesystem paths.

## [v1.12] - 2026-05-25

First public open-source release. OSS-launch readiness and CI sharding work landed since v1.11.

### Added
- `docs/TROUBLESHOOTING.md` operator recovery runbook (boot failures, wrong/stale DB, safe backup/restore); linked from AGENTS.md, README, and the docs index (task 355).
- Tool-count drift regression test for public docs (task 260).
- `.env.example` aligned with documented config (task 259).

### Changed
- License relicensed from ISC to MIT for OSS launch (task 253).
- SECURITY.md rewritten for the actual TypeScript/Fastify stack (task 254).
- OSS package metadata + npm `files` allowlist (task 255).
- Installer split into local vs. remote MCP paths; `--api-key` flag deprecated (still parsed and honored, emits a deprecation warning — prefer `WOOD_FIRED_TASKS_API_KEY`, the per-user secret file, or the interactive prompt) (task 258).
- Stryker mutation tests sharded across 4 parallel CI jobs; threshold raised to 75; workflow timeout extended (tasks 250, 252).
- Shipped systemd unit (`deploy/wood-fired-tasks.service`) now orders after `network-online.target` so OIDC discovery doesn't crash-loop the service on a cold boot; `StartLimitBurst` raised to 5 (task 353).
- `docs/MCP.md` now recommends the remote (REST) variant as the single-writer default, warns that the local direct-SQLite variant silently serves stale data, and documents a launcher-wrapper that keeps the API key out of client config (task 356).

### Fixed
- Test runs cleanly clean up `task.status_changed` listeners between runs (task 257).

## [v1.11] - 2026-05-21

Coverage ratchet, CLI bare-spot tests, and workflow engine cascade-rollback fix.

### Added
- Vitest coverage thresholds ratcheted past 80/80/70 (task 249).
- Test coverage for remote MCP rest-client + register-tools (task 249).
- Test coverage for CLI bare-spot commands `completed`/`completions`/`db-check`/`doctor` (task 249).
- Test coverage for CLI interactive prompts (task 249).
- Test coverage for CLI formatters + JSON output (task 249).

### Fixed
- Workflow engine no longer leaks phantom events during cascade rollback (task 244).

## [v1.10] - 2026-05-21

Pagination envelope, schema-derived CLI types, and a new MCP completion-report tool.

### Added
- `completion_report` tool on the remote MCP server (task 245).

### Changed
- List endpoints documented with paginated envelope shape (task 248).
- CLI `TaskResponse` derived from the server Zod schema instead of being hand-maintained (task 246).
- CLI shell-completions command list derived from the Commander registry (task 247).

### Fixed
- Dropped duplicate `metadata.range` field in `tasks completed --json` output.

## [v1.9] - 2026-05-20

Documentation sweep for OSS launch — README, CONTRIBUTING, CHANGELOG, API/CLI/MCP docs, and de-personalized fixtures/scripts.

### Added
- `CHANGELOG.md` with backfill of recent security-relevant changes (task 217).
- GitHub issue and PR templates (task 232).
- CONTRIBUTING.md expanded for external contributors (task 229).

### Changed
- README badges, refreshed test counts, canonical URLs, branding sweep (task 238).
- SETUP, Slack, data model, env vars, and architecture docs expanded (task 214).
- MCP docs corrected: tool count, remote server, events resource (task 220).
- CLI docs document 6 previously-missing commands; fixed `claim` JSON shape (task 223).
- API docs corrected: endpoint surface, `/health` & swagger, env, filters (task 227).
- Test fixtures de-personalized with generic names (task 237).
- Deploy scripts de-personalized via `WFT_SERVICE_USER` (task 236).

## [v1.8] - 2026-05-20

Pre-OSS hardening — test coverage, mutation testing, and performance regression
gates added as part of the open-source audit.

### Added
- Vitest `bench` suite for hot-path perf regression (task 212).
- v8 coverage reporter + CI threshold gate (task 199).
- Stryker mutation score enforcement in CI (task 203).
- Cross-platform install-script smoke tests + linters (task 202).
- OpenAPI snapshot for contract drift detection (task 207).

### Changed
- Expanded fast-check property tests over service invariants (tasks 200, 209).
- CLI snapshot + real-binary end-to-end tests (tasks 208, 211).
- Migrations verified via up→down→up schema snapshots (task 201).

### Fixed
- `install.sh` `TEMP_FILES` expansion under `set -u` on bash 3.2.
- CI shellcheck scoped to `install.sh`; tests excluded from `tsc` build.
- SSE fan-out and Slack request-signing regression coverage (tasks 205, 206).

### Security
- Generalized personal/internal examples in docs and tests pre-OSS.

## [v1.7] - 2026-05-20

Security audit remediation release — concentrated mitigation of pre-OSS
security review findings.

### Changed
- Default HTTP bind moved to `127.0.0.1` (task 188).
- `limit` / `offset` pagination on list endpoints (task 192).

### Fixed
- DELETE comment validates task ownership (task 191).
- Slack `subscribe` event types validated against allowlist (task 198).

### Security
- Untracked `.planning/` and internal agent dirs (task 186 prep).
- Documented `.env` handling, scrubbed working-tree secrets (task 187).
- Admin trust model documented + per-key labels (task 189).
- Removed live API key from events MCP resource markdown (task 196).
- Removed hardcoded internal LAN IP (task 190).
- SSE map stores hashed API-key fingerprint, not raw key (task 194).
- `install.sh` escapes API keys via `jq -n --arg` (task 195).
- All GitHub Actions pinned to commit SHAs (task 197).

## [v1.6] - 2026-05-20

First wave of security-audit fixes plus client-package / remote-MCP work.

### Added
- Remote MCP proxy server backed by the REST API for thin clients (quick-6).
- Client package with `setup.bat`/`uninstall.*` scripts and bundled CLI.
- `updated_after` / `updated_before` filters on `GET /tasks` (task 100).
- Completion-report dashboard (task 97).

### Changed
- `list_tasks` MCP response trimmed to compact summaries by default.
- Migration name normalization prevents `.ts` / `.js` mismatch crashes.

### Fixed
- Startup retries for transient SQLite errors in MCP entry point.
- Migrations serialized with exclusive SQLite transaction lock (quick-5).
- `SlackService` logger type widened to `FastifyBaseLogger`.
- Client install handles spaces in paths and PowerShell 5.1.

### Security
- Reduced unauthenticated public surface, bounded SSE connections (task 185).
- Hardened API-key auth against weak keys + brute force (task 182).
- Upgraded vulnerable prod deps + CI `npm audit` gate (task 181).
- Validated FTS search input, mapped syntax errors to 400 (task 183).
- Secured API-key handling across all installer scripts (task 184).

## [v1.5] - 2026-02-18

Slack integration milestone.

### Added
- Slack Bolt integration (`SlackService`) with channel subscriptions and
  `subscribe`/`unsubscribe` command surface (phases 23–26).
- `tasks` slash-command router with task/project/dep/comment/subtask/health
  subcommands and Block Kit formatters.
- `UserIdentityCache` for Slack user ID → display name resolution.
- `SlackNotifier` subscribed to EventBus with retry and per-channel error
  isolation.

### Changed
- Slack token config validated both-or-neither via Zod.

## [v1.4] - 2026-02-17

Reliability, UX polish, and CI quality gates.

### Added
- `tasks doctor`, `tasks stats`, `tasks db-check` diagnostics (phase 19).
- `tasks backup` CLI command + `backlogged` status (phase 18).
- Property-based tests for `CycleDetector` and status transitions (phase 20).
- Stryker mutation testing; knip unused-dep detection; GitHub Actions CI.
- Request IDs, MCP `traceId` logging, reduced SSE buffer.

### Changed
- Phase 17 Core Reliability work landed across 4 plans.
- Phase 21 UX polish: spinner, color utils, shell completions.

### Fixed
- Sweep no longer reverts `done`/`closed` tasks (quick-4).
- CLI `apiRequest` handles HTTP 204; SSE returns 400 on missing `Accept`.

### Security
- systemd unit gains resource limits + security hardening (phase 22).

## [v1.3] - 2026-02-14

Workflow engine, atomic task-claim protocol, and SSE event stream.

### Added
- `EventBus` with generics + Task/Project CRUD emissions (phase 14).
- `GET /api/v1/events` SSE endpoint, `SSEManager` with buffering.
- Atomic claim protocol (CAS + `BEGIN IMMEDIATE`), `claim_task` MCP tool,
  `tasks claim` CLI, stale-claim auto-release service (phase 15).
- `WorkflowEngine` parent auto-complete with cascade depth + dependency
  auto-unblock (phase 16).

### Changed
- `@fastify/sse` API usage corrected for v0.4.0.

## [v1.2] - 2026-02-14

Installers, Claude Code skills, and documentation.

### Added
- Bash and PowerShell installer scripts (phase 13).
- Claude Code skill files: `create-task`, `log-bug`, `my-work`, `show-task`,
  `pick-up`, `search`, `add-comment`, `done`, `blocked`, `project-status`
  (phase 12).
- `README.md`, `docs/SETUP.md`, `docs/API.md`, `docs/CLI.md`, `docs/MCP.md`.
- E2E regression suite and skill-file validation tests.

### Fixed
- Redirected Umzug logger to stderr so MCP stdio output stays clean.

## [v1.1] - 2026-02-13

CLI expansion, MCP tool surface, JSON mode.

### Added
- Project, dependency, comment, subtask, and health CLI commands
  (phases 08-01 through 08-05).
- MCP project tools, `list_subtasks` task tool, and `check_health` health
  tool (phase 09).
- Global `--json`, `--no-input`, `--force` flags and `@clack/prompts`
  interactive prompts (phase 07).
- `NO_COLOR` environment variable support.

### Fixed
- HTTP client only sends `Content-Type` when the request has a body.
- `dotenv` stdout contamination suppressed so JSON output stays clean.

## [v1.0] - 2026-02-13

Initial tagged release — REST API, CLI, MCP server, SQLite backing store,
and the task/project/dependency/comment/subtask domain model.

### Added
- Fastify REST API: task + project CRUD, auth, error handler, health,
  OpenAPI docs (phase 02).
- CLI with API client + task `create`/`list`/`update`/`delete`/`show`
  commands (phase 03).
- MCP server with task CRUD tools + error conversion (phase 04).
- systemd service unit + production entry point with graceful shutdown
  (phase 05-01).
- SQLite backup/restore scripts with cron schedule (phase 05-02).
- Task hierarchy (subtasks), dependency service, comments, time estimates
  (phase 06).

[Unreleased]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.10.0...HEAD
[2.10.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.9.0...v2.10.0
[2.9.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.8.0...v2.9.0
[2.8.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.7.0...v2.8.0
[2.7.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.6.0...v2.7.0
[2.6.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.5.0...v2.6.0
[2.5.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.4.0...v2.5.0
[v2.4.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.3.0...v2.4.0
[v2.3.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.2.0...v2.3.0
[v2.2.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.1.1...v2.2.0
[v2.1.1]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.1.0...v2.1.1
[v2.1.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v2.0.6...v2.1.0
[v2.0.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.18.2...v2.0.0
[v1.15]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.14...v1.15
[v1.14]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.13...v1.14
[v1.13]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.12...v1.13
[v1.12]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.11...v1.12
[v1.11]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.10...v1.11
[v1.10]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.9...v1.10
[v1.9]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.8...v1.9
[v1.8]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.7...v1.8
[v1.7]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.6...v1.7
[v1.6]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.5...v1.6
[v1.5]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.4...v1.5
[v1.4]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.3...v1.4
[v1.3]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.2...v1.3
[v1.2]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.1...v1.2
[v1.1]: https://github.com/Wood-Fired-Games/wood-fired-tasks/compare/v1.0...v1.1
[v1.0]: https://github.com/Wood-Fired-Games/wood-fired-tasks/releases/tag/v1.0
