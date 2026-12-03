# Slice 5 strict self-review

The review covers the complete tracked diff and all new source, migrations,
provisioning, configuration, tests and documentation. The main integration is
prepared locally without a commit; no remote PR action or Slice 6 work is included.

## Security and correctness findings corrected

1. The partial worker used API Prisma authority and an unscoped first file read.
   Replaced it with a dedicated verified pool and worker-exclusive SQL commands;
   the API container no longer registers the finalizer.
2. The former upload-error path wrote outside tenant/authorization/Audit scope.
   Moved it into the existing protected Applicant transaction.
3. API file DML could reach processing fields. Added an API field fence, immutable
   version binding and FORCE RLS for document/verification relations.
4. A callback-only append could be accidentally skipped. Added private xid-bound
   provenance and a deferred required-evidence guard for actual runtime logins.
5. Source verification actors could diverge from Audit attribution. Bound the
   writer to the canonical source actor and tested a real mismatched MEMBER.
6. New document events could leak hidden WAITING resource references through the
   internal OWNER reader. Added current Application visibility filtering and a
   regression test.
7. Required Audit database errors could retain SQL/session details. Reused the
   existing sanitized Audit failure/signals contract while retaining Serializable
   retry classification.
8. Unattached PUTs had no bounded attachment recovery. Added known-key metadata
   validation and immutable version pinning, with timeout handling independent
   of storage availability or revoked Applicant authority.
9. Recovery HEAD requires s3:GetObject in addition to version reads. Updated only
   the existing worker policy on its existing document prefix, with no bucket
   listing/write/delete access or new AWS resources.
10. Dedicated worker CONNECT grants caused disposable-login cleanup dependencies.
    Teardown now explicitly revokes that grant; partial startup closes its pool.
11. Worker verification needed to reject unrelated privileged function grants and
    function ownership, and require the snapshot helper. These are now checked
    by startup/provisioning and covered by restricted-login regression.
12. Private API verification now rejects column-level grants as well as table
    grants. Queue/storage resources explicitly close on module destruction.
13. Prisma/PostgreSQL foreign-key name truncation produced drift. The new private
    identity foreign key has an explicit common name; parity/drift tests pass.
14. Generic document read operations need no mutation-provenance scan. Adoption
    uses a closed mutation operation list; exact-version handoff has its own
    required download adapter.

15. UTC Timestamp columns were serialized without an offset in worker snapshots.
    A non-UTC host could expire an upload an hour early. Snapshot JSON now carries
    explicit UTC offsets, worker sessions use UTC, and timestamp parity is tested
    against the canonical Prisma record. SQL comparisons also use UTC explicitly.
16. A lost PUT response could leave a terminal failed attempt without its stored
    version. Bounded recovery now binds that version without resurrecting the
    attempt or changing the current-file pointer; a subsequent upload still works.
17. The worker migration contained an extra transaction boundary. It now has one
    BEGIN/COMMIT pair, and fresh/populated/repeated deployment is revalidated.
18. Production-mode Docker smoke needs the existing production environment
    contract. CI supplies inert Cloudinary/SES/frontend configuration and verifies
    both liveness and readiness with the restricted API credential.

19. Storage exceptions needed durable scheduling backoff without API database
    authority. The closed worker command now supports technical RETRY scheduling;
    it retains root-lock order and prevents overdue recovery starvation.
20. The Slice 1 regression exposed SQL three-valued CHECK logic in the new OR
    extensions: a missing SYSTEM purpose could yield NULL instead of false.
    All four new constraint extensions now require IS TRUE. The original raw-SQL
    foundation/security regressions and affected deployment/lifecycle tests are
    rerun, preserving the existing fail-closed contract.

21. Full worker startup still validated the legacy DATABASE_URL despite using a
    dedicated pool. Validation now requires DOCUMENT_WORKER_DATABASE_URL only;
    unit tests prove startup configuration accepts the dedicated credential alone
    and rejects API fallback. Final production smoke boots the complete worker
    Nest module without an API database credential.

22. The release guide still named the legacy worker credential and did not state
    the API compatibility boundary. It now names the dedicated credential and
    requires quiescing document/verification traffic during the coordinated
    migration, provisioning and API/worker cutover.

## Accepted critical audit — corrective review

Strict review instructions were loaded from the user's approved correction brief.
The review target is the complete working tree and surrounding authorization,
domain, SQL, transport, provisioning and deployment code, including new files.
Final complete regression and image evidence are recorded in the validation report.

| Original finding                      | Final correction and evidence                                                                                                                                                            |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — shared API/worker authority       | Dedicated pool/module and restricted-login worker/security suites; full production module smoke.                                                                                         |
| 2 — upload-error transaction          | Protected Applicant boundary; upload failure and required-Audit rollback tests.                                                                                                          |
| 3 — processing field access           | F1 uses IS NOT TRUE; command-guard suite rejects NULL/unauthorized transitions, malformed attachment and acknowledgement rewrite; terminal cancellation proves the legitimate exception. |
| 4 — omitted required evidence         | Private xid provenance/deferred guard; real API security regression.                                                                                                                     |
| 5 — canonical source actor            | Provenance suite rejects a mismatched MEMBER decision.                                                                                                                                   |
| 6 — hidden WAITING references         | Provenance suite excludes them from the OWNER reader.                                                                                                                                    |
| 7 — sensitive database errors         | Transport suite injects a SQL/session-like secret and verifies sanitized HTTP and logs. Existing Audit failure/signal unit regressions remain active.                                    |
| 8 — unattached versions               | Lifecycle/upload/terminal-recovery suites cover rollback, failed responses, cancellation, expiry and backoff.                                                                            |
| 9 — recovery HEAD IAM                 | Existing policy adds GetObject on the same prefix; SDK unit coverage. Live AWS validation remains explicitly outside local proof.                                                        |
| 10 — pool/fixture teardown            | Timeout suite drains the actual pool; dedicated-login teardown revokes CONNECT; final open-handle diagnostics.                                                                           |
| 11 — privileged routines/ownership    | Shared catalog verifier covers all application schemas, routines/procedures, sequences, persistent ownership and SET ROLE; privilege suite tests startup and provisioning rejection.     |
| 12 — column grants/client disposal    | Privilege suite tests API private-column access and foreign-schema worker columns; queue shutdown unit regression and resource diagnostics.                                              |
| 13 — FK name drift                    | Fresh/populated deployment and full catalog/Prisma parity tests.                                                                                                                         |
| 14 — read mutation scans              | Closed operation routing and provider adapter unit regressions; download has its own required evidence path.                                                                             |
| 15 — UTC snapshot dates               | Restricted worker snapshot equality regression; UTC connection and SQL comparisons retained.                                                                                             |
| 16 — lost PUT response                | Upload suite pins its failed attempt without resurrection; subsequent upload remains possible.                                                                                           |
| 17 — migration transaction boundaries | Four final migrations, one BEGIN/COMMIT each; execution and tenant authority activate atomically.                                                                                        |
| 18 — production environment smoke     | Final image uses real restricted logins and inert external settings; health/readiness and full worker module startup.                                                                    |
| 19 — recovery starvation              | Durable backoff covers storage exceptions and invalid terminal metadata; actual contention/statement/acquisition deadlines added.                                                        |
| 20 — nullable Audit CHECK extension   | All four extensions require IS TRUE; foundation/security and complete Audit regression remain active.                                                                                    |
| 21 — legacy worker URL                | Dedicated-only unit tests and full worker module without DATABASE_URL.                                                                                                                   |
| 22 — rollout contract                 | Guide requires draining incompatible binaries; Prisma optional-peer CLI packaging is now described accurately.                                                                           |

Additional findings corrected during implementation:

- F2 validates nonblank/non-null-sentinel version and ETag, then checks the
  persisted binding inside the worker command before availability. Direct worker
  SQL negatives produce neither availability evidence nor uploaded activity.
- Legacy viewing invoker helpers were still executable through PUBLIC. Their
  existing API/invariant roles now receive explicit grants; the worker does not.
- Cross-schema catalog checks must not resolve inaccessible schema names through
  regprocedure casts. The shared query uses catalog identities and builtin types,
  so inspecting an inaccessible schema neither grants USAGE nor breaks startup.
- Persistent ownership checks use pg_shdepend, covering types and shared/current
  database objects as well as ordinary tables, sequences and routines. Extension
  routines in application schemas have no blanket execution exemption.
- A terminal attempt with invalid metadata could monopolize recovery. It now
  advances recoverAfter without inventing a business event.
- A cancelled PUT attachment previously surfaced a database guard error. It now
  returns a conflict; bounded worker metadata recovery cannot revive the attempt.
- HTTP download transport is synchronously enqueued after committed Audit,
  before service completion. Async/Promise-returning callbacks are rejected;
  equivalent missing/inaccessible resource responses are normalized.
- Neighboring SYSTEM-purpose, missing lifecycle state and first-state guards now
  use explicit NULL-safe predicates. Review acknowledgement cannot be erased or
  rewritten through the API login.
- Principal classification uses physical-session membership, not effective
  inheritance. A focused NOINHERIT test supplies a temporary direct row policy
  to isolate the field guard, then proves missing required evidence is rejected
  at commit after SET ROLE. This is defense in depth; ordinary NOINHERIT access
  is already denied by tenant RLS. API startup and provisioning also reject
  non-inheriting edges and ADMIN OPTION delegation; privilege regressions cover
  both configurations. Worker and API must remain physical login contexts.
- Statement-timeout regression starts with an unbound attempt: the canceled
  command must roll back version/ETag attachment as well as availability, Audit
  and activity, before a subsequent complete command succeeds.

## Architectural review

- API, worker, domain policy, storage, Audit adapters and projections remain
  separate. The worker module has no API Prisma/domain authority dependency.
- Existing histories, verification decisions, receipts and file state remain
  authoritative. Transient provenance is cleared at commit and is not a ledger,
  receipt, authority epoch or durable source of truth.
- Required evidence commits with the mutation. Duplicate delivery/receipt replay
  does not add another canonical business fact. Audited dispatch describes
  authorization rather than claiming delivery of all bytes.
- SYSTEM authority is closed to document processing, with canonical route and
  resource derivation. No generic SYSTEM selector or tenant-switch API is added.
- Current OWNER, assigned/capable AGENT and owning Applicant checks remain in
  force. Historical available files survive requirement closure/replacement.
- Privacy directive storage is private, append-only and dormant. There is no
  runtime administration, executor, destructive retention or projection override.
- Previously merged migrations are unchanged. Four coherent Slice 5 forward
  migrations define their final objects once, without corrective migrations.

## Integrated-state review — 2026-12-03

Review target: Slice 5 against current main, including all source, migration,
privilege, configuration and test changes, plus the integration diff against
Slice 5 baseline. PR #183 dependency ranges, overrides and lockfile are preserved
exactly; production install omissions remain active. Four coherent Slice 5
migrations remain, with no change to merged migration history.

Additional corrections in this review:

- Prisma CLI used the API URL instead of the deployment administrator. It now
  prefers MIGRATION_DATABASE_URL with an absent-variable fallback to DATABASE_URL.
  Migration fixtures override the migration URL so a developer .env cannot
  redirect tests. Slice 5 deployment proves preference using an invalid API URL;
  the migration image also proves the legacy fallback on repeated deployment.
- Local provisioning commands did not load .env. Both npm commands now do so;
  repeated provisioning from an explicit dotenv file is verified with actual
  runtime credentials. Database/README/release docs describe the required order
  and authority, including host/container endpoints and E2E isolation.
- Clean CI failed while writing an optional local drift artifact. The write is
  removed and the full zero-drift assertion retained; no test requirement changes.
- Release documentation conflicted with PR #183. It now preserves corrected
  Docker packaging and separate API/worker deployment contracts.
- The local validation runner initially substituted an E2E variable incorrectly.
  That execution was stopped/discarded and restarted with explicit isolated URLs.
- One changed test needed a formatting-only correction; lint and formatting pass.

The new full/production/lockfile and production-image audits report zero
vulnerabilities. Actual image checks confirm no Prisma CLI, valid dependency
relationships, native bcrypt and generated document-delegate compatibility.
Production API readiness and complete dedicated worker startup/shutdown pass;
API credentials are rejected by the worker. No privilege, security policy,
assertion, timeout or CI gate was weakened.

The native diagnostic passed 32 suites / 195 tests with zero open handles.
The full native run had three cleanup transaction expirations in one suite; its
complete standalone diagnostic passed 110 tests. Its complete PostgreSQL log
contains 19 statements over one second (maximum 1,603 ms); this does not prove
the cause of the earlier transaction expirations. The final complete run uses
identical inputs under Node 22/Linux, without timeout, assertion or test retry
changes. Both complete Linux shards passed:
118 suites / 1,411 tests, with exact disjoint discovery and execution coverage.
No unresolved implementation finding remains. Final counts and deployment checks
are recorded in the [validation report](audit-verification-document-validation.md).
