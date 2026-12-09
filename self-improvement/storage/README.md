# Remote Storage (v0.2.0)

Optional, manual, local-first synchronization of structured artifact projections between machines.
The adapter and sync engine live in ai-context; the consuming project owns the remote data.
No backend or new npm dependency. Requires Node.js 22+ and authenticated GitHub CLI (gh).

## Configure and run

Use the same explicit, stable projectId on each machine (the default root-derived ID is not
portable). Keep each machine's own external local store. Finish active tasks before upgrading
ai-context. Do not change the project ID of an existing local store without a backed-up migration.

Add to the existing storage configuration, retaining storage.local.path:

```json
{
  "local": { "path": "~/.local/state/example-project" },
  "remote": {
    "enabled": true,
    "adapter": "github",
    "repository": "example-org/private-project",
    "branch": "ai-context-data"
  }
}
```

The repository must already exist, be nonempty and private. A public code project must use
a separate private data repository. The fixed branch is never the default branch. The client
uses gh authentication (outside configuration); grant the minimum repository Contents
permissions needed, read for pull/status and write for init/push/sync. Do not store tokens in
config or local artifacts. Explicitly review the destination and who has access to it.

```sh
npx --no-install ai-context storage init
npx --no-install ai-context storage status
npx --no-install ai-context storage preview --limit=50
npx --no-install ai-context storage push
npx --no-install ai-context storage pull
npx --no-install ai-context storage sync
npx --no-install ai-context storage list --limit=50
```

Init creates a manifest-only orphan commit and dedicated ref; an existing ref is accepted
only if its manifest and tree match. No force pushes, source changes, or merges. Existing
private repository branch rules may prohibit writes: do not disable safeguards to bypass them.
Set storage.remote.enabled=false to disable; no automatic network activity on report/init.
Status is a read-only count preview; preview shows the local allowlisted outbound candidates offline
(including already published candidates), while list reads the separate local cache offline.
Push/pull/sync are explicit operations. If the network fails, local reporting still works;
rerun the sync after resolving the error. A push may have completed despite a lost response.

## Data contract and limits

Remote branch: manifest.json binds schemaVersion, projectId and GitHub repository ID.
artifacts/<kind>-<opaque-id>.json contains canonical versioned projections.
V1 projects report v2 (outcome counts, timestamps, token totals, package version, hashed task/run IDs),
feedback (enum status/type/source and hashed run reference), proposal/review/evaluation, activation
(stage/decision and opaque IDs only) and monitoring metadata. Local task labels, free-form descriptions, prompts, file paths, commands, findings text,
raw events, sessions, feedback notes, proposal text, approval/activation/rollback receipts and
credentials are NOT uploaded. Unknown report status is mapped to unknown; unsupported schemas
fail closed or legacy reports are skipped. Missing counts remain null.

This is not a full backup or remote trusted evidence store. Imported projections go only to
remote-cache/<destination-hash>/artifacts inside the local store. Existing learning/review/evaluation/
activation/monitoring gates continue using local evidence; remote claims never satisfy them.
Use storage list to inspect shared metadata. Cross-device semantic learning and reviewed
free-text export and automatic triggers are future work.

Only known canonical artifacts are read; incoming files are size/path/mode/hash/schema checked,
unknown fields rejected. Blob SHA and local immutable cache detect conflicts and observed history
deletions; hashes do not authenticate authors or guarantee that the reported facts are true.
Projection is a field allowlist, not a general secret detector. Metadata, timestamps and opaque
IDs can still be sensitive or correlatable; use only approved private repositories, restrict access
and never change visibility. Privacy is checked before each mutation, but the API cannot make a
visibility change and upload atomic. Git history retains data; do not rely on deleting a branch
for erasure. The branch is not a separate access-control boundary.

One remote adapter snapshot uses a bounded Git tree (10,000 records, 8 KiB per artifact);
writes in batches of at most 100 records, non-force fast-forward ref updates with bounded
conflict retries. Reads skip already validated cached blobs. A same-ID/different-content
conflict fails closed. No mutable shared index; local cache and source evidence are separate.
Initial pull can be API-intensive; GitHub limits apply. A network failure may leave complete
batches published; retry is idempotent. Local lock prevents concurrent sync in the same store;
if a process is killed, inspect the lock and only remove a confirmed stale remote-sync.lock.
Do not reset or delete the cache to hide conflicts. Remote repository changes require deliberate
migration. No Supabase/S3 or automatic task hooks in this release.
