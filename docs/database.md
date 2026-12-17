# Database

## Viewing migration

`20261003120000_add_application_viewings` adds proposal rounds, append-only outcome decisions, final interest responses and viewing activity types. No historical backfill is performed. Constraints enforce application/round and application/request-key uniqueness, one unresolved proposal per application, valid duration and outcome revisions. New timestamps use timestamptz(3), with IANA zones stored separately. History foreign keys use RESTRICT for physical deletion; terminal transitions never delete history. Viewing mutations share listing-before-application locks and Serializable retries with lifecycle operations. Apply the migration before running the new API. See [Application Viewings](application-viewings.md).

The API uses PostgreSQL 16 and Prisma ORM v7 with `@prisma/adapter-pg`.

## Environment variables

Copy `.env.example` to `.env`. Names and local defaults are listed there.

| Variable                       | Required            | Description                                                                                                      |
| ------------------------------ | ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                     | yes                 | `development`, `production`, or `test`                                                                           |
| `PORT`                         | yes                 | HTTP port from `1` to `65535`                                                                                    |
| `DATABASE_URL`                 | API                 | Restricted API/session PostgreSQL login; never the migration administrator                                       |
| `MIGRATION_DATABASE_URL`       | deployment          | Administrator used by Prisma CLI and provisioning; Prisma falls back to `DATABASE_URL` only when absent          |
| `APPLICATION_DATABASE_URL`     | API provisioning    | API login to create; same database/schema and credentials as API `DATABASE_URL`, distinct from the administrator |
| `DOCUMENT_WORKER_DATABASE_URL` | worker/provisioning | Dedicated document-worker login; same database/schema, separate from API and administrator; no runtime fallback  |
| `SESSION_SECRET`               | yes                 | Session signing secret, minimum 32 characters                                                                    |
| `FRONTEND_URL`                 | production          | Allowed frontend origin for CORS and CSRF Origin/Referer validation                                              |
| `AWS_REGION`                   | production/email    | AWS region used by Amazon SES                                                                                    |
| `SES_FROM_EMAIL`               | production/email    | Verified SES sender email address                                                                                |
| `CLOUDINARY_CLOUD_NAME`        | production/uploads  | Cloudinary cloud name                                                                                            |
| `CLOUDINARY_API_KEY`           | production/uploads  | Cloudinary API key                                                                                               |
| `CLOUDINARY_API_SECRET`        | production/uploads  | Cloudinary API secret                                                                                            |
| `CLOUDINARY_FOLDER`            | no                  | Root Cloudinary folder, defaults to `renyqo`                                                                     |
| `OPENAI_API_KEY`               | yes                 | OpenAI API key for listing assistance                                                                            |
| `OPENAI_LISTING_MODEL`         | yes                 | OpenAI model used for structured extraction                                                                      |
| `OPENAI_TRANSCRIPTION_MODEL`   | yes                 | OpenAI model used for audio transcription                                                                        |
| `AI_RATE_LIMIT_WINDOW_MS`      | yes                 | Per-process AI rate-limit window in milliseconds                                                                 |
| `AI_TEXT_RATE_LIMIT`           | yes                 | Provider text extractions allowed per window                                                                     |
| `AI_PDF_RATE_LIMIT`            | yes                 | Provider PDF extractions allowed per window                                                                      |
| `AI_AUDIO_RATE_LIMIT`          | yes                 | Provider audio extractions allowed per window                                                                    |

`E2E_DATABASE_URL` and `E2E_DATABASE_ALLOW_RESET` are required for end-to-end tests. See [E2E Testing](#e2e-testing).

Production deployments should configure an approved, dated OpenAI model snapshot for `OPENAI_LISTING_MODEL` when the selected model family offers snapshots. Model changes require the same eval and review process as code changes. See [API](api.md#ai-assisted-listing-extraction).

## Local setup

Start PostgreSQL:

```bash
docker compose up -d
```

Compose creates the `renyqo` administrator and `renyqo_dev` database, exposed on
localhost port 5433. It does not create the API or worker login. Set
`MIGRATION_DATABASE_URL` to that administrator as shown in `.env.example` and
choose distinct passwords for the API and worker URLs. `DATABASE_URL` and
`APPLICATION_DATABASE_URL` must identify the same restricted API login.

Apply the checked-in migrations, then provision both runtime logins:

```bash
npx prisma migrate deploy
npm run db:provision:api
npm run db:provision:document-worker
```

Prisma CLI prefers `MIGRATION_DATABASE_URL`, falling back to `DATABASE_URL` only
when it is absent. Provisioning commands load `.env` and require the explicit
migration and target runtime URLs; they have no administrator fallback. The
administrator must own the migration objects and be able to create/alter roles
and grant the application/worker roles. Compose's local administrator satisfies
this requirement. Runtime logins must not receive superuser, BYPASSRLS, role or
database creation authority, or ownership of application objects. Provisioning
rejects unsafe existing authority and supports repeated execution. A failure
exits non-zero with a stable reason (`configuration`, `connection`,
`authentication`, `privilege`, or `unexpected`) and a database error code when
one is available. It does not print the connection string, password, SQL, or a
credential-bearing stack. A non-zero exit still means the runtime must not start.

Generate the Prisma client:

```bash
npx prisma generate
```

Run the API with its restricted `DATABASE_URL` and the worker only with
`DOCUMENT_WORKER_DATABASE_URL`. Keep migration credentials out of production
runtime environments. The local CLI `.env` includes them for development setup;
do not copy it wholesale into a runtime container. For the optional Compose
worker, its URL uses `db:5432` inside the container; provisioning from the host
uses `localhost:5433` for both administrator and target login.

Existing deployments must follow the coordinated
[Slice 5 security cutover](audit-verification-document-adoption.md#deployment-sequence).
Do not use `migrate dev` or `db push` to apply the checked-in migration chain.

## Migrations

The application queue migrations add and backfill a global FIFO sequence and build queue indexes. Run them during a deployment maintenance window with application writes stopped; the backfill and index creation are intentionally not online operations.

Existing applicant profiles with incomplete household counts are cleaned up: rows with both `adultsCount` and `childrenCount` get `peopleCount` recalculated; ambiguous rows are cleared. A database constraint prevents future invalid states.

`adultsCount` and `childrenCount` must be provided together or neither. When both are present, `peopleCount` is calculated as `adultsCount + childrenCount`. The database enforces this with a `CHECK` constraint, and the service validates merged state inside a Serializable transaction with retries.

## Eligibility history

`20261101180000_profile_eligibility_assessments` adds immutable profile-prequalification history. Apply this migration before deploying code that writes assessments.

- `ListingCriteriaRevision` belongs to one listing and retains only typed eligibility criteria, a per-listing revision, actor/time, source and schema version.
- `ApplicationEligibilityAssessment` belongs to one application and the exact criteria revision used. It retains a per-application revision, evaluator version, trigger, timestamp, actor, aggregate result and only the applicant facts consumed by the evaluation.
- `ApplicationEligibilityCheck` retains typed per-criterion outcomes and reason/observation codes. These records describe profile prequalification, not document verification or queue priority.

PostgreSQL rejects updates/deletes of revisions, assessments and checks. Foreign keys use RESTRICT on deletion to preserve history; physical deletion/retention requires a separate policy. Composite foreign keys require the application and criteria revision to belong to the assessment's listing. Unique revision keys and insertion guards enforce consecutive positive revision ordering under the listing lock. Assessments must reference the latest criteria revision at insertion. Only one application-time assessment is allowed per application, at assessment revision one. A deferred constraint requires all seven typed checks and an aggregate consistent with their outcomes; check constraints require codes for failed, unknown and observational checks.

Admission commits the application, initial assessment, activity and outbox atomically. Criteria edits commit the new revision and all open-application reassessments in the same Serializable transaction under the listing lock, with retries for serialization conflicts. Failed assessment persistence leaves no partial application or criteria edit. Criteria writes must use the revision workflow; unsupported direct listing updates can diverge from history and are rejected when revision persistence next checks consistency. Reassessment is synchronous, so its transaction cost grows with the open queue. Assessment summary reads use Repeatable Read and do not mutate history.

The migration performs no historical backfill and preserves existing applications. A legacy listing receives an observed `LEGACY_BASELINE` when first needed, never a backdated reconstruction. Legacy application-time eligibility remains UNKNOWN even after a current reassessment. Custom PostgreSQL triggers, the partial initial-assessment index and deferred constraints are part of the durable contract and must be retained alongside the Prisma schema.

## Verification requirement domain

`20261101204015_verification_requirement_domain` adds application-local subjects, explicit requirement lifecycle/revision/provenance, predecessor links, an application scope revision and immutable command receipts. It extends existing document requests and evidence storage. `definitionKey` retains the physical `logical_key` column.

Stop application/document writers during migration. Preflight reports exact request IDs for cross-request current-file pointers and multiple PROCESSING attempts, aborting atomically rather than repairing history. Existing requests receive an observed legacy applicant association; ambiguous old closures retain their original timestamp and become LEGACY_CLOSED_UNKNOWN. Actors, predecessor chains, past scope revisions and business verification are not inferred. Files/review facts remain unchanged; applications are never rejected or demoted.

Constraints enforce one OPEN requirement per application/subject/definition, ordered rounds and non-branching same-identity predecessor chains, same-request current-file references, immutable identity/closed history, and immutable receipts. Native creation/closure must match the locked application's scope revision; supersession requires its successor in the same scope command. Scope revisions advance consecutively and cannot commit without a corresponding requirement change. Native work requires ACTIVE and PUBLISHED/PAUSED. Legacy provenance is migration-only for new insertion. Current published evidence cannot be reassigned to a different attempt.

Apply the migration before deploying dependent writers. It replaces the former global current-key/round indexes and tightens the current-file FK. Custom partial indexes, guards and deferred constraints are part of the durable schema contract. RESTRICT references preserve history; retention/erasure remains a separate policy. Shared isolated E2E cleanup truncates the complete test graph without disabling production constraints.

## Verification decisions

`20261105140000_verification_decision_operation`, `20261105140100_verification_decisions` and `20261105140200_verification_decision_scope_zero` add immutable business decisions without changing requirement lifecycle or advancing `verificationScopeRevision`.

Outcomes are `SATISFIED`, `NOT_SATISFIED` and `WAIVED`. There is no pending decision row. `SATISFIED` and `NOT_SATISFIED` reference the current available evidence file; `NOT_SATISFIED` requires a bounded reason and `SATISFIED` cannot store one. `WAIVED` does not require evidence and is distinct from `CANCELLED`. A correction inserts another row linked by `previousDecisionId`. Updates and deletes are rejected. One root decision and one successor per decision keep the chain linear. The provider, an open requirement, a mutable application and the current scope are required at insert. Legacy rows and `reviewedAt` are not backfilled into decisions.

Decision receipts record that same current scope, including zero on a migrated application. REQUEST, CANCEL and REPLACE receipts still require a positive scope. The application aggregate is derived from open requirements, the current file and the latest decision; it is not stored. Rental selection does not read it.

## Indexes

Listing discovery sort modes are supported by these indexes:

`(status, publishedAt, id)`, `(status, coldRent, id)`, `(status, livingArea, id)` and `(status, availableFrom)`.

## Transactions and concurrency

`20261002120000_add_application_conversation` is additive: it adds `ApplicationConversation`, `ApplicationMessage`, `ConversationSide`, and the `CONVERSATION_OPENED`/`MESSAGE_SENT` activity types. It does not backfill conversations. A unique application foreign key enforces one conversation per application; a unique `(conversationId, sequence)` index enforces deterministic message order. An index on `(conversationId, senderType, readAt)` supports unread counts. Sender identity is determined by the application participants and message side, without duplicating user IDs or profile data.

Conversation/message rows cascade only on physical deletion of their parent. Terminal application transitions never delete history. Message constraints enforce a positive sequence and nonempty body; HTTP and service validation enforce the complete plain-text contract.

Conversation sends and read acknowledgements use Serializable transactions with existing serialization-conflict retries. They lock the listing before the application, matching lifecycle lock order, then recheck ownership and visibility. The application lock also serializes first sends before a conversation exists. Conversation creation, message creation and activity writes share the transaction, so failures leave no partial opening or orphan activity. Reads use Repeatable Read for consistent summary/detail state. Queries fetch bounded message pages and a filtered unread aggregate rather than loading complete histories or querying once per message. Future dashboard collection integration should use nested/batched aggregates rather than looping over per-application HTTP endpoints.

Public listing collection `total` and page are calculated in a consistent Repeatable Read transaction.

Waiting-queue promotion, apply, withdraw, reject, restore, and rent run in Serializable transactions with row locks and serialization-conflict retries where documented in [Application lifecycle](application-lifecycle.md). Concurrent promotions can never exceed five `ACTIVE` applications. Withdrawing an `ACTIVE` application keeps slot release and FIFO promotion atomic in the same Serializable transaction.

`DELETE` of a listing image removes the image record and compacts the remaining positions in one transaction, then deletes the Cloudinary asset. If the database transaction fails, the Cloudinary asset is kept untouched; if the Cloudinary deletion fails afterwards, the failure is logged and the image stays removed.

## E2E Testing

Viewing integrity is enforced by status/timestamp checks, unique revision indexes, append-only decision triggers and deferred effective-outcome/interest constraint triggers. See [Application viewings](application-viewings.md) for the transition matrix and direct PostgreSQL tests. Viewing test teardown truncates its three related tables together in the guarded dedicated database.

Conversation E2E tests use HTTPS and secure session cookies. OpenSSL must be available on PATH on Linux/macOS or through Git for Windows at `%ProgramFiles%/Git/usr/bin/openssl.exe`. The suite generates a one-day localhost certificate and private key in a temporary directory, trusts that certificate explicitly in its test clients, and removes the files on teardown. It does not disable TLS certificate verification or store private keys in the repository.

End-to-end tests require a dedicated temporary PostgreSQL database and fail closed unless both variables are set:

```bash
E2E_DATABASE_URL=postgresql://<test-user>:<test-password>@localhost:<port>/<project>_e2e
E2E_DATABASE_ALLOW_RESET=true
```

The suite clears this dedicated database between tests. The database name must be exactly `renyqo_e2e`. The suite rejects every other name, including `renyqo_dev`, `staging_e2e` and `production_e2e`, before connecting or cleaning. It also rejects an E2E URL that uses the same server endpoint as a configured development, migration, application or worker URL. Never point these variables at a development or production database.

`npx prisma migrate deploy` is not an E2E command. Prisma selects `MIGRATION_DATABASE_URL` when it is present and otherwise `DATABASE_URL`. In `.env.example`, that administrator URL identifies the development database on port 5433. CI has no migration URL, so Prisma uses its fresh `DATABASE_URL`.

For the persistent local E2E database, start the existing Compose service and use the dedicated commands. `docker-compose.e2e.yml` publishes PostgreSQL on `127.0.0.1:5434` only, matching the `localhost` URL contract and keeping the service off wildcard host bindings.

```bash
docker compose -f docker-compose.e2e.yml up -d
npm run db:e2e:bind # initial verification while reserved servers are reachable
npm run db:e2e:status
npm run db:e2e:deploy
```

`db:e2e:status` is read-only. `db:e2e:deploy` pins both Prisma URLs to `E2E_DATABASE_URL` and applies migrations only when the recorded history is a clean prefix of `prisma/migrations`: no checksum mismatch, failed or rolled-back record, duplicate name, or migration that is absent from the repository. Pending migrations are allowed. Divergent history exits non-zero and does not change the schema. Deploy also requires `E2E_DATABASE_ALLOW_RESET=true`. Do not repair `_prisma_migrations` by hand, edit an applied migration, or run `prisma migrate reset` to hide that divergence. Replacing the persistent database requires a separate backup and explicit authorization. The Compose volume stays in place.

E2E fixtures create restricted test logins themselves; their reset credential must never be used by a deployed API or worker.

The E2E administrator must be able to read `pg_control_system()`. Before fixtures or migration deployment, a read-only identity check compares PostgreSQL cluster identifiers with the original development/migration URLs, so DNS aliases and forwarded ports cannot disguise the same server. Jest retains those original URLs for isolation checks and pins both `DATABASE_URL` and `MIGRATION_DATABASE_URL` to E2E before application imports or fixture migration commands. Cleanup checks the actual Prisma transaction's database and cluster before truncating tables or terminating peers. CI's dedicated superuser database remains supported. Routing overrides such as `?host=...` and `?port=...`, malformed paths and non-public migration schemas are rejected. An explicitly empty process variable never falls back to `.env`.

### Development availability and bound isolation

`db:e2e:bind` performs successful read-only probes of E2E and every distinct reserved server. It refuses shared clusters and writes their verified identities, without credentials, to the ignored `.local-runtime/e2e-database-isolation.json`. This is explicit local trust configuration, not an automatically accepted connection-error cache. Keep it local; do not copy it between machines or reassign a bound E2E cluster to development. After a deliberate topology change, review both destinations and run `npm run db:e2e:bind -- --replace` with the servers reachable. The previous binding is archived rather than deleted.

| Situation                                                                         | Behavior                                                                                                                            |
| --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Reserved server reachable                                                         | Compare its live cluster identity; reject the E2E cluster or a changed bound identity.                                              |
| Reserved server offline or transport timeout                                      | Continue only when the live E2E identity matches its binding and the reserved endpoint has a previously verified disjoint identity. |
| Missing binding, unknown endpoint, malformed/stale binding or changed E2E cluster | Fail closed when separation cannot be established.                                                                                  |
| Authentication, permissions, SQL or unknown errors                                | Fail closed, even with a binding. Fix access or verify/rebind; these errors are never treated as proof of downtime.                 |
| Dedicated CI database, with no reserved non-E2E server                            | Verify the target normally; no local binding or development server is needed.                                                       |

Target metadata must always be available. Binding never authorizes a different target through an alias: the live PostgreSQL system identifier must match. Canonical endpoint checks, live proxy/alias rejection, migration checksums and the actual Prisma transaction identity guard remain in force. `status` and `bind` do not change database objects; deployment still requires the reset marker and a clean migration prefix.

### Safety regressions and disposable CI integration

Run the pure guard regressions with `node --test scripts/e2e-database.test.cjs`; the existing CI helper step includes their lint and execution. CI also runs `scripts/e2e-database.integration.test.cjs` against its already disposable PostgreSQL service **before** migration deployment, avoiding a second service. The test removes only its own temporary tables/schema and leaves the database empty for the unchanged migration and E2E gates.

Local integration requires a fresh tmpfs PostgreSQL container explicitly labeled `io.renyqo.purpose=e2e-database-safety`, plus `E2E_SAFETY_TEST_CONTAINER_ID` and `E2E_SAFETY_TEST_DATABASE_URL`. It verifies Docker ownership/mounts, obtains the expected cluster identity independently inside that container, and checks the connected target and empty database before mutation. CI supplies its trusted `${{ job.services.postgres.id }}` through both the container-ID and CI-service-ID variables; persistent Compose resources are refused. A URL, login name, or different spelling of localhost alone never proves disposability.

The Prisma child is copied from a static fixture. Variable values are passed as JSON data; no JavaScript source is generated. The child independently checks cluster identity and a per-test database capability before dropping its sentinel. Negative tests still assert that the child was not launched and the sentinel survived. Never use development, production or the persistent E2E resource as this fixture's target.
