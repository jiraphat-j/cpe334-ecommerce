# 🛒 CPE 334 Project Context: E-Commerce / Ordering System (ระบบสั่งซื้อสินค้า)

> **Course:** CPE 334 Introduction to Software Engineering in the Age of AI Agents (Semester 1/2026, KMUTT)  
> **Team Size:** 2 Students (Pair Work: `@jiraphat-j` & `@thanapornboont-star`)  
> **Theme (#4):** E-Commerce or Ordering System (TokTickIT Storefront)  
> **Assigned User Roles:** `Customer` (ลูกค้า) และ `Operator` (เจ้าหน้าที่จัดการคำสั่งซื้อ/แอดมินร้านค้า)  
> **Status:** All Sprints 1–3 features complete on `staging-sprint-3` (`f2083ad` + `#59`), preparing Final Release `v3.0-final` (`#60`)

---

## 1. Project Purpose & Overview (เกี่ยวกับโปรเจกต์)

โปรเจกต์นี้เป็นการพัฒนาระบบสั่งซื้อสินค้าออนไลน์ (**TokTickIT E-Commerce / Ordering System**) แบบ Full-Stack พร้อมปฏิบัติตามมาตรฐานวิศวกรรมซอฟต์แวร์ตลอด 3 Sprints และ Labs 5–7:
1. การวิเคราะห์ความต้องการและทำสัญญาทางวิศวกรรมก่อนโค้ด (`docs/srs.md`, `docs/traceability.md`, `docs/system-sds.md`, `docs/sprints/sprint-*/contracts.md`)
2. Test-Driven Development (TDD Red $\rightarrow$ Green) และ Automated Tests ครบทั้ง Unit, Live PostgreSQL Integration (Concurrency/Rollback), Frontend, และ Deploy Scripts (**102 backend + 21 frontend + 4 smoke + bash stub checks**)
3. Pair Collaboration ผ่าน GitHub Issues, Project #7 Kanban Board, Feature Branches จาก Sprint Staging, และ Non-Author Peer Review
4. Automated CI/CD Pipeline บน GitHub Actions (`.github/workflows/ci-docker.yml`, `deploy.yml`)
5. Deploy ขึ้น Google Cloud Platform (Cloud Run + Cloud SQL PostgreSQL 16 + Secret Manager + Workload Identity Federation)

---

## 2. Actors & Core Roles (บทบาทผู้ใช้งานในระบบ)

| บทบาท (Role) | ความรับผิดชอบหลัก & ขอบเขตการทำงาน | สิทธิ์ในการเข้าถึง (Access Control) |
|---|---|---|
| **Customer** (ลูกค้า) | - สมัคร/เข้าสู่ระบบ (`CUSTOMER`)<br/>- ดูรายการสินค้า active, ราคา, และสต็อกคงเหลือ<br/>- สั่งซื้อแบบชิ้นเดียว (`Buy Now`) หรือตะกร้าหลายรายการ (`Cart`, จำกัดสูงสุด 5 ชิ้น/SKU ต่อออเดอร์ ตาม `BR-LIMIT-05`)<br/>- ชำระเงินจำลอง (`PROMPTPAY` / `CREDIT_CARD`) ผ่าน `PaymentModal` (`F-09`)<br/>- ดูประวัติคำสั่งซื้อ Timeline (`F-08`) และยกเลิกคำสั่งซื้อ `PENDING` พร้อมคืนสต็อกอัตโนมัติ (`F-07`) | - ดู/ชำระ/ยกเลิกได้**เฉพาะคำสั่งซื้อของตนเอง** (`BR-02`, 403 cross-customer)<br/>- **ไม่มีสิทธิ์**เรียก `/api/operator/*` หรือ `/api/operator/orders/:id/audit` (403)<br/>- ไม่เห็น `actor_id` ใน Timeline ของตนเอง |
| **Operator** (เจ้าหน้าที่) | - จัดการสินค้า: เพิ่ม, แก้ไข, ปรับสต็อกแบบ optimistic (`expectedStock`), และ archive (`F-05`)<br/>- ดูรายการคำสั่งซื้อทั้งหมด + Order & Sales Summary (`Total Orders`, counts, `Fulfilled Revenue`)<br/>- ปรับสถานะเดินหน้า (`PENDING` $\rightarrow$ `CONFIRMED` \| `CANCELLED`, `CONFIRMED` $\rightarrow$ `SHIPPED` \| `CANCELLED`)<br/>- ดู Audit Trail พร้อมตัวตนผู้ดำเนินการ (`F-08`) และสถานะการชำระเงิน (`F-09`) | - เข้าถึง `/api/operator/*` และ `/api/operator/orders/:id/audit` ได้<br/>- **ห้าม**สั่งซื้อ, ชำระเงิน, หรือยกเลิกคำสั่งซื้อในฐานะ Customer (403) |

---

## 3. Completed Milestones Across Sprints 1–3 & Labs 5–7

1. **Sprint 1 / Deliverable 1 (`v1.0-sprint1`, `aa640df`, PR `#10`):** Baseline SRS/SDS/Contracts + `F-01` Auth/RBAC, `F-02` Catalog, `F-03` Order Placement, `F-04` Operator Management (`#1`–`#4`, `#9`).
2. **Lab 5 (`098e43f`, PR `#25`):** Multi-stage `Dockerfile`, `ci-docker.yml` quality gate (incl. failed PR check proof `#23`), WIF `deploy.yml` to Cloud Run (`toktickit`) + Cloud SQL (`toktickit-pg`) (`#11`–`#18`).
3. **Lab 6 (`ddf4d25`, PR `#36`):** Cross-team UAT fixes (`#26` quantity validation, `#27` auto-login removal & state reset, `#31` price/password sync, `#35` zero hardcoded credentials).
4. **Sprint 2 (`afb091b`, PR `#44`):** `F-05` Operator Product Management (`#37`), `F-06` Atomic Multi-Item Checkout (`#38`), `F-07` Customer Cancellation & Stock Restore (`#39`), verified on GCP (`#40`).
5. **Deliverable 2 (`de83f5a`, PR `#50`):** `F-08` Deliverable 2 OrderStatusEvent + Customer Timeline (`#45`), reviewed `F-09` Contract (`#46`), and GCP deployment (`#47`).
6. **Lab 7 (`1c6972e`, PR `#54`):** Approved maintenance rule `BR-LIMIT-05` (max 5 units/SKU/order, `#51`, `#52`).
7. **Sprint 3 Final Scope (`f2083ad`, PR `#62`–`#64` + `#59`):**
   - `#56` / PR `#62` (`da7d19d`): UI polish, missing CSS styles, emoji/Lab-5 cleanup, role-aware catalog, inline cancellation confirm.
   - `#57` / PR `#63` (`8c6a9a0`): `F-08` all-transition atomic logging, `GET /api/operator/orders/:id/audit`, Operator `Ship` action, Order & Sales Summary.
   - `#58` / PR `#64` (`f2083ad`): `F-09` payment tables/migration, `/pay`, `/payment`, `/webhooks/payment` (15-row matrix, `timingSafeEqual`, `event_id` dedup, `FOR UPDATE` race safety with `F-07`), dev-only simulator (`404` in prod), Customer `PaymentModal`.
   - `#59`: Reconciled `docs/srs.md`, `docs/system-sds.md`, `docs/traceability.md`, `docs/sprints/plan.md`, `README.md`, and `deploy/smoke_test.py` `data.token` fix.

---

## 4. Final Delivery Remaining Steps (Due 13 Dec 2026, 23:59 ICT)

1. **Issue `#60` — Final Release & Cloud Verification (`@thanapornboont-star` / reviewed by `@jiraphat-j`):**
   - Confirm Cloud SQL (`toktickit-pg`) is running and `PAYMENT_WEBHOOK_SECRET` is configured in GCP Secret Manager for Cloud Run service `toktickit`.
   - Open & merge Release PR (`staging-sprint-3` $\rightarrow$ `main`), verify `Deploy demo` CI/CD migration (`toktickit-migrate`) and smoke tests, verify Cloud Run restart/redeploy persistence (`NFR-03`), and create immutable tag `v3.0-final`.
2. **LEB2 Final Submission (Both Students Together):**
   - Compile one self-contained Final Delivery PDF (Parts A–E + Appendices with page navigation table).
   - Record and publish $\le 4$-minute YouTube demo video (viewable with link, both students presenting together on live `v3.0-final`).
