# Team messaging — Phase 4.5.11

## Slice 1: durable sender and protected storage

Every new PROVIDER message stores its canonical WorkspaceMembership reference
and the existing MemberActorSnapshot V1. ApplicationListingAccess supplies the
resolved member from the protected transaction; client payloads contain only
the message body. The database requires the transaction-local actor capture,
checks the canonical conversation workspace and captures the snapshot itself.
Caller-supplied snapshots are rejected, including apparently valid copies.
Applicant messages cannot carry provider membership attribution.

Membership UUID remains the identity. Names, roles and immutable display colors
are historical presentation, never authorization. Changes to profile, assignment,
membership status or future ownership do not rewrite sender history. New provider
messages without attribution fail; there is no runtime legacy-admission flag.

Existing messages retain NULL sender attribution and project
`LEGACY_UNSNAPSHOTTED` internally. They are never backfilled from current owners,
responsible members or nearby activities. New captured messages project
`sender: { state: CAPTURED, snapshot }` to authorized provider consumers.
Applicant responses retain the agency abstraction and omit sender presentation,
membership/user/workspace identifiers, individual names, roles and colors.
This applies to both message pages and summary lastMessage.

Message identity, conversation, sequence, sender, body, creation timestamp and
snapshot are immutable after INSERT. Existing shared read acknowledgements still
permit NULL to timestamp, but an existing acknowledgement cannot be rewritten.
Conversation identity/application/opening time are immutable; reply permission
updates keep their existing lifecycle and capability checks.

## Tenant and authority boundaries

Both application_conversations and application_messages have ENABLE/FORCE RLS.
Tenant ownership follows conversation → application → listing, without copied
workspace ownership columns. Permissive and restrictive tenant policies use the
existing xid-stamped context. RLS isolates tenants; it does not authorize an
individual member, capability or listing assignment.

Existing User/authVersion/session-grant → workspace → membership → listing →
application locks and Serializable retries remain authoritative. Every retry
resolves authority and captures its actor again. Snapshots grant no access.
WAITING anonymity, historical visibility and applicant reply controls are unchanged.

The API retains SELECT/INSERT/UPDATE only for these tables. It owns neither table,
has no DELETE/TRUNCATE/DDL authority and cannot execute trigger-only helpers.
The document worker has neither table access nor delivery-resolver execution.
The invariant role can read only conversation routing columns; it receives no
SELECT privilege on message bodies or message history.
Production startup checks the messaging runtime contract and fails closed.

## Applicant realtime compatibility

ConversationEventRouter uses resolve_conversation_delivery, a read-only function
owned by the existing NOLOGIN/NOBYPASSRLS applicant resolver role. Its fixed trusted
search path, revoked PUBLIC EXECUTE and narrow column grants prevent a generic
conversation-history API. The caller must supply a persisted outbox event and
its matching application, conversation and type. Only supported V1 conversation
events can select that one conversation through the resolver's RLS policy.
The temporary routing selector is restored before return.

The resolver returns only the current active Applicant recipient. Session checks
and routing revalidation still precede emission. Events contain no sender
snapshots or message bodies. Missing/mismatched events have no recipients;
database failures propagate to the existing sanitized publication retry path.
Provider team fan-out remains disabled until Phase 4.5.12.

Ordinary messages and sender snapshots remain domain evidence. ApplicationActivity
and transactional Outbox keep their responsibilities; no per-message canonical
Audit event or message content in Audit is introduced.

## Deployment

Three additive migrations separate sender integrity, tenant RLS and bounded
delivery resolution. Previously merged migrations and existing data are unchanged.
The RLS migration establishes the existing NOLOGIN application grant role if
provisioning has not yet created it; login credentials remain provisioning-only.

1. Back up and rehearse the populated upgrade on an isolated restore.
2. Stop/drain old API writers and outbox delivery processes. Mixed old/new writers
   are unsupported: old provider INSERTs cannot satisfy required attribution, and
   old unscoped conversation routing cannot read the newly protected table.
3. Apply migrations with the deployment-only MIGRATION_DATABASE_URL.
4. Re-run `npm run db:provision:api` from the matching release revision with the
   administrator and existing APPLICATION_DATABASE_URL. Prisma migrate deploy is
   not a substitute for provisioning. Keep administrator credentials out of runtime.
5. Start the new API with its restricted DATABASE_URL; require privilege checks,
   health/readiness and restricted-login smoke tests before restoring traffic.
6. Resume the matching outbox dispatcher/Applicant realtime transport and validate
   delivery. The document worker credential and authority remain separate.

Do not roll back to an old writer after cutover. Prefer forward repair; any
restore requires the coordinated backup/release procedure. No data reset is needed.

## Slice 2 decisions: approved, not implemented

Slice 1 temporarily retains the shared provider readAt model. It does not create
member cursors, first-reader attribution or personal-review counters.

D1: individual acknowledgement must be independent from agency acknowledgement.
The primary provider unread counter includes only incoming Applicant messages not
yet acknowledged by any authorized agency member, subject to existing lifecycle
rules. Incoming Applicant messages acknowledged by another member but not the
current member are **pending personal review**, shown separately and excluded
from primary unread/actionable counts and ordinary new-message alerts.

For example, a newly assigned member with access to 20 agency-acknowledged
Applicant messages and 3 unacknowledged messages has 3 new unread messages and
20 pending personal reviews. Preserve existing individual cursors across access
changes. Historical review stays visible only while currently authorized.
Expose historical first-reader attribution internally only where reliable
evidence exists; older acknowledgements without reader identity stay explicitly
unattributed. Never fabricate individual reading history.

D2: only incoming Applicant messages contribute to either provider-side counter.
OWNER/AGENT messages increment neither counter. These decisions are reserved for
Slice 2; no related persistence or frontend functionality is activated here.
