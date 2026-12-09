import { useEffect, useId, useState } from "react";

type AuditActor = {
  id: string;
  email: string;
  role: string;
};

type AuditEvent = {
  id: string;
  from_status: string;
  to_status: string;
  created_at: string;
  actor_id: string | null;
  actor: AuditActor | null;
};

type AuditResult =
  | { events: AuditEvent[] }
  | { error: string };

export function OperatorOrderAudit({
  orderId,
  token,
  status,
}: {
  orderId: string;
  token: string;
  status: string;
}) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<AuditResult | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setResult(null);

    async function loadAudit() {
      try {
        const response = await fetch(`/api/operator/orders/${encodeURIComponent(orderId)}/audit`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error?.message ?? "Could not load audit history.");
        }
        if (!controller.signal.aborted) {
          setResult({ events: data.data.audit });
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          setResult({ error: error instanceof Error ? error.message : "Could not load audit history." });
        }
      }
    }

    void loadAudit();
    return () => controller.abort();
  }, [open, orderId, token, status]);

  return (
    <div>
      <button
        type="button"
        className="btn btn-secondary btn-xs"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setResult(null);
          setOpen(!open);
        }}
      >
        {open ? "Hide audit" : "View audit"}
      </button>
      <div id={panelId} hidden={!open} className="order-timeline">
        {open && !result && <p role="status" className="order-timeline-status">Loading audit history…</p>}
        {open && result && "error" in result && <p role="alert" className="order-timeline-error">{result.error}</p>}
        {open && result && "events" in result && (
          result.events.length === 0 ? (
            <p className="order-timeline-status">No audit history yet</p>
          ) : (
            <ol className="order-timeline-list">
              {result.events.map((event) => (
                <li key={event.id} className="order-timeline-item">
                  <strong className="order-timeline-transition">
                    {event.from_status} → {event.to_status}
                  </strong>
                  <span className="order-timeline-actor">
                    {event.actor ? `${event.actor.email} (${event.actor.role})` : "Actor unavailable"}
                  </span>
                  <time className="order-timeline-time" dateTime={event.created_at}>
                    {new Date(event.created_at).toLocaleString()}
                  </time>
                </li>
              ))}
            </ol>
          )
        )}
      </div>
    </div>
  );
}
