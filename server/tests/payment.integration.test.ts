import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import request from "supertest";
import { OrderStatus, Role } from "@prisma/client";
import { app } from "../src/app.js";
import { generateToken } from "../src/middleware/auth.js";
import { prisma } from "../src/prisma.js";

process.env.PAYMENT_WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET || "test-webhook-secret-f09-int";

describe("F-09 Simulated Payment Gateway & Callback on PostgreSQL", () => {
  const fixture = randomUUID();
  const owner = { id: `f09-${fixture}-owner`, email: `${fixture}-owner@example.test`, role: Role.CUSTOMER };
  const other = { id: `f09-${fixture}-other`, email: `${fixture}-other@example.test`, role: Role.CUSTOMER };
  const operator = { id: `f09-${fixture}-op`, email: `${fixture}-op@example.test`, role: Role.OPERATOR };
  const users = [owner, other, operator];
  const prodA = `f09-${fixture}-a`;
  const prodB = `f09-${fixture}-b`;
  const createdOrderIds: string[] = [];
  const secret = process.env.PAYMENT_WEBHOOK_SECRET!;
  const auth = (user: typeof users[number]) => `Bearer ${generateToken(user)}`;

  beforeAll(async () => {
    await prisma.$queryRaw`SELECT 1`;
    await prisma.user.createMany({ data: users.map((u) => ({ ...u, password_hash: "test-fixture" })) });
    await prisma.product.createMany({
      data: [
        { id: prodA, name: "F-09 Product A", price: 100, stock: 20 },
        { id: prodB, name: "F-09 Product B", price: 250, stock: 20 },
      ],
    });
  });

  beforeEach(async () => {
    await prisma.product.updateMany({
      where: { id: { in: [prodA, prodB] } },
      data: { stock: 20, archived_at: null },
    });
  });

  afterAll(async () => {
    try {
      if (createdOrderIds.length > 0) {
        await prisma.paymentWebhookEvent.deleteMany({ where: { order_id: { in: createdOrderIds } } });
      }
      await prisma.user.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
      await prisma.product.deleteMany({ where: { id: { in: [prodA, prodB] } } });
    } finally {
      await prisma.$disconnect();
    }
  });

  async function placeOrder(items: Array<{ productId: string; quantity: number }> = [{ productId: prodA, quantity: 2 }, { productId: prodB, quantity: 1 }]) {
    const res = await request(app)
      .post("/api/orders")
      .set("Authorization", auth(owner))
      .send({ items });
    expect(res.status).toBe(201);
    const order = res.body.data.order;
    createdOrderIds.push(order.id);
    return order as { id: string; total_amount: number };
  }

  const stocks = async () =>
    (await prisma.product.findMany({ where: { id: { in: [prodA, prodB] } }, orderBy: { id: "asc" } })).map((p) => p.stock);

  it("TEST-F09-01/02: simultaneous /pay serializes to one sessionId, reuses active session, and reads status", async () => {
    const order = await placeOrder();

    const unpaid = await request(app).get(`/api/orders/${order.id}/payment`).set("Authorization", auth(owner));
    expect(unpaid.status).toBe(200);
    expect(unpaid.body.data).toEqual({ payment: null, status: "UNPAID" });

    const [p1, p2] = await Promise.all([
      request(app).post(`/api/orders/${order.id}/pay`).set("Authorization", auth(owner)).send({ method: "PROMPTPAY" }),
      request(app).post(`/api/orders/${order.id}/pay`).set("Authorization", auth(owner)).send({ method: "CREDIT_CARD" }),
    ]);

    expect(p1.status).toBe(200);
    expect(p2.status).toBe(200);
    expect(p1.body.data.sessionId).toBe(p2.body.data.sessionId);
    expect(p1.body.data.method).toBe(p2.body.data.method);

    const txRows = await prisma.paymentTransaction.findMany({ where: { order_id: order.id } });
    expect(txRows).toHaveLength(1);

    const readAfter = await request(app).get(`/api/orders/${order.id}/payment`).set("Authorization", auth(owner));
    expect(readAfter.status).toBe(200);
    expect(readAfter.body.data.payment.session_id).toBe(p1.body.data.sessionId);
    expect(readAfter.body.data.payment.status).toBe("PENDING");
  });

  it("TEST-F09-03/04/05/07/11: settles SUCCESS & FAILED, blocks superseded sessions, and deduplicates concurrent replay", async () => {
    // 1. FAILED payment cancels order, logs timeline event, restores stock, allows replacement if order remained PENDING
    const orderFail = await placeOrder([{ productId: prodA, quantity: 3 }, { productId: prodB, quantity: 2 }]);
    expect(await stocks()).toEqual([17, 18]);

    const payInit = await request(app).post(`/api/orders/${orderFail.id}/pay`).set("Authorization", auth(owner)).send({ method: "PROMPTPAY" });
    expect(payInit.status).toBe(200);
    const sessionId = payInit.body.data.sessionId;

    const failCb = await request(app)
      .post("/api/webhooks/payment")
      .set("X-Webhook-Secret", secret)
      .send({
        eventId: `evt-fail-${fixture}`,
        orderId: orderFail.id,
        sessionId,
        gatewayRef: "gw-fail-1",
        amount: orderFail.total_amount,
        currency: "THB",
        status: "FAILED",
        timestamp: new Date().toISOString(),
      });
    expect(failCb.status).toBe(200);
    expect(await stocks()).toEqual([20, 20]);

    const failedOrderRow = await prisma.order.findUniqueOrThrow({ where: { id: orderFail.id }, include: { timeline: true, payment: true } });
    expect(failedOrderRow.status).toBe(OrderStatus.CANCELLED);
    expect(failedOrderRow.stock_restored).toBe(true);
    expect(failedOrderRow.payment?.status).toBe("FAILED");
    expect(failedOrderRow.timeline).toHaveLength(1);
    expect(failedOrderRow.timeline[0]).toMatchObject({ from_status: "PENDING", to_status: "CANCELLED", actor_id: null });

    // 2. Concurrent identical SUCCESS webhook delivery (P2002 replay deduplication)
    const orderSuccess = await placeOrder([{ productId: prodA, quantity: 2 }]);
    const paySuccInit = await request(app).post(`/api/orders/${orderSuccess.id}/pay`).set("Authorization", auth(owner)).send({ method: "CREDIT_CARD" });
    const succSessionId = paySuccInit.body.data.sessionId;
    const dupEventId = `evt-succ-dup-${fixture}`;

    const [r1, r2] = await Promise.all([
      request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
        eventId: dupEventId,
        orderId: orderSuccess.id,
        sessionId: succSessionId,
        gatewayRef: "gw-succ-1",
        amount: orderSuccess.total_amount,
        currency: "THB",
        status: "SUCCESS",
        timestamp: new Date().toISOString(),
      }),
      request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
        eventId: dupEventId,
        orderId: orderSuccess.id,
        sessionId: succSessionId,
        gatewayRef: "gw-succ-1",
        amount: orderSuccess.total_amount,
        currency: "THB",
        status: "SUCCESS",
        timestamp: new Date().toISOString(),
      }),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect([r1.body.duplicate, r2.body.duplicate]).toContain(true);
    expect(await prisma.paymentWebhookEvent.count({ where: { event_id: dupEventId } })).toBe(1);
    expect(await prisma.orderStatusEvent.count({ where: { order_id: orderSuccess.id } })).toBe(1);

    // 3. Mismatched sessionId returns 409 with zero writes
    const orderMismatch = await placeOrder([{ productId: prodA, quantity: 1 }]);
    await request(app).post(`/api/orders/${orderMismatch.id}/pay`).set("Authorization", auth(owner)).send({ method: "PROMPTPAY" });
    const mismatchRes = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
      eventId: `evt-mismatch-${fixture}`,
      orderId: orderMismatch.id,
      sessionId: "pay_sess_stale",
      gatewayRef: "gw-stale",
      amount: orderMismatch.total_amount,
      currency: "THB",
      status: "SUCCESS",
      timestamp: new Date().toISOString(),
    });
    expect(mismatchRes.status).toBe(409);
    expect(mismatchRes.body.error.code).toBe("PAYMENT_SESSION_MISMATCH");
    expect(await prisma.paymentWebhookEvent.count({ where: { order_id: orderMismatch.id } })).toBe(0);
  });

  it("TEST-F09-07/09/12: F-07 cancellation races cleanly with SUCCESS and FAILED webhooks, restoring stock at most once", async () => {
    // Race A: F-07 vs SUCCESS webhook
    const orderA = await placeOrder([{ productId: prodA, quantity: 4 }]);
    const payA = await request(app).post(`/api/orders/${orderA.id}/pay`).set("Authorization", auth(owner)).send({ method: "PROMPTPAY" });
    const evtRaceA = `evt-race-a-${fixture}`;

    const [cancelA, cbA] = await Promise.all([
      request(app).post(`/api/orders/${orderA.id}/cancel`).set("Authorization", auth(owner)),
      request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
        eventId: evtRaceA,
        orderId: orderA.id,
        sessionId: payA.body.data.sessionId,
        gatewayRef: "gw-race-a",
        amount: orderA.total_amount,
        currency: "THB",
        status: "SUCCESS",
        timestamp: new Date().toISOString(),
      }),
    ]);

    const afterA = await prisma.order.findUniqueOrThrow({ where: { id: orderA.id }, include: { payment: true } });
    if (cbA.status === 200) {
      expect(cancelA.status).toBe(409);
      expect(afterA.status).toBe(OrderStatus.CONFIRMED);
      expect(afterA.stock_restored).toBe(false);
      expect((await stocks())[0]).toBe(16);
    } else {
      expect(cancelA.status).toBe(200);
      expect(cbA.status).toBe(409);
      expect(cbA.body.error.code).toBe("ORDER_ALREADY_CANCELLED");
      expect(afterA.status).toBe(OrderStatus.CANCELLED);
      expect(afterA.stock_restored).toBe(true);
      expect(afterA.payment?.status).toBe("REFUND_REQUIRED");
      expect((await stocks())[0]).toBe(20);

      // Replaying the 409 eventId acknowledges with 200 duplicate: true
      const replay409 = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
        eventId: evtRaceA,
        orderId: orderA.id,
        sessionId: payA.body.data.sessionId,
        gatewayRef: "gw-race-a",
        amount: orderA.total_amount,
        currency: "THB",
        status: "SUCCESS",
        timestamp: new Date().toISOString(),
      });
      expect(replay409.status).toBe(200);
      expect(replay409.body.duplicate).toBe(true);
    }

    // Race B: F-07 vs FAILED webhook -> stock restored at most once
    await prisma.product.update({ where: { id: prodA }, data: { stock: 20 } });
    const orderB = await placeOrder([{ productId: prodA, quantity: 5 }]);
    const payB = await request(app).post(`/api/orders/${orderB.id}/pay`).set("Authorization", auth(owner)).send({ method: "PROMPTPAY" });
    const [cancelB, cbB] = await Promise.all([
      request(app).post(`/api/orders/${orderB.id}/cancel`).set("Authorization", auth(owner)),
      request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
        eventId: `evt-race-b-${fixture}`,
        orderId: orderB.id,
        sessionId: payB.body.data.sessionId,
        gatewayRef: "gw-race-b",
        amount: orderB.total_amount,
        currency: "THB",
        status: "FAILED",
        timestamp: new Date().toISOString(),
      }),
    ]);

    expect([200, 409]).toContain(cancelB.status);
    expect(cbB.status).toBe(200);
    expect((await stocks())[0]).toBe(20);
  });

  it("TEST-F09-08/13/14/15: handles Operator-cancelled restock, overflow rollback, REFUND_REQUIRED preservation, and SHIPPED flows", async () => {
    // Operator-cancelled order (stock_restored == false) -> late SUCCESS restores once + REFUND_REQUIRED
    const opCancelOrder = await placeOrder([{ productId: prodA, quantity: 3 }]);
    const opPay = await request(app).post(`/api/orders/${opCancelOrder.id}/pay`).set("Authorization", auth(owner)).send({ method: "PROMPTPAY" });
    expect((await request(app).patch(`/api/operator/orders/${opCancelOrder.id}/status`).set("Authorization", auth(operator)).send({ status: "CANCELLED" })).status).toBe(200);
    expect((await stocks())[0]).toBe(17);

    const lateSuccess = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
      eventId: `evt-op-cancel-late-${fixture}`,
      orderId: opCancelOrder.id,
      sessionId: opPay.body.data.sessionId,
      gatewayRef: "gw-op-late",
      amount: opCancelOrder.total_amount,
      currency: "THB",
      status: "SUCCESS",
      timestamp: new Date().toISOString(),
    });
    expect(lateSuccess.status).toBe(409);
    expect(lateSuccess.body.error.code).toBe("ORDER_ALREADY_CANCELLED");
    expect((await stocks())[0]).toBe(20);

    // Deterministic replay of prior 409 eventId acknowledges with 200 duplicate: true and 0 mutations
    const replayOpLate = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
      eventId: `evt-op-cancel-late-${fixture}`,
      orderId: opCancelOrder.id,
      sessionId: opPay.body.data.sessionId,
      gatewayRef: "gw-op-late",
      amount: opCancelOrder.total_amount,
      currency: "THB",
      status: "SUCCESS",
      timestamp: new Date().toISOString(),
    });
    expect(replayOpLate.status).toBe(200);
    expect(replayOpLate.body.duplicate).toBe(true);
    expect((await stocks())[0]).toBe(20);

    // Subsequent FAILED with new eventId preserves REFUND_REQUIRED and does not restock again
    const preserveRefund = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
      eventId: `evt-preserve-refund-${fixture}`,
      orderId: opCancelOrder.id,
      sessionId: opPay.body.data.sessionId,
      gatewayRef: "gw-op-late-2",
      amount: opCancelOrder.total_amount,
      currency: "THB",
      status: "FAILED",
      timestamp: new Date().toISOString(),
    });
    expect(preserveRefund.status).toBe(200);
    const preserved = await prisma.order.findUniqueOrThrow({ where: { id: opCancelOrder.id }, include: { payment: true } });
    expect(preserved.payment?.status).toBe("REFUND_REQUIRED");
    expect((await stocks())[0]).toBe(20);

    // Overflow rollback inside transaction (TEST-F09-14)
    const overflowOrder = await placeOrder([{ productId: prodA, quantity: 2 }]);
    const overflowPay = await request(app).post(`/api/orders/${overflowOrder.id}/pay`).set("Authorization", auth(owner)).send({ method: "PROMPTPAY" });
    await request(app).patch(`/api/operator/orders/${overflowOrder.id}/status`).set("Authorization", auth(operator)).send({ status: "CANCELLED" });
    await prisma.product.update({ where: { id: prodA }, data: { stock: 2_147_483_647 } });

    const overflowCb = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
      eventId: `evt-overflow-${fixture}`,
      orderId: overflowOrder.id,
      sessionId: overflowPay.body.data.sessionId,
      gatewayRef: "gw-overflow",
      amount: overflowOrder.total_amount,
      currency: "THB",
      status: "FAILED",
      timestamp: new Date().toISOString(),
    });
    expect(overflowCb.status).toBe(500);
    const afterOverflow = await prisma.order.findUniqueOrThrow({ where: { id: overflowOrder.id }, include: { payment: true } });
    expect(afterOverflow.stock_restored).toBe(false);
    expect(afterOverflow.payment?.status).toBe("PENDING");
    expect(await prisma.paymentWebhookEvent.count({ where: { event_id: `evt-overflow-${fixture}` } })).toBe(0);

    // SHIPPED order FAILED -> 409 ORDER_ALREADY_SHIPPED, then SUCCESS -> 200 settles payment (TEST-F09-15)
    await prisma.product.update({ where: { id: prodA }, data: { stock: 20 } });
    const shippedOrder = await placeOrder([{ productId: prodA, quantity: 1 }]);
    const shippedPay = await request(app).post(`/api/orders/${shippedOrder.id}/pay`).set("Authorization", auth(owner)).send({ method: "CREDIT_CARD" });
    await request(app).patch(`/api/operator/orders/${shippedOrder.id}/status`).set("Authorization", auth(operator)).send({ status: "CONFIRMED" });
    await request(app).patch(`/api/operator/orders/${shippedOrder.id}/status`).set("Authorization", auth(operator)).send({ status: "SHIPPED" });

    const shipFail = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
      eventId: `evt-ship-fail-${fixture}`,
      orderId: shippedOrder.id,
      sessionId: shippedPay.body.data.sessionId,
      gatewayRef: "gw-ship-fail",
      amount: shippedOrder.total_amount,
      currency: "THB",
      status: "FAILED",
      timestamp: new Date().toISOString(),
    });
    expect(shipFail.status).toBe(409);
    expect(shipFail.body.error.code).toBe("ORDER_ALREADY_SHIPPED");

    const shipSuccess = await request(app).post("/api/webhooks/payment").set("X-Webhook-Secret", secret).send({
      eventId: `evt-ship-ok-${fixture}`,
      orderId: shippedOrder.id,
      sessionId: shippedPay.body.data.sessionId,
      gatewayRef: "gw-ship-ok",
      amount: shippedOrder.total_amount,
      currency: "THB",
      status: "SUCCESS",
      timestamp: new Date().toISOString(),
    });
    expect(shipSuccess.status).toBe(200);
    const settledShipped = await prisma.order.findUniqueOrThrow({ where: { id: shippedOrder.id }, include: { payment: true } });
    expect(settledShipped.status).toBe(OrderStatus.SHIPPED);
    expect(settledShipped.payment?.status).toBe("SUCCESS");
  });
});
