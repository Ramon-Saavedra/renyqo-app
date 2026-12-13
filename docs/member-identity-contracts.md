# Provider member identity contracts — TODO NOW Task 02

This completes resource-scoped backend projections for existing product surfaces.
It does not implement frontend Task 03, Provider realtime (4.5.12), Cross-Stack
3B acceptance, a member directory, team administration or a listing history UI.
The [existing foundation](member-presentation.md) remains authoritative for
membership identity, immutable color assignment and durable actor snapshots.

## Scope reconciliation

| Classification    | Existing surface / contract                                                       | Decision                                                                                                              |
| ----------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| IMPLEMENT NOW     | Provider listing list/detail, dashboard listing overview and application overview | Minimal current responsibility identity, through existing resource authorization                                      |
| IMPLEMENT NOW     | Provider verification requirement decision                                        | Historical actor from the already persisted decision snapshot                                                         |
| ALREADY COMPLETE  | Conversation sender, first reader and personal read cursor                        | Existing V1 snapshots and audience-specific projections; no semantic changes                                          |
| ALREADY COMPLETE  | Activity preview/pagination, including document/viewing actions                   | Reuse activity actor; no second actor field in every domain object                                                    |
| ALREADY COMPLETE  | Current workspace/account context, OWNER team and invitation activation           | Existing membership identity and capabilities suffice; an invitation is not an accepted member                        |
| FUTURE DEPENDENCY | Original listing creator presentation, assignment/transfer participant history    | No implemented historical participant UI; participant snapshots must be designed separately from operation actors     |
| FUTURE DEPENDENCY | New operational selectors, audit views and additional team administration         | No current completed frontend consumer; do not activate dormant lifecycle commands or expose OWNER team data to AGENT |
| NOT APPLICABLE    | Applicant listings, verification, documents, viewings, notifications and realtime | Never project internal Provider member identity                                                                       |
| NOT APPLICABLE    | Workspace picker and Applicant identity                                           | Represent an organization or Applicant, not an individual Provider member                                             |

Sources reconciled: the frontend Task 01 final audit and merged centralized
`src/features/provider/member-identity/` contracts, backend member presentation
documentation, existing endpoint code and actual frontend consumers. The
frontend listing overview uses `/provider/listings/overview`; completing only
the older `/provider/listings` collection would leave that existing surface out.

## Current responsibility

Existing endpoints under `/api/v1`:

- `GET /provider/listings`: each item gains `responsibleMember`.
- `GET /provider/listings/:id`: the response gains `responsibleMember`.
- `GET /provider/listings/overview`: each `items[].listing` gains
  `responsibleMembershipId` and `responsibleMember`.
- `GET /provider/listings/:id/application-overview`: `listing` gains the same fields.

For example, the old detail included only the reference:

```json
{ "responsibleMembershipId": "00000000-0000-4000-8000-000000000002" }
```

The additive projection is:

```json
{
  "responsibleMembershipId": "00000000-0000-4000-8000-000000000002",
  "responsibleMember": {
    "membershipId": "00000000-0000-4000-8000-000000000002",
    "workspaceId": "00000000-0000-4000-8000-000000000003",
    "displayName": "Current member name",
    "colorId": "ROYAL_BLUE"
  }
}
```

`responsibleMember` is nullable. Missing/unusable membership presentation,
REMOVED status, an empty name, invalid color or mismatched membership/workspace
produces null, never a guessed identity. SUSPENDED responsibility can still be
displayed to an authorized OWNER; it does not let the suspended member read.
Renaming updates this current presentation. Role and status are not returned:
these headers do not require administrative team data. There is no email, avatar,
permission or global-user identifier in this projection.

The existing composite FK binds responsibility to the listing workspace. Reads
retain ProviderListingAccess, active membership/capability checks, AGENT assignment
filtering, selected-tenant RLS and fresh post-read scope revalidation. The pure
adapter performs no lookup and grants no authority. Prisma relation selections
load only name/color and binding fields, in bounded batched queries, rather than
one lookup per listing. Existing list ordering, count and cursor logic remain.

Write-command responses retain their previous shape. Consumers needing refreshed
current presentation refetch the authorized GET, including after reassignment;
command receipts are not a live directory. The creator membership ID is retained
as before, without joining its present-day name and calling it historical.

ProviderCompactListingDto extends the shared header for Provider overviews only.
CompactListingDto and public discovery DTO whitelists remain unchanged. Internal
responsibility does not enter Applicant headers even from an enriched source.

## Historical verification decisions

`GET /provider/applications/:id/verification-requirements` retains existing
`decision` fields and adds `decision.actor`, using the existing historical V1:

```json
{
  "decision": {
    "id": "00000000-0000-4000-8000-000000000004",
    "outcome": "WAIVED",
    "actorUserId": "00000000-0000-4000-8000-000000000001",
    "actor": {
      "state": "CAPTURED",
      "snapshot": {
        "snapshotVersion": 1,
        "actorUserId": "00000000-0000-4000-8000-000000000001",
        "actorMembershipId": "00000000-0000-4000-8000-000000000002",
        "actorWorkspaceId": "00000000-0000-4000-8000-000000000003",
        "actorRoleAtTime": "AGENT",
        "actorDisplayNameAtTime": "Name when decision was made",
        "actorColorAtTime": "ROYAL_BLUE",
        "capturedAt": "2026-12-01T10:00:00.000Z"
      }
    }
  }
}
```

The snapshot was previously persisted but not selected for this projection.
It is now selected in the existing batched decision read, without profile joins
or another query. No decision still means `decision: null`. Missing or malformed
evidence uses the existing `{state: "LEGACY_UNSNAPSHOTTED", snapshot: null}`
representation; it never becomes a captured identity. No backfill is performed.
The existing `actorUserId` is preserved for compatibility, not substituted for
membership identity or used to resolve a historical name.

Rename, role change, suspension, removal, reinstatement and ownership transfer do
not rewrite snapshots. Same-color members remain different memberships. System
and Applicant activities keep their existing actorType and never acquire an
internal member snapshot. Existing transactional capture/immutability mechanisms
are reused; no schema or migration changes are needed.

The Applicant verification requirement response continues omitting the complete
decision object, including its legacy actorUserId and new actor. Authorization
remains at ApplicationListingAccess/document access, with no broadened resource
scope and no authorization derived from snapshots or colors.

## Catalog drift protection

The backend remains authoritative for all 17 IDs, order, lightInk/darkInk, fills
and PostgreSQL assignment policy. No catalog value or policy changes here.
The backend golden test hashes the same ordered `[id, lightInk, darkInk]` tuples
as frontend Task 01:

`9f32b5353ef7c19daaebc512208f1bc7b9e295b3b0b32e95f8b31d3346a3a57b`

Both ordinary CI suites independently reject changes to the reviewed contract;
neither needs the other checkout. They cannot detect two deliberately updated,
divergent goldens across repositories. Task 03 should retain this approved golden
and coordinate any future contract version/change review across both repositories.
No package sharing, new registry, dependency or cross-repository CI is introduced.

## Proposed permanent roadmap follow-ups

- Task 03: consume these additive current/historical contracts with the existing
  centralized adapters/component. Review contrast on each surface; do not invent
  a different palette, profile-based history or employee directory.
- Listing history/Objektakte: if historical creator or previous/new responsible
  names are required, define their own durable participant evidence and legacy
  states. The initiator/approver snapshot is not the assigned participant.
- Transfer history: preserve creation actor and decision actor independently;
  capture participant snapshots transactionally if its future product needs them.
- Operational selectors: add only when an actual feature requires selection,
  scoped to its resource/capability, without reusing OWNER-only team administration.
- Audit/document/viewing-specific UIs: reuse existing activity attribution first;
  justify separate domain attribution only for information not already present.
- 4.5.12 and Cross-Stack 3B remain separate pending tasks. Backend HTTP tests do
  not constitute browser integration or full Cross-Stack acceptance.

These are documentation proposals for review, not changes to Notion or activation
of unfinished features. Task 02 does not change lifecycle commands, RLS, protected
transactions, dependencies, frontend code or global design tokens.
