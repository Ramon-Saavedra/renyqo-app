# Security

Socket transport security, session revocation, origin admission and delivery privacy are documented in [Realtime security](realtime-security.md). Realtime is disabled by default; HTTP remains authoritative.

## Viewing privacy

Application viewings use role guards, ownership checks and the existing provider visibility policy: current WAITING and never-active hidden applications are not found. Authorization and lifecycle gates precede idempotent replay. Viewing identifiers are always scoped to their application. Safe DTOs exclude profile data and internal request hashes. Notes, change requests and correction reasons are length-limited plain text; clients must render them without HTML parsing. Activity metadata contains only safe identifiers, timestamps and revisions. See [Application Viewings](application-viewings.md).

Security is a priority. We follow secure backend practices, validate all inputs, hash passwords, and never store or expose secrets.

Public registration only accepts `applicant` and `provider`. Responses from `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, and `GET /api/v1/auth/me` never include `passwordHash`.

**Registration email enumeration (intentional):** `POST /api/v1/auth/register` returns `409` with `Email already in use` when the normalized email is taken. This aids support and sign-in guidance but allows guessing registered addresses. Password recovery and login responses remain neutral (`Invalid credentials`, neutral forgot-password copy). Rate limits apply per IP and per normalized email to throttle bulk enumeration.

Authentication abuse limits use a bounded, process-local store (10,000 buckets,
failing closed at capacity). Login permits 30 attempts/IP and 20/account per
15 minutes; registration and recovery permit 10/IP and 5/account per hour;
password reset permits 30/IP per hour. Blocked requests return 429,
`AUTH_RATE_LIMITED` and `Retry-After`. Account keys use canonical email addresses
without storing them in plaintext. Expired blocks release capacity; application
shutdown clears timers. Separate API replicas do not share these counters, so
deployment-level abuse controls remain necessary. Production assumes one trusted
proxy hop; that proxy must overwrite client-supplied forwarding headers and direct
untrusted access to the API must be prevented.

Workflow E2E fixtures override only `AuthAbuseThrottlerGuard` through
`test/e2e-workflow-testing-module.ts` to avoid exhausting shared loopback quotas.
The dedicated `auth-http-security.e2e-spec.ts` uses the real guard/storage; action
throttling, authorization and workflow assertions remain enabled. Production has
no environment flag that disables authentication abuse protection.

## Session authentication

The API uses session authentication with `express-session`, `connect-pg-simple`, `passport`, and `passport-local`. Passwords are hashed with `bcrypt` and are never stored in plain text.

`SESSION_SECRET` is required and must be at least 32 characters. `FRONTEND_URL` is required in production. It is the allowed frontend origin for CORS and CSRF Origin/Referer validation. Production bootstrap fails if it is unset.

A successful password reset updates the stored password hash and invalidates existing sessions. Reset-token storage, expiry, and the forgot-password response are documented in [API](api.md#auth).

## HTTP security headers

The API sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` disabling sensitive device APIs, and a restrictive JSON `Content-Security-Policy` (`default-src 'none'; frame-ancestors 'none'`). When production is configured with an `https://` `FRONTEND_URL`, responses also include `Strict-Transport-Security` with a one-year max age. TLS termination at the gateway or load balancer must preserve HTTPS semantics before the API enables HSTS.

## CSRF and origin handling

State-changing requests (`POST`, `PUT`, `PATCH`, and `DELETE`) must send the session-bound token from `/api/v1/auth/csrf-token` in the `X-CSRF-Token` header. The backend also validates `Origin`, or `Referer` when `Origin` is absent, against `FRONTEND_URL`. The frontend may refresh and retry once only for a `403` response with `code: "CSRF_TOKEN_INVALID"`; it must not retry `CSRF_ORIGIN_INVALID` or authorization `403` responses.

## Authorization and ownership

Provider operational endpoints require a current authenticated active User/session, explicit `x-workspace-id` selection and an ACTIVE membership in an ACTIVE workspace. The header is only a selector. OWNER accesses workspace listings; AGENT requires current Listing responsibility. `GET /api/v1/provider/workspaces` exposes only the session user's ACTIVE membership/workspace selectors through a narrow read-only helper; it grants no reusable authority. Base Listing access remains tenant-scoped under FORCE RLS, and public discovery uses an allowlisted public projection.

`PATCH /api/v1/provider/applications/:id/reject` and `PATCH /api/v1/provider/applications/:id/restore` require current workspace/listing participation. Authorized workspace participants get `404` for foreign or missing applications. `WAITING` applications are not visible to the provider and return `404` on reject.

`DELETE /api/v1/applicant/applications/:id` can be used only by the owning applicant. Ownership is enforced before an `ACTIVE` slot is released.

Public listing discovery never exposes `providerId`, `showExactAddress`, Cloudinary `publicId`, applicant profile values, eligibility reasons or warnings. Saved-listing and report actions do not expose reporter identity.

## Personalized listing responses

Personalized listing responses use `Vary: Cookie` and `Cache-Control: private, no-store, must-revalidate` to prevent shared-cache leakage of applicant-specific data. See [API](api.md#public-listing-discovery).

## Production edge deployment and trust proxy

In production the API enables Express `trust proxy` with value `1` (exactly one trusted reverse-proxy hop). Rate limiting and security-link traffic use `req.ip` in that mode so the client address reflects the value set by the ingress proxy, not arbitrary `X-Forwarded-For` chains from the Internet.

**Deployment requirements:**

- Terminate TLS at a reverse proxy or load balancer and forward HTTP to the API over a private network path.
- Do **not** expose the API listener on the public internet. Only the proxy tier may reach the API port. If browsers or untrusted networks could connect directly while `trust proxy` is enabled, clients could supply forged forwarded headers and skew IP-based limits.
- Configure the proxy to append or set the client IP for the single trusted hop (for example `X-Forwarded-For` / `Forwarded` handling appropriate to your platform) and strip client-originated spoof headers at the edge.
- Keep `FRONTEND_URL` aligned with the browser-facing site origin; CORS and CSRF Origin/Referer checks remain authoritative regardless of proxy configuration.

Non-production environments leave `trust proxy` disabled; forwarded headers are ignored and `remoteAddress` is used instead.

## Rate limits

Configured and documented rate limits use in-memory storage per backend process unless a shared throttler storage is configured:

- Authentication abuse (`POST /api/v1/auth/login`, `register`, `forgot-password`, `reset-password`): independent IP and normalized-email buckets per route class. Responses return `429` with `code: "AUTH_RATE_LIMITED"` and `Retry-After`. Limits are per backend process; configure shared throttler storage before horizontal scaling. Trusted client IP derivation honours Express `trust proxy` in production only; forwarded headers are ignored when proxy trust is disabled.
- Shared in-memory limiter storage (`InMemoryRateLimitStorage`) enforces a hard cap of **10,000** distinct bucket keys per process. Expired buckets are evicted on demand; when the cap is reached and no expired entries remain, new keys fail closed (`429` / blocked) until capacity frees up. Account buckets use the same store; each lockout window expires independently and does not accumulate permanent bans across cycles.
- Security-link traffic (invitations, verification resend): in-memory limiter per client IP, actor and path with the same **10,000** bucket hard upper bound.
- Email verification resend: database-backed cooldown per authenticated user in addition to the security-link limiter on the HTTP route.
- AI extraction: in-memory counters keyed by authenticated Provider ID. Limits apply per process instance, not globally across multiple replicas. Use a shared throttler storage before relying on these limits in a multi-replica deployment.
- Application apply/withdraw: keyed by authenticated applicant and listing. Four actions per 60 seconds; the fifth returns `429` with `code: "APPLICATION_ACTION_RATE_LIMITED"`. See [Application lifecycle](application-lifecycle.md#application-action-rate-limit).
- Provider reject/restore cooldown: `429` with `code: "PROVIDER_CURATION_RATE_LIMITED"` when a provider curation event for the same application happened within the last 60 seconds.
- Listing reports: five reports per hour per authenticated applicant (`429`, `code: "LISTING_REPORT_RATE_LIMITED"`).

## Cloudinary and email credentials

Cloudinary credentials are required in production and for local listing image uploads. Development startup without credentials, and the `503` upload behavior, are documented in [API](api.md#listing-images).

Password recovery uses Amazon SES. Production deployments require Amazon SES configuration.

## Dependency audit

Production dependencies are audited on every CI run. Development-only findings
from tooling such as Jest, ESLint and @nestjs/cli are reviewed separately,
including whether untrusted source, manifests or build inputs can reach the
affected operation. Development classification is not a blanket security waiver.

```bash
npm run audit:prod
```

This script checks production dependencies only and exits with a non-zero code if any high or critical vulnerability is found.

Dependency changes also require a full `npm audit`, lockfile inspection and
comparison with the actual production installation. The `--omit=dev` CI gate is
a dependency-scope selection, not an advisory allowlist. Maintainer advisories
may precede scanner coverage: the Phase 03B mysql2 review found such a case.
See [Backend dependency security](backend-dependency-security.md) for the override
rationale, exact corrections, runtime omission flags and validation requirements.
No advisory exclusions or vulnerability allowlist are configured in these npm
audit commands or the Security workflow.

## Main branch protection

All changes to `main` must be merged through a pull request. The branch must be up to date before merging, all review conversations must be resolved, and force pushes and branch deletion are blocked. Repository administrators do not bypass these protections.

The following GitHub Actions checks are required:

- Quality: `quality-format`, `quality-lint`, `quality-typecheck`, `test-unit`, `build-backend`
- Security: `npm-audit`, `codeql`, `dependency-review`
- Container: `docker-build`
- Database: `prisma-validate`, `prisma-generate`, `migration-check`
- End-to-end: `e2e-tests`

The ruleset also requires CodeQL results and blocks security alerts rated high or critical, along with code-scanning alerts rated as errors. Lower-severity findings remain visible for separate triage and remediation.

The repository currently has one authorized maintainer, so pull requests require zero approving reviews to avoid making merges impossible. Increase this requirement to at least one approval when a second trusted reviewer with write access is available.

## Docker CI

The GitHub Actions `docker-build` check runs for pull requests targeting `main` and pushes to `main`. It uses Docker Buildx with GitHub Actions cache, builds the image without registry authentication or image push, and starts the container against a temporary PostgreSQL service with `NODE_ENV=production` and a restricted application login before calling `/api/v1/health` and `/api/v1/ready`. It does not deploy and does not use AWS secrets.
