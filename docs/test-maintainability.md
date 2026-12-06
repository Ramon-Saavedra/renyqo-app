# Backend test maintainability review

## Review boundary

Phase 4.5.11 Slice 1 retains the existing test organization and approved messaging
architecture. Large suites were reviewed by responsibility, setup reuse,
scenario independence, teardown and sharding, rather than a line-count threshold.
The counts below describe the reviewed Slice 1 working tree, not permanent caps.

| Suite under `test/`                   | Lines | Classification       | Reason and recommended boundary                                                                                                                                                                                                                                                        |
| ------------------------------------- | ----: | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| application-lifecycle.e2e-spec.ts     |  3582 | SPLIT RECOMMENDED    | Admission/reapplication, provider curation, rental selection, profile revalidation, listing lifecycle and queue fairness are independent command families. Split by those contracts, retaining cross-domain atomicity cases in a focused integration suite.                            |
| app.e2e-spec.ts                       |  2657 | SPLIT RECOMMENDED    | Health/auth/onboarding, profile, admission, listing images and listing ordering share a bootstrap but not one test responsibility. Keep a small application smoke suite; move domain contracts without deleting their assertions.                                                      |
| application-read-models.e2e-spec.ts   |  1983 | SPLIT RECOMMENDED    | Provider listing overview, Applicant overview grouping, workspace/history and query-budget/plan assertions have distinct contracts. Keep snapshot-consistency cases explicit and separate performance contracts from endpoint matrices.                                                |
| viewing-lifecycle.e2e-spec.ts         |  1857 | SPLIT RECOMMENDED    | Application/listing termination, interest/timeout consequences and legacy reconciliation require different prerequisites. Separate lifecycle integration from legacy compatibility and response deadlines.                                                                             |
| applicant-discovery.e2e-spec.ts       |  1706 | REFACTOR RECOMMENDED | Collection/detail privacy, filters and cursor pagination form a coherent public-read boundary. Reduce repeated seeding and response preparation first; splitting solely by size would duplicate setup and consistency expectations.                                                    |
| application-documents.e2e-spec.ts     |  1452 | SPLIT RECOMMENDED    | HTTP request/upload/cancel/replace and worker verdict/version/recovery behavior have distinct entry points and failure modes. Keep selected end-to-end upload-to-availability cases as the integration bridge.                                                                         |
| active-consideration.e2e-spec.ts      |  1310 | SPLIT RECOMMENDED    | Viewing read projections and consideration-position allocation/correction are different responsibilities. Separate projection consistency from priority/consequence ledger and concurrent allocation tests.                                                                            |
| application-viewings.e2e-spec.ts      |  1277 | JUSTIFIED            | Cohesive negotiation → appointment → attendance/interest history contract, including concurrent commands and rollback. Helpers remain local, cases reset state and the suite exposes complete cross-command invariants. Reassess when a genuinely independent command family is added. |
| application-attention.e2e-spec.ts     |  1223 | REFACTOR RECOMMENDED | Its purpose is the combined domain projection, including pagination, clock boundaries and query budgets. Preserve those integration cases; reduce duplicated TLS/auth bootstrap and repeated document/viewing preparation.                                                             |
| viewing-workflow-commands.e2e-spec.ts |  1207 | REFACTOR RECOMMENDED | Canonical targets, revisions, command receipts, retries and reconciliation share one command boundary. Reuse bounded startup/preparation infrastructure; do not hide exact commands, stale IDs or commit ordering in generic helpers.                                                  |
| applicant-listing-actions.e2e-spec.ts |  1101 | SPLIT RECOMMENDED    | Save/unsave, reporting and personalized saved-list pagination are independently authorized operations. Split those responsibilities while retaining privacy assertions on discovery projections.                                                                                       |
| session-consistency.e2e-spec.ts       |  1065 | JUSTIFIED            | One security contract spans real Passport/store, grants, in-flight saves, reset/logout and socket admission. Shared barriers are intrinsic to those races; fresh users/SIDs and explicit gate/socket/pool/schema cleanup preserve isolation.                                           |

These are recommendations for separately scoped work, not authorization for a
repository-wide restructuring during Slice 1.

## Setup, helpers and isolation

Several legacy suites independently build a Nest app, sessions, TLS certificates,
registrations and application/listing state. Reuse the existing session middleware,
canonical listing helpers, evidence fixtures and scoped runtime harnesses before
adding infrastructure. A future bootstrap extraction should own only app/pool/TLS
lifecycle and accept explicit suite configuration. It must not infer permissions,
silently disable security or become a universal domain fixture.

The command-heavy suites have many short local helpers rather than one oversized
shared fixture. Long setup sections mix infrastructure with business prerequisites;
move only the infrastructure when the lifecycle/teardown contract is identical.
Keep assertions, real authentication, requested targets and lock barriers visible
in the specifications. Named helpers should describe one business preparation,
not an opaque sequence whose behavior depends on a previous test.

Shared-database suites register/seed per case and use the established guarded
cleanup. Session consistency instead owns one isolated schema, creates fresh
principals/SIDs and explicitly releases gates, sockets and pools. Restricted
runtime suites own their schemas/logins through fixture start/stop. Isolation
does not come from file size; none should rely on a preceding test's mutation.
Do not parallelize shared-schema suites on one PostgreSQL instance.

## Slice 1 changes

The new sender, storage, concurrency and migration specs separate HTTP/projection,
SQL/RLS, commit ordering and upgrade responsibilities. Each is below 300 lines.
MessagingFixture wraps only domain access to the existing restricted HTTP/runtime
harness. Its unused `rows` helper was removed: **27 → 21 lines**. Assertions,
test registrations, timeouts, suite filenames and database teardown are unchanged.

The 46-line message fixture creates valid new evidence through the real snapshot
trigger. It is not a legacy bypass or an authorization substitute. Modified large
suites reuse it instead of copying new sender-attribution preparation into each
test. The tied-timestamp pagination scenario seeds timestamps at INSERT because
message creation metadata is now immutable; its ordering assertions remain.

## Acceptance criteria for a future split

1. Define an independent contract and its owned fixture lifecycle before moving
   cases. Avoid creating a shared fixture larger than the original setup.
2. Record pre/post Jest discovery and test counts. Preserve each parameterized
   case and security/rollback/concurrency assertion, not just suite names.
3. Keep data/config initialization and teardown local to each new suite. Release
   listeners, sockets, barriers, pools, schemas and restricted logins on failure.
4. Run both complete E2E shards and verify the actual results with
   [the existing shard helper](e2e-sharding.md). Jest shards files; renaming or
   splitting changes allocation and startup cost. Do not prescribe a manual shard
   list or run both shards against one shared PostgreSQL instance.
5. Execute affected suites with open-handle diagnostics, full regression and
   Node 22/Linux quality checks. Measure shard duration after the split without
   increasing timeouts or trading away realistic security boundaries.

The current review does not split or rename a suite, so its discovery and shard
membership remain unchanged. The accepted full Slice 1 regression remains the
baseline; the fixture-only cleanup requires affected-suite and quality validation.
