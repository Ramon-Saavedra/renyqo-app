# API

## Optimized application reads

The additive overview, workspace and bounded history endpoints are documented in [Application read models](application-read-models.md). Other read-model collection envelopes remain `{ asOf, items, pagination, totalCount }`. `GET /api/v1/applicant/applications/overview` additionally returns collapsed listing representatives, optional `group` filtering, `counts` and card-level `rejectedAt` / `withdrawnAt`; see that document for selection, pagination and cursor rules. The intentional security correction excludes never-active exited applications from legacy provider application lists.

## Application attention

GET /api/v1/provider/applications/:applicationId/attention and GET /api/v1/applicant/applications/:applicationId/attention return audience-specific pendingActions, pendingActionCount, hasPendingAction, category totals, frontend-neutral navigation targets, document obligation indicators, historicalUnreadMessageCount, actionableUnreadMessageCount, nextRevalidateAt, conversation capabilities and asOf.

GET /api/v1/provider/attention, GET /api/v1/provider/listings/:listingId/attention and GET /api/v1/applicant/attention return full-scope totals, per-listing totals and compact application summaries. Each application summary item includes applicationId, listingId, listingTitle, listingCity and the same compact attention fields as other operational summaries. Totals include the same category counts and the earliest nextRevalidateAt. Pagination uses offset (default 0) and limit (default 20, maximum 100); pagination does not reduce totals. Operational summaries use actionableUnreadMessageCount exclusively. Unread messages are not included in pending-action categories.

See [Application attention](application-attention.md) for action targets, deterministic ordering, lifecycle/privacy rules and query boundaries. Authenticated applicant listing summaries and details, saved listing cards, provider active-application rows and provider overview cards include the same attention projection. Anonymous listing results set applicationAttention to null. No response contains a frontend URL.

## Application viewings

The complete application-scoped viewing API, DTO contracts, pagination, capabilities and derived next actions are documented in [Application Viewings](application-viewings.md#api). Provider and applicant routes are under `/api/v1/{provider|applicant}/applications/:applicationId/viewings`; there is no global viewing API.

Global prefix: `/api/v1`

State-changing requests (`POST`, `PUT`, `PATCH`, and `DELETE`) must send the session-bound token from `/api/v1/auth/csrf-token` in the `X-CSRF-Token` header. Session, CSRF, origin, and ownership rules are documented in [Security](security.md). Application status, queue, and rent rules are documented in [Application lifecycle](application-lifecycle.md).

## Health

| Method | Path             | Auth | Description                             |
| ------ | ---------------- | ---- | --------------------------------------- |
| `GET`  | `/api/v1/health` | No   | Liveness probe                          |
| `GET`  | `/api/v1/ready`  | No   | Readiness: PostgreSQL connectivity only |

## Auth

| Method | Path                           | Auth    | Description                                      |
| ------ | ------------------------------ | ------- | ------------------------------------------------ |
| `POST` | `/api/v1/auth/register`        | No      | Register as applicant or provider and set cookie |
| `POST` | `/api/v1/auth/login`           | No      | Login and set cookie                             |
| `POST` | `/api/v1/auth/forgot-password` | No      | Request password reset instructions              |
| `POST` | `/api/v1/auth/reset-password`  | No      | Reset password with a valid reset token          |
| `POST` | `/api/v1/auth/logout`          | Session | Logout and clear cookie                          |
| `GET`  | `/api/v1/auth/me`              | Session | Return current user without password hash        |
| `GET`  | `/api/v1/auth/csrf-token`      | No      | Return the session-bound CSRF token              |

Public registration only accepts `applicant` and `provider`.

Provider registration may also include optional identity fields:

- `providerType`: `private` or `company`
- `companyName`: required when `providerType` is `company`

If `providerType` is omitted, both `providerType` and `companyName` remain `null` for backwards compatibility. If `providerType` is `private`, `companyName` is stored as `null`.

Safe user responses from `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, and `GET /api/v1/auth/me` include `name`, `email`, `providerType`, and `companyName`, but never `passwordHash`.

Password recovery uses Amazon SES. `POST /api/v1/auth/forgot-password` always returns a neutral response whether the email exists or not. Reset tokens are generated securely, stored only as hashes, expire after 60 minutes, and are single-use. A successful reset updates the stored password hash and invalidates existing sessions.

## Me

| Method | Path                          | Auth    | Description                                                                 |
| ------ | ----------------------------- | ------- | --------------------------------------------------------------------------- |
| `GET`  | `/api/v1/me/onboarding-state` | Session | Return role-based onboarding state (explicit workspace for provider counts) |

For a provider without `x-workspace-id`, onboarding returns `{ "role": "provider", "nextStep": "select_workspace" }`; discover memberships through `GET /api/v1/provider/workspaces` and select explicitly, even for a single PERSONAL workspace. With a valid explicit selection, onboarding returns the selected authorized portfolio count state (`hasCreatedFirstListing`, `create_first_listing` / `dashboard`). No first workspace is inferred. Applicant onboarding remains `browse_listings`.

## Public Listing Discovery

These public endpoints return only PUBLISHED listings with a publication date. Registration is not required.

| Method | Path                   | Auth          | Description                                                           |
| ------ | ---------------------- | ------------- | --------------------------------------------------------------------- |
| `GET`  | `/api/v1/listings`     | Public (opt.) | Browse published listings with filters, sorting and cursor pagination |
| `GET`  | `/api/v1/listings/:id` | Public (opt.) | Get public detail for a published listing                             |

Authentication is optional. When a valid applicant session is present, listing responses include a `profileMatch` value calculated from the applicant profile and listing requirements. Anonymous requests and providers receive `profileMatch: "UNKNOWN"`.

For active applicants, both collection and detail responses expose application state:

- `hasApplied`: `true` when the applicant has a blocking application for the listing (`ACTIVE`, `WAITING`, `REJECTED`, or `ACCEPTED`); otherwise `false` (including no application or only `WITHDRAWN`)
- `applicationStatus`: the blocking application status, or `null` when there is no blocking application
- `publicReason`: authoritative rejection reason when `applicationStatus` is `REJECTED`; otherwise `null`
- `isSaved`: `true` when the authenticated active applicant has saved the listing; otherwise `false`. Anonymous requests, providers and non-active applicants always receive `false` without querying saved listings.

Supported query parameters for `GET /api/v1/listings`:

| Parameter       | Type    | Description                                                                                                                                                         |
| --------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query`         | string  | Free-text search over title, city, ZIP and district (ILIKE)                                                                                                         |
| `city`          | string  | Filter by city (case-insensitive)                                                                                                                                   |
| `minRent`       | number  | Minimum cold rent                                                                                                                                                   |
| `maxRent`       | number  | Maximum cold rent                                                                                                                                                   |
| `minRooms`      | number  | Minimum rooms                                                                                                                                                       |
| `maxRooms`      | number  | Maximum rooms                                                                                                                                                       |
| `minLivingArea` | number  | Minimum living area                                                                                                                                                 |
| `maxLivingArea` | number  | Maximum living area                                                                                                                                                 |
| `availableBy`   | string  | Filter to listings available on or before a date (YYYY-MM-DD). Interpreted in `Europe/Berlin`. Listings with `availableFrom = null` are excluded.                   |
| `sort`          | string  | Sort order: `newest` (default), `price-asc`, `price-desc`, `area-desc`                                                                                              |
| `onlyMatching`  | boolean | Requires an applicant session (`400` for anonymous, `403` for non-applicants). Filters canonical matching results in PostgreSQL; missing profiles yield no matches. |
| `petsPolicy`    | string  | Filter by pets policy: `ALLOWED`, `BY_ARRANGEMENT`, `NOT_ALLOWED`                                                                                                   |
| `limit`         | number  | Page size (default 20, max 50)                                                                                                                                      |
| `cursor`        | string  | Opaque cursor for next page                                                                                                                                         |

The response includes `total`, the exact count of filtered results before pagination. Total and page are calculated in a consistent Repeatable Read transaction.

Cursors are sort-specific: a cursor generated for one sort returns `400` when used with a different sort. Each cursor contains the active sort value plus `id` as a deterministic tie-breaker.

Collection response items include:

- `district`, `publishedAt`, `isNew` (true within the first 7 days after `publishedAt`, computed server-side per-request)
- `petsPolicy` at the item level
- `profileMatch`: `MATCH`, `MATCH_WITH_OBSERVATIONS`, `NO_MATCH`, `PROFILE_INCOMPLETE` or `UNKNOWN`
- `hasApplied`, `applicationStatus`, `publicReason` (see application state above)
- `isSaved` (see application state above)
- narrow public summary with `coverImage` containing only `secureUrl`
- never exposes `providerId`, `showExactAddress`, Cloudinary `publicId`, applicant profile values, eligibility reasons or warnings

Detail response (`ApplicantListingDetailDto`) includes `district`, `isNew`, `profileMatch`, `hasApplied`, `applicationStatus`, `publicReason` and `isSaved` at the top level. `requirements.petsPolicy` is preserved in the nested requirements object and is not duplicated at the top level.

Personalized responses (any request carrying a valid applicant session) use `Vary: Cookie` and `Cache-Control: private, no-store, must-revalidate` to prevent shared-cache leakage of applicant-specific data.

DRAFT, PAUSED, RETIRED and RENTED listings are not accessible through these endpoints.

## Provider Listings

Provider operational endpoints require an authenticated active User/session, an ACTIVE membership in an ACTIVE workspace, and an explicit `x-workspace-id` header. The header is only a selector; server-side membership and current listing participation establish authority. OWNER accesses the workspace portfolio; AGENT access is limited to listings currently assigned to that membership. A global provider User ID is not Listing ownership.

`GET /api/v1/provider/workspaces` requires authentication but no workspace header. It returns a deterministically workspace-ID-ordered array of `{ workspaceId, membershipId, role: "OWNER" | "AGENT", kind: "PERSONAL" | "ORGANIZATION" }` for only the session user's ACTIVE memberships in ACTIVE workspaces. Zero memberships returns `[]`; suspended/removed memberships, closing/closed workspaces and foreign members are omitted. These facts support explicit selection, not reusable authorization grants. Every operational request revalidates authority.

| Method  | Path                                     | Auth     | Description                                                               |
| ------- | ---------------------------------------- | -------- | ------------------------------------------------------------------------- |
| `GET`   | `/api/v1/provider/workspaces`            | Session  | Discover own ACTIVE membership/workspace selectors                        |
| `POST`  | `/api/v1/provider/listings`              | Provider | Protected creation with commandId and workspace quota                     |
| `GET`   | `/api/v1/provider/listings`              | Provider | Get the authorized non-RETIRED workspace portfolio                        |
| `GET`   | `/api/v1/provider/listings/:id`          | Provider | Get one authorized workspace listing                                      |
| `PATCH` | `/api/v1/provider/listings/:id`          | Provider | Update an authorized workspace listing                                    |
| `PATCH` | `/api/v1/provider/listings/:id/position` | Provider | Move an authorized workspace listing to a position in the workspace order |
| `PATCH` | `/api/v1/provider/listings/:id/publish`  | Provider | Publish an authorized draft                                               |
| `PATCH` | `/api/v1/provider/listings/:id/draft`    | Provider | Move a published or paused listing back to draft                          |
| `PATCH` | `/api/v1/provider/listings/:id/pause`    | Provider | Pause an authorized published listing                                     |
| `PATCH` | `/api/v1/provider/listings/:id/resume`   | Provider | Resume an authorized paused listing                                       |
| `PATCH` | `/api/v1/provider/listings/:id/retire`   | Provider | Retire an authorized draft, published, paused, or rented listing          |
| `PATCH` | `/api/v1/provider/listings/:id/rent`     | Provider | Mark a published or paused listing as rented                              |

`GET /api/v1/provider/listings/:id/active-applications` is documented under [Applications](#applications).

`GET /api/v1/provider/listings` returns authorized non-RETIRED listings in the explicitly selected workspace, ordered by `displayOrder` ascending and then `id` ascending. Each item includes its `displayOrder` and `activeApplicationsCount`: the authoritative number of applications with status `ACTIVE` for that listing (expected domain `0`–`5`). WAITING and other non-ACTIVE statuses are not counted. The response does not expose applicant identities, profiles, or raw Prisma `_count` objects. After a successful position update or listing creation, the workspace's active `displayOrder` values are the contiguous ranks `1..N`.

`PATCH /api/v1/provider/listings/:id/position` accepts `{ "position": 1 }`. `position` is the visible rank of that listing among the workspace's non-RETIRED listings, from `1` through its non-RETIRED listing count. It is not a raw `displayOrder` assignment. The move rewrites the workspace's active `displayOrder` values to the contiguous ranks `1..N` in one serializable transaction, and the response returns the moved listing. A move that leaves the listing at its current visible rank still compacts any gaps. Ordering changes require OWNER. New listings append at the visible end of workspace order. RETIRED listings have null `displayOrder`, release their active position and are excluded from the operational portfolio; retirement compacts the remaining ranks transactionally.

Required property fields to publish: `street`, `zip`, `city`, `livingArea`, `rooms`, `bedrooms`, `coldRent`, `availableFrom`. A final `title` is also required; the frontend sends either its Provider override or its deterministic auto-title.

Listing lifecycle transitions are guarded. A caller without current workspace/listing authority receives `404`. Any other source state receives `409`. Publish still returns `422` with `missingFields` when a draft is incomplete.

| Action  | Allowed sources                          | Effect on `publishedAt`                                      |
| ------- | ---------------------------------------- | ------------------------------------------------------------ |
| Publish | `DRAFT`                                  | Set only when it is null. A later publish keeps the original |
| Draft   | `PUBLISHED`, `PAUSED`                    | Preserved                                                    |
| Pause   | `PUBLISHED`                              | Preserved                                                    |
| Resume  | `PAUSED`                                 | Preserved                                                    |
| Retire  | `DRAFT`, `PUBLISHED`, `PAUSED`, `RENTED` | Preserved                                                    |
| Rent    | `PUBLISHED`, `PAUSED`                    | Preserved                                                    |

`RETIRED` is irreversible; `RENTED` permits only retirement. Repeating an action, including a second retirement, returns `409`. Pause hides the listing from applicant discovery and blocks new applications. Existing applications, conversations, documents, and viewings stay in place and follow their current state rules. Resume returns the same listing to `PUBLISHED` without refreshing `publishedAt`.

`POST /api/v1/provider/listings` requires a UUID `commandId` and enforces current workspace capacity transactionally. Same-input replay does not acquire another slot. See [plans and capacity](provider-entitlements.md) for the creation, projection and development-only activation contracts.

Provider detail/mutation DTOs expose only their explicit presentation, requirement, lifecycle timestamp and workspace/creator/responsibility/revision fields. Internal `assignmentSequence`, criteria revision/evidence and raw Prisma fields are excluded. Portfolio responses additionally expose `displayOrder` and `activeApplicationsCount`.

## Listing responsibility and transfer requests

All routes below require a current authenticated User/session, an ACTIVE membership in an ACTIVE workspace and explicit `x-workspace-id`. The header is only a selector; current server-side authority and same-workspace eligibility are revalidated. Responsibility does not grant authority independently of membership/User status.

| Method  | Path                                                     | Authority                                                                         |
| ------- | -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `PATCH` | `/api/v1/provider/listings/:id/responsibility`           | OWNER direct reassignment to an eligible ACTIVE same-workspace member             |
| `POST`  | `/api/v1/provider/listings/:id/transfer-requests`        | Current responsible ACTIVE AGENT requests an eligible ACTIVE same-workspace AGENT |
| `POST`  | `/api/v1/provider/listing-transfer-requests/:id/approve` | OWNER approves and applies responsibility atomically                              |
| `POST`  | `/api/v1/provider/listing-transfer-requests/:id/reject`  | OWNER rejects without changing responsibility                                     |
| `POST`  | `/api/v1/provider/listing-transfer-requests/:id/cancel`  | Source AGENT cancels its pending request                                          |

Reassignment accepts `{ targetMembershipId, expectedListingRevision, commandId }`: member and command IDs are UUIDs; the expected revision is an optimistic precondition against the public Listing `revision`. Transfer creation accepts those inputs plus an ISO-8601 `expiresAt`. The three decision routes need no body. The caller-supplied command ID supports request retry identity; it is not a response field. Target acceptance is not required. No implicit cross-workspace reassignment is supported.

Responsibility reassignment returns HTTP `200` with exactly:

```json
{
  "listingId": "uuid",
  "workspaceId": "uuid",
  "responsibleMembershipId": "uuid",
  "revision": 2
}
```

Assigning the already responsible member with a current revision returns the same shape without advancing revision or creating assignment evidence. Authorization and revision checks still apply to a no-op.

Transfer creation and approve/reject/cancel return HTTP `201` with exactly:

```json
{
  "id": "uuid",
  "listingId": "uuid",
  "workspaceId": "uuid",
  "status": "REQUESTED",
  "sourceMembershipId": "uuid",
  "targetMembershipId": "uuid",
  "expiresAt": "2027-01-01T12:00:00.000Z",
  "createdAt": "2027-01-01T11:00:00.000Z"
}
```

Statuses are uppercase `REQUESTED`, `APPROVED`, `REJECTED`, `CANCELLED` or `EXPIRED`; timestamps are ISO-8601 UTC strings. An identical pending creation retry returns the same business response and request identity. Terminal requests cannot complete twice. Expired/stale authority or resource bindings cannot be approved. Responses expose no SQL field names, assignment sequence, stored authority/member epochs, command/correlation IDs or other internal evidence. Existing not-found/forbidden rules and explicit workspace selection apply to every action.

## AI-Assisted Listing Extraction

Authenticated Providers can request suggestions from free text, a PDF/Exposé, or an audio recording. These endpoints only return a partial, backend-validated prefill; they never create, update, or publish a listing.

| Method | Path                                             | Auth     | Description                                      |
| ------ | ------------------------------------------------ | -------- | ------------------------------------------------ |
| `POST` | `/api/v1/provider/listings/ai-extractions/text`  | Provider | Extract listing fields from JSON text            |
| `POST` | `/api/v1/provider/listings/ai-extractions/pdf`   | Provider | Extract listing fields from a PDF upload         |
| `POST` | `/api/v1/provider/listings/ai-extractions/audio` | Provider | Transcribe and extract listing fields from audio |

`text` accepts `{ "text": "..." }` with a maximum length of 20,000 characters. PDF and audio use `multipart/form-data` with the `file` field. PDF is limited to 10 MB; audio is limited to 25 MB and accepts `audio/mpeg`, `audio/mp4`, `audio/x-m4a`, `audio/wav`, and `audio/webm`.

All responses use this shape:

```json
{
  "values": { "city": "Berlin", "coldRent": 1200 },
  "requiredMissingFields": ["street", "zip", "city"],
  "recommendedMissingFields": ["petsPolicy"],
  "inconsistencies": [],
  "warnings": []
}
```

Only present extracted values are validated. Invalid extracted values are omitted from `values` and reported in `inconsistencies`; required and recommended missing fields are calculated deterministically by the backend. Titles are extracted only when explicitly present and are never generated by OpenAI. The normal Provider-controlled save and publish flow remains authoritative.

The field-level semantic specification is sent to OpenAI for text, PDF, and transcribed audio. Text and audio transcripts additionally use a narrow deterministic backend normalizer for unambiguous German living-area units and availability dates. A disagreement between deterministic evidence and an AI value is returned as an inconsistency; ambiguous dates are omitted and returned as warnings. Immediate availability uses the current `Europe/Berlin` date supplied by the backend.

Files are processed in memory only. They are not stored on disk, in PostgreSQL, or in Cloudinary. The OpenAI Responses calls explicitly use `store: false`; PDF files are sent directly as request input and do not use the OpenAI Files API. OpenAI still processes submitted text, PDF, audio, and property data as a third party. Its default abuse-monitoring logs may retain customer content for up to 30 days, subject to OpenAI account data controls and exceptional safety review of flagged file inputs.

Upload validation checks the declared MIME type, configured size limit, and expected container structure before content is sent to OpenAI. This is a defensive format check, not malware scanning.

AI extraction uses in-memory rate-limit counters keyed by the authenticated Provider ID. The configured limits apply per process instance, not globally across multiple replicas. Use a shared throttler storage before relying on these limits in a multi-replica deployment.

Run live Listing AI evals explicitly with `npm run eval:listing-assistance`. This command uses the configured OpenAI API and may incur cost. The eval corpus covers text and post-transcription inputs; standard CI tests use typed stubs and do not call OpenAI.

Production OpenAI model snapshot policy is documented in [Database](database.md#environment-variables).

## Listing Images

Listing image uploads are stored in Cloudinary and persisted as listing image metadata in PostgreSQL.
In development, the API can start without Cloudinary credentials. Uploading images still requires the three Cloudinary credential variables; otherwise the upload endpoint returns `503`.

| Method   | Path                                                   | Auth     | Description                                                    |
| -------- | ------------------------------------------------------ | -------- | -------------------------------------------------------------- |
| `POST`   | `/api/v1/provider/listings/:listingId/images`          | Provider | Upload an additional image for an authorized workspace listing |
| `GET`    | `/api/v1/provider/listings/:listingId/images`          | Provider | Get the images of an authorized workspace listing              |
| `PATCH`  | `/api/v1/provider/listings/:listingId/images/order`    | Provider | Reorder the images of an authorized workspace listing          |
| `DELETE` | `/api/v1/provider/listings/:listingId/images/:imageId` | Provider | Delete one image of an authorized workspace listing            |

Request format:

- `Content-Type`: `multipart/form-data`
- File field: `file`
- Allowed MIME types: `image/jpeg`, `image/png`, `image/webp`
- Maximum file size: `10 MB`

Example:

```bash
curl -X POST http://localhost:3000/api/v1/provider/listings/<listing-id>/images \
  -H "Cookie: sid=<session-cookie>" \
  -H "x-workspace-id: <workspace-id>" \
  -F "file=@/path/to/photo.jpg"
```

Response:

```json
{
  "id": "00000000-0000-4000-8000-000000000003",
  "listingId": "00000000-0000-4000-8000-000000000002",
  "secureUrl": "https://res.cloudinary.com/example/image/upload/abc.jpg",
  "position": 0,
  "isCover": true,
  "createdAt": "2026-07-06T10:00:00.000Z"
}
```

`GET /api/v1/provider/listings/:listingId/images` returns the images ordered by `position`:

```json
[
  {
    "id": "00000000-0000-4000-8000-000000000003",
    "secureUrl": "https://res.cloudinary.com/example/image/upload/abc.jpg",
    "position": 0,
    "isCover": true
  }
]
```

`GET /api/v1/provider/listings/:id` includes the same `images` array in the listing detail response.

`PATCH /api/v1/provider/listings/:listingId/images/order` accepts `{ "imageIds": ["..."] }` and requires the complete current image set: duplicated, missing or foreign image IDs are rejected with `400`. It returns the reordered images.

`DELETE /api/v1/provider/listings/:listingId/images/:imageId` removes the image record and compacts the remaining positions in one transaction, then deletes the Cloudinary asset, and returns `204`. If the database transaction fails, the Cloudinary asset is kept untouched; if the Cloudinary deletion fails afterwards, the failure is logged and the image stays removed.

After every delete or reorder, the image at `position` `0` becomes the only cover and the listing `photos` array is kept in sync for existing consumers. `ListingImage` records are the authoritative source for listing images.

## Applications

| Method   | Path                                                     | Auth      | Description                                                           |
| -------- | -------------------------------------------------------- | --------- | --------------------------------------------------------------------- |
| `GET`    | `/api/v1/listings/:id/eligibility`                       | Applicant | Read generic eligibility for the current applicant                    |
| `GET`    | `/api/v1/applicant/applications/:id/profile-eligibility` | Applicant | Read owned application initial/latest assessment summaries            |
| `POST`   | `/api/v1/listings/:id/apply`                             | Applicant | Apply to a published listing                                          |
| `GET`    | `/api/v1/applicant/applications`                         | Applicant | Get applications submitted by the current applicant                   |
| `DELETE` | `/api/v1/applicant/applications/:id`                     | Applicant | Withdraw one owned application                                        |
| `GET`    | `/api/v1/provider/applications`                          | Provider  | Get applications across provider listings                             |
| `GET`    | `/api/v1/provider/listings/:id/applications`             | Provider  | Get applications for an authorized workspace listing                  |
| `GET`    | `/api/v1/provider/listings/:id/active-applications`      | Provider  | Get ACTIVE applications with provider-safe applicant summaries        |
| `GET`    | `/api/v1/provider/listings/:id/exited-applications`      | Provider  | Get REJECTED and WITHDRAWN applications that were previously ACTIVE   |
| `GET`    | `/api/v1/provider/listings/:id/waiting-count`            | Provider  | Get the waiting application count for an authorized workspace listing |
| `PATCH`  | `/api/v1/provider/applications/:id/reject`               | Provider  | Reject one owned ACTIVE application                                   |
| `PATCH`  | `/api/v1/provider/applications/:id/restore`              | Provider  | Restore one owned REJECTED + NOT_SELECTED application                 |

`GET /api/v1/provider/listings/:id/active-applications` returns at most five `ACTIVE` applications for an authorized workspace listing, ordered internally by `activeAt` ascending with `id` ascending as the deterministic tie-breaker. Legacy `ACTIVE` applications with a missing `activeAt` are backfilled from `createdAt` by migration; non-`ACTIVE` applications are not backfilled. Each item contains only `id`, `listingId`, `status`, `activeAt`, and a nested `applicant` summary with `name`, nullable `peopleCount`, and the nullable Phase 1 `introduction`. The introduction is trimmed plain text with a maximum of 250 characters; legacy profiles may return `null` until the applicant updates their profile. It never includes `WAITING` applications, applicant identifiers, email, household income, income proof, SCHUFA, household breakdowns, pets, smoking, rejection metadata, `queueOrder`, password hashes, or unrelated user fields.

`GET /api/v1/provider/listings/:id/exited-applications` returns currently exited applicants for an authorized workspace listing. It shares the recent-exit projection with provider application and listing overviews. Any current `ACTIVE` or `WAITING` attempt excludes that applicant/listing pair. The newest attempt is selected by `createdAt` descending then `id` descending before terminal filtering; only `REJECTED` or `WITHDRAWN` attempts with verified previous ACTIVE participation for that listing qualify. Older attempts never reappear. Never-active applicants remain hidden. Existing lifecycle activities and provider events establish the latest exit and prior ACTIVE entry, including restoration to WAITING followed by withdrawal. Status-specific row dates provide fallback only when transition history is absent; incomplete or contradictory history is omitted. The response is `{ items: ProviderExitedApplicationResponseDto[], totalCount: number }`. Counts represent qualifying applicant/listing pairs; at most five cards are selected afterward, ordered by projected `exitedAt` descending then application ID descending. Each item contains `id`, `listingId`, `applicantName`, nullable `peopleCount` and `introduction`, `status`, `publicReason`, `activeAt`, `exitedAt`, and authoritative `canRestore`. `activeAt` is the latest verified ACTIVE entry for the pair before this exit. Withdrawn and system-rejected items are non-restorable. Provider `NOT_SELECTED` restoration additionally requires current eligibility, a published listing and the existing 60-second throttle; the mutation still revalidates transactionally. Reads use RepeatableRead snapshots. The endpoint never exposes applicant identifiers, email, income, eligibility facts, document availability, queue position, secrets, or unrelated profile fields. Application history and all capacity/queue rules remain unchanged.

`GET /api/v1/listings/:id/eligibility` is read-only, takes no body, and returns `{ canApply, result, evaluatedAt }`. `result` is `MATCH`, `NO_MATCH`, `MATCH_WITH_OBSERVATIONS` or `INSUFFICIENT_INFORMATION`; `canApply` is true only for the two matching results. It describes profile prequalification, not permission to submit regardless of admission history. Applicant responses omit internal reasons, warnings, checks, evaluated facts and private thresholds. An eligibility-blocked apply returns HTTP 422 with `message: "Applicant is not eligible for this listing"`, `code: "APPLICANT_NOT_ELIGIBLE"`, `canApply: false`, `result` and `evaluatedAt`. Provider-authorized restoration errors retain their existing detailed contract.

Personalized listing summary/detail `profileMatch` supports `MATCH_WITH_OBSERVATIONS` alongside `MATCH` and `NO_MATCH`; insufficient information maps to `PROFILE_INCOMPLETE`, while anonymous/non-applicant matching remains `UNKNOWN`. `onlyMatching` uses the same hard-rule eligibility semantics, including observational document declarations. It requires an applicant session but does not impose a separate blanket profile-completeness gate; a missing profile yields no matching listings. Admission remains a separate projection. See [eligibility authority](application-lifecycle.md#eligibility-authority).

`GET /api/v1/applicant/applications/:id/profile-eligibility` is an authenticated, applicant-only, owner-only read. It returns `applicationId`, `initial`, `current`, `currentAssessmentIsCurrent` and `currentMismatch`. Each assessment summary is either `{ status: "UNKNOWN" }` or `{ status: "RECORDED", result, evaluatedAt, revision }`. `initial` is the immutable application-time assessment; `current` is the latest recorded assessment, which is not necessarily fresh. Legacy initial history remains UNKNOWN after later reassessment. Freshness requires matching current criteria revision, evaluator version and currently evaluated facts. `currentMismatch` is true only for a fresh `NO_MATCH`, false for other fresh results, and null when no fresh assessment exists. Reads neither persist nor reconstruct assessments. Internal facts, criteria thresholds, checks and reason codes are omitted. Unauthenticated requests return 401, providers return 403, and missing or foreign application IDs return 404.

`GET /api/v1/applicant/applications` returns every application row submitted by the current applicant, ordered by `createdAt` descending (newest first). Because re-applying after withdrawal creates a new row, the response may legitimately contain multiple rows with the same `listingId`. The frontend should treat the most recent row for a given listing as the current application state; if that row is `ACTIVE` or `WAITING` it is the live application, otherwise the listing has no live application. The response never exposes queue position, provider identity, private address, internal eligibility data or provider comments.

Apply, withdraw, reject, restore, rent, waiting-queue, and terminal-state rules are documented in [Application lifecycle](application-lifecycle.md).

## Applicant Listing Actions

Authenticated active applicants can save listings and report published listings. These actions never modify listing status and do not expose reporter identity.

| Method   | Path                                           | Auth      | Description                           |
| -------- | ---------------------------------------------- | --------- | ------------------------------------- |
| `PUT`    | `/api/v1/applicant/listings/:listingId/saved`  | Applicant | Save a published listing (idempotent) |
| `DELETE` | `/api/v1/applicant/listings/:listingId/saved`  | Applicant | Remove a saved listing (idempotent)   |
| `GET`    | `/api/v1/applicant/saved-listings`             | Applicant | List saved published listings         |
| `POST`   | `/api/v1/applicant/listings/:listingId/report` | Applicant | Report a published listing            |

Saving requires a publicly available published listing. Unsaving is idempotent and does not require the listing to remain published. `PUT` and `DELETE` return `{ saved: boolean, savedAt: string | null }`.

`GET /api/v1/applicant/saved-listings` returns the authenticated active applicant's saved listings as the same applicant-safe summary contract used by discovery (`items`, `nextCursor`, `total`). Results include only published listings; saved rows for paused, retired or rented listings remain persisted but are omitted from the response. Items are ordered by newest save first. Every returned item has `isSaved: true`. Cursor pagination uses `limit` (default `20`, max `50`) and optional `cursor`.

`POST /api/v1/applicant/listings/:listingId/report` accepts `reason` (`MISLEADING_INFO`, `SCAM_OR_FRAUD`, `DISCRIMINATION`, `INAPPROPRIATE_CONTENT`, `DUPLICATE_OR_SPAM`, `OTHER`) and optional `detail` (max 500 characters, trimmed; empty becomes `null`). `OTHER` requires a non-empty `detail`. One report per applicant and listing; duplicates return `409`. The response exposes only `id`, `listingId`, `reason` and `createdAt`.

Report rate limit: five reports per hour per authenticated applicant (`429`, `code: "LISTING_REPORT_RATE_LIMITED"`). The in-memory throttler storage applies per backend process.

## Applicant Profile

| Method  | Path                        | Auth      | Description                                    |
| ------- | --------------------------- | --------- | ---------------------------------------------- |
| `GET`   | `/api/v1/applicant/profile` | Applicant | Get the applicant profile, or `404` if missing |
| `PATCH` | `/api/v1/applicant/profile` | Applicant | Create or update the applicant profile         |

**PATCH contract:**

- Omitted fields retain their existing value.
- `null` explicitly clears a field.
- `introduction` is required when creating a profile and when updating a legacy profile whose introduction is `null`.
- `introduction` must be trimmed, non-empty, plain text, and no longer than 250 characters. It cannot be cleared with `null`.
- An empty body returns `400`.
- `peopleCount` is read-only and derived by the backend; submitting it returns `400`.

**Household invariant:**

`adultsCount` and `childrenCount` must be provided together or neither. When both are present, `peopleCount` is calculated as `adultsCount + childrenCount`. The database enforces this with a `CHECK` constraint, and the service validates merged state inside a Serializable transaction with retries. See [Database](database.md).

**Response:**

Both `GET` and `PATCH` return only business fields:

```text
householdNetIncome, incomeProofAvailable, schufaAvailable,
peopleCount, adultsCount, childrenCount,
hasPets, isSmoker, introduction
```

During the Phase 1 migration, `introduction` may be `null` for legacy profiles. New profiles and updated legacy profiles always persist a real introduction. Internal identifiers and timestamps are not exposed.

## Application conversations

All routes below use the `/api/v1` prefix, session authentication, the corresponding role guard and application ownership checks. Replace `{audience}` with `provider` or `applicant`. There is no global conversation list or standalone conversation creation endpoint.

| Method | Route                                                           | Input                                                          | Response                          |
| ------ | --------------------------------------------------------------- | -------------------------------------------------------------- | --------------------------------- |
| GET    | `/{audience}/applications/:applicationId/conversation/summary`  | UUID v4 application ID                                         | Conversation summary              |
| GET    | `/{audience}/applications/:applicationId/conversation`          | `afterSequence` (default 0), `limit` (default 50, maximum 100) | Summary plus ordered message page |
| POST   | `/{audience}/applications/:applicationId/conversation/messages` | `{ "body": "Plain text" }`                                     | Created message, HTTP 201         |
| PATCH  | `/{audience}/applications/:applicationId/conversation/read`     | `{ "throughSequence": 3 }`                                     | Read acknowledgement              |

Summary fields are `applicationId`, nullable `conversationId` and `openedAt`, `hasMessages`, `applicantRepliesEnabled`, `canCurrentUserSend`, `canCurrentUserManageApplicantReplies`, nullable `sendBlockReason`, `unreadCount`, and nullable `lastMessage`. Provider summaries also include `pendingPersonalReviewCount` and nullable `personalThroughSequence`. `hasMessages` describes history only. The shared policy returns `LIFECYCLE_READ_ONLY` before `APPLICANT_REPLIES_DISABLED` when sending is blocked.

`PATCH /provider/applications/:applicationId/conversation/applicant-replies` accepts a strict boolean `{ "applicantRepliesEnabled": true }` and returns authoritative capabilities. Repeating a desired state is idempotent and produces no duplicate activity. Only an owning provider in an ACTIVE application with a PUBLISHED or PAUSED listing may change it. Provider sending is independent of this permission; applicant sending requires it. Permission changes create activities only on actual transitions. Conversation creation may occur before any message. Existing conversations migrate disabled, preserving all messages and reads. Same-application restoration preserves permission; new attempts start disabled.

Detail adds `messages`, `hasMore`, and nullable `nextAfterSequence`. Messages are ordered by per-conversation `sequence`, independent of timestamp ties. Use `nextAfterSequence` as `afterSequence` for the next page. Reading a page does not mark messages as read.

Applicant-facing messages expose only `id`, `sequence`, `senderType`, `body`, `createdAt`, and nullable `readAt`. The last message includes its timestamp and sender side; no user IDs, member snapshots, reader identity or personal cursors are returned. Enum values are stable uppercase API values; labels are translated by the frontend.

`unreadCount` is the primary incoming counter: Applicant messages with `readAt` null for a provider, and provider messages with `readAt` null for an applicant. Provider `pendingPersonalReviewCount` counts Applicant messages already acknowledged by the agency whose sequence is above the current member's cursor. An absent cursor counts as no personal acknowledgement. Provider messages increment neither provider-side counter. `personalThroughSequence` is the current member's cursor, or null when that member has never advanced it. Pending personal review is not part of attention, topbar or actionable unread totals. Those totals keep using `unreadCount`.

Authorized provider message projections additionally expose historical `sender` for PROVIDER messages and, once `readAt` is set, historical `firstReader` for APPLICANT messages. Each is `{ state: "CAPTURED", snapshot: MemberActorSnapshotV1 }` or `{ state: "LEGACY_UNSNAPSHOTTED", snapshot: null }`. A null first reader means the acknowledgement predates reader evidence; it is not inferred. This includes summary `lastMessage`. Identity is server-derived and cannot be supplied on send or read. Applicant projections omit both objects. The semantics are defined in [Team messaging](team-messaging.md).

`markedCount` is the number of messages whose agency `readAt` changed from null on this request. Repeating a cutoff, or a cutoff that only advances the caller's personal cursor, returns `markedCount: 0`. Provider responses also return `personalThroughSequence` after the monotonic update and `personalAcknowledgedCount`, the Applicant messages newly covered by that cursor. Applicant responses contain only `markedCount`. A personal acknowledgement does not emit another Applicant `conversation.read.advanced` event.

Bodies are trimmed and limited to 1–4000 characters. Angle brackets and control characters other than tabs and line breaks are rejected. HTML, attachments, documents, unknown request fields, and whitespace-only messages are rejected with HTTP 400. Clients must render body content as text, without HTML parsing or entity decoding. Non-string bodies are rejected even when implicit conversion is enabled globally.

Mark-as-read updates only unread incoming messages through the supplied positive sequence. A cutoff beyond the latest message is HTTP 400. Repeating a cutoff is idempotent. A closed conversation returns `markedCount: 0`. The cutoff prevents a read acknowledgement from marking messages that arrive after the client-observed sequence.

Unauthorized sessions receive HTTP 401, wrong roles HTTP 403, and ownership failures/hidden WAITING applications HTTP 404. Permission-disabled or inactive-process sends receive HTTP 409. Provider reads require an authorized workspace listing and an application that is ACTIVE or was previously active; WAITING always returns HTTP 404, including restored WAITING applications with old conversation history. Applicants can read only their own application history.

If a provider message creates the conversation, creation, `CONVERSATION_OPENED`, and `MESSAGE_SENT` commit atomically. Enabling replies may create an empty conversation first. Later messages each record `MESSAGE_SENT`. Activity payloads contain no message bodies. Neither uploads nor notifications are part of this phase.

Attention aggregates support optional `filter=all|actionable` (default `all`). For topbar menus use `filter=actionable`: applications with pending obligations or actionable unread messages are selected before pagination. `pagination.totalApplications` counts matching grouped applications; obligation and message totals remain separate. The same filter applies to applicant, provider and provider listing attention. See [topbar contract and example](application-attention.md#topbar-actionable-pagination) for ordering, counts and frontend integration.

## Verification requirement workflow

Provider commands use `POST /api/v1/provider/applications/:applicationId/verification-commands` with a required `Idempotency-Key` and a REQUEST, CANCEL, REPLACE or DECIDE body. Lifecycle results and decision results are the committed operation and replay durably. DECIDE does not advance verification scope. Requirement reads also expose the derived application verification state. Provider reads include the current decision and its internal reason; applicant reads expose only the coarse requirement state. `reviewedAt` remains file acknowledgement, not a business decision. Rental selection does not require verification. Existing document upload/content/review and legacy request routes remain compatible. See [Application documents](application-documents.md#verification-workflow-api) for DTOs, pagination, error semantics and the replay/current-state distinction.

Document metadata/list and legacy command-result capabilities are database-derived hints, without live S3 probes. `canDownload` is subject to actor permissions and AVAILABLE state; actual content access reauthorizes and checks the exact version, CLEAN scan evidence and metadata. Storage failures return sanitized 503. `canReview` follows the existing database acknowledgement policy and does not depend on S3 availability; attention counts remain domain-derived.
