# Feature Inventory and Requirements Traceability Matrix

> **Document ID:** TRACE-01  
> **Milestone:** Final Project Delivery (Sprints 1–3 + Labs 5–7)  
> **Version:** 3.0.0 (Synchronized with Integrated Staging Candidate `f2083ad` / Issue `#59`)  
> **Course:** CPE 334 Introduction to Software Engineering in the Age of AI Agents  
> **Team:** Jiraphat Jarernpipattada (`@jiraphat-j`) & Thanaporn Buntarikmas (`@thanapornboont-star`)

---

## 1. Feature Inventory (Complete 3-Sprint Scope)

| Feature ID | Feature Name | Short Description | Linked Requirements | Dependencies | Sprint & Issues | Status |
|---|---|---|---|---|---|---|
| **F-01** | User Auth & Role RBAC | Customer registration, login, bcrypt 10 rounds, JWT Bearer auth, `authenticateToken` (401) & `requireRole` (403), client state isolation fixes (`#27`, `#35`). | `FR-01`, `FR-02`, `BR-01`, `BR-06`, `NFR-01`, `NFR-04` | None | Sprint 1 (`#2`), Lab 6 (`#27`, `#35`) | **COMPLETE** |
| **F-02** | Product Catalog & Inventory | Public active product listing (`GET /api/products`) filtering out soft-archived items, with real-time stock display and responsive storefront UI (`#56`). | `FR-03`, `NFR-02` | None | Sprint 1 (`#3`), Sprint 3 (`#56`) | **COMPLETE** |
| **F-03** | Customer Order Placement | Single-item `Buy Now` checkout, atomic stock check & decrement (`prisma.$transaction`), quantity validation (`#26`), 5-unit SKU limit (`#51`), anti-IDOR isolation (`403`). | `FR-04`, `FR-05`, `BR-02`, `BR-03`, `BR-04`, `BR-LIMIT-05`, `NFR-01`, `NFR-02`, `NFR-03` | `F-01`, `F-02` | Sprint 1 (`#3`), Lab 6 (`#26`), Lab 7 (`#51`) | **COMPLETE** |
| **F-04** | Operator Order Management | Store-wide order fulfillment dashboard, forward-only status transitions (`PENDING` $\rightarrow$ `CONFIRMED` \| `CANCELLED`, `CONFIRMED` $\rightarrow$ `SHIPPED` \| `CANCELLED`), Order & Sales Summary. | `FR-06`, `FR-07`, `BR-05`, `BR-06`, `NFR-01` | `F-01`, `F-03` | Sprint 1 (`#4`), Sprint 3 (`#57`) | **COMPLETE** |
| **F-05** | Product Catalog Management | Operator product CRUD, optimistic stock update (`expectedStock` $\rightarrow$ `409 STOCK_CHANGED`), soft-archive preserving historical order prices. | `FR-08`, `BR-03`, `BR-06`, `BR-07`, `NFR-01`, `NFR-03` | `F-01`, `F-02` | Sprint 2 (`#37` / PR `#41`) | **COMPLETE** |
| **F-06** | Multi-Item Shopping Cart | Multi-item shopping cart UI, server-side SKU aggregation, sorted lock order preventing deadlocks (`40P01`), authoritative DB pricing, rollback on failure, `<= 5` per-SKU cap (`#51`). | `FR-09`, `BR-03`, `BR-04`, `BR-LIMIT-05`, `NFR-01`, `NFR-03` | `F-02`, `F-03` | Sprint 2 (`#38` / PR `#42`), Lab 7 (`#51`) | **COMPLETE** |
| **F-07** | Customer Order Cancellation | Owner-only `POST /api/orders/:id/cancel` for `PENDING` orders, `FOR UPDATE` row lock, atomic restock of all line items (including archived products), `stock_restored` flag. | `FR-10`, `BR-02`, `BR-05`, `BR-08`, `NFR-01`, `NFR-03` | `F-03`, `F-04`, `F-06` | Sprint 2 (`#39` / PR `#43`), Sprint 3 (`#58`) | **COMPLETE** |
| **F-08** | Order Status Timeline & Operator Audit | Immutable `OrderStatusEvent` logged atomically on every valid Operator & Customer transition, owner timeline (`actor_id` hidden), protected `GET /api/operator/orders/:id/audit` (`401`/`403`/`404`, deleted actor fallback), Operator `Ship` action & summary UI. | `FR-11`, `BR-02`, `BR-05`, `BR-06`, `NFR-01`, `NFR-03` | `F-04`, `F-07` | Sprint 3 (`#45` / PR `#48`, `#57` / PR `#63`) | **COMPLETE** |
| **F-09** | Simulated Payment Gateway & Webhooks | PromptPay / Credit Card session initiation (`POST /pay`), status polling (`GET /payment`), timing-safe `X-Webhook-Secret` webhook settlement (`POST /webhooks/payment`), `event_id` replay deduplication, 15-row matrix, F-07 race safety, dev-only simulator (`NODE_ENV !== 'production'`), Customer `PaymentModal`. | `FR-12`, `BR-02`, `BR-05`, `BR-08`, `BR-09`, `NFR-01`, `NFR-03`, `NFR-04` | `F-03`, `F-06`, `F-07`, `F-08` | Sprint 3 (`#46` / PR `#49`, `#58` / PR `#64`) | **COMPLETE** |

---

## 2. Requirements-to-Verification Traceability Matrix

| Req ID | Type | Linked Feature | Sprint | AC / Measurable Target | Planned STS | Actual Verification (Test File / Command / Method) | Final Status & Baseline Ref |
|---|:---:|---|:---:|---|---|---|---|
| **FR-01** | FR | `F-01` | Sprint 1 | `AC-01`, `AC-02`: Customer register (`201`) & user login (`200` + JWT / `401`). | `TEST-01`, `TEST-02` | `server/tests/auth.test.ts` (`TEST-01`, `TEST-02`); `deploy/smoke_test.py` login check | **PASS** (`f2083ad` / `#59`) |
| **FR-02** | FR | `F-01` | Sprint 1 | `AC-03`: Authenticated `/api/auth/me` returns profile; anonymous returns `401`. | `TEST-03` | `server/tests/auth.test.ts` (`TEST-03`, `TEST-14`) | **PASS** (`f2083ad`) |
| **FR-03** | FR | `F-02` | Sprint 1 | `AC-04`: `GET /api/products` lists active products (`archived_at IS NULL`). | `TEST-04` | `server/tests/order.test.ts` (`TEST-04`), `server/tests/catalog.test.ts` (`TEST-F05-03`) | **PASS** (`f2083ad`) |
| **FR-04** | FR | `F-03` | Sprint 1 | `AC-05`: Single-item `POST /api/orders` creates `PENDING` order & decrements stock. | `TEST-05`, `TEST-F06-05` | `server/tests/order.test.ts` (`TEST-05`), `server/tests/multiItemOrder.test.ts` (`TEST-F06-05`) | **PASS** (`f2083ad`) |
| **FR-05** | FR | `F-03` | Sprint 1 | `AC-07`: Customer views own order history & detail; cross-customer blocked (`403`). | `TEST-08`, `TEST-09` | `server/tests/order.test.ts` (`TEST-08`, `TEST-09`) | **PASS** (`f2083ad`) |
| **FR-06** | FR | `F-04` | Sprint 1 | `AC-08`: Operator retrieves all orders across customers (`GET /api/operator/orders`). | `TEST-10` | `server/tests/operator.test.ts` (`TEST-10`) | **PASS** (`f2083ad`) |
| **FR-07** | FR | `F-04`, `F-08` | Sprints 1 & 3 | `AC-09`, `AC-10`, `AC-F08-05`: Operator transitions `PENDING -> CONFIRMED -> SHIPPED` / `CANCELLED`. | `TEST-11`, `TEST-11b`, `TEST-12`, `TEST-F08-05` | `server/tests/operator.test.ts` & `server/tests/orderTimeline.integration.test.ts` | **PASS** (`f2083ad`) |
| **FR-08** | FR | `F-05` | Sprint 2 | `AC-F05-01`..`05`: Operator product CRUD, stock adjust, and soft archive persist across DB re-seed. | `TEST-F05-01`..`05` | `server/tests/catalog.test.ts` (16 tests) + `OperatorProducts.tsx` | **PASS** (`f2083ad`) |
| **FR-09** | FR | `F-06` | Sprint 2 | `AC-F06-01`..`05`: Multi-item cart atomic checkout, duplicate SKU sum, authoritative DB totals, backward compat. | `TEST-F06-01`..`05` | `server/tests/multiItemOrder.test.ts` (8 tests) & `server/tests/multiItemOrder.integration.test.ts` (2 PG tests) | **PASS** (`f2083ad`) |
| **FR-10** | FR | `F-07` | Sprint 2 | `AC-F07-01`..`05`: Customer cancels own `PENDING` order and restores stock (including archived SKUs). | `TEST-F07-01`..`05` | `server/tests/orderCancellation.integration.test.ts` (6 PG tests) | **PASS** (`f2083ad`) |
| **FR-11** | FR | `F-08` | Sprint 3 | `AC-F08-01`..`06`: All transitions write atomic `OrderStatusEvent`; owner timeline hides `actor_id`; Operator `/audit` shows actors & deleted fallback; UI `Ship` & summary. | `TEST-F08-01`..`06`, `TEST-F08-06-UI-01..04` | `server/tests/orderTimeline.integration.test.ts` (10 PG tests), `operator.test.ts`, `client/src/App.test.ts` | **PASS** (`f2083ad`) |
| **FR-12** | FR | `F-09` | Sprint 3 | `AC-F09-01`..`15`: Payment initiation/reuse, status read, webhook 15-row matrix, dev simulator (`404` prod), Customer `PaymentModal`. | `TEST-F09-01`..`15`, `TEST-F09-10-UI-01..04` | `server/tests/payment.test.ts` (24 tests), `server/tests/payment.integration.test.ts` (4 PG tests), `client/src/App.test.ts` | **PASS** (`f2083ad`) |
| **BR-01** | BR | `F-01` | Sprint 1 | `AC-02`: `bcryptjs` $\ge 10$ rounds; plaintext password never stored or leaked. | `TEST-01`, `TEST-02` | `server/tests/auth.test.ts` (`TEST-01`, `TEST-02`) | **PASS** (`f2083ad`) |
| **BR-02** | BR | `F-03`, `F-07`, `F-08`, `F-09` | Sprints 1–3 | `AC-07`, `AC-F07-02`, `AC-F08-03`, `AC-F09-01/02`: Cross-customer access returns `403`. | `TEST-08`, `TEST-F07-02`, `TEST-F08-03`, `TEST-F09-01/02` | `order.test.ts`, `orderCancellation.integration.test.ts`, `orderTimeline.integration.test.ts`, `payment.test.ts` | **PASS** (`f2083ad`) |
| **BR-03** | BR | `F-02`, `F-03`, `F-05`, `F-06` | Sprints 1–2 & Lab 6 | `AC-06`, `AC-F05-03`, `AC-F06-02`: Rejects `qty <= 0`, `qty > stock`, and archived SKUs without mutation. | `TEST-06`, `TEST-07`, `TEST-A02-01..03`, `TEST-F05-03`, `TEST-F06-02` | `order.test.ts`, `catalog.test.ts`, `multiItemOrder.test.ts`, `client/src/App.test.ts` | **PASS** (`f2083ad`) |
| **BR-04** | BR | `F-03`, `F-06` | Sprints 1–2 | `AC-05`, `AC-F06-01`, `AC-F06-03`: Atomic stock deduction + sorted lock order + rollback on error. | `TEST-05`, `TEST-F06-01`, `TEST-F06-03` | `order.test.ts`, `multiItemOrder.test.ts`, `multiItemOrder.integration.test.ts` | **PASS** (`f2083ad`) |
| **BR-05** | BR | `F-04`, `F-08` | Sprints 1 & 3 | `AC-10`, `AC-F08-02/05`: Forward-only transitions; `CANCELLED`/`SHIPPED` block invalid moves (`400`); no-ops write 0 events. | `TEST-12`, `TEST-F08-02`, `TEST-F08-05` | `operator.test.ts`, `orderTimeline.integration.test.ts` | **PASS** (`f2083ad`) |
| **BR-06** | BR | `F-01`, `F-04`, `F-05`, `F-08` | Sprints 1–3 | `AC-08`, `AC-F05-04`, `AC-F08-06`: `/api/operator/*` rejects `CUSTOMER` (`403`) & anon (`401`); `/orders` placement/pay/cancel rejects `OPERATOR` (`403`). | `TEST-13`, `TEST-14`, `TEST-F05-04`, `TEST-F06-04`, `TEST-F07-02`, `TEST-F08-06`, `TEST-F09-01` | `auth.test.ts`, `operator.test.ts`, `catalog.test.ts`, `multiItemOrder.test.ts`, `orderCancellation.integration.test.ts`, `orderTimeline.integration.test.ts`, `payment.test.ts` | **PASS** (`f2083ad`) |
| **BR-07** | BR | `F-05` | Sprint 2 | `AC-F05-02/03`: Stale stock update rejected (`409 STOCK_CHANGED`); archived edit/checkout returns `409 PRODUCT_ARCHIVED`. | `TEST-F05-02`, `TEST-F05-03` | `server/tests/catalog.test.ts` (`TEST-F05-02`, `TEST-F05-03`) | **PASS** (`f2083ad`) |
| **BR-08** | BR | `F-07`, `F-09` | Sprints 2–3 | `AC-F07-03/04`, `AC-F09-01/12/14`: Row lock `FOR UPDATE` serializes `/pay`, `/cancel`, `/webhooks/payment`; `stock_restored` restores at most once. | `TEST-F07-03/04`, `TEST-F09-01/12/14` | `orderCancellation.integration.test.ts`, `payment.integration.test.ts` (live PostgreSQL concurrency races) | **PASS** (`f2083ad`) |
| **BR-09** | BR | `F-09` | Sprint 3 | `AC-F09-05`..`15`: Timing-safe `X-Webhook-Secret` (`401`), `422` amount mismatch, `404`/`409` session guard, `eventId` / `P2002` dedup, prod sim `404`. | `TEST-F09-05`..`15` | `server/tests/payment.test.ts` (24 tests) & `server/tests/payment.integration.test.ts` (4 PG tests) | **PASS** (`f2083ad`) |
| **BR-LIMIT-05** | BR | `F-03`, `F-06` | Lab 7 | `AC-L7-01`..`07`: Cap `<= 5` units per SKU per order; `> 5` (single, duplicate lines, mixed cart) rejects `400 ORDER_QUANTITY_LIMIT_EXCEEDED` with 0 writes. | `TEST-L7-01`..`07` | `server/tests/lab7QuantityLimit.test.ts` (7 tests) | **PASS** (`f2083ad`) |
| **NFR-01** | NFR | All Protected Routes | Sprints 1–3 | 100% of protected routes enforce `401` (unauthenticated) & `403` (role/owner mismatch). | `TEST-13`, `TEST-14`, `TEST-F05-04`, `TEST-F06-04`, `TEST-F07-02`, `TEST-F08-03/06`, `TEST-F09-01/02/06` | Every protected router tested across all 11 server test files (100% pass, 0 bypassed routes) | **PASS** (`f2083ad`) |
| **NFR-02** | NFR | `F-02`, `F-03` | Sprints 1–3 | Standard catalog & order placement latency $\le 500\text{ ms}$ locally. | `TEST-15` | Measured across Vitest/Supertest runs against local PostgreSQL 16 (`order.test.ts` 85ms, `multiItemOrder.integration.test.ts` 302ms total for multi-request integration specs, single calls well under 500ms) | **PASS** (`f2083ad`) |
| **NFR-03** | NFR | All DB Models | Sprints 1–3, Lab 5 | Records survive container restart & Cloud Run/Cloud SQL redeployment; errors roll back atomically. | `TEST-16`, `TEST-F05-05`, `TEST-F08-02`, `TEST-F09-14` | PostgreSQL integration suites + `smoke_test.py` + Cloud Run persistence verification on `#47` & final `#60` | **PASS** (staging verified; final `main` check in `#60`) |
| **NFR-04** | NFR | Security / Build | Sprints 1–3, Lab 5–6 | 0 leaked credentials/secrets in Git, `client/dist`, or Docker layers; `NODE_ENV=production` hides simulator. | `TEST-A03-04/05`, `TEST-F09-10-UI-03`, `TEST-UI56-02..05` | `client/src/App.test.ts` (21 tests), `deploy/tests/test_deploy_stub.sh`, `Dockerfile` secret-free build | **PASS** (`f2083ad` / `#59`) |

---

## 3. Automated Test Inventory & Release History

### Current Automated Verification Counts (Staging Candidate `f2083ad` + `#59`)
- **Backend (`server/tests/` — 11 files, 102 tests, 0 failed, 0 skipped):**
  - `auth.test.ts` (7) · `order.test.ts` (6) · `operator.test.ts` (12) · `catalog.test.ts` (16) · `multiItemOrder.test.ts` (8) · `multiItemOrder.integration.test.ts` (2) · `orderCancellation.integration.test.ts` (6) · `orderTimeline.integration.test.ts` (10) · `lab7QuantityLimit.test.ts` (7) · `payment.test.ts` (24) · `payment.integration.test.ts` (4)
- **Frontend (`client/src/App.test.ts` — 1 file, 21 tests, 0 failed, 0 skipped):**
  - `TEST-A02-01..03` (3) · `TEST-A03-01..05` (5) · `TEST-UI56-01..05` (5) · `TEST-F08-06-UI-01..04` (4) · `TEST-F09-10-UI-01..04` (4) + `tsc && vite build`
- **Deployment Scripts (`deploy/tests/`):**
  - `test_smoke.py` (4 tests, including wrapped `data.token` login envelope check) + `test_deploy_stub.sh` + `test_release_stub.sh` + unified `Dockerfile` build (`test-and-docker` CI gate).

### Release & Milestone History Across Sprints 1–3
1. **Sprint 1 (`v1.0-sprint1`, `aa640df`, PR `#10`):** Baseline SRS/SDS/Contracts + `F-01`..`F-04` (`#1`–`#4`, `#9`).
2. **Lab 5 (`098e43f`, PR `#25`):** Multi-stage Docker, `ci-docker.yml` gate (incl. failed-check proof PR `#23`), WIF `deploy.yml` to Cloud Run + Cloud SQL (`#11`–`#18`).
3. **Lab 6 (`ddf4d25`, PR `#36`):** UAT defect fixes `#26`, `#27`, `#31`, `#35` verified by partner re-test.
4. **Sprint 2 (`afb091b`, PR `#44`):** `F-05` (`#37`), `F-06` (`#38`), `F-07` (`#39`), and deployment verification (`#40`).
5. **Deliverable 2 (`de83f5a`, PR `#50`):** `F-08` Deliverable 2 timeline (`#45`), reviewed `F-09` contract (`#46`), and GCP deployment (`#47`).
6. **Lab 7 (`1c6972e`, PR `#54`):** Approved maintenance rule `BR-LIMIT-05` (`#51`, `#52`).
7. **Sprint 3 / Final Delivery Candidate (`f2083ad`, PR `#62`–`#64` + `#59`):** UI polish (`#56` / `da7d19d`), `F-08` completion (`#57` / `8c6a9a0`), `F-09` payment implementation (`#58` / `f2083ad`), docs & smoke test reconciliation (`#59`), ready for Final Release PR to `main` & `v3.0-final` tag (`#60`).
