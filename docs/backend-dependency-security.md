# Backend dependency security

This document describes the dependency constraints, runtime packaging and
validation requirements for the backend security remediation. Package versions
and integrity hashes are recorded in package-lock.json; runtime installation is
defined by the Dockerfile.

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
fast-uri, multer, body-parser, @hono/node-server, deepmerge-ts, qs, mysql2, and the
scoped @prisma/config@7.10.1 → effect 3.22.1 pin. Review each override against its
upstream dependency ranges before removing or replacing it.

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
