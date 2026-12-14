# Provider realtime fan-out — Phase 4.5.12 / TODO NOW Task 04

HTTP remains authoritative. This backend slice extends the existing Socket.IO,
transactional outbox and durable notification infrastructure to authorized
workspace members. Frontend Task 05 and real Cross-Stack Task 06 remain separate.

## Recipient resolution and authority

`ProviderRecipientResolver` accepts an exact persisted outbox/activity source and
application relation. Its bounded SQL boundary reuses the existing
NOLOGIN/NOBYPASSRLS delivery-resolver role. It returns routing/authority facts,
never names, colors, actor snapshots, messages or document content. API runtime
receives function execution, not membership of the resolver role. Temporary
selectors are restored; lookup errors fail publication rather than widening
access. Socket membership queries accept at most 200 explicitly selected pairs.

Eligibility reuses the capability catalog, listing participation policy and
application visibility policy. Current active Provider accounts, ACTIVE
memberships, workspace lifecycle and authority revisions are required. OWNER
can see its existing authorized portfolio/history; AGENT is limited to its
current responsibility and cannot see retired listings. Another AGENT does not
gain access merely by belonging to the organization. The current model has no
custom per-member capability store: do not invent one to exercise future grants.
Names, colors and historical snapshots never authorize a recipient.

Listing/application delivery is resolved again before emission. Connections are
individually filtered by current session and exact workspace/member/revision
binding. User rooms are bookkeeping, never a broadcast authorization boundary.
Reassignment can leave a member connected for other resources while immediately
excluding its lost resource from subsequent delivery. Revoked membership,
account or session authority invalidates the connection. Background checks are
non-overlapping and bounded; the existing operation deadline remains five seconds.

The consistency model is a fresh primary-database authorization observation
followed by synchronous local enqueue, without holding locks across network I/O.
It does not guarantee that browser receipt precedes every concurrent revocation.
A member gaining access during an in-flight publication may require the next
invalidation or an authoritative refetch. Socket delivery is transient.

## Event and notification coverage

| Source                                | Applicant                                        | Authorized Provider members                                         | Durable bell item                         |
| ------------------------------------- | ------------------------------------------------ | ------------------------------------------------------------------- | ----------------------------------------- |
| Conversation message                  | Existing own-conversation hint, unchanged        | Current authorized members, including sender's other sessions       | No                                        |
| Reply permission                      | Existing minimal hint                            | Current authorized members                                          | No                                        |
| Agency read advancement               | Existing `conversation.read.advanced`, unchanged | Shared invalidation                                                 | No                                        |
| Effective personal cursor advancement | Never                                            | Only that membership, all its bound sessions                        | No                                        |
| Viewing/lifecycle change              | Existing application hint                        | Application hint when visible; otherwise listing-only redacted hint | Only existing business activity allowlist |
| Notification read/read-all            | Existing own-inbox hint                          | Only that recipient and selected membership/workspace               | No new durable item                       |

Invalidations do not blanket-exclude the actor: other sessions/devices must
resynchronize. Durable notifications exclude the initiating individual, not the
entire Provider side. Authorized colleagues retain their business notifications.
Activity visibility, current access and the existing explicit notification
allowlist still apply. SYSTEM activities have no fabricated human actor.
Technical closures, chat/read/reply activity and document events do not acquire
new durable notification semantics.

## D1/D2 and privacy

Agency unread remains Applicant messages whose shared `readAt` is null. A first
authorized acknowledgement records immutable first-reader attribution and
preserves the Applicant read event. Personal review advances only that member's
existing cumulative cursor. A later member acknowledgement emits no additional
Applicant read event. Effective personal progress produces
`conversation.member-review.changed` in the same transaction. Lower/repeated
cursors do not produce that signal. Provider-authored messages increase neither
Provider counter. Personal pending review is not agency attention or a bell item.

Provider packets add only their own `workspaceId` and `membershipId` envelope
references to the existing minimal event. Personal review payload is
`{ membershipId, throughSequence }` and is routed only to that membership.
Applicant serialization and routing never include that event or Provider-only
envelope fields. Existing shared Applicant message/read/reply payloads are intact.
Hidden applications produce only an authorized listing reference, without an
application, conversation, applicant or workflow identifier.

## Contracts required by Frontend Task 05

1. Keep `/realtime`, WebSocket transport, default `/socket.io` path, signed HTTP
   session cookie and exact allowed Origin. Applicant handshake stays unchanged.
2. Provider handshake must select `auth: { workspaceId: UUID }`. This selector
   grants nothing. User, membership, role and revision fields supplied by clients
   are not authority. Missing/foreign/inactive selections fail closed.
3. Switching workspace requires disconnect/reconnect with the new selection.
   There are no client rooms, subscription commands or business socket commands.
4. On `domain-event`, reject a different workspace/membership than the active
   context. Invalidate scoped HTTP queries; never apply packet contents as
   authoritative business state. Preserve the shared/personal counter split.
5. Handle `conversation.member-review.changed` only for the current membership.
   Refetch the conversation summary/cursor; it does not mark another member read.
6. `notifications.changed` keeps payload `{}`. Provider envelopes carry their
   selected workspace/membership; Applicant envelopes remain unchanged.
7. Provider `/api/v1/me/notifications` list, unread-count, read and read-all require
   the existing `x-workspace-id` header. Applicant requests do not acquire it.
   Provider items add `workspaceId` and `membershipId`; shared item fields,
   categories, pagination, expiry and structured targets remain unchanged.
8. Reconnect/focus must resync from authorized HTTP. Deduplicate/coalesce event
   IDs as invalidations, tolerate delayed/duplicate/out-of-order hints and reset
   scoped caches on context/auth changes. No socket replay is promised.

## Durable notification context

New Provider rows store workspace and recipient membership, constrained to their
canonical listing/member and recipient user. Context is immutable. Old rows with
no evidenced context remain hidden; no identity is guessed or reassigned.
Listing/count/read filters reuse current member scope and application visibility.
Hidden rows contribute neither content nor unread count and cannot be marked
read. Listing results also reuse the existing final batch resource revalidation,
shared with other application projections. Read writes use protected workspace
transactions; Applicant transaction semantics are retained.

Unread totals are authorized database snapshots, not a promise about future
state after the observation. Losing access hides an old item; a new responsible
member does not inherit it. Restoring the original member's authority can expose
its original item/read state under the existing retention policy.

## Reliability, deployment and validation boundary

No broker, queue, dependency, transport or replay layer is added. Existing outbox
atomicity, retry exhaustion, ordering limits and event IDs remain. A publication
with no connected recipient succeeds. Partial local delivery can be duplicated
on retry; enqueue is not durable browser receipt and is not exactly-once.
Existing connection caps, handshake limits, shutdown gates and cleanup remain.
Shared-IP handshake hardening remains separately scoped.

Apply the two additive Task 04 migrations through the deployment-only
`MIGRATION_DATABASE_URL`, then run existing restricted-role provisioning for the
matching release. Never edit previously applied migrations. API startup verifies
the new resolver ownership, fixed search paths, private execution grants and
notification guard. Document workers do not receive resolver execution.
Legacy notification context is not backfilled. Rollout flags still default off.

The supported deployment remains one API instance. AWS replica two requires
shared live fan-out plus authorization on receiving replicas; adding a Socket.IO
adapter alone does not distribute local per-connection authorization or provide
durable replay. That infrastructure is outside this task.

Validation uses the existing real PostgreSQL/restricted-runtime/session fixtures
and actual sockets. Full unit and both discovered E2E shards are required, plus
TypeScript (including test/eval configs), lint, format, build, Prisma, migration
status and preservation checks. Disposable DB URLs are explicitly identical for
DATABASE_URL, MIGRATION_DATABASE_URL and E2E_DATABASE_URL on the internal Docker
network. The divergent persistent localhost:5434 database is not used.

## Code Hygiene & Dead Code Review

The previous duplicated application-result scope implementation is extracted
once and reused by notification reads; its original public adapter remains for
compatibility. Listing participation is shared by HTTP access and delivery rather
than introducing a second TypeScript authorization rule. Removed stale Provider
disabled comments, obsolete current-documentation claims, unused imports and
manual URL construction in the new transport fixture. Temporary diagnostics and
validation tooling stay outside the commit inventory. Consideration-notification
deduplication now loads existing recipients in one batch instead of querying once
per member; an empty recipient set skips workflow and notification lookups.

Retained intentionally: independent Applicant routers and SQL resolver, two-stage
outbox routing, existing notification allowlist/read-state/expiry, legacy
unattributed notification compatibility, applied migrations, historical audits and
all validation/recovery evidence. No valid tests are deleted or excluded. Future
frontend/cross-stack integration and multi-instance architecture remain explicit
boundaries, not abandoned alternative implementations.

Proposed permanent roadmap status: backend Phase 4.5.12 implementation submitted
for review; acceptance/publication remains Ramón's decision. Task 05 integrates
these contracts; Task 05A reconciles the persistent E2E environment; Task 06
performs real Cross-Stack acceptance. No Notion status is changed by this task.
