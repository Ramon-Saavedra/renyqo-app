# Backend validation provenance

Capture the exact backend source before copying it into an isolated validation
workspace. The inventory includes tracked and non-ignored untracked files,
including migrations, tests, configuration and lockfiles. It excludes ignored
runtime state, generated output and private environment files. No credentials or
environment values belong in this manifest.

Use a unique run directory beneath `.tmp` and capture with:

```sh
node scripts/backend-source-provenance.cjs capture <run>/source.json
```

The command refuses to overwrite an existing manifest. Preserve the baseline,
working-tree status and original failure evidence separately. A commit SHA alone
does not identify uncommitted changes. The aggregate SHA-256 covers ordered paths,
byte lengths and SHA-256 content hashes. Hashing does not replace secret hygiene.

Copy exactly those source files into the Linux/Node 22 test workspace. Install
dependencies there using the recorded lockfile. Verify the copied bytes before
and after validation:

```sh
node scripts/backend-source-provenance.cjs verify-tree <run>/source.json <copy>
```

Do not mix additional source or temporary test instrumentation into the final
workspace. Generated Prisma/build output is separate from the source inventory.
Record tool/runtime versions and relevant non-secret settings independently.

After all checks, compare the live repository inventory and bytes:

```sh
node scripts/backend-source-provenance.cjs verify <run>/source.json
```

This detects added/removed source files as well as edited content. Any mismatch
requires assessing and rerunning affected validation. Preserve earlier evidence;
create a new run/stage instead of replacing its source manifest or test report.

Retain distinct logs and machine-readable reports for discovery, each complete
E2E shard, targeted tests, performance and open-handle diagnostics. A discovery
invocation must not write an execution report. Verify complete/disjoint execution
with the existing E2E shard helper. Do not treat `--forceExit` as leak evidence.

Use separately isolated PostgreSQL 16 resources and the existing runtime
provisioning contract. Retain stderr and stdout, exit codes, migration results,
privilege diagnostics and security audit output. Protect private artifacts and
follow [Docker resource lifecycle](docker-resource-lifecycle.md) for cleanup.
