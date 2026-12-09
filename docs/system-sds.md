# System-Level Software Design Specification (SDS)

> **Document ID:** SDS-SYS-01  
> **Milestone:** Final Project Delivery (Sprints 1–3 + Labs 5–7)  
> **Version:** 3.0.0 (Synchronized with Integrated Staging Release Candidate `f2083ad` / Issue `#59`)  
> **Course:** CPE 334 Introduction to Software Engineering in the Age of AI Agents  
> **Theme (#4):** E-Commerce or Ordering System (`CUSTOMER` / `OPERATOR`)

---

## 1. System Architecture and Component Responsibilities

The system uses a modular 3-tier client-server architecture packaged into a single unified Docker image (`Dockerfile`) for GCP Cloud Run, while retaining separate `client/` and `server/` services for local development and `docker-compose.yml`:

```mermaid
flowchart TD
    subgraph ClientTier ["Frontend Tier (React 18 + Vite + TypeScript)"]
        UI_AUTH["Auth Views (Sign In)"]
        UI_CUST["Customer Portal<br/>Catalog | Cart | My Orders + OrderTimeline + PaymentModal"]
        UI_OPER["Operator Portal<br/>Fulfillment Board + Summary + OperatorOrderAudit | OperatorProducts"]
    end

    subgraph ServerTier ["Application Tier (Node.js + Express + TypeScript)"]
        ROUTERS["REST API Routers<br/>/api/auth, /api/products, /api/orders,<br/>/api/operator, /api/webhooks"]
        AUTH_MW["JWT & RBAC Middleware<br/>authenticateToken (401) + requireRole (403)"]
        BIZ["Domain Services & Transactions<br/>Order Stock Lock | F-08 Audit | paymentSettlement.ts"]
    end

    subgraph DataTier ["Data Tier (PostgreSQL 16 + Prisma ORM 5)"]
        PRISMA["Prisma Client (ACID $transaction + SELECT ... FOR UPDATE)"]
        PG_DB[("PostgreSQL 16<br/>users, products, orders, order_items,<br/>order_status_events, payment_transactions,<br/>payment_webhook_events")]
    end

    UI_AUTH -->|"HTTP JSON"| ROUTERS
    UI_CUST -->|"HTTP JSON + Bearer JWT"| ROUTERS
    UI_OPER -->|"HTTP JSON + Bearer JWT"| ROUTERS
    ROUTERS --> AUTH_MW --> BIZ --> PRISMA --> PG_DB
```

### Component Responsibilities
1. **Frontend (`client/`):** Built with React 18, TypeScript, and Vite (`index.css`, `App.tsx`, `OperatorProducts.tsx`, `OrderTimeline.tsx`, `OperatorOrderAudit.tsx`, `PaymentModal.tsx`, `utils/orderValidation.ts`, `utils/orderSummary.ts`, `utils/authSession.ts`). Performs client-side input hygiene, renders role-appropriate portals, resets session/order/modal state cleanly across auth changes, and contains zero webhook secrets (`import.meta.env.DEV` strips dev payment simulation buttons from production bundles).
2. **Backend API (`server/`):** Built with Node.js, Express, and TypeScript (`app.ts`, `routes/auth.ts`, `routes/products.ts`, `routes/orders.ts`, `routes/operator.ts`, `routes/operatorProducts.ts`, `routes/webhooks.ts`, `services/paymentSettlement.ts`, `middleware/auth.ts`). Acts as the authoritative enforcer of RBAC, record isolation, inventory limits (`BR-LIMIT-05`), forward-only status transitions (`BR-05`), optimistic stock checks, row-locked concurrency, and timing-safe webhook verification.
3. **Database & ORM (`server/prisma/`):** PostgreSQL 16 managed via Prisma 5 ORM (`schema.prisma`, 4 additive migrations, and `seed.ts`). Guarantees relational integrity, cascade/restrict/set-null FK semantics, unique constraints (`email`, `order_id`, `session_id`, `event_id`), and atomic multi-table transactions.

---

## 2. Data Model and Entity-Relationship Design

```mermaid
erDiagram
    USER ||--o{ ORDER : "places"
    USER ||--o{ ORDER_STATUS_EVENT : "acts_on (SetNull)"
    PRODUCT ||--o{ ORDER_ITEM : "included_in (Restrict)"
    ORDER ||--|{ ORDER_ITEM : "contains (Cascade)"
    ORDER ||--o{ ORDER_STATUS_EVENT : "tracks (Cascade)"
    ORDER ||--o| PAYMENT_TRANSACTION : "settles (Cascade)"

    USER {
        string id PK "cuid"
        string email UK
        string password_hash "bcrypt >= 10 rounds"
        enum role "CUSTOMER | OPERATOR"
        datetime created_at
        datetime updated_at
    }

    PRODUCT {
        string id PK "cuid"
        string name
        string description "nullable"
        float price "THB > 0"
        int stock ">= 0"
        datetime archived_at "nullable soft-archive"
        datetime created_at
        datetime updated_at
    }

    ORDER {
        string id PK "cuid"
        string customer_id FK "references USER(id)"
        enum status "PENDING | CONFIRMED | SHIPPED | CANCELLED"
        float total_amount "authoritative server sum"
        boolean stock_restored "default false"
        datetime created_at
        datetime updated_at
    }

    ORDER_ITEM {
        string id PK "cuid"
        string order_id FK "references ORDER(id)"
        string product_id FK "references PRODUCT(id)"
        int quantity "> 0, <= 5 per SKU"
        float unit_price "snapshot price at checkout"
    }

    ORDER_STATUS_EVENT {
        string id PK "cuid"
        string order_id FK "references ORDER(id)"
        string actor_id FK "nullable -> USER(id)"
        enum from_status "OrderStatus"
        enum to_status "OrderStatus"
        datetime created_at
    }

    PAYMENT_TRANSACTION {
        string id PK "cuid"
        string order_id FK "unique -> ORDER(id)"
        string session_id UK "pay_sess_*"
        float amount
        string currency "default THB"
        enum status "PENDING | SUCCESS | FAILED | REFUND_REQUIRED"
        enum method "PROMPTPAY | CREDIT_CARD"
        string gateway_ref "nullable"
        datetime created_at
        datetime updated_at
    }

    PAYMENT_WEBHOOK_EVENT {
        string id PK "cuid"
        string event_id UK "gateway dedup key"
        string order_id "indexed"
        string session_id
        string status
        string gateway_ref "nullable"
        datetime created_at
    }
```

### Database Migrations & Seed (`server/prisma/`)
- **Migrations Applied Sequentially via `prisma migrate deploy`:**
  1. `20261107000000_init` — Initial `users`, `products`, `orders`, `order_items` tables and enums (`Role`, `OrderStatus`).
  2. `20261121000000_archive_products` — Adds `products.archived_at` for soft-archiving (`F-05`).
  3. `20261121010000_add_order_status_events` — Adds `order_status_events` table, composite index `(order_id, created_at, id)`, and `ON DELETE SET NULL` actor FK (`F-08`).
  4. `20261209000000_add_payment_tables` — Adds `PaymentStatus` & `PaymentMethod` enums, `orders.stock_restored`, `payment_transactions`, and `payment_webhook_events` (`F-09`).
- **Non-Destructive Seed (`server/prisma/seed.ts`):**
  - Upserts baseline demo accounts (`operator@store.com`, `alice@customer.com`, `bob@customer.com`) using `DEMO_USER_PASSWORD` / local dev defaults.
  - Inserts missing catalog products (`prod-keyboard-01` ฿1,500, `prod-mouse-02` ฿800, `prod-cable-03` ฿200) with `createMany(..., { skipDuplicates: true })` so existing Operator price/stock edits and archives persist across redeployments (`AC-F05-05`).

---

## 3. UI, API, and Access Conventions

### 3.1 UI Views & Navigation (`client/src/`)
- **Brand & Header:** Clean **TokTickIT** storefront branding with inline sign-in form (no hardcoded passwords or demo switcher buttons).
- **Public / Customer Tabs:**
  - `Product Catalog`: Active products, stock badges, quantity validation, `+ Cart` (`CUSTOMER` only), and `Buy Now`. Hidden purchase controls with `Operator view` badge when signed in as `OPERATOR`.
  - `Cart`: Multi-item cart table, stock & availability checks, authoritative server checkout (`F-06`).
  - `My Orders`: Persisted order history, `Pay` button (`PENDING` only, opens `PaymentModal` with `PROMPTPAY` / `CREDIT_CARD`, 2s polling, 5-min timeout, dev-only simulation), inline `Cancel Order` confirmation (`Confirm Cancel` / `Keep Order`, `F-07`), `CANCELLED (Refund Flagged)` badge when `REFUND_REQUIRED`, and expandable `View timeline` (`OrderTimeline`, `F-08`).
- **Operator Tabs:**
  - `Operator Order Management`: **Order & Sales Summary** bar (`Total Orders`, status counts, `Fulfilled Revenue`), order table with `Confirm` / `Cancel` (`PENDING`), `Ship` / `Cancel` (`CONFIRMED`), and expandable `View audit` (`OperatorOrderAudit`, displaying actor email/role or `"Actor unavailable"`).
  - `Product Management` (`OperatorProducts`): Create, edit details, optimistic stock adjustment, and soft-archive confirmation.

### 3.2 API Response Envelope
- **Success:** `{ "success": true, "data": { ... } }` (plus `message` / `duplicate` on webhook idempotency acknowledgments).
- **Error:** `{ "success": false, "error": { "code": "ERROR_CODE", "message": "..." } }`.

### 3.3 Complete Role & Permission Matrix (All 23 Endpoints)

| Operation | Method & Path | Public | Customer | Operator | Webhook Secret | Key Failure Codes |
|---|---|:---:|:---:|:---:|:---:|---|
| Health Check | `GET /api/health` | Allowed | Allowed | Allowed | - | - |
| Readiness Check | `GET /api/ready` | Allowed | Allowed | Allowed | - | `503` if DB unreachable |
| Register Customer | `POST /api/auth/register` | Allowed | - | - | - | `400 VALIDATION_ERROR` / `USER_EXISTS` |
| User Login | `POST /api/auth/login` | Allowed | Allowed | Allowed | - | `400`, `401 INVALID_CREDENTIALS` |
| Current Profile | `GET /api/auth/me` | Blocked | Allowed | Allowed | - | `401 UNAUTHORIZED` |
| Logout | `POST /api/auth/logout` | Allowed | Allowed | Allowed | - | - |
| Public Catalog | `GET /api/products` | Allowed | Allowed | Allowed | - | Filters `archived_at IS NULL` |
| Place Order / Cart | `POST /api/orders` | Blocked | Allowed | Blocked | - | `401`, `403`, `400 ORDER_QUANTITY_LIMIT_EXCEEDED` / `INSUFFICIENT_STOCK`, `404`, `409 PRODUCT_ARCHIVED` |
| Customer Order List | `GET /api/orders/my-orders` | Blocked | Allowed | Allowed* | - | `401` (scoped to `req.user.id`) |
| Order Detail & Timeline | `GET /api/orders/:id` | Blocked | Owner Only | Allowed | - | `401`, `403 FORBIDDEN` (stranger), `404` |
| Customer Cancel Order | `POST /api/orders/:id/cancel` | Blocked | Owner Only | Blocked | - | `401`, `403`, `404`, `409 INVALID_TRANSITION` / `STOCK_LIMIT` |
| Initiate Payment | `POST /api/orders/:id/pay` | Blocked | Owner Only | Blocked | - | `400 INVALID_PAYMENT_METHOD`, `401`, `403`, `404`, `409 INVALID_ORDER_STATUS` / `PAYMENT_ALREADY_SETTLED` |
| Read Payment Status | `GET /api/orders/:id/payment` | Blocked | Owner Only | Allowed | - | `401`, `403`, `404` |
| Dev Payment Simulator | `POST /api/orders/:id/simulate-payment` | Blocked | Owner Only (non-prod) | Blocked | Server-signed | `404` when `NODE_ENV=production`, `401`, `403`, `400` |
| List All Store Orders | `GET /api/operator/orders` | Blocked | Blocked | Allowed | - | `401`, `403 FORBIDDEN` |
| Order Audit Trail | `GET /api/operator/orders/:id/audit` | Blocked | Blocked | Allowed | - | `401`, `403`, `404 ORDER_NOT_FOUND` |
| Update Order Status | `PATCH /api/operator/orders/:id/status` | Blocked | Blocked | Allowed | - | `400 INVALID_STATUS` / `INVALID_TRANSITION`, `401`, `403`, `404`, `409` |
| Operator Catalog List / Create | `GET \| POST /api/operator/products` | Blocked | Blocked | Allowed | - | `400 INVALID_PRODUCT`, `401`, `403` |
| Operator Edit / Stock / Archive | `PATCH /:id`, `PATCH /:id/stock`, `POST /:id/archive` under `/api/operator/products` | Blocked | Blocked | Allowed | - | `400`, `401`, `403`, `404`, `409 PRODUCT_ARCHIVED` / `STOCK_CHANGED` |
| Payment Webhook | `POST /api/webhooks/payment` | Secret Required | - | - | Required (`X-Webhook-Secret`) | `401 INVALID_SIGNATURE`, `400`, `404`, `409`, `422 AMOUNT_MISMATCH` |

*\*`GET /api/orders/my-orders` requires authentication and filters strictly by `customer_id: req.user.id`.*

---

## 4. Authentication, Credentials, and Security Handling

1. **Password Security (`BR-01`):** `bcryptjs` with 10 salt rounds; `password_hash` is never returned in API payloads.
2. **JWT Session & Client Hygiene:** Signed Bearer tokens verified by `authenticateToken` (`middleware/auth.ts`). Logout and login transitions clear cached `myOrders`, `operatorOrders`, `cart`, `pendingCancelOrderId`, and `payingOrder`.
3. **Webhook & Simulator Isolation (`BR-09`, `NFR-04`):**
   - `POST /api/webhooks/payment` compares `X-Webhook-Secret` against `process.env.PAYMENT_WEBHOOK_SECRET` using `crypto.timingSafeEqual` (checking length parity before comparison).
   - `POST /api/orders/:id/simulate-payment` signs callbacks server-side and immediately returns `404` when `NODE_ENV === "production"`.
   - `PaymentModal.tsx` hides simulator buttons outside `import.meta.env.DEV`, guaranteeing zero secrets or simulator controls enter the Vite production bundle.
4. **Configuration & Zero Secrets (`NFR-04`):**
   - Required runtime variables (`DATABASE_URL`, `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `PORT`, `NODE_ENV`) are read exclusively from `process.env`.
   - Dummy placeholders live in `server/.env.example`; real secrets never enter Git or Docker image layers.

---

## 5. Configuration, CI/CD, and GCP Cloud Deployment Design

- **Unified Container (`Dockerfile`):** 3-stage multi-stage build:
  1. `client-builder` (`node:24-alpine`) compiles `client/` static assets (`npm run build`).
  2. `server-builder` (`node:24-alpine` + `openssl`) runs `prisma generate` and compiles TypeScript (`npm run build`).
  3. `production` (`node:24-alpine`, non-root `USER node`) serves both Express API routes and `/app/client/dist` on `$PORT` (default `3000`).
- **CI Quality Gate (`.github/workflows/ci-docker.yml`):** Triggers on pull requests to `main` and `staging*`, `workflow_call`, and `workflow_dispatch`. Job `test-and-docker` validates deploy scripts (`test_deploy_stub.sh`, `test_release_stub.sh`, `test_smoke.py`), spins up PostgreSQL 16, executes `prisma migrate deploy`, `prisma:seed`, backend Vitest suite, frontend Vitest + production build, and verifies the unified `Dockerfile` build.
- **Automated Deployment Pipeline (`.github/workflows/deploy.yml`):**
  - Triggers on pushes to `main` (or manual `workflow_dispatch` rollback with a 40-char commit SHA `image_tag`).
  - Runs reusable `ci-docker.yml` (`test-and-docker`), authenticates keyless via **Workload Identity Federation (WIF)**, pushes the SHA-tagged image to Artifact Registry (`asia-southeast1-docker.pkg.dev/$PROJECT_ID/toktickit/toktickit`), runs `deploy/release.sh` (resolves immutable `@sha256` digest $\rightarrow$ executes Cloud Run migration job `toktickit-migrate` $\rightarrow$ updates Cloud Run service `toktickit` connected to Cloud SQL `toktickit-pg` with secrets from GCP Secret Manager: `DATABASE_URL`, `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET`), and runs `deploy/smoke_test.py`.
