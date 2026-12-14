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
Provider team fan-out is implemented by [Phase 4.5.12](provider-realtime-fanout.md), independently of this Applicant-only SQL resolver.

Ordinary messages and sender snapshots remain domain evidence. ApplicationActivity
and transactional Outbox keep their responsibilities; no per-message canonical
Audit event or message content in Audit is introduced.

## Deployment

Sender integrity, tenant RLS, bounded delivery resolution and member read state
are separate additive migrations. Previously merged migrations and existing
message bodies, sender snapshots and `readAt` values are unchanged. No personal
cursor or first reader is backfilled. The RLS migration establishes the existing
NOLOGIN application grant role if provisioning has not yet created it; login
credentials remain provisioning-only.

1. Back up and rehearse the populated upgrade on an isolated restore.
2. Stop/drain old API writers and outbox delivery processes. Mixed old/new writers
   are unsupported. An old provider INSERT cannot satisfy sender attribution, and
   an old mark-read of an Applicant message sets `readAt` without the required
   first reader or personal cursor. The database rejects that acknowledgement.
3. Apply migrations with the deployment-only MIGRATION_DATABASE_URL.
4. Re-run `npm run db:provision:api` from the matching release revision with the
   administrator and existing APPLICATION_DATABASE_URL. Prisma migrate deploy is
   not a substitute for provisioning. Keep administrator credentials out of runtime.
5. Start the new API with its restricted DATABASE_URL; require privilege checks,
   health/readiness and restricted-login smoke tests before restoring traffic.
6. Resume the matching outbox dispatcher/Applicant realtime transport and validate
   delivery. The document worker credential and authority remain separate. It has
   no access to conversations, messages or member read cursors.

Do not roll back to an old writer after cutover. Dropping the new reader columns
or cursor table destroys first-reader evidence or personal progress; it does not
itself remove existing `readAt` or sender snapshots. Prefer a new forward corrective
migration and matching provisioning. `prisma migrate deploy` skips migrations
already recorded as applied; rerunning it does not repair manually changed objects.
A database restore is a separate, coordinated recovery operation using a verified
backup and compatible application revision, with an explicit data-loss window.
Normal deployment requires no data reset.

The two unmerged read-state migrations retain their separate identities because
both were already applied in retained disposable environments. The first adds
storage; the second completes insertion and acknowledgment evidence protection.
Avoid cosmetic consolidation that would invalidate those migration histories.
These unmerged definitions are finalized before release: existing disposable
instances with earlier checksums are evidence, not upgrade targets for the revised
branch. Validate fresh and populated upgrades from the committed Slice 1 baseline;
never rewrite a merged migration or edit migration history to conceal a mismatch.

## Member read state

D1 keeps two provider-side concepts. `unreadCount` is Applicant messages whose
agency `readAt` is still null. `pendingPersonalReviewCount` is Applicant messages
already acknowledged by some authorized member and not yet covered by the current
member's cursor. Personal review does not increase the primary counter, actionable
attention or ordinary new-message alerts. A newly assigned member who can see 20
agency-acknowledged Applicant messages and 3 unacknowledged messages therefore
has unread 3 and personal review 20. Acknowledging all 23 clears both counters
for that member, records the first reader only for the 3 newly acknowledged
messages, and leaves every other member's cursor where it was.

D2: provider-authored messages increment neither provider-side counter. They stay
visible with the Slice 1 sender snapshot. Applicant unread continues to count
provider messages with `readAt` null.

`conversation_member_read_states` stores one cursor per conversation and canonical
membership: `throughSequence`, the time of the latest effective advancement, and
the MemberActorSnapshot V1 captured for that advancement. Rows are created only
when that member's acknowledgement moves the cursor forward. A repeated or lower
sequence does not rewrite the cursor, its timestamp or its snapshot. There is no
per-message receipt and no second agency cursor. Membership comes from the
authorized transaction, never from the client.

For an Applicant message, the first agency acknowledgement writes `readAt`,
`firstReaderMembershipId` and `firstReaderSnapshot` together. Those three stay
immutable. A later reader advances only their own cursor and does not emit
another Applicant `conversation.read.advanced` event. Provider messages keep
Applicant `readAt` and never receive a member reader. Historical rows that
already had `readAt` stay explicitly unattributed. The restricted
application runtime cannot INSERT an Applicant row that already carries
`readAt`; only the protected mark-read UPDATE path may record agency
acknowledgement for new messages. A cursor is cumulative
acknowledgement evidence. It does not prove the member opened every earlier
message and it is not a per-message timestamp.

Listing reassignment does not reset or advance cursors. The previous agent loses
access unless another current authority remains. The same membership later
regains its existing cursor and the counts are recalculated. Suspension, removal,
capability loss and session revocation block reads and acknowledgement. Historical
rows do not keep that access alive. Dormant membership and ownership workflows
stay inactive.

Provider team fan-out, recipient resolution and personal invalidation delivery
are implemented in [Phase 4.5.12](provider-realtime-fanout.md). The compatible seam remains the existing Applicant
`conversation.read.advanced` payload (`readerSide`, `throughSequence`,
`markedCount`), emitted only when agency `readAt` changes. It carries no member
identity and no message body. A later phase can add a provider-only signal
without changing that Applicant contract.

Personal counters for one conversation are three indexed lookups: unread
Applicant messages, the single cursor row, and acknowledged Applicant messages
above that cursor. Attention still loads primary unread for a batch of
applications in one query. Pending personal review is not added to that batch.

Acknowledgment remains synchronous and atomic, including large unread histories.
Row triggers protect immutable identity/content and acknowledgment transitions;
a statement trigger validates every newly acknowledged row's presentation against
canonical membership evidence, grouped by conversation, member and snapshot.
Transition tables are private to the statement; there is no writable runtime cache
or trigger bypass. Invalid evidence aborts the whole operation, including cursor
and outbox writes. PostgreSQL supplies acknowledgment timestamps.
The fixed transition-table query is replanned for each statement so a plan cached
for a small population cannot produce quadratic joins on a later large batch.

The four-second protected statement limit and existing lock order are unchanged.
Full acknowledgment still updates each eligible message and its indexes; storage
and work grow with message count. Indexed reads do not imply constant-time counts.
The performance regression covers full 100/1,000/10,000-message acknowledgment,
large personal review, mixed history, incremental/idempotent progression and a
multi-conversation portfolio. Its repeated service and HTTP samples are reported
separately. First-access samples are not a guarantee of cold PostgreSQL caches,
and small sample sets do not establish production tail-latency guarantees.
