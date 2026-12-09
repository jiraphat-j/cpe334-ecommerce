import { timingSafeEqual } from "node:crypto";
import { OrderStatus, PaymentStatus, Prisma } from "@prisma/client";
import { prisma } from "../prisma.js";

export type WebhookResult = {
  status: number;
  body: Record<string, unknown>;
};

type LockedOrder = {
  id: string;
  status: OrderStatus;
  total_amount: number;
  stock_restored: boolean;
};

type PaymentRecord = {
  id: string;
  order_id: string;
  session_id: string;
  status: PaymentStatus;
};

export function verifyWebhookSecret(providedSecret: string | undefined): boolean {
  const expectedSecret = process.env.PAYMENT_WEBHOOK_SECRET;
  if (!expectedSecret || !providedSecret) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  const providedBuf = Buffer.from(providedSecret, "utf8");
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

async function restoreOrderStockItems(tx: Prisma.TransactionClient, orderId: string): Promise<void> {
  const items = await tx.orderItem.findMany({
    where: { order_id: orderId },
    orderBy: { product_id: "asc" },
  });

  for (const { product_id, quantity } of items) {
    const restored = await tx.product.updateMany({
      where: { id: product_id, stock: { lte: 2_147_483_647 - quantity } },
      data: { stock: { increment: quantity } },
    });
    if (restored.count !== 1) {
      throw new Error("Restoring this order would exceed the stock limit.");
    }
  }
}

async function applySettlementMatrix(
  tx: Prisma.TransactionClient,
  order: LockedOrder,
  payment: PaymentRecord,
  callbackStatus: "SUCCESS" | "FAILED",
  gatewayRef: string | null
): Promise<WebhookResult> {
  if (order.status === OrderStatus.PENDING && payment.status === PaymentStatus.PENDING) {
    if (callbackStatus === "SUCCESS") {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.SUCCESS, gateway_ref: gatewayRef },
      });
      await tx.order.update({
        where: { id: order.id },
        data: {
          status: OrderStatus.CONFIRMED,
          timeline: {
            create: {
              from_status: OrderStatus.PENDING,
              to_status: OrderStatus.CONFIRMED,
              actor_id: null,
            },
          },
        },
      });
      return {
        status: 200,
        body: {
          success: true,
          message: "Payment settled and order confirmed.",
          data: { orderId: order.id, status: OrderStatus.CONFIRMED },
        },
      };
    }

    await tx.paymentTransaction.update({
      where: { id: payment.id },
      data: { status: PaymentStatus.FAILED, gateway_ref: gatewayRef },
    });
    await tx.order.update({
      where: { id: order.id },
      data: {
        status: OrderStatus.CANCELLED,
        stock_restored: true,
        timeline: {
          create: {
            from_status: OrderStatus.PENDING,
            to_status: OrderStatus.CANCELLED,
            actor_id: null,
          },
        },
      },
    });
    await restoreOrderStockItems(tx, order.id);
    return {
      status: 200,
      body: {
        success: true,
        message: "Payment failed; order cancelled and stock restored.",
        data: { orderId: order.id, status: OrderStatus.CANCELLED },
      },
    };
  }

  if (order.status === OrderStatus.CONFIRMED) {
    if (payment.status === PaymentStatus.PENDING && callbackStatus === "SUCCESS") {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.SUCCESS, gateway_ref: gatewayRef },
      });
      return {
        status: 200,
        body: {
          success: true,
          message: "Payment settled for confirmed order.",
          data: { orderId: order.id, status: OrderStatus.CONFIRMED },
        },
      };
    }

    if (payment.status === PaymentStatus.PENDING && callbackStatus === "FAILED") {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.FAILED, gateway_ref: gatewayRef },
      });
      return {
        status: 409,
        body: {
          success: false,
          error: {
            code: "ORDER_ALREADY_CONFIRMED",
            message: "Order was already confirmed by an operator.",
          },
          data: { orderId: order.id, status: OrderStatus.CONFIRMED },
        },
      };
    }

    if (payment.status === PaymentStatus.SUCCESS && callbackStatus === "SUCCESS") {
      return {
        status: 200,
        body: {
          success: true,
          message: "Payment already settled.",
          data: { orderId: order.id, status: OrderStatus.CONFIRMED },
        },
      };
    }
  }

  if (order.status === OrderStatus.SHIPPED) {
    if (
      (payment.status === PaymentStatus.PENDING || payment.status === PaymentStatus.FAILED) &&
      callbackStatus === "SUCCESS"
    ) {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.SUCCESS, gateway_ref: gatewayRef },
      });
      return {
        status: 200,
        body: {
          success: true,
          message: "Payment settled for shipped order.",
          data: { orderId: order.id, status: OrderStatus.SHIPPED },
        },
      };
    }

    if (payment.status === PaymentStatus.PENDING && callbackStatus === "FAILED") {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.FAILED, gateway_ref: gatewayRef },
      });
      return {
        status: 409,
        body: {
          success: false,
          error: {
            code: "ORDER_ALREADY_SHIPPED",
            message: "Order has already shipped.",
          },
          data: { orderId: order.id, status: OrderStatus.SHIPPED },
        },
      };
    }

    if (payment.status === PaymentStatus.SUCCESS && callbackStatus === "SUCCESS") {
      return {
        status: 200,
        body: {
          success: true,
          message: "Payment already settled.",
          data: { orderId: order.id, status: OrderStatus.SHIPPED },
        },
      };
    }
  }

  if (order.status === OrderStatus.CANCELLED) {
    if (payment.status === PaymentStatus.PENDING && callbackStatus === "SUCCESS") {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.REFUND_REQUIRED, gateway_ref: gatewayRef },
      });
      if (!order.stock_restored) {
        await restoreOrderStockItems(tx, order.id);
        await tx.order.update({ where: { id: order.id }, data: { stock_restored: true } });
      }
      return {
        status: 409,
        body: {
          success: false,
          error: {
            code: "ORDER_ALREADY_CANCELLED",
            message: "Order was already cancelled; payment flagged for refund.",
          },
          data: { orderId: order.id, status: OrderStatus.CANCELLED },
        },
      };
    }

    if (payment.status === PaymentStatus.PENDING && callbackStatus === "FAILED") {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.FAILED, gateway_ref: gatewayRef },
      });
      if (!order.stock_restored) {
        await restoreOrderStockItems(tx, order.id);
        await tx.order.update({ where: { id: order.id }, data: { stock_restored: true } });
      }
      return {
        status: 200,
        body: {
          success: true,
          message: "Payment failure recorded on cancelled order.",
          data: { orderId: order.id, status: OrderStatus.CANCELLED },
        },
      };
    }

    if (payment.status === PaymentStatus.REFUND_REQUIRED && callbackStatus === "FAILED") {
      return {
        status: 200,
        body: {
          success: true,
          message: "Refund status preserved for cancelled order.",
          data: { orderId: order.id, status: OrderStatus.CANCELLED },
        },
      };
    }

    if (payment.status === PaymentStatus.FAILED && callbackStatus === "SUCCESS") {
      await tx.paymentTransaction.update({
        where: { id: payment.id },
        data: { status: PaymentStatus.REFUND_REQUIRED, gateway_ref: gatewayRef },
      });
      return {
        status: 409,
        body: {
          success: false,
          error: {
            code: "ORDER_ALREADY_CANCELLED",
            message: "Order was already cancelled; payment flagged for refund.",
          },
          data: { orderId: order.id, status: OrderStatus.CANCELLED },
        },
      };
    }
  }

  return {
    status: 409,
    body: {
      success: false,
      error: {
        code: "PAYMENT_ALREADY_SETTLED",
        message: "Payment is already in a settled terminal state.",
      },
    },
  };
}

export async function processPaymentWebhook(
  providedSecret: string | undefined,
  payload: unknown
): Promise<WebhookResult> {
  if (!verifyWebhookSecret(providedSecret)) {
    return {
      status: 401,
      body: {
        success: false,
        error: { code: "INVALID_SIGNATURE", message: "Invalid webhook signature." },
      },
    };
  }

  const raw = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  const { eventId, orderId, sessionId, gatewayRef, amount, currency, status } = raw;

  if (status !== "SUCCESS" && status !== "FAILED") {
    return {
      status: 400,
      body: {
        success: false,
        error: {
          code: "INVALID_PAYMENT_STATUS",
          message: "Status must be one of: SUCCESS, FAILED",
        },
      },
    };
  }

  if (
    typeof eventId !== "string" ||
    !eventId.trim() ||
    typeof orderId !== "string" ||
    !orderId.trim() ||
    typeof sessionId !== "string" ||
    !sessionId.trim()
  ) {
    return {
      status: 400,
      body: {
        success: false,
        error: {
          code: "INVALID_PAYLOAD",
          message: "eventId, orderId, and sessionId are required.",
        },
      },
    };
  }

  try {
    const existingEvent = await prisma.paymentWebhookEvent.findUnique({
      where: { event_id: eventId },
    });
    if (existingEvent) {
      return {
        status: 200,
        body: { success: true, message: "Event already processed", duplicate: true },
      };
    }

    const safeGatewayRef = typeof gatewayRef === "string" && gatewayRef.trim() ? gatewayRef : null;

    return await prisma.$transaction(async (tx) => {
      const lockedOrders = await tx.$queryRaw<LockedOrder[]>`
        SELECT id, status, total_amount, stock_restored FROM "orders" WHERE id = ${orderId} FOR UPDATE
      `;
      const order = lockedOrders[0];
      if (!order) {
        return {
          status: 404,
          body: {
            success: false,
            error: { code: "ORDER_NOT_FOUND", message: "Order not found." },
          },
        };
      }

      const duplicateInTx = await tx.paymentWebhookEvent.findUnique({
        where: { event_id: eventId },
      });
      if (duplicateInTx) {
        return {
          status: 200,
          body: { success: true, message: "Event already processed", duplicate: true },
        };
      }

      if (
        currency !== "THB" ||
        typeof amount !== "number" ||
        !Number.isFinite(amount) ||
        Math.round(amount * 100) !== Math.round(order.total_amount * 100)
      ) {
        return {
          status: 422,
          body: {
            success: false,
            error: {
              code: "AMOUNT_MISMATCH",
              message: "Payment amount or currency does not match order total.",
            },
          },
        };
      }

      const payment = await tx.paymentTransaction.findUnique({
        where: { order_id: orderId },
      });
      if (!payment) {
        return {
          status: 404,
          body: {
            success: false,
            error: {
              code: "PAYMENT_SESSION_NOT_FOUND",
              message: "No payment session found for this order",
            },
          },
        };
      }

      if (payment.session_id !== sessionId) {
        return {
          status: 409,
          body: {
            success: false,
            error: {
              code: "PAYMENT_SESSION_MISMATCH",
              message: "Payment session correlation ID mismatch",
            },
          },
        };
      }

      await tx.paymentWebhookEvent.create({
        data: {
          event_id: eventId,
          order_id: orderId,
          session_id: sessionId,
          status,
          gateway_ref: safeGatewayRef,
        },
      });

      return applySettlementMatrix(tx, order, payment, status, safeGatewayRef);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return {
        status: 200,
        body: { success: true, message: "Event already processed", duplicate: true },
      };
    }
    console.error("Payment webhook processing failed:", error);
    return {
      status: 500,
      body: {
        success: false,
        error: { code: "SERVER_ERROR", message: "Failed to process payment callback." },
      },
    };
  }
}
