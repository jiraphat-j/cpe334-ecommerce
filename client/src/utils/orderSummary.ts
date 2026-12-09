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

export function computeOrderSummary(orders: SummaryOrder[]): OrderSummaryMetrics {
  let pendingCount = 0;
  let confirmedCount = 0;
  let shippedCount = 0;
  let cancelledCount = 0;
  let fulfilledRevenue = 0;

  for (const order of orders) {
    switch (order.status) {
      case "PENDING":
        pendingCount += 1;
        break;
      case "CONFIRMED":
        confirmedCount += 1;
        fulfilledRevenue += order.total_amount;
        break;
      case "SHIPPED":
        shippedCount += 1;
        fulfilledRevenue += order.total_amount;
        break;
      case "CANCELLED":
        cancelledCount += 1;
        break;
    }
  }

  return {
    totalOrders: orders.length,
    pendingCount,
    confirmedCount,
    shippedCount,
    cancelledCount,
    fulfilledRevenue,
  };
}
