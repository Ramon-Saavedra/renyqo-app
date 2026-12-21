# Cross-Stack validation infrastructure

This permanent harness is owned by `renyqo-app`. It includes the original Phase 1
smoke, Phase 2 rental lifecycle, Phase 3A application/viewing cohorts and Phase 3B
Provider messaging/realtime acceptance described below. Historical phase sections
describe their original scope; they do not imply that later coverage is absent.
Current acceptance requires the complete suite on the recorded source pair.

## Architecture and source identity

A dedicated Linux runner on Node.js 22.24.0 (Bookworm) installs Playwright 1.65.2
Chromium at image build time. It uses a private HTTPS gateway at
`cross-stack.test:3443` (Next.js) and `cross-stack.test:3444` (NestJS). Both browser
and Next proxy resolve the same API URL through Docker DNS. Sharing the hostname
retains host-only session cookies across ports; distinct origins still exercise
CORS and CSRF. The gateway replaces forwarded headers and supports Socket.IO
WebSocket upgrades. No validation service publishes a host port.

The coordinator archives explicit immutable backend/frontend Git commits. It never
builds the frontend maintenance working tree, switches its branch or copies root
`.env` files. The frontend uses a validation-specific Dockerfile with public
configuration fixed at build time. The backend uses its source Dockerfile with
only the Node base reference pinned in the generated snapshot. There is no
frontend product change or separate frontend implementation branch.

Application commits, copied infrastructure/suite hashes, controller hash, image
IDs/digests, timings and execution status identify the tested source pair. Before
this infrastructure is committed, its copied content hashes identify the
uncommitted implementation separately from the immutable application revisions.

PostgreSQL, SeaweedFS, Moto, storage configuration, official role provisioning,
production role assertions and the existing Worker supervisor/readiness client
are reused. The Cross-Stack dependency supervisor reuses provisioning and role
assertions without receiving administrator credentials. Migration and fixture
credentials exist only in the stopped one-shot jobs. No new runtime grants or
business APIs are introduced.

## Windows and Linux execution

Prerequisites: Git with archive support, `tar`, Node.js 22.24.0 (see `.nvmrc`), Docker Desktop Linux
containers on Windows (or Docker Engine on Linux), and Docker Compose supporting
`!reset`, `!override` and `up --wait`. Root repository dependencies must already be
installed for the coordinator's existing dotenv helper. First builds require
registry/npm/Debian package access; running services have internal-only networks.
Runner, Node, database, storage and Moto bases are pinned by digest; Playwright
uses an exact package version and integrity lockfile. Bookworm `libnss3-tools`
and `libnss3` are pinned together to `2:3.87.1-1+deb12u4`, the verified Debian
security candidate. The build rejects a newer candidate instead of silently
retaining an outdated pin; update both after reviewing Debian security updates.
See [Debian packages](https://packages.debian.org/bookworm/libnss3-tools) and the
[security tracker](https://security-tracker.debian.org/tracker/source-package/nss).

From the backend repository, use the same command in PowerShell or a Linux shell:

```text
node scripts/cross-stack/run.cjs run --id UNIQUE-ID --backend-sha BACKEND-40-HEX --frontend-sha FRONTEND-40-HEX --frontend-repo ../renyqo
```

Use a fresh lowercase alphanumeric/hyphen ID. Existing run directories or
colliding Docker ownership are refused. Builds reuse Docker dependency layers;
application source and runtime data are never adopted from historical runs.

The coordinator validates the rendered Compose configuration, generates fresh
keys/certificates, deploys and compares actual migration names/checksums with
version-controlled SQL, verifies zero drift, provisions official roles, creates
one synthetic Applicant account, starts dependencies and services, executes the
browser suite, then stops all task services. No migration count is hardcoded.

```text
node scripts/cross-stack/run.cjs resume --id EXISTING-ID
node scripts/cross-stack/run.cjs stop --id EXISTING-ID
node scripts/cross-stack/lifecycle-probe.cjs EXISTING-ID
npm run test:cross-stack-infrastructure
```

`resume` is a warm restart of the exact retained images/configuration, not an
upgrade mechanism. Fixtures verify their existing account before reuse. Compose
uses `--no-recreate`; changing source/configuration requires a new run ID rather
than silently replacing a container. The lifecycle probe injects a startup
failure after services are ready, verifies shutdown, then requests cancellation while
the complete stack is running. Portable stdin cancellation uses the same handler as
SIGINT/SIGTERM. An uncatchable host/process kill cannot promise automatic cleanup;
inspect ownership and run `stop` explicitly before any cleanup plan.

## Acceptance and evidence

**Historical Task 06** delivered Cross-Stack infrastructure, rental lifecycle
scenarios, Phase 3A cohorts and provider messaging coverage in code and
documentation. **Phase 07** is the separate, currently pending operator
acceptance gate: a full Cross-Stack run (`--suite phase3b`, thirty browser
scenarios) must pass on the pinned backend/frontend SHAs before the phase is
closed. Passing Phase 1 smoke or partial suites does not substitute for that
end-to-end acceptance.

Each browser cohort uses its own small internal CONNECT proxy and therefore a
genuine Docker source address at the HTTPS gateway. TLS, cookies and request
headers pass unchanged. The gateway derives forwarded addresses from the actual
connection, never from a cohort routing header. Proxies only permit the private
gateway's two HTTPS ports; they have no credentials, published ports, database
clients, business services or outbox dispatchers. Their count follows the suite:
14 for `phase3a-focused`, 30 cohort clients plus one negative-test control client
for `phase3b`. The infrastructure scenario exhausts the real 30-login IP budget,
checks 429/Retry-After, then proves a different real client IP is unaffected.

Exactly one production API owns REST, sessions, WebSockets and outbox delivery.
Additional full API replicas would compete for outbox rows while their socket
registries remain process-local, losing delivery to clients on the main API.
Rate limits stay unchanged and remain shared within each cohort. Every actor
logs in through the real UI; no stored authenticated session cache is needed.
Independent runner containers would also isolate addresses but require repeated
browser startup and report merging. Per-cohort CONNECT clients retain one runner
and the existing acceptance manifest without introducing shared realtime state.

`phase3a-realtime-repro` selects only the existing `withdraw-active` scenario for
diagnosis. Its one-scenario result cannot substitute for either acceptance suite.
Before discovery, the runner verifies every suite file (including support,
scenarios, package locks and preflight), the exact file set, suite selection,
effective base Playwright settings, Node 22.24.0 and installed Chromium. Working
tree source changes require the restricted explicit backend overlay; omitted,
modified, additional or deleted inputs fail closed. Manifests distinguish baseline
SHAs, product overlays and independently fingerprinted harness/configuration.

The Phase 1 smoke performs real browser login, protected Applicant route access,
Secure/HttpOnly/SameSite=Lax cookie checks, authenticated API access, missing-token
and foreign-Origin rejection, authorized logout, and a real authenticated
WebSocket namespace handshake. Node and Chromium trust the run CA; a separate
untrusted-CA probe must fail with a certificate verification error. Worker health
requires its actual SQS poll over the configured TLS/DNS route.

Discovery and execution have different report files. The acceptance manifest
requires every discovered test to execute once and pass, with nonzero test count,
no omissions, skips, failures or flaky retries. Unit tests explicitly reject a
successful `--list` report as execution evidence. A failed test cannot be rescued
by a successful discovery command.

Generated data is ignored under `.tmp/cross-stack/<id>/`:

| Location                                           | Purpose                                                                                       |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `manifest.json`                                    | Source pair, hashes, phase durations and current status                                       |
| `evidence/`                                        | Sanitized acceptance/checkpoints, resource inventories and metrics                            |
| `private/`                                         | Credentials, encryption key, certificates, fixture account and raw logs/reports; never upload |
| `backend/`, `frontend/`, `suite/`, `verification/` | Explicit source and infrastructure snapshots                                                  |

No browser storage state, cookie values, passwords, private keys or document
contents enter exported evidence. Screenshots/traces are disabled for this
authentication-only smoke; private raw reports and coded checkpoints support
diagnosis. Existing full backend regressions are not automatically rerun.

The CI smoke is manually dispatched with an explicit readable frontend repository
and immutable SHA. It is not a required PR gate. Cross-repository checkout must
already be authorized; the workflow introduces no privileged token. CI uploads
only `evidence/` for seven days and stops task services even after failure. Hosted
runner teardown is platform-owned; the scripts themselves do not remove resources.

## Security and resource lifecycle

Every container, volume and network has exact run ownership labels. Inventories
record container IDs, volume creation identity, network IDs, mounts and consumers.
Before startup/stop/cleanup, guards reject foreign binds/volumes/networks, published
ports, non-disposable ownership and Docker sockets. The coordinator has bounded
subprocess execution and startup waits. Shutdown drains services with a bounded
Compose stop; it never runs `down`, `prune`, forced removal or automatic deletion.

Development/E2E profiles, data, certificates and keys are neither inputs nor
cleanup candidates. API and Worker use their restricted physical logins with
production security assertions enabled. Cloudinary/OpenAI configuration is
explicitly local-disabled; runtime networking prevents outbound access. Local
AWS-shaped identities are newly generated and cannot reach real AWS.

```text
node scripts/cross-stack/cleanup.cjs plan EXISTING-ID
```

Review the exact plan and obtain user approval for its SHA-256 before running:

```text
node scripts/cross-stack/cleanup.cjs execute EXISTING-ID APPROVED-PLAN-SHA256
```

Execution refuses running containers, changed identities, foreign volume/network
consumers or invalid ownership. It removes only the approved stopped containers,
networks and volumes. Images, build caches, source snapshots, private run data and
evidence remain preserved. Never infer approval from names, age or disposability.

## Scope and limitations

Moto and SeaweedFS are local AWS-compatible integrations, not complete AWS IAM or
GuardDuty validation. Phase 1 proves Worker polling readiness, not a document
upload/finalization scenario or real malware protection. No automatic CLEAN
producer is installed. Document scenarios must later supply explicitly simulated
verdicts bound to real uploaded versions and use the real Worker.

WebSocket connectivity does not establish event delivery/causality or reconnect
reconciliation coverage; those belong to later workflow scenarios. Resource samples
are observations, not peak memory or production capacity guarantees. Dependency
package retention and cross-repository CI authorization remain operational inputs.

Review implementation and acceptance evidence before committing or starting Phase 2.

## Graceful shutdown correction

The gateway handles SIGTERM and SIGINT explicitly and idempotently. It closes
listeners immediately, rejects late HTTP/upgrade requests, closes idle keep-alive
connections, and allows active HTTP responses to finish. WebSocket forwarding uses
the existing lockfile-pinned Engine.IO `ws` dependency, preserving text/binary
messages and valid close codes; shutdown initiates code 1001 close handshakes on
both sides. This avoids injecting close frames into a raw byte stream.

The application drain budget is five seconds. Remaining HTTP requests, incomplete
TLS/HTTP connections and uncooperative WebSocket peers are then explicitly closed
and counted. An eight-second hard deadline reports failure if resources remain.
Docker's existing fifteen-second stop deadline is unchanged. The gateway also uses
Compose `init: true` for signal forwarding/reaping; it does not replace explicit
application draining. Repeated signals reuse one shutdown operation.

`shutdown-latest.json` and timestamped shutdown reports distinguish:

| Classification                 | Meaning                                                                                                                        |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `graceful`                     | Exit zero; gateway additionally supplies a fresh completion acknowledgement with zero remaining connections/requests           |
| `bounded-drain`                | Exit zero after the application explicitly closed peers exceeding its connection budget; counts remain visible                 |
| `expected-signal`              | Existing Next.js SIGTERM exit 143; accepted as controlled signal termination, not a positive application drain acknowledgement |
| `forced`                       | Exit 137 or recorded OOM kill; verification fails                                                                              |
| `unexpected-failure`           | Other unapproved nonzero process exit; verification fails                                                                      |
| `still-running` / `unverified` | Running resources or missing/invalid gateway acknowledgement; verification fails                                               |
| `previously-stopped`           | No new graceful-shutdown claim; a previously started gateway still needs its recorded acknowledgement                          |

The completion acknowledgement is read only from logs since that container's
latest start. Resource identities must remain present through shutdown. A stopped
container alone no longer establishes gateway shutdown acceptance.

After a successful normal run, execute the one-time deployed connection probe:

```text
node scripts/cross-stack/run.cjs gateway-probe --id EXISTING-ID
```

It reuses the same runner/container and starts real Chromium and HTTPS clients.
The probe holds an authenticated WebSocket, idle persistent HTTPS connection and
an intentionally incomplete HTTP upload. The coordinator sends actual SIGINT to
the gateway and checks clean code 1001, idle closure, bounded partial-upload abort,
exit zero and drain telemetry. It does not submit a complete business command.
The normal run proves SIGTERM; focused Linux child-process tests prove both signals,
repeated mixed signals, successful active HTTP draining and stalled-peer bounds.
Startup failure and cancellation probes include the running gateway.

## Phase 2: rental lifecycle acceptance

Use the existing coordinator with `--suite rental`. Backend and frontend must
still be full immutable commit SHAs; uncommitted validation code is copied and
hashed separately. Never archive the frontend working tree.

```text
node scripts/cross-stack/run.cjs run --id UNIQUE-ID --suite rental --backend-sha BACKEND-40HEX --frontend-sha FRONTEND-40HEX --frontend-repo ../renyqo
```

The required coverage manifest contains the infrastructure browser smoke, the
seven-Applicant lifecycle, authorization, and two independent completion races
(same and different candidates). Every scenario uses a fresh workspace and
synthetic actors. Account/profile/workspace/plan provisioning establishes only
prerequisites. Listings, applications, viewing proposals, confirmations and
rental completion use the real browser interfaces. Direct authenticated API
mutations are limited to rejection/replay probes where the UI cannot perform
the forbidden action. No verification gate, ranking or Provider team delivery
is introduced.

The lifecycle includes future confirmed, pending and already-started viewings.
The last appointment is proposed through the UI at minute precision with a
20–80 second lead time and explicit short-notice confirmation. Other assertions
overlap this lead time; a bounded wall-clock condition observes the actual
start boundary. There are no clock patches, database timestamp rewrites or
arbitrary sleeps. The measured boundary wait is a checkpoint. An already-started
appointment must become OUTCOME_PENDING, while the future appointment is cancelled
and the pending proposal closes.

One Chromium process hosts independent actor contexts. Four online Applicants
include the selected candidate, other ACTIVE candidates and a WAITING candidate.
Closed contexts represent both ACTIVE and WAITING offline recipients. Passive
WebSocket frame observations correlate actual `domain-event` lifecycle event IDs
with the outbox. Online acceptance requires an HTTP refetch and updated UI without
manual refresh. Offline contexts reconnect only after independent database
observation proves their durable notifications exist.

The observer is a short-lived independent job. Its isolated database identity has
SELECT grants only, no runtime role memberships, and BYPASSRLS solely to read the
synthetic workspaces in this disposable database. No production migration or
application grants change. Preflight proves DML is denied with 42501 even in a
READ WRITE transaction, checks effective ACLs and privileged-function access,
and verifies the run/database identity. Observations use fixed parameterized
queries, REPEATABLE READ READ ONLY and a five-second statement timeout. The
browser runner receives neither database credentials nor a Docker socket.

Browser success alone is insufficient. `rental-acceptance.json` additionally
requires offline corroboration and final observer agreement for all four
business datasets. Execution manifests reject missing, extra, duplicate, skipped,
flaky or failed browser scenarios. Retries remain disabled. Raw diagnostic files
stay private; exported evidence contains synthetic IDs, statuses and causal refs.

### Explicit development iterations

```text
node scripts/cross-stack/run.cjs revise --id EXISTING-STOPPED-RENTAL-ID
```

This command requires every owned container to be stopped. It preserves prior
inputs, fixtures, containers and evidence, copies a new version of the suite and
checks, builds only the runner, and uses new versioned fixture/runner/observer
jobs. Shared application services, storage and database volumes are reused.
Each iteration provisions fresh datasets; prior failed datasets are retained.
Use this explicit development operation rather than acceptance retries.

Initial preparation and revisions share execution snapshot, Compose generation
and Linux guard helpers. Each selected suite retains its exact client services
and subnet when versioned jobs are introduced. A revision records its own suite,
checks, overlay and verification hashes plus `execution-source.json`; that
revision's source manifest is mounted read-only at `/execution-source.json` in
its runner. The original source manifest stays intact. The browser acceptance
records the source actually verified by preflight. `resume` uses the active
revision's retained image, overlay, jobs and source mount without rebuilding.

Shutdown evidence retains all historical job failures. For a rental iteration,
`currentAttemptVerified` separately requires the current jobs and application
services to pass the unchanged shutdown classifier, all owned resources to be
stopped, and every identity to remain present. Historical failures are never
relabeled graceful. Cleanup still requires a new exact hash-approved plan and
preserves all images, caches and evidence.

## Phase 3B: provider messaging and realtime

```text
node scripts/cross-stack/run.cjs run --id UNIQUE-ID --suite phase3b --backend-sha BACKEND-40HEX --frontend-sha FRONTEND-40HEX --frontend-repo ../renyqo
node scripts/cross-stack/run.cjs run --id UNIQUE-ID --suite phase3b-focused --backend-sha BACKEND-40HEX --frontend-sha FRONTEND-40HEX --frontend-repo ../renyqo
```

`phase3b` requires thirty scenarios: the original five rental scenarios, the
fourteen Phase 3A cohorts and eleven provider-messaging cohorts. `phase3b-focused`
runs only the eleven messaging scenarios for development; it cannot establish
combined Phase 3B acceptance alone. Each cohort provisions its own workspace,
listing, applicant application and open conversation. Fixtures live in
`container/fixtures/phase3b.cjs`; browser proofs in `/private/phase3b-proof.json`
are corroborated by `container/observation/phase3b.cjs`.

For authorized, uncommitted product corrections, add `--backend-overlay working-tree`.
The immutable Git archive remains the baseline. Only changed/new `src`, `prisma`
and `test` files are copied over it; deletions are recorded. The manifest lists
each overlay file and SHA-256, plus hashes of the complete backend and frontend
build contexts. No environment files, dependencies or ignored evidence are copied
from the working checkout. Acceptance must correspond to those exact inputs;
earlier results without the product correction cannot certify it.
If preserved historical networks exhaust Docker's automatic address pools, a
fresh run may explicitly select `--network-subnet 10.254.224.0/24`. Only canonical
`10.x.x.0/24` private subnets are accepted. Check existing Docker IPAM and host
routes for overlap before selection; Docker additionally rejects overlapping
network allocations. The selection is recorded in the manifest and copied Compose
fingerprint. The network remains internal, without published ports. This does not
change daemon defaults or remove historical networks; omission preserves the
existing automatic allocation behavior.

Task 06 corrects notification context validation during Applicant profile
revalidation using an additive migration. That operation intentionally spans
workspaces without installing ordinary tenant context. The trigger reuses the
existing persisted-activity delivery resolver to validate the exact recipient,
membership, workspace and listing; it does not broaden membership-directory
access or omit notifications hidden by RLS. Applied migrations remain unchanged.
Development and persistent E2E migration deployment is a separate operator action.

Negotiation fixtures use a future daytime slot so a same-day schedule form does
not cross midnight. Realtime evidence requires a current-document Socket.IO
acknowledgement for the actor's actual workspace, followed by a persisted domain
event and an authoritative HTTP refetch. Rental observation permits legitimate
Provider notifications from earlier Applicant viewing actions while retaining
exact terminal recipient assertions and canonical recipient-context checks.
The rental lifecycle also requires scoped Provider lifecycle delivery for exactly
the five initially ACTIVE applications, excludes both WAITING applications, and
correlates these terminal events with their persisted outbox transaction. The old
zero-Provider-event assertion predates Phase 3B and is replaced by this positive
delivery and negative isolation contract. The suspension cohort retains the
Agent's listing assignment, so denial cannot pass merely through non-assignment.
Live revocation is additionally covered by the existing restricted-runtime E2E
fixture; the browser cohort begins with the suspended membership.

## Phase 3A: application and viewing lifecycle

```text
node scripts/cross-stack/run.cjs run --id UNIQUE-ID --suite phase3a --backend-sha BACKEND-40HEX --frontend-sha FRONTEND-40HEX --frontend-repo ../renyqo
```

`test/cross-stack/suites.cjs` is the explicit registry for discovery, execution,
fixture cohorts, deadlines and required titles. `infrastructure` requires one
smoke, `rental` preserves the original five scenarios, and `phase3a` requires
exactly nineteen: those five plus fourteen application/viewing scenarios.
`phase3a-focused` is a development selection of the fourteen new scenarios; it
cannot establish combined Phase 3A acceptance. Unknown suite names fail closed.
Removing any required title, duplicating one or running only discovery fails
acceptance. Execution still requires a single successful result per title,
without retries, skips or flaky passes.

The seven application cohorts cover ACTIVE and WAITING withdrawal, rejection
with promotion, restoration with free/full capacity, UI profile eligibility
and reapplication, and concurrent withdrawal/rejection. Seven viewing cohorts
cover negotiation, replacement/cancellation, positive/negative interest after
completion, and each of the three no-show attributions. Applicant no-show also
exercises a valid correction and restoration of the original consideration
position. These are existing domain contracts, not scoring rules.

Each new scenario has its own synthetic workspace, listing, accounts and
application queue. `container/fixtures/phase3a.cjs` establishes the explicitly
approved historical prerequisites, including old Provider rejection and ended
appointments. Histories have valid transition payloads; workflows retain
proposal, appointment, attribution and revision constraints. Historical closed
appointments establish that restoration cannot revive obsolete commitments.
No browser-created timestamps are rewritten and no global clock is patched.
Every operation under test uses the real production UI. Read-only HTTP checks
corroborate state and check foreign-workspace, other-Applicant and WAITING
visibility. The existing Phase 2 negative mutation probes remain mandatory.

`support/realtime-evidence.cjs` passively captures schema-versioned lifecycle
and viewing events from real authenticated WebSockets. The legacy lifecycle
event collection stays compatible with Phase 2. New observers are armed before
the operation and require the relevant event before accepting an authoritative
HTTP refetch. Provider fan-out was outside this historical Phase 3A scope; it is
mandatory in the Phase 3B cohorts above.
Transport open/acknowledgement/error/close timestamps remain in private diagnostics.
Within each cohort, actor admission observes actual socket
attempts and waits for their rolling 60-second window when the 40-attempt budget
is occupied, leaving headroom below the unchanged production limit of 60.
This condition-based scheduling is recorded in `realtime-admission.jsonl`;
it does not retry acceptance operations or fabricate a connected state.

Database observation separates access verification, rental invariants,
application invariants and viewing invariants. All queries are fixed and
parameterized by the scenario listing. Historical prerequisite activities are
preserved but excluded from notification-production assertions; every runtime
activity is checked against the existing recipient policy. Assertions also
cover exact promotion effects, admission/consideration order, event/outbox
correlation, outcome revisions, correction references, unique commitments and
absence of orphaned pending proposals. Observer SELECT grants are extended only
inside this disposable database; production grants and migrations are unchanged.
The Phase 2 offline checkpoint observes its rental cohort independently; final
corroboration checks every completed domain and all required cohort names.

The coordinator delegates image construction and the gateway connection probe
to focused modules. `revise` also supports Phase 3A, retaining prior inputs,
failed jobs and evidence while provisioning new independent datasets on the
same isolated environment. A failed earlier job remains recorded as a failure
in shutdown evidence, separate from the current attempt's shutdown result.

Run the CJS checks as well as repository quality gates because the repository's
standard lint/format commands select TypeScript files:

```text
node --test scripts/cross-stack/*.test.cjs
npx eslint scripts/cross-stack test/cross-stack
npx prettier --check scripts/cross-stack test/cross-stack
npm run typecheck
npm run lint
npm run format:check
```

Signal/process gateway checks run on Linux in the isolated verification job.
After validation, preserve evidence and generate an exact `cleanup.cjs plan`.
Execute its SHA-256 through guarded cleanup only with applicable user
authorization. Phase 3A's task authorization covers exclusively its stopped,
owned temporary resources after identity, mount and consumer checks. Images,
build caches, historical artifacts and permanent development resources remain.
