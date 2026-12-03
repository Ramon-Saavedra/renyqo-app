# Phase 4.5.10 — Slice 5 integrated validation

Integration target: main `5375418`, including dependency remediation PR #183.
Slice 5 baseline: `700a1d3` on
`feat/provider-workspace-audit-verification-documents`.
References: [Phase 4.5](https://app.notion.com/p/410db9f6b97d8166aafcdee1f0afa3d2)
and [Architecture Roadmap](https://app.notion.com/p/409db9f6b97d81e5afc6facae84b3bd4).

This report supersedes the pre-integration validation dated 2026-12-02.
All required local validation is complete on the integrated state. Native timing
failures and the final supported-runtime results are distinguished below.

## Integration and corrections

- Preserve PR #183's dependency ranges, all overrides and lockfile exactly.
  Preserve runtime `npm ci --omit=dev --omit=peer --omit=optional` and Slice 5
  provisioning assets in the migration image.
- Resolve `docs/release.md` with the corrected runtime packaging explanation and
  the separate API/worker authority and coordinated initial cutover.
- Prisma CLI prefers `MIGRATION_DATABASE_URL` and falls back to `DATABASE_URL`
  only when the migration variable is absent. API and worker runtime authority
  remains independent of this CLI configuration.
- Provisioning npm commands load local `.env`. README and database/release guides
  document migration as administrator, separate login provisioning, database
  permissions, runtime URLs and explicit E2E migration overrides.
- Remove a test-only drift-file write that failed on a clean CI checkout because
  `.tmp` did not exist. Keep the complete zero-drift assertion. All Prisma
  migration fixtures explicitly select their isolated migration URL. Slice 5
  deployment tests use an invalid runtime URL to prove migration-URL precedence.

## CI failure analysis

The failing E2E shard on the original PR failed at the auxiliary drift-file
write, not the schema comparison. The other shard passed. The security job
reported cross-spawn, engine.io, ws and socket.io-adapter from the earlier tree.
The integrated tree and actual production image are audited again below; no
threshold, exclusion, CI policy, assertion, isolation check or timeout is weakened.

The first local rerun was discarded after a runner environment-variable
substitution error selected the existing E2E database. The replacement runner
explicitly fixes all three database URLs to a task-owned PostgreSQL 16 instance
on port 5546, with the guarded database name `renyqo_e2e`. Development database
schema/data is not migrated or reset. Discarded results are not final evidence.

The complete native run then passed 117 suites and failed three tests in
application-lifecycle setup/cleanup: the existing five-second Prisma cleanup
transaction expired. The affected complete suite passed in a diagnostic run
(110 tests). Its complete PostgreSQL log contains 19 statements over one second,
with a maximum of 1,603 ms. This establishes intermittency, not a proven root
cause. The final complete rerun uses Node 22/Linux
with the identical executable-input snapshot, matching the CI runtime and retaining
all existing timeouts, assertions and isolation checks. Native failures remain
distinct from final results; no test-level retry is added.

## Validation results — 2026-12-03

| Check                                                              | Result                                                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| Clean lockfile installation                                        | Passed                                                                         |
| Complete unit regression                                           | 142 suites / 1,537 tests; no failures or skipped tests                         |
| Complete PostgreSQL/RLS/HTTP regression                            | 118 suites / 1,411 tests passed in Node 22/Linux; no failures or skipped tests |
| Exact disjoint shard discovery/execution                           | 118 suites; two disjoint 59-suite shards; complete execution verified          |
| Audit/document open-handle diagnostics                             | 32 suites / 195 tests passed; zero open handles                                |
| Shard verifier tests                                               | 19 passed                                                                      |
| Prisma generate / validate                                         | Passed                                                                         |
| Production, test and evaluation typechecks                         | Passed                                                                         |
| Lint / source and changed-document formatting / build              | Passed                                                                         |
| Full / production / exact CI lockfile audits                       | Zero vulnerabilities at every severity                                         |
| Installed dependency tree                                          | Valid; patched nested dependency chains retained                               |
| Production and migration image builds                              | Passed                                                                         |
| Image fresh deployment / repeated fallback deployment              | Passed                                                                         |
| Host dotenv API/worker provisioning, repeated                      | Passed                                                                         |
| Image API/worker provisioning, repeated                            | Passed                                                                         |
| Restricted production API health/readiness                         | Passed                                                                         |
| Dedicated worker module startup/shutdown                           | Passed; API login rejected                                                     |
| Production image tree / audit / native bcrypt / generated delegate | Passed; zero vulnerabilities; Prisma CLI absent                                |
| Final diff / migration hygiene / strict review                     | Passed; no unresolved implementation finding                                   |

## Security and migration guarantees

The [strict review](audit-verification-document-self-review.md) reconciles the
22 original findings and F1–F4. Existing restricted-login negative tests cover
NULL-safe API transitions, persisted complete version/ETag binding, private
provenance, Audit rollback, cross-schema privileges/ownership and role graphs,
worker contention/timeouts/retry and clean shutdown. Complete regressions include
verification/document lifecycle, OWNER/AGENT/Applicant and historical access,
session/membership revocation, exact-version synchronous dispatch and bounded
terminal-attempt recovery, plus Audit Slices 1–4.

The deployed chain contains 99 migrations: 95 from main and four from Slice 5.
The four Slice 5 migrations retain their boundaries: document contracts,
transactional evidence, atomic execution/RLS activation and dormant privacy
foundations. Previously merged migrations are unchanged. Fresh/populated upgrade,
repeated deployment, full catalog parity and zero Prisma drift passed in the
complete regression, including preserved document evidence and existing Audit.
No corrective migration or privileged privacy executor is added.

Largest new production services remain download (143 lines) and upload (136);
no new production file exceeds 180 lines. The largest modified production files
are listing access (189, existing), storage (160) and the document facade (148).
New specifications remain below 300 lines (largest: command guards, 292).

## Deployment requirements and limits

Follow the [ordered security cutover](audit-verification-document-adoption.md#deployment-sequence):
drain incompatible old API/document/worker processes, migrate with deployment
authority, provision separate runtime credentials, verify startup and restore
traffic. Keep migration credentials out of both runtimes. This initial boundary
does not support mixed old/new binaries or direct binary rollback.

The application/worker image excludes optional Prisma CLI tooling; generation
and migrations retain their full dependency stages. The runtime verifies the
packaged privilege SQL, generated Prisma document delegate and native bcrypt.
No frontend, Slice 6 or live AWS infrastructure change is included. Live IAM,
queue heartbeat and deployed cloud checks remain release operations. Privacy
activation, physical deletion and retention policies remain separately deferred.

The local API/watcher was stopped to release Windows bcrypt before npm ci.
Its development database has not been upgraded to Slice 5 and was left unchanged;
restart it only after the documented local migration/provisioning sequence.

## Final evidence and review

Executable-input SHA-256: 42c09d98ad61f4188e4d0339e9af077cf8d23184504374ea5ca72d14e5bfe90d.
The local evidence manifest links the frozen inputs, complete unit/E2E results,
failed native diagnostic, successful supported-runtime results, security audits,
quality checks, image tests and final documentation. The only post-quality input
change was a formatting-only line wrap in the E2E migration test; unit sources,
production code, dependencies and build inputs were unchanged. Final E2E used
the corrected frozen file.

No unresolved Slice 5 implementation or security finding remains. The native
Windows cleanup timing failures remain an environment limitation with an
unproven cause; the complete Node 22/Linux regression passed without changing
tests or their limits. Live cloud release checks and deferred privacy policy
authority remain outside this local validation.
