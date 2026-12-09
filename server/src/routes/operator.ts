import { Router, Request, Response } from "express";
import { prisma } from "../prisma.js";
import { authenticateToken, requireRole } from "../middleware/auth.js";
import { OrderStatus, Prisma } from "@prisma/client";
import { operatorProductsRouter } from "./operatorProducts.js";

export const operatorRouter = Router();

// Enforce both authentication and OPERATOR role on all /api/operator routes
operatorRouter.use(authenticateToken);
operatorRouter.use(requireRole("OPERATOR"));
operatorRouter.use("/products", operatorProductsRouter);

// GET /api/operator/orders (AC-08, TEST-10, TEST-13)
operatorRouter.get("/orders", async (_req: Request, res: Response): Promise<void> => {
  try {
    const orders = await prisma.order.findMany({
      include: {
        customer: {
          select: { id: true, email: true, role: true },
        },
        items: {
          include: { product: true },
        },
      },
      orderBy: { created_at: "desc" },
    });

    res.status(200).json({
      success: true,
      data: { orders },
    });
  } catch (error) {
    console.error("Operator orders fetch error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to fetch orders." },
    });
  }
});

const ALLOWED_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  [OrderStatus.PENDING]: [OrderStatus.CONFIRMED, OrderStatus.CANCELLED],
  [OrderStatus.CONFIRMED]: [OrderStatus.SHIPPED, OrderStatus.CANCELLED],
  [OrderStatus.SHIPPED]: [],
  [OrderStatus.CANCELLED]: [],
};

// GET /api/operator/orders/:id/audit (AC-F08-06, TEST-F08-06)
operatorRouter.get("/orders/:id/audit", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const order = await prisma.order.findUnique({
      where: { id },
      select: {
        id: true,
        timeline: {
          orderBy: [{ created_at: "asc" }, { id: "asc" }],
          select: {
            id: true,
            from_status: true,
            to_status: true,
            created_at: true,
            actor_id: true,
            actor: {
              select: { id: true, email: true, role: true },
            },
          },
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

    res.status(200).json({
      success: true,
      data: { orderId: order.id, audit: order.timeline },
    });
  } catch (error) {
    console.error("Operator order audit fetch error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to fetch order audit history." },
    });
  }
});

// PATCH /api/operator/orders/:id/status (AC-09, AC-10, AC-F08-05, TEST-11, TEST-12, TEST-F08-05)
operatorRouter.patch("/orders/:id/status", async (req: Request, res: Response): Promise<void> => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const validStatuses: OrderStatus[] = [
      OrderStatus.PENDING,
      OrderStatus.CONFIRMED,
      OrderStatus.SHIPPED,
      OrderStatus.CANCELLED,
    ];

    if (!status || !validStatuses.includes(status as OrderStatus)) {
      res.status(400).json({
        success: false,
        error: { code: "INVALID_STATUS", message: `Status must be one of: ${validStatuses.join(", ")}` },
      });
      return;
    }

    const order = await prisma.order.findUnique({ where: { id } });
    if (!order) {
      res.status(404).json({
        success: false,
        error: { code: "ORDER_NOT_FOUND", message: "Order not found." },
      });
      return;
    }

    const targetStatus = status as OrderStatus;

    // Business Rule 05: An order in CANCELLED status cannot transition to CONFIRMED or SHIPPED
    if (order.status === OrderStatus.CANCELLED) {
      res.status(400).json({
        success: false,
        error: {
          code: "INVALID_TRANSITION",
          message: "Cancelled orders cannot be modified or reactivated.",
        },
      });
      return;
    }

    // No-op transition returns 200 without duplicating status history
    if (targetStatus === order.status) {
      res.status(200).json({
        success: true,
        data: { order },
      });
      return;
    }

    // Business Rule 05: Enforce forward-only transitions
    if (!ALLOWED_TRANSITIONS[order.status].includes(targetStatus)) {
      res.status(400).json({
        success: false,
        error: {
          code: "INVALID_TRANSITION",
          message: `Cannot transition order from ${order.status} to ${targetStatus}.`,
        },
      });
      return;
    }

    const updatedOrder = await prisma.order.update({
      where: { id, status: order.status },
      data: {
        status: targetStatus,
        timeline: {
          create: {
            from_status: order.status,
            to_status: targetStatus,
            actor_id: req.user!.id,
          },
        },
      },
    });

    res.status(200).json({
      success: true,
      data: { order: updatedOrder },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      res.status(409).json({
        success: false,
        error: { code: "INVALID_TRANSITION", message: "Order status has changed. Refresh and try again." },
      });
      return;
    }
    console.error("Update status error:", error);
    res.status(500).json({
      success: false,
      error: { code: "SERVER_ERROR", message: "Failed to update order status." },
    });
  }
});
