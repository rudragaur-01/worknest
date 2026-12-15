# WorkNest — Backend Architecture Blueprint

> Multi-tenant SaaS workspace management API
> Node.js · Express 5 · PostgreSQL (Neon) · JWT · bcrypt · Zod · Swagger

This document explains **how WorkNest works end to end** and **in what order to build it**. It contains no implementation code. Each section has a diagram and a short explanation next to it.

**Building it?** Follow the step-by-step guide in [IMPLEMENTATION_GUIDE.md](IMPLEMENTATION_GUIDE.md).

**Contents**

1. [Key design decisions](#1-key-design-decisions)
2. [System architecture](#2-system-architecture) — diagram 1, module map, folder layout
3. [Database design](#3-database-design) — diagram 2 (ER)
4. [Authentication](#4-authentication) — diagrams 3 & 4
5. [Request authentication & authorization](#5-request-authentication--authorization) — diagram 5
6. [Organization management](#6-organization-management) — diagram 6
7. [Team management & invitations](#7-team-management--invitations) — diagram 7
8. [Role-based access control & data isolation](#8-role-based-access-control--data-isolation) — diagram 8
9. [Dashboard](#9-dashboard) — diagram 9
10. [Task management (future)](#10-task-management-future) — diagram 10
11. [API development roadmap](#11-api-development-roadmap)
12. [Cross-cutting concerns](#12-cross-cutting-concerns)

---

## 1. Key design decisions

Most of the design follows from these five decisions. Read them first.

| # | Decision | Why |
|---|----------|-----|
| 1 | **The organization is never taken from the URL.** A user belongs to exactly one org (`memberships.user_id` is `UNIQUE`), so the server always knows the caller's org from their membership. Routes look like `/api/organizations/me` and `/api/members`, not `/api/organizations/:orgId/members`. | Removes a whole class of "user passes another org's id" bugs and keeps URLs simple. |
| 2 | **The JWT holds only the user id** (`sub`). Role and organization are loaded from the database on every protected request. | If an Owner demotes or removes someone, it takes effect on that user's next request instead of when the token expires. |
| 3 | **`organization_id` comes only from `req.membership`** (set by middleware) and is never read from the request body, params or query. | This is the core rule of tenant isolation. |
| 4 | **Invitation tokens are random, stored only as a hash, and single-use.** | A database leak doesn't expose usable tokens, and a token can't be replayed. |
| 5 | **Asking for another org's resource returns `404`, not `403`.** | You don't reveal that the resource exists. |

---

## 2. System architecture

### Diagram 1 — Overall system architecture

```mermaid
flowchart TB
    subgraph CLIENT["Clients"]
        FE["Web / Mobile frontend"]
        PM["Postman / Swagger UI"]
    end

    subgraph APP["Express application (Node.js)"]
        direction TB
        GM["Global middleware<br/>helmet · cors · express.json · rate limiter"]
        RT["Router /api<br/>/auth · /organizations · /members<br/>/invitations · /dashboard · /tasks"]
        subgraph CHAIN["Per-route middleware chain"]
            direction LR
            AU["authenticate<br/>verify JWT"] --> LM["loadMembership<br/>find org + role"] --> RR["requireRole<br/>owner / admin / member"] --> VA["validate<br/>Zod schema"]
        end
        CT["Controllers<br/>read req → call service → send res"]
        SV["Services<br/>business rules + SQL"]
        EH["Central error handler<br/>AppError / Zod / PG / JWT errors → JSON"]
        SW["Swagger docs<br/>/api/docs"]
    end

    subgraph DATA["Data layer"]
        POOL["pg Pool<br/>config/database.js"]
        DB[("Neon PostgreSQL<br/>users · organizations · memberships<br/>invitations · tasks")]
    end

    FE -->|"HTTPS + Bearer JWT"| GM
    PM --> GM
    GM --> RT --> CHAIN --> CT --> SV --> POOL --> DB
    AU -. "401" .-> EH
    LM -. "403" .-> EH
    RR -. "403" .-> EH
    VA -. "400" .-> EH
    SV -. "throws AppError" .-> EH
    EH -->|"JSON error"| FE
    CT -->|"JSON success"| FE
    PM -.-> SW
```

**How a request moves:** Client → global middleware → router → only the middleware that route needs → controller → service → PostgreSQL. Any layer can throw, and every error ends up in **one** error handler, so all error responses have the same shape.

Not every route uses the full chain. `register` and `login` are public, and some routes only need `authenticate` (see [§5](#which-routes-use-which-middleware)).

### Layer responsibilities

| Layer | Does | Does NOT |
|-------|------|----------|
| **Routes** (`*.routes.js`) | Map method + path to a middleware chain + controller. | Contain logic. |
| **Middleware** | Cross-cutting checks: JWT, membership lookup, role check, validation. Attaches `req.user`, `req.membership`. | Run business rules for a specific feature. |
| **Controller** (`*.controller.js`) | Read validated input + `req.membership`, call **one** service function, pick the status code, send JSON. | Talk to the DB or hold business rules. |
| **Service** (`*.service.js`) | Business rules (rank checks, "already in an org?"), SQL queries, transactions. Throws `AppError` on rule violations. | Touch `req`/`res`. |
| **Schema** (`*.schema.js`) | Zod schemas for body / params / query of each endpoint. | — |
| **Error handler** | Turns any thrown error into a consistent JSON response and status code. | — |

### Module relationships

```mermaid
flowchart LR
    subgraph mods["src/modules"]
        AUTH["auth"]
        ORG["organizations"]
        MEM["members"]
        INV["invitations"]
        DASH["dashboard"]
        TASK["tasks"]
    end

    subgraph shared["Shared code"]
        MW["middlewares<br/>authenticate · loadMembership<br/>requireRole · validate · errorHandler"]
        UT["utils<br/>AppError · jwt · token hashing · slugify"]
        CFG["config<br/>DB pool · env"]
    end

    AUTH -->|"issues the JWT checked by"| MW
    ORG -->|"creates Owner row in memberships"| MEM
    INV -->|"on accept, creates membership"| MEM
    TASK -->|"checks assignee is in same org"| MEM
    MEM -->|"on removal, unassigns open tasks"| TASK
    DASH -->|"reads"| ORG
    DASH -->|"reads"| MEM
    DASH -->|"reads"| INV
    DASH -->|"reads"| TASK
    mods --> MW
    mods --> UT
    mods --> CFG
```

Each module is self-contained (routes, controller, service, schema). **Dashboard only reads** other modules' tables, and nothing depends on it.

### Suggested folder layout

```
src/
├── app.js                   global middleware, mounts routers, notFound + errorHandler last
├── server.js
├── config/
│   ├── database.js          (exists) pg Pool
│   └── env.js               read + check required env vars (DATABASE_URL, JWT_SECRET, …)
├── db/
│   ├── migrate.js           (exists)
│   └── migrations/          001–003 exist → add 004_invitations, 005_tasks, 006_activity_logs
├── middlewares/
│   ├── authenticate.js
│   ├── loadMembership.js
│   ├── requireRole.js
│   ├── validate.js
│   ├── notFound.js
│   └── errorHandler.js
├── utils/
│   ├── AppError.js
│   ├── jwt.js               sign / verify helpers
│   ├── tokens.js            random invite token + SHA-256 hash
│   └── slugify.js
├── docs/
│   └── swagger.js
└── modules/
    ├── auth/                auth.routes · auth.controller · auth.service · auth.schema
    ├── organizations/       same four files
    ├── members/
    ├── invitations/
    ├── dashboard/
    └── tasks/
```

---

## 3. Database design

### Diagram 2a — Current schema (✅ already exists)

```mermaid
erDiagram
    USERS ||--o| MEMBERSHIPS : "has at most one"
    ORGANIZATIONS ||--|{ MEMBERSHIPS : "has one or more"

    USERS {
        uuid id PK
        text name
        text email UK
        text phone_no
        text password_hash
        timestamptz created_at
        timestamptz updated_at
    }
    ORGANIZATIONS {
        uuid id PK
        text name
        text description "nullable"
        text slug UK
        timestamptz created_at
        timestamptz updated_at
    }
    MEMBERSHIPS {
        uuid id PK
        uuid user_id FK, UK "UNIQUE = one org per user"
        uuid organization_id FK
        membership_role role "owner / admin / member"
        timestamptz created_at
        timestamptz updated_at
    }
```

- **users ↔ memberships is 1-to-0..1.** A newly registered user has no membership until they create an org or accept an invite.
- **organizations ↔ memberships is 1-to-many.** Every org has at least its Owner.
- `memberships` is the **join table that carries the role**. Roles are per-organization, not global, so they don't belong on `users`.
- Both FKs use `ON DELETE CASCADE`. Deleting an org removes its memberships, but the user accounts stay.

### Diagram 2b — Target schema (✅ existing + 🆕 proposed)

```mermaid
erDiagram
    USERS ||--o| MEMBERSHIPS : "belongs via"
    ORGANIZATIONS ||--|{ MEMBERSHIPS : "has"
    ORGANIZATIONS ||--o{ INVITATIONS : "NEW - sends"
    USERS ||--o{ INVITATIONS : "NEW - invited_by"
    ORGANIZATIONS ||--o{ TASKS : "NEW - owns"
    USERS ||--o{ TASKS : "NEW - created_by"
    USERS |o--o{ TASKS : "NEW - assigned_to"
    ORGANIZATIONS ||--o{ ACTIVITY_LOGS : "OPTIONAL - records"
    USERS |o--o{ ACTIVITY_LOGS : "OPTIONAL - actor"

    USERS {
        uuid id PK "EXISTING"
        text name
        text email UK
        text phone_no
        text password_hash
        timestamptz created_at
        timestamptz updated_at
    }
    ORGANIZATIONS {
        uuid id PK "EXISTING"
        text name
        text description
        text slug UK
        timestamptz created_at
        timestamptz updated_at
    }
    MEMBERSHIPS {
        uuid id PK "EXISTING"
        uuid user_id FK, UK
        uuid organization_id FK
        membership_role role
        timestamptz created_at
        timestamptz updated_at
    }
    INVITATIONS {
        uuid id PK "NEW - phase 4"
        uuid organization_id FK
        text email "invitee, stored lowercase"
        membership_role role "admin or member only"
        text token_hash UK "SHA-256 of the raw token"
        invitation_status status "pending / accepted / rejected / revoked / expired"
        uuid invited_by FK "users.id"
        timestamptz expires_at "e.g. now + 7 days"
        timestamptz responded_at "nullable"
        timestamptz created_at
    }
    TASKS {
        uuid id PK "NEW - phase 6"
        uuid organization_id FK
        text title
        text description "nullable"
        task_status status "todo / in_progress / done"
        task_priority priority "low / medium / high"
        uuid created_by FK "users.id"
        uuid assigned_to FK "users.id, nullable"
        date due_date "nullable"
        timestamptz completed_at "set when done"
        timestamptz created_at
        timestamptz updated_at
    }
    ACTIVITY_LOGS {
        uuid id PK "OPTIONAL - later"
        uuid organization_id FK
        uuid actor_id FK "users.id, nullable"
        text action "member.invited, task.completed ..."
        text entity_type "task / member / invitation"
        uuid entity_id
        jsonb metadata
        timestamptz created_at
    }
```

### Table status

| Table | Status | Purpose | Needed in |
|-------|--------|---------|-----------|
| `users` | ✅ Existing | Login identity, independent of any org | Phase 1 |
| `organizations` | ✅ Existing | Tenant | Phase 2 |
| `memberships` | ✅ Existing | User ↔ org link + role | Phase 2 |
| `invitations` | 🆕 Proposed | Pending invites with hashed single-use tokens | Phase 4 |
| `tasks` | 🆕 Proposed | Org-scoped tasks with assignee and status | Phase 6 |
| `activity_logs` | 💤 Optional | "Recent activity" feed on the dashboard, audit trail | Phase 5+ (skip if short on time) |

**Rule of thumb:** every table that holds tenant data (everything except `users`) has an `organization_id` column. That column is what isolation hangs on.

### Constraints & indexes to add (described, not written)

| Table | Constraint / index | Reason |
|-------|--------------------|--------|
| `memberships` | Index on `organization_id` | "List members of my org" is the most common query. |
| `memberships` | Partial unique index on `organization_id` **where role = owner** | Guarantees exactly one Owner per org at the database level. |
| `invitations` | Unique `token_hash` | Lookup by token, and no duplicates. |
| `invitations` | Partial unique on `(organization_id, email)` **where status = pending** | No duplicate pending invites to the same person. |
| `invitations` | CHECK: `role` is not `owner` | Ownership can't be handed out through an invite. |
| `tasks` | Index on `(organization_id, status)` and `(organization_id, assigned_to)` | Dashboard counts and "my tasks" lists. |
| `tasks` | `assigned_to` FK with `ON DELETE SET NULL` | A deleted user leaves tasks unassigned instead of deleting them. |
| `users` | Store `email` lowercased and trimmed (do it in the Zod schema) | Prevents `Bob@x.com` and `bob@x.com` being two accounts. |
| all | Set `updated_at` = now in every UPDATE (or with a trigger) | It does not change automatically. |

> **Expired invites:** no cron job needed. Whenever the code touches a `pending` invite whose `expires_at` has passed (preview, accept, reject, or a re-invite to the same email), it sets the status to `expired` right there. This also frees the "one pending invite per email" rule so the person can be invited again.

---

## 4. Authentication

### Diagram 3 — User registration and organization creation flow

```mermaid
flowchart TD
    A(["New user"]) --> B["POST /api/auth/register<br/>name, email, phone_no, password"]
    B --> C{"Zod validation OK?"}
    C -- No --> C1["400 Validation error"]
    C -- Yes --> D{"Email already registered?"}
    D -- Yes --> D1["409 Email already in use"]
    D -- No --> E["bcrypt hash of password<br/>cost factor 10–12"]
    E --> F[("INSERT into users")]
    F --> G["201 Created<br/>user returned WITHOUT password_hash"]
    G --> H["POST /api/auth/login → JWT"]
    H --> I{"User has a membership?"}
    I -- Yes --> J(["Open dashboard"])
    I -- No --> K{"What does the user want?"}
    K -->|"Start a company"| L["POST /api/organizations"]
    L --> M[("Transaction<br/>INSERT organization<br/>INSERT membership role = owner")]
    M --> N(["User is Owner"])
    K -->|"Join a company"| O["Open invite link<br/>POST /api/invitations/accept"]
    O --> P[("Transaction<br/>INSERT membership with invite role<br/>UPDATE invitation = accepted")]
    P --> Q(["User is Admin or Member"])
    N --> J
    Q --> J
```

- **Registering and joining an org are separate steps.** A user exists before they belong to any org, and there are exactly two ways to get a membership: create an org (become Owner) or accept an invite.
- The frontend decides what to show after login from the `organization` / `role` fields in the login (or `/auth/me`) response. If they are `null`, it shows the "Create or join an organization" screen.
- Check for a duplicate email before inserting, but **also** catch the database unique-violation error, because two simultaneous registrations can both pass the check.

### Diagram 4 — Login and JWT authentication flow

```mermaid
sequenceDiagram
    autonumber
    actor C as Client
    participant R as auth.routes
    participant V as validate (loginSchema)
    participant CT as auth.controller
    participant S as auth.service
    participant DB as PostgreSQL

    C->>R: POST /api/auth/login with email + password
    R->>V: check body
    alt invalid body
        V-->>C: 400 Validation error
    end
    V->>CT: validated body
    CT->>S: login(email, password)
    S->>DB: find user by email
    alt user not found
        S-->>C: 401 Invalid email or password
    else user found
        S->>S: bcrypt compare password with password_hash
        alt password wrong
            S-->>C: 401 Invalid email or password
        else password correct
            S->>S: sign JWT with sub = user.id, expires in 1 day
            S->>DB: find membership + organization of user
            S-->>CT: token, user, organization or null, role or null
            CT-->>C: 200 OK with token + profile
        end
    end
    Note over C: Client stores token and sends it as<br/>Authorization Bearer header on every request
```

**JWT contents**

| Claim | Value | Note |
|-------|-------|------|
| `sub` | user id (UUID) | The only identity data in the token. |
| `iat` | issued-at | Added automatically. |
| `exp` | expiry | Start with 1 day. Refresh tokens are a later improvement. |

**Do not put `role` or `organization_id` in the token** (see decision #2). The secret comes from `JWT_SECRET` in `.env`: a long random string, never committed.

**Login security notes**
- Use the **same message** ("Invalid email or password") for unknown email and wrong password, so attackers can't find out which emails are registered.
- Put a stricter `express-rate-limit` on `/api/auth/login` and `/api/auth/register` (for example 10 requests / 15 min per IP).

**`GET /api/auth/me`** returns the user's profile (never `password_hash`), plus their membership role and organization, or `null` if they don't have one yet. It needs `authenticate` only. It must **not** require a membership, because a brand-new user also needs to call it.

---

## 5. Request authentication & authorization

### Diagram 5 — Middleware chain for a protected request

```mermaid
flowchart TD
    A["Incoming request<br/>e.g. DELETE /api/members/:userId"] --> B["Global middleware<br/>helmet, cors, JSON parser, rate limit"]
    B --> C{"Public route?<br/>register, login, invite preview"}
    C -- Yes --> V
    C -- No --> D["authenticate"]
    D --> D1{"Authorization header has<br/>a Bearer token?"}
    D1 -- No --> E401["401 Unauthorized"]
    D1 -- Yes --> D2{"JWT verify OK?<br/>valid signature, not expired"}
    D2 -- No --> E401
    D2 -- Yes --> D3["req.user = id from token sub"]
    D3 --> L["loadMembership<br/>look up membership by user_id"]
    L --> L1{"Membership found?"}
    L1 -- No --> E403a["403 You are not part of an organization"]
    L1 -- Yes --> L2["req.membership = organizationId + role"]
    L2 --> R{"requireRole<br/>is role in the allowed list?"}
    R -- No --> E403b["403 Insufficient permissions"]
    R -- Yes --> V{"validate<br/>Zod: body, params, query"}
    V -- No --> E400["400 Validation error"]
    V -- Yes --> CT["Controller"]
    CT --> SV["Service<br/>business rules + SQL scoped by organizationId"]
    SV --> S1{"Rule broken, or row<br/>not in this org?"}
    S1 -- Yes --> E4xx["throw AppError<br/>403 / 404 / 409"]
    S1 -- No --> OK["2xx JSON response"]
    E401 & E403a & E403b & E400 & E4xx --> EH["Central error handler<br/>one consistent JSON error shape"]
```

The "public route?" diamond is not a runtime check. You make that decision **when you write the route**, by choosing which middleware to attach.

### Middleware reference

| Middleware | Reads | Sets | Fails with |
|------------|-------|------|------------|
| `authenticate` | `Authorization` header | `req.user = { id }` | 401: missing, malformed, bad signature, expired |
| `loadMembership` | `req.user.id` → `memberships` | `req.membership = { id, organizationId, role }` | 403 `NO_ORGANIZATION` |
| `requireRole(...roles)` | `req.membership.role` | — | 403 `FORBIDDEN` |
| `validate(schema)` | body / params / query | parsed, cleaned values | 400 `VALIDATION_ERROR` with field details |
| `errorHandler` | any thrown error | — | maps to status + JSON |

### Which routes use which middleware

| Chain | Used by |
|-------|---------|
| *(none)* + `validate` | `POST /auth/register`, `POST /auth/login`, `GET /invitations/preview/:token` |
| `authenticate` (+ `validate`) | `GET /auth/me`, `POST /organizations`, `POST /invitations/accept`, `POST /invitations/reject` |
| `authenticate` → `loadMembership` | Everything any role can do: `GET /organizations/me`, `GET /members`, `GET /dashboard`, `GET /tasks` … |
| `authenticate` → `loadMembership` → `requireRole(...)` | Anything restricted to certain roles: invites, member management, task create/assign … |

---

## 6. Organization management

### Diagram 6 — Organization creation workflow

```mermaid
sequenceDiagram
    autonumber
    actor U as Logged-in user
    participant MW as authenticate + validate
    participant CT as organizations.controller
    participant S as organizations.service
    participant DB as PostgreSQL

    U->>MW: POST /api/organizations with name, description
    MW->>CT: req.user.id + validated body
    CT->>S: createOrganization(userId, data)
    S->>DB: does this user already have a membership?
    alt already in an organization
        S-->>U: 409 You already belong to an organization
    else no membership
        S->>S: build slug from name, add short suffix if taken
        S->>DB: BEGIN (on one dedicated client)
        S->>DB: INSERT organization
        S->>DB: INSERT membership with role owner
        alt any insert fails
            S->>DB: ROLLBACK
            S-->>U: 409 (slug or membership conflict) or 500
        else both inserts succeed
            S->>DB: COMMIT
            S-->>CT: organization + role owner
            CT-->>U: 201 Created
        end
    end
```

- **Why a transaction:** without one, a failure between the two inserts leaves an organization with no Owner. Take a single client from the pool for the whole transaction (the same pattern `migrate.js` already uses). `pool.query` can run each statement on a different connection.
- **Race condition:** if the user double-clicks "Create", both requests can pass the "already a member?" check. The `UNIQUE(user_id)` constraint rejects the second insert. Catch that error and return 409.
- **Slug:** lowercase the name, replace spaces and symbols with `-`, and add a short random suffix if the slug is already taken (`acme` → `acme-x7k2`).

### Get & update

| Endpoint | Who | What happens |
|----------|-----|--------------|
| `GET /api/organizations/me` | Any role | Return the org from `req.membership.organizationId`, optionally with member count and the caller's role. |
| `PATCH /api/organizations/me` | Owner, Admin | Update `name` and/or `description` and set `updated_at`. Keep `slug` unchanged so links stay stable. |
| `DELETE /api/organizations/me` *(optional)* | Owner | Deletes the org. The cascade removes memberships, invitations and tasks. Ask for confirmation, for example the org name in the body. |

---

## 7. Team management & invitations

### Diagram 7a — Sending an invitation

```mermaid
sequenceDiagram
    autonumber
    actor A as Owner or Admin
    participant API as POST /api/invitations
    participant S as invitations.service
    participant DB as PostgreSQL
    actor I as Invitee

    A->>API: email + role
    API->>API: authenticate, loadMembership, requireRole owner/admin, validate
    API->>S: createInvitation(membership, email, role)
    S->>S: Admin trying to invite an admin? → 403
    S->>DB: is a user with this email already in any organization?
    alt already a member somewhere
        S-->>A: 409 User already belongs to an organization
    end
    S->>DB: pending, unexpired invite for this email in this org?
    alt pending invite exists
        S-->>A: 409 Invitation already pending
    end
    S->>S: rawToken = 32 cryptographically random bytes (hex)
    S->>S: tokenHash = SHA-256 of rawToken
    S->>DB: INSERT invitation with tokenHash, status pending, expires in 7 days
    S-->>A: 201 Created (in development, include the invite link)
    A-->>I: link like /invite?token=rawToken (email later, copy-paste for now)
```

- **Only the hash is stored.** The raw token exists in the link and nowhere else. To look up an invite, hash the incoming token and search by `token_hash`.
- Use Node's built-in crypto module for both the random bytes and the SHA-256. Never use `Math.random`.
- **Email sending is not part of the stack yet.** Until you add a provider, return the invite link in the response in development only.

### Diagram 7b — Accepting an invitation (member onboarding)

```mermaid
sequenceDiagram
    autonumber
    actor I as Invitee
    participant FE as Frontend invite page
    participant API as WorkNest API
    participant DB as PostgreSQL

    I->>FE: opens invite link containing token
    FE->>API: GET /api/invitations/preview/:token (public)
    API->>DB: find invitation by hash of token
    API-->>FE: org name, invited email, role, valid or expired
    FE->>I: shows "Join Acme as Member"
    alt invitee has no account yet
        I->>API: POST /api/auth/register using the invited email
    end
    I->>API: POST /api/auth/login → JWT
    I->>API: POST /api/invitations/accept with token in body + Bearer JWT
    API->>DB: BEGIN
    API->>DB: find invitation by token hash and lock the row
    Note over API,DB: Checks - exists, status pending, not expired,<br/>invite email matches logged-in user email,<br/>user has no membership yet
    alt any check fails
        API->>DB: ROLLBACK
        API-->>I: 404 not found / 410 expired / 403 wrong email / 409 already in org or already used
    else all checks pass
        API->>DB: INSERT membership with the invite role
        API->>DB: UPDATE invitation to accepted, responded_at = now
        API->>DB: COMMIT
        API-->>I: 200 You joined the organization
    end
```

- **Single use:** the status changes from `pending` to `accepted` in the same transaction that creates the membership, and the row is locked while it runs. A second attempt finds `accepted` and fails.
- **Email must match:** a leaked link is useless to anyone not logged in as the invited email.
- **Accept/reject need `authenticate` only**, not `loadMembership`, because the user has no org yet.
- **Reject** (`POST /api/invitations/reject`) runs the same lookup and email check, then sets `status = rejected`. No membership is created.

### Diagram 7c — Invitation lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending : Owner/Admin sends invite
    pending --> accepted : invitee accepts
    pending --> rejected : invitee rejects
    pending --> revoked : Owner/Admin cancels
    pending --> expired : expires_at passed (marked when next touched)
    accepted --> [*]
    rejected --> [*]
    revoked --> [*]
    expired --> [*]
```

Only `pending` invites can change state. Every other state is final. To invite the same person again, create a new invite.

### Diagram 7d — Updating roles and removing members

```mermaid
flowchart TD
    subgraph ROLE["PATCH /api/members/:userId/role (Owner only)"]
        R1["Body: role = admin or member"] --> R2{"Target is in my org?"}
        R2 -- No --> R404["404 Member not found"]
        R2 -- Yes --> R3{"Target is the Owner?"}
        R3 -- Yes --> R403["403 Owner role cannot be changed here"]
        R3 -- No --> R4["UPDATE membership role + updated_at"] --> R200["200 Role updated"]
    end

    subgraph REMOVE["DELETE /api/members/:userId (Owner or Admin)"]
        D1{"Target is in my org?"} -- No --> D404["404 Member not found"]
        D1 -- Yes --> D2{"Target is myself?"}
        D2 -- Yes --> D400["400 Use leave instead"]
        D2 -- No --> D3{"Does my role outrank the target's?"}
        D3 -- No --> D403["403 You cannot remove this user"]
        D3 -- Yes --> D4["Transaction<br/>unassign their open tasks<br/>DELETE membership"] --> D200["200 Removed<br/>user account remains, can join another org"]
    end
```

- **Rank rule:** Owner (3) outranks Admin (2), which outranks Member (1). You may only manage people **strictly below** your rank. An Admin can remove Members but not other Admins, and nobody can remove the Owner.
- `owner` is never a valid value for the role-update body. Transferring ownership is a separate, later endpoint.
- Removing a membership **does not delete the user**. It frees them to join or create another org.
- **Optional `POST /api/members/leave`:** Admin and Member can leave. The Owner must transfer ownership or delete the org first.

---

## 8. Role-based access control & data isolation

### Permission matrix

| Action | Owner | Admin | Member |
|--------|:-----:|:-----:|:------:|
| View organization details | ✅ | ✅ | ✅ |
| Update organization name / description | ✅ | ✅ | ❌ |
| Delete organization | ✅ | ❌ | ❌ |
| View member list | ✅ | ✅ | ✅ |
| Invite with role **member** | ✅ | ✅ | ❌ |
| Invite with role **admin** | ✅ | ❌ | ❌ |
| List / revoke pending invitations | ✅ | ✅ | ❌ |
| Change a member's role (member ↔ admin) | ✅ | ❌ | ❌ |
| Remove an Admin | ✅ | ❌ | ❌ |
| Remove a Member | ✅ | ✅ | ❌ |
| Remove the Owner | ❌ | ❌ | ❌ |
| Leave organization | ❌ *(transfer first)* | ✅ | ✅ |
| View tasks | ✅ all | ✅ all | ✅ all in org |
| Create / edit / delete tasks | ✅ | ✅ | ❌ |
| Assign tasks | ✅ | ✅ | ❌ |
| Update task status | ✅ any | ✅ any | ✅ **only tasks assigned to them** |
| Dashboard | Owner view | Admin view | Member view |

### Diagram 8 — Role-based access control flow (two layers)

```mermaid
flowchart TD
    A["Authenticated request<br/>req.membership.role is known"] --> B{"Layer 1 - requireRole<br/>is this role allowed on this route?"}
    B -- No --> X1["403 Forbidden"]
    B -- Yes --> C{"Layer 2 - service rule<br/>does the action target a specific<br/>person or resource?"}
    C -- No --> OK["Run action, scoped to own organization"]
    C -- Yes --> D["Load target WHERE id matches<br/>AND organization_id = my org"]
    D --> E{"Target found?"}
    E -- No --> X2["404 Not found"]
    E -- Yes --> F{"Resource rule passes?<br/>e.g. my rank outranks target,<br/>or task is assigned to me"}
    F -- No --> X3["403 Not allowed on this resource"]
    F -- Yes --> OK
```

- **Layer 1 (route level)** answers "can this role ever call this endpoint?" Put it in the route definition, for example *only Owner/Admin can POST /tasks*.
- **Layer 2 (service level)** answers "can this person do it **to this specific thing**?" For example, an Admin removing an Admin, or a Member updating someone else's task. It depends on data, so it belongs in the service.

### Organization-level data isolation

```mermaid
flowchart LR
    subgraph OA["Org A - Acme"]
        UA["Alice (admin)"]
    end
    subgraph OB["Org B - Globex"]
        UB["Bob (owner)"]
    end
    UA -->|"JWT sub = Alice"| MW["loadMembership"]
    UB -->|"JWT sub = Bob"| MW
    MW -->|"organizationId = Acme"| QA["tasks filtered by organization_id = Acme"]
    MW -->|"organizationId = Globex"| QB["tasks filtered by organization_id = Globex"]
    QA --> DB[("One shared PostgreSQL database<br/>every tenant row tagged with organization_id")]
    QB --> DB
```

**Isolation rules. Check every service function against them:**

1. `organizationId` comes **only** from `req.membership`. Never from body, params or query.
2. **Every** query on a tenant table filters by `organization_id`, including lookups by id. Searching `tasks` by `id` alone is a bug. Search by `id` **and** `organization_id`.
3. Row not found in your org → **404**, even if it exists in another org.
4. When a request references another entity (for example `assigned_to`), verify that entity belongs to the **same** org before saving.
5. Select explicit columns. Never return `password_hash`.
6. Always use parameterized queries (`$1`, `$2`). Never concatenate input into SQL.

---

## 9. Dashboard

### Diagram 9 — Dashboard access flow for all three roles

```mermaid
flowchart TD
    A["GET /api/dashboard"] --> B["authenticate → loadMembership"]
    B --> C{"req.membership.role"}
    C -->|"owner"| O["Owner dashboard builder"]
    C -->|"admin"| AD["Admin dashboard builder"]
    C -->|"member"| M["Member dashboard builder"]
    O --> Q[("Scoped queries run in parallel<br/>all filtered by organization_id")]
    AD --> Q
    M --> Q
    Q --> R["200 JSON<br/>role + the widgets for that role"]
```

**One endpoint, role-shaped response.** The frontend calls a single URL and the service decides what to include. That is simpler than three endpoints and three sets of role checks.

### What each role sees

| Widget | Owner | Admin | Member |
|--------|:-----:|:-----:|:------:|
| Organization name, slug, created date | ✅ | ✅ | ✅ |
| Total members + count by role | ✅ | ✅ | total only |
| Pending invitations (count + list) | ✅ | ✅ | ❌ |
| Recently joined members | ✅ | ✅ | ❌ |
| Org-wide task counts by status *(after phase 6)* | ✅ | ✅ | ❌ |
| Overdue tasks across org *(after phase 6)* | ✅ | ✅ | ❌ |
| **My** assigned tasks + my counts by status *(after phase 6)* | ✅ | ✅ | ✅ |
| Recent activity *(only if `activity_logs` exists)* | ✅ | ✅ | own only |

Build the dashboard in two steps. Phase 5 ships it with org and member data only. When tasks exist (phase 6), add task stats to the same endpoint.

---

## 10. Task management (future)

### Diagram 10 — Task management workflow

```mermaid
flowchart TD
    A["Owner/Admin: POST /api/tasks<br/>title, description, priority, due_date, assigned_to (optional)"] --> B{"assigned_to given?"}
    B -- Yes --> C{"Assignee is a member<br/>of the same org?"}
    C -- No --> X["400 Assignee is not in your organization"]
    C -- Yes --> D
    B -- No --> D[("INSERT task<br/>status = todo<br/>organization_id from membership<br/>created_by = req.user.id")]
    D --> E["Owner/Admin may assign or reassign<br/>PATCH /api/tasks/:id/assign"]
    E --> F["Someone changes status<br/>PATCH /api/tasks/:id/status"]
    F --> G{"Caller's role?"}
    G -->|"owner or admin"| H["Allowed on any task in org"]
    G -->|"member"| I{"Task is assigned to me?"}
    I -- No --> X2["403 Only the assignee can update this task"]
    I -- Yes --> H
    H --> J{"New status is done?"}
    J -- Yes --> K["Set completed_at = now"]
    J -- No --> L["Clear completed_at"]
    K --> P["Progress tracking<br/>counts per status, completion %, overdue list"]
    L --> P
```

### Task status lifecycle

```mermaid
stateDiagram-v2
    [*] --> todo : task created
    todo --> in_progress : work started
    in_progress --> done : finished
    in_progress --> todo : paused
    done --> in_progress : reopened
    done --> [*]
```

### Progress tracking (what `GET /api/tasks/stats` computes)

| Metric | How it's derived |
|--------|------------------|
| Count per status | Group org tasks by `status` |
| Completion % | done ÷ total × 100 |
| Overdue | `due_date` before today **and** `status` ≠ done |
| Per-assignee load | Group open tasks by `assigned_to` (Owner/Admin only) |
| Member's own progress | Same metrics filtered to `assigned_to = me` |

When a member is removed (diagram 7d), set `assigned_to` to null on their **open** tasks in the same transaction, so tasks don't point at someone outside the org.

---

## 11. API development roadmap

```mermaid
flowchart LR
    P0["Phase 0<br/>Foundation<br/>mostly done"] --> P1["Phase 1<br/>Authentication"]
    P1 --> P2["Phase 2<br/>Organizations"]
    P2 --> P3["Phase 3<br/>RBAC + isolation"]
    P3 --> P4["Phase 4<br/>Team management"]
    P4 --> P5["Phase 5<br/>Dashboard"]
    P5 --> P6["Phase 6<br/>Tasks"]
    P6 -.->|"add task stats"| P5
```

Finish each phase, including its Swagger docs, and test it in Postman before starting the next.

### Phase 0 — Foundation (no business endpoints)

| Item | Status |
|------|--------|
| Express app with helmet, cors, JSON parser | ✅ done |
| `GET /api/health` | ✅ done |
| Migration runner + `users`, `organizations`, `memberships` | ✅ done |
| `AppError` class + central `errorHandler` + `notFound` handler | ⬜ |
| `validate(schema)` middleware | ⬜ |
| `config/env.js`: fail fast if `DATABASE_URL` / `JWT_SECRET` is missing | ⬜ |
| Swagger UI at `/api/docs` with a `bearerAuth` security scheme | ⬜ |

### Phase 1 — Authentication

| Method | Endpoint | Purpose | Auth | Role | Tables |
|--------|----------|---------|------|------|--------|
| POST | `/api/auth/register` | Create user account | Public (rate-limited) | — | users |
| POST | `/api/auth/login` | Check credentials, return JWT + org context | Public (rate-limited) | — | users, memberships, organizations |
| GET | `/api/auth/me` | Logged-in user's profile, org and role (or null) | JWT | — (no org needed) | users, memberships, organizations |

**Build here:** bcrypt hashing, JWT sign/verify utils, `authenticate` middleware.

### Phase 2 — Organization management

| Method | Endpoint | Purpose | Auth | Role | Tables |
|--------|----------|---------|------|------|--------|
| POST | `/api/organizations` | Create org, caller becomes Owner (transaction) | JWT, **must have no org** | — | organizations, memberships |
| GET | `/api/organizations/me` | Get my organization | JWT + membership | Any | organizations, memberships |

**Build here:** `loadMembership` middleware, slug generation, first transaction.

### Phase 3 — Authorization & isolation

| Method | Endpoint | Purpose | Auth | Role | Tables |
|--------|----------|---------|------|------|--------|
| PATCH | `/api/organizations/me` | Update name / description | JWT + membership | Owner, Admin | organizations |
| DELETE | `/api/organizations/me` | Delete organization *(optional)* | JWT + membership | Owner | organizations (+ cascades) |
| GET | `/api/members` | List members of my org (name, email, role, joined date) | JWT + membership | Any | memberships, users |
| GET | `/api/members/:userId` | One member's details | JWT + membership | Any | memberships, users |

**Build here:** `requireRole` middleware, role-rank helper, the "always filter by org" habit.
**Test isolation:** create two orgs with two users and confirm neither can see the other's data.

### Phase 4 — Team management

| Method | Endpoint | Purpose | Auth | Role | Tables |
|--------|----------|---------|------|------|--------|
| POST | `/api/invitations` | Invite someone by email with a role | JWT + membership | Owner (any role), Admin (member only) | invitations, users, memberships |
| GET | `/api/invitations` | List my org's invitations (filter by status) | JWT + membership | Owner, Admin | invitations, users |
| DELETE | `/api/invitations/:id` | Revoke a pending invitation | JWT + membership | Owner, Admin | invitations |
| GET | `/api/invitations/preview/:token` | Show org name / role before joining | Public | — | invitations, organizations |
| POST | `/api/invitations/accept` | Join org using token (in body) | JWT, **must have no org** | — | invitations, memberships, users |
| POST | `/api/invitations/reject` | Decline invite using token (in body) | JWT | — | invitations, users |
| PATCH | `/api/members/:userId/role` | Promote / demote between admin and member | JWT + membership | Owner | memberships |
| DELETE | `/api/members/:userId` | Remove someone from the org | JWT + membership | Owner, Admin (rank rule) | memberships, tasks* |
| POST | `/api/members/leave` | Leave the org *(optional)* | JWT + membership | Admin, Member | memberships, tasks* |

\* Tasks are only touched once phase 6 exists.

**Build here:** invitations migration, token generation + hashing, row-locking transaction, rank checks.

### Phase 5 — Dashboard

| Method | Endpoint | Purpose | Auth | Role | Tables |
|--------|----------|---------|------|------|--------|
| GET | `/api/dashboard` | Role-specific summary for the caller's org | JWT + membership | Any (response depends on role) | organizations, memberships, users, invitations (+ tasks after phase 6) |

### Phase 6 — Task management

| Method | Endpoint | Purpose | Auth | Role | Tables |
|--------|----------|---------|------|------|--------|
| POST | `/api/tasks` | Create a task (optionally assigned) | JWT + membership | Owner, Admin | tasks, memberships |
| GET | `/api/tasks` | List org tasks. Filters: `status`, `assignee`, `mine=true`, pagination | JWT + membership | Any | tasks, users |
| GET | `/api/tasks/stats` | Progress summary | JWT + membership | Any (Members get their own stats) | tasks |
| GET | `/api/tasks/:id` | Task details | JWT + membership | Any | tasks, users |
| PATCH | `/api/tasks/:id` | Edit title, description, priority, due date | JWT + membership | Owner, Admin | tasks |
| PATCH | `/api/tasks/:id/assign` | Assign / reassign / unassign | JWT + membership | Owner, Admin | tasks, memberships |
| PATCH | `/api/tasks/:id/status` | Change status | JWT + membership | Owner, Admin, or the assigned Member | tasks |
| DELETE | `/api/tasks/:id` | Delete a task | JWT + membership | Owner, Admin | tasks |

> Register `/api/tasks/stats` **before** `/api/tasks/:id`. Otherwise Express treats `stats` as an `:id`.

### Later (only if you need them)

- Ownership transfer: `POST /api/organizations/me/transfer-ownership` (Owner → existing Admin, in one transaction).
- Refresh tokens and logout.
- Email delivery for invitations.
- `activity_logs` + "recent activity" on the dashboard.
- Pagination on every list endpoint.

---

## 12. Cross-cutting concerns

### Validation (Zod)

- One schema per endpoint, kept in `<module>.schema.js`. The `validate` middleware parses body, params and query before the controller runs.
- Normalize while validating: trim strings and lowercase emails. Enforce password rules (for example a minimum of 8 characters) and UUID format for `:id` / `:userId` params.
- In **Express 5**, `req.query` is read-only. Store the parsed result somewhere of your own (for example `req.validated`) instead of overwriting `req.query`.

### Error handling

```mermaid
flowchart LR
    S["Service throws"] --> T{"What kind of error?"}
    T -->|"AppError"| A1["its own status + code"]
    T -->|"ZodError"| A2["400 VALIDATION_ERROR + field list"]
    T -->|"JWT error"| A3["401 UNAUTHORIZED"]
    T -->|"Postgres unique violation 23505"| A4["409 CONFLICT"]
    T -->|"Postgres FK violation 23503"| A5["400 BAD_REFERENCE"]
    T -->|"anything else"| A6["500 INTERNAL_ERROR<br/>log it, hide details in production"]
```

- **Express 5 forwards rejected promises from async handlers to the error handler automatically.** You don't need try/catch in every controller. Services throw, and the error handler responds.
- Register `notFound` and then `errorHandler` **last** in `app.js`, after all routers.

**Response shape (keep it identical everywhere)**

| Case | Fields |
|------|--------|
| Success | `success: true`, `data` (object or list), optional `meta` (pagination) |
| Error | `success: false`, `error.code` (e.g. `FORBIDDEN`), `error.message` (human-readable), optional `error.details` (validation fields) |

### HTTP status code guide

| Code | When |
|------|------|
| 200 / 201 / 204 | OK / created / deleted with no body |
| 400 | Validation failed or business rule broken by the input |
| 401 | Missing, invalid or expired JWT, or wrong login credentials |
| 403 | Logged in but not allowed (role, rank, not assignee, no org) |
| 404 | Not found **in your org** |
| 409 | Conflict: duplicate email, already in an org, invite already used/pending |
| 410 | Invitation expired |
| 429 | Rate limit hit |
| 500 | Unexpected server error |

### Swagger

- Document each endpoint as you build it, not all at the end.
- Define a `bearerAuth` security scheme once and mark protected endpoints with it, so you can click "Authorize" in Swagger UI and test with a real token.
- Write the role requirement in each endpoint's description, for example "Owner, Admin".

### Security checklist

- [ ] Passwords hashed with bcrypt (cost 10–12). `password_hash` is never returned.
- [ ] `JWT_SECRET` is long and random and only in `.env` (which is git-ignored).
- [ ] Rate limit on `/api/auth/*` and `/api/invitations/accept`.
- [ ] Generic login error message.
- [ ] Every SQL statement parameterized.
- [ ] Every tenant query filtered by `organization_id` from `req.membership`.
- [ ] Invite tokens random (crypto), hashed at rest, expiring, single-use, email-bound.
- [ ] CORS limited to your frontend's origin in production.
- [ ] Multi-step writes (create org, accept invite, remove member) run in a transaction.
