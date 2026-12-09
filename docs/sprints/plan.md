# Three-Sprint Product Roadmap Plan

> **Document ID:** SPRINT-PLAN-01  
> **Milestone:** Final Project Delivery (Sprints 1–3 Complete on `staging-sprint-3`)  
> **Course:** CPE 334 Introduction to Software Engineering in the Age of AI Agents  
> **Theme (#4):** E-Commerce or Ordering System (`Customer` / `Operator`)

---

## 1. Overview and Engineering Progression

The product lifecycle spans three sequential sprints plus Labs 5–7, advancing from a verified local core (`v1.0-sprint1`) to a cloud-deployed, UAT-hardened, full-scope 3-sprint system:

```mermaid
flowchart LR
    S1["Sprint 1: Core Vertical Slice<br/>(F-01..F-04, v1.0-sprint1, Complete)"]
    L56["Labs 5 & 6: Cloud CI/CD & UAT<br/>(Docker/GCP/WIF + Defect Fixes, Complete)"]
    S2["Sprint 2: Core Expansion<br/>(F-05..F-07, afb091b, Complete)"]
    L7["Lab 7: Maintenance Change<br/>(BR-LIMIT-05, 1c6972e, Complete)"]
    S3["Sprint 3: Audit, Payment & Final Release<br/>(F-08, F-09, UI Polish, Staging Complete -> #60 v3.0-final)"]

    S1 --> L56 --> S2 --> L7 --> S3
```

---

## 2. Sprint Details & Completion Status

### Sprint 1: Engineering Baseline & Core Vertical Slice — **COMPLETE** (`v1.0-sprint1` / `aa640df`)
- **Checkpoint:** Deliverable 1 (Due 8 Nov / 15 Nov 2026)
- **Delivered Features (`#1`–`#4`, `#9`, PR `#5`–`#10`):**
  - `F-01`: User Auth & Role RBAC (`Customer` and `Operator`)
  - `F-02`: Product Catalog & Stock Availability
  - `F-03`: Customer Order Placement with Atomic Stock Decrement
  - `F-04`: Operator Order Management & Status Transitions
- **Post-Sprint 1 Hardening (`Lab 5` & `Lab 6`):**
  - Lab 5 (`#11`–`#18`, `098e43f`): Multi-stage Docker, `ci-docker.yml` quality gate, WIF `deploy.yml` to GCP Cloud Run + Cloud SQL.
  - Lab 6 (`#26`, `#27`, `#31`, `#35`, `ddf4d25`): Quantity `<= 0` validation, auto-login removal, session reset on account switch, no hardcoded client credentials.

---

### Sprint 2: Core Expansion & Cloud Deployment — **COMPLETE** (`afb091b`, PR `#44`)
- **Checkpoint:** Deliverable 2 (Due 29 Nov 2026)
- **Delivered Features (`#37`–`#40`, PR `#41`–`#44`):**
  - `F-05`: Product Catalog Management (Operator CRUD, optimistic `expectedStock` adjustment, soft-archiving)
  - `F-06`: Multi-Item Shopping Cart (SKU aggregation, sorted row lock order, authoritative DB totals)
  - `F-07`: Customer Order Self-Cancellation (`PENDING` orders with atomic restocking)
- **Lab 7 Maintenance Change (`#51`, `#52`, `1c6972e`):**
  - `BR-LIMIT-05`: Per-product purchase limit of `5` units per order enforced across single-item and multi-item checkouts (`ORDER_QUANTITY_LIMIT_EXCEEDED`).

---

### Sprint 3: Hardening, Audit, Simulated Payment & Final Release — **COMPLETE ON STAGING** (`f2083ad`; Final Tag `#60` Pending)
- **Checkpoint:** Final Project Delivery (Due 13 Dec 2026, 23:59)
- **Delivered Scope on `staging-sprint-3`:**
  - `UI Polish` (`#56` / PR `#62`, `da7d19d`): TokTickIT branding, missing CSS buttons/badges restored, emoji cleanup, dismissible alerts, role-aware catalog, inline cancellation confirmation.
  - `F-08` (`#45` / PR `#48` + `#57` / PR `#63`, `8c6a9a0`): Atomic `OrderStatusEvent` logging across all valid Operator & Customer transitions, `GET /api/orders/:id` owner timeline, protected `GET /api/operator/orders/:id/audit` (with deleted actor fallback), Operator `Ship` action, and Order & Sales Summary bar.
  - `F-09` (`#46` / PR `#49` + `#58` / PR `#64`, `f2083ad`): Additive payment migration, `POST /pay`, `GET /payment`, `POST /webhooks/payment` (`X-Webhook-Secret`, `event_id` deduplication, 15-row settlement matrix, `FOR UPDATE` race safety with `F-07`), dev-only simulator (`404` in production), and Customer `PaymentModal` UI.
  - `Baseline Docs & Smoke Fix` (`#59`): Reconciled `docs/srs.md`, `docs/system-sds.md`, `docs/traceability.md`, `README.md`, and wrapped `data.token` extraction in `deploy/smoke_test.py`.
- **Remaining Handoff (`#60`):**
  - Merge `staging-sprint-3` $\rightarrow$ `main` via Release PR (`#60`), verify Cloud Run migration + restart persistence (`toktickit`), create immutable tag `v3.0-final`, submit self-contained Final Delivery PDF (Parts A–E) + $\le 4$-minute YouTube demo video on LEB2.
