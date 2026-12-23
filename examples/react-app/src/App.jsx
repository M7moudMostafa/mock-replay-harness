import { useEffect, useState } from "react";

export function CheckoutPanel() {
  const [state, setState] = useState({ status: "loading", order: null, error: null });

  const loadOrder = async () => {
    setState({ status: "loading", order: null, error: null });
    try {
      const res = await fetch("/api/checkout");
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        setState({
          status: "error",
          order: null,
          error: `HTTP ${res.status}: ${errBody.error || res.statusText || "Request failed"}`
        });
        return;
      }
      const data = await res.json();
      if (!data || typeof data.orderId !== "string" || typeof data.total !== "number") {
        setState({
          status: "error",
          order: null,
          error: "Received malformed checkout payload from API."
        });
        return;
      }
      setState({ status: "ready", order: data, error: null });
    } catch (err) {
      setState({
        status: "error",
        order: null,
        error: err instanceof Error ? err.message : "Network request failed"
      });
    }
  };

  useEffect(() => {
    void loadOrder();
  }, []);

  if (state.status === "loading") {
    return <p role="status">Loading order summary...</p>;
  }
  if (state.status === "error") {
    return (
      <div role="alert">
        <p>{state.error}</p>
        <button type="button" onClick={() => void loadOrder()}>
          Retry Checkout
        </button>
      </div>
    );
  }
  return (
    <section>
      <h2>Order {state.order.orderId}</h2>
      <p>Total: ${state.order.total.toFixed(2)}</p>
      <button type="button" onClick={() => void loadOrder()}>
        Refresh
      </button>
    </section>
  );
}
