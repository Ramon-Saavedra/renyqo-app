# Audit verification and document adoption — Slice 5

This slice follows [Phase 4.5](https://app.notion.com/p/410db9f6b97d8166aafcdee1f0afa3d2)
and the [Architecture Roadmap](https://app.notion.com/p/409db9f6b97d81e5afc6facae84b3bd4).
It stays within the modular monolith and adds no frontend, AWS resources,
privacy executor or Slice 6 functionality.

## Authority and transaction boundaries

The API uses its existing application login. The document process requires
`DOCUMENT_WORKER_DATABASE_URL`; it never falls back to `DATABASE_URL`.
Its Nest module imports only document configuration, storage, queue, recovery,
and its dedicated database provider. It does not import the API domain module,
Prisma, sessions, provider commands, or generic SYSTEM execution.

Worker startup validates the actual login before consuming queue messages:
LOGIN/INHERIT, NOSUPERUSER, NOBYPASSRLS, no role/database creation or replication,
no alternate role graph or administrative memberships, no table/column grants,
no ownership, no schema/database CREATE, and the closed worker function grants.
Provisioning and startup share one catalog query. It checks all non-system
schemas in the database, table/column and sequence privileges, functions and
procedures, PUBLIC grants, SET ROLE membership and persistent ownership. Only
the three closed worker routine signatures are allowed, with trusted definer
owners; a shared grant role may install those contracts in multiple schemas.
Schema USAGE alone grants no data authority. Ordinary pg_catalog routines remain
available; application-schema extension routines receive no implicit exception.
Three legacy viewing invoker helpers lose PUBLIC EXECUTE and retain explicit API
and invariant-role grants.
The API production verifier checks the inverse worker boundary, forced tenant
RLS, private provenance/privacy tables, and PUBLIC EXECUTE revocation.
It also requires physical-login execution and effective inheritance of its API
and workspace grant roles, without membership ADMIN OPTION. Field and deferred
Audit guards identify the physical session through membership even when a role
edge is non-inheriting; SET ROLE cannot remove that provenance obligation.

The worker can inspect a known storage key or at most 25 overdue PROCESSING or unbound terminal
attempts ordered by recoverAfter and ID. Supported terminal reasons are
STORAGE_FAILED, REQUIREMENT_CANCELLED, SUPERSEDED and APPLICATION_UNAVAILABLE;
discovery stops at the original attempt expiry. It can finalize only a canonical file
resolved to its immutable listing/workspace route. It cannot select ordinary
business tables or execute API commands. The private resolver is not granted
to the API or worker login. The finalizer retains workspace, listing,
application and file locks, in that order. Storage calls occur before these
locks. Exact version/ETag, requirement/current-file identity, application,
listing/workspace availability, timeout and contradictory verdict checks are
repeated under locks. Duplicate deliveries produce no repeated availability
activity or Audit fact. An unsafe late verdict can fail previously available
evidence; it cannot erase history.

Five document/verification relations have FORCE RLS: requirements, files,
subjects, decisions and command receipts. Their policy follows the canonical
Application → Listing → workspace path. An absent, stale or foreign tenant
cannot read or mutate these rows. Worker routing uses a private SELECT-only
resolver through closed functions; ordinary tenant policies remain enforced
for the finalization transaction. API field guards reject worker processing
fields and changes to a bound version. Only its existing storage-failure and
requirement-cancellation transitions remain allowed.

## Required Audit adoption

| Domain effect                                            | Actor and evidence                                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Subject creation                                         | MEMBER; canonical subject ID; no subject label                                                             |
| Requirement request, cancellation, supersession          | MEMBER; requirement ID, before/after state and revisions                                                   |
| Verification decision/correction                         | MEMBER; immutable decision, requirement, predecessor and evidence IDs; scope revision; no free-text reason |
| Upload reservation and version attachment                | USER; file/request IDs and immutable version reference                                                     |
| Storage failure                                          | USER; failed upload transition in the existing protected transaction                                       |
| Processing availability/failure and recovered attachment | SYSTEM, closed DOCUMENT_PROCESSING purpose; canonical file state/version                                   |
| Review acknowledgement                                   | MEMBER; append only on the first actual acknowledgement                                                    |
| Content dispatch authorization                           | MEMBER or USER; exact historical AVAILABLE file and version                                                |

Private transaction-bound provenance captures allowlisted canonical changes.
It is not a second history, receipt, authorization epoch or durable source of
truth. Human adapters join the existing protected transaction after domain
replay. Source actor IDs must match their canonical verification records.
A worker-only command opens its own closed SYSTEM context. The same transaction
commits state, existing activities/receipts and required Audit. Persistence
failure rolls everything back. A deferred guard rejects unconsumed provenance
for actual API and worker logins, including accidental omission of the adapter.
Privileged migration/test seeding does not manufacture historical Audit.

Payloads exclude document bytes, checksums, storage keys/buckets, filenames,
subject labels, verification reasons, session IDs, tokens and credentials.
Actor presentation remains in the existing private identity store. The internal
OWNER Audit reader also excludes document references for provider-hidden
Applications. Existing domain histories, command receipts and replay behavior
remain authoritative.

## Exact-version download handoff

The domain first authorizes metadata and acquires the exact S3 version as a
stream. Storage verifies metadata, scan tag and GET response version, ETag,
length and content type. It then reauthorizes the session/membership, capability,
listing scope, visibility and exact AVAILABLE file under the existing protected
transaction and commits required download authorization evidence before returning
the stream to HTTP. Any failure destroys that stream. Audit records authorization
to dispatch, not successful delivery of every byte. Revocation committed before
the final authority locks prevents dispatch; a handoff holding those locks can
commit before revocation. Bytes already handed to a client cannot be revoked.
The HTTP controllers provide a synchronous transport callback. The service
invokes it in the continuation after committed authorization, before resolving
its Promise; no asynchronous controller/interceptor preparation follows that
grant. Async or Promise-returning handoffs are rejected. A revocation committing
after that grant does not cancel the in-flight authorized response, even if its
first byte has not yet been enqueued. New requests reauthorize and fail closed.
This is the existing synchronous-handoff ordering contract, not midstream
revocation; broader interruption of live streams belongs to 4.5.13.
Cancelled/superseded requirements retain historical AVAILABLE file access under
current OWNER, authorized AGENT and owning Applicant authority.

## Bounded unattached-object recovery

Upload reserves a durable attempt and opaque unique key before PUT. A successful
PUT followed by revoked/failed version attachment leaves that attempt PROCESSING.
Recovery also handles an ambiguous PUT failure by binding metadata to the failed attempt without resurrecting it; a new upload remains possible. These failed attempts leave the recovery batch once bound or expired. Recovery performs one HEAD for that known key, validates attempt ID, checksum,
size and MIME metadata, and pins its immutable version/ETag before checking its
scan evidence. It does not list a bucket or select arbitrary object keys.
Expiry is handled without storage access, including permanently missing objects.
A PUT completed after requirement cancellation returns a conflict to the uploader.
Within the original recovery window the worker can bind the version to that failed
attempt without changing its state, request pointer, decisions or submission activity.
No scan is required to retain metadata for an already failed attempt. Missing or
invalid terminal metadata backs off rather than monopolizing the batch. After expiry,
terminal attempts are excluded and cannot be rebound through the command. The known
storage key and failed attempt remain for separately authorized retention handling;
there is no claim of object reclamation or eventual successful submission.
Recovery errors use a closed worker RETRY command to advance recoverAfter by 60 seconds under the same root locks, so failed storage calls do not starve later overdue attempts. Retry scheduling is technical metadata and does not invent a business Audit event. This slice does not
activate physical object deletion or retention enforcement.

## Dormant privacy foundations

Three private append-only tables reserve pseudonymization, legal-hold and
field-group retention directives. Policy and authority references are mandatory.
They have FORCE RLS, no runtime policies/grants, and no executor or projection
override. Existing Audit identities/events remain immutable. No login in the
application or worker role graph can administer these tables. Future activation
requires separately approved authority, policies, precedence, release and
execution contracts; these records have no current privacy effect.

## Consolidated migrations

Only the four unmerged Slice 5 migrations are changed:

1. `20261201100000_audit_document_contracts`: closed catalog, payloads and private provenance.
2. `20261201100500_audit_document_evidence`: evidence append, human/download adapters and safe internal query.
3. `20261201101000_audit_verification_document_execution`: worker grant role, commands, API field fence and forced document/verification RLS, activated atomically.
4. `20261201103000_audit_privacy_foundations`: dormant private directive storage.

Execution and tenant policies form one authority boundary and are consolidated
inside one BEGIN/COMMIT. This removes an intermediate deployment state without
combining unrelated Audit contracts or dormant privacy policy records.

Previously merged migrations remain unchanged. No historical business events
are backfilled and no corrective migration for an object introduced in this
unmerged slice is retained.

## Worker execution budgets

Pool acquisition/connection is limited to 3 seconds, matching the existing SDK
connection budget. Lock waits use 1.5 seconds, the same tier as protected API
transactions. A runtime command touches one canonical file (or reads a batch of
25), so 10 seconds bounds the complete server statement/implicit transaction;
migration work never uses this credential. A 12-second client query deadline
covers a missing server response and discards the failed pooled connection.
An idle explicit transaction is limited to 10 seconds as defense in depth;
production commands each use a single autocommit statement on PostgreSQL 16.

These short database budgets leave substantial room within the existing
180-second SQS visibility window for storage checks. There is no immediate
blind retry: a failed command is not acknowledged, and recovery uses durable
60-second scheduling plus its existing minute loop. Duplicate delivery remains
idempotent. SIGTERM stops receives; bounded in-flight queries drain before pool
shutdown. Queue visibility expiry is still an at-least-once delivery boundary,
not a promise that every external network operation finishes before it expires.

## Deployment sequence

1. Quiesce document/verification HTTP mutations and downloads, and drain old
   document workers before credential cutover. The new required-evidence guards
   require the matching API image; this is a coordinated release.
   Credential rotation does not distinguish old/new API binaries using the same
   login, nor invalidate their existing sessions. Old downloads have no new
   Audit adapter. Stop/drain those processes before enforcing the new contracts.
2. Set `MIGRATION_DATABASE_URL` to the deployment credential and run
   `npx prisma migrate deploy`. Prisma CLI falls back to `DATABASE_URL` only when
   the migration variable is absent. Keep deployment credentials out of both runtimes.
3. Set `MIGRATION_DATABASE_URL` and `APPLICATION_DATABASE_URL` in the provisioning
   environment and run `npm run db:provision:api`.
4. Set a distinct `DOCUMENT_WORKER_DATABASE_URL` for the same database/schema and
   run `npm run db:provision:document-worker`. Repeated provisioning is supported;
   unsafe existing grants fail closed. A failed provision exits non-zero with a
   sanitized reason and database error code when one exists, and the rollout
   stops. The migration image includes these scripts.
5. Inject the API login as `DATABASE_URL` into the API/session processes. Inject
   only `DOCUMENT_WORKER_DATABASE_URL` into the document worker, together with its
   existing storage/queue settings and least-privilege AWS identity.
6. Launch the same production image with
   `node dist/application-documents/worker/main`. The worker verifies its login
   before polling. Retain the existing queue retry/DLQ and supervisor procedures.
7. Verify API readiness, restricted worker startup, processing evidence and queue
   heartbeat before restoring normal document traffic.

Migration-first with live old binaries, direct binary rollback, mixed-version
canary and blue/green are unsupported for this initial security cutover. Preserve
the migrated database and committed Audit when correcting a release; use a
compatible forward fix. A database restore loses later facts and is not an Audit
preserving rollback. Future releases that retain these contracts need not inherit
this initial pause. Avoiding it here would require a separately tested intermediate
expand/contract API release before activation, not an unverified deployment switch.

The optional local Compose `documents` profile uses the same worker entry point;
its database URL must resolve inside that container. Existing cloud resources are reused. The existing worker policy adds only
s3:GetObject on the document prefix for the bounded discovery HEAD; no list, write or delete permission is added. CI provisions separate
credentials, repeats worker provisioning, checks the actual login, and packages
provisioning in the migration image. The Docker API smoke uses the restricted API
credential in production mode.

See the [implementation checklist](audit-verification-document-checklist.md)
for verification completion. The final validation report records observed counts,
self-review corrections and any environment limitations.

Recovery HEAD permissions follow the [Amazon S3 authorization reference](https://docs.aws.amazon.com/service-authorization/latest/reference/list_s3.html); live AWS infrastructure was not created or exercised by this slice.
