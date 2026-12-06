# Docker resource lifecycle

This policy is mandatory for local work by humans and agents. It applies to
successful, failed and interrupted validation. Docker ownership must be proven;
being stopped, unused, anonymous or reclaimable does not establish disposability.

## Protect development and unknown resources

Inventory containers (including stopped ones), images, networks, volumes and
builder cache before mutation. Record IDs, names, labels, mounts and consumers.
Do not print environment arrays, credentials, private keys or secret values.

Preserve development PostgreSQL and its persistent volume, the supported Compose
E2E database/volume, local document worker/services, their networks, development
images, bind-mounted source, diagnostic reports and backups. Never reclassify
them as disposable to make a cleanup command succeed. Treat unrelated projects,
unattached volumes and resources of uncertain provenance as protected.

The regular Compose E2E configuration publishes a fixed host port and uses a
persistent named volume. It is not a disposable per-run template. Do not run
`down --volumes` against either regular Compose project for validation cleanup.

## Allocate an isolated run

Choose a unique run ID before creating anything: timestamp plus a random suffix.
Name resources `renyqo-val-<run>-<role>` and temporary images
`renyqo-validation:<run>`. Do not reuse a completed run's names.

Apply these labels to temporary containers, networks, volumes and built images:

| Label                  | Value               |
| ---------------------- | ------------------- |
| `io.renyqo.project`    | `renyqo-app`        |
| `io.renyqo.purpose`    | `validation`        |
| `io.renyqo.run`        | Exact unique run ID |
| `io.renyqo.disposable` | `true`              |

For database volumes also set `io.renyqo.data=disposable-test-data`. Never apply
these labels to an existing development resource. Labels are ownership
bookkeeping, not an authorization or trust boundary against another Docker user.

Keep a run manifest outside containers in a Git-ignored evidence directory.
Record successfully created resource IDs, names, labels, image IDs, volume
attachments, database name, intended cleanup and evidence paths. Exclude secrets.
Never add a pre-existing resource to the deletion manifest merely because a
creation command failed with a name conflict.

Use a private per-run network and a new PostgreSQL instance named `renyqo_e2e`.
Do not publish database ports or mount development volumes. Use disposable
credentials and wait for `pg_isready` before migration or provisioning.
Use a read-only source mount and a separate writable results location.

Follow [E2E sharding](e2e-sharding.md): shards may run concurrently only with
separate PostgreSQL instances; schemas do not isolate cluster-wide roles or cleanup.

## Cleanup on every exit path

Before the first allocation, install the driver's cleanup handler: `try/finally`
in Node/PowerShell or an EXIT/INT/TERM trap in a shell. Register each successful
creation immediately. A partial setup failure must still clean earlier resources.
`docker run --rm` helps with one-shot tools but does not manage separately created
databases, networks, named volumes, images or results.

The handler must run after success, test failure or cancellation, and must:

1. Save test JSON, logs, command exit codes and required diagnostics to the
   external evidence directory before deleting containers. Preserve original test
   failures even if later cleanup succeeds; report cleanup failures separately.
2. Resolve each manifest ID again and verify its name, all ownership labels and
   exact run ID. Refuse mismatches or any protected/development resource.
3. Stop/remove only owned run containers. Do not use wildcard or host-wide lists.
   Remove volumes explicitly after verification, rather than blindly adding `-v`.
4. Inspect owned networks for foreign endpoints and owned volumes for all
   consumers, including stopped containers. Preserve resources with unknown or
   foreign consumers. Remove only the verified run network and disposable volumes.
5. Remove owned temporary image tags without force only after checking remaining
   container consumers and development/recovery requirements. Preserve shared base
   images and retained development images.
6. Inventory again and report exact remaining temporary IDs, ownership and reasons.
   A failed cleanup is unfinished work, not permission to broaden its scope.

If the driver itself is killed before its handler runs, the next task must inspect
the manifest and exact labels before recovering cleanup. Never hide an orphan.

## Preserve a failed environment deliberately

Retain an environment only when its state is necessary to diagnose a specific
failure. Capture available logs/results first, stop unneeded processes, avoid
published database ports, and mark the manifest `retained-for-diagnostics` with a
reason, owner and review deadline. Set `io.renyqo.retained=true` on resources that
support updating labels; otherwise record the retention in the manifest without
recreating or destroying the evidence. A cleanup handler must respect retention.
Report how to resume and safely remove the environment. Later cleanup requires
checking whether the diagnostic need has ended; age alone is not proof.

## Legacy resources and database volumes

Unlabelled legacy resources require manual provenance checks: validation scripts,
original image/mount/command, run evidence and all consumers. Before deleting a
database volume, inspect its database inventory in isolation and confirm only
temporary validation databases exist. If necessary, start a temporary probe with
the matching PostgreSQL image, no network/ports and the exact candidate volume;
never attach an unverified development volume. Remove the probe on every exit.
Retain a recoverable logical backup when required to preserve diagnostic evidence.
If exclusivity cannot be established, preserve the volume and request review.

## Images, cache and final reporting

Reuse required base/dependency images when compatible. Build temporary images
with the run labels and record their identities. An old phase name or dangling
tag alone is not sufficient deletion evidence.

Inspect the selected builder's cache. Shared or unlabelled records without proven
run ownership must remain. Use exact supported cache filters only for proven
owned records; do not prune a shared builder merely because records are reclaimable.
Prefer an isolated disposable builder when a run needs independent cache cleanup.

Never use `docker system prune`, global image/container/volume/network prune,
unfiltered builder prune, or force-removal to bypass dependency/ownership checks.

Report before/after counts and Docker-reported storage, exact removals,
development/data preservation, evidence paths, retained diagnostics, unknown
resources requiring review and any cleanup failure. Distinguish logical Docker
accounting from verified physical disk recovery; do not sum overlapping image
and build-cache layers or promise automatic Windows virtual-disk compaction.
