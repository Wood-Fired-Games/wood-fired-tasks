# Pluggable Source Control (SCM)

Agents: start at [`AGENTS.md`](../AGENTS.md); the full read-order contract is in [`docs/AGENT_CONTEXT.md`](AGENT_CONTEXT.md).

This page describes the supported Git and no-VCS backends for `tasks scm`.

## Overview

Every source-control action funnels through **one adapter CLI**:
`tasks scm <verb>`. Skills and tooling call verbs; the CLI resolves the
configured backend for the repo and dispatches to it, honoring per-repo
behavior toggles.

| Backend | Meaning |
|---|---|
| `git` | Byte-for-byte parity with the prior git-only behavior (`add`/`commit`/`push`/`diff`/`rev-parse`). |
| `none` | Perform no version-control operations at all; the task loop still functions via a filesystem **digest manifest** — a per-file `{ path, size, mtimeMs, sha256 }` fingerprint record, not a content snapshot, used to baseline and verify by diffing two manifests (see [§ none](#none-1) below for the full shape). |

Backend selection is a per-**repo** property (a single tasks-project can span
multiple repos), so config lives with the repo — not the project or the DB.

## Quickstart

### git

Zero config: do nothing — behavior is unchanged. With no `.tasks/scm.json`,
auto-detect finds `.git` and resolves the `git` backend (`source: "auto"`).

```
$ tasks scm detect --repo .
{"ok":true,"verb":"detect","backend":"git","context":"default","data":{"backend":"git","source":"auto","behaviors":{"commit":true,"isolate":true,"publish":true,"openReview":false,"branchPerRun":false},"capabilities":{"isolation":"platform-worktree"}},"warnings":[]}
```

### none

No `.tasks/scm.json` and no `.git` marker falls back to `none`
(`source: "auto"`). Runtime state lives under `.tasks/.scm/<context>/` —
per-context digest manifests (`baseline.json`) used for baseline/diff
verification — and is never committed. Tune the `ignore` globs in
`.tasks/scm.json` if baseline-churn false positives show up (build output,
scratch files). **No-undo caveat:** `reset-hard` is unsupported (exit 4) —
a digest-only manifest cannot restore content, so recovery is manual; see
[§ Recovery in none-mode](#recovery-in-none-mode) below.

```
$ tasks scm detect --repo .
{"ok":true,"verb":"detect","backend":"none","context":"default","data":{"backend":"none","source":"auto","behaviors":{"commit":false,"isolate":false,"publish":false,"openReview":false,"branchPerRun":false},"capabilities":{"isolation":"shared"}},"warnings":[]}
```

## Configuration — `.tasks/scm.json`

A committed, repo-local JSON file. The adapter reads it off the filesystem with
no DB round-trip.

```json
{
  "version": 1,
  "backend": "git",
  "behaviors": {
    "commit":       true,
    "isolate":      true,
    "publish":      true,
    "openReview":   false,
    "branchPerRun": false
  }
}
```

- **`version`** — must be `1`.
- **`backend`** — `"git" | "none" | "auto"`.
- **`behaviors`** (all optional; per-backend defaults fill any gaps):
  - `commit` — record a change at all (git commit / none no-op).
  - `isolate` — isolate parallel workers (git worktree / shared tree).
  - `publish` — share the change (git push / none no-op).
  - `openReview` — open a review (`gh pr create` / none no-op).
  - `branchPerRun` — **reserved — rejected in v1.** Setting `branchPerRun: true`
    fails `.tasks/scm.json` schema validation (`CONFIG_INVALID`, exit 2) rather
    than silently no-opping; omit it or set it to `false`. Design intent for a
    future version: start each loop run on a fresh branch (git only), named
    `tasks/run-<run-id>`, created from the current integration tip at run
    start; `publish` pushes it; the branch is left in place at run end.
- **`ignore`** (optional, none-backend only) — gitignore-style globs excluded from
  the none-mode baseline manifest, in addition to the built-in exclusions.
  Default: `["node_modules/", "dist/", ".git/", "*.log"]`.

The file is validated with Zod, **`.strict()`** (unknown keys rejected). An
invalid or unparseable `.tasks/scm.json` is a **hard config error** (CLI exit 2)
— it never silently falls through to auto-detect, because a typo'd config
reverting to git-auto would violate the user's stated preference.

`.tasks/scm.json` is committed. The adapter's **runtime state** lives in
`.tasks/.scm/` (baseline manifests, per-context scratch);
that directory is on the central exclusion list and is never staged or committed
by any backend.

### Resolution precedence

This is the **single canonical statement** of the resolution order — README
and SETUP.md link here rather than restating it. The effective backend is
resolved once per repo by trying these four sources in order; first match
wins:

1. **`.tasks/scm.json`** at the repo root, with a concrete `backend` (not
   `"auto"`) — authoritative (`source: "file"`).
2. **On-disk marker** — a `.git` file or directory selects Git
   (`source: "auto"`). Tried when there is no
   config file, or `backend: "auto"`. A detected marker **beats the charter
   hint** below: if the charter names a different backend, the marker still
   wins and the adapter emits a `warnings[]` entry naming the conflict.
3. **Project charter `scm.backend` hint** in the tasks DB — a default-only
   fallback used **only** when there is no `.tasks/scm.json` and no on-disk
   marker (step 2 found nothing). Surfaced on the `get_project` MCP tool.
4. **`none`** — the final fallback when nothing above applies.

Clarifications:

- **Repo root** is found by walking up from the CLI's cwd to the nearest
  directory containing `.tasks/scm.json`, else the nearest SCM marker. Every verb
  accepts `--repo <path>` to override — required for cross-repo runs.

### Per-backend behavior defaults (when `behaviors` omitted)

| behavior | git | none |
|---|---|---|
| commit | on | off |
| isolate | on (worktree) | off (shared) |
| publish | on | off |
| openReview | off | off |
| branchPerRun | reserved — rejected in v1 | reserved — rejected in v1 |

## Adapter verbs — `tasks scm <verb>`

One verb per SCM primitive the skills need. Each verb is a pure function of
(backend, behaviors, args). Two global flags apply to every verb:

- `--repo <path>` — resolution-root override (defaults to cwd walk-up).
- `--context <id>` — a caller-chosen scope key (task id / isolation id) that
  namespaces per-run state, including none-mode baselines.
  Defaults to `"default"`; **parallel orchestrators MUST pass
  distinct contexts.**

Legend: each row is one verb; the `git`/`none` columns describe
what that verb does *for that backend* — read left-to-right per row, not as
alternatives to pick between.

| Verb | git | none |
|---|---|---|
| `detect` | resolved backend + source + capabilities | resolved backend + source + capabilities |
| `baseline` | `git rev-parse HEAD` | manifest digest → `.tasks/.scm/<context>/baseline.json` |
| `status` | `git status --porcelain` | manifest compare |
| `changed-files <base>` | `git diff --name-status <base>..HEAD` | filesystem diff vs baseline manifest |
| `stage <files…>` | `git add <files>` (never `-A`/`.`) | no-op |
| `record <msg>` | `git commit -m` | no-op |
| `change-id` | `git rev-parse HEAD` | empty `ids: []` |
| `publish` | `git push` (`--set-upstream origin` fallback; no remote → `NO_REMOTE`) | no-op |
| `open-review` | `gh pr create` (missing `gh` → clean skip + warning) | no-op |
| `isolate <id>` | **capability report only** (see below) | report `shared` |
| `teardown-isolation <id> [integration-tip]` | With the current integration checkout's full HEAD SHA, remove the matching clean, merged worker worktree and branch. Without the SHA or on retention, returns `tornDown:false` and a warning. The caller selects only its own settled dispatches. | no-op |
| `reset-hard <ref>` | `git reset --hard <ref>` | **unsupported** — exit 4 (digest-only manifest cannot restore content) |

**`isolate` is asymmetric by necessity.** For git, isolation is provided by the
Claude Code platform harness (`isolation:"worktree"` on the Agent call) — a CLI
subprocess *cannot* request it — so `scm isolate` for git creates nothing and
reports `{ "strategy": "platform-worktree" }`; the orchestrator skill is
responsible for setting `isolation:"worktree"` on the Agent dispatch. For
none the adapter reports
`shared`. Skills consult `scm detect`'s `capabilities.isolation` once up front
rather than calling `isolate` per worker for git.

### Wire contract — output envelope + exit codes

Every verb prints **exactly one JSON object on stdout** (single line, UTF-8);
human-readable detail goes to stderr only.

```json
{ "ok": true, "verb": "changed-files", "backend": "git", "context": "task-1421",
  "data": { }, "warnings": [] }
```

On failure `ok` is `false` and `data` is replaced by
`"error": { "code": "<STABLE_CODE>", "message": "...", "hint": "..." }`.
Stable error codes: `CONFIG_INVALID`, `BACKEND_UNAVAILABLE`,
`NO_REMOTE`, `UNSUPPORTED_VERB`, `TIMEOUT`, `DIRTY_TREE`,
`DETACHED_HEAD`.

**Exit codes (enforced by tests):**

| Exit | Meaning | Retryable? |
|---|---|---|
| 0 | success — **including empty results** (`changed-files` with nothing changed → `{ "files": [] }`; `record` with nothing staged → `{ "recorded": false, "changeId": null }`) | — |
| 1 | SCM operation failed (push rejected, merge needed) | after remediation |
| 2 | usage / config error (unknown verb, invalid `.tasks/scm.json`) | no — fix config |
| 3 | backend unavailable (`git` binary missing) | yes, after recovery |
| 4 | verb unsupported for this backend/toggle combination (e.g. none-mode `reset-hard`) | never |
| 124 | inner command exceeded the exec timeout | maybe |

Skills treat exit ≥1 as "stop and surface" — no verb failure is silently
swallowed, and no skill retries exit 2/4.

**Per-verb `data` shapes (normative):**

- `detect` → `{ "backend", "source": "file"|"charter"|"auto", "behaviors": {…}, "capabilities": { "isolation": "platform-worktree"|"shared" } }`
- `baseline` → `{ "id": "<sha | none:<digest>>", "manifestPath": "<none only>" }`
- `status` → `{ "dirty": bool, "entries": [{ "path", "state" }] }`
- `changed-files` → `{ "base", "files": [{ "path", "change": "added"|"modified"|"deleted" }] }`
- `record` → `{ "recorded": bool, "changeId": string|null, "mode": "commit"|"noop" }`
- `change-id` → `{ "ids": [string] }`
- `publish` → `{ "published": bool, "changeId": string|null }`
- `isolate` → `{ "strategy": "platform-worktree"|"shared" }`

**Path encoding.** All file paths are repo-root-relative with forward slashes,
carried as discrete JSON strings / argv entries. There is **no shell-string
quoting layer anywhere** — spaces, quotes, and unicode in filenames are safe by
construction. Paths are normalized before the exclusion check, so `./foo`,
`foo`, and `a/../foo` cannot dodge it; any staged path resolving outside the repo
root is rejected (exit 2).

### Exclusion invariant

A central exclusion list is consulted for every `stage`/`record` across all
backends — enforced in code, not restated per skill. It covers `.planning/`
artifacts (LOOP-RUN.md, AUDIT.md, DECOMPOSITION.md), `.gitignore`, `data/*.db`,
`.env`, `/bin`, and the adapter's own `.tasks/.scm/` runtime state. The check
runs on normalized repo-relative paths, and a `stage` call containing an excluded
path fails the whole call (exit 2, listing offenders) rather than silently
dropping them.

## Backends

### git

Byte-for-byte parity with the prior prose-driven git behavior. `stage` is always
`git add <files>` — **never `-A`/`.`** Option parsing is terminated with `--`
before file arguments (`git add --`, `git diff --`) so filenames beginning with
`-` are safe.

Edge cases (decided normatively):

- `record` on a **detached HEAD** succeeds but emits a `warnings[]` entry (publish
  from detached HEAD will fail — surfaced early).
- `publish` with no upstream sets `--set-upstream origin <branch>`; with no
  `origin` remote it fails `NO_REMOTE`/exit 1 and the orchestrator downgrades to
  record-only **with a loud per-run warning** (same policy as missing `gh`).
- **Shallow clones:** `changed-files <base>` where `<base>` is outside the shallow
  history fails exit 1 with a `hint` to deepen — never silently diffs against the
  wrong base.
- **Submodules:** a dirty submodule pointer is treated as an ordinary modified
  path; verbs never recurse into submodules.

**Isolation:** provided by the Claude Code platform harness via git worktrees;
the adapter only reports the `platform-worktree` capability (see `isolate`).

**Evidence shape:** bare git SHAs, unchanged — populate `commit_shas` /
`change_ids` from `scm change-id` / `scm publish` (see [§ Verification &
isolation notes](#verification--isolation-notes) for the `change_ids` vs.
`commit_shas` spelling policy).

### none

Perform **no** version-control operations, while the task loop still functions
via a **digest manifest** (not a content snapshot).

- **Location:** `.tasks/.scm/<context>/baseline.json` — per-`--context`, so
  concurrent runs never stomp one shared file.
- **Walk:** from the repo root, excluding `.tasks/.scm/`, the central exclusion
  list, the configured `ignore` globs, and any `.git/` directory that happens to
  exist.
- **Per-file record:** `{ path, size, mtimeMs, sha256 }`. Comparison fast-path:
  size+mtime match → assume unchanged (no re-hash); size or mtime differ →
  re-hash to confirm (so an editor that rewrites identical bytes produces no false
  positive). Binaries are hashed like any bytes. **Symlinks:** record the link
  target string, never follow (following can escape the repo root and loop).
- **Manifest id:** `none:<sha256-of-canonical-manifest>` — what `baseline`
  returns and what lands in `base_sha`, letting the verifier re-derive and assert
  the base.
- **`reset-hard` is unsupported** (exit 4): a digest manifest cannot restore
  content. Failure recovery in none mode is **manual**, and the orchestrator says
  so when it happens.

**Evidence shape:** empty `change_ids` — a legitimate verification state, not
fabrication. Verification leans on `changed-files` (filesystem diff vs the
baseline manifest) plus the worker's per-AC evidence map.

### Recovery in none-mode

**What reset-hard-unsupported means operationally.** The digest manifest
records **content identity** (per-file `{ path, size, mtimeMs, sha256 }`), not
**content** — there is nothing to restore *from*. `tasks scm reset-hard`
therefore exits `4` (`UNSUPPORTED_VERB`) in none-mode rather than attempting a
best-effort restore. There is **no automated undo path**: a worker that
corrupts or deletes files mid-run cannot be rolled back by the SCM layer.

**Mitigations:**

- **Run automated loops against a copy of the tree.** Point `--repo` at a
  disposable checkout (rsync/cp) rather than a tree you can't afford to lose;
  discard and re-copy on failure instead of trying to undo in place.
- **Initialize a throwaway git repo purely as an undo layer.** `git init` in
  the tree and commit before each run gives you `git reset --hard` as a manual
  escape hatch, while `.tasks/scm.json` still declares `backend: "none"` — the
  none-mode manifest walk already excludes `.git/`, so the shadow repo doesn't
  pollute the digest baseline or change detected-backend behavior.
- **Restore from backup.** Standard filesystem/VCS-external backups (snapshot,
  tarball, cloud sync) remain the fallback of last resort when no undo layer
  was set up in advance.

**What an orchestrator reports on a mid-flight failure.** Recovery is manual
and the run says so explicitly — the orchestrator never claims silent or
automatic recovery in none-mode. A failed run surfaces the `UNSUPPORTED_VERB`
exit code (or the underlying failure) and leaves the tree as-is for the
operator to inspect and recover by hand.

**Tuning the `ignore` knob to reduce recovery scenarios.** Gitignore-style
globs in `.tasks/scm.json`'s `ignore` array trim the baseline manifest beyond
the built-in exclusions (default `node_modules/`, `dist/`, `.git/`, `*.log`).
Excluding generated/build directories prevents baseline-churn false
positives — spurious "changed files" from regenerated artifacts that were
never touched by the task — which in turn reduces the number of situations
that look like a failure requiring manual recovery in the first place.

## Verification & isolation notes

- **Spelling policy (single source of truth):** the evidence field's forward
  name is `change_ids` (underscore); `commit_shas` is the retained back-compat
  alias. The CLI *verb* is spelled differently again — `change-id` (hyphen,
  singular) — because it names an action, not a field; its own JSON output key
  is `ids` (see the verb table above). Use `change_ids` everywhere this doc
  refers to the evidence field.
- **Evidence envelope generalizes.** `commit_shas` is conceptually
  **`change_ids`**: bare Git SHAs or empty for none.
  `file_changes` comes from `scm changed-files`;
  `base_sha` from `scm baseline`. The wire field name is kept for backward compat.
- **`change_ids`/`base_id` are the forward names.** `commit_shas` (and
  `base_sha`) are retained as back-compat **aliases** of `change_ids`
  (`base_id`) respectively — new consumers should treat `commit_shas` as an
  alias, not the canonical name.
- **Anti-fabrication hook is backend-aware**, dispatching on value shape: bare
  hex → git SHA existence check, legacy `p4:<cl>` → accepted by shape only, empty
  array → none-mode pass.
- **Mixed-backend cross-repo runs** resolve per-repo (there is no run-global
  backend); isolation capability for a multi-repo task is the **MIN** across
  touched repos, so mixed-backend tasks run serialized. `record`/`publish` are
  not transactional across repos — the orchestrator reports per-repo outcomes and
  never claims run-level atomicity.
- **Identity** resolves from `git config user.email` → `$USER` →
  `claude-<model>-<purpose>`; a read-only source
  independent of SCM, retained in all modes.

## Backward compatibility

Repos with no `.tasks/scm.json` auto-detect to git and behave exactly as before.
The git adapter feeds the same `commit_shas` / `file_changes` wire fields with
the same bare-SHA values, so existing verifiers, the anti-fabrication hook, and
stored evidence rows are unaffected. The whole feature is opt-in.

The retired `perforce` value remains readable on stored project charters and older
API responses. New project writes and explicit CLI hints reject it. A repo
config naming it fails with `CONFIG_INVALID` (exit 2). Existing markers
are ignored. Select `git` or `none` explicitly before resuming affected loops.
