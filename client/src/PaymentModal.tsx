import { useCallback, useEffect, useId, useRef, useState } from "react";

export interface PaymentModalOrderItem {
  id: string;
  quantity: number;
  unit_price: number;
  product?: { name: string };
}

export interface PaymentModalOrder {
  id: string;
  total_amount: number;
  created_at: string;
  items: PaymentModalOrderItem[];
}

interface PaymentModalProps {
  order: PaymentModalOrder;
  token: string;
  onClose: () => void;
  onSettled: () => void;
}

type PaymentMethod = "PROMPTPAY" | "CREDIT_CARD";
type ModalStage =
  | "select"
  | "processing"
  | "success"
  | "failed_cancelled"
  | "failed_confirmed"
  | "failed_shipped"
  | "refund_required"
  | "timeout";

const POLL_INTERVAL_MS = 2000;
const PAYMENT_TIMEOUT_MS = 300_000;
const AUTO_DISMISS_MS = 1500;

function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

export function PaymentModal({ order, token, onClose, onSettled }: PaymentModalProps) {
  const titleId = useId();
  const [method, setMethod] = useState<PaymentMethod>("PROMPTPAY");
  const [stage, setStage] = useState<ModalStage>("select");
  const [submitting, setSubmitting] = useState(false);
  const [simulating, setSimulating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [remainingMs, setRemainingMs] = useState<number>(PAYMENT_TIMEOUT_MS);

  const deadlineRef = useRef<number>(Date.now() + PAYMENT_TIMEOUT_MS);
  const settledNotifiedRef = useRef<boolean>(false);
  const autoCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const notifySettledOnce = useCallback(() => {
    if (!settledNotifiedRef.current) {
      settledNotifiedRef.current = true;
      onSettled();
    }
  }, [onSettled]);

  // Pre-select existing active PENDING payment method on open
  useEffect(() => {
    const controller = new AbortController();
    async function loadExistingPayment() {
      try {
        const res = await fetch(`/api/orders/${encodeURIComponent(order.id)}/payment`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = await res.json();
        const existing = data?.data?.payment;
        if (
          !controller.signal.aborted &&
          existing &&
          existing.status === "PENDING" &&
          (existing.method === "PROMPTPAY" || existing.method === "CREDIT_CARD")
        ) {
          setMethod(existing.method);
        }
      } catch {
        // Ignore abort/preload error and retain default method
      }
    }
    void loadExistingPayment();
    return () => controller.abort();
  }, [order.id, token]);

  // Clear auto-dismiss timer on unmount
  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current) {
        clearTimeout(autoCloseTimerRef.current);
      }
    };
  }, []);

  const pollStatus = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [paymentRes, orderRes] = await Promise.all([
          fetch(`/api/orders/${encodeURIComponent(order.id)}/payment`, {
            headers: { Authorization: `Bearer ${token}` },
            signal,
          }),
          fetch(`/api/orders/${encodeURIComponent(order.id)}`, {
            headers: { Authorization: `Bearer ${token}` },
            signal,
          }),
        ]);

        if (signal?.aborted) return;
        if (!paymentRes.ok || !orderRes.ok) return;

        const [paymentJson, orderJson] = await Promise.all([paymentRes.json(), orderRes.json()]);
        if (signal?.aborted) return;

        const paymentStatus: string | undefined = paymentJson?.data?.payment?.status;
        const orderStatus: string | undefined = orderJson?.data?.order?.status;

        if (paymentStatus === "SUCCESS") {
          setStage("success");
          notifySettledOnce();
          autoCloseTimerRef.current = setTimeout(() => {
            onClose();
          }, AUTO_DISMISS_MS);
          return;
        }

        if (paymentStatus === "REFUND_REQUIRED") {
          setStage("refund_required");
          notifySettledOnce();
          return;
        }

        if (paymentStatus === "FAILED") {
          notifySettledOnce();
          if (orderStatus === "CONFIRMED") {
            setStage("failed_confirmed");
          } else if (orderStatus === "SHIPPED") {
            setStage("failed_shipped");
          } else {
            setStage("failed_cancelled");
          }
          return;
        }

        if (Date.now() >= deadlineRef.current) {
          setStage("timeout");
        }
      } catch {
        // Transient polling failure; retry until deadline
      }
    },
    [notifySettledOnce, onClose, order.id, token]
  );

  // Poll every 2 seconds while awaiting payment confirmation
  useEffect(() => {
    if (stage !== "processing") return;
    const controller = new AbortController();

    const pollTimer = setInterval(() => {
      if (Date.now() >= deadlineRef.current) {
        setStage("timeout");
        return;
      }
      void pollStatus(controller.signal);
    }, POLL_INTERVAL_MS);

    const countdownTimer = setInterval(() => {
      const left = deadlineRef.current - Date.now();
      setRemainingMs(Math.max(0, left));
      if (left <= 0) {
        setStage("timeout");
      }
    }, 1000);

    return () => {
      controller.abort();
      clearInterval(pollTimer);
      clearInterval(countdownTimer);
    };
  }, [pollStatus, stage]);

  const handleConfirmPayment = async () => {
    if (submitting) return;
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.id)}/pay`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ method }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setErrorMsg(data.error?.message ?? "Failed to initiate payment.");
        return;
      }
      if (data.data.method === "PROMPTPAY" || data.data.method === "CREDIT_CARD") {
        setMethod(data.data.method);
      }
      deadlineRef.current = Date.now() + PAYMENT_TIMEOUT_MS;
      setRemainingMs(PAYMENT_TIMEOUT_MS);
      setStage("processing");
    } catch {
      setErrorMsg("Could not reach the server. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleSimulateOutcome = async (outcome: "SUCCESS" | "FAILED") => {
    if (simulating) return;
    setErrorMsg(null);
    setSimulating(true);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.id)}/simulate-payment`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ outcome }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        // 409 settlement responses (e.g. ORDER_ALREADY_CANCELLED) still transition payment state; poll immediately
        if (res.status !== 409) {
          setErrorMsg(data?.error?.message ?? "Payment simulation failed.");
          return;
        }
      }
      await pollStatus();
    } catch {
      setErrorMsg("Could not simulate payment callback.");
    } finally {
      setSimulating(false);
    }
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="modal-header">
          <h2 id={titleId} className="modal-title">Complete Payment</h2>
          <button
            type="button"
            className="modal-close"
            onClick={onClose}
            aria-label="Close payment modal"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <line x1="4" y1="4" x2="12" y2="12" />
              <line x1="12" y1="4" x2="4" y2="12" />
            </svg>
          </button>
        </div>

        <div className="modal-body">
          <div className="payment-summary">
            <div className="payment-summary-row">
              <span className="muted-note">Order ID</span>
              <code className="order-id" title={order.id}>{order.id}</code>
            </div>
            <div className="payment-summary-row">
              <span className="muted-note">Created</span>
              <span className="order-date">{new Date(order.created_at).toLocaleString()}</span>
            </div>
            <div className="payment-summary-items">
              {order.items.map((item) => (
                <div key={item.id} className="order-item-line">
                  {item.product?.name || "Product"} × {item.quantity}{" "}
                  <span className="order-item-meta">(฿{item.unit_price.toFixed(2)})</span>
                </div>
              ))}
            </div>
            <div className="payment-summary-total">
              <span>Total Amount</span>
              <strong>฿{order.total_amount.toFixed(2)}</strong>
            </div>
          </div>

          {errorMsg && (
            <div role="alert" className="alert alert-error">
              <span className="alert-text">{errorMsg}</span>
            </div>
          )}

          {stage === "select" && (
            <div>
              <p className="payment-section-label">Select Payment Method</p>
              <div className="payment-methods" role="radiogroup" aria-label="Payment method">
                <label className={`payment-method-option ${method === "PROMPTPAY" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="payment-method"
                    value="PROMPTPAY"
                    checked={method === "PROMPTPAY"}
                    onChange={() => setMethod("PROMPTPAY")}
                  />
                  <div>
                    <strong>PromptPay QR</strong>
                    <span className="muted-note">Thai QR standard instant transfer</span>
                  </div>
                </label>
                <label className={`payment-method-option ${method === "CREDIT_CARD" ? "selected" : ""}`}>
                  <input
                    type="radio"
                    name="payment-method"
                    value="CREDIT_CARD"
                    checked={method === "CREDIT_CARD"}
                    onChange={() => setMethod("CREDIT_CARD")}
                  />
                  <div>
                    <strong>Credit / Debit Card</strong>
                    <span className="muted-note">Simulated card gateway authorization</span>
                  </div>
                </label>
              </div>
            </div>
          )}

          {stage === "processing" && (
            <div className="payment-processing">
              {method === "PROMPTPAY" ? (
                <div className="payment-qr-box">
                  <svg
                    width="120"
                    height="120"
                    viewBox="0 0 120 120"
                    fill="none"
                    aria-label="Simulated PromptPay QR Code"
                  >
                    <rect width="120" height="120" rx="8" fill="#ffffff" stroke="#cbd5e1" />
                    <rect x="14" y="14" width="28" height="28" stroke="#0f172a" strokeWidth="4" />
                    <rect x="22" y="22" width="12" height="12" fill="#0f172a" />
                    <rect x="78" y="14" width="28" height="28" stroke="#0f172a" strokeWidth="4" />
                    <rect x="86" y="22" width="12" height="12" fill="#0f172a" />
                    <rect x="14" y="78" width="28" height="28" stroke="#0f172a" strokeWidth="4" />
                    <rect x="22" y="86" width="12" height="12" fill="#0f172a" />
                    <rect x="52" y="18" width="8" height="8" fill="#0f172a" />
                    <rect x="52" y="34" width="16" height="8" fill="#0f172a" />
                    <rect x="18" y="52" width="12" height="8" fill="#0f172a" />
                    <rect x="42" y="52" width="24" height="12" fill="#2563eb" />
                    <rect x="74" y="52" width="14" height="8" fill="#0f172a" />
                    <rect x="96" y="52" width="10" height="16" fill="#0f172a" />
                    <rect x="52" y="74" width="12" height="12" fill="#0f172a" />
                    <rect x="72" y="76" width="14" height="8" fill="#0f172a" />
                    <rect x="94" y="80" width="12" height="18" fill="#0f172a" />
                    <rect x="54" y="94" width="28" height="12" fill="#0f172a" />
                  </svg>
                  <strong>฿{order.total_amount.toFixed(2)}</strong>
                  <span className="payment-countdown">Session expires in {formatCountdown(remainingMs)}</span>
                </div>
              ) : (
                <div className="payment-qr-box">
                  <div className="payment-spinner" aria-hidden="true" />
                  <strong>Processing Card Authorization</strong>
                  <span className="payment-countdown">Session expires in {formatCountdown(remainingMs)}</span>
                </div>
              )}

              <p className="muted-note">Awaiting payment confirmation... Please do not close this window.</p>

              {import.meta.env.DEV && (
                <div className="payment-dev-controls">
                  <span className="muted-note">Dev Gateway Simulator</span>
                  <div className="action-group">
                    <button
                      type="button"
                      className="btn btn-success btn-xs"
                      disabled={simulating}
                      onClick={() => handleSimulateOutcome("SUCCESS")}
                    >
                      Simulate Gateway Success
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-xs"
                      disabled={simulating}
                      onClick={() => handleSimulateOutcome("FAILED")}
                    >
                      Simulate Gateway Failure
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {stage === "success" && (
            <div className="payment-outcome payment-outcome-success" role="status">
              <svg
                width="28"
                height="28"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="20 6 9 17 4 12" />
              </svg>
              <p>Payment Successful! Your order has been confirmed.</p>
            </div>
          )}

          {stage === "failed_cancelled" && (
            <div className="payment-outcome payment-outcome-error" role="alert">
              <p>Payment authorization failed. Your order has been cancelled and items returned to stock.</p>
            </div>
          )}

          {stage === "failed_confirmed" && (
            <div className="payment-outcome payment-outcome-warning" role="alert">
              <p>
                Payment authorization failed, but your order has been confirmed by our team. Please contact customer
                support to arrange an alternate payment method.
              </p>
            </div>
          )}

          {stage === "failed_shipped" && (
            <div className="payment-outcome payment-outcome-warning" role="alert">
              <p>
                Payment authorization failed, but your order has already shipped. Please contact customer support
                immediately to resolve your balance.
              </p>
            </div>
          )}

          {stage === "refund_required" && (
            <div className="payment-outcome payment-outcome-warning" role="status">
              <p>
                {"Order was cancelled prior to payment completion. Your payment has been received and flagged for refund."}
              </p>
            </div>
          )}

          {stage === "timeout" && (
            <div className="payment-outcome payment-outcome-warning" role="status">
              <p>
                Payment session timed out. If you were charged, your order status will update automatically. You can
                retry payment from My Orders.
              </p>
            </div>
          )}
        </div>

        <div className="modal-footer">
          {stage === "select" && (
            <>
              <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={submitting}>
                Cancel
              </button>
              <button type="button" className="btn btn-primary btn-sm" onClick={handleConfirmPayment} disabled={submitting}>
                {submitting ? "Initiating..." : "Confirm Payment"}
              </button>
            </>
          )}
          {(stage === "failed_confirmed" || stage === "failed_shipped") && (
            <a className="btn btn-secondary btn-sm" href="mailto:support@toktickit.local">
              Contact Support
            </a>
          )}
          {stage !== "select" && stage !== "success" && (
            <button type="button" className="btn btn-primary btn-sm" onClick={onClose}>
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
