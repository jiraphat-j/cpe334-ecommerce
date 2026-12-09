# TokTickIT — CPE 334 E-Commerce Ordering System

> **Course:** CPE 334 Introduction to Software Engineering in the Age of AI Agents (Semester 1/2026, KMUTT)  
> **Team Members:**
> - Jiraphat Jarernpipattada (`@jiraphat-j`, `67070507217`)
> - Thanaporn Buntarikmas (`@thanapornboont-star`, `67070507204`)  
> **Theme (#4):** E-Commerce or Ordering System (`CUSTOMER` / `OPERATOR`)  
> **Repository:** https://github.com/jiraphat-j/cpe334-ecommerce  

---

## 1. Project Overview

**TokTickIT** is a full-stack E-Commerce Ordering System engineered across three sprints and Labs 5–7 under contract-first specification, TDD (`Red -> Green`), peer-reviewed Git workflows, and automated Cloud Run / Cloud SQL deployment.

### Delivered Capabilities (Sprints 1–3 + Lab 7)
* **Authentication & Access Control (`F-01`):**
  * Customer registration and email/password authentication with `bcryptjs` (10 rounds) and signed Bearer JWT (`POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`).
  * Strict backend RBAC (`401 Unauthorized` unauthenticated, `403 Forbidden` on role or customer record-ownership mismatch).
* **Catalog & Operator Inventory Management (`F-02`, `F-05`):**
  * Public active catalog (`GET /api/products`) filtering out soft-archived items.
  * Operator product creation, detail editing, optimistic stock adjustments (`expectedStock` guard $\rightarrow$ `409 STOCK_CHANGED`), and idempotent soft-archiving (`OperatorProducts`).
* **Single-Item & Multi-Item Atomic Checkout (`F-03`, `F-06`, `BR-LIMIT-05`):**
  * Single-item `Buy Now` and multi-item `Cart` checkout (`POST /api/orders`) executed in an atomic `prisma.$transaction` with sorted `productId` locking to prevent deadlocks.
  * Enforces stock integrity (`BR-03`), archived SKU protection (`409 PRODUCT_ARCHIVED`), authoritative server-side database pricing (`BR-04`), and a **5-unit maximum per SKU per order** (`400 ORDER_QUANTITY_LIMIT_EXCEEDED`, Lab 7).
* **Customer Self-Cancellation (`F-07`):**
  * Owner-only cancellation of `PENDING` orders (`POST /api/orders/:id/cancel`) using `FOR UPDATE` row locking and single-restoration tracking (`stock_restored`), restoring stock even for archived products.
* **Order Fulfillment, Timeline & Operator Audit (`F-04`, `F-08`):**
  * Operator Fulfillment Board with live **Order & Sales Summary** (`Total Orders`, status counts, `Fulfilled Revenue`), forward-only transitions (`PENDING` $\rightarrow$ `CONFIRMED` \| `CANCELLED`, `CONFIRMED` $\rightarrow$ `SHIPPED` \| `CANCELLED`), and immutable `OrderStatusEvent` logging.
  * Customer `View timeline` (`OrderTimeline`, omits actor IDs) and protected Operator `View audit` (`GET /api/operator/orders/:id/audit`, displays actor identity or `"Actor unavailable"` when deleted).
* **Simulated Payment Gateway & Webhooks (`F-09`):**
  * PromptPay QR / Credit Card session initiation (`POST /api/orders/:id/pay` with `FOR UPDATE` serialization), status polling (`GET /api/orders/:id/payment`), and `PaymentModal` UI.
  * Timing-safe webhook callback handler (`POST /api/webhooks/payment` verified via `X-Webhook-Secret`), `event_id` + `P2002` replay deduplication, full 15-row settlement matrix, and dev-only simulation endpoint (`404` when `NODE_ENV=production`, zero secrets in client bundle).

---

## 2. Technology Stack & Architecture

```mermaid
flowchart TD
    subgraph ClientTier ["Frontend Tier (client/)"]
        UI["React 18 SPA (TypeScript + Vite)"]
        Tabs["Catalog | Cart | My Orders (PaymentModal + OrderTimeline) | Operator Board (Audit + Summary) | Product Management"]
    end

    subgraph APITier ["Application Tier (server/)"]
        Router["Express.js REST Routers (/api/auth, /products, /orders, /operator, /webhooks)"]
        AuthMW["JWT & RBAC Middleware + X-Webhook-Secret Verification"]
        Biz["Atomic Order Transactions, F-08 Audit & paymentSettlement.ts"]
    end

    subgraph DataTier ["Data Tier (PostgreSQL 16)"]
        Prisma["Prisma ORM 5.22 (4 Additive Migrations)"]
        DB[("PostgreSQL 16 (users, products, orders, order_items, order_status_events, payment_transactions, payment_webhook_events)")]
    end

    UI -->|"HTTP JSON + Bearer JWT"| Router
    Router --> AuthMW --> Biz --> Prisma --> DB
```

* **Frontend:** React 18, TypeScript, Vite, Vitest
* **Backend:** Node.js 24 LTS (Docker) / 22+, Express.js, TypeScript, Prisma 5 (`@prisma/client`), `bcryptjs`, `jsonwebtoken`, Vitest, Supertest
* **Database:** PostgreSQL 16
* **CI/CD & Cloud:** GitHub Actions (`.github/workflows/ci-docker.yml`, `deploy.yml`), multi-stage `Dockerfile`, GCP Cloud Run (`toktickit`), Cloud Run Migration Job (`toktickit-migrate`), Cloud SQL (`toktickit-pg`), Secret Manager, Workload Identity Federation (WIF)

---

## 3. Complete API Specification (All 23 Endpoints)

| Method | Endpoint | Access Control | Description |
|---|---|:---:|---|
| `GET` | `/api/health` | Public | Container health probe |
| `GET` | `/api/ready` | Public | Database connectivity readiness probe (`200` / `503`) |
| `POST` | `/api/auth/register` | Public | Register new `CUSTOMER` account |
| `POST` | `/api/auth/login` | Public | Authenticate user and receive JWT |
| `GET` | `/api/auth/me` | Authenticated | Retrieve current authenticated user profile |
| `POST` | `/api/auth/logout` | Public (stateless) | Acknowledge client session logout |
| `GET` | `/api/products` | Public | List active (`archived_at IS NULL`) products and stock |
| `POST` | `/api/orders` | `CUSTOMER` | Single-item or multi-item atomic checkout (`<= 5` units/SKU) |
| `GET` | `/api/orders/my-orders` | Authenticated | List caller's own orders with line items and payment summary |
| `GET` | `/api/orders/:id` | Owner / `OPERATOR` | Get order details + `timeline` (`actor_id` hidden) |
| `POST` | `/api/orders/:id/cancel` | `CUSTOMER` (Owner) | Cancel `PENDING` order, log event, and restore stock atomically |
| `POST` | `/api/orders/:id/pay` | `CUSTOMER` (Owner) | Create or reuse active `PENDING` payment session (`PROMPTPAY` \| `CREDIT_CARD`) |
| `GET` | `/api/orders/:id/payment` | Owner / `OPERATOR` | Read payment transaction status (`UNPAID` before initiation) |
| `POST` | `/api/orders/:id/simulate-payment` | `CUSTOMER` (Owner, non-prod) | Server-signed payment simulator (`404` when `NODE_ENV=production`) |
| `GET` | `/api/operator/orders` | `OPERATOR` | List all store orders across all customers |
| `GET` | `/api/operator/orders/:id/audit` | `OPERATOR` | Read full transition audit log including actor info (`403` for Customers) |
| `PATCH` | `/api/operator/orders/:id/status` | `OPERATOR` | Forward-only status transition (`CONFIRMED`, `SHIPPED`, `CANCELLED`) + event |
| `GET \| POST` | `/api/operator/products` | `OPERATOR` | List all products (incl. archived) / create new product |
| `PATCH \| POST` | `/api/operator/products/:id`, `/:id/stock`, `/:id/archive` | `OPERATOR` | Update product details, optimistic stock edit, or soft-archive |
| `POST` | `/api/webhooks/payment` | `X-Webhook-Secret` | Gateway callback settlement (`event_id` dedup, 15-row matrix) |

---

## 4. Environment Configuration & Reproducible Local Setup

### Environment Variables (`server/.env.example`)

Copy `server/.env.example` to `server/.env` for local development (never commit `.env` or real secrets):

| Variable | Example Placeholder | Purpose |
|---|---|---|
| `DATABASE_URL` | `postgresql://toktickit:toktickit@localhost:5432/toktickit?schema=public` | PostgreSQL 16 connection string |
| `PORT` | `3000` | Express server listen port (`3000` locally, injected by Cloud Run in prod) |
| `NODE_ENV` | `development` / `production` | Controls simulator route (`404` in `production`) |
| `JWT_SECRET` | `change-me-local-dev-jwt-secret` | Signing key for Bearer JWT tokens |
| `PAYMENT_WEBHOOK_SECRET` | `change-me-webhook-secret` | Shared secret checked via `timingSafeEqual` on `/api/webhooks/payment` |
| `DEMO_USER_PASSWORD` | `change-me-customer-password` | Optional override for synthetic seeded customer accounts |

### Option A: Local Development Setup

1. **Start PostgreSQL 16** (e.g. via Docker):
   ```bash
   docker run -d --name toktickit-local-pg \
     -e POSTGRES_USER=toktickit -e POSTGRES_PASSWORD=toktickit -e POSTGRES_DB=toktickit \
     -p 5432:5432 postgres:16-alpine
   ```
2. **Setup & run Backend (`server/`):**
   ```bash
   cd server
   cp .env.example .env
   npm ci
   npx prisma generate
   npx prisma migrate deploy
   npm run prisma:seed
   npm run dev
   ```
   API listens on `http://localhost:3000`. Non-destructive seed (`server/prisma/seed.ts`) populates synthetic test accounts (`operator@store.com`, `alice@customer.com`, `bob@customer.com`) and 3 starter products.
3. **Setup & run Frontend (`client/`):**
   ```bash
   cd client
   npm ci
   npm run dev
   ```
   Vite SPA runs on `http://localhost:5173` (proxying `/api` to `:3000`).

### Option B: Docker Compose / Unified Production Container

* **Multi-service Compose (`docker-compose.yml`):**
  ```bash
  docker compose up --build
  ```
* **Unified Production Image (`Dockerfile`, identical to Cloud Run):**
  ```bash
  docker build -t toktickit-final:latest .
  docker run --rm -p 3000:3000 \
    -e DATABASE_URL="postgresql://toktickit:toktickit@host.docker.internal:5432/toktickit?schema=public" \
    -e JWT_SECRET="local-test-jwt-secret" \
    -e PAYMENT_WEBHOOK_SECRET="local-test-webhook-secret" \
    toktickit-final:latest
  ```

---

## 5. Automated Testing & Verification Commands

### Backend Test Suite (11 files, 102 tests — Vitest + Supertest + PostgreSQL)
```bash
cd server
npm test
npm run build
```
Covers:
* **Sprint 1 & Lab 7:** `auth.test.ts` (7), `order.test.ts` (6), `operator.test.ts` (12), `lab7QuantityLimit.test.ts` (7)
* **Sprint 2:** `catalog.test.ts` (16), `multiItemOrder.test.ts` (8), `multiItemOrder.integration.test.ts` (2 PG), `orderCancellation.integration.test.ts` (6 PG)
* **Sprint 3 (`F-08` & `F-09`):** `orderTimeline.integration.test.ts` (10 PG), `payment.test.ts` (24), `payment.integration.test.ts` (4 PG concurrency/race/rollback)

### Frontend Tests & Production Build (1 file, 21 tests)
```bash
cd client
npm test
npm run build
```
Covers UAT regressions (`TEST-A02-01..03`, `TEST-A03-01..05`), UI polish (`TEST-UI56-01..05`), F-08 audit/summary (`TEST-F08-06-UI-01..04`), F-09 modal & zero-secret checks (`TEST-F09-10-UI-01..04`), and `tsc && vite build`.

### Deployment Script & Smoke Tests
```bash
bash -n deploy/deploy.sh deploy/teardown.sh deploy/release.sh
bash deploy/tests/test_deploy_stub.sh
bash deploy/tests/test_release_stub.sh
python3 -m unittest discover -s deploy/tests -p 'test_smoke.py'
```

---

## 6. Continuous Integration & Cloud Deployment (`deploy.yml`)

* **Branching & Quality Gate:** `main` is protected; features branch from `staging-sprint-3` and require non-author teammate approval + green `test-and-docker` check (`.github/workflows/ci-docker.yml`).
* **Automated GCP Release (`.github/workflows/deploy.yml`):**
  1. Re-runs `test-and-docker`.
  2. Authenticates keyless to GCP via **Workload Identity Federation (WIF)**.
  3. Builds and pushes the image tagged with the 40-char commit SHA to Artifact Registry.
  4. Runs `deploy/release.sh`: resolves immutable `@sha256` digest, runs Cloud Run migration job `toktickit-migrate` (`prisma migrate deploy && npm run prisma:seed`), updates Cloud Run service `toktickit` (connected to Cloud SQL `toktickit-pg` + Secret Manager secrets `DATABASE_URL`, `JWT_SECRET`, `PAYMENT_WEBHOOK_SECRET`), and routes 100% traffic.
  5. Runs `python3 deploy/smoke_test.py "$SERVICE_URL"` verifying `/api/health`, `/api/ready`, `/`, `/api/products` (and optional authenticated `/api/auth/me` + logout).
* **Manual Rollback:** Trigger `Deploy demo` via `workflow_dispatch` with `image_tag` set to any existing 40-char SHA; `deploy/release.sh` skips migrations and points `toktickit` to that immutable image digest.

---

## 7. Engineering Documentation Index

* [Software Requirements Specification (`docs/srs.md`)](docs/srs.md)
* [Feature Inventory & Traceability Matrix (`docs/traceability.md`)](docs/traceability.md)
* [System-Level SDS (`docs/system-sds.md`)](docs/system-sds.md)
* [Three-Sprint Roadmap (`docs/sprints/plan.md`)](docs/sprints/plan.md)
* Sprint Engineering Contracts: [Sprint 1 & Lab 7](docs/sprints/sprint-1/contracts.md) · [Sprint 2](docs/sprints/sprint-2/contracts.md) · [Sprint 3](docs/sprints/sprint-3/contracts.md)
