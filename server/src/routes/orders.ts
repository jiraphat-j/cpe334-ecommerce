import { randomUUID } from "node:crypto";
import { Router, Request, Response } from "express";
import { prisma } from "../prisma.js";
import { authenticateToken, requireRole } from "../middleware/auth.js";
import { OrderStatus, PaymentMethod, PaymentStatus, Prisma } from "@prisma/client";
import { processPaymentWebhook } from "../services/paymentSettlement.js";

export const ordersRouter = Router();

// Enforce authentication on all /api/orders routes
ordersRouter.use(authenticateToken);

class StockLimitError extends Error {}

const VALID_PAYMENT_METHODS: PaymentMethod[] = [PaymentMethod.PROMPTPAY, PaymentMethod.CREDIT_CARD];

// POST /api/orders/:id/cancel - Customer cancellation and stock restoration (F-07)
ordersRouter.post("/:id/cancel", requireRole("CUSTOMER"), async (req, res): Promise<void> => {
  const { id } = req.params;
  const customerId = req.user!.id;

  try {
    const existing = await prisma.order.findUnique({
      where: { id },
      select: { customer_id: true },
    });

    if (!existing) {
      res.status(404).json({ success: false, error: { code: "ORDER_NOT_FOUND", message: "Order not found." } });
      return;
    }
    if (existing.customer_id !== customerId) {
      res.status(403).json({
        success: false,
        error: { code: "FORBIDDEN", message: "You can only cancel your own orders." },
      });
      return;
    }

    const order = await prisma.$transaction(async (tx) => {
      // Serialize with competing F-09 payment webhook settlement on the same order row
      await tx.$queryRaw`SELECT id FROM "orders" WHERE id = ${id} FOR UPDATE`;

      const cancelled = await tx.order.update({
        where: { id, customer_id: customerId, status: OrderStatus.PENDING },
        data: {
          status: OrderStatus.CANCELLED,
          stock_restored: true,
          timeline: {
            create: {
              from_status: OrderStatus.PENDING,
              to_status: OrderStatus.CANCELLED,
              actor_id: customerId,
            },
          },
        },
        include: { items: true },
      });

      // Match checkout's product lock order. Archived products still hold inventory.
      const items = [...cancelled.items].sort((a, b) => a.product_id.localeCompare(b.product_id));
      for (const { product_id, quantity } of items) {
        const restored = await tx.product.updateMany({
          where: { id: product_id, stock: { lte: 2_147_483_647 - quantity } },
          data: { stock: { increment: quantity } },
        });
        if (restored.count !== 1) {
          throw new StockLimitError("Restoring this order would exceed the stock limit.");
        }
      }
      return cancelled;
    });

    res.json({ success: true, data: { order } });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      res.status(409).json({
        success: false,
        error: { code: "INVALID_TRANSITION", message: "Only pending orders can be cancelled." },
      });
      return;
    }
    if (error instanceof StockLimitError) {
      res.status(409).json({ success: false, error: { code: "STOCK_LIMIT", message: error.message } });
      return;
    }
    console.error("Customer cancellation failed:", error);
    res.status(500).json({ success: false, error: { code: "SERVER_ERROR", message: "Failed to cancel order." } });
  }
});

// POST /api/orders/:id/pay - Initiate or reuse payment checkout session (F-09, AC-F09-01)
ordersRouter.post("/:id/pay", requireRole("CUSTOMER"), async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const customerId = req.user!.id;
  const { method } = req.body ?? {};

  if (!method || !VALID_PAYMENT_METHODS.includes(method as PaymentMethod)) {
    res.status(400).json({
      success: false,
      error: {
        code: "INVALID_PAYMENT_METHOD",
        message: "Method must be one of: PROMPTPAY, CREDIT_CARD",
      },
    });
    return;
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const lockedOrders = await tx.$queryRaw<
        Array<{ id: string; customer_id: string; status: OrderStatus; total_amount: number }>
      >`SELECT id, customer_id, status, total_amount FROM "orders" WHERE id = ${id} FOR UPDATE`;
      const order = lockedOrders[0];

      if (!order) {
        return {
          status: 404,
          body: { success: false, error: { code: "ORDER_NOT_FOUND", message: "Order not found." } },
        };
      }
      if (order.customer_id !== customerId) {
        return {
          status: 403,
          body: {
            success: false,
            error: { code: "FORBIDDEN", message: "You can only pay for your own orders." },
          },
        };
      }
      if (order.status !== OrderStatus.PENDING) {
        return {
          status: 409,
          body: {
            success: false,
            error: {
              code: "INVALID_ORDER_STATUS",
              message: "Only pending orders can initiate payment.",
            },
          },
        };
      }

      const existingPayment = await tx.paymentTransaction.findUnique({
        where: { order_id: id },
      });

      if (existingPayment) {
        if (existingPayment.status === PaymentStatus.PENDING) {
          return {
            status: 200,
            body: {
              success: true,
              data: {
                sessionId: existingPayment.session_id,
                orderId: order.id,
                amount: existingPayment.amount,
                currency: existingPayment.currency,
                method: existingPayment.method,
                status: existingPayment.status,
              },
            },
          };
        }

        if (existingPayment.status === PaymentStatus.FAILED) {
          const replacementSessionId = `pay_sess_${randomUUID()}`;
          const updated = await tx.paymentTransaction.update({
            where: { id: existingPayment.id },
            data: {
              session_id: replacementSessionId,
              method: method as PaymentMethod,
              amount: order.total_amount,
              currency: "THB",
              status: PaymentStatus.PENDING,
              gateway_ref: null,
            },
          });
          return {
            status: 200,
            body: {
              success: true,
              data: {
                sessionId: updated.session_id,
                orderId: order.id,
                amount: updated.amount,
                currency: updated.currency,
                method: updated.method,
                status: updated.status,
              },
            },
          };
        }

        return {
          status: 409,
          body: {
            success: false,
            error: {
              code: "PAYMENT_ALREADY_SETTLED",
              message: "Payment for this order is already settled.",
            },
          },
        };
      }

      const sessionId = `pay_sess_${randomUUID()}`;
      try {
        const created = await tx.paymentTransaction.create({
          data: {
            order_id: order.id,
            session_id: sessionId,
            amount: order.total_amount,
            currency: "THB",
            method: method as PaymentMethod,
            status: PaymentStatus.PENDING,
          },
        });
        return {
          status: 200,
          body: {
            success: true,
            data: {
              sessionId: created.session_id,
              orderId: order.id,
              amount: created.amount,
              currency: created.currency,
              method: created.method,
              status: created.status,
            },
          },
        };
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
          const winner = await tx.paymentTransaction.findUniqueOrThrow({ where: { order_id: id } });
          return {
            status: 200,
            body: {
              success: true,
              data: {
                sessionId: winner.session_id,
                orderId: order.id,
                amount: winner.amount,
                currency: winner.currency,
                method: winner.method,
                status: winner.status,
              },
            },
          };
        }
        throw err;
      }
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    console.error("Payment initiation error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to initiate payment." },
    });
  }
});

// GET /api/orders/:id/payment - Read payment transaction status (F-09, AC-F09-02)
ordersRouter.get("/:id/payment", async (req: Request, res: Response): Promise<void> => {
  const { id } = req.params;
  const user = req.user;

  if (!user) {
    res.status(401).json({
      success: false,
      error: { code: "UNAUTHORIZED", message: "Authentication required." },
    });
    return;
  }

  try {
    const order = await prisma.order.findUnique({
      where: { id },
      include: { payment: true },
    });

    if (!order) {
      res.status(404).json({
        success: false,
        error: { code: "ORDER_NOT_FOUND", message: "Order not found." },
      });
      return;
    }

    if (user.role !== "OPERATOR" && order.customer_id !== user.id) {
      res.status(403).json({
        success: false,
        error: {
          code: "FORBIDDEN",
          message: "Access denied. You can only inspect payments belonging to your account.",
        },
      });
      return;
    }

    if (!order.payment) {
      res.status(200).json({
        success: true,
        data: { payment: null, status: "UNPAID" },
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: { payment: order.payment },
    });
  } catch (error) {
    console.error("Fetch payment status error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to fetch payment status." },
    });
  }
});

// POST /api/orders/:id/simulate-payment - Dev/test only server-signed simulation (NFR-04)
ordersRouter.post("/:id/simulate-payment", requireRole("CUSTOMER"), async (req: Request, res: Response): Promise<void> => {
  if (process.env.NODE_ENV === "production") {
    res.status(404).json({
      success: false,
      error: { code: "NOT_FOUND", message: "Endpoint not available in production." },
    });
    return;
  }

  const { id } = req.params;
  const customerId = req.user!.id;
  const { outcome } = req.body ?? {};

  if (outcome !== "SUCCESS" && outcome !== "FAILED") {
    res.status(400).json({
      success: false,
      error: { code: "INVALID_PAYMENT_STATUS", message: "Outcome must be one of: SUCCESS, FAILED" },
    });
    return;
  }

  try {
    const order = await prisma.order.findUnique({
      where: { id },
      include: { payment: true },
    });

    if (!order) {
      res.status(404).json({
        success: false,
        error: { code: "ORDER_NOT_FOUND", message: "Order not found." },
      });
      return;
    }

    if (order.customer_id !== customerId) {
      res.status(403).json({
        success: false,
        error: { code: "FORBIDDEN", message: "You can only simulate payment for your own orders." },
      });
      return;
    }

    if (!order.payment) {
      res.status(404).json({
        success: false,
        error: { code: "PAYMENT_SESSION_NOT_FOUND", message: "No payment session found for this order" },
      });
      return;
    }

    const webhookSecret = process.env.PAYMENT_WEBHOOK_SECRET;
    if (!webhookSecret) {
      res.status(500).json({
        success: false,
        error: { code: "SERVER_ERROR", message: "Payment webhook secret is not configured." },
      });
      return;
    }

    const result = await processPaymentWebhook(webhookSecret, {
      eventId: `sim_evt_${randomUUID()}`,
      orderId: order.id,
      sessionId: order.payment.session_id,
      gatewayRef: `sim_gw_${randomUUID().slice(0, 12)}`,
      amount: order.total_amount,
      currency: "THB",
      status: outcome,
      timestamp: new Date().toISOString(),
    });

    res.status(result.status).json(result.body);
  } catch (error) {
    console.error("Simulate payment error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to simulate payment." },
    });
  }
});

// POST /api/orders - Customer Order Placement (F-03, F-06, AC-F06-01 to AC-F06-05)
ordersRouter.post("/", async (req: Request, res: Response): Promise<void> => {
  try {
    const customerId = req.user?.id;
    if (!customerId) {
      res.status(401).json({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Authentication required." },
      });
      return;
    }

    // Role check: Only CUSTOMER role can place orders
    if (req.user?.role !== "CUSTOMER") {
      res.status(403).json({
        success: false,
        error: { code: "FORBIDDEN", message: "Only customers can place orders." },
      });
      return;
    }

    // Support both multi-item array payload ({ items: [...] }) and legacy single-item payload ({ productId, quantity })
    let rawItems: any[] = [];
    if (Array.isArray(req.body?.items)) {
      rawItems = req.body.items;
    } else if (req.body?.productId !== undefined) {
      rawItems = [{ productId: req.body.productId, quantity: req.body.quantity }];
    } else {
      res.status(400).json({
        success: false,
        error: { code: "INVALID_ORDER", message: "Cart items are required." },
      });
      return;
    }

    if (!rawItems.length) {
      res.status(400).json({
        success: false,
        error: { code: "INVALID_ORDER", message: "Cart cannot be empty." },
      });
      return;
    }

    // Aggregate quantities for duplicate product IDs and validate each line
    const itemMap = new Map<string, number>();
    for (const item of rawItems) {
      if (!item || typeof item !== "object") {
        res.status(400).json({
          success: false,
          error: { code: "INVALID_ORDER", message: "Invalid item payload." },
        });
        return;
      }

      const { productId, quantity } = item;
      if (!productId || typeof productId !== "string") {
        res.status(400).json({
          success: false,
          error: { code: "INVALID_PRODUCT", message: "Valid productId is required." },
        });
        return;
      }

      if (typeof quantity !== "number" || quantity <= 0 || !Number.isInteger(quantity) || quantity > 2_147_483_647) {
        res.status(400).json({
          success: false,
          error: { code: "INVALID_QUANTITY", message: "Quantity must be a positive integer." },
        });
        return;
      }

      const currentTotal = itemMap.get(productId) || 0;
      const combinedQty = currentTotal + quantity;
      // Guard against aggregated quantity exceeding PostgreSQL 32-bit integer range (Reviewer P2)
      if (combinedQty > 2_147_483_647 || !Number.isSafeInteger(combinedQty)) {
        res.status(400).json({
          success: false,
          error: { code: "INVALID_QUANTITY", message: "Total combined quantity per product exceeds supported integer limit." },
        });
        return;
      }

      itemMap.set(productId, combinedQty);
    }

    // Enforce per-product purchase limit of at most 5 units per order (BR-LIMIT-05 / CR-LAB7-01 / #51)
    for (const [, quantity] of itemMap.entries()) {
      if (quantity > 5) {
        res.status(400).json({
          success: false,
          error: {
            code: "ORDER_QUANTITY_LIMIT_EXCEEDED",
            message: "Cannot order more than 5 units of a single product per order.",
          },
        });
        return;
      }
    }

    // Sort items deterministically by productId to prevent deadlocks (40P01) during concurrent checkouts (Reviewer P1)
    const normalizedItems = Array.from(itemMap.entries())
      .map(([productId, quantity]) => ({
        productId,
        quantity,
      }))
      .sort((a, b) => a.productId.localeCompare(b.productId));

    // Execute atomic transaction for stock verification, deduction, and order creation
    const result = await prisma.$transaction(async (tx) => {
      let totalAmount = 0;
      const orderItemsData: { product_id: string; quantity: number; unit_price: number }[] = [];

      for (const { productId, quantity } of normalizedItems) {
        // Guarded write to atomically decrement stock only if active and sufficient stock exists
        const inventory = await tx.product.updateMany({
          where: { id: productId, archived_at: null, stock: { gte: quantity } },
          data: { stock: { decrement: quantity } },
        });

        const product = await tx.product.findUnique({
          where: { id: productId },
        });

        if (!product) {
          throw { status: 404, code: "PRODUCT_NOT_FOUND", message: "Product not found." };
        }

        if (inventory.count === 0 && product.archived_at) {
          throw { status: 409, code: "PRODUCT_ARCHIVED", message: `Product '${product.name}' is archived and no longer available.` };
        }

        if (inventory.count === 0) {
          throw {
            status: 400,
            code: "INSUFFICIENT_STOCK",
            message: `Insufficient stock for '${product.name}'. Requested ${quantity}, available ${product.stock}.`,
          };
        }

        totalAmount += product.price * quantity;
        orderItemsData.push({
          product_id: productId,
          quantity,
          unit_price: product.price,
        });
      }

      // Create Order record with PENDING status and associated OrderItems
      const order = await tx.order.create({
        data: {
          customer_id: customerId,
          status: OrderStatus.PENDING,
          total_amount: totalAmount,
          items: {
            create: orderItemsData,
          },
        },
        include: {
          items: {
            include: { product: true },
          },
        },
      });

      return order;
    });

    res.status(201).json({
      success: true,
      data: { order: result },
    });
  } catch (error: any) {
    if (error && error.status && error.code) {
      res.status(error.status).json({
        success: false,
        error: { code: error.code, message: error.message },
      });
      return;
    }

    console.error("Order creation transaction error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to process order." },
    });
  }
});

// GET /api/orders/my-orders - Authenticated Customer order history (AC-07, TEST-09)
ordersRouter.get("/my-orders", async (req: Request, res: Response): Promise<void> => {
  try {
    const customerId = req.user?.id;
    if (!customerId) {
      res.status(401).json({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Authentication required." },
      });
      return;
    }

    const orders = await prisma.order.findMany({
      where: { customer_id: customerId },
      include: {
        items: {
          include: { product: true },
        },
        payment: {
          select: {
            id: true,
            status: true,
            method: true,
            session_id: true,
            gateway_ref: true,
          },
        },
      },
      orderBy: { created_at: "desc" },
    });

    res.status(200).json({
      success: true,
      data: { orders },
    });
  } catch (error) {
    console.error("Fetch my orders error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to fetch order history." },
    });
  }
});

// GET /api/orders/:id - Retrieve order details with Owner Isolation (AC-07, TEST-08)
ordersRouter.get("/:id", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const user = req.user;

    if (!user) {
      res.status(401).json({
        success: false,
        error: { code: "UNAUTHORIZED", message: "Authentication required." },
      });
      return;
    }

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: { product: true },
        },
        timeline: {
          orderBy: [{ created_at: "asc" }, { id: "asc" }],
          select: { from_status: true, to_status: true, created_at: true },
        },
      },
    });

    if (!order) {
      res.status(404).json({
        success: false,
        error: { code: "ORDER_NOT_FOUND", message: "Order not found." },
      });
      return;
    }

    // Customer Isolation Check: A customer can only access their own order
    if (user.role !== "OPERATOR" && order.customer_id !== user.id) {
      res.status(403).json({
        success: false,
        error: {
          code: "FORBIDDEN",
          message: "Access denied. You can only inspect orders belonging to your account.",
        },
      });
      return;
    }

    res.status(200).json({
      success: true,
      data: { order },
    });
  } catch (error) {
    console.error("Fetch single order error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to fetch order." },
    });
  }
});
