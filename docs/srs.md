# Software Requirements Specification (SRS) - E-Commerce Ordering System

> **Document ID:** SRS-01  
> **Milestone:** Final Project Delivery (Sprints 1–3 + Labs 5–7)  
> **Version:** 3.0.0 (Synchronized with Integrated Staging Release Candidate `f2083ad` / Issue `#59`)  
> **Course:** CPE 334 Introduction to Software Engineering in the Age of AI Agents  
> **Team:** Jiraphat Jarernpipattada (`@jiraphat-j`, `67070507217`) & Thanaporn Buntarikmas (`@thanapornboont-star`, `67070507204`)  
> **Theme (#4):** E-Commerce or Ordering System (`CUSTOMER` / `OPERATOR`)

---

## 1. Context and Stakeholder Problem

Small-to-medium retail vendors frequently encounter operational issues with manual or chat-based order processing, including inventory discrepancy (overselling out-of-stock items), lack of order status visibility for buyers, unverified payment settlement, and absence of role segregation.

This project (**TokTickIT**, an online electronics storefront) engineers a full-stack E-Commerce Ordering System that provides:
1. Real-time product catalog availability, Operator inventory management (`F-05`), and atomic stock decrement upon order creation (`F-03`, `F-06`).
2. Distinct, protected capabilities for **Customers** and **Operators** enforced on the backend (`F-01`, `BR-02`, `BR-06`, `NFR-01`).
3. Full order lifecycle tracking (`PENDING` $\rightarrow$ `CONFIRMED` $\rightarrow$ `SHIPPED` or `CANCELLED`), customer self-cancellation with atomic restocking (`F-07`), immutable status transition timeline & Operator audit log (`F-08`), and a simulated PromptPay / Credit Card payment gateway with race-safe webhook settlement (`F-09`).

---

## 2. Actors and Responsibilities

| Actor | Description & Primary Responsibilities |
|---|---|
| **Customer** | End-user purchasing electronics products.<br/>- Registers and logs in to a personal account (`CUSTOMER` role).<br/>- Browses active products, unit prices, and live stock levels.<br/>- Places single-item Buy Now orders or multi-item cart checkouts (up to 5 units per SKU per order under `BR-LIMIT-05`) with authoritative server-side totals.<br/>- Initiates simulated PromptPay QR or Credit Card checkout (`F-09`) and monitors real-time payment settlement.<br/>- Views personal order history, persisted status timeline (`F-08`, actor identities omitted), and cancels own `PENDING` orders with automatic stock restoration (`F-07`). |
| **Operator** | Store manager / fulfillment staff.<br/>- Logs in to administrative dashboard (`OPERATOR` role; seeded account, no public self-registration).<br/>- Creates, edits, adjusts stock (with optimistic concurrency check), and soft-archives catalog products (`F-05`).<br/>- Monitors store-wide customer orders and live Order & Sales Summary (`Total Orders`, counts by status, `Fulfilled Revenue`).<br/>- Transitions order statuses forward (`PENDING` $\rightarrow$ `CONFIRMED` \| `CANCELLED`, `CONFIRMED` $\rightarrow$ `SHIPPED` \| `CANCELLED`) (`F-04`, `F-08`).<br/>- Inspects full protected Operator audit trails including actor identity and timestamps (`F-08`) and order payment records (`F-09`). |
| **Payment Gateway (Simulated)** | External webhook caller authenticated via shared server secret header (`X-Webhook-Secret`).<br/>- Sends idempotent `SUCCESS` or `FAILED` settlement callbacks to `POST /api/webhooks/payment` (`F-09`), with server-side dev-only simulation restricted to `NODE_ENV !== 'production'`. |

---

## 3. Product Scope and Explicit Exclusions

### In-Scope (Delivered Across Sprints 1–3 & Labs 5–7)
- Account registration (`CUSTOMER`), credential authentication, JWT Bearer verification, and role-based access control (`F-01`).
- Public active catalog listing (`F-02`) and Operator catalog CRUD, optimistic stock adjustment, and soft-archive (`F-05`).
- Single-item Buy Now (`F-03`) and multi-item shopping cart atomic checkout (`F-06`) enforcing stock integrity (`BR-03`), atomic deduction (`BR-04`), and per-SKU limit $\le 5$ (`BR-LIMIT-05`).
- Customer record isolation (`BR-02`) and Customer self-cancellation of `PENDING` orders with atomic restocking (`F-07`).
- Operator fulfillment dashboard (`F-04`), forward-only state machine (`BR-05`), Order & Sales Summary, Customer timeline, and protected Operator audit endpoint (`F-08`).
- Simulated PromptPay QR / Credit Card payment initiation, status polling, timing-safe webhook settlement, replay deduplication, and dev-only server-signed simulator (`F-09`).
- Containerized production deployment (`Dockerfile`) via GitHub Actions CI/CD (`ci-docker.yml`, `deploy.yml`) to GCP Cloud Run + Cloud SQL (`Lab 5`), Lab 6 UAT fixes, and Lab 7 maintenance change (`BR-LIMIT-05`).

### Explicit Exclusions (Out of Scope)
- Real third-party payment processor charges or merchant settlements (e.g., Stripe, Omise); simulated gateway only (`NFR-04` / Theme #4 brief).
- External communication services (SMS, push notifications, third-party email delivery).
- Multi-warehouse inventory routing or partial line-item fulfillment.
- Self-service password recovery via email or Operator self-registration via public signup.

---

## 4. Functional Requirements (FR)

| ID | Title | Description | Target Actor | Feature / Sprint |
|---|---|---|---|---|
| **FR-01** | User Authentication | System shall allow Customers to register (`POST /api/auth/register`) and users (Customer or Operator) to authenticate (`POST /api/auth/login`) using email and password, receiving a signed JWT. | Customer / Operator | `F-01` / Sprint 1 |
| **FR-02** | User Identity Retrieval | System shall expose the current authenticated user profile (`id`, `email`, `role`) via `GET /api/auth/me` and support logout (`POST /api/auth/logout`). | Authenticated User | `F-01` / Sprint 1 |
| **FR-03** | Product Catalog Browsing | System shall list active (non-archived) products with `id`, `name`, `description`, `price` (THB), and available `stock` via `GET /api/products`. | Public / Customer / Operator | `F-02` / Sprint 1 |
| **FR-04** | Order Placement | System shall allow authenticated Customers to submit single-item orders via `POST /api/orders`, computing authoritative `total_amount` on the server from DB prices. | Customer | `F-03` / Sprint 1 |
| **FR-05** | Customer Order History | System shall allow authenticated Customers to list personal orders (`GET /api/orders/my-orders`) and inspect individual order details + timeline (`GET /api/orders/:id`). | Customer | `F-03` / Sprint 1 |
| **FR-06** | Operator Order Dashboard | System shall allow authenticated Operators to retrieve all orders across all customers (`GET /api/operator/orders`) with line items and customer identities. | Operator | `F-04` / Sprint 1 |
| **FR-07** | Order Status Transition | System shall allow Operators to advance order status (`PENDING` $\rightarrow$ `CONFIRMED` \| `CANCELLED`, `CONFIRMED` $\rightarrow$ `SHIPPED` \| `CANCELLED`) via `PATCH /api/operator/orders/:id/status`. | Operator | `F-04`, `F-08` / Sprints 1 & 3 |
| **FR-08** | Operator Catalog & Stock Management | System shall allow Operators to list all products (including archived), create products, edit details, adjust stock with expected-stock check, and soft-archive products under `/api/operator/products*`. | Operator | `F-05` / Sprint 2 |
| **FR-09** | Multi-Item Cart & Atomic Checkout | System shall allow Customers to manage a multi-item shopping cart and submit `{ items: [{ productId, quantity }] }` to `POST /api/orders`, aggregating duplicate SKUs and calculating server-side line totals atomically. | Customer | `F-06` / Sprint 2 |
| **FR-10** | Customer Order Self-Cancellation | System shall allow Customers to cancel their own `PENDING` orders via `POST /api/orders/:id/cancel`, atomically restoring inventory for all order line items (including archived products). | Customer | `F-07` / Sprint 2 |
| **FR-11** | Order Status Timeline, Operator Audit & Summary | System shall persist an immutable `OrderStatusEvent` on every valid status transition, expose sanitized timeline (`GET /api/orders/:id`) to the owner, expose full actor audit (`GET /api/operator/orders/:id/audit`) to Operators, and show an Order & Sales Summary in the Operator UI. | Customer / Operator | `F-08` / Sprint 3 |
| **FR-12** | Simulated Payment Gateway & Webhooks | System shall allow order owners to initiate `PROMPTPAY` or `CREDIT_CARD` payment sessions (`POST /api/orders/:id/pay`), inspect payment status (`GET /api/orders/:id/payment`), process signed gateway webhooks (`POST /api/webhooks/payment`), and trigger dev-only simulation (`POST /api/orders/:id/simulate-payment`) when `NODE_ENV !== 'production'`. | Customer / Gateway / Operator | `F-09` / Sprint 3 |

---

## 5. Business Rules (BR)

| ID | Title | Rule Statement | Enforcement Layer |
|---|---|---|---|
| **BR-01** | Password Hashing | Passwords must be hashed using `bcryptjs` with salt factor $\ge 10$ before storage. Plaintext passwords must never be stored, logged, or returned in API responses. | Backend / Database |
| **BR-02** | Customer Record Isolation | A Customer shall only access, pay for, or cancel orders belonging to their own `customer_id`. Requests attempting to read or mutate another customer's order or payment must be rejected with `403 Forbidden`. | Backend API Authorization |
| **BR-03** | Inventory Integrity | Requested order quantities must be positive integers ($> 0$) and $\le$ current available `stock` for active (`archived_at IS NULL`) products. Archived products reject checkout (`409 PRODUCT_ARCHIVED`); insufficient stock rejects with `400 INSUFFICIENT_STOCK` without decrementing stock. | Backend Transaction |
| **BR-04** | Atomic Stock Deduction & Authoritative Pricing | Order creation (`Order` + `OrderItem`s) and stock decrement (locked in deterministic ascending `productId` order) must execute inside a single `prisma.$transaction`, using authoritative database `Product.price`. | Database Transaction |
| **BR-05** | Forward-Only Status State Machine | Allowed Operator transitions: `PENDING` $\rightarrow$ `CONFIRMED` \| `CANCELLED`; `CONFIRMED` $\rightarrow$ `SHIPPED` \| `CANCELLED`. `CANCELLED` and `SHIPPED` orders reject transitions to other statuses with `400 INVALID_TRANSITION`. Non-cancelled no-ops (`status === current`) return `200` with zero duplicate events. | Backend Business Logic |
| **BR-06** | Role Access Restriction | Endpoints under `/api/operator/*` (orders, audit, catalog CRUD) require valid JWT (`401`) and `OPERATOR` role (`403` for `CUSTOMER`). Order creation, cart checkout, self-cancellation, and payment initiation require `CUSTOMER` role (`403` for `OPERATOR`). | Backend Middleware / Routes |
| **BR-07** | Optimistic Stock Control & Soft Archive | Operator stock adjustments (`PATCH /api/operator/products/:id/stock`) validate `expectedStock` atomically and reject stale concurrent edits (`409 STOCK_CHANGED`) or edits on archived items (`409 PRODUCT_ARCHIVED`). Soft archiving preserves historical `OrderItem` unit prices and totals. | Backend / Database |
| **BR-08** | Row-Locked Concurrency & Single Stock Restoration | Concurrent payment initiation (`POST /pay`), customer cancellation (`F-07`), and webhook settlement (`F-09`) acquire `SELECT ... FROM "orders" WHERE id = $1 FOR UPDATE`. `Order.stock_restored` guarantees inventory is restored at most once across F-07, F-09, and late callbacks; overflow (`> 2,147,483,647`) rolls back completely. | Database Row Lock / Transaction |
| **BR-09** | Webhook Auth, Replay Deduplication & Zero Client Secrets | `POST /api/webhooks/payment` validates `X-Webhook-Secret` via `crypto.timingSafeEqual` (`401 INVALID_SIGNATURE`), enforces exact THB `total_amount` (`422`), validates `sessionId` correlation (`404`/`409`), deduplicates `eventId` via `PaymentWebhookEvent` (returning `200 { duplicate: true }` even on prior `409` or `P2002` races), and disables dev simulation (`404`) in production. | Backend Webhook Service & Routes |
| **BR-LIMIT-05** | Per-Product Purchase Limit (Lab 7) | In any order placement (Buy Now or multi-item cart), aggregated quantity for any single `productId` cannot exceed `5` units ($\le 5$). Requests exceeding 5 units for any SKU are rejected with `400 ORDER_QUANTITY_LIMIT_EXCEEDED` before transaction/stock mutation. | Backend Validation |

---

## 6. Non-Functional Requirements (NFR)

| ID | Target Quality | Measurable Target | Verification Method | Allocated Sprint |
|---|---|---|---|---|
| **NFR-01** | Backend Access Control | 100% of protected routes across Sprints 1–3 return `401 Unauthorized` without valid credentials and `403 Forbidden` on role or record-ownership mismatch (no UI-only guards). | Automated API Integration & Unit Tests (`auth.test.ts`, `operator.test.ts`, `catalog.test.ts`, `orderTimeline.integration.test.ts`, `payment.test.ts`, `payment.integration.test.ts`) + Live GCP Checks | Sprints 1–3 |
| **NFR-02** | Transaction Latency | Standard catalog listing and order placement API responses $\le 500\text{ ms}$ on local Docker/PostgreSQL environment. | Vitest / Supertest execution timings across full suite + live health/readiness smoke checks | Sprint 1–3 |
| **NFR-03** | Data Persistence & Atomicity | Database records (`users`, `products`, `orders`, `order_items`, `order_status_events`, `payment_transactions`, `payment_webhook_events`) survive container restart and Cloud Run / Cloud SQL redeployment without data loss; failed transactions roll back atomically. | Live PostgreSQL integration tests (FK/overflow rollbacks) + Cloud Run / Cloud SQL restart persistence proof | Sprint 1, Lab 5, Sprints 2–3 |
| **NFR-04** | Security — Zero Secrets | 0 real passwords, JWT secrets, DB credentials, GCP keys, or `PAYMENT_WEBHOOK_SECRET` values committed to Git, embedded in client JS bundle (`client/dist`), or baked into Docker image layers. | Automated source/bundle guard (`App.test.ts`: `TEST-A03-04`, `TEST-F09-10-UI-03`), `deploy/tests/test_deploy_stub.sh`, Dockerfile inspection | Sprint 1, Lab 5, Lab 6, Sprint 3 |

---

## 7. Assumptions, Decisions, and Resolutions

1. **Architecture Style:** Modular monolith repository with separate `client/` (React 18 + Vite + TypeScript) and `server/` (Node.js + Express + TypeScript + Prisma 5 ORM) unified into a single multi-stage production container (`Dockerfile`) serving both API and built SPA on `$PORT`.
2. **Authentication Strategy:** Stateless Bearer JWT (`jsonwebtoken`) signed with `JWT_SECRET`, `bcryptjs` 10-round password hashing, client state strictly reset on logout/account switch (`TEST-A03-01..05`).
3. **Database Selection & Migrations:** PostgreSQL 16 managed via Prisma ORM with 4 strictly additive migrations (`init`, `archive_products`, `add_order_status_events`, `add_payment_tables`) and idempotent `prisma/seed.ts`.
4. **Course Maintenance Decision (Lab 7):** Approved per-product checkout cap of 5 units (`BR-LIMIT-05`) recorded in Issue `#51` (instructor permission granted 24 Nov 2026) and implemented in `POST /api/orders` prior to DB writes.

---

## 8. Baseline Change Log & ID Reconciliation

During Deliverable 1 (`Deliverable_1_Report_CPE334_Fixed.pdf`, submitted on tag `v1.0-sprint1`), feature and requirement tables condensed several Sprint 1–3 IDs compared to the repository's original `SRS-01` / `TRACE-01` baseline. For Final Delivery transparency (Part C), no requirements were removed; the table below reconciles both schemes to one canonical ID set maintained in this document and `docs/traceability.md`:

| Deliverable 1 PDF Condensed ID | Canonical Repo ID (`SRS-01` / `TRACE-01`) | Scope Mapping & Evolution |
|---|---|---|
| `FR-01`..`FR-05` | `FR-01`..`FR-07` | D1 PDF grouped auth/identity (`FR-01..02`) and operator board/transitions (`FR-06..07`) into 5 rows; repo retains granular `FR-01`..`FR-07` and extends Sprint 2–3 with `FR-08`..`FR-12`. |
| `F-01`..`F-04` | `F-01`..`F-04` | Identical Sprint 1 core (`Auth/RBAC`, `Catalog`, `Customer Orders`, `Operator Management`). |
| `F-05` (D1 PDF: Docker/CI/CD) | **Lab 5 Infrastructure** (`PR #19–#25`) | Lab 5 CI/CD & Cloud Run was tracked as its own Lab milestone; repo `F-05` refers to **Operator Product Catalog & Stock Management** (`#37`, `PR #41`). |
| `F-06` (D1 PDF: Inventory Restock & Search) | `F-05` (`#37`), `F-06` (`#38`), `F-07` (`#39`) | Split in Sprint 2 into Operator catalog/stock management (`F-05`), multi-item atomic checkout (`F-06`), and customer self-cancellation with restock (`F-07`). |
| `F-07` (D1 PDF: Payment Simulation & Audit Log) | `F-08` (`#45`, `#57`) & `F-09` (`#46`, `#58`) | Split in Sprint 3 into Order Status Timeline & Operator Audit (`F-08`) and Simulated Payment Gateway & Webhooks (`F-09`). |
| `TEST-01`..`TEST-14` (D1 PDF) | `TEST-01`..`TEST-16`, `TEST-A02/A03`, `TEST-F05..F09`, `TEST-L7-01..07` | D1 PDF cited the 14 automated tests run on `v1.0-sprint1`; canonical traceability includes `TEST-15` (latency), `TEST-16` (persistence), Lab 6 UAT regression IDs (`TEST-A02-*`, `TEST-A03-*`), Sprint 2 (`TEST-F05..F07`), Lab 7 (`TEST-L7-01..07`), and Sprint 3 (`TEST-F08-*`, `TEST-F09-*`, `TEST-UI56-*`). |

### Post-Sprint 1 Engineering Revisions
- **Lab 5 (`#11`–`#18`, `098e43f`):** Multi-stage Docker, `ci-docker.yml` quality gate, WIF keyless GCP deploy (`deploy.yml`) to Cloud Run + Cloud SQL.
- **Lab 6 UAT Fixes (`#26`, `#27`, `#31`, `#35`, `ddf4d25`):** Rejected `0`/negative client quantities, removed auto-login/hardcoded credentials & demo buttons, synchronized seeded prices/passwords (`TEST-A02-01..03`, `TEST-A03-01..05`).
- **Sprint 2 (`#37`–`#40`, `afb091b`):** Implemented `F-05`, `F-06`, `F-07`.
- **Deliverable 2 (`#45`–`#47`, `de83f5a`):** Implemented `F-08` partial (`PENDING → CONFIRMED` event + Customer `OrderTimeline`) and reviewed `F-09` contract.
- **Lab 7 (`#51`–`#52`, `1c6972e`):** Approved maintenance rule `BR-LIMIT-05` (`<= 5` units per product per order).
- **Sprint 3 / Final Delivery (`#56`–`#59`, `da7d19d`..`f2083ad`+):** UI polish (`#56`), completed `F-08` all-transition logging + Operator Audit + Ship + Order Summary (`#57`), implemented `F-09` Simulated Payment Gateway & Modal (`#58`), and `smoke_test.py` envelope fix + docs reconciliation (`#59`).
