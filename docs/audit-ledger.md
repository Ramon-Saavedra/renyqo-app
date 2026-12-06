# Audit ledger — Phase 4.5.10, Slice 1

This page records the Slice 1 storage contract. The execution foundation is in
[Slice 2](audit-context.md). Adopted operational coverage is documented in
[domain adoption](audit-domain-adoption.md),
[listing and application lifecycle](audit-listing-application-adoption.md), and
[verification and documents](audit-verification-document-adoption.md).

Slice 1 does not activate onboarding, ownership transfer, membership removal, or
a query endpoint, and it does not backfill history. Those workflows remain
inactive. The ledger is no longer an unadopted foundation: the adopted business
and security mutations append their required evidence in the same transaction.

## Storage contract

`AuditEvent` records tenant, actor references, action/schema version, resource,
optional future listing/revision/evidence references, business/recording times,
source, correlation/causation and command scope/effect identity. Actor references
are evidence, never authority. There is no new security epoch, global command-ID
uniqueness or global commit-order promise. Actor UUIDs are validated at insertion
without cascading identity FKs. Names and other identity presentation are not
copied. Pseudonymization, legal-hold and retention records exist as dormant
private tables; no executor is activated.

`audit.ledger.activated` V1 remains the reserved activation action. Its resource
is the workspace, source is INTERNAL, changes is empty and metadata is exactly
`{activationVersion:1}`. This storage slice does not emit it automatically.
Later slices register the adopted action contracts through forward database
checks and matching typed catalogs. Routing/revision/source-evidence fields and
INTEGRATION stay reserved where an action contract rejects them. New actions
require explicit forward database validation and matching typed contracts, not
arbitrary JSON.

## Payload and persistence boundary

The private `AuditWriter` requires the caller's transaction and validates exact
keys/types. It has no root Prisma dependency or transaction creation. Database
constraints independently reject unknown/sensitive payload keys and non-matching
action versions. JSON payloads have an 8 KiB ceiling; invalid evidence is rejected,
never silently truncated. There is no blacklist-only generic entity serializer.

There is no Nest audit module, and AppModule does not register one. Adopted
domain code calls the audit helpers directly inside its existing transaction.
Ordinary message acknowledgement and personal read-cursor progression stay in
the messaging domain. They do not append an Audit event and never place message
bodies in an Audit payload. Administrative authority changes keep their own
contracts.
The invoker-only `append_audit_event` primitive belongs to the existing
non-login, NOBYPASSRLS invariant role. Application runtime cannot execute it or
access the table directly. Passing actor IDs or installing tenant context alone
does not authorize an action.

## Database security and rollout

Three additive migrations separate storage, protections/RLS, and private append.
The existing workspace owner owns the table; ENABLE/FORCE RLS and restrictive
tenant policies reuse `current_workspace_id()` and its xid stamp. The invariant
role receives SELECT/INSERT only. PUBLIC and ordinary runtime have no table or
helper execution privileges. UPDATE/DELETE are also rejected by triggers.
TRUNCATE is denied by grants, including for the invariant role; the trusted
migrator retains the existing disposable-E2E reset/maintenance path without
disabling triggers. This is not superuser-proof/WORM storage.

The existing production runtime verifier now requires this schema and verifies
that runtime has no audit privileges. Deploy migrations before the new binary.
Old binaries remain compatible: no existing business table/trigger is changed.
Later mandatory-audit activation needs its own coordinated deployment gate.

Audit is separate from ApplicationActivity, ListingEvent, notifications, outbox,
logs, realtime and future Listing Akta. No audit outbox producer or delivery is
introduced. No pseudonymization, legal-hold administration or erasure executes.

## Validation

Focused specs: `audit-foundation`, `audit-security`, `audit-migration` E2E; payload
and writer unit specs. They use isolated schemas and real restricted logins.
The test-only invariant login simulates a future privileged adapter; it is not a
production application role. Runtime denial and invariant RLS are tested separately.
Existing listing migration parity/drift and tenant/revocation suites remain gates.
