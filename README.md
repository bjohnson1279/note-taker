# Collaborative Team Note-Taking Service

A REST API backend for small teams to capture, organize, and collaborate on notes — with built-in conflict resolution via optimistic concurrency control and team-based access control.

---

## Tech Stack

| Layer | Choice | Why |
|-------|--------|-----|
| **Runtime** | Node.js + TypeScript | Type safety end-to-end, from Prisma models to Zod request schemas |
| **Framework** | Fastify | ~3× throughput vs Express; first-class schema-based validation and serialization |
| **Validation** | Zod (`fastify-type-provider-zod`) | Single schema drives runtime validation **and** auto-generated Swagger docs — no separate OpenAPI YAML to maintain |
| **Database** | PostgreSQL 15 | ACID transactions, robust concurrency primitives, production-grade |
| **ORM** | Prisma | Type-safe queries, declarative migrations, clean relational modeling |
| **Testing** | Vitest + Fastify `.inject()` | In-process integration tests — no HTTP overhead, no port conflicts |
| **Infrastructure** | Docker Compose | One-command database provisioning |

---

## Quick Start

> **Prerequisites:** Docker (or Node.js ≥ 24 if running outside Docker).

You can run the entire stack containerized with one command, or run PostgreSQL in Docker while developing locally on your host.

### Option A: 🐳 One-Command Full Docker Stack (Recommended for Review)

No local Node.js or PostgreSQL installation required:

```bash
# 1. Clone and enter the repository
git clone https://github.com/bjohnson1279/note-taker.git
cd note-taker

# 2. Configure environment
cp .env.example .env

# 3. Build and launch PostgreSQL + API (auto-runs migrations on startup)
docker compose up --build

# 4. (Optional, in another terminal) Seed realistic demo data into the running container
docker compose exec app npm run seed
```

The API is live at **http://localhost:3000**. Interactive Swagger docs are at **http://localhost:3000/docs**.

---

### Option B: 💻 Local Node.js Development

```bash
# 1. Start only PostgreSQL via Docker
docker compose up -d postgres

# 2. Install dependencies and run migrations
npm install
npx prisma migrate dev

# 3. (Optional) Seed realistic demo data (re-running it resets only the demo notes)
npm run seed

# 4. Start the dev server with hot reload
npm run dev
```

The API is live at **http://localhost:3000**. Interactive Swagger docs are at **http://localhost:3000/docs**.

---

## Identity & Access Control

Sign up, log in, then send the token you get back with every other request:

```bash
# 1. Sign up (passwords need at least 12 characters)
curl -X POST http://localhost:3000/users -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","name":"Alice","password":"<your password>"}'

# 2. Log in. The response contains "token"
curl -X POST http://localhost:3000/auth/login -H "Content-Type: application/json" \
  -d '{"email":"alice@example.com","password":"<your password>"}'

# 3. Use the token
curl -H "Authorization: Bearer <token>" http://localhost:3000/notes
```

In the Swagger docs, click **Authorize** and paste the token. The demo data from `npm run seed` comes with a random password, printed when the seed finishes.

- **Sessions** end after 7 days without use, 30 days after login, or at once with `POST /auth/logout`. `POST /auth/logout-all` ends all of your sessions.
- **Changing your password** (`POST /auth/password`) needs the current one. It ends all of your sessions, including the one you used, and returns a new token. It is limited to 10 attempts per account every 15 minutes.
- **Login attempts** are limited to 10 per account every 15 minutes, and 20 per IP address every minute. The counts are kept in memory, so each running copy of the API has its own.
- **Sign-ups** are limited to 10 per IP address every 15 minutes, counted the same way.
- **Use HTTPS in production.** Passwords and tokens are sent with requests.
- **Not included yet:** password reset and email verification, which both need an email service.

### Running behind a proxy

Behind a proxy or load balancer, every request seems to come from the proxy, so all visitors share one set of IP limits. To give each visitor their own, set `TRUST_PROXY` to the proxy's address or range, as the API sees it:

```bash
TRUST_PROXY=10.0.0.5                  # one proxy
TRUST_PROXY=10.0.0.0/24,172.20.0.3    # a range and another address
```

The API then reads the visitor's address from the `X-Forwarded-For` header, but only on requests from those addresses.

- **List every proxy in the chain** (such as a CDN and a load balancer). Visitors otherwise share the limits of the first one that isn't listed.
- **The proxy must add the visitor's address** to `X-Forwarded-For`, without a port number.
- **Make sure visitors can't reach the API directly** from a trusted address. With Docker, requests to a published port can all seem to come from Docker's own gateway. If you trust that gateway, publish the port on `127.0.0.1` only, or visitors can invent an address and avoid the limits.
- **To find the address,** send a request through the proxy before setting this, and look for `remoteAddress` in the API's log.

The API refuses to start if the value isn't a list of addresses or ranges.

| Resource | Rule |
|----------|------|
| **Personal notes** (`teamId = null`) | Only the author can read, update, or delete |
| **Team notes** (`teamId` set) | Only members of that team can read or update; only the author (while still a member) or a team ADMIN can delete |
| **Team member management** | Only team ADMINs can add or remove members (users can self-remove) |
| **Team details** | Only members of that team can see its member list and emails |
| **Note creation** | `authorId` must be the logged-in user; for team notes, the author must be a team member |
| **User details** | Yourself and people who share a team with you. Anyone can be found by their exact email, so they can be added to a team |
| **Signing up & logging in** | Public |
| **Health probes & docs** | Public |

---

## API Reference

### System

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/health` | Liveness probe (process execution & event loop) |
| `GET` | `/health/ready` | Readiness probe (verifies database connectivity) |
| `GET` | `/docs` | Interactive Swagger UI |

### Auth

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/auth/login` | Log in with an email and password; returns a session token (public) |
| `POST` | `/auth/logout` | End the current session |
| `POST` | `/auth/logout-all` | End all of your sessions |
| `POST` | `/auth/password` | Change your password; ends all sessions and returns a new token |

### Users (Requires login, except signing up)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/users` | Sign up with an email, name and password (public) |
| `GET` | `/users` | List yourself and your teammates, or find one user by exact email (`?email=`) |
| `GET` | `/users/:id` | Get yourself or a teammate by ID (includes the teams you share) |

### Teams (Requires login)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/teams` | Create a team (caller auto-added as ADMIN) |
| `GET` | `/teams` | List all teams (with member/note counts) |
| `GET` | `/teams/:id` | Get team details + member roster (team members only) |
| `POST` | `/teams/:id/members` | Add a user to a team (ADMIN only) |
| `DELETE` | `/teams/:id/members/:userId` | Remove a user from a team (ADMIN only, or self-removal) |

### Notes (Requires login)

| Method | Endpoint | Description |
|--------|----------|-------------|
| `POST` | `/notes` | Create a note (personal or team-shared; supports `tags`) |
| `GET` | `/notes` | List & search notes (`?authorId=`, `?teamId=`, `?tag=`, `?q=`, `?cursor=`, `?limit=`) — access-scoped |
| `GET` | `/notes/:id` | Get a note by ID (access-controlled) |
| `GET` | `/notes/:id/history` | Get revision audit trail for a note (access-controlled) |
| `PUT` | `/notes/:id` | Update a note (OCC versioning + captures revision snapshot; supports `teamId` to share/unshare) |
| `DELETE` | `/notes/:id` | Delete a note and its history (team notes: author or team ADMIN only) |

---

## Architecture

```
├── .github/
│   └── workflows/
│       └── ci.yml      # Automated GitHub Actions CI pipeline
├── prisma/
│   ├── schema.prisma   # Declarative relational schema
│   ├── seed.ts         # Idempotent demo database seed script
│   └── migrations/     # Versioned SQL migration files
├── src/
│   ├── app.ts          # Fastify app factory (plugins, identity, routes)
│   ├── server.ts       # Entry point with graceful shutdown (SIGINT/SIGTERM)
│   ├── lib/
│   │   ├── prisma.ts   # Prisma singleton client
│   │   ├── errors.ts   # Error responses that don't reveal internals
│   │   ├── identity.ts # Session check that sets the caller on each request
│   │   ├── trustedProxies.ts # Which proxies may report a visitor's address
│   │   ├── password.ts # Password hashing (scrypt)
│   │   └── sessions.ts # Session tokens: create, look up, end
│   ├── routes/
│   │   ├── auth.routes.ts  # Login, logout and password change (with attempt limits)
│   │   ├── users.routes.ts # User CRUD handlers
│   │   ├── teams.routes.ts # Team + membership handlers (ADMIN enforcement)
│   │   └── notes.routes.ts # Note CRUD, search, pagination, OCC & access control
│   └── schemas/
│       ├── text.ts         # Shared rule for stored text
│       ├── auth.schemas.ts # Zod schemas for emails, passwords and login
│       ├── user.schemas.ts # Zod request schemas for Users
│       ├── team.schemas.ts # Zod request schemas for Teams
│       └── note.schemas.ts # Zod request schemas for Notes
├── tests/
│   ├── auth.test.ts    # Sign up, login, sessions, logout, password change and attempt limits
│   ├── errors.test.ts  # Error responses and unstorable input
│   ├── proxy.test.ts   # Visitor addresses and limits behind a proxy
│   ├── users.test.ts   # User endpoint integration tests
│   ├── teams.test.ts   # Team endpoint + ADMIN role tests
│   ├── notes.test.ts   # Note CRUD, access control, OCC, search & pagination tests
│   └── system.test.ts  # Health probes and correlation ID tests
├── Dockerfile          # Multi-stage production container build
├── docker-compose.yml  # Multi-container orchestration (PostgreSQL + API)
└── docker-entrypoint.sh# Container startup migration runner
```

**Key structural decisions:**

- **`app.ts` vs `server.ts` split** — The app factory is free of side effects, so tests can import it without starting a listener. This is the [Fastify-recommended testing pattern](https://fastify.dev/docs/latest/Guides/Testing/).
- **Schemas separated from routes** — Route files stay focused on HTTP handling; validation logic lives alongside its type definitions.
- **Identity as a plugin** — `identity.ts` registers a Fastify `preHandler` hook that runs before all protected routes, keeping access control centralized and testable.
- **Flat query filters** over deeply nested REST routes (e.g. `GET /notes?teamId=X` instead of `GET /teams/:id/notes`). Simpler to extend and compose.

---

## Design Tradeoffs

### Optimistic Concurrency Control (OCC) & Atomic Transactions

The `PUT /notes/:id` endpoint requires the client to provide the note's current `version` number. To prevent race conditions and lost updates without holding pessimistic database locks, the entire read + update + revision snapshot is executed inside a single atomic Prisma transaction (`prisma.$transaction`):

```ts
const updateResult = await prisma.$transaction(async (tx) => {
  // 1. Read the current note INSIDE the transaction for snapshot safety
  const currentNote = await tx.note.findUnique({ where: { id } });

  // 2. Access control check
  // 3. No-op detection (skip if nothing changed)

  // 4. Atomic conditional update — only affects rows matching the expected version
  const updatedCount = await tx.note.updateMany({
    where: { id, version },
    data: { ...changes, version: { increment: 1 } },
  });

  if (updatedCount.count === 0) {
    return null; // Concurrent modification occurred (version mismatch)
  }

  // 5. Snapshot the prior state into note_revisions
  await tx.noteRevision.create({ ... });

  // 6. Return the refreshed note
  return tx.note.findUniqueOrThrow({ where: { id } });
});
```

If another user modified the note since the client last fetched it (version mismatch), `updatedCount.count === 0`, the transaction rolls back, and the API returns `409 Conflict`.

**Why OCC over pessimistic locking?**
- **Non-blocking throughput:** No database rows are held in an exclusive lock while awaiting client interaction, eliminating deadlocks and lock timeout bottlenecks.
- **Collaborative UX:** In small-to-medium teams, conflicting simultaneous writes to the same note are infrequent. When conflicts do occur, the client receives a clear 409 error with instructions to refetch the newest revision and reapply changes.
- **Stateless:** Zero server-side lock tables or session state to manage or failover.

**Why `updateMany` inside a transaction instead of `update`?**
Prisma's standard `update()` method restricts the `where` clause to `@id` or `@unique` fields. Because `version` is not uniquely indexed on its own, `updateMany` is used with a compound filter `{ id, version }`. Wrapping `updateMany` and `noteRevision.create` in `prisma.$transaction` guarantees that the atomic version increment and the historical snapshot commit together with full ACID isolation.

**No-op detection:** If the submitted fields are identical to the current values, the update is skipped entirely — no version bump, no revision entry.

### Identity & Authorization Model

Callers log in with an email and password and get a random session token. `src/lib/identity.ts` checks it on every request and sets `request.callerId`, which the rules below rely on.

- **Sessions in the database rather than JWTs:** logging out or removing a user takes effect immediately, at the cost of one indexed lookup per request.
- **Only hashes are stored:** passwords with salted scrypt, tokens with SHA-256. A copy of the database is not enough to log in.
- **Hashes live in their own table** (`credentials`), so a query that returns whole users can't leak them.
- **Login gives the same answer** for a wrong password and an unknown email, and does the same hashing work for both. Signing up does still reveal whether an email is taken (409).

Authorization rules:

- **Personal notes** are accessible only to the author
- **Team notes** are accessible only to members of the note's team
- **Team administration** (add/remove members) requires the `ADMIN` role
- Access control is enforced on **every read, update, and delete** — not just on create

### UUIDs over Auto-Increment IDs

- No information leakage (can't guess or enumerate resource IDs)
- Safe for distributed systems and client-generated IDs
- Tradeoff: slightly larger storage and index overhead vs sequential integers

### Note Sharing Model

A note's `teamId` field determines its visibility:

| `teamId` | Visibility |
|-----------|------------|
| `null` | Personal — accessible only to the author |
| set | Shared — accessible to all members of that team |

Notes can be shared or unshared after creation by setting `teamId` in a `PUT /notes/:id` request. Any team member can edit a shared note, but only its author or an ADMIN of its team can unshare it or move it to another team. This single-field approach keeps the schema simple. A more complex system might use a separate `note_shares` join table for per-user sharing, but for team-scoped collaboration this is sufficient.

### Keyset (Cursor-based) Pagination

The `GET /notes` endpoint implements keyset cursor pagination rather than classic `OFFSET/LIMIT`:
- **Performance at scale:** `OFFSET N` forces the database engine to scan and discard $N$ rows before returning results, degrading latency as page depth increases. Keyset pagination uses the indexed `(createdAt, id)` boundary to jump efficiently.
- **Stable ordering:** Results are ordered by `(createdAt DESC, id DESC)`. The compound sort key ensures deterministic pagination even when multiple notes share the same `createdAt` timestamp — no rows are skipped or duplicated across pages.
- **Consistency under concurrent mutations:** In high-write collaborative apps, if notes are inserted or deleted while a client navigates pages, offset pagination produces duplicate rows or skipped records ("page drift"). Keyset pagination is resilient to these mutations.
- **Pre-flight count avoidance:** The query requests `limit + 1` records; if an extra record is returned, `hasMore: true` and `nextCursor` are populated without issuing a full-table `COUNT(*)` scan.

### Keyword Search (`?q=`)

The `GET /notes?q=...` endpoint performs case-insensitive **substring matching** across both note `title` and `content` via PostgreSQL's `ILIKE '%query%'`.
- Matches words or partial terms in titles and markdown bodies
- Composable with other query scopes (`?teamId=...&q=architecture`)
- Returns full author and team relationship metadata in the paginated envelope

> **Scale note:** This approach performs a sequential scan. For production datasets exceeding ~100K notes, consider PostgreSQL `tsvector` with a GIN index for true full-text search, or `pg_trgm` for trigram-based fuzzy matching.

### Revision History & Collaborative Audit Log

Rather than merely incrementing an integer counter for Optimistic Concurrency Control, the API synergizes OCC with audit tracking:
- **Snapshot creation:** When `PUT /notes/:id` updates a note from version $N$ to $N+1$, the prior state is snapshot into `note_revisions` within the same database transaction.
- **Audit trail retrieval (`GET /notes/:id/history`):** Returns the chronological history of all prior snapshots, complete with editor attribution (`editorId`), previous title, content, tags, and timestamp.
- **Editor attribution:** The `editorId` on each revision is always the logged-in caller. A `PUT` that names anyone else as `editorId` is rejected with a 403.

> **Caveat:** Revisions are deleted when their parent note is deleted (`onDelete: Cascade`), and nothing in the database currently prevents edits to revision rows. For true immutability, consider adding a database trigger or policy to reject `UPDATE` and standalone `DELETE` on `note_revisions`.

### Tags & Native PostgreSQL Array Operations

Notes support flexible classification via a `tags` array:
- Uses PostgreSQL's native `TEXT[]` array type rather than an expensive relational join table (`note_tags`).
- Queries with `?tag=security` leverage PostgreSQL's containment operator (`@>`) via Prisma's `{ tags: { has: tag } }` for efficient filtering.

### Production Hardening & Operational Resilience

- **Distributed Tracing & Request Correlation (`X-Request-Id`):** Fastify's `genReqId` inspects incoming HTTP headers for correlation IDs passed from an API gateway or ingress proxy. If missing, it generates a cryptographically random UUID via `node:crypto`. Fastify's `onSend` hook automatically echoes `X-Request-Id` on all HTTP responses and exposes it via CORS (`exposedHeaders`), enabling seamless distributed tracing across microservices.
- **Cloud-Native Dual Health Probes:** Separates process liveness from downstream dependency readiness:
  - **Liveness (`GET /health`):** Verifies that the Node.js process and event loop are responsive.
  - **Readiness (`GET /health/ready`):** Actively validates downstream PostgreSQL database connectivity (`SELECT 1`). Returns `503 Service Unavailable` if the database is unreachable, instructing ingress controllers to route traffic away without prematurely terminating the container.
- **Rate Limiting (`@fastify/rate-limit`):** Protects endpoints from volumetric DoS and automated brute-force attacks (100 req/min default, configurable via environment, relaxed in test suites).
- **CORS (`@fastify/cors`):** Pre-configured cross-origin headers to support single-page web applications and mobile API consumers.
- **Graceful Shutdown:** Intercepts `SIGINT` (Ctrl+C) and `SIGTERM` (Docker / Kubernetes container termination signals) to:
  1. Stop accepting new HTTP connections.
  2. Allow in-flight requests to finish processing.
  3. Cleanly drain and disconnect Prisma's PostgreSQL connection pool.
  4. Terminate with exit code 0 without abruptly severing active transactions.

### Automated CI/CD Workflow (`.github/workflows/ci.yml`)

A production GitHub Actions workflow runs on every push and pull request to `main`:
- Spins up a dedicated PostgreSQL 15 service container with health checks.
- Enforces strict TypeScript typechecking (`npm run typecheck`).
- Deploys migrations via `prisma migrate deploy`.
- Executes the full Vitest integration test suite.
- Builds the multi-stage production Docker image to guarantee container build reproducibility.

### Production Containerization & Process Lifecycle

The Docker packaging is engineered with production operational concerns in mind:
- **Multi-stage build:** Separates the build toolchain (`builder`) from the lean runtime container (`runner`), keeping image size minimal and attack surface small.
- **Process supervision:** Uses `dumb-init` as PID 1 to ensure standard POSIX signal handling (`SIGTERM`/`SIGINT`) properly propagates to Node.js for clean teardown and prevents zombie process leaks.
- **Principle of Least Privilege:** Drops root privileges inside the container, executing the API runtime under the unprivileged `USER node`.
- **Zero-drift startup entrypoint:** `docker-entrypoint.sh` automatically runs `npx prisma migrate deploy` before serving traffic, guaranteeing schema synchronization before HTTP requests arrive.
- **Active Container Healthcheck:** Docker-native `HEALTHCHECK` queries Fastify's `/health` endpoint over IPv4 loopback (`127.0.0.1`) to integrate seamlessly with container orchestrators.

---

## Testing

Tests are integration tests that exercise the full Fastify → Prisma → PostgreSQL stack using Fastify's `.inject()` method (no real HTTP server started).

```bash
# Ensure PostgreSQL is running
docker compose up -d postgres

# Run all tests
npm test
```

**The tests delete all data in their database**, so they use their own one, set by `TEST_DATABASE_URL` in `.env` (see `.env.example`). They never use `DATABASE_URL`, and they refuse to start unless the test database's name ends in `_test`. `npm test` creates that database if needed and applies the migrations.

**What's covered (136 automated tests):**
- Full CRUD lifecycle for Users, Teams, and Notes
- **Access control:** Non-members blocked from reading, updating, and deleting team/personal notes (403)
- **Authentication:** Sign up, login, logout, password change, session expiry, attempt limits, and 401 for missing or invalid tokens
- **ADMIN role enforcement:** Non-ADMINs blocked from team member management (403)
- **User privacy:** People outside your teams are hidden (404) unless you know their exact email
- **Overload limits:** Sign-ups per IP address, email length and request size
- **Proxies:** Each visitor gets their own limits, and faked addresses are ignored
- **Error responses:** Unexpected errors don't reveal database details
- **Self-removal:** Users can leave teams without ADMIN role
- OCC: successful update, conflict detection (409), and not-found (404)
- **Concurrent OCC race:** Two parallel updates — one succeeds (200), one conflicts (409)
- **No-op update detection:** Unchanged fields don't bump version or write a revision
- **Note sharing/unsharing:** Share a personal note to a team and unshare it back via PUT
- **Unshare/move permissions:** Only the author or a team ADMIN can take a note away from its team (403)
- **Demo seed safety:** Re-running the seed adds no duplicates and keeps real notes and their history
- **Test database guard:** Tests refuse to run against a database that isn't named as a test one
- **Delete permissions:** Only the author or a team ADMIN can delete a team note (403)
- **Editor attribution:** Edits can't be credited to another user (403)
- Revision history tracking and history endpoint (`GET /notes/:id/history`)
- Tagging and PostgreSQL array filtering (`?tag=...`)
- Keyword search across note titles and content (`?q=...`)
- Keyset cursor pagination with `limit`, `cursor`, `hasMore`, and `nextCursor`
- Validation: invalid emails, missing required fields (400)
- Authorization: non-member cannot create a team note (403)
- System observability: liveness probe (`/health`), readiness probe (`/health/ready`), and correlation ID propagation (`X-Request-Id`)

---

## What I'd Add Given More Time

- **Password reset and email verification** — Both need an email service
- **Soft deletes** — `deletedAt` timestamp instead of hard deletes, with restore capability (also makes revision history truly durable)
- **Database-level revision immutability** — A PostgreSQL trigger or policy rejecting `UPDATE` / `DELETE` on `note_revisions`
- **True full-text search** — PostgreSQL `tsvector` with a GIN index for ranked, stemmed search results
- **WebSockets / Server-Sent Events (SSE)** — Real-time live updates when a teammate updates a shared note
- **Per-user sharing permissions** — Viewer vs. editor roles on individual notes via a `note_shares` join table
