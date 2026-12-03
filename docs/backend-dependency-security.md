# Backend dependency security remediation

Branch: `fix/backend-security-advisories`. Date: 2026-12-03.
Baseline: `5ec8b981c5faaa03e785dc74b57e32d872a5bb90`, including Dependabot PR #178.
All 13 upstream dependency updates and their direct package ranges are preserved.
The previous local remediation was checkpointed before the fast-forward; its
stale lockfile was not overlaid on main. Slice 5 PR #179 remains untouched.
No business logic, database migrations, CI security policy, frontend or Slice 6 changes.
No commit, push, PR or merge operation was performed on GitHub.

## Vulnerabilities and dependency changes

| Package           | Main baseline                  | Corrected | Reason                                                                                                                                                                                               |
| ----------------- | ------------------------------ | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| cross-spawn       | 7.0.6                          | 7.1.2     | [Windows batch injection](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), critical. 7.1.2 also repairs the 7.1.0 Windows batch-path regression.                                                  |
| engine.io         | 6.6.11                         | 6.6.13    | [Upgrade-error DoS](https://github.com/socketio/socket.io/security/advisories/GHSA-v775-f652-7rv6); upstream now accepts patched ws.                                                                 |
| ws                | 8.21.3                         | 8.23.1    | [Automatic-pong memory exhaustion](https://github.com/websockets/ws/security/advisories/GHSA-37g9-w4hg-h9qr).                                                                                        |
| socket.io-adapter | 2.5.8                          | 2.5.9     | [Upstream ws update](https://github.com/socketio/socket.io/releases/tag/socket.io-adapter@2.5.9).                                                                                                    |
| terser            | 5.46.2                         | 5.51.4    | [Input source-map content exposure](https://github.com/advisories/GHSA-6jpm-p5cq-9q44), development only.                                                                                            |
| glob              | 13.0.6 / 10.5.0                | 14.0.7    | [AbortSignal traversal](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) and [ignore-pattern amplification](https://github.com/advisories/GHSA-qxr8-q827-836c), development only.                  |
| minimatch         | 10.2.5 / 10.2.6 / nested 9.0.9 | 11.0.10   | [#47 amplification](https://github.com/isaacs/minimatch/security/advisories/GHSA-g3hv-75wg-m249) and [literal escape mismatch](https://github.com/advisories/GHSA-c859-jr93-m5j4), development only. |

Compatible transitive lockfile updates resolve the four production entries and
terser. Nest, Prisma, Socket.IO and all direct dependency ranges stay at main's
versions. Socket.IO remains 4.8.4 directly and 4.8.3 under Nest; both use the same
patched Engine.IO/adapter/ws. No audit-fix command was run.

## Dependency chains and overrides

- API: direct/Nest Socket.IO → engine.io and socket.io-adapter → ws.
- Development Socket.IO client → engine.io-client 6.6.7 → ws.
- Full install: Prisma's optional CLI peer → @prisma/dev → foreground-child → cross-spawn; ESLint/Jest also use cross-spawn.
- Development: Nest CLI/Jest → glob; Jest coverage → test-exclude → glob/minimatch; webpack → terser.

Three new overrides are necessary while upstream consumers retain old ranges:

1. engine.io-client@6.6.7 selects ws ^8.23.1 instead of its vulnerable ~8.21.0.
2. glob selects 14.0.7 for all current consumers, which use vulnerable 10/13 branches.
3. test-exclude@7.0.2 selects minimatch ^11.0.10 for its direct matching API.

The dev-only glob/minimatch major change was evaluated rather than assumed safe.
Forcing minimatch 11 into glob 13 returned no files in a compatibility probe and
was rejected. Glob 14 is the upstream companion for minimatch 11 and retains the
CommonJS/ESM and sync/async entry points used here. Node 22 satisfies both engine
contracts. CommonJS matching, ignore patterns and coverage exclusion pass with
the updated combination. Complete discovery, lint, build and regressions passed.
Path-scurry 3 and the associated graph cleanup follow the glob update.

Existing overrides are unchanged: fast-uri, multer, body-parser, @hono/node-server,
deepmerge-ts, qs, mysql2, and the scoped @prisma/config@7.10.1 → effect 3.22.1 pin.
They retain the baseline security/compatibility contracts; this patch does not
remove those guards or perform unrelated package replacement. Remove new overrides
when upstream ranges accept patched versions, with the same compatibility checks.

## Dependabot #47

The API reported #47 open on main for minimatch 10.2.5, GHSA-g3hv-75wg-m249.
Main #178 updates typescript-eslint but leaves vulnerable glob/coverage copies.
This branch removes every affected minimatch 7–10 copy, including nested 9.0.9;
remaining 3.1.5, 11.0.8 and 11.0.9 copies are outside both advisory ranges.
Its lockfile and installed-tree audits no longer report either minimatch advisory.
The server alert is not manually dismissed and can remain open until Ramón merges
the remediation and GitHub reevaluates main. No PR or alert state was modified.

## Security validation

- [x] Final integrated npm ci succeeds.
- [x] npm audit: zero vulnerabilities at every severity.
- [x] npm audit --omit=dev: zero vulnerabilities.
- [x] Exact CI command: npm audit --package-lock-only --omit=dev --audit-level=high passes, zero vulnerabilities.
- [x] npm ls --all and affected-package trees: no invalid relationships.
- [x] All four original entries, #47, and additional glob/terser advisories resolved.

The earlier audit's 18 development moderate entries were propagation of glob
advisories through Nest/Jest. They are also gone in the final tree. No severity
threshold, exclusion, CI workflow or authentication/authorization check changed.

## Regression validation

| Check                                               | Final result                                                                           |
| --------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Complete unit regression                            | 141 suites / 1,525 tests passed                                                        |
| Complete PostgreSQL/RLS/HTTP                        | 107 suites / 1,350 tests passed; no failures or skipped tests                          |
| Exact discovery and execution                       | Native filesystem and Jest agree; disjoint 54+53 E2E partition, no omissions           |
| Realtime/Socket.IO                                  | 2 suites / 34 tests passed in the full regression                                      |
| Sessions and provider authority                     | 3 suites / 76 tests passed in the full regression                                      |
| Documents and verification                          | 5 suites / 77 tests passed in the full regression                                      |
| Audit/document diagnostics                          | 21 suites / 134 tests passed; zero open handles                                        |
| Realtime/session/authority diagnostics              | 5 suites / 110 tests passed; zero open handles                                         |
| Prisma generate / validate                          | Passed                                                                                 |
| Three typechecks / lint / formatting / build / diff | Passed                                                                                 |
| Migration and production image builds               | Both passed                                                                            |
| Image migration and provisioning                    | Fresh 95 migrations, repeated deploy and repeated restricted API provisioning passed   |
| Production API / main document worker               | API health/readiness and complete worker with generated document delegate query passed |
| Runtime image tree / audit                          | Valid tree; zero npm vulnerabilities; no Prisma CLI                                    |

All mandatory checks were repeated after integrating main #178 and finalizing
the runtime install flags. Earlier successful native runs and the failed initial
CLI-exclusion check are historical evidence, not substitutes for this repeat.
No source/test assertion, timeout, isolation check or CI policy was weakened.

Executable-input digest: 9445756a0e3b3456aa8de17c457f9cd168e129a5cd57a4b05094f4c1f2a66022.
Full results, runner commands, statuses and image identities are sealed in
.tmp/security-final-manifest.json. Documentation is finalized after tests and
its final bytes are included separately in that tree seal.

Local full regression: Node v24.14.0, npm 10.9.2, PostgreSQL 16.12.
Production image: Node v22.23.5, 209 installed packages, uid 1001.
Migration image ID: sha256:ad49c10948bf049e32e00c59cb41f0c3c9de4d333c96021f6e513c6473d7cbfb.
API/worker image ID: sha256:bcce6cc1b8ce2c5ae232ec384b572884a30d2ca23bfc1d2acdedfb33f98398ed.

## Production packaging

The runtime stage now uses npm ci --omit=dev --omit=peer --omit=optional. The root development
Prisma CLI is also resolved as an optional peer of runtime @prisma/client;
npm marks the CLI/tooling closure devOptional. Omit-dev/peer alone retained it;
omit-optional removes that closure. Omission also removes
pg-cloudflare, loaded by pg only in Cloudflare Workers. This deployment uses the
Node net/tls path, confirmed by both real database runtimes. Both real runtimes
were tested after omission. The generated runtime client and adapter-pg remain
explicit dependencies. Builder and migration stages still perform full npm ci,
generation and migration with the CLI. This is one install-flag change, not a
Docker architecture redesign. Final image filesystem inspection confirms CLI absence and patched dependencies;
API health/readiness and full worker initialization plus a generated document
delegate query pass. Runtime npm ls is valid and its npm audit is zero.

The migration image intentionally retains development tooling. The application
still uses the existing single-process realtime architecture and main's current
document-worker authority/configuration; Slice 5 is not imported into this branch.
No live S3, SQS or SES calls are part of the production smoke.

## Strict self-review and reproducibility

Strict instructions: the user's attached remediation brief and main-integration
instruction. Review target: complete diff, all direct/transitive changes, existing
overrides, dependency consumers, CI policy and production contents.

Findings corrected: stale nested minimatch retained by npm; a range override
that left an invalid relation; the incompatible glob13/minimatch11 combination;
and optional Prisma CLI packaging. Stale nested resolutions were invalidated and
npm itself regenerated registry metadata/integrities; versions were not relabeled.
An npm ci attempt failed EPERM because a local dev API held bcrypt.node open;
its identified watcher/API were stopped with approval before the successful install.
The local API was restored and health-checked before the final long regression.
The normal development database and test assertions were not changed.

Ignored evidence under .tmp/security-final-* includes raw audits, npm trees,
quality/E2E results, commands and the executable-input snapshot. Historical
pre-integration and rejected-candidate results are distinct from final evidence.
Final checks link exact counts, image identities and the sealed working tree.
The raw initial CLI failure remains preserved with the rejected candidates.
The append-only smoke log contains both attempts; final status JSON and image
inspection identify the successful run.
No unresolved security or regression finding remains. The migration image
intentionally retains full tooling; three temporary overrides need maintenance
until upstream consumers accept the patched graph.

## Files and remaining debt

Changed files: package.json, package-lock.json, Dockerfile, docs/release.md,
and this report. Existing eight overrides are unchanged; three new overrides
are justified above. No new application production files or abstractions.
Normal development data and PR #179 are untouched; the local API was restored
and its final health check returned 200. Both verified task PostgreSQL
containers were stopped; their data was retained.
All npm advisories, including development/moderate entries, are resolved in this
branch. Dependabot may remain open on main until manual merge/re-evaluation.
No commit, push or GitHub PR/merge operation was performed.

PRODUCTION HIGH VULNERABILITIES: 0

PRODUCTION CRITICAL VULNERABILITIES: 0

SECURITY REMEDIATION COMPLETE: YES

READY FOR COMMIT: YES
