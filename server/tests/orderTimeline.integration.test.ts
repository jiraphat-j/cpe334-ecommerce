import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import request from "supertest";
import { OrderStatus, Role } from "@prisma/client";
import { app } from "../src/app.js";
import { generateToken } from "../src/middleware/auth.js";
import { prisma } from "../src/prisma.js";

describe("F-08 order timeline on PostgreSQL", () => {
  const fixture = randomUUID();
  const owner = { id: `f08-${fixture}-owner`, email: `${fixture}-owner@example.test`, role: Role.CUSTOMER };
  const other = { id: `f08-${fixture}-other`, email: `${fixture}-other@example.test`, role: Role.CUSTOMER };
  const operator = { id: `f08-${fixture}-op`, email: `${fixture}-op@example.test`, role: Role.OPERATOR };
  const users = [owner, other, operator];
  const productId = `f08-${fixture}-prod`;
  const auth = (user: typeof users[number]) => `Bearer ${generateToken(user)}`;

  beforeAll(async () => {
    await prisma.user.createMany({ data: users.map((user) => ({ ...user, password_hash: "test-fixture" })) });
    await prisma.product.create({
      data: { id: productId, name: "F-08 Test Product", price: 150, stock: 20 },
    });
  });

  afterAll(async () => {
    try {
      await prisma.user.deleteMany({
        where: { id: { in: [...users.map(({ id }) => id), `f08-${fixture}-temp-op`] } },
      });
      await prisma.product.deleteMany({ where: { id: productId } });
    } finally {
      await prisma.$disconnect();
    }
  });

  const createOrder = (status: OrderStatus = OrderStatus.PENDING) =>
    prisma.order.create({ data: { customer_id: owner.id, total_amount: 100, status } });

  const patchStatus = (id: string, status: OrderStatus, actor = operator) =>
    request(app).patch(`/api/operator/orders/${id}/status`)
      .set("Authorization", auth(actor)).send({ status });

  const confirm = (id: string, actor = operator) =>
    patchStatus(id, OrderStatus.CONFIRMED, actor);

  const details = (id: string, user = owner) =>
    request(app).get(`/api/orders/${id}`).set("Authorization", auth(user));

  const audit = (id: string, user = operator) =>
    request(app).get(`/api/operator/orders/${id}/audit`).set("Authorization", auth(user));

  it("TEST-F08-01/03: persists a confirmation event, exposes its time and states to the owner, and keeps actor data private", async () => {
    const order = await createOrder();
    expect((await confirm(order.id)).status).toBe(200);

    const response = await details(order.id);
    expect(response.status).toBe(200);
    const saved = response.body.data.order;
    expect(saved.status).toBe("CONFIRMED");
    expect(saved.timeline).toEqual([
      { from_status: "PENDING", to_status: "CONFIRMED", created_at: expect.any(String) },
    ]);
    const events = await prisma.$queryRaw<{ actor_id: string; created_at: Date }[]>`
      SELECT actor_id, created_at FROM order_status_events WHERE order_id = ${order.id}
    `;
    expect(events).toEqual([{ actor_id: operator.id, created_at: expect.any(Date) }]);
    expect(saved.timeline[0].created_at).toBe(events[0].created_at.toISOString());
  });

  it("TEST-F08-02: concurrent confirmations and repeated confirmation create only one event", async () => {
    const order = await createOrder();
    const results = await Promise.all([confirm(order.id), confirm(order.id)]);
    expect(results.map(({ status }) => status)).toContain(200);
    expect(results.every(({ status }) => status === 200 || status === 409)).toBe(true);
    expect((await confirm(order.id)).status).toBe(200);
    expect((await details(order.id)).body.data.order.timeline).toHaveLength(1);
  });

  it("TEST-F08-02: rejecting confirmation of a cancelled order leaves its timeline empty", async () => {
    const order = await createOrder(OrderStatus.CANCELLED);
    expect((await confirm(order.id)).status).toBe(400);
    expect((await details(order.id)).body.data.order).toMatchObject({ status: "CANCELLED", timeline: [] });
  });

  it("TEST-F08-02: an actor FK failure rolls back the status update as well as the event", async () => {
    const order = await createOrder();
    const removedOperator = { ...operator, id: `removed-${fixture}` };
    expect((await confirm(order.id, removedOperator)).status).toBe(500);
    expect((await details(order.id)).body.data.order).toMatchObject({ status: "PENDING", timeline: [] });
  });

  it("TEST-F08-03: another Customer and an unauthenticated visitor cannot read the event", async () => {
    const order = await createOrder();
    expect((await confirm(order.id)).status).toBe(200);
    expect((await details(order.id)).body.data.order.timeline).toHaveLength(1);
    const forbidden = await details(order.id, other);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body.data).toBeUndefined();
    expect((await request(app).get(`/api/orders/${order.id}`)).status).toBe(401);
  });

  it("TEST-F08-04: a legacy confirmed order without recorded history still opens", async () => {
    const order = await createOrder(OrderStatus.CONFIRMED);
    const response = await details(order.id);
    expect(response.status).toBe(200);
    expect(response.body.data.order).toMatchObject({ id: order.id, status: "CONFIRMED", timeline: [] });
  });

  it("TEST-F08-05: Operator CONFIRMED -> SHIPPED, PENDING -> CANCELLED, and CONFIRMED -> CANCELLED each log one event", async () => {
    const shippedOrder = await createOrder();
    expect((await patchStatus(shippedOrder.id, OrderStatus.CONFIRMED)).status).toBe(200);
    expect((await patchStatus(shippedOrder.id, OrderStatus.SHIPPED)).status).toBe(200);
    expect((await details(shippedOrder.id)).body.data.order.timeline).toEqual([
      { from_status: "PENDING", to_status: "CONFIRMED", created_at: expect.any(String) },
      { from_status: "CONFIRMED", to_status: "SHIPPED", created_at: expect.any(String) },
    ]);

    const pendingCancelOrder = await createOrder();
    expect((await patchStatus(pendingCancelOrder.id, OrderStatus.CANCELLED)).status).toBe(200);
    expect((await details(pendingCancelOrder.id)).body.data.order.timeline).toEqual([
      { from_status: "PENDING", to_status: "CANCELLED", created_at: expect.any(String) },
    ]);

    const confirmedCancelOrder = await createOrder();
    expect((await patchStatus(confirmedCancelOrder.id, OrderStatus.CONFIRMED)).status).toBe(200);
    expect((await patchStatus(confirmedCancelOrder.id, OrderStatus.CANCELLED)).status).toBe(200);
    expect((await details(confirmedCancelOrder.id)).body.data.order.timeline).toEqual([
      { from_status: "PENDING", to_status: "CONFIRMED", created_at: expect.any(String) },
      { from_status: "CONFIRMED", to_status: "CANCELLED", created_at: expect.any(String) },
    ]);
  });

  it("TEST-F08-05: Customer cancellation logs PENDING -> CANCELLED with actor_id and rolls back on STOCK_LIMIT", async () => {
    await prisma.product.update({ where: { id: productId }, data: { stock: 20 } });
    const placed = await request(app).post("/api/orders").set("Authorization", auth(owner))
      .send({ productId, quantity: 2 });
    expect(placed.status).toBe(201);
    const orderId = placed.body.data.order.id;

    const cancelled = await request(app).post(`/api/orders/${orderId}/cancel`).set("Authorization", auth(owner));
    expect(cancelled.status).toBe(200);

    const detailRes = await details(orderId);
    expect(detailRes.body.data.order.timeline).toEqual([
      { from_status: "PENDING", to_status: "CANCELLED", created_at: expect.any(String) },
    ]);
    expect(detailRes.body.data.order.timeline[0].actor_id).toBeUndefined();

    const auditRes = await audit(orderId);
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.data.audit).toEqual([
      expect.objectContaining({
        from_status: "PENDING",
        to_status: "CANCELLED",
        actor_id: owner.id,
        actor: { id: owner.id, email: owner.email, role: "CUSTOMER" },
      }),
    ]);

    const rollbackOrderRes = await request(app).post("/api/orders").set("Authorization", auth(owner))
      .send({ productId, quantity: 2 });
    expect(rollbackOrderRes.status).toBe(201);
    const rollbackOrderId = rollbackOrderRes.body.data.order.id;
    await prisma.product.update({ where: { id: productId }, data: { stock: 2_147_483_647 } });

    const overflowCancel = await request(app).post(`/api/orders/${rollbackOrderId}/cancel`).set("Authorization", auth(owner));
    expect(overflowCancel.status).toBe(409);
    expect(overflowCancel.body.error.code).toBe("STOCK_LIMIT");
    expect((await details(rollbackOrderId)).body.data.order).toMatchObject({ status: "PENDING", timeline: [] });
  });

  it("TEST-F08-05: backward/invalid transitions reject with 400 and no-ops create zero new events", async () => {
    const confirmedOrder = await createOrder();
    expect((await patchStatus(confirmedOrder.id, OrderStatus.CONFIRMED)).status).toBe(200);
    const backToPending = await patchStatus(confirmedOrder.id, OrderStatus.PENDING);
    expect(backToPending.status).toBe(400);
    expect(backToPending.body.error.code).toBe("INVALID_TRANSITION");
    expect((await details(confirmedOrder.id)).body.data.order.timeline).toHaveLength(1);

    const shippedOrder = await createOrder();
    expect((await patchStatus(shippedOrder.id, OrderStatus.CONFIRMED)).status).toBe(200);
    expect((await patchStatus(shippedOrder.id, OrderStatus.SHIPPED)).status).toBe(200);

    for (const invalidTarget of [OrderStatus.CONFIRMED, OrderStatus.PENDING, OrderStatus.CANCELLED]) {
      const res = await patchStatus(shippedOrder.id, invalidTarget);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("INVALID_TRANSITION");
    }

    const noopRes = await patchStatus(shippedOrder.id, OrderStatus.SHIPPED);
    expect(noopRes.status).toBe(200);
    expect((await details(shippedOrder.id)).body.data.order.timeline).toHaveLength(2);
  });

  it("TEST-F08-06: Operator audit returns oldest-first events with actor identity, handles deleted actors, and enforces RBAC", async () => {
    const tempOperator = {
      id: `f08-${fixture}-temp-op`,
      email: `${fixture}-temp-op@example.test`,
      role: Role.OPERATOR,
    };
    await prisma.user.create({ data: { ...tempOperator, password_hash: "test-fixture" } });

    const order = await createOrder();
    expect((await patchStatus(order.id, OrderStatus.CONFIRMED, tempOperator)).status).toBe(200);
    expect((await patchStatus(order.id, OrderStatus.SHIPPED, operator)).status).toBe(200);
    await prisma.user.delete({ where: { id: tempOperator.id } });

    const opAudit = await audit(order.id, operator);
    expect(opAudit.status).toBe(200);
    expect(opAudit.body.success).toBe(true);
    expect(opAudit.body.data.orderId).toBe(order.id);
    expect(opAudit.body.data.audit).toEqual([
      {
        id: expect.any(String),
        from_status: "PENDING",
        to_status: "CONFIRMED",
        created_at: expect.any(String),
        actor_id: null,
        actor: null,
      },
      {
        id: expect.any(String),
        from_status: "CONFIRMED",
        to_status: "SHIPPED",
        created_at: expect.any(String),
        actor_id: operator.id,
        actor: { id: operator.id, email: operator.email, role: "OPERATOR" },
      },
    ]);

    const ownerDetail = await details(order.id, owner);
    expect(ownerDetail.status).toBe(200);
    expect(ownerDetail.body.data.order.timeline[0].actor_id).toBeUndefined();
    expect(ownerDetail.body.data.order.timeline[0].actor).toBeUndefined();

    const ownerAudit = await audit(order.id, owner);
    expect(ownerAudit.status).toBe(403);
    expect(ownerAudit.body.error.code).toBe("FORBIDDEN");

    const otherAudit = await audit(order.id, other);
    expect(otherAudit.status).toBe(403);
    expect(otherAudit.body.error.code).toBe("FORBIDDEN");

    const anonAudit = await request(app).get(`/api/operator/orders/${order.id}/audit`);
    expect(anonAudit.status).toBe(401);
    expect(anonAudit.body.error.code).toBe("UNAUTHORIZED");

    const missingAudit = await audit(`missing-${fixture}`, operator);
    expect(missingAudit.status).toBe(404);
    expect(missingAudit.body.error.code).toBe("ORDER_NOT_FOUND");
  });
});
