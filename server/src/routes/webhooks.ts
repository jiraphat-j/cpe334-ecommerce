import { Router, Request, Response } from "express";
import { processPaymentWebhook } from "../services/paymentSettlement.js";

export const webhooksRouter = Router();

// POST /api/webhooks/payment (Public gateway callback authenticated via X-Webhook-Secret)
webhooksRouter.post("/payment", async (req: Request, res: Response): Promise<void> => {
  const result = await processPaymentWebhook(req.header("x-webhook-secret"), req.body);
  res.status(result.status).json(result.body);
});
