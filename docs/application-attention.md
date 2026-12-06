# Application attention

Provider operational routes require explicit `x-workspace-id` selection and current ACTIVE workspace/membership authority. OWNER may access workspace listings; AGENT requires current Listing responsibility. Discover selectors with `GET /api/v1/provider/workspaces`; neither a session alone nor a global provider User ID establishes Listing ownership. Applicant access remains bound to the authenticated applicant/resource relationship.

## Diff scope review

The final phase diff contains 32 files: nine attention-domain files (A), seventeen shared-domain policy/read-projection files (B), and six API/documentation/test integration files (C). Two unused HTTP-module imports were reverted (D): application-conversation.module.ts and application-documents.module.ts. The read modules remain required by attention, but those existing HTTP modules do not consume their read providers.

All existing HTTP contracts, status codes, authorization outcomes, transaction isolation/locks and domain ordering remain unchanged. New read services add attention projections only. The nine A files are application-attention.module.ts, application-attention-query.service.ts, application-pending-action.service.ts, application-pending-action.service.spec.ts, application-pending-action.ts, provider-attention.controller.ts, applicant-attention.controller.ts, dto/attention-input.dto.ts and dto/attention-response.dto.ts, all under src/application-attention.

| Changed file outside attention                                        | Class | Concrete purpose                                                                                      | Existing runtime behavior / smaller alternative                                                                 |
| --------------------------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| README.md                                                             | C     | Discoverability of the five new attention APIs and documentation                                      | Documentation only; no unrelated text changed                                                                   |
| docs/api.md                                                           | C     | Exact route, count and pagination contracts                                                           | Documentation only                                                                                              |
| docs/application-attention.md                                         | C     | Audience/privacy, action targets, ordering, batching and this scope audit                             | Documentation only; separate feature reference keeps README concise                                             |
| src/app.module.ts                                                     | C     | Register ApplicationAttentionModule                                                                   | Adds the five approved GET routes; existing registrations retained                                              |
| src/application-conversation/application-conversation.policy.ts       | B     | Own incoming-unread filtering and send and permission-management capabilities                         | Extracted existing predicates; a separate policy avoids importing mutation services                             |
| src/application-conversation/application-conversation-read.service.ts | B     | Group incoming unread counts and project permission and history presence without message bodies       | New read projection only; invoking existing summaries per application would cause repeated queries              |
| src/application-conversation/application-conversation-read.module.ts  | B     | Export only the conversation read provider to attention                                               | New dependency wiring only; importing the HTTP module would pull mutation dependencies                          |
| src/application-conversation/application-conversation.service.ts      | B     | Call authoritative capability policy and shared provider visibility predicate                         | Free-form provider sending, explicit applicant reply permission, preserved ownership and lifecycle restrictions |
| src/application-conversation/application-message.service.ts           | B     | Use one incoming-unread predicate for summary counts and sequence-bounded acknowledgement             | Same selected/updated rows; duplicated predicates removed                                                       |
| src/application-documents/application-document.policy.ts              | B     | Own FAILED-never-available retry and AVAILABLE-unreviewed/current-request capabilities                | Existing upload/review/supersession predicates extracted; no state transitions added                            |
| src/application-documents/application-document-read.service.ts        | B     | Select current non-superseded requests and minimal current-file facts                                 | New read projection only; existing request lists load upload history unnecessarily for attention                |
| src/application-documents/application-document-read.module.ts         | B     | Export only the document read provider                                                                | New wiring only; avoids storage/queue/mutation providers                                                        |
| src/application-documents/application-document-access.service.ts      | B     | Delegate mutation eligibility and provider visibility to application-owned policy                     | Same ownership checks, 404/409 outcomes and locks                                                               |
| src/application-documents/application-document-request.service.ts     | B     | Share upload/review predicates with attention while retaining request DTO mapping                     | Same statuses, history, replacement capability and response fields                                              |
| src/application-documents/application-document.service.ts             | B     | Use the same upload retry predicate in authorization and actual upload                                | Same rejection rule, storage/processing/download/review/transaction behavior                                    |
| src/application-viewings/application-viewing-read.service.ts          | B     | Project latest round plus all completed rounds awaiting interest; call existing nextAction            | New read projection only; calling paginated viewing APIs would miss older obligations                           |
| src/application-viewings/application-viewing-read.module.ts           | B     | Share read provider, existing policy and clock without exporting mutation services                    | Dependency ownership changes only; one clock/policy registration shared by both consumers                       |
| src/application-viewings/application-viewing-access.service.ts        | B     | Delegate mutation eligibility and visible-state check to application-owned policy                     | Same ownership, WAITING exclusion, lifecycle and locking behavior                                               |
| src/application-viewings/application-viewing.policy.ts                | B     | Narrow nextAction input to fields it actually reads                                                   | Type-only change; implementation and timing boundaries identical                                                |
| src/application-viewings/application-viewings.module.ts               | B     | Import policy/clock from read module instead of registering duplicate instances                       | Existing viewing services receive the same providers; this import is consumed                                   |
| src/applications/application-process.policy.ts                        | B     | Own actionable-state predicate and one provider visibility definition for row/SQL evaluation          | No lifecycle engine or mutations; ownership remains explicit in callers                                         |
| test/application-attention.e2e-spec.ts                                | C     | New APIs, privacy, counts, snapshot, ordering, timing, batching and original-domain visibility parity | Test-only; actual SQL instrumentation and 201-application coverage                                              |
| test/application-documents.e2e-spec.ts                                | C     | Confirm revoked previously available file still forbids retry and retains one history row             | Focused existing-upload regression; no fixture/framework rewrite                                                |

The two reverted files are the only unnecessary changes identified. Remaining read modules intentionally keep Nest dependency boundaries separate; combining them into attention would move domain-owned projections out of their domains. Provider status/history visibility is defined once and used by conversation, document, viewing and attention paths; SQL and row predicates share the same allowed/hidden status sets.

Attention is derived from current conversation, document, viewing and application state. Nothing is persisted for badges or pending actions. Domain policies remain the authority; ApplicationActivity remains audit history. No primary action or urgency score is calculated.

## Result scope revalidation

Before returning a provider attention batch or aggregate, revalidate every
collected Application-to-Listing reference and every Listing header against
current workspace/listing scope. This includes resources outside the returned
page or actionable filter, and listings with no application items.

The check reuses `ProviderListingAccess` and the canonical Listing/Application
visibility predicates in a fresh bounded read. It reloads only identifiers and
scope facts, not attention projections. Reassignment can revoke AGENT scope
without changing membership revision; actor-only revalidation is insufficient.
Any inaccessible contributor rejects the complete result. OWNER workspace scope,
WAITING anonymity and historical visibility remain unchanged.

This is a bounded read authorization window, not a write commit fence. It adds no
authority locks, capability model, revision changes or RLS policies.

## API

All routes are under /api/v1 and require authenticated, active users; applicant routes require the applicant audience, and provider routes require current workspace/listing participation.

| Method | Route                                            | Response                                                         |
| ------ | ------------------------------------------------ | ---------------------------------------------------------------- |
| GET    | /provider/applications/:applicationId/attention  | Application attention detail                                     |
| GET    | /applicant/applications/:applicationId/attention | Application attention detail                                     |
| GET    | /provider/attention                              | Provider totals, listing totals and application summary page     |
| GET    | /provider/listings/:listingId/attention          | Authorized workspace listing totals and application summary page |
| GET    | /applicant/attention                             | Applicant totals, listing totals and application summary page    |

Aggregate query inputs are offset (default 0, minimum 0, maximum 1000000) and limit (default 20, range 1–100). UUID parameters must be UUID v4. Unknown inputs are rejected. Application pages sort by application ID ascending, independently of badge totals. Listing totals sort by listing ID ascending. Provider results include authorized workspace listings with zero attention. Applicant results include only listings represented by their own applications.

Each paginated application summary item in aggregate and batch responses includes listingTitle and listingCity from the authorized application’s listing relation (the same compact listing fields used elsewhere in application read models). These fields are null when the listing stores no value; they are not synthesized from listingId.

## Actions and targets

| Action                            | Audience  | Source   | Target                   |
| --------------------------------- | --------- | -------- | ------------------------ |
| UPLOAD_REQUESTED_DOCUMENT         | Applicant | DOCUMENT | requestId                |
| REVIEW_DOCUMENT                   | Provider  | DOCUMENT | requestId and documentId |
| RESPOND_TO_VIEWING                | Applicant | VIEWING  | viewingId                |
| RESPOND_TO_VIEWING_CHANGE_REQUEST | Provider  | VIEWING  | viewingId                |
| CLOSE_UNANSWERED_VIEWING          | Provider  | VIEWING  | viewingId                |
| RECORD_VIEWING_OUTCOME            | Provider  | VIEWING  | viewingId                |
| CONFIRM_POST_VIEWING_INTEREST     | Applicant | VIEWING  | viewingId                |

These targets are existing public API resource identifiers. Internal storage keys, hashes, outcome-decision IDs, message bodies, profile fields and activity payloads are not loaded or exposed. Multiple resources can contribute multiple actions of the same type. Optional capabilities such as opening a conversation or proposing a viewing do not create obligations. Provider acknowledgement of post-viewing interest is not supported and produces no action.

## Unread and lifecycle

Application detail exposes historicalUnreadMessageCount and actionableUnreadMessageCount. Historical unread counts incoming messages with readAt null, using the conversation domain's predicate. For a provider that is the primary new-message count: Applicant messages not yet acknowledged by any authorized agency member. Messages already acknowledged by another member are pending personal review on the conversation summary and are excluded here, from actionable unread, and from ordinary new-message totals. Sequence-based acknowledgement remains unchanged. Messages create no pending-action obligation. Reading and unread counts are independent from write permission, including while applicant replies are disabled.

Actionable unread is historical unread only while the application is ACTIVE and its listing is PUBLISHED or PAUSED; otherwise it is zero. Operational aggregate totals and compact application summaries expose only actionableUnreadMessageCount. Historical unread is available in detail for reading/acknowledgement and never becomes a terminal-process badge.

WAITING applications are excluded from provider scope before domain reads. Other provider-visible applications must be ACTIVE or have activeAt history, and belong to an authorized workspace listing. Applicant reads are restricted to their own applications. REJECTED, WITHDRAWN, ACCEPTED and WAITING applications and DRAFT, RETIRED and RENTED listings have no actionable mutations. Ownership/hidden-resource failures return 404.

## Domain derivation

Conversation policy owns authoritative send and permission-management capabilities. Document policy owns upload eligibility, retry eligibility, current-file review and supersession. PROCESSING files produce no upload/review action; retries require FAILED with no historical availableAt. Only current non-superseded requests contribute actions. Reviewed files disappear from review attention.

Viewing policy owns nextAction and timing. Future proposals require applicant response; unanswered proposals at startsAt require provider closure. Accepted viewings require outcome recording at endsAt. Latest time changes require provider response. Every effectively completed round without interest remains eligible for applicant interest, including historical rounds alongside a newer proposal.

## Counts, ordering and consistency

pendingActionCount equals the deduplicated resource-obligation count and hasPendingAction equals pendingActionCount greater than zero. applicationsWithPendingActions counts distinct applications with actions. totalPendingActions sums their obligation counts. actionableUnreadMessageCount sums incoming actionable unread messages. Unread messages are never added to pendingActionCount.

Category totals partition pendingActionCount into documentUploadCount, documentReviewCount and viewingActionCount. They do not contain another copy of the pending total or the unread count. Audience scope makes the other document category zero. Compact targets identify applicationId, listingId and section (`MESSAGES`, `DOCUMENTS` or `VIEWING`), plus requestId, documentId or viewingId when that obligation has one. One `MESSAGES` target covers actionable unread. Targets are not URLs.

Document indicators include only current obligations: applicant uploads expose requestId, type, customLabel and `UPLOAD_REQUIRED`; provider reviews also expose documentId and `RECEIVED`. `PROCESSING` stays on the workspace document summary until finalization creates or removes an obligation. `OTHER` keeps its stored customLabel. There is no rejection status.

nextRevalidateAt is the earliest future viewing `startsAt` or `endsAt` that changes an obligation without a database write. It is null when no such boundary exists. Aggregate and listing totals use the earliest boundary in the full authorized scope, not the current page. Correction windows and rejection cooldowns are not attention boundaries.

Totals cover the full authorized scope, not the returned application page. All data is read in one Repeatable Read transaction with one captured asOf. The same snapshot, audience and asOf produce the same result; time-sensitive viewing state can change without a database write.

Actions sort by oldest obligation timestamp, then action type in code-point order, then public target ID. The internal timestamp is requestedAt for upload, availableAt for review, createdAt for proposal response, changeRequestedAt for requested changes, startsAt for unanswered closure, endsAt for recording outcome, and the effective completed decision's recordedAt for interest. pendingSince is not exposed. Deduplication uses audience, application, action type and target.

## Query boundaries and reuse

ApplicationAttentionQueryService exports authorized batch enrichment. Applicant listing cards, saved cards and listing detail share one lookup of that applicant's own blocking applications, newest by `createdAt` descending then `id` descending, then one attention batch for those selected applications. Anonymous and non-applicant results leave applicationAttention null. Provider active-application rows and overview cards reuse the same projection; provider scope still excludes WAITING before those reads. Aggregate reads process batches of at most 200 applications, loading unread counts and conversation permission/history presence, current document pointers, latest viewing rounds and completed rounds awaiting interest. Prisma grouping and selections handle other reads. No activity scans, complete message history, caching or materialized state are introduced.

Aggregate query count grows by application batches, not by individual applications. The PostgreSQL-backed performance test instruments Client queries for one versus 25 applications with conversations, documents and viewings. It also verifies that attention SELECT statements do not load message bodies, activity history, storage keys or password hashes.

## Validation

Focused units cover composition, audience mapping, duplicate elimination, stable ordering, DTO validation, document capabilities and the application/listing lifecycle matrix. Dedicated PostgreSQL E2E covers the five APIs, authorization, WAITING privacy, actual domain mutations, replacements, historical viewing interest, exact totals across pages, batch/detail equivalence, timing boundaries and concurrent snapshot consistency.

Run npm run test -- --runInBand application-attention application-conversation application-viewings application-message and npm run test:e2e -- --runTestsByPath test/application-attention.e2e-spec.ts. E2E requires the dedicated renyqo_e2e URL and E2E_DATABASE_ALLOW_RESET=true; cleanup is guarded and includes protected viewing audit tables through coordinated truncation.

## Topbar actionable pagination

Use `GET /api/v1/applicant/attention?filter=actionable&limit=20&offset=0`
(or `/api/v1/provider/attention`; the provider listing route accepts the same filter).
`filter` accepts `all` and `actionable`; omitted means `all`, preserving existing consumers.
Invalid values return 400. Existing offset/limit bounds apply.

In actionable mode the server derives attention in the authorized snapshot, filters
applications with `pendingActionCount > 0 || actionableUnreadMessageCount > 0`,
then sorts and paginates. Document uploads/reviews, viewing obligations and actionable
unread messages qualify. Historical unread and optional capabilities do not qualify.
Ordering is: applications with obligations first, pendingActionCount descending,
actionableUnreadMessageCount descending, applicationId ascending (code-point order).
This is a deterministic priority policy, not a chronological urgency ranking.

`items` are grouped applications, not individual notifications. `pagination.totalApplications`
is the number of matching applications before pagination. `totals` and every listing's
totals summarize that same matching dataset, independently of offset/limit. Provider
authorized workspace listings and listings with authorized applications may still appear with zero totals. `applicationsWithPendingActions`
counts applications with obligations only; `totalPendingActions` counts obligations;
`actionableUnreadMessageCount` counts messages separately. For a grouped topbar badge
use `pagination.totalApplications`, including message-only applications.
`nextRevalidateAt` is refresh metadata over the full authorized scope in both modes,
including currently quiet applications that can acquire time-based viewing actions.
Each listing's boundary covers its authorized applications. Refresh at that boundary
and after domain mutations; counts, items and pagination still cover only the matching dataset.

Example (illustrative listing/request IDs and timestamp):

```json
{
  "asOf": "2026-10-19T10:00:00.000Z",
  "totals": {
    "applicationsWithPendingActions": 1,
    "totalPendingActions": 1,
    "actionableUnreadMessageCount": 0,
    "categories": {
      "documentUploadCount": 1,
      "documentReviewCount": 0,
      "viewingActionCount": 0
    },
    "nextRevalidateAt": null
  },
  "listings": [
    {
      "listingId": "11111111-1111-4111-8111-111111111111",
      "applicationsWithPendingActions": 1,
      "totalPendingActions": 1,
      "actionableUnreadMessageCount": 0,
      "categories": {
        "documentUploadCount": 1,
        "documentReviewCount": 0,
        "viewingActionCount": 0
      },
      "nextRevalidateAt": null
    }
  ],
  "items": [
    {
      "applicationId": "be46d33c-c376-4db7-be59-bed35b1a008e",
      "listingId": "11111111-1111-4111-8111-111111111111",
      "listingTitle": "Zimmer in Nordhorn",
      "listingCity": "Nordhorn",
      "pendingActionCount": 1,
      "hasPendingAction": true,
      "actionableUnreadMessageCount": 0,
      "categories": {
        "documentUploadCount": 1,
        "documentReviewCount": 0,
        "viewingActionCount": 0
      },
      "targets": [
        {
          "applicationId": "be46d33c-c376-4db7-be59-bed35b1a008e",
          "listingId": "11111111-1111-4111-8111-111111111111",
          "section": "DOCUMENTS",
          "requestId": "22222222-2222-4222-8222-222222222222"
        }
      ],
      "documentIndicators": [
        {
          "requestId": "22222222-2222-4222-8222-222222222222",
          "type": "SCHUFA",
          "customLabel": null,
          "status": "UPLOAD_REQUIRED"
        }
      ],
      "nextRevalidateAt": null
    }
  ],
  "pagination": {
    "offset": 0,
    "limit": 20,
    "totalApplications": 1,
    "hasMore": false
  }
}
```

Frontend integration: add `filter=actionable` to the topbar request for both roles,
render the returned grouped items using listingTitle/listingCity, documentIndicators,
categories and actionableUnreadMessageCount, and navigate with applicationId and
target section/resource IDs. Use pagination.hasMore for subsequent pages and
pagination.totalApplications for the grouped badge. Do not filter a page of `all`
applications or use totalPendingActions alone to detect an empty menu. This repository
contains the backend; the topbar consumer must adopt the explicit filter separately.
