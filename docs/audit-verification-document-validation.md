# Phase 4.5.10 — Slice 5 final corrective validation

Branch: `feat/provider-workspace-audit-verification-documents`, 2026-12-02.
The original working tree was preserved. No commit, push, PR, merge, frontend,
Slice 6, live AWS change or privileged privacy activation was performed.
Mandatory references: [Phase 4.5](https://app.notion.com/p/410db9f6b97d8166aafcdee1f0afa3d2)
and [Architecture Roadmap](https://app.notion.com/p/409db9f6b97d81e5afc6facae84b3bd4).

All authorized corrections and final validation are complete. The raw initial
failed partition remains preserved alongside the complete successful rerun.
Dependencies still block production release as described below.

## Accepted audit corrections

| Finding                               | Implemented correction                                                                                                                                                                                                                | Regression evidence                                                                                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1: SQL NULL authorization            | API field transitions require an explicitly true authorized exception; adjacent lifecycle, SYSTEM-purpose and acknowledgement guards fail closed. Principal classification follows the physical login across SET ROLE/NOINHERIT.      | Seven command-guard tests use the real API login, including NULL, malformed attachment, immutable acknowledgement, omitted Audit and provisioning refusal.       |
| F2: invalid availability              | The worker SQL command rejects incomplete, blank, null-sentinel or mismatched bindings and checks the persisted version/ETag before AVAILABLE.                                                                                        | Direct worker SQL negatives produce no success Audit or domain activity. Statement timeout rolls back an initially unbound attachment and availability together. |
| F3: incomplete privilege verification | Startup and provisioning share an explicit catalog allowlist across all non-system schemas: table/column grants, sequences, functions/procedures, PUBLIC, ownership, schema CREATE, inherited memberships, SET ROLE and ADMIN OPTION. | Ten privilege tests cover foreign schemas, sequence USAGE/SELECT/UPDATE, columns, routine execution/ownership, type ownership and unsafe API/worker role graphs. |
| F4: unbounded waits                   | Pool/connection 3s; lock 1.5s; statement and idle transaction 10s; client query 12s. Production uses one autocommit SQL statement per command.                                                                                        | Five real PostgreSQL tests cover contention, rollback, retry, pool reuse, queue non-acknowledgement and clean shutdown.                                          |

The 3s connection budget matches storage SDK acquisition; 1.5s matches protected
API lock waits. Commands touch one file or at most 25 snapshots, so 10s bounds
server execution and its implicit transaction; 12s is a client backup. These
budgets leave room in the existing 180s queue visibility window. Failed work is
not acknowledged; durable recovery defers 60s and the minute loop retries later.
No blind application retry was added. See the [adoption contract](audit-verification-document-adoption.md).

## Authority, Audit, download and recovery guarantees

API and worker use separate physical logins. The worker has three closed routine
signatures and no ordinary table DML, API authority, generic SYSTEM opener or
persistent object ownership. Its module starts without DATABASE_URL. Five
verification/document relations enforce FORCE RLS through canonical tenant
routing. Worker finalization locks workspace, listing, Application and file in
order and uses only DOCUMENT_PROCESSING SYSTEM authority.

Verification, upload, processing and review evidence commits with the existing
domain transaction. Private xid-bound provenance detects omitted adoption and
is deleted in that transaction; it is not another history or receipt. Audit
failure rolls back business state, activities and receipts. Duplicate delivery
and receipt replay do not invent facts. Sensitive content, storage keys,
filenames, reasons, credentials and session details stay out of public evidence
and failure responses/logs.

Downloads prepare an exact immutable storage version, reauthorize the current
session/member/capability/resource and version under the protected locks, and
commit required Audit before synchronously invoking the HTTP adapter. Preparation
failure, revocation before final authority, version mismatch or required-Audit
failure destroys the stream. OWNER, assigned/capable AGENT and owning Applicant
access, including historical available files, remains intact. Reassignment,
suspension, session revocation, exact-version mutation, equivalent 404 bodies,
sanitized failures and stream disposal have regressions. Committed authorization
is the grant point: later revocation does not cancel that response, including the
interval before its synchronous handoff. New requests reauthorize. Evidence does
not claim all bytes arrived; midstream revocation remains deferred to 4.5.13.

Recovery uses only a durable attempt's known key, validates metadata and pins its
version/ETag. Batches are bounded to 25 and discovery ends at the original expiry.
A PUT finishing after cancellation returns conflict; within the window, the
worker may retain its binding on the failed attempt without resurrection,
submission activity or pointer/decision changes. Invalid terminal metadata backs
off. Outside the window, no object discovery or binding occurs; the failed
attempt and known key remain for separately authorized retention work. There is
no bucket listing, physical deletion or promise of eventual successful submission.

Pseudonymization, legal hold and retention-directive tables are private,
append-only, FORCE RLS and dormant. They have no runtime grants/policies,
executor, arbitrary administration, projection override or current privacy effect.

## Database and migration hygiene

Exactly **four new migrations**, **99 total**; merged migrations are unchanged.

| Migration                                            | Responsibility                                              | Lines |
| ---------------------------------------------------- | ----------------------------------------------------------- | ----: |
| 20261201100000_audit_document_contracts              | Closed actions/payloads and transient provenance            |    96 |
| 20261201100500_audit_document_evidence               | Canonical evidence adapters and internal reader             |   122 |
| 20261201101000_audit_verification_document_execution | Worker role/commands, API field guard and forced tenant RLS |   158 |
| 20261201103000_audit_privacy_foundations             | Dormant private directive storage                           |    34 |

Execution and tenant policies activate in one transaction to avoid an intermediate
authority state. Other responsibilities remain separate. Every new migration has
one top-level BEGIN/COMMIT; no compensatory migration or historical Audit backfill
was added. Populated upgrade preserves document evidence and an existing real
ledger event. Fresh/repeated deployment, zero Prisma drift and full clean/upgrade
catalog parity are exercised by the complete E2E suite: tables, columns, enums,
constraints, indexes, triggers, RLS, functions, owners and grants.

## Final-source validation

| Check                                                                                       | Observed result                                                       |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Complete unit regression                                                                    | 142 suites / 1,537 tests passed                                       |
| PostgreSQL/RLS/HTTP partition 1                                                             | 59 suites / 688 tests passed; original six timing failures retained   |
| PostgreSQL/RLS/HTTP partition 2                                                             | 59 suites / 723 tests passed                                          |
| Audit/document diagnostics                                                                  | 32 suites / 195 tests passed; zero open handles                       |
| Prisma generate / validate                                                                  | Passed                                                                |
| Three TypeScript configurations / lint / formatting / Nest build                            | Passed                                                                |
| Git diff whitespace check / executable-input verification                                   | Passed                                                                |
| Fresh 99 deployment / populated upgrade / repeated deployment / catalog parity / zero drift | Passed; populated evidence preserved and full catalog parity verified |
| Complete E2E / exact disjoint coverage                                                      | 118 suites / 1,411 tests; zero failed, pending, missing or duplicate  |
| Slice 5 document Audit regressions                                                          | 11 suites / 61 tests passed                                           |
| Corrected migration and production Docker builds                                            | Both passed                                                           |
| Migration-image fresh / repeated deployment                                                 | Passed, 99 migrations                                                 |
| API / worker provisioning and repetition                                                    | Both passed                                                           |
| Image users                                                                                 | Both uid 1001, non-root                                               |
| Production API restricted login                                                             | Startup, liveness and readiness passed                                |
| Production worker without API credentials                                                   | Full module startup, snapshot and shutdown passed                     |
| Worker with API login                                                                       | Rejected as unsafe                                                    |
| Packaged verifier SQL                                                                       | SHA-256 identical to tested source                                    |

Discovery and result reporting prove a disjoint 59+59 partition of all 118 E2E
suites with no missing, duplicated, failed or pending tests. This includes
Audit Slices 1–4, verification/document lifecycle, real restricted API/worker
logins, RLS, revocation, concurrency, rollback, privilege catalog and guards.
Storage/queue SDK behavior uses deterministic doubles; no live S3/SQS call is
claimed by image smoke.

The original corrected-tree first partition had six failures in two pre-existing
suites: five cleanup-hook failures and one historical migration setup timeout,
all with the unchanged 5s hook budget. A secondary count mismatch followed failed
cleanup. Quality/build work overlapped part of that run. Raw failures are retained;
the entire partition was rerun with compilation and image work deferred.
All 59 suites passed, including both previously failing suites. Resource contention
is suspected; this does not establish it as the sole cause. No assertions,
timeouts, isolation checks or database-name safety checks were weakened.

## Reproducible evidence and strict self-review

The executable-input snapshot includes tracked and untracked nonignored source,
config, migrations, tests and scripts. Its SHA-256 digest is
`60b3b3e209ede25e1eaf332a9a31a814f11e61b9c5ce7a8de59f7db04c9f9949`.
The final seal verifies that digest and additionally hashes final documentation,
raw test results, logs, runner commands, statuses and image/toolchain identities.
Documentation is finalized after execution and is distinguished from executable
inputs; this does not assert that a later source tree was tested.

Local evidence lives in ignored `.tmp` files:

- `slice5-corrected-inputs.json`, `slice5-corrected-quality-status.json`, `slice5-corrected-unit.json`.
- `slice5-corrected-discovery.json`, `slice5-corrected-shard-1.json` (retained failure), `slice5-corrected-shard-1-isolated.json`, `slice5-corrected-shard-2.json`.
- `slice5-corrected-open-handles.json`, matching runner/status/log files and final coverage summary.
- Corrected Docker build/smoke logs, image identities and `slice5-corrected-manifest.json`.
- `slice5-corrected-file-sizes.json`; existing vulnerability inventory remains preserved.

The [strict review](audit-verification-document-self-review.md) reconciles all
22 previous findings against specific evidence and covers the complete diff plus
surrounding authority, transaction, transport and deployment paths. Further
corrections cover legacy PUBLIC viewing helpers, inaccessible-schema catalog
resolution, type/shared-object ownership, physical-session guard identity,
NOINHERIT/ADMIN OPTION, cancellation conflict, terminal recovery starvation,
synchronous dispatch, response sanitization and rollback of unbound attachment.

Largest new production files: download 143, upload 136, worker provision 79,
worker database 70; no new production file exceeds 180. Largest new specs:
command guards 292, security 260, transport 217, timeouts 208. Largest modified
production files: listing access 189 (previously 164), storage 160, facade 148.
Existing large specs receive small compatibility edits; new scenarios are split
into focused specifications. Existing modified specifications are 1,452 lines (documents), 808 (verification requirements) and 375 (restricted API); the existing Prisma schema is 1,690 lines, including 64 added here. Migration line counts are above.

## Deployment and outstanding release blockers

The [ordered cutover](audit-verification-document-adoption.md#deployment-sequence)
requires stopping/draining incompatible old API/download and worker processes,
then migrations, separate API/worker provisioning, matching runtime credentials,
startup checks and traffic restoration. Migration credentials stay only in the
deployment job. Initial mixed-version canary, blue/green, migration-first with
old live binaries and direct binary rollback are unsupported. Preserve committed
Audit and correct forward. Future compatible releases need not inherit this
initial pause. Development/CI provisioning uses the same dedicated authority.

Both scripts and the shared privilege SQL are packaged in the migration image;
the production image packages the compiled verifier asset. The API/worker image
also contains Prisma CLI through an optional production peer despite omit=dev;
[release.md](release.md) now says so accurately. No dependency or lockfile change
was made. Final image inspection reconfirmed Prisma CLI and all four affected
package versions. Production Node is v22.23.5; local validation Node is
v24.14.0 and PostgreSQL is 16.12. Migration image ID: `sha256:2e7b395ce1a173b4898532f9be780022321bfb4b422a133ced2ea3f8bb98c07f`;
API/worker image ID: `sha256:7fc089cf20e845d197ca8d27f06cb0f0f1fc8078fa19a8883eb87d9b2a222c28`. Both images were run, not only built.

Existing bucket/versioning/GuardDuty/SQS infrastructure is reused. The existing
worker policy adds only GetObject on its existing prefix for known-key HEAD.
Live IAM, queue heartbeat and cloud deployment remain operational release checks;
privacy policy/authority and destructive retention remain separately deferred.
The shared local database on 5434 has pre-existing Slice 4 migration-history drift
and was preserved. Corrected regression uses a task-owned disposable PostgreSQL 16
instance on 5546 with the exact safe database name renyqo_e2e.

Four production npm entries represent three advisories in the unchanged baseline:

| Package/version         | Advisory and exposure                                                                                                                                                                                                  | Separate remediation                                |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| cross-spawn 7.0.6       | [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), npm critical; Windows batch injection. Production optional Prisma peer chain; also developer tools. No Linux-image exploit path established. | At least 7.1.0; verify Windows and production tree. |
| engine.io 6.6.11        | [GHSA-v775-f652-7rv6](https://github.com/socketio/socket.io/security/advisories/GHSA-v775-f652-7rv6), high; API upgrade path may precede namespace auth; also inherits ws.                                             | Prefer 6.6.13 to address both advisories.           |
| ws 8.21.3               | [GHSA-37g9-w4hg-h9qr](https://github.com/websockets/ws/security/advisories/GHSA-37g9-w4hg-h9qr), high; API control-frame memory DoS. Packaged in worker but no websocket listener there.                               | At least 8.23.0.                                    |
| socket.io-adapter 2.5.8 | High through ws; [2.5.9 release](https://github.com/socketio/socket.io/releases/tag/socket.io-adapter@2.5.9).                                                                                                          | At least 2.5.9, verify resolved ws.                 |

The working lockfile blob equals HEAD/main:
`30e9f96ce6d800bc318946d13b80344f07e96f14`.
These dependencies remain a **production release blocker** until the separately
requested security work remediates and verifies them. No audit-fix command ran.
All Slice 5 implementation findings are resolved and its validation is complete.
Production readiness remains NO until the separate dependency remediation and
normal deployed IAM/heartbeat checks. The task API smoke container and verified
task-owned PostgreSQL container were stopped. Disposable database contents were
retained; the shared PostgreSQL instance was untouched.

ARCHITECTURE HEALTH: GOOD

MIGRATION HYGIENE: GOOD

SECURITY: BLOCKED (unchanged dependencies; Slice 5 boundary checks passed)

READY FOR COMMIT: YES

SLICE 5 COMPLETE: YES

READY FOR PRODUCTION: NO
