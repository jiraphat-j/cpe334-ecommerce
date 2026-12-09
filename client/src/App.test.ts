import { describe, it, expect } from "vitest";
import appSource from "./App.tsx?raw";
import indexCss from "./index.css?raw";
import operatorProductsSource from "./OperatorProducts.tsx?raw";
import orderTimelineSource from "./OrderTimeline.tsx?raw";
import operatorOrderAuditSource from "./OperatorOrderAudit.tsx?raw";
import paymentModalSource from "./PaymentModal.tsx?raw";
import indexHtml from "../index.html?raw";
import { parseAndValidateQuantity } from "./utils/orderValidation";
import { computeOrderSummary } from "./utils/orderSummary";
import {
  getInitialAuthState,
  shouldAutoLoginPrivilegedOnLoad,
  resetSessionOnLogout,
  clearOrdersOnAccountSwitch,
  type UserSessionState,
} from "./utils/authSession";

describe("UAT Defect Issue #26: Order Quantity Boundary Validation (Issue A02)", () => {
  it("TEST-A02-01: should reject quantity 0 with an error instead of silently auto-converting to 1", () => {
    const result = parseAndValidateQuantity("0");
    expect(result.valid).toBe(false);
    expect(result.error).toBe("Quantity must be at least 1.");
    expect(result.quantity).not.toBe(1);
  });

  it("TEST-A02-02: should reject negative quantity -1 with an error instead of converting or placing order", () => {
    const result = parseAndValidateQuantity("-1");
    expect(result.valid).toBe(false);
    expect(result.error).toBe("Quantity must be at least 1.");
  });

  it("TEST-A02-03: should accept valid positive integer quantity like 2", () => {
    const result = parseAndValidateQuantity("2");
    expect(result.valid).toBe(true);
    expect(result.quantity).toBe(2);
  });
});

describe("UAT Defect Issue #27: Security Vulnerability & State Reset (Issue A03)", () => {
  it("TEST-A03-01: should initialize in guest state and reject automatic privileged operator elevation on load", () => {
    expect(shouldAutoLoginPrivilegedOnLoad()).toBe(false);
    const initial = getInitialAuthState();
    expect(initial.currentUser).toBeNull();
    expect(initial.token).toBe("");
    expect(initial.activeTab).toBe("catalog");
  });

  it("TEST-A03-02: should completely clear myOrders, operatorOrders, and token on logout", () => {
    const activeSession: UserSessionState = {
      currentUser: { id: "cust-1", email: "alice@customer.com", role: "CUSTOMER" },
      token: "valid-token-123",
      activeTab: "my-orders",
      myOrders: [{ id: "order-1", total: 100 }],
      operatorOrders: [{ id: "order-2", total: 200 }],
    };

    const loggedOut = resetSessionOnLogout(activeSession);
    expect(loggedOut.currentUser).toBeNull();
    expect(loggedOut.token).toBe("");
    expect(loggedOut.myOrders).toEqual([]);
    expect(loggedOut.operatorOrders).toEqual([]);
    expect(loggedOut.activeTab).toBe("catalog");
  });

  it("TEST-A03-03: should clear previous user orders when switching accounts to prevent state leakage", () => {
    const aliceSession = {
      currentUser: { id: "cust-1", email: "alice@customer.com", role: "CUSTOMER" as const },
      token: "alice-token",
      activeTab: "my-orders" as const,
      myOrders: [{ id: "alice-order-1", total: 50 }],
      operatorOrders: [],
    };

    const switchedSession = clearOrdersOnAccountSwitch(aliceSession);
    expect(switchedSession.myOrders).toEqual([]);
    expect(switchedSession.myOrders.length).toBe(0);
  });

  it("TEST-A03-04: should not contain hardcoded passwords or credentials in client App.tsx", () => {
    expect(appSource.includes("OperatorPass123!")).toBe(false);
    expect(appSource.includes("CustomerPass123!")).toBe(false);
  });

  it("TEST-A03-05: should not contain demo quick-login switcher or loginAs function in App.tsx", () => {
    expect(appSource.includes("loginAs")).toBe(false);
    expect(appSource.includes("Login Operator")).toBe(false);
    expect(appSource.includes("Login Alice")).toBe(false);
  });
});

describe("Issue #56: Final Delivery UI Polish & CSS Regressions", () => {
  it("TEST-UI56-01: should define missing CSS classes .btn-danger, .btn-success, and .badge-operator in index.css", () => {
    expect(indexCss).toContain(".btn-danger");
    expect(indexCss).toContain(".btn-success");
    expect(indexCss).toContain(".badge-operator");
  });

  it("TEST-UI56-02: should brand as TokTickIT and remove outdated Lab 5 and debug strings", () => {
    expect(appSource).toContain("TokTickIT");
    expect(indexHtml).toContain("TokTickIT");
    const outdatedTerms = ["Lab 5", "Cloud Run Live", "CPE 334", "Episode 7", "Check C-06"];
    for (const term of outdatedTerms) {
      expect(appSource).not.toContain(term);
      expect(indexHtml).not.toContain(term);
    }
  });

  it("TEST-UI56-03: should remove prohibited Unicode emojis from UI sources and HTML", () => {
    const prohibitedEmojis = ["🛒", "🚀", "🔑", "🎉", "❌", "✅", "⚠️"];
    const sources = [appSource, operatorProductsSource, orderTimelineSource, indexHtml];
    for (const src of sources) {
      for (const emoji of prohibitedEmojis) {
        expect(src).not.toContain(emoji);
      }
    }
  });

  it("TEST-UI56-04: should improve UX controls, dismissible alerts, and role-aware catalog actions", () => {
    expect(appSource).not.toContain("window.confirm");
    expect(appSource).not.toContain("Product Catalog & Buy");
    expect(appSource).not.toContain("const qty = orderQuantity[product.id]");
    expect(appSource).not.toContain("Logged in as");
    expect(appSource).toContain("Dismiss notification");
    expect(appSource).toContain("Operator view");
    expect(appSource).toContain("Confirm Cancel");
  });

  it("TEST-UI56-05: should eliminate inline style={{ blocks across UI components", () => {
    expect(appSource).not.toContain("style={{");
    expect(operatorProductsSource).not.toContain("style={{");
    expect(orderTimelineSource).not.toContain("style={{");
  });
});

describe("Issue #57: F-08 Operator Audit, Ship Action, and Order Summary", () => {
  it("TEST-F08-06-UI-01: computeOrderSummary aggregates counts by status and revenue from CONFIRMED + SHIPPED only", () => {
    const summary = computeOrderSummary([
      { status: "PENDING", total_amount: 500 },
      { status: "CONFIRMED", total_amount: 1500 },
      { status: "SHIPPED", total_amount: 800 },
      { status: "CANCELLED", total_amount: 300 },
    ]);

    expect(summary).toEqual({
      totalOrders: 4,
      pendingCount: 1,
      confirmedCount: 1,
      shippedCount: 1,
      cancelledCount: 1,
      fulfilledRevenue: 2300,
    });
  });

  it("TEST-F08-06-UI-02: Operator Fulfillment Board supports Ship action, Audit panel, and Order Summary", () => {
    expect(appSource).toContain("OperatorOrderAudit");
    expect(appSource).toContain("computeOrderSummary");
    expect(appSource).toContain('"SHIPPED"');
    expect(appSource).toContain("Ship");
    expect(appSource).toContain("Fulfilled Revenue");
  });

  it("TEST-F08-06-UI-03: OperatorOrderAudit fetches protected audit endpoint and handles deleted actors", () => {
    expect(operatorOrderAuditSource).toContain("/api/operator/orders/");
    expect(operatorOrderAuditSource).toContain("/audit");
    expect(operatorOrderAuditSource).toContain("View audit");
    expect(operatorOrderAuditSource).toContain("Actor unavailable");
  });

  it("TEST-F08-06-UI-04: OperatorOrderAudit and summary styles have zero inline style={{, zero emojis, and clean CSS classes", () => {
    expect(operatorOrderAuditSource).not.toContain("style={{");
    for (const emoji of ["🛒", "🚀", "🔑", "🎉", "❌", "✅", "⚠️"]) {
      expect(operatorOrderAuditSource).not.toContain(emoji);
    }
    expect(indexCss).toContain(".summary-grid");
    expect(indexCss).toContain(".summary-card");
  });
});

describe("Issue #58: F-09 Simulated Payment Modal & Zero-Secret Guardrails", () => {
  it("TEST-F09-10-UI-01: App.tsx integrates PaymentModal, shows Pay button for PENDING orders, and handles Refund Flagged", () => {
    expect(appSource).toContain("PaymentModal");
    expect(appSource).toContain("Pay");
    expect(appSource).toContain("CANCELLED (Refund Flagged)");
  });

  it("TEST-F09-10-UI-02: PaymentModal supports PROMPTPAY, CREDIT_CARD, dev simulator gated by DEV, and all outcome states", () => {
    expect(paymentModalSource).toContain("PROMPTPAY");
    expect(paymentModalSource).toContain("CREDIT_CARD");
    expect(paymentModalSource).toContain("/pay");
    expect(paymentModalSource).toContain("/payment");
    expect(paymentModalSource).toContain("import.meta.env.DEV");
    expect(paymentModalSource).toContain("/simulate-payment");
    expect(paymentModalSource).toContain("Simulate Gateway Success");
    expect(paymentModalSource).toContain("Simulate Gateway Failure");
    expect(paymentModalSource).toContain("Payment Successful! Your order has been confirmed.");
    expect(paymentModalSource).toContain("Payment authorization failed. Your order has been cancelled and items returned to stock.");
    expect(paymentModalSource).toContain("Payment authorization failed, but your order has been confirmed by our team.");
    expect(paymentModalSource).toContain("Payment authorization failed, but your order has already shipped.");
    expect(paymentModalSource).toContain("Order was cancelled prior to payment completion. Your payment has been received and flagged for refund.");
    expect(paymentModalSource).toContain("Payment session timed out.");
  });

  it("TEST-F09-10-UI-03 (NFR-04): Zero webhook secrets in client App.tsx and PaymentModal.tsx", () => {
    expect(appSource).not.toContain("PAYMENT_WEBHOOK_SECRET");
    expect(appSource).not.toContain("X-Webhook-Secret");
    expect(paymentModalSource).not.toContain("PAYMENT_WEBHOOK_SECRET");
    expect(paymentModalSource).not.toContain("X-Webhook-Secret");
  });

  it("TEST-F09-10-UI-04: PaymentModal and modal CSS have zero inline style={{, zero emojis, and clean CSS classes", () => {
    expect(paymentModalSource).not.toContain("style={{");
    for (const emoji of ["🛒", "🚀", "🔑", "🎉", "❌", "✅", "⚠️"]) {
      expect(paymentModalSource).not.toContain(emoji);
    }
    expect(indexCss).toContain(".modal-backdrop");
    expect(indexCss).toContain(".modal-dialog");
    expect(indexCss).toContain(".payment-qr-box");
    expect(indexCss).toContain(".payment-spinner");
  });
});
