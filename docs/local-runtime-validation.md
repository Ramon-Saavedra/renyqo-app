# Local runtime reliability and acceptance — 8 December 2026

Branch `chore/local-runtime-infrastructure`; HEAD/baseline
`4efac164988bd600c71ade4e3b05ad7a25a06707`. All changes remain uncommitted.
No push, PR, migration, dependency upgrade, frontend work or development cutover.
This report supersedes the earlier phase report; its 48 targeted unit tests and
13 lifecycle cases remain archived, rather than counted as new regression tests.

## Architecture, processing and concurrency

Five permanent services remain: PostgreSQL 16, SeaweedFS 4.56, Moto 5.1.18,
readiness supervisor and the existing restricted Worker. SeaweedFS is pinned to
`sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d`.
The whole storage `/data` and PostgreSQL use separate named external volumes;
private `storage.env` retains the SSE key. TLS remains verified and endpoints local.
The validation API and migration runner are optional, private services.

The approved storage adjustment is **eight slots, 64 MiB threshold**. Cold bootstrap
exposed four `_meta` volumes occupying all four original slots, leaving no document
capacity. Fresh authenticated upload now passes. Mini already grows one volume at
a time ([4.56 implementation](https://github.com/seaweedfs/seaweedfs/blob/4.56/weed/command/mini.go));
the experimental master configuration was removed. Nominal 512 MiB is not a hard
disk quota: metadata/index/log overhead remains. Failed synthetic upload attempts
were retained, and retried through the real Applicant endpoint.

Upload persists an exact version and PROCESSING state. GuardDuty scans S3
independently; SQS carries **results**, not application scan requests. Existing
PostgreSQL bindings/deadlines support safe recovery from persisted valid scan tags,
but cannot prove that an absent scanner ran. The existing outbox excludes document
scan delivery. No automatic CLEAN producer, new ledger or production workaround
was added. Test-only tags/events explicitly simulate GuardDuty, not malware scans.

| Investigated option                                                                              | Decision and boundary                                                                                                                                                                  |
| ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Existing recovery + Moto                                                                         | Retained. Tags can recover a lost delivery; absent evidence remains unavailable and expires as PROCESSING_TIMEOUT, normally after 30 minutes.                                          |
| [Moto Recorder](https://docs.getmoto.org/en/5.1.18/docs/configuration/recorder/index.html)       | Request replay does not preserve generated IDs; not durable queue state.                                                                                                               |
| [ElasticMQ](https://github.com/softwaremill/elasticmq)                                           | SQS-compatible, Apache 2, optional H2 message persistence; extra JVM/configuration/compatibility work. Retaining results still cannot replace the missing scan producer. Not deployed. |
| [LocalStack snapshots](https://docs.localstack.cloud/aws/developer-tools/snapshots/persistence/) | Broader persistence with subscription/token and compatibility considerations. Unnecessary replacement; not deployed.                                                                   |
| New scan simulator/outbox                                                                        | A genuine producer would be a separate feature requiring an architecture decision. Manufacturing CLEAN from a pending DB row is unsafe. Not implemented.                               |

Actual final processing cases all passed: queue loss **before consumption**;
wrong-version result ignored; actual Worker receives but cannot acknowledge an
unverified result, then is interrupted and Moto restarted; repeated recovery;
persisted explicitly simulated tag recovers the original version without an event;
duplicate delivery leaves canonical timestamp/version/verdict unchanged; missing
evidence ends as FAILED / PROCESSING_TIMEOUT. Provider access before evidence and
outsider access are denied. Only synthetic recovery/expiry clocks were advanced.

PostgreSQL preflight is strengthened by atomic host-local directory locking under
`~/.renyqo-runtime-locks`, keyed by volume, with unique ownership token and PID.
It covers the **complete** startup/Compose operation, not just inspection. Actual
isolated tests passed concurrent CLI exclusion, occupied-volume refusal, safe
adoption with sentinel data preserved, repeat startup with identical containers,
failed-start release, abrupt owner termination with a real Compose child alive,
fail-closed stale ownership, confirmed orphan exit and explicit `unlock --confirm-idle`.
Windows and Linux unit tests passed. No two PostgreSQL servers were deliberately
started against one directory. Other OS users, machines and arbitrary Docker
administrators remain outside this lock; there is no distributed-lock claim.

## Coordinated backup and actual restoration

The supported commands are `local:runtime -- backup <profile> <absolute-new-path>`
and `local:runtime -- restore <fresh-profile> <absolute-backup-path>`; see the
[operational guide](local-runtime.md) for shutdown, ACLs, compatibility and rollback.
The running-source attempt was refused before archive allocation. All source
services were then stopped; `pg_controldata` confirmed a clean shutdown. Whole
PostgreSQL including WAL, whole SeaweedFS data/filer metadata, encryption settings,
TLS and private profile configuration were archived as **13 manifest components**,
**454,154,403 bytes**, plus the manifest. The physical procedure follows
[PostgreSQL 16 filesystem backup requirements](https://www.postgresql.org/docs/16/backup-file.html).
No S3 export/re-upload, replacement IDs or canonical SQL repair occurred.

Fresh destination `la20261207c3-restore` passed:

- Identical digest of **all six document rows**, including retained failures and
  a genuine superseded request's historical binding.
- Both versions of the same key and every database-bound version: identical original
  IDs, bytes/SHA-256, ETag, MIME/size, upload-attempt/checksum metadata, encryption and tags.
- **104** completed actual Prisma migrations, zero failed/pending, no model drift.
- Full restricted physical-role assertions, readiness and actual Worker health.
- Decryption and authenticated Provider download; anonymous and outsider denial.
- Native Windows loopback TLS and rejection of a server leaf used as a CA, on both profiles.

Six safe failures were exercised: missing archive, corrupted archive, missing key,
incompatible key, incomplete manifest and existing destination volume. Every case
failed before destination allocation; the existing empty volume was unchanged.
The temporarily modified synthetic backup bytes/manifest were restored and all
original checksums reverified. Helpers used no network or anonymous volumes; their
full IDs were recorded before start and automatic removal was explicitly approved.
Source and destination services are stopped. One private coordinated synthetic
backup is retained under ignored `.local-runtime/backups/la20261207c3/`.

Restore initially refused a nonexistent mutable `4.56` tag: the image had correctly
been pulled by digest. It now checks the manifest's exact installed image ID.
The resumable validation driver uses the recorded pre-shutdown snapshot rather
than restarting/reseeding the stopped source. Neither correction changed document
state or weakened compatibility checks. Physical restore remains same-image,
PostgreSQL 16 only; external tablespaces/archive links are refused. Plaintext key
material requires encrypted private storage; checksums provide integrity, not authenticity.

## Complete backend regression and production compatibility

Authoritative workflows: `.github/workflows/ci.yml`, `e2e.yml`, `database.yml`,
`docker.yml` and `security.yml`. Existing assertions, triggers, RLS, workload sizes,
test sources and lockfile were preserved. All DB-backed tests used the disposable
source `renyqo_e2e`, never development or the existing E2E volume.

| Command / check                                                                                                         | Final evidence                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `npm run lint`                                                                                                          | PASS, complete TypeScript ESLint scope                                                                                  |
| `npm run typecheck`                                                                                                     | PASS, all three TS projects                                                                                             |
| `npm run format:check`                                                                                                  | PASS                                                                                                                    |
| `npx eslint "scripts/local-runtime/**/*.cjs"`                                                                           | PASS; CommonJS untyped override fixes parser errors without weakening typed TS                                          |
| Explicit Prettier on runtime CJS/YAML/docs                                                                              | PASS; Python is excluded from Prettier                                                                                  |
| `npm run test -- --runInBand --json --outputFile=.../unit-results.json`                                                 | **144 suites / 1,555 tests PASS**, 0 failed/skipped; 84.869 s                                                           |
| `npm run test:e2e -- --shard=1/2 --passWithNoTests=false --json --outputFile=...`                                       | **64 / 716 PASS**, 0 failed/skipped; 686.399 s                                                                          |
| Same E2E command with `--shard=2/2`                                                                                     | **64 / 759 PASS**, 0 failed/skipped; 872.311 s                                                                          |
| CI discovery/report + `validation/verify-regression.cjs`                                                                | **128 unique suites / 1,475 tests PASS**, no missing/overlapping/skipped suite                                          |
| `node --test scripts/local-runtime/*.test.cjs`                                                                          | **8 PASS**, Windows and Linux; lock, operations, volume guard and backup validation                                     |
| `node --test scripts/e2e-shards.test.cjs scripts/provision-failure.test.cjs scripts/backend-source-provenance.test.cjs` | **25 PASS**, Linux with actual diagnostic DB, no skips                                                                  |
| `npm audit --package-lock-only --omit=dev --audit-level=high --json`                                                    | 0 vulnerabilities at every severity                                                                                     |
| Actual Prisma validate/deploy/status/diff and official role provisioning                                                | PASS, all 104 migrations, zero drift/failures                                                                           |
| Full root `docker build --target production` and `--target migrate`                                                     | PASS; existing lockfile/dependency layers reused                                                                        |
| Clean-image and six permanent script SHA comparison                                                                     | PASS, production UID 1001, Prisma CLI/private backup/key/fixture artifacts absent; migration UID 1001 with separate CLI |
| Both seven-service log sets                                                                                             | Generated DB/AWS/session/encryption secrets and synthetic document bytes absent                                         |
| `git diff --check`                                                                                                      | PASS                                                                                                                    |

E2E ran through the exact package-script Node flags, unchanged Jest config and both
CI shards. Messaging/performance/security/auth/document/Worker suites were included;
100/1,000/10,000 performance populations with repeated measurements and portfolio
assertions were not reduced. The actual messaging report is retained privately.
Detailed command arrays, elapsed times, stdout and per-test JSON remain evidence.
The 8 and 25 Node cases are distinct counts, not multiplied by their shard repeats.

Failed attempts are retained, not omitted: initial missing inert SES config;
Alpine runner missing OpenSSL; an initial `--runInBand` run exhausted its heap by
bypassing Jest's configured recyclable worker; its abandoned schema correctly
failed role-surface assertions; two suites could not write their reports under
root-owned `/app`. Corrections were confined to the disposable runner environment:
OpenSSL in its writable layer, container-local writable report directory, original
CI sharding/worker limits, and explicitly approved reset of **only the task DB**.
The entire first shard was rerun after report-directory correction; both final
shards passed. No application defect, skipped test or weakened guard was disguised.

Production inputs relevant to compilation and the six copied runtime scripts
remain identical to successful full build evidence. New host lock/backup/restore
and validation drivers are not copied into production; no unnecessary rebuild was
performed. Earlier targeted fixes remain: sanitized storage-download 503, detailed
live availability checks outside transactions (four concurrent, three-second budget),
and categorized Worker diagnostics. Aggregate summaries remain stored projections.
AWS production checks and exact-version semantics remain intact.

## Preservation, resources and acceptance

Both protected dump SHA-256 values were checked before/after and are unchanged:

```text
renyqo_dev_20251207.dump: AD74D1DBC3179F9D9C5F799B969D8F8BCAB710A161453F2E8065ACE285BE0509
renyqo_dev_post_migration.dump: 8734D061369242645EEF0DEC9FA96062E1C71713D32183C984A7482027E20093
```

Existing development still has **104 migrations / zero document files**. Existing
API/Worker role properties remain restricted. Protected development/E2E volumes,
Cross-Stack, historical maintenance directories and the frontend were untouched.
Lockfile hash remains `5407e56389090274c543fb1e3e2229172da4d9b0`, identical to HEAD.

Actual baseline was **7 containers / 12 images / 13 networks / 25 volumes**,
**49 cache records / 2.126 GB**. One source was reused for all regression/lifecycle
work, then one necessary fresh restore destination. Before cleanup: **22 / 15 / 17 /
30**, images 8.483 GB, writable layers 89.31 MB, volumes 5.173 GB, cache **51 records /
2.143 GB**. Task candidates: 15 stopped containers (~40.4 MB writable), five volumes
(~906 MB synthetic data), four networks and three introduced images (~2.507 GB
reported unique image layers). Cache and image sharing overlap; this is logical
accounting, not a promise of physical Windows VHDX shrinkage.

Approved earlier removals were only the first failed runner and stopped donor;
approved S3 replacements retained both volumes and keys. Seven transfer helpers
recorded their IDs before start and auto-removed under explicit authorization.
The initial certificate helper auto-removed before ID recording was implemented;
its name is known but its ID was not recovered. This provenance gap is disclosed.
No anonymous volume or global prune was used. All shared cache, base images,
private evidence and the coordinated backup are retained.

**Final cleanup completed under explicit approval:** only the 27 resources below
were removed, after checking complete IDs, ownership, stopped state, baseline
exclusion and foreign consumers. No force or volume-removal shorthand was used.
Final counts are **7 containers / 12 images / 13 networks / 25 volumes**, images
5.749 GB, writable layers 48.9 MB and volumes 4.267 GB. All **51 cache records /
2.143 GB** remain (108.2 MB shared, 2.035 GB private), along with private evidence
and the single 454 MB coordinated backup. No task Docker resource remains.

Container/image IDs, all volume names and the other 12 network IDs match baseline.
The engine-managed default `bridge` ID changed between sessions from
`f9c2430072f5` to `477bca7db4be`, observed after the external interruption; no task
command replaced it. Thus exact baseline identity is verified with this disclosed
exception, rather than claiming every network ID is unchanged.

| Removed resource | Exact name / reference                                                                        | ID             |
| ---------------- | --------------------------------------------------------------------------------------------- | -------------- |
| `Container`      | `renyqo-val-la20261207c3-storage-1`                                                           | `a918a86d2356` |
| `Container`      | `renyqo-val-la20261207c3-api-1`                                                               | `433548b9d817` |
| `Container`      | `renyqo-val-la20261207c3-worker-1`                                                            | `57edb8c6324e` |
| `Container`      | `renyqo-val-la20261207c3-readiness-1`                                                         | `d33e6d4a1091` |
| `Container`      | `renyqo-val-la20261207c3-regression`                                                          | `5d9042a408bd` |
| `Container`      | `renyqo-val-la20261207c3-migration-1`                                                         | `4f20d65c4776` |
| `Container`      | `renyqo-val-la20261207c3-moto-1`                                                              | `55d38e85b254` |
| `Container`      | `renyqo-val-la20261207c3-db-1`                                                                | `d13f48910436` |
| `Container`      | `renyqo-val-la20261207c3-restore-migration-1`                                                 | `609c42ad465b` |
| `Container`      | `renyqo-val-la20261207c3-restore-api-1`                                                       | `66418f635adb` |
| `Container`      | `renyqo-val-la20261207c3-restore-worker-1`                                                    | `db2daf3ae6c3` |
| `Container`      | `renyqo-val-la20261207c3-restore-readiness-1`                                                 | `dbf7d40f3d6c` |
| `Container`      | `renyqo-val-la20261207c3-restore-storage-1`                                                   | `b6f55bd3b874` |
| `Container`      | `renyqo-val-la20261207c3-restore-moto-1`                                                      | `946a7f82aeea` |
| `Container`      | `renyqo-val-la20261207c3-restore-db-1`                                                        | `0c1bf455a213` |
| `Volume`         | `renyqo-val-la20261207c3-data`                                                                | `named volume` |
| `Volume`         | `renyqo-val-la20261207c3-documents`                                                           | `named volume` |
| `Volume`         | `renyqo-val-la20261207c3-rejected-data`                                                       | `named volume` |
| `Volume`         | `renyqo-val-la20261207c3-restore-data`                                                        | `named volume` |
| `Volume`         | `renyqo-val-la20261207c3-restore-documents`                                                   | `named volume` |
| `Network`        | `renyqo-val-la20261207c3_host-access`                                                         | `6e079b8fa31d` |
| `Network`        | `renyqo-val-la20261207c3_runtime`                                                             | `560da38ae15c` |
| `Network`        | `renyqo-val-la20261207c3-restore_host-access`                                                 | `1d8c08fd4ee2` |
| `Network`        | `renyqo-val-la20261207c3-restore_runtime`                                                     | `d2a694ddbc20` |
| `Image`          | `renyqo-validation:la20261207c3-prod`                                                         | `8fde2dd410c3` |
| `Image`          | `renyqo-validation:la20261207c3-migrate`                                                      | `7e532072fac2` |
| `Image`          | `chrislusf/seaweedfs@sha256:01e431db4f26c46be5c9a038e52931e7a067066b4d1fa3cbf08f720481f8466d` | `01e431db4f26` |

| Original acceptance criterion     | Status | Evidence / precise limit                                                                                                                         |
| --------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1. Moto restart recovery          | PASS   | Real queued/in-flight loss, fresh queue, repeated recovery; no real scan producer or durable SQS claim                                           |
| 2. Durable document storage       | PASS   | Exact versions survive lifecycle and actual full-volume/key restore, authenticated decryption verified                                           |
| 3. Startup idempotency            | PASS   | Same containers, safe adoption, actual concurrency/failure/interruption/stale recovery; cooperating-user lock scope                              |
| 4. Historical `.tmp` independence | PASS   | Versioned operational inputs/private profile; runner report `.tmp` is container-local                                                            |
| 5. Quality/modularity             | PASS   | Complete file audit below; focused modules, obsolete helpers/overlay removed                                                                     |
| 6. Complete validation            | PASS   | Full 144/1,555 unit and 128/1,475 E2E plus 8+25 Node cases, quality/build/Prisma checks                                                          |
| 7. Docker management              | PASS   | Only 27 explicitly approved task resources removed; baseline counts restored, default bridge ID exception disclosed; all cache/evidence retained |

Host restart and actual development cutover are **DEFERRED**, requiring review,
commit/PR/merge and separate authorization. An externally observed interruption
between sessions was not a controlled host-restart test and is not acceptance
evidence. No Windows, WSL, Docker Desktop or existing service restart was initiated
by this task. The [guide's checklist](local-runtime.md#deferred-development-cutover-and-rollback-checklist)
covers inventory, consistency, coordinated backup/key retention, safe stop/adoption,
API/frontend connectivity, uploads/pending work, separately approved Windows restart
and consistent-pair rollback. Remaining operational limits: absent real scanner,
volatile SQS, operator coordination outside the CLI, same-image cold restores,
key/certificate lifecycle, finite local storage and deferred host restart.

Private evidence: `.local-runtime/la20261207c3/`, sibling `-restore/`,
`backup-transfers.jsonl` and the single backup directory. `regression-final.json`
references both actual result files; failed attempt logs remain for provenance.
Tracked diff: 11 existing files, 191 insertions / 76 deletions; new runtime/infra,
two existing documentation destinations and four TS helper/test files are untracked
until review: **61 new files** in total. `test/`, `prisma/`, lockfile and workflows have no changes. Final
complete path/line accounting includes untracked files and is retained privately.
No commit, push, PR or cutover; stop after review-ready acceptance and approved cleanup.

## File-by-file audit

A = permanent operation; B = reusable validation; C = disposable investigation;
D = redundant implementation. Paths are repository-relative and line counts include
blank lines. Every retained file has a continuing caller and value. The table's
last column combines value/recommendation to avoid duplicate descriptions.

| Exact path                                                               | Lines / class | Responsibility                                                 | Entry point / caller                    | Value / recommendation                                    |
| ------------------------------------------------------------------------ | ------------- | -------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------- |
| `.dockerignore`                                                          | 37 / A        | Exclude private backups/keys/runtime and historical artifacts  | Docker build                            | Retain image secret exclusions                            |
| `.gitignore`                                                             | 81 / A        | Ignore generated private runtime/evidence/backups              | Git                                     | Retain private-material exclusion                         |
| `Dockerfile`                                                             | 65 / A        | Full production/migrate targets and explicit permanent copies  | CLI build / Docker CI                   | Retain nonroot and CLI separation                         |
| `docs/local-runtime-validation.md`                                       | 358 / B       | Acceptance evidence, audit and resource accounting             | README / reviewer                       | Retain single acceptance report                           |
| `docs/local-runtime.md`                                                  | 326 / A       | Operations, backup, boundaries, cutover and rollback           | README / developer                      | Retain single operational guide                           |
| `eslint.config.mjs`                                                      | 68 / B        | Typed TS and explicit untyped CommonJS override                | lint / editor                           | Retain correct parser scope                               |
| `infra/local/certificates.py`                                            | 56 / A        | SAN CA/leaf generation with private permissions                | initialize certificate helper           | Retain verified TLS bootstrap                             |
| `infra/local/compose.yml`                                                | 154 / A       | Five services, two explicit external volumes, private networks | CLI / validation                        | Retain; eight storage slots fix cold bootstrap            |
| `infra/local/host.yml`                                                   | 6 / A         | Loopback-only development PostgreSQL publication               | non-isolated CLI                        | Retain host connectivity boundary                         |
| `infra/local/validation.yml`                                             | 32 / B        | Private disposable API and migration runner                    | validation context                      | Retain isolated real application testing                  |
| `package.json`                                                           | 163 / A       | Supported runtime/unit commands, unchanged dependencies        | npm / CI                                | Retain discoverable commands                              |
| `README.md`                                                              | 224 / A       | Link permanent runtime instructions                            | developer entry point                   | Retain concise discovery                                  |
| `scripts/local-runtime/backup-files.cjs`                                 | 219 / A       | Private files, hashes and bounded networkless transfers        | backup / restore                        | Retain shared transfer/security rules                     |
| `scripts/local-runtime/backup.cjs`                                       | 100 / A       | Consistent stopped physical backup and manifest                | CLI backup                              | Retain coordinated data/key preservation                  |
| `scripts/local-runtime/backup.test.cjs`                                  | 76 / B        | Manifest corruption, missing component and key failures        | test:local-runtime / regression-worker  | Retain allocation-before-validation regression protection |
| `scripts/local-runtime/cli.cjs`                                          | 166 / A       | Developer operation dispatch and native API launcher           | npm local:runtime                       | Simplified: full builds only; retain                      |
| `scripts/local-runtime/config.cjs`                                       | 136 / A       | Strict local SDK endpoints, credentials and CA                 | provision / readiness / validation      | Retain isolation and TLS guards                           |
| `scripts/local-runtime/database.cjs`                                     | 102 / A       | Read-only canonical version/role consistency                   | readiness                               | Retain paginated exact-binding checks                     |
| `scripts/local-runtime/failure-checks.cjs`                               | 145 / B       | Incompatible bucket/queue/TLS/DB rejection probes              | standalone Node command                 | Retain isolated negative configuration coverage           |
| `scripts/local-runtime/initialize.cjs`                                   | 215 / A       | Non-overwriting private profiles and certificates              | CLI init / certificates                 | Retain; helper IDs now recorded                           |
| `scripts/local-runtime/inventory.cjs`                                    | 90 / A        | Sanitized ownership and logical disk accounting                | CLI inventory / backup-restore          | Retain reproducible provenance                            |
| `scripts/local-runtime/operations.test.cjs`                              | 88 / B        | Endpoint, private generation and lifecycle contracts           | test:local-runtime / regression-worker  | Retain security/operation checks                          |
| `scripts/local-runtime/provision.cjs`                                    | 150 / A       | Create missing compatible bucket/queue only                    | readiness / validation                  | Retain idempotent infrastructure                          |
| `scripts/local-runtime/readiness.cjs`                                    | 94 / A        | Bounded continuous dependency/role supervision                 | Compose readiness                       | Retain fail-closed readiness                              |
| `scripts/local-runtime/ready-client.cjs`                                 | 37 / A        | Readiness and actual Worker health client                      | Compose health / CLI                    | Retain bounded diagnostics                                |
| `scripts/local-runtime/restore.cjs`                                      | 210 / A       | Validate archives and allocate fresh isolated destination      | CLI restore                             | Retain non-destructive exact-version recovery             |
| `scripts/local-runtime/smoke.cjs`                                        | 158 / B       | Direct SDK storage and unknown queue-event rejection           | standalone Node command                 | Retain lower-level protocol coverage                      |
| `scripts/local-runtime/startup-lock.cjs`                                 | 70 / A        | Atomic complete-operation lock, explicit stale recovery        | CLI / backup / restore                  | Retain small host-local coordination                      |
| `scripts/local-runtime/startup-lock.test.cjs`                            | 82 / B        | Concurrent, failed and interrupted lock ownership              | test:local-runtime / regression-worker  | Retain Windows/Linux subprocess coverage                  |
| `scripts/local-runtime/storage-config.cjs`                               | 42 / A        | Persistent storage identity and encryption configuration       | initialize                              | Retain key-lifetime responsibility                        |
| `scripts/local-runtime/validation/actions.cjs`                           | 114 / B       | Bounded probes, checkpoints and service assertions             | processing / hardening / backup-restore | Retain shared lifecycle driver rules                      |
| `scripts/local-runtime/validation/backup-negative.cjs`                   | 89 / B        | Six real CLI rejection cases, restore original bytes           | backup-restore                          | Retain exact safe-failure coverage                        |
| `scripts/local-runtime/validation/backup-restore.cjs`                    | 230 / B       | Cold-copy/fresh-restore, all bindings and HTTP verification    | reliability / standalone                | Retain reproducible acceptance test                       |
| `scripts/local-runtime/validation/context.cjs`                           | 69 / B        | Disposable profile guard, Docker calls and evidence files      | all host validation drivers             | Retain protected-resource boundary                        |
| `scripts/local-runtime/validation/dependency-outages.cjs`                | 126 / B       | Actual dependency faults with HTTP assertions                  | hardening                               | Retain outage regression coverage                         |
| `scripts/local-runtime/validation/fresh-database.cjs`                    | 74 / B        | Explicit task-only DB reset after aborted tests                | standalone --discard-synthetic-data     | Retain narrow reusable recovery; never normal startup     |
| `scripts/local-runtime/validation/hardening.cjs`                         | 93 / B        | Production HTTP/dependency lifecycle orchestration             | standalone Node command                 | Retain prior 13-case reproduction                         |
| `scripts/local-runtime/validation/host-tls.cjs`                          | 68 / B        | Native loopback TLS and wrong trust rejection                  | standalone Node command                 | Retain Windows boundary verification                      |
| `scripts/local-runtime/validation/http-baseline.cjs`                     | 183 / B       | Authenticated requests/upload/scan fixture/exact download      | prepare via readiness exec              | Retain real workflow fixture; explicit simulated scan     |
| `scripts/local-runtime/validation/http-client.cjs`                       | 81 / B        | Synthetic login, CSRF, cookies and upload transport            | HTTP validation helpers                 | Retain shared actual HTTP client                          |
| `scripts/local-runtime/validation/http-dependencies.cjs`                 | 220 / B       | Authorized availability/access during failures                 | dependency-outages / backup-restore     | Retain real HTTP assertions                               |
| `scripts/local-runtime/validation/image-check.cjs`                       | 58 / B        | Clean runtime contents, UID and script digests                 | prepare via STDIN                       | Retain build provenance and exclusion checks              |
| `scripts/local-runtime/validation/log-safety.cjs`                        | 47 / B        | Generated secrets/document-byte absence in service logs        | standalone Node command                 | Retain seven-service security check                       |
| `scripts/local-runtime/validation/migrations.cjs`                        | 69 / B        | Actual 104 Prisma deployment/status/drift and provisioning     | prepare / standalone                    | Retain supported migration procedure                      |
| `scripts/local-runtime/validation/pending-recovery.cjs`                  | 197 / B       | Real pending/upload/timeout and explicit evidence probes       | processing via readiness exec           | Retain actual Worker recovery assertions                  |
| `scripts/local-runtime/validation/persistence.cjs`                       | 80 / B        | Exact-version snapshot and repeated startup/restart            | hardening                               | Simplified: no implicit container replacement             |
| `scripts/local-runtime/validation/prepare.cjs`                           | 116 / B       | Image/startup/fixture preparation with explicit checkpoints    | reliability / standalone                | Retain reusable ordered setup                             |
| `scripts/local-runtime/validation/processing.cjs`                        | 125 / B       | Queue-loss/interruption/duplicate/timeout scenarios            | reliability / standalone                | Retain five required processing cases                     |
| `scripts/local-runtime/validation/queue-only.cjs`                        | 94 / B        | Queue control without admin DB credentials                     | dependency-outages via API exec         | Retain credential separation in faults                    |
| `scripts/local-runtime/validation/regression-worker.cjs`                 | 61 / B        | Run exact CI shards and helper checks, capture timings         | regression runner                       | Retain unchanged workload orchestration                   |
| `scripts/local-runtime/validation/regression.cjs`                        | 180 / B       | One reusable isolated runner, environment and evidence         | standalone Node command                 | Retain full suite reproduction, reuse existing image      |
| `scripts/local-runtime/validation/reliability.cjs`                       | 36 / B        | Require full regression then run acceptance stages             | standalone Node command                 | Retain ordered end-to-end entry point                     |
| `scripts/local-runtime/validation/scan-event.cjs`                        | 25 / B        | Explicit test-only GuardDuty result envelope                   | http-baseline / scan-recovery           | Consolidated duplicated fixture; retain, no scan claim    |
| `scripts/local-runtime/validation/scan-recovery.cjs`                     | 117 / B       | Queued/in-flight/mismatch/duplicate and access probes          | processing via readiness exec           | Retain delivery state and idempotency checks              |
| `scripts/local-runtime/validation/seed.cjs`                              | 131 / B       | Guard-respecting synthetic tenant/application creation         | prepare via migration exec              | Retain genuine domain fixture                             |
| `scripts/local-runtime/validation/setup.cjs`                             | 183 / B       | Fresh labelled volumes, donor refusal/adoption                 | standalone Node command                 | Retain occupied-volume integration fixture                |
| `scripts/local-runtime/validation/startup-interrupt.cjs`                 | 35 / B        | Test-only real Compose interception/owner termination          | startup --require preload               | Retain deterministic interruption; excluded from runtime  |
| `scripts/local-runtime/validation/startup.cjs`                           | 175 / B       | Actual competing CLI/failure/interruption/recovery             | prepare / standalone                    | Retain real startup-lock integration                      |
| `scripts/local-runtime/validation/storage-snapshot.cjs`                  | 99 / B        | All canonical/historical version bytes/metadata/tags           | persistence / backup-restore            | Retain exact-version evidence                             |
| `scripts/local-runtime/validation/verify-regression.cjs`                 | 43 / B        | Strict disjoint discovery and complete result validation       | regression                              | Retain existing CI helper reuse, no skip acceptance       |
| `scripts/local-runtime/volume-guard.cjs`                                 | 26 / A        | Reject foreign/live/multiple database occupants                | CLI up/recover / setup                  | Retain preflight alongside lock                           |
| `scripts/local-runtime/volume-guard.test.cjs`                            | 60 / B        | Unsafe occupants and safe adoption                             | test:local-runtime / regression-worker  | Retain database ownership coverage                        |
| `scripts/local-runtime/worker.cjs`                                       | 82 / A        | Gate/restart existing Worker, IPC poll health                  | Compose worker                          | Retain restricted supervised lifecycle                    |
| `src/application-documents/application-document-storage.service.spec.ts` | 235 / B       | Storage contracts and sanitized upstream failures              | Jest unit                               | Retain existing plus added 503 coverage                   |
| `src/application-documents/document-availability.spec.ts`                | 57 / B        | Live-evidence concurrency/budget/error tests                   | Jest unit                               | Retain detailed availability regression                   |
| `src/application-documents/worker/worker-diagnostic.spec.ts`             | 27 / B        | Sanitized categorized/rate-limited diagnostics                 | Jest unit                               | Retain log-safety regression                              |

Removed files have **zero final lines**. Prior counts are recorded where known;
removed-before-baseline overlay counts were not retained and are not invented.
Indirect CLI, Docker copy/mount and Node/Jest callers were reviewed before removal.

| Exact removed path                                   | Class / prior lines | Former responsibility / caller                 | Removal rationale                                                |
| ---------------------------------------------------- | ------------------- | ---------------------------------------------- | ---------------------------------------------------------------- |
| `scripts/local-runtime/validation/http-observe.cjs`  | C / 87              | Initial HTTP observation, manual               | Assertions now in baseline/dependency tests                      |
| `scripts/local-runtime/validation/storage-probe.cjs` | C / 28              | One-off TLS diagnosis, manual                  | Host TLS and storage snapshot reproduce useful checks            |
| `scripts/local-runtime/data-consistency-check.cjs`   | D / 77              | Fake-schema data probe, manual                 | Real canonical inspection plus actual integration supersedes it  |
| `scripts/local-runtime/isolated-bootstrap.cjs`       | D / 2               | Forwarding wrapper, CLI documentation          | Direct actual Prisma validation entry point documented           |
| `infra/local/validation.Dockerfile`                  | D / not retained    | Debug overlay, former build option             | Full root production/migrate targets are authoritative           |
| `infra/local/validation.Dockerfile.dockerignore`     | D / not retained    | Overlay build exclusions                       | Obsolete with overlay removal; root exclusions remain            |
| `infra/local/master.toml`                            | D / 7               | Attempted mini growth configuration, Compose   | Mini already grows one; actual slot exhaustion corrected instead |
| `.local-runtime/lr20261207a1/validate-final.cjs`     | C / 85              | Hardcoded old-phase final commands, manual     | Versioned reusable drivers replace it; results retained          |
| `.local-runtime/lr20261207a1/cleanup-approved.cjs`   | C / 49              | Completed exact approved cleanup, manual       | Commands/results/hash retained, cannot be reused safely          |
| `.local-runtime/lh20261207b2/cleanup-approved.cjs`   | C / 70              | Completed exact approved cleanup, manual       | Commands/results/hash retained, cannot be reused safely          |
| `.local-runtime/la20261207c3/cleanup-approved.cjs`   | C / 61              | Completed final exact approved removal, manual | Plan/results/hash retained; zero final lines                     |
| `.local-runtime/la20261207c3/remove-approved.cjs`    | C / 18              | Completed two-container removal, manual        | Results/hash retained; no continuing caller                      |

No useful test was removed for file-count reduction. Retained standalone smoke and
failure probes have distinct lower-level/configuration coverage. The request service
is a reviewed cohesive 275-line projection; operational transfer helpers remain
focused despite approaching the 250-line review signal. No new dependency or
migration was introduced to split modules. Guide/report line counts in the private
audit are refreshed after final formatting; self-reporting counts do not affect runtime.
