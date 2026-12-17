# Backend dependency security

This document describes the dependency constraints, runtime packaging and
validation requirements for the backend security remediation. Package versions
and integrity hashes are recorded in package-lock.json; runtime installation is
defined by the Dockerfile.

## Node.js and TypeScript toolchain

| Topic                | Policy                                                                                                                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js release line | 22 LTS only (no Node 23+ in CI, local-runtime, or Docker).                                                                                                                                      |
| Pinned runtime       | **22.24.0** — `.nvmrc`, `package.json` `engines.node` (`>=22.24.0 <23`), GitHub Actions `node-version`, and `Dockerfile` / migration image base digest (cross-stack rewrites use the same pin). |
| `@types/node`        | Major **22** aligned with the runtime; do not use `@types/node@26` while executing on Node 22.                                                                                                  |
| TypeScript           | `typescript@^5.7` (backend); Nest/Prisma Jest configs unchanged unless a compatibility defect is confirmed.                                                                                     |
| Upgrades             | Change pin, CI, Docker, and `.nvmrc` in one remediation; validate Prisma generate, unit/e2e samples, Docker migrate + API targets, and audit commands below.                                    |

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

Compatible transitive updates address the production advisories and terser.
The glob/minimatch update requires coordinated major versions in development
tooling. Direct NestJS, Prisma and Socket.IO dependency ranges are preserved.

## Dependency chains and overrides

- API: direct/Nest Socket.IO → engine.io and socket.io-adapter → ws.
- Development Socket.IO client → engine.io-client → ws.
- Full installation: @prisma/client's optional Prisma CLI peer → @prisma/dev → foreground-child → cross-spawn. ESLint and Jest also use cross-spawn.
- Development: Nest CLI/Jest → glob; Jest coverage → test-exclude → glob/minimatch; webpack → terser.

Three overrides address consumers whose declared ranges exclude the
patched versions:

1. engine.io-client@6.6.7 selects ws ^8.23.1 because its ~8.21.0 range retains a vulnerable version.
2. glob selects 14.0.7 for consumers of the vulnerable 10/13 branches. Glob 14 supports minimatch 11; overriding minimatch alone in older glob branches is incompatible with their matching interfaces.
3. test-exclude@7.0.2 selects minimatch ^11.0.10 for its direct matching API, independently of glob's dependency.

Node 22 satisfies the glob/minimatch engine requirements. Compatibility checks
must cover CommonJS and ESM imports, synchronous and asynchronous matching,
ignore patterns, coverage exclusion and complete test discovery. Path-scurry 3
and removal of obsolete transitive dependencies follow the glob update.

The other overrides retain the existing security and compatibility constraints:
fast-uri, multer, body-parser, deepmerge-ts, qs, and the scoped
@prisma/config@7.10.1 → effect 3.22.1 pin. The mysql2 constraint and removal of the
obsolete Hono constraint are explained below. Review each override against its
upstream dependency ranges before removing or replacing it.

## Phase 03B override review — 2026-12-17

Baseline: `da17745869e8b938334362fac4e76c90408e8076`.

### Hono: obsolete protection removed

Commit `74c4d4c` introduced `@hono/node-server: ^1.19.13` for the
[static middleware bypass](https://github.com/advisories/GHSA-92pp-h63x-v22m).
Commit `1fbe710` subsequently removed the package and its Hono dependency when
Prisma's development toolchain changed from `@prisma/dev` 0.24.3 to 0.24.14.
The current full lockfile and installed tree contain no `@hono/node-server`
consumer. Removing this unused override does not remove a package or relax a
constraint on any currently installed dependency. Reassess security constraints
if a future dependency introduces Hono again.

### mysql2: security override retained and corrected

Commit `3e90a26` introduced `mysql2: ^3.24.3`, replacing the older resolved
3.15.3 in an audited dependency correction. Its commit does not identify a
specific mysql2 advisory. Before Phase 03B, Prisma 7.10.1 declared mysql2 3.24.4,
while the root override and lockfile selected 3.24.3. That was a valid npm
override relationship, rather than a broken lockfile, but neither version fixes
the later [maintainer advisory GHSA-f763-mv98-7rv9](https://github.com/sidorares/node-mysql2/security/advisories/GHSA-f763-mv98-7rv9).

The advisory rates SQL injection as **high (CVSS 3.1 7.4)** for versions through
3.24.6 when MySQL uses `NO_BACKSLASH_ESCAPES` and values reach text-protocol
query/format/escape operations. The corrected release is 3.25.0. This advisory
was not reported by npm audit during this review; an empty scanner result alone
does not establish that the dependency is safe.

The override is therefore kept as an explicit **3.25.0** security pin, choosing
the first corrected release rather than an unrelated later minor. Prisma's own
3.24.4 declaration remains upstream metadata; npm intentionally substitutes the
root security override. This does not upgrade Prisma, its engines or its clients.
Review the pin when upstream accepts a safe version, rather than deleting it
merely because Prisma specifies a different version.

Renyqo uses PostgreSQL/adapter-pg and has no application mysql2 import. mysql2 is
part of the Prisma CLI's `devOptional` closure: development, builder and migration
installations include it. A simple `--omit=dev` selection can still include that
optional peer closure. The actual API/worker installation below excludes it.
No MySQL server or schema change is needed for this correction; Prisma's
PostgreSQL generation and application regressions remain the compatibility checks.

### Development advisory and exact lockfile changes

The full baseline audit reported one moderate advisory,
[GHSA-rfgr-cjwv-66j6 / CVE-2026-137201](https://github.com/advisories/GHSA-rfgr-cjwv-66j6),
covering three semver copies in Nest CLI/Jest/ts-jest/Babel/typescript-eslint
tooling. Crafted untrusted ranges can consume excessive CPU. The fixes stay in
the existing major versions and satisfy existing consumer ranges, so no additional
override is needed.

| Lockfile entry                                 | Before | After   | Reason                                                           |
| ---------------------------------------------- | ------ | ------- | ---------------------------------------------------------------- |
| mysql2                                         | 3.24.3 | 3.25.0  | First release correcting the maintainer's SQL injection advisory |
| lru.min                                        | 1.1.4  | 1.1.5   | Required by mysql2 3.25.0's updated minimum range                |
| sql-escaper                                    | 1.5.1  | 1.10.5  | npm resolution within mysql2's required `^1.10.0` range          |
| named-placeholders                             | 1.1.6  | Removed | mysql2 no longer declares it; no remaining lockfile consumer     |
| semver under @babel/core                       | 6.3.1  | 6.3.2   | Moderate ReDoS fix                                               |
| semver under @babel/helper-compilation-targets | 6.3.1  | 6.3.2   | Moderate ReDoS fix                                               |
| top-level semver                               | 7.8.5  | 7.8.6   | Moderate ReDoS fix for the shared development consumers          |

These are six version changes and one obsolete transitive removal, resolved by
npm. No package is added, no direct dependency range or classification changes,
and the remaining overrides stay intact. Production and full-development npm
audits must both be recorded after installation, along with the independent
mysql2 advisory review. No vulnerability allowlist or advisory suppression is
introduced.

### Code Hygiene & Dead Code Review

The unused Hono override is removed. npm removes named-placeholders after the
last dependency edge disappears; the lockfile is checked for remaining references.
The intentional security overrides, Prisma optional-peer compatibility and
existing CI gates are retained. Application modules, tests, applied migrations,
Node/TypeScript constraints and frontend remain outside this cleanup.

### Phase 03B validation and limits

The corrected tree passed npm ci, Prisma Client generation and schema validation,
all three TypeScript checks, ESLint, formatting and the production build. All
150 unit suites / 1,584 tests passed. CI helper lint passed; its node:test run
passed 41 of 42 tests, with the existing credential/privilege integration test
skipped because no database diagnostic URL was supplied. No assertion was changed.
Full, production-only and CI lockfile production audits reported zero advisories;
the full installed tree has no invalid dependency relationships.

Both unchanged Docker targets built with Node 22. Read-only, network-disabled
probes confirmed uid 1001, required runtime modules, the generated document-file
delegate and native bcrypt. The runtime excludes Prisma CLI, mysql2 and development
tools; the migration target retains Prisma 7.10.1 and corrected mysql2 3.25.0.
Escape/format checks covered both backslash modes without a database connection.
No package classification, application code, workflow or Dockerfile was changed.

Database-backed E2E/RLS tests, migration deployment and live API/worker readiness
were not executed in this phase: their database setup/fixture operations require
writes or migrations outside the approved validation scope. Their CI gates remain
unchanged and must pass before publication. Local checks used Node 24.14.0; the
Docker builds/probes used the existing Node 22 base, without version alignment.
Detailed logs, lockfile inventory and validation hashes are retained locally under
`.local-runtime/phase03b-dependencies/` (ignored, not publication material).

## Nested dependency coverage

Updating typescript-eslint does not update the separate minimatch copies used
by glob and test-exclude. Review every resolved copy in both the lockfile and
installed dependency tree. An advisory is resolved only when all affected copies
are removed or upgraded; a patched top-level copy does not establish that.

Prefer compatible upstream updates and targeted lockfile changes. Keep the
three overrides while consumers require them, and remove them when upstream
ranges accept patched versions and compatibility validation passes.

## Production packaging

The API and document worker share a runtime stage installed with:

```sh
npm ci --omit=dev --omit=peer --omit=optional
```

The root development Prisma CLI is also resolved as an optional peer of runtime
@prisma/client. npm classifies the CLI/tooling closure as devOptional, so omitting
dev and peer dependencies alone retains it. Omitting optional dependencies also
excludes that closure from the runtime installation.

Optional omission removes pg-cloudflare, which pg loads only in Cloudflare
Workers. Renyqo's Node deployment uses the net/tls path. Reassess optional
runtime requirements when changing dependencies or deployment targets.

Prisma Client and adapter-pg remain explicit runtime dependencies. The generated
client is copied from the builder stage. Builder and migration stages retain a
full npm ci installation for generation and migration; the API and worker do not
run migrations. The migration image intentionally includes development tooling.
See [Backend release](release.md) for deployment procedures.

## Security validation

For dependency updates, check both the installed tree and the lockfile:

```sh
npm ci
npm audit
npm audit --omit=dev
npm audit --package-lock-only --omit=dev --audit-level=high
npm ls --all
npm ls cross-spawn engine.io engine.io-client ws socket.io socket.io-adapter minimatch glob terser prisma @prisma/client --all
```

Require zero high or critical production vulnerabilities and no invalid
dependency relationships. Review and report development and lower-severity
advisories separately. Preserve the CI security policy and avoid forced audit
fixes, vulnerability exclusions or unrelated dependency updates.

Inspect the actual production image for installed versions, nested copies and
dependency chains. Confirm that Prisma CLI is absent, required runtime packages
remain available, and the image's dependency tree and audit meet the same policy.
A clean lockfile audit alone does not verify image contents.

## Compatibility validation

Validate dependency changes with the complete unit and PostgreSQL/RLS/HTTP
regressions, including realtime delivery/reconnection, WebSocket authorization,
authentication, sessions and document-worker behavior. Confirm that test discovery
and execution cover all expected suites, and check resource shutdown for open
handles. Do not weaken assertions, timeouts or isolation checks.

Run Prisma generation/validation, all typechecks, lint, formatting and build.
Build both Docker targets and verify fresh/repeated migration deployment,
restricted-login API health/readiness and complete worker startup. Exercise the
generated document delegate and native bcrypt hash/compare in the runtime image
to check compatibility after optional dependency omission.
