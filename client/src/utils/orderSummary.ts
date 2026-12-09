export interface SummaryOrder {
  status: "PENDING" | "CONFIRMED" | "SHIPPED" | "CANCELLED";
  total_amount: number;
}

export interface OrderSummaryMetrics {
  totalOrders: number;
  pendingCount: number;
  confirmedCount: number;
  shippedCount: number;
  cancelledCount: number;
  fulfilledRevenue: number;
}

export function computeOrderSummary(_orders: SummaryOrder[]): OrderSummaryMetrics {
  return {
    totalOrders: 0,
    pendingCount: 0,
    confirmedCount: 0,
    shippedCount: 0,
    cancelledCount: 0,
    fulfilledRevenue: 0,
  };
}
