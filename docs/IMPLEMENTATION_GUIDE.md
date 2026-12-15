# WorkNest — Step-by-Step Implementation Guide

> Companion to [ARCHITECTURE.md](ARCHITECTURE.md). The architecture doc explains **what** the system is. This guide tells you **what to do next, in order**.
> There is no implementation code here. Each step says what to build and why, and how to check it works.

**Contents**

- [Where you are right now](#where-you-are-right-now)
- [Immediate next steps](#immediate-next-steps-start-here)
- [How to work through every endpoint](#how-to-work-through-every-endpoint)
- [One-time Postman setup](#one-time-postman-setup)
- [Phase 0 — Finish the foundation](#phase-0--finish-the-foundation)
- [Phase 1 — Authentication](#phase-1--authentication)
- [Phase 2 — Organizations](#phase-2--organizations)
- [Phase 3 — Authorization & data isolation](#phase-3--authorization--data-isolation)
- [Phase 4 — Team management & invitations](#phase-4--team-management--invitations)
- [Phase 5 — Dashboard](#phase-5--dashboard)
- [Phase 6 — Task management](#phase-6--task-management)
- [Phase 7 — Final polish](#phase-7--final-polish)

---

## Where you are right now

| Item | Status | Notes |
|------|--------|-------|
| Express app with helmet, cors, JSON parser | ✅ | `src/app.js` |
| `GET /api/health` | ✅ | |
| PostgreSQL pool + startup connection check | ✅ | `src/config/database.js`, `src/server.js` |
| Migration runner with `schema_migrations` tracking | ✅ | `src/db/migrate.js` |
| `users`, `organizations`, `memberships` tables | ✅ | migrations 001–003 |
| Auth module files exist | 🟡 | Started, not working yet (see below) |
| `JWT_SECRET` in `.env` | ❌ | `.env` only has `PORT` and `DATABASE_URL` |
| Error handling, validation middleware, Swagger | ❌ | |

**Your server currently fails to start.** `auth.routes.js` passes `register` and `login` to the router without importing them, so loading `app.js` throws a ReferenceError. The paths are also written `'register'` instead of `'/register'`. Fixing this is step 1 below.

### Feature dependency map

```mermaid
flowchart TD
    F["Phase 0<br/>errors · validation · env · Swagger"] --> A["Phase 1<br/>register · login · authenticate · /me"]
    A --> O["Phase 2<br/>create org · loadMembership · get org"]
    O --> R["Phase 3<br/>requireRole · update org · list members"]
    R --> I["Phase 4<br/>invitations · role change · remove member"]
    R --> D["Phase 5<br/>dashboard v1"]
    I --> D
    R --> T["Phase 6<br/>tasks"]
    I --> T
    T -.->|"go back: unassign tasks on member removal"| I
    T -.->|"go back: task widgets"| D
```

Each arrow means "needs the earlier thing to exist". Dotted arrows mean you **go back** and extend an earlier phase once tasks exist.

---

## Immediate next steps (start here)

Do these in order. Each one should take between 15 minutes and an hour.

1. **Commit what you have.** Your changes to six files are uncommitted. Commit them now ("wip: auth module skeleton") so you have a safe point to return to.
2. **Make the server start again.** In `auth.routes.js`, import the controller functions and give both paths a leading `/`. Comment out the `login` route until a `login` controller exists. Run `npm run dev` and confirm `GET /api/health` responds.
3. **Add the missing env vars** (Phase 0, step 0.2): `JWT_SECRET`, `JWT_EXPIRES_IN`, `NODE_ENV`. Create `.env.example` with the key names only.
4. **Build the error-handling foundation** (Phase 0, steps 0.3–0.5): `AppError`, `notFound`, `errorHandler`. Then remove the try/catch from your register controller.
5. **Build the `validate` middleware** (Phase 0, step 0.6).
6. **Finish register** (Phase 1, steps 1.1–1.4) and test it in Postman.

After that, continue through the phases below in order.

---

## How to work through every endpoint

Use the same loop for every endpoint in every phase. Commit after each endpoint works.

```mermaid
flowchart LR
    A["1. Zod schema<br/>what input is valid?"] --> B["2. Service<br/>rules + SQL"]
    B --> C["3. Controller<br/>call service, send status"]
    C --> D["4. Route<br/>path + middleware chain"]
    D --> E["5. Mount router<br/>in app.js (first time only)"]
    E --> F["6. Postman<br/>happy path + every error case"]
    F --> G["7. Swagger<br/>document it"]
    G --> H["8. git commit"]
```

**Rules that apply everywhere**

- The controller never writes SQL, and the service never touches `req` or `res`.
- The service **throws** an `AppError` when a rule is broken. It never sends a response itself.
- Every SQL statement uses placeholders (`$1`, `$2` …). Never build SQL by joining strings with user input.
- Select explicit columns. Never `SELECT *` from `users`, so `password_hash` can't leak.
- **Never edit a migration that has already run.** Schema changes always go in a **new** numbered migration file.
- Look at the actual rows in the **Neon SQL Editor** after each write endpoint, not only at the API response.

---

## One-time Postman setup

1. **Create an environment** called `WorkNest Local` with these variables:

   | Variable | Initial value | Filled by |
   |----------|---------------|-----------|
   | `baseUrl` | `http://localhost:5000/api` | you |
   | `token` | (empty) | login request |
   | `ownerToken`, `adminToken`, `memberToken`, `outsiderToken` | (empty) | login requests per test user (Phase 3+) |
   | `inviteToken` | (empty) | create-invitation response (Phase 4) |
   | `taskId` | (empty) | create-task response (Phase 6) |

2. **Create a collection** `WorkNest` with one folder per phase.
3. **Set collection-level auth** to *Bearer Token* with value `{{token}}`. Requests inherit it. Public requests (register, login) set their own auth to *No Auth*.
4. **Auto-save the token:** in the login request's *Scripts → Post-response* tab, read `data.token` from the JSON response and store it in the `token` environment variable. Postman's script snippets panel has a "Set an environment variable" template.
5. **Plan your test users** (register them as you need them):

   | User | Email | Purpose |
   |------|-------|---------|
   | Owner A | `owner.a@test.com` | Owner of org "Acme" |
   | Admin A | `admin.a@test.com` | Admin in Acme |
   | Member A | `member.a@test.com` | Member in Acme |
   | Owner B | `owner.b@test.com` | Owner of org "Globex" (isolation tests) |
   | Loner | `loner@test.com` | Registered, no organization |

---

## Phase 0 — Finish the foundation

### Objective
Build the plumbing every later endpoint relies on: one error format, request validation, checked environment config, and an empty Swagger page.

### Prerequisites
What you already have: Express app, DB pool, migrations, three tables.

### Concepts you'll learn
- **Centralized error handling.** In Express 5, if an async handler throws or rejects, Express passes the error to the error-handling middleware (the one with four parameters) automatically. One place formats every error.
- **Operational vs programmer errors.** An `AppError` (for example "email already in use") is expected, and its message is safe to show the user. Anything else is a bug: log it and return a generic 500.
- **Fail fast on config.** If `JWT_SECRET` is missing, the server should refuse to start rather than crash on the first login.

### Tasks

| Step | What to do |
|------|------------|
| **0.1** | Commit current work. Fix `auth.routes.js` (imports, leading `/`) so the server starts. |
| **0.2** | **Env vars.** Add `NODE_ENV=development`, `JWT_SECRET` (generate 64 random bytes as hex with Node's built-in `crypto` module, never a word you typed), and `JWT_EXPIRES_IN=1d` to `.env`. Create `.env.example` with the same keys and empty values, and commit it. Confirm `.env` is still in `.gitignore`. |
| **0.3** | **`config/env.js`.** Read `process.env` once, validate it with a Zod object (required strings, `PORT` coerced to a number, `NODE_ENV` one of development/production/test), and export a clean config object. If validation fails, print which keys are missing and exit. From now on, import config from here instead of reading `process.env` around the codebase. |
| **0.4** | **`utils/AppError.js`.** A class extending `Error` with `statusCode`, a short machine-readable `code` (e.g. `EMAIL_TAKEN`), an optional `details`, and the message. Optionally add small helpers (`badRequest`, `notFound`, `conflict`, `forbidden`, `unauthorized`) so services read cleanly. |
| **0.5** | **`middlewares/notFound.js` + `middlewares/errorHandler.js`.** `notFound` turns any unmatched route into a 404 AppError. `errorHandler` maps: AppError → its status. ZodError → 400 with the issue list. Postgres `23505` (unique violation) → 409. Postgres `23503` (foreign key) → 400. The `SyntaxError` from `express.json` on malformed JSON → 400. JWT errors → 401. Everything else → 500, with the real message logged to the console but hidden from the response in production. Every error uses one shape: `success: false`, `error: { code, message, details? }`. Register both **at the very end** of `app.js`, after all routers, `notFound` first. |
| **0.6** | **`middlewares/validate.js`.** A function that takes a schema describing `body`, `params` and `query` and returns a middleware. It parses each part and stores the parsed values (Express 5's `req.query` is read-only, so use something like `req.validated`). Parsed values matter because Zod also trims and lowercases. On failure, pass the ZodError on to `errorHandler`. |
| **0.7** | **Success response shape.** Decide that every success response is `success: true`, `data: …` (plus `meta` for paginated lists). Optionally write a tiny helper so controllers stay consistent. |
| **0.8** | **Hardening in `app.js`.** Give `express.json` a body size limit (for example 10kb). Keep `helmet` and `cors` first. |
| **0.9** | **Swagger skeleton.** Create `src/docs/openapi.js` holding a hand-written OpenAPI 3 object: info, server URL `/api`, and a `bearerAuth` security scheme of type http/bearer/JWT. Serve it with `swagger-ui-express` at `/api/docs`. Add `/health` as the first documented path. |
| **0.10** | **Refactor the register controller** to remove the try/catch. With 0.5 in place, the controller only calls the service and sends 201. |

### Files

| Action | File |
|--------|------|
| Modify | `.env`, `src/app.js`, `src/modules/auth/auth.routes.js`, `src/modules/auth/auth.controller.js` |
| Create | `.env.example`, `src/config/env.js`, `src/utils/AppError.js`, `src/middlewares/notFound.js`, `src/middlewares/errorHandler.js`, `src/middlewares/validate.js`, `src/docs/openapi.js` |
| Optional | `src/utils/response.js` (success helper) |

### Database
No changes.

### APIs
`GET /api/health` (exists) and `GET /api/docs` (Swagger UI).

### Testing (Postman)

| Request | Expected |
|---------|----------|
| `GET {{baseUrl}}/health` | 200 |
| `GET {{baseUrl}}/does-not-exist` | 404 JSON in the standard error shape, not Express's HTML page |
| `POST {{baseUrl}}/auth/register` with body `{ "name": ` (broken JSON, raw → JSON) | 400 JSON, not a stack trace |
| Open `http://localhost:5000/api/docs` in a browser | Swagger UI loads |
| Remove `JWT_SECRET` from `.env` and restart | Server refuses to start and names the missing key (put it back afterwards) |

### Completion criteria
- [ ] Server starts cleanly with `npm run dev`.
- [ ] Every error (404, bad JSON, thrown AppError) comes back in the same JSON shape.
- [ ] No controller contains try/catch.
- [ ] Swagger UI shows the health endpoint.
- [ ] `.env.example` is committed and `.env` is not.

---

## Phase 1 — Authentication

### Objective
Users can register, log in to get a JWT, and fetch their own profile with that token.

### Prerequisites
Phase 0 complete (`AppError`, `errorHandler`, `validate`, `env.js`).

### Concepts you'll learn
- **Hashing vs encryption.** Passwords are *hashed* (one-way). You never decrypt them. You hash the login attempt and let bcrypt compare it with the stored hash.
- **bcrypt salt rounds.** Cost factor 10–12. Each +1 doubles the time. bcrypt only uses the **first 72 bytes** of a password, so cap password length at 72 in validation.
- **JWTs are signed, not encrypted.** Anyone can decode the payload. Only put the user id (`sub`) in it, never emails, roles or secrets.
- **Stateless auth.** The server doesn't store sessions. It verifies the token's signature and expiry on every request.
- **User enumeration.** Login must say "Invalid email or password" for both an unknown email and a wrong password.
- **Race conditions on unique fields.** Two registrations with the same email can both pass the "exists?" check. The UNIQUE constraint is the real guard, and your error handler already turns `23505` into 409.

### Tasks

| Step | What to do |
|------|------------|
| **1.1** | **`auth.schema.js`, register schema.** `name`: trimmed, 2–100 chars. `email`: trimmed, lowercased, valid email (Zod 4 has a top-level email validator). `phone_no`: trimmed, a simple pattern such as optional `+` followed by 7–15 digits. `password`: 8–72 chars. Reject unknown keys (strict object) so nobody can send `role` or `password_hash`. |
| **1.2** | **Register service.** (a) Look up the email. If found, throw 409 `EMAIL_TAKEN`. (b) Hash the password with bcrypt using your salt rounds. (c) Insert the user and use `RETURNING` with **safe columns only** (id, name, email, phone_no, created_at). (d) Return that object. |
| **1.3** | **Register controller + route.** Route `POST /register` → `validate(registerSchema)` → controller. The controller sends 201 with the user. |
| **1.4** | **Test register in Postman**, then check the row in the Neon SQL editor. `password_hash` should start with `$2b$`. |
| **1.5** | **`utils/jwt.js`.** Two functions: one signs a token for a user id (`sub` claim, expiry from config), one verifies a token and returns the payload. Both read the secret from `config/env.js`. |
| **1.6** | **Login schema + service.** Schema: email (trimmed, lowercased) and password (non-empty; don't apply the length rules here). Service: (a) find the user by email, this time selecting `password_hash`. (b) If there's no user, or the bcrypt comparison fails, throw 401 `INVALID_CREDENTIALS` with the same message in both cases. (c) Sign a token. (d) Load the user's organization context: membership role and organization id/name/slug, using a LEFT JOIN from memberships to organizations (null if they have none). (e) Return token, safe user fields and org context. |
| **1.7** | **Login controller + route.** `POST /login` → validate → controller → 200. Set up the Postman post-response script that saves the token. |
| **1.8** | **`middlewares/authenticate.js`.** (a) Read the `Authorization` header and require the `Bearer <token>` format. (b) Verify the token. (c) On success, set `req.user = { id: payload.sub }` and continue. (d) If the header is missing or malformed, or the token is invalid, respond 401 `UNAUTHORIZED`. For an expired token, use 401 `TOKEN_EXPIRED` so the frontend knows to send the user to login. |
| **1.9** | **`GET /me`.** Route: `authenticate` → controller → service. The service selects the user's safe fields plus a LEFT JOIN to membership and organization. If the user row no longer exists, return 401 (the token points at nobody). Response: `user`, `organization` (or null), `role` (or null). |
| **1.10** | **Rate limiting.** Create an `express-rate-limit` instance for the auth router (for example 10 requests per 15 minutes per IP) and apply it to `/register` and `/login` only. Use a looser limit while developing so your own testing doesn't lock you out. |
| **1.11** | **Swagger.** Document the 3 endpoints: request bodies, success response, error responses (400/401/409/429). Mark `/auth/me` with `bearerAuth`. In Swagger UI, log in, click *Authorize*, paste the token and call `/me`. |

### Files

| Action | File |
|--------|------|
| Create | `src/modules/auth/auth.schema.js`, `src/utils/jwt.js`, `src/middlewares/authenticate.js` |
| Modify | `auth.service.js`, `auth.controller.js`, `auth.routes.js`, `src/docs/openapi.js` |
| Maybe | `src/middlewares/rateLimiters.js` (if you want limiters in one place) |

### Database

| Table | Queries |
|-------|---------|
| `users` | find by email · insert returning safe columns · find by id (safe columns) |
| `memberships` + `organizations` | LEFT JOIN by `user_id` to get role + org (login and `/me`) |

### APIs

| Method | Endpoint | Auth |
|--------|----------|------|
| POST | `/api/auth/register` | Public |
| POST | `/api/auth/login` | Public |
| GET | `/api/auth/me` | JWT |

### Testing (Postman)

| # | Request | Expected |
|---|---------|----------|
| 1 | Register Owner A with valid data | 201, no `password_hash` in response |
| 2 | Register the same email again | 409 `EMAIL_TAKEN` |
| 3 | Register with ` Owner.A@Test.com ` (caps + spaces) | 409, which proves normalization works |
| 4 | Register with missing name / bad email / 5-char password | 400 with field-level details |
| 5 | Register with an extra `"role": "owner"` field | 400 (strict schema) |
| 6 | Login with correct credentials | 200 + token, `organization: null`, `role: null` |
| 7 | Login with wrong password | 401 "Invalid email or password" |
| 8 | Login with unknown email | 401 **same message** as #7 |
| 9 | `GET /auth/me` with token | 200 with profile |
| 10 | `GET /auth/me` with no header | 401 |
| 11 | `GET /auth/me` with the token's last character changed | 401 |
| 12 | Set `JWT_EXPIRES_IN=10s`, log in, wait, call `/me` | 401 `TOKEN_EXPIRED` (set it back afterwards) |
| 13 | Send 11+ login requests quickly | 429 |

Paste a token into jwt.io to see that the payload holds only `sub`, `iat` and `exp`.

### Completion criteria
- [ ] All 13 tests behave as listed.
- [ ] No response anywhere contains `password_hash`.
- [ ] `authenticate` middleware works and is reusable.
- [ ] The 3 endpoints are documented in Swagger and callable through *Authorize*.
- [ ] Committed.

---

## Phase 2 — Organizations

### Objective
A logged-in user with no organization can create one and automatically become its Owner. Members can then read their organization.

### Prerequisites
Phase 1: `authenticate`, working login, test users Owner A, Owner B and Loner registered.

### Concepts you'll learn
- **Transactions.** Several writes that must all succeed or all fail. Use **one client** from `pool.connect()` for BEGIN … COMMIT/ROLLBACK and **always release it** in a `finally` block (like `migrate.js` does). `pool.query` may use a different connection for each statement, which breaks the transaction.
- **Request context middleware.** `loadMembership` attaches "which org and role is this caller" to `req` so later layers never have to ask.
- **Database-level guarantees.** A partial unique index (one Owner per org) protects you even if application code has a bug.

### Tasks

| Step | What to do |
|------|------------|
| **2.1** | **Migration `004_membership_indexes.sql`.** Add an index on `memberships(organization_id)`, and a partial unique index on `memberships(organization_id)` limited to rows where role is `owner`. Run `npm run migrate` and confirm "Applied: 004…" and that 001–003 are skipped. |
| **2.2** | **`utils/slugify.js`.** Lowercase, trim, replace anything that isn't a–z or 0–9 with `-`, collapse repeated dashes, strip leading/trailing dashes, and cap the length (for example 50). Also write a small helper that appends a short random suffix. |
| **2.3** | **Organizations schema.** `name`: trimmed, 2–100 chars. `description`: optional, trimmed, max 500. Strict object. |
| **2.4** | **Create-organization service (transaction).** Inside one client: BEGIN → (a) check the user has no membership, else throw 409 `ALREADY_IN_ORGANIZATION` → (b) build the slug and, if it's taken, add a suffix and check again (a few attempts) → (c) insert the organization, returning its row → (d) insert a membership with this user, the new org id and role `owner` → COMMIT. On any error: ROLLBACK and rethrow. Always release the client. Return the org plus `role: owner`. |
| **2.5** | **Controller + routes.** Create `organizations.routes.js`: `POST /` → `authenticate` → `validate` → controller (201). Mount it at `/api/organizations` in `app.js`. |
| **2.6** | **`middlewares/loadMembership.js`.** Using `req.user.id`, select the membership's id, organization_id and role. If none, respond 403 `NO_ORGANIZATION`. Otherwise set `req.membership = { id, organizationId, role }`. |
| **2.7** | **`GET /me` on the organizations router.** Chain: `authenticate` → `loadMembership` → controller → service. The service reads the organization **by `req.membership.organizationId`** (never from input). Optionally include the member count and the caller's role. Register `/me` with an explicit path so it can't be mistaken for an id later. |
| **2.8** | **Swagger** for both endpoints. |

### Files

| Action | File |
|--------|------|
| Create | `src/db/migrations/004_membership_indexes.sql`, `src/utils/slugify.js`, `src/middlewares/loadMembership.js`, `src/modules/organizations/organizations.{routes,controller,service,schema}.js` |
| Modify | `src/app.js` (mount router), `src/docs/openapi.js` |

### Database

| Table | Queries |
|-------|---------|
| `memberships` | exists for user? · insert owner row · find by user_id (middleware) |
| `organizations` | slug exists? · insert returning row · find by id |

### APIs

| Method | Endpoint | Auth | Role |
|--------|----------|------|------|
| POST | `/api/organizations` | JWT, must have no org | — |
| GET | `/api/organizations/me` | JWT + membership | Any |

### Testing (Postman)

| # | Request | Expected |
|---|---------|----------|
| 1 | As Owner A: create "Acme Corp" | 201, slug `acme-corp`, role `owner` |
| 2 | As Owner A: create another org | 409 `ALREADY_IN_ORGANIZATION` |
| 3 | As Owner B: create "Globex" | 201, slug `globex` (this is your second tenant for isolation tests) |
| 4 | Register a throwaway user (`dup@test.com`), log in, create "Acme Corp" | 201, slug with suffix e.g. `acme-corp-k3x9` |
| 5 | As Owner A: `GET /organizations/me` | 200, Acme |
| 6 | As Loner: `GET /organizations/me` | 403 `NO_ORGANIZATION` |
| 7 | As Owner A: `GET /auth/me` | now shows organization + `owner` |
| 8 | Create with empty name / 600-char description | 400 |
| 9 | **Transaction check:** temporarily break the membership insert (e.g. misspell a column), create an org, see the 500, then confirm in Neon that **no orphan organization row** was created. Undo the break. | No new row in `organizations` |
| 10 | In Neon: try to manually insert a second `owner` membership for Acme | Rejected by the partial unique index |

### Completion criteria
- [ ] Creating an org always creates exactly one org row + one owner membership, or neither.
- [ ] A user can never get a second membership (both API and DB block it).
- [ ] `loadMembership` returns 403 for users without an org.
- [ ] Migration 004 applied and committed.

---

## Phase 3 — Authorization & data isolation

### Objective
Add role checks and prove that one organization can never see another's data. Build the first role-restricted endpoint (update org) and the member list.

### Prerequisites
Phase 2: `loadMembership`, orgs "Acme" (Owner A) and "Globex" (Owner B).

### Concepts you'll learn
- **Authentication vs authorization.** 401 = "who are you?" 403 = "I know who you are, and you can't do this."
- **Two layers of authorization.** Route-level (`requireRole`: can this role ever call this endpoint?) and resource-level (in the service: can you do it to this specific thing?). See ARCHITECTURE §8.
- **Tenant scoping.** Every query on tenant data includes `organization_id`, including lookups by id.
- **404 vs 403 across tenants.** Return 404 for another org's data so you don't confirm it exists.

### Tasks

| Step | What to do |
|------|------------|
| **3.1** | **`utils/roles.js`.** Constants for the three role names, and a rank map: owner = 3, admin = 2, member = 1. Add a helper that answers "does role A outrank role B?" Every later rank check uses this one helper. |
| **3.2** | **`middlewares/requireRole.js`.** Takes a list of allowed roles and returns a middleware that checks `req.membership.role`. If it's not allowed: 403 `FORBIDDEN`. It must run **after** `loadMembership`. Add a fallback that throws a clear error if `req.membership` is missing, to catch wrongly ordered middleware during development. |
| **3.3** | **`PATCH /api/organizations/me`.** Schema: `name` and `description` both optional, but at least one required (use a refine). Chain: `authenticate` → `loadMembership` → `requireRole(owner, admin)` → `validate` → controller. The service updates only the provided fields plus `updated_at = now`, filtered by `req.membership.organizationId`, and returns the updated row. The slug stays the same. |
| **3.4** | **Members module, `GET /api/members`.** Chain: `authenticate` → `loadMembership`. The service joins memberships → users **filtered by the caller's org**. Select: user id, name, email, phone_no, role, and `memberships.created_at` as joinedAt. Order by role (owner first) and then name. |
| **3.5** | **`GET /api/members/:userId`.** Validate `userId` as a UUID in params. The service finds the membership by `user_id` **and** `organization_id`. If not found, 404 `MEMBER_NOT_FOUND`. |
| **3.6** | **Add test members by hand** (invitations don't exist yet). Register Admin A and Member A through the API. Then in the Neon SQL editor, insert a membership row for each into Acme with roles `admin` and `member`. In Phase 4 you'll replace this with real invites. |
| **3.7** | **Isolation audit.** Re-read every service function written so far and confirm each tenant query filters by `req.membership.organizationId`, and that no route reads an org id from body/params/query. Keep this checklist and repeat it at the end of every later phase. |
| **3.8** | **Swagger** for the 3 endpoints. Put the allowed roles in each description. |

*Optional:* `DELETE /api/organizations/me` (Owner only, requires the org name in the body as confirmation). Skip it if you're short on time; nothing depends on it.

### Files

| Action | File |
|--------|------|
| Create | `src/utils/roles.js`, `src/middlewares/requireRole.js`, `src/modules/members/members.{routes,controller,service,schema}.js` |
| Modify | `organizations.routes/controller/service/schema.js`, `src/app.js` (mount `/api/members`), `openapi.js` |

### Database

| Table | Queries |
|-------|---------|
| `organizations` | update by id (scoped) returning row |
| `memberships` + `users` | list by organization_id · find one by user_id + organization_id |

### APIs

| Method | Endpoint | Auth | Role |
|--------|----------|------|------|
| PATCH | `/api/organizations/me` | JWT + membership | Owner, Admin |
| GET | `/api/members` | JWT + membership | Any |
| GET | `/api/members/:userId` | JWT + membership | Any |

### Testing (Postman)
Log in as each test user and save `ownerToken`, `adminToken`, `memberToken`, plus a token for Owner B. Override the request's auth with the matching variable.

| # | As | Request | Expected |
|---|----|---------|----------|
| 1 | Owner A | PATCH org description | 200 |
| 2 | Admin A | PATCH org name | 200 |
| 3 | Member A | PATCH org name | 403 `FORBIDDEN` |
| 4 | Owner A | PATCH with empty body `{}` | 400 |
| 5 | Member A | `GET /members` | 200, 3 Acme people, **no Globex users** |
| 6 | Owner B | `GET /members` | 200, only Globex people |
| 7 | Owner A | `GET /members/<Owner B's user id>` | **404** (not 403) |
| 8 | Owner A | `GET /members/not-a-uuid` | 400 |
| 9 | Loner | `GET /members` | 403 `NO_ORGANIZATION` |
| 10 | Owner A | PATCH org, then `GET /organizations/me` as Owner B | Globex unchanged |

### Completion criteria
- [ ] Role matrix tests #1–#4 pass.
- [ ] Isolation tests #5–#7 and #10 pass: no data crosses between Acme and Globex.
- [ ] Isolation audit done for all existing services.
- [ ] Committed.

---

## Phase 4 — Team management & invitations

### Objective
Owners and Admins invite people with secure, single-use tokens. Invitees accept or reject. The Owner changes roles, and Owners/Admins remove members by the rank rule.

### Prerequisites
Phase 3: `requireRole`, the roles/rank helper, members module. Test users Admin A, Member A, Loner, Owner B.

### Concepts you'll learn
- **Cryptographically secure tokens.** Use Node's `crypto` random bytes (32 bytes → 64 hex chars), never `Math.random`.
- **Hash tokens at rest.** Store SHA-256 of the token, like a password but fast. SHA-256 is fine here because the token is already random and long. bcrypt is for human-chosen passwords.
- **Row locking.** `SELECT … FOR UPDATE` inside a transaction makes a second concurrent accept wait, after which it sees `accepted` and fails. This is how "single-use" holds under concurrency.
- **State machines.** An invite only moves from `pending` to one final state (ARCHITECTURE diagram 7c).
- **Lazy expiry.** No cron job. Mark a pending invite `expired` when you touch it after `expires_at`.

### Tasks

**Part A — Schema & utilities**

| Step | What to do |
|------|------------|
| **4.1** | **Migration `005_create_invitations.sql`.** Create enum `invitation_status` (pending, accepted, rejected, revoked, expired). Create table `invitations` with the columns from ARCHITECTURE diagram 2b. `organization_id` FK → organizations with ON DELETE CASCADE. `invited_by` FK → users. `role` uses the existing `membership_role` enum with a CHECK that it is not `owner`. `token_hash` UNIQUE NOT NULL. `status` defaults to pending. `expires_at` NOT NULL. Add a partial unique index on `(organization_id, email)` where status = pending, and an index on `organization_id`. Run the migration. |
| **4.2** | **`utils/tokens.js`.** Two functions: generate a random token (hex), and hash a token with SHA-256 (hex). |
| **4.3** | **Env var `CLIENT_URL`** (e.g. `http://localhost:3000`), used to build the invite link `CLIENT_URL/invite?token=…`. Add it to `env.js` and `.env.example`. Also add `INVITE_EXPIRY_DAYS=7` if you want it configurable. |
| **4.4** | **Invitations schemas.** Create: `email` (trim, lowercase), `role` enum of admin or member only. Token body: `token` as a 64-char hex string. List query: optional `status`. Params: `id` UUID, `token` hex. |

**Part B — Sending & managing invites (Owner/Admin)**

| Step | What to do |
|------|------------|
| **4.5** | **`POST /api/invitations`** (owner, admin). Service rules, in order: (a) an Admin inviting with role `admin` → 403. (b) Inviting your own email → 400. (c) A user with that email already has **any** membership → 409 `USER_ALREADY_IN_ORGANIZATION`. (d) A pending invite already exists for this email in this org: if it's expired, mark it `expired` and continue. If not, 409 `INVITATION_ALREADY_PENDING`. (e) Generate the token, hash it, and insert with `expires_at = now + 7 days` and `invited_by = req.user.id`. (f) Return the invitation (id, email, role, status, expires_at), **never `token_hash`**. When `NODE_ENV` is development, also return the `inviteLink` containing the raw token, because there is no email sending yet. |
| **4.6** | **`GET /api/invitations`** (owner, admin). List the org's invitations, optionally filtered by status, newest first, joined with the inviter's name. Show pending-but-past-expiry rows as expired in the response, or mark them first. |
| **4.7** | **`DELETE /api/invitations/:id`** (owner, admin). Find by id **and** org. If not found → 404. If status isn't pending → 409 `INVITATION_NOT_PENDING`. Otherwise set status `revoked` and `responded_at = now`. This is a soft delete: the row stays for history. |

**Part C — Invitee side**

| Step | What to do |
|------|------------|
| **4.8** | **`GET /api/invitations/preview/:token`** (public, rate-limited). Hash the token and look it up. If not found → 404. If pending but expired → mark expired and return 410 `INVITATION_EXPIRED`. If not pending → 409 with the current status. Otherwise return only: organization name, invited email, role, expires_at. |
| **4.9** | **`POST /api/invitations/accept`** (`authenticate` only, token in **body**). Transaction on one client: BEGIN → find by token hash **with FOR UPDATE**. Not found → 404. Status not pending → 409. Expired → mark expired, **COMMIT** (so the status sticks) and 410. Invite email ≠ the logged-in user's email → 403 `INVITATION_EMAIL_MISMATCH`. User already has a membership → 409. Insert membership (user, invite's org, invite's role). Update invite to `accepted`, `responded_at = now` → COMMIT. Return org + role. |
| **4.10** | **`POST /api/invitations/reject`** (`authenticate` only). Same lookup, expiry and email checks (no lock needed, but harmless). Set `rejected`. No membership is created. |

**Part D — Member management**

| Step | What to do |
|------|------------|
| **4.11** | **`PATCH /api/members/:userId/role`** (owner only). Body: `role` = admin or member. Find the target scoped to the org → 404 if missing. Target is the owner (that includes yourself) → 403. If the role is unchanged, return 200 without writing. Otherwise update role + `updated_at`. |
| **4.12** | **`DELETE /api/members/:userId`** (owner, admin). Find the target scoped to the org → 404. Target is yourself → 400 "use leave". Your role doesn't **outrank** the target's (rank helper) → 403. Delete the membership. Leave a `TODO (phase 6): unassign open tasks in same transaction` comment. Return 200 with a short message. |
| **4.13** | *(Optional)* **`POST /api/members/leave`** (admin, member). The Owner gets 403 "transfer ownership or delete the org". Otherwise delete your own membership. |
| **4.14** | **Replace the manual SQL test data from Phase 3.** Delete the hand-inserted memberships for Admin A and Member A in Neon, then re-add them through real invites. |
| **4.15** | **Swagger** for all 9 endpoints. Isolation audit. Commit. |

### Files

| Action | File |
|--------|------|
| Create | `src/db/migrations/005_create_invitations.sql`, `src/utils/tokens.js`, `src/modules/invitations/invitations.{routes,controller,service,schema}.js` |
| Modify | `members.routes/controller/service/schema.js`, `src/config/env.js`, `.env`, `.env.example`, `src/app.js` (mount `/api/invitations`), `openapi.js` |

### Database

| Table | Queries |
|-------|---------|
| `invitations` | insert · find by token_hash (with and without FOR UPDATE) · find pending by org + email · list by org · update status |
| `users` | find by email (has membership?) · read logged-in user's email |
| `memberships` | exists for user? · insert from invite · find target scoped to org · update role · delete |
| `organizations` | name for preview |

### APIs

| Method | Endpoint | Auth | Role |
|--------|----------|------|------|
| POST | `/api/invitations` | JWT + membership | Owner (any), Admin (member only) |
| GET | `/api/invitations` | JWT + membership | Owner, Admin |
| DELETE | `/api/invitations/:id` | JWT + membership | Owner, Admin |
| GET | `/api/invitations/preview/:token` | Public | — |
| POST | `/api/invitations/accept` | JWT (no org) | — |
| POST | `/api/invitations/reject` | JWT | — |
| PATCH | `/api/members/:userId/role` | JWT + membership | Owner |
| DELETE | `/api/members/:userId` | JWT + membership | Owner, Admin (rank rule) |
| POST | `/api/members/leave` *(optional)* | JWT + membership | Admin, Member |

### Testing (Postman)

**Happy path, end to end**

| # | As | Step | Expected |
|---|----|------|----------|
| 1 | Owner A | Invite `admin.a@test.com` as admin | 201, `inviteLink` present, no `token_hash` |
| 2 | — | Copy the token from the link into `inviteToken`. `GET /invitations/preview/{{inviteToken}}` with No Auth | 200, "Acme", role admin |
| 3 | Admin A | `POST /invitations/accept` with the token | 200, joined as admin |
| 4 | Admin A | `GET /auth/me` | org = Acme, role = admin |
| 5 | Admin A | Invite `member.a@test.com` as member, then accept as Member A | 201, then 200 |
| 6 | Owner A | `GET /members` | 3 members |

**Security & rules**

| # | As | Request | Expected |
|---|----|---------|----------|
| 7 | — | Accept the **same** token again | 409 (single-use) |
| 8 | Admin A | Invite someone as **admin** | 403 |
| 9 | Member A | Invite anyone | 403 (requireRole) |
| 10 | Owner A | Invite `owner.b@test.com` (already in Globex) | 409 `USER_ALREADY_IN_ORGANIZATION` |
| 11 | Owner A | Invite `loner@test.com` twice | 2nd → 409 `INVITATION_ALREADY_PENDING` |
| 12 | Owner B | Accept Loner's token | 403 `INVITATION_EMAIL_MISMATCH` (and 409 if B is checked for membership first; either is fine, just be consistent) |
| 13 | Loner | Reject the invite | 200. Accepting afterwards → 409 |
| 14 | Owner A | Invite again → revoke via `DELETE /invitations/:id` → Loner tries to accept | 409 |
| 15 | — | In Neon, set an invite's `expires_at` to yesterday → preview / accept | 410, status now `expired` in DB |
| 16 | — | Preview with a random 64-hex string | 404 |
| 17 | Owner B | `DELETE /invitations/<Acme invite id>` | 404 (isolation) |

**Member management**

| # | As | Request | Expected |
|---|----|---------|----------|
| 18 | Owner A | Promote Member A → admin, then demote back | 200, 200 |
| 19 | Admin A | Change anyone's role | 403 |
| 20 | Owner A | Change own role | 403 |
| 21 | Owner A | Set role to `owner` | 400 (schema) |
| 22 | Admin A | Remove Member A | 200. Member A's `/auth/me` → org null. Their **old token** on `/members` → 403 `NO_ORGANIZATION` (proves role isn't in the JWT) |
| 23 | Admin A | Remove Owner A | 403 |
| 24 | Owner A | Promote someone to admin, then Admin A tries to remove that admin | 403 (equal rank) |
| 25 | Owner A | Remove a Globex user id | 404 |

### Completion criteria
- [ ] Tokens are random, stored only hashed, and never returned except in the dev invite link.
- [ ] Accepting twice, accepting after revoke, after reject, or after expiry all fail.
- [ ] Wrong-email accept fails.
- [ ] Rank rule enforced: nobody manages an equal or higher role, and nobody touches the Owner.
- [ ] A removed member loses access on their **very next request**.
- [ ] Manual SQL test data replaced by real invites. All 25 tests pass. Committed.

---

## Phase 5 — Dashboard

### Objective
One endpoint, `GET /api/dashboard`, returns a summary of the caller's organization shaped by their role. Version 1 covers org, member and invitation data. Task widgets come in Phase 6.

### Prerequisites
Phases 3 and 4 (members + invitations data to summarize).

### Concepts you'll learn
- **Aggregation in SQL.** Use `COUNT` with `GROUP BY` instead of fetching rows and counting in JavaScript.
- **Running independent queries in parallel** with `Promise.all`. Each query uses the pool, so they can run at the same time. Don't use a single client for parallel queries.
- **Role-shaped responses.** Same endpoint, different payload. The service picks a builder based on role.

### Tasks

| Step | What to do |
|------|------------|
| **5.1** | **Decide the response shape** per role first (write it in Swagger before coding). Use the widget table in ARCHITECTURE §9 and leave out the task rows for now. |
| **5.2** | **Dashboard service: small query functions,** each taking `organizationId`: org summary (name, slug, created_at) · member counts grouped by role · count of pending, unexpired invites · last 5 joined members (name, role, joined date) · list of pending invites (email, role, expires_at, inviter name). |
| **5.3** | **Three builder functions:** owner, admin, member. Each calls only the queries it needs, in parallel, and assembles the object. Member gets org summary + total member count only. Owner and Admin get everything in 5.2. The response always includes `role` so the frontend knows which layout to render. |
| **5.4** | **Controller + route.** `GET /api/dashboard` → `authenticate` → `loadMembership` → controller. The controller calls one service function that switches on `req.membership.role`. |
| **5.5** | **Swagger** (document the 3 response variants) + isolation audit + commit. |

### Files

| Action | File |
|--------|------|
| Create | `src/modules/dashboard/dashboard.{routes,controller,service}.js` (no schema needed, there's no input) |
| Modify | `src/app.js` (mount `/api/dashboard`), `openapi.js` |

### Database
Read-only: `organizations`, `memberships` + `users` (counts, recent members), `invitations` (pending counts and list). All filtered by `organization_id`.

### APIs

| Method | Endpoint | Auth | Role |
|--------|----------|------|------|
| GET | `/api/dashboard` | JWT + membership | Any (response varies) |

### Testing (Postman)

| # | As | Expected |
|---|----|----------|
| 1 | Owner A | `role: owner`, member counts by role, pending invites list |
| 2 | Admin A | `role: admin`, same widgets as owner |
| 3 | Member A | `role: member`, **no** invitation data at all (not even empty fields) |
| 4 | Owner B | Only Globex numbers |
| 5 | Loner | 403 `NO_ORGANIZATION` |
| 6 | Owner A | Send an invite, reload the dashboard | pending count +1 |

### Completion criteria
- [ ] Each role receives only its own widgets.
- [ ] Counts match what you see in the Neon SQL editor.
- [ ] Committed.

---

## Phase 6 — Task management

### Objective
Owners and Admins create and assign tasks within their organization. Assignees update status, and everyone can see progress. Then go back and connect tasks to member removal and the dashboard.

### Prerequisites
Phases 3 and 4 (roles, members, rank helper). Phase 5 for the dashboard extension.

### Concepts you'll learn
- **Cross-entity validation.** A `uuid` being valid isn't enough: `assigned_to` must be a member of **this** organization.
- **Resource-level authorization.** A Member may update a task's status only if it's assigned to them.
- **Pagination & filtering.** `page`/`limit` in the query string (coerced to numbers by Zod, `limit` capped at e.g. 100) and a total count in `meta`.
- **Dynamic WHERE clauses done safely.** Build the list of conditions and the list of parameters side by side, so each filter adds `$n` and a value and nothing is ever concatenated.
- **Express route order.** `/tasks/stats` must be registered **before** `/tasks/:id`.

### Tasks

**Part A — Schema**

| Step | What to do |
|------|------------|
| **6.1** | **Migration `006_create_tasks.sql`.** Enums `task_status` (todo, in_progress, done) and `task_priority` (low, medium, high). Table `tasks` per ARCHITECTURE diagram 2b. `organization_id` FK ON DELETE CASCADE. `created_by` FK → users. `assigned_to` FK → users ON DELETE SET NULL, nullable. `status` defaults to todo, `priority` to medium. Indexes on `(organization_id, status)` and `(organization_id, assigned_to)`. Run it. |
| **6.2** | **Shared helper in members service:** "is this user a member of this org?" (returns true/false or the membership). Tasks will call it. Don't duplicate the query inside the tasks module. |
| **6.3** | **Tasks schemas.** Create: title (1–200), description (optional, max 2000), priority (optional enum), due_date (optional date string, not in the past if you want), assigned_to (optional UUID). Update: same fields, all optional, at least one required, **no** status or assignee (those have their own endpoints). Assign: `assigned_to` UUID **or null** (to unassign). Status: `status` enum. List query: `status`, `assignee` (UUID), `mine` (boolean), `page`, `limit`. Params: `id` UUID. |

**Part B — Endpoints**

| Step | What to do |
|------|------------|
| **6.4** | **`POST /api/tasks`** (owner, admin). If `assigned_to` is given, check it with the 6.2 helper (not a member → 400 `ASSIGNEE_NOT_IN_ORGANIZATION`). Insert with `organization_id` from membership and `created_by = req.user.id`. 201. |
| **6.5** | **`GET /api/tasks`** (any). Always filter by org, then add optional filters (`status`, `assignee`, `mine` = assigned to the caller). Join users for the assignee's name. Order by created_at desc. Paginate with LIMIT/OFFSET and run a separate COUNT for `meta.total`. |
| **6.6** | **`GET /api/tasks/stats`** (any). Owner/Admin: org-wide counts by status, completion %, overdue count (due_date before today and status not done), open tasks per assignee. Member: the same metrics filtered to their own tasks. Register this route **before** `/:id`. |
| **6.7** | **`GET /api/tasks/:id`** (any). Find by id **and** org → 404 if missing. |
| **6.8** | **`PATCH /api/tasks/:id`** (owner, admin). Update only the provided fields + `updated_at`, scoped by org. |
| **6.9** | **`PATCH /api/tasks/:id/assign`** (owner, admin). Validate the assignee as in 6.4, or accept null. Update. |
| **6.10** | **`PATCH /api/tasks/:id/status`** (any role, then resource check). Load the task scoped by org → 404. If the caller is a **member** and `assigned_to` isn't them → 403 `NOT_TASK_ASSIGNEE`. Moving to `done` sets `completed_at = now`. Moving away from `done` clears it. Update `updated_at`. |
| **6.11** | **`DELETE /api/tasks/:id`** (owner, admin). Delete scoped by org → 404 if no row was affected. 204 or 200. |

**Part C — Go back and connect**

| Step | What to do |
|------|------------|
| **6.12** | **Member removal (Phase 4.12 TODO).** Turn removal into a transaction: set `assigned_to = null` on the removed user's tasks **in this org** that aren't done, then delete the membership. Do the same in `leave` if you built it. |
| **6.13** | **Dashboard (Phase 5).** Owner/Admin: org task counts by status, overdue count, and top 5 overdue tasks. Everyone: "my tasks" counts and the next 5 tasks due. Reuse the stats queries from 6.6. |
| **6.14** | Swagger, isolation audit, commit. |

### Files

| Action | File |
|--------|------|
| Create | `src/db/migrations/006_create_tasks.sql`, `src/modules/tasks/tasks.{routes,controller,service,schema}.js` |
| Modify | `members.service.js` (helper + removal transaction), `dashboard.service.js`, `src/app.js` (mount `/api/tasks`), `openapi.js` |

### Database

| Table | Queries |
|-------|---------|
| `tasks` | insert · list with filters + count · find by id + org · update fields / assignee / status · delete · grouped counts for stats |
| `memberships` | assignee belongs to org? · removal transaction |
| `users` | assignee / creator names (join) |

### APIs

| Method | Endpoint | Auth | Role |
|--------|----------|------|------|
| POST | `/api/tasks` | JWT + membership | Owner, Admin |
| GET | `/api/tasks` | JWT + membership | Any |
| GET | `/api/tasks/stats` | JWT + membership | Any |
| GET | `/api/tasks/:id` | JWT + membership | Any |
| PATCH | `/api/tasks/:id` | JWT + membership | Owner, Admin |
| PATCH | `/api/tasks/:id/assign` | JWT + membership | Owner, Admin |
| PATCH | `/api/tasks/:id/status` | JWT + membership | Owner, Admin, assigned Member |
| DELETE | `/api/tasks/:id` | JWT + membership | Owner, Admin |

### Testing (Postman)

| # | As | Request | Expected |
|---|----|---------|----------|
| 1 | Admin A | Create task assigned to Member A (save `taskId`) | 201, status `todo` |
| 2 | Admin A | Create task assigned to a **Globex** user id | 400 `ASSIGNEE_NOT_IN_ORGANIZATION` |
| 3 | Member A | Create a task | 403 |
| 4 | Member A | `GET /tasks?mine=true` | Only their tasks |
| 5 | Member A | Status → `in_progress`, then `done` | 200. `completed_at` set |
| 6 | Member A | Status → `in_progress` again | 200. `completed_at` cleared |
| 7 | Member A | Change status of a task **not** assigned to them | 403 `NOT_TASK_ASSIGNEE` |
| 8 | Owner B | `GET /tasks/{{taskId}}` | 404 |
| 9 | Owner B | `PATCH /tasks/{{taskId}}/status` | 404 |
| 10 | Admin A | `GET /tasks?page=2&limit=2` after creating 5 tasks | 1 task, `meta.total` = 5 |
| 11 | Admin A | `GET /tasks?status=banana` | 400 |
| 12 | Owner A | `GET /tasks/stats` | Counts add up to the total, completion % correct |
| 13 | — | Set a task's `due_date` to yesterday in Neon → stats | overdue = 1 |
| 14 | Owner A | Remove Member A | Their open tasks now have `assigned_to = null`, done tasks unchanged |
| 15 | Each role | `GET /dashboard` | Task widgets appear per role |

### Completion criteria
- [ ] Tasks are fully scoped by org. Cross-org reads and writes return 404.
- [ ] Assignees are always members of the same org.
- [ ] Members can only move their own tasks.
- [ ] `completed_at` is consistent with status.
- [ ] Removing a member unassigns their open tasks.
- [ ] Dashboard shows task data. Committed.

---

## Phase 7 — Final polish

Short and optional, but it's what makes this look like a real project.

| Task | Why |
|------|-----|
| Set `cors` to allow only `CLIENT_URL` when `NODE_ENV` is production | Open CORS is fine locally, not in production |
| Walk the **security checklist** in ARCHITECTURE §12 line by line | Catches leftovers |
| Full isolation audit of every service function | The most important property of a multi-tenant app |
| Export your Postman collection to `docs/postman/` and commit it | Anyone (including future you) can re-run every test |
| Write `README.md`: setup, env vars, `npm run migrate`, `npm run dev`, link to `/api/docs` and these docs | First thing a reviewer or interviewer reads |
| Graceful shutdown in `server.js`: on SIGINT/SIGTERM, stop accepting requests and close the pool | Clean restarts in production |
| Later, if wanted: automated tests (Jest/Vitest + Supertest) for the Postman cases you wrote | Postman tables above translate directly into test cases |

---

### Quick reference: phase → files

| Phase | New folders/files |
|-------|-------------------|
| 0 | `config/env.js`, `utils/AppError.js`, `middlewares/{notFound,errorHandler,validate}.js`, `docs/openapi.js`, `.env.example` |
| 1 | `auth.schema.js`, `utils/jwt.js`, `middlewares/authenticate.js` |
| 2 | `migrations/004_…`, `utils/slugify.js`, `middlewares/loadMembership.js`, `modules/organizations/*` |
| 3 | `utils/roles.js`, `middlewares/requireRole.js`, `modules/members/*` |
| 4 | `migrations/005_…`, `utils/tokens.js`, `modules/invitations/*` |
| 5 | `modules/dashboard/*` |
| 6 | `migrations/006_…`, `modules/tasks/*` |
