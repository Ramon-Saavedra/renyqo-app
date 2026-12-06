# E2E CI sharding

The E2E workflow runs two Jest file-level shards. Each matrix job has its own
runner and PostgreSQL service, with a disposable database named `renyqo_e2e`.
Database setup, migrations, restricted-role provisioning and teardown remain
unchanged. Each shard runs one suite at a time (`maxWorkers: 1`). Concurrency
tests retain their existing internal transaction coordination.

Do not pass `--runInBand`. That flag executes every suite in the parent process
and disables Jest's worker memory limit. Measured on Node 22, one shard retains
about 43 MB of heap per suite after garbage collection: about 70 MB for suites
that boot the application and only a few MB for migration suites. The retained
heap reaches about 2.7 GB. On the CI memory class, Node 22's default V8 heap is
about 2 GB, so that process aborts before writing results. Jest recycles the
one worker after a suite once its retained heap exceeds 1536 MB. Every suite
still runs.

Do not run the two shards concurrently against one local PostgreSQL database.
Shared cleanup can terminate peer connections, and PostgreSQL roles are
cluster-wide, so separate schemas are not sufficient isolation.

Before execution, `scripts/e2e-shards.cjs discover` compares full Jest discovery
with both shard lists. It rejects empty, incomplete or overlapping partitions.
The execution commands are:

```sh
npm run test:e2e -- --shard=1/2 --passWithNoTests=false --json --outputFile="$RUNNER_TEMP/e2e-results.json"
npm run test:e2e -- --shard=2/2 --passWithNoTests=false --json --outputFile="$RUNNER_TEMP/e2e-results.json"
```

After execution, the helper checks the actual result files against discovery and
rejects missing, duplicate, skipped, TODO or unsuccessful tests/suites. If Jest
dies before writing the JSON file, the helper reports incomplete execution and
exits non-zero. That does not hide the test step's original failure, and it
does not turn the shard into a pass. Temporary
JSON stays on the runner; no result artifacts are uploaded. The console and job
summary show suite/test counts, Jest elapsed time and the five slowest suites.
GitHub's job/step durations include setup and provide the overall timing comparison.

Matrix fail-fast is disabled so one failed shard does not cancel its peer. The
final `e2e-tests` required check succeeds only when the entire matrix succeeds;
failed, cancelled or skipped matrix execution cannot pass that gate. The rollout
retains the 25-minute job timeout.

Helper regression checks: `node --test scripts/e2e-shards.test.cjs`.
