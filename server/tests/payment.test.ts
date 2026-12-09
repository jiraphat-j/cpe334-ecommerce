import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import { OrderStatus, Prisma } from "@prisma/client";

process.env.PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || "test-webhook-secret-f09";

vi.mock("../src/prisma.js", () => ({
  prisma: {
    $transaction: vi.fn(),
    $queryRaw: vi.fn(),
    order: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
    },
    orderItem: {
      findMany: vi.fn(),
    },
    product: {
      updateMany: vi.fn(),
    },
    paymentTransaction: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    paymentWebhookEvent: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
  },
}));

import { app } from "../src/app.js";
import { prisma } from "../src/prisma.js";
import { generateToken } from "../src/middleware/auth.js";

const SECRET = process.env.PAYMENT_WEBHOOK_SECRET!;

const ownerToken = `Bearer ${generateToken({
  id: "cust-owner",
  email: "owner@example.com",
  role: "CUSTOMER",
})}`;

const otherToken = `Bearer ${generateToken({
  id: "cust-other",
  email: "other@example.com",
  role: "CUSTOMER",
})}`;

const operatorToken = `Bearer ${generateToken({
  id: "op-1",
  email: "operator@store.com",
  role: "OPERATOR",
})}`;

function makeTxMocks(overrides: {
  lockedOrder?: { id: string; customer_id?: string; status: OrderStatus; total_amount: number; stock_restored?: boolean } | null;
  payment?: any;
  webhookEvent?: any;
  orderItems?: Array<{ product_id: string; quantity: number }>;
}) {
  const tx: any = {
    $queryRaw: vi.fn().mockResolvedValue(overrides.lockedOrder ? [overrides.lockedOrder] : []),
    order: {
      update: vi.fn().mockResolvedValue({
        id: overrides.lockedOrder?.id ?? "ord-1",
        status: OrderStatus.CONFIRMED,
      }),
    },
    orderItem: {
      findMany: vi.fn().mockResolvedValue(overrides.orderItems ?? []),
    },
    product: {
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    paymentTransaction: {
      findUnique: vi.fn().mockResolvedValue(overrides.payment ?? null),
      create: vi.fn().mockImplementation(({ data }: { data: any }) =>
        Promise.resolve({
          id: "pay-1",
          created_at: new Date(),
          updated_at: new Date(),
          gateway_ref: null,
          ...data,
        })
      ),
      update: vi.fn().mockImplementation(({ data }: { data: any }) =>
        Promise.resolve({
          ...(overrides.payment ?? { id: "pay-1", order_id: "ord-1", session_id: "pay_sess_1", amount: 500, currency: "THB" }),
          ...data,
        })
      ),
    },
    paymentWebhookEvent: {
      findUnique: vi.fn().mockResolvedValue(overrides.webhookEvent ?? null),
      create: vi.fn().mockImplementation(({ data }: { data: any }) =>
        Promise.resolve({ id: "evt-row-1", created_at: new Date(), ...data })
      ),
    },
  };
  vi.mocked(prisma.$transaction).mockImplementation(async (callback: any) => callback(tx));
  return tx;
}

describe("F-09 Simulated Payment Gateway & Webhook Settlement (Unit)", () => {
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PAYMENT_WEBHOOK_SECRET = SECRET;
    process.env.NODE_ENV = "test";
  });

  afterEach(() => {
    process.env.NODE_ENV = originalNodeEnv;
  });

  describe("Initiation & Status Read (AC-F09-01, AC-F09-02)", () => {
    it("TEST-F09-01: validates auth, role, method, order state, creates session, reuses PENDING, and replaces FAILED", async () => {
      const unauth = await request(app).post("/api/orders/ord-1/pay").send({ method: "PROMPTPAY" });
      expect(unauth.status).toBe(401);

      const opRes = await request(app)
        .post("/api/orders/ord-1/pay")
        .set("Authorization", operatorToken)
        .send({ method: "PROMPTPAY" });
      expect(opRes.status).toBe(403);

      const badMethod = await request(app)
        .post("/api/orders/ord-1/pay")
        .set("Authorization", ownerToken)
        .send({ method: "BITCOIN" });
      expect(badMethod.status).toBe(400);
      expect(badMethod.body.error.code).toBe("INVALID_PAYMENT_METHOD");

      makeTxMocks({ lockedOrder: null });
      const missingRes = await request(app)
        .post("/api/orders/missing/pay")
        .set("Authorization", ownerToken)
        .send({ method: "PROMPTPAY" });
      expect(missingRes.status).toBe(404);
      expect(missingRes.body.error.code).toBe("ORDER_NOT_FOUND");

      makeTxMocks({
        lockedOrder: { id: "ord-1", customer_id: "cust-owner", status: OrderStatus.PENDING, total_amount: 1500 },
      });
      const strangerRes = await request(app)
        .post("/api/orders/ord-1/pay")
        .set("Authorization", otherToken)
        .send({ method: "PROMPTPAY" });
      expect(strangerRes.status).toBe(403);
      expect(strangerRes.body.error.code).toBe("FORBIDDEN");

      makeTxMocks({
        lockedOrder: { id: "ord-1", customer_id: "cust-owner", status: OrderStatus.CONFIRMED, total_amount: 1500 },
      });
      const nonPending = await request(app)
        .post("/api/orders/ord-1/pay")
        .set("Authorization", ownerToken)
        .send({ method: "PROMPTPAY" });
      expect(nonPending.status).toBe(409);
      expect(nonPending.body.error.code).toBe("INVALID_ORDER_STATUS");

      // First-time initiation
      const createTx = makeTxMocks({
        lockedOrder: { id: "ord-1", customer_id: "cust-owner", status: OrderStatus.PENDING, total_amount: 1500 },
        payment: null,
      });
      const firstRes = await request(app)
        .post("/api/orders/ord-1/pay")
        .set("Authorization", ownerToken)
        .send({ method: "PROMPTPAY" });
      expect(firstRes.status).toBe(200);
      expect(firstRes.body.data).toMatchObject({
        orderId: "ord-1",
        amount: 1500,
        currency: "THB",
        method: "PROMPTPAY",
        status: "PENDING",
      });
      expect(firstRes.body.data.sessionId).toMatch(/^pay_sess_/);
      expect(createTx.paymentTransaction.create).toHaveBeenCalledTimes(1);

      // Active PENDING session reuse (returns stored method & sessionId without overwriting)
      const reuseTx = makeTxMocks({
        lockedOrder: { id: "ord-1", customer_id: "cust-owner", status: OrderStatus.PENDING, total_amount: 1500 },
        payment: {
          id: "pay-existing",
          order_id: "ord-1",
          session_id: "pay_sess_active_123",
          amount: 1500,
          currency: "THB",
          method: "PROMPTPAY",
          status: "PENDING",
        },
      });
      const reuseRes = await request(app)
        .post("/api/orders/ord-1/pay")
        .set("Authorization", ownerToken)
        .send({ method: "CREDIT_CARD" });
      expect(reuseRes.status).toBe(200);
      expect(reuseRes.body.data.sessionId).toBe("pay_sess_active_123");
      expect(reuseRes.body.data.method).toBe("PROMPTPAY");
      expect(reuseTx.paymentTransaction.update).not.toHaveBeenCalled();

      // Replacement after FAILED
      const replaceTx = makeTxMocks({
        lockedOrder: { id: "ord-1", customer_id: "cust-owner", status: OrderStatus.PENDING, total_amount: 1500 },
        payment: {
          id: "pay-failed",
          order_id: "ord-1",
          session_id: "pay_sess_old",
          amount: 1500,
          currency: "THB",
          method: "PROMPTPAY",
          status: "FAILED",
        },
      });
      const replaceRes = await request(app)
        .post("/api/orders/ord-1/pay")
        .set("Authorization", ownerToken)
        .send({ method: "CREDIT_CARD" });
      expect(replaceRes.status).toBe(200);
      expect(replaceRes.body.data.sessionId).not.toBe("pay_sess_old");
      expect(replaceRes.body.data.method).toBe("CREDIT_CARD");
      expect(replaceTx.paymentTransaction.update).toHaveBeenCalledTimes(1);
    });

    it("TEST-F09-02: GET /api/orders/:id/payment returns UNPAID before initiation, full record after, and enforces RBAC", async () => {
      expect((await request(app).get("/api/orders/ord-1/payment")).status).toBe(401);

      vi.mocked(prisma.order.findUnique).mockResolvedValueOnce(null);
      expect((await request(app).get("/api/orders/missing/payment").set("Authorization", ownerToken)).status).toBe(404);

      vi.mocked(prisma.order.findUnique).mockResolvedValueOnce({
        id: "ord-1",
        customer_id: "cust-owner",
        payment: null,
      } as any);
      expect((await request(app).get("/api/orders/ord-1/payment").set("Authorization", otherToken)).status).toBe(403);

      vi.mocked(prisma.order.findUnique).mockResolvedValueOnce({
        id: "ord-1",
        customer_id: "cust-owner",
        payment: null,
      } as any);
      const unpaidRes = await request(app).get("/api/orders/ord-1/payment").set("Authorization", ownerToken);
      expect(unpaidRes.status).toBe(200);
      expect(unpaidRes.body.data).toEqual({ payment: null, status: "UNPAID" });

      const paymentRecord = {
        id: "pay-1",
        order_id: "ord-1",
        session_id: "pay_sess_1",
        amount: 1500,
        currency: "THB",
        status: "PENDING",
        method: "PROMPTPAY",
        gateway_ref: null,
      };
      vi.mocked(prisma.order.findUnique).mockResolvedValueOnce({
        id: "ord-1",
        customer_id: "cust-owner",
        payment: paymentRecord,
      } as any);
      const opRead = await request(app).get("/api/orders/ord-1/payment").set("Authorization", operatorToken);
      expect(opRead.status).toBe(200);
      expect(opRead.body.data.payment).toMatchObject({ session_id: "pay_sess_1", status: "PENDING" });
    });
  });

  describe("Webhook Security, Validation & Correlation (AC-F09-03 to AC-F09-07)", () => {
    const validPayload = {
      eventId: "evt-1",
      orderId: "ord-1",
      sessionId: "pay_sess_1",
      gatewayRef: "gw-ref-1",
      amount: 1500,
      currency: "THB",
      status: "SUCCESS",
      timestamp: "2026-12-09T00:00:00.000Z",
    };

    it("TEST-F09-06: rejects invalid/missing signature, invalid status, unknown order, and amount/currency mismatch with zero writes", async () => {
      const noSig = await request(app).post("/api/webhooks/payment").send(validPayload);
      expect(noSig.status).toBe(401);
      expect(noSig.body.error.code).toBe("INVALID_SIGNATURE");

      const badSig = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", "wrong-secret")
        .send(validPayload);
      expect(badSig.status).toBe(401);
      expect(badSig.body.error.code).toBe("INVALID_SIGNATURE");
      expect(prisma.$transaction).not.toHaveBeenCalled();

      const badStatus = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send({ ...validPayload, status: "UNKNOWN" });
      expect(badStatus.status).toBe(400);
      expect(badStatus.body.error.code).toBe("INVALID_PAYMENT_STATUS");

      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      makeTxMocks({ lockedOrder: null });
      const missingOrder = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send(validPayload);
      expect(missingOrder.status).toBe(404);
      expect(missingOrder.body.error.code).toBe("ORDER_NOT_FOUND");

      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      const mismatchTx = makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.PENDING, total_amount: 1500, stock_restored: false },
      });
      const badAmount = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send({ ...validPayload, amount: 999 });
      expect(badAmount.status).toBe(422);
      expect(badAmount.body.error.code).toBe("AMOUNT_MISMATCH");
      expect(mismatchTx.paymentWebhookEvent.create).not.toHaveBeenCalled();

      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.PENDING, total_amount: 1500, stock_restored: false },
      });
      const badCurrency = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send({ ...validPayload, currency: "USD" });
      expect(badCurrency.status).toBe(422);
      expect(badCurrency.body.error.code).toBe("AMOUNT_MISMATCH");
    });

    it("TEST-F09-05: rejects missing session (404) and mismatched session (409) with zero writes", async () => {
      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      const noSessionTx = makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.PENDING, total_amount: 1500, stock_restored: false },
        payment: null,
      });
      const noSessionRes = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send(validPayload);
      expect(noSessionRes.status).toBe(404);
      expect(noSessionRes.body.error.code).toBe("PAYMENT_SESSION_NOT_FOUND");
      expect(noSessionTx.paymentWebhookEvent.create).not.toHaveBeenCalled();

      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      const wrongSessionTx = makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.PENDING, total_amount: 1500, stock_restored: false },
        payment: { id: "pay-1", order_id: "ord-1", session_id: "pay_sess_newer", status: "PENDING" },
      });
      const wrongSessionRes = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send(validPayload);
      expect(wrongSessionRes.status).toBe(409);
      expect(wrongSessionRes.body.error.code).toBe("PAYMENT_SESSION_MISMATCH");
      expect(wrongSessionTx.paymentTransaction.update).not.toHaveBeenCalled();
      expect(wrongSessionTx.paymentWebhookEvent.create).not.toHaveBeenCalled();
    });

    it("TEST-F09-03 & TEST-F09-04: settles SUCCESS (CONFIRMED, 0 stock) and FAILED (CANCELLED, sorted restock)", async () => {
      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      const successTx = makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.PENDING, total_amount: 1500, stock_restored: false },
        payment: { id: "pay-1", order_id: "ord-1", session_id: "pay_sess_1", status: "PENDING" },
      });
      const successRes = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send(validPayload);
      expect(successRes.status).toBe(200);
      expect(successTx.paymentTransaction.update).toHaveBeenCalledWith({
        where: { id: "pay-1" },
        data: { status: "SUCCESS", gateway_ref: "gw-ref-1" },
      });
      expect(successTx.order.update).toHaveBeenCalledWith({
        where: { id: "ord-1" },
        data: {
          status: OrderStatus.CONFIRMED,
          timeline: {
            create: { from_status: OrderStatus.PENDING, to_status: OrderStatus.CONFIRMED, actor_id: null },
          },
        },
      });
      expect(successTx.product.updateMany).not.toHaveBeenCalled();

      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      const failTx = makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.PENDING, total_amount: 1500, stock_restored: false },
        payment: { id: "pay-1", order_id: "ord-1", session_id: "pay_sess_1", status: "PENDING" },
        orderItems: [
          { product_id: "prod-a", quantity: 1 },
          { product_id: "prod-b", quantity: 2 },
        ],
      });
      const failRes = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send({ ...validPayload, eventId: "evt-fail", status: "FAILED" });
      expect(failRes.status).toBe(200);
      expect(failTx.order.update).toHaveBeenCalledWith({
        where: { id: "ord-1" },
        data: {
          status: OrderStatus.CANCELLED,
          stock_restored: true,
          timeline: {
            create: { from_status: OrderStatus.PENDING, to_status: OrderStatus.CANCELLED, actor_id: null },
          },
        },
      });
      expect(failTx.orderItem.findMany).toHaveBeenCalledWith({
        where: { order_id: "ord-1" },
        orderBy: { product_id: "asc" },
      });
      expect(failTx.product.updateMany).toHaveBeenCalledTimes(2);
    });

    it("TEST-F09-07 & TEST-F09-11: deduplicates replayed eventId and handles P2002 collision cleanly", async () => {
      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce({
        id: "evt-row-1",
        event_id: "evt-1",
      } as any);
      const replayRes = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send(validPayload);
      expect(replayRes.status).toBe(200);
      expect(replayRes.body).toEqual({
        success: true,
        message: "Event already processed",
        duplicate: true,
      });
      expect(prisma.$transaction).not.toHaveBeenCalled();

      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      vi.mocked(prisma.$transaction).mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed on event_id", {
          code: "P2002",
          clientVersion: "test",
        })
      );
      const raceRes = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send(validPayload);
      expect(raceRes.status).toBe(200);
      expect(raceRes.body).toEqual({
        success: true,
        message: "Event already processed",
        duplicate: true,
      });
    });
  });

  describe("Full Settlement Matrix, Operator Cancel Recovery & Simulator (AC-F09-08 to AC-F09-15)", () => {
    const baseWebhook = {
      eventId: "evt-matrix",
      orderId: "ord-1",
      sessionId: "pay_sess_1",
      gatewayRef: "gw-matrix",
      amount: 1500,
      currency: "THB",
      timestamp: "2026-12-09T00:00:00.000Z",
    };

    const matrixCases: Array<{
      name: string;
      orderStatus: OrderStatus;
      stockRestored: boolean;
      paymentStatus: string;
      callbackStatus: "SUCCESS" | "FAILED";
      expectedHttp: number;
      expectedErrorCode?: string;
      expectPaymentNext?: string;
      expectRestock?: boolean;
    }> = [
      { name: "CONFIRMED/PENDING/SUCCESS -> 200", orderStatus: OrderStatus.CONFIRMED, stockRestored: false, paymentStatus: "PENDING", callbackStatus: "SUCCESS", expectedHttp: 200, expectPaymentNext: "SUCCESS" },
      { name: "CONFIRMED/PENDING/FAILED -> 409 ORDER_ALREADY_CONFIRMED", orderStatus: OrderStatus.CONFIRMED, stockRestored: false, paymentStatus: "PENDING", callbackStatus: "FAILED", expectedHttp: 409, expectedErrorCode: "ORDER_ALREADY_CONFIRMED", expectPaymentNext: "FAILED" },
      { name: "CONFIRMED/SUCCESS/SUCCESS -> 200", orderStatus: OrderStatus.CONFIRMED, stockRestored: false, paymentStatus: "SUCCESS", callbackStatus: "SUCCESS", expectedHttp: 200 },
      { name: "CONFIRMED/SUCCESS/FAILED -> 409 PAYMENT_ALREADY_SETTLED", orderStatus: OrderStatus.CONFIRMED, stockRestored: false, paymentStatus: "SUCCESS", callbackStatus: "FAILED", expectedHttp: 409, expectedErrorCode: "PAYMENT_ALREADY_SETTLED" },
      { name: "SHIPPED/PENDING/SUCCESS -> 200", orderStatus: OrderStatus.SHIPPED, stockRestored: false, paymentStatus: "PENDING", callbackStatus: "SUCCESS", expectedHttp: 200, expectPaymentNext: "SUCCESS" },
      { name: "SHIPPED/PENDING/FAILED -> 409 ORDER_ALREADY_SHIPPED", orderStatus: OrderStatus.SHIPPED, stockRestored: false, paymentStatus: "PENDING", callbackStatus: "FAILED", expectedHttp: 409, expectedErrorCode: "ORDER_ALREADY_SHIPPED", expectPaymentNext: "FAILED" },
      { name: "SHIPPED/SUCCESS/SUCCESS -> 200", orderStatus: OrderStatus.SHIPPED, stockRestored: false, paymentStatus: "SUCCESS", callbackStatus: "SUCCESS", expectedHttp: 200 },
      { name: "SHIPPED/SUCCESS/FAILED -> 409 PAYMENT_ALREADY_SETTLED", orderStatus: OrderStatus.SHIPPED, stockRestored: false, paymentStatus: "SUCCESS", callbackStatus: "FAILED", expectedHttp: 409, expectedErrorCode: "PAYMENT_ALREADY_SETTLED" },
      { name: "SHIPPED/FAILED/SUCCESS -> 200", orderStatus: OrderStatus.SHIPPED, stockRestored: false, paymentStatus: "FAILED", callbackStatus: "SUCCESS", expectedHttp: 200, expectPaymentNext: "SUCCESS" },
      { name: "CANCELLED(restored)/PENDING/SUCCESS -> 409 ORDER_ALREADY_CANCELLED + REFUND_REQUIRED", orderStatus: OrderStatus.CANCELLED, stockRestored: true, paymentStatus: "PENDING", callbackStatus: "SUCCESS", expectedHttp: 409, expectedErrorCode: "ORDER_ALREADY_CANCELLED", expectPaymentNext: "REFUND_REQUIRED", expectRestock: false },
      { name: "CANCELLED(unrestored)/PENDING/SUCCESS -> 409 + restock once", orderStatus: OrderStatus.CANCELLED, stockRestored: false, paymentStatus: "PENDING", callbackStatus: "SUCCESS", expectedHttp: 409, expectedErrorCode: "ORDER_ALREADY_CANCELLED", expectPaymentNext: "REFUND_REQUIRED", expectRestock: true },
      { name: "CANCELLED(restored)/PENDING/FAILED -> 200", orderStatus: OrderStatus.CANCELLED, stockRestored: true, paymentStatus: "PENDING", callbackStatus: "FAILED", expectedHttp: 200, expectPaymentNext: "FAILED", expectRestock: false },
      { name: "CANCELLED(unrestored)/PENDING/FAILED -> 200 + restock once", orderStatus: OrderStatus.CANCELLED, stockRestored: false, paymentStatus: "PENDING", callbackStatus: "FAILED", expectedHttp: 200, expectPaymentNext: "FAILED", expectRestock: true },
      { name: "CANCELLED/REFUND_REQUIRED/FAILED -> 200 preserves REFUND_REQUIRED", orderStatus: OrderStatus.CANCELLED, stockRestored: true, paymentStatus: "REFUND_REQUIRED", callbackStatus: "FAILED", expectedHttp: 200 },
      { name: "CANCELLED/FAILED/SUCCESS -> 409 ORDER_ALREADY_CANCELLED + REFUND_REQUIRED", orderStatus: OrderStatus.CANCELLED, stockRestored: true, paymentStatus: "FAILED", callbackStatus: "SUCCESS", expectedHttp: 409, expectedErrorCode: "ORDER_ALREADY_CANCELLED", expectPaymentNext: "REFUND_REQUIRED", expectRestock: false },
      { name: "CANCELLED/REFUND_REQUIRED/SUCCESS (unlisted terminal) -> 409 PAYMENT_ALREADY_SETTLED", orderStatus: OrderStatus.CANCELLED, stockRestored: true, paymentStatus: "REFUND_REQUIRED", callbackStatus: "SUCCESS", expectedHttp: 409, expectedErrorCode: "PAYMENT_ALREADY_SETTLED" },
    ];

    it.each(matrixCases)("TEST-F09-08/09/13/14/15: $name", async (tc) => {
      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      const tx = makeTxMocks({
        lockedOrder: {
          id: "ord-1",
          status: tc.orderStatus,
          total_amount: 1500,
          stock_restored: tc.stockRestored,
        },
        payment: {
          id: "pay-1",
          order_id: "ord-1",
          session_id: "pay_sess_1",
          status: tc.paymentStatus,
        },
        orderItems: tc.expectRestock ? [{ product_id: "prod-1", quantity: 2 }] : [],
      });

      const res = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send({ ...baseWebhook, status: tc.callbackStatus });

      expect(res.status).toBe(tc.expectedHttp);
      if (tc.expectedErrorCode) {
        expect(res.body.error.code).toBe(tc.expectedErrorCode);
      }
      if (tc.expectPaymentNext) {
        expect(tx.paymentTransaction.update).toHaveBeenCalledWith({
          where: { id: "pay-1" },
          data: { status: tc.expectPaymentNext, gateway_ref: "gw-matrix" },
        });
      } else {
        expect(tx.paymentTransaction.update).not.toHaveBeenCalled();
      }
      if (tc.expectRestock) {
        expect(tx.product.updateMany).toHaveBeenCalledTimes(1);
        expect(tx.order.update).toHaveBeenCalledWith({
          where: { id: "ord-1" },
          data: { stock_restored: true },
        });
      } else {
        expect(tx.product.updateMany).not.toHaveBeenCalled();
      }
      expect(tx.paymentWebhookEvent.create).toHaveBeenCalledTimes(1);
    });

    it("TEST-F09-14: returns 500 when stock restoration fails inside transaction", async () => {
      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      const tx = makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.CANCELLED, total_amount: 1500, stock_restored: false },
        payment: { id: "pay-1", order_id: "ord-1", session_id: "pay_sess_1", status: "PENDING" },
        orderItems: [{ product_id: "prod-1", quantity: 2 }],
      });
      tx.product.updateMany.mockResolvedValueOnce({ count: 0 });

      const res = await request(app)
        .post("/api/webhooks/payment")
        .set("X-Webhook-Secret", SECRET)
        .send({ ...baseWebhook, status: "FAILED" });

      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe("SERVER_ERROR");
    });

    it("TEST-F09-10 (simulator): simulates SUCCESS in dev, enforces owner RBAC, and returns 404 in production", async () => {
      expect((await request(app).post("/api/orders/ord-1/simulate-payment").send({ outcome: "SUCCESS" })).status).toBe(401);
      expect((await request(app).post("/api/orders/ord-1/simulate-payment").set("Authorization", operatorToken).send({ outcome: "SUCCESS" })).status).toBe(403);

      vi.mocked(prisma.order.findUnique).mockResolvedValueOnce({
        id: "ord-1",
        customer_id: "cust-owner",
        status: OrderStatus.PENDING,
        total_amount: 1500,
        payment: { id: "pay-1", session_id: "pay_sess_1", status: "PENDING" },
      } as any);
      vi.mocked(prisma.paymentWebhookEvent.findUnique).mockResolvedValueOnce(null);
      makeTxMocks({
        lockedOrder: { id: "ord-1", status: OrderStatus.PENDING, total_amount: 1500, stock_restored: false },
        payment: { id: "pay-1", order_id: "ord-1", session_id: "pay_sess_1", status: "PENDING" },
      });

      const devSim = await request(app)
        .post("/api/orders/ord-1/simulate-payment")
        .set("Authorization", ownerToken)
        .send({ outcome: "SUCCESS" });
      expect(devSim.status).toBe(200);
      expect(JSON.stringify(devSim.body)).not.toContain(SECRET);

      process.env.NODE_ENV = "production";
      const prodSim = await request(app)
        .post("/api/orders/ord-1/simulate-payment")
        .set("Authorization", ownerToken)
        .send({ outcome: "SUCCESS" });
      expect(prodSim.status).toBe(404);
    });
  });
});
