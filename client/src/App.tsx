import React, { useState, useEffect } from "react";
import { parseAndValidateQuantity } from "./utils/orderValidation";
import { computeOrderSummary } from "./utils/orderSummary";
import { OperatorProducts } from "./OperatorProducts";
import { OrderTimeline } from "./OrderTimeline";
import { OperatorOrderAudit } from "./OperatorOrderAudit";
import { PaymentModal } from "./PaymentModal";

interface Product {
  id: string;
  name: string;
  description: string | null;
  price: number;
  stock: number;
}

interface OrderItem {
  id: string;
  product_id: string;
  quantity: number;
  unit_price: number;
  product: Product;
}

interface PaymentInfo {
  id: string;
  status: "PENDING" | "SUCCESS" | "FAILED" | "REFUND_REQUIRED";
  method: "PROMPTPAY" | "CREDIT_CARD";
  session_id: string;
  gateway_ref: string | null;
}

interface Order {
  id: string;
  customer_id: string;
  status: "PENDING" | "CONFIRMED" | "SHIPPED" | "CANCELLED";
  total_amount: number;
  created_at: string;
  customer?: { id: string; email: string };
  items: OrderItem[];
  payment?: PaymentInfo | null;
}

interface User {
  id: string;
  email: string;
  role: "CUSTOMER" | "OPERATOR";
}

type ActiveTab = "catalog" | "cart" | "my-orders" | "operator" | "operator-products";

export function App() {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [token, setToken] = useState<string>("");
  const [activeTab, setActiveTab] = useState<ActiveTab>("catalog");
  const [products, setProducts] = useState<Product[]>([]);
  const [myOrders, setMyOrders] = useState<Order[]>([]);
  const [operatorOrders, setOperatorOrders] = useState<Order[]>([]);
  const [orderQuantity, setOrderQuantity] = useState<{ [productId: string]: number }>({});
  const [cart, setCart] = useState<{ [productId: string]: number }>({});
  const [message, setMessage] = useState<{ text: string; type: "success" | "error" } | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [showCustomLogin, setShowCustomLogin] = useState<boolean>(false);
  const [customEmail, setCustomEmail] = useState<string>("");
  const [customPassword, setCustomPassword] = useState<string>("");
  const [pendingCancelOrderId, setPendingCancelOrderId] = useState<string | null>(null);
  const [payingOrder, setPayingOrder] = useState<Order | null>(null);

  const handleTabSelect = (tab: ActiveTab) => {
    setActiveTab(tab);
    setMessage(null);
    setPendingCancelOrderId(null);
    setPayingOrder(null);
  };

  // Custom credentials login (AC-01, AC-02)
  const handleCustomLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customEmail || !customPassword) return;
    setMyOrders([]);
    setOperatorOrders([]);
    setPendingCancelOrderId(null);
    setPayingOrder(null);
    setMessage(null);
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: customEmail, password: customPassword }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setToken(data.data.token);
        setCurrentUser(data.data.user);
        if (data.data.user.role === "OPERATOR") {
          setActiveTab("operator");
        } else {
          setActiveTab("catalog");
        }
        setShowCustomLogin(false);
        setCustomPassword("");
      } else {
        setMessage({ text: data.error?.message || "Invalid email or password", type: "error" });
      }
    } catch (err: any) {
      setMessage({ text: err.message || "Network error", type: "error" });
    } finally {
      setLoading(false);
    }
  };

  // Fetch product catalog (AC-04)
  const loadProducts = async () => {
    try {
      const res = await fetch("/api/products");
      const data = await res.json();
      if (data.success) {
        setProducts(data.data.products);
      }
    } catch (err) {
      console.error("Failed to load products:", err);
    }
  };

  // Fetch my orders (AC-07)
  const loadMyOrders = async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/orders/my-orders", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        setMyOrders(data.data.orders);
      }
    } catch (err) {
      console.error("Failed to load my orders:", err);
    }
  };

  // Fetch all orders for Operator (AC-08)
  const loadOperatorOrders = async () => {
    if (!token) return;
    try {
      const res = await fetch("/api/operator/orders", {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (data.success) {
        setOperatorOrders(data.data.orders);
      } else {
        setMessage({ text: data.error?.message || "Failed to fetch operator orders", type: "error" });
      }
    } catch (err) {
      console.error("Failed to load operator orders:", err);
    }
  };

  useEffect(() => {
    loadProducts();
  }, []);

  useEffect(() => {
    if (activeTab === "catalog") loadProducts();
    if (activeTab === "my-orders") loadMyOrders();
    if (activeTab === "operator") loadOperatorOrders();
  }, [activeTab, token]);

  // Customer: Place order (AC-05, AC-06)
  const handlePlaceOrder = async (productId: string) => {
    if (!token) {
      setMessage({ text: "Please log in to place an order.", type: "error" });
      return;
    }
    const rawQty = orderQuantity[productId] !== undefined ? orderQuantity[productId] : 1;
    const validation = parseAndValidateQuantity(rawQty);
    if (!validation.valid) {
      setMessage({
        text: `Order rejected: ${validation.error}`,
        type: "error",
      });
      return;
    }
    const qty = validation.quantity!;
    setMessage(null);
    setLoading(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ productId, quantity: qty }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMessage({
          text: `Order placed successfully! Order ID: ${data.data.order.id}. Stock decremented by ${qty}.`,
          type: "success",
        });
        await loadProducts();
      } else {
        setMessage({
          text: `Order rejected: ${data.error?.message || "Unknown error"}`,
          type: "error",
        });
        if (data.error?.code === "PRODUCT_ARCHIVED") await loadProducts();
      }
    } catch (err: any) {
      setMessage({ text: err.message || "Failed to place order", type: "error" });
    } finally {
      setLoading(false);
    }
  };

  // Cart operations (F-06, AC-F06-01 to AC-F06-04)
  const addToCart = (productId: string) => {
    const rawQty = orderQuantity[productId] !== undefined ? orderQuantity[productId] : 1;
    const validation = parseAndValidateQuantity(rawQty);
    if (!validation.valid) {
      setMessage({ text: `Cannot add to cart: ${validation.error}`, type: "error" });
      return;
    }
    const qty = validation.quantity!;
    const product = products.find((p) => p.id === productId);
    if (!product) return;

    const currentCartQty = cart[productId] || 0;
    const newQty = currentCartQty + qty;

    if (newQty > product.stock) {
      setMessage({
        text: `Cannot add ${qty} more. You already have ${currentCartQty} in cart, available stock is ${product.stock}.`,
        type: "error",
      });
      return;
    }

    setCart({ ...cart, [productId]: newQty });
    setMessage({
      text: `Added ${qty} × ${product.name} to cart.`,
      type: "success",
    });
  };

  const updateCartQuantity = (productId: string, newQty: number) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;

    if (newQty <= 0) {
      removeFromCart(productId);
      return;
    }

    if (newQty > product.stock) {
      setMessage({
        text: `Cannot set to ${newQty}. Available stock for ${product.name} is ${product.stock}.`,
        type: "error",
      });
      return;
    }

    setCart({ ...cart, [productId]: newQty });
  };

  const removeFromCart = (productId: string) => {
    const updated = { ...cart };
    delete updated[productId];
    setCart(updated);
  };

  const clearCart = () => {
    setCart({});
  };

  const handleCheckoutCart = async () => {
    if (!token) {
      setMessage({ text: "Please log in to place an order.", type: "error" });
      return;
    }

    const unavailableItems = Object.keys(cart).filter((id) => !products.some((p) => p.id === id && p.stock > 0));
    if (unavailableItems.length > 0) {
      setMessage({
        text: "Please remove unavailable or archived items from your cart before checking out.",
        type: "error",
      });
      return;
    }

    const items = Object.entries(cart)
      .filter(([_, qty]) => qty > 0)
      .map(([productId, quantity]) => ({ productId, quantity }));

    if (items.length === 0) {
      setMessage({ text: "Your cart is empty.", type: "error" });
      return;
    }

    setMessage(null);
    setLoading(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ items }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMessage({
          text: `Order placed successfully! Order ID: ${data.data.order.id}. Total: ฿${data.data.order.total_amount.toLocaleString()}`,
          type: "success",
        });
        clearCart();
        await loadProducts();
        await loadMyOrders();
        setActiveTab("my-orders");
      } else {
        setMessage({
          text: `Checkout rejected: ${data.error?.message || "Unknown error"}`,
          type: "error",
        });
        if (data.error?.code === "PRODUCT_ARCHIVED" || data.error?.code === "INSUFFICIENT_STOCK") {
          await loadProducts();
        }
      }
    } catch (err: any) {
      setMessage({ text: err.message || "Failed to process checkout", type: "error" });
    } finally {
      setLoading(false);
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (!token || loading) return;
    setMessage(null);
    setLoading(true);
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (response.ok && data.success) {
        setMessage({ text: "Order cancelled.", type: "success" });
        await Promise.all([loadMyOrders(), loadProducts()]);
      } else {
        setMessage({ text: data.error?.message ?? "Failed to cancel order.", type: "error" });
        if (response.status === 409) await loadMyOrders();
      }
    } catch {
      setMessage({ text: "Could not reach the server. Check your order history before retrying.", type: "error" });
      await loadMyOrders();
    } finally {
      setPendingCancelOrderId(null);
      setLoading(false);
    }
  };

  // Operator: Update order status (AC-09, AC-10)
  const handleUpdateStatus = async (orderId: string, newStatus: string) => {
    if (!token) return;
    setMessage(null);
    setLoading(true);
    try {
      const res = await fetch(`/api/operator/orders/${orderId}/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ status: newStatus }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setMessage({ text: `Order ${orderId} updated to ${newStatus}.`, type: "success" });
        await loadOperatorOrders();
      } else {
        setMessage({ text: `Status update failed: ${data.error?.message || "Unknown error"}`, type: "error" });
        if (res.status === 409) await loadOperatorOrders();
      }
    } catch (err: any) {
      setMessage({ text: err.message || "Network error", type: "error" });
    } finally {
      setLoading(false);
    }
  };

  const totalCartItems = Object.values(cart).reduce((a, b) => a + b, 0);
  const hasUnavailableCartItems = Object.keys(cart).some((id) => !products.some((p) => p.id === id && p.stock > 0));
  const cartTotal = Object.entries(cart).reduce((sum, [pId, q]) => {
    const p = products.find((prod) => prod.id === pId);
    return sum + (p && p.stock > 0 ? p.price * q : 0);
  }, 0);
  const operatorSummary = computeOrderSummary(operatorOrders);

  return (
    <div className="container">
      {/* Header with Brand and Session Bar */}
      <header className="header">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
              <line x1="3" y1="6" x2="21" y2="6" />
              <path d="M16 10a4 4 0 0 1-8 0" />
            </svg>
          </span>
          <div className="brand-text">
            <h1 className="header-title">TokTickIT</h1>
            <p className="header-subtitle">Online Electronics Storefront</p>
          </div>
        </div>
        <div className="auth-bar">
          {currentUser ? (
            <div className="auth-user">
              <span className="auth-email">{currentUser.email}</span>
              <span className={`badge ${currentUser.role === "OPERATOR" ? "badge-operator" : "badge-customer"}`}>
                {currentUser.role}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                onClick={() => {
                  setCurrentUser(null);
                  setToken("");
                  setMyOrders([]);
                  setOperatorOrders([]);
                  setCart({});
                  setPendingCancelOrderId(null);
                  setPayingOrder(null);
                  setActiveTab("catalog");
                  setMessage({ text: "Signed out successfully.", type: "success" });
                }}
              >
                Logout
              </button>
            </div>
          ) : (
            <div className="auth-guest">
              <span className="auth-guest-label">Not logged in</span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setShowCustomLogin(!showCustomLogin)}
                disabled={loading}
              >
                {showCustomLogin ? "Close" : "Sign In"}
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Custom Login Form */}
      {showCustomLogin && (
        <div className="login-panel">
          <h3 className="login-panel-title">Enter Account Credentials</h3>
          <form onSubmit={handleCustomLogin} className="login-form">
            <input
              type="email"
              className="login-input"
              placeholder="Email (e.g. operator@store.com)"
              value={customEmail}
              onChange={(e) => setCustomEmail(e.target.value)}
              required
            />
            <input
              type="password"
              className="login-input"
              placeholder="Password"
              value={customPassword}
              onChange={(e) => setCustomPassword(e.target.value)}
              required
            />
            <button type="submit" className="btn btn-primary btn-sm" disabled={loading}>
              {loading ? "Signing in..." : "Sign In"}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setShowCustomLogin(false)}>
              Cancel
            </button>
          </form>
        </div>
      )}

      {/* Navigation Tabs */}
      <nav className="nav-tabs">
        {currentUser?.role === "OPERATOR" && (
          <button
            type="button"
            className={`tab-btn ${activeTab === "operator" ? "active" : ""}`}
            onClick={() => handleTabSelect("operator")}
          >
            Operator Order Management ({operatorOrders.length})
          </button>
        )}
        {currentUser?.role === "OPERATOR" && (
          <button
            type="button"
            className={`tab-btn ${activeTab === "operator-products" ? "active" : ""}`}
            onClick={() => handleTabSelect("operator-products")}
          >
            Product Management
          </button>
        )}
        <button
          type="button"
          className={`tab-btn ${activeTab === "catalog" ? "active" : ""}`}
          onClick={() => handleTabSelect("catalog")}
        >
          Product Catalog
        </button>
        {currentUser?.role === "CUSTOMER" && (
          <button
            type="button"
            className={`tab-btn ${activeTab === "cart" ? "active" : ""}`}
            onClick={() => handleTabSelect("cart")}
          >
            Cart ({totalCartItems})
          </button>
        )}
        {currentUser?.role === "CUSTOMER" && (
          <button
            type="button"
            className={`tab-btn ${activeTab === "my-orders" ? "active" : ""}`}
            onClick={() => handleTabSelect("my-orders")}
          >
            My Orders ({myOrders.length})
          </button>
        )}
      </nav>

      {/* Global Dismissible Alert Notification */}
      {message && (
        <div
          role={message.type === "error" ? "alert" : "status"}
          className={`alert ${message.type === "success" ? "alert-success" : "alert-error"}`}
        >
          <span className="alert-text">{message.text}</span>
          <button
            type="button"
            className="alert-dismiss"
            onClick={() => setMessage(null)}
            aria-label="Dismiss notification"
          >
            <svg
              width="14"
              height="14"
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
      )}

      {activeTab === "operator-products" && currentUser?.role === "OPERATOR" && (
        <OperatorProducts token={token} />
      )}

      {/* TAB 1: Operator Order Management Board */}
      {activeTab === "operator" && currentUser?.role === "OPERATOR" && (
        <div>
          <div className="section-header">
            <h2 className="section-title">Operator Order Fulfillment Board</h2>
            <button type="button" className="btn btn-secondary btn-sm" onClick={loadOperatorOrders} disabled={loading}>
              Refresh Orders
            </button>
          </div>
          <div className="summary-grid" aria-label="Order and sales summary">
            <div className="summary-card">
              <span className="summary-label">Total Orders</span>
              <strong className="summary-value">{operatorSummary.totalOrders}</strong>
            </div>
            <div className="summary-card">
              <span className="summary-label">Pending</span>
              <strong className="summary-value">{operatorSummary.pendingCount}</strong>
            </div>
            <div className="summary-card">
              <span className="summary-label">Confirmed</span>
              <strong className="summary-value">{operatorSummary.confirmedCount}</strong>
            </div>
            <div className="summary-card">
              <span className="summary-label">Shipped</span>
              <strong className="summary-value">{operatorSummary.shippedCount}</strong>
            </div>
            <div className="summary-card">
              <span className="summary-label">Cancelled</span>
              <strong className="summary-value">{operatorSummary.cancelledCount}</strong>
            </div>
            <div className="summary-card">
              <span className="summary-label">Fulfilled Revenue</span>
              <strong className="summary-value">฿{operatorSummary.fulfilledRevenue.toLocaleString()}</strong>
            </div>
          </div>
          {operatorOrders.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-title">No customer orders found in the system.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order ID</th>
                    <th>Customer Email</th>
                    <th>Order Items</th>
                    <th>Total Amount</th>
                    <th>Current Status</th>
                    <th>Operator Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {operatorOrders.map((order) => (
                    <tr key={order.id}>
                      <td>
                        <code className="order-id" title={order.id}>
                          {order.id}
                        </code>
                      </td>
                      <td>{order.customer?.email || order.customer_id}</td>
                      <td>
                        <div className="order-items-list">
                          {order.items.map((i) => (
                            <div key={i.id} className="order-item-line">
                              {i.product?.name || "Product"} × {i.quantity}{" "}
                              <span className="order-item-meta">(฿{i.unit_price.toLocaleString()})</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="order-total">฿{order.total_amount.toLocaleString()}</td>
                      <td>
                        <span className={`status-badge status-${order.status}`}>{order.status}</span>
                      </td>
                      <td>
                        <div className="order-actions">
                          {order.status === "PENDING" ? (
                            <div className="action-group">
                              <button
                                type="button"
                                className="btn btn-success btn-xs"
                                onClick={() => handleUpdateStatus(order.id, "CONFIRMED")}
                                disabled={loading}
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-xs"
                                onClick={() => handleUpdateStatus(order.id, "CANCELLED")}
                                disabled={loading}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : order.status === "CONFIRMED" ? (
                            <div className="action-group">
                              <button
                                type="button"
                                className="btn btn-primary btn-xs"
                                onClick={() => handleUpdateStatus(order.id, "SHIPPED")}
                                disabled={loading}
                              >
                                Ship
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger btn-xs"
                                onClick={() => handleUpdateStatus(order.id, "CANCELLED")}
                                disabled={loading}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <span className="muted-note">No further action ({order.status})</span>
                          )}
                          <OperatorOrderAudit key={`${token}-${order.id}`} orderId={order.id} token={token} status={order.status} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Product Catalog */}
      {activeTab === "catalog" && (
        <div>
          <h2 className="section-title section-title-spaced">Available Products</h2>
          <div className="grid-products">
            {products.map((product) => (
              <div key={product.id} className="card">
                <h3 className="card-title">{product.name}</h3>
                <p className="card-desc">{product.description || "No description provided."}</p>
                <div>
                  <span className={`stock-tag ${product.stock > 0 ? "stock-in" : "stock-out"}`}>
                    {product.stock > 0 ? `In Stock: ${product.stock}` : "Out of Stock"}
                  </span>
                </div>
                <div className="card-footer">
                  <div className="price">฿{product.price.toLocaleString()}</div>
                  {currentUser?.role === "OPERATOR" ? (
                    <span className="catalog-operator-note">Operator view</span>
                  ) : (
                    <div className="card-controls">
                      <input
                        type="number"
                        min="1"
                        className="qty-input"
                        aria-label={`Quantity for ${product.name}`}
                        value={orderQuantity[product.id] !== undefined ? orderQuantity[product.id] : 1}
                        onChange={(e) => {
                          const val = e.target.value;
                          setOrderQuantity({
                            ...orderQuantity,
                            [product.id]: val === "" ? ("" as any) : parseInt(val, 10),
                          });
                        }}
                      />
                      {currentUser?.role === "CUSTOMER" && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => addToCart(product.id)}
                          disabled={loading || product.stock <= 0}
                        >
                          + Cart
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => handlePlaceOrder(product.id)}
                        disabled={loading || product.stock <= 0}
                      >
                        Buy Now
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB: Shopping Cart (F-06 Multi-item Checkout) */}
      {activeTab === "cart" && currentUser?.role === "CUSTOMER" && (
        <div>
          <div className="section-header">
            <h2 className="section-title">Shopping Cart ({totalCartItems} items)</h2>
            {Object.keys(cart).length > 0 && (
              <button type="button" className="btn btn-secondary btn-xs" onClick={clearCart}>
                Clear Cart
              </button>
            )}
          </div>
          {Object.keys(cart).length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-title">Your cart is empty.</p>
              <button type="button" className="btn btn-primary" onClick={() => handleTabSelect("catalog")}>
                Browse Products
              </button>
            </div>
          ) : (
            <div className="cart-panel">
              <table>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Price</th>
                    <th>Quantity</th>
                    <th>Subtotal</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(cart).map(([productId, quantity]) => {
                    const product = products.find((p) => p.id === productId);
                    const isAvailable = product !== undefined && product.stock > 0;
                    const name = product?.name || `Product (${productId})`;
                    const price = product?.price || 0;
                    const subtotal = price * quantity;
                    return (
                      <tr key={productId} className={!isAvailable ? "cart-row-unavailable" : undefined}>
                        <td>
                          <div className="cart-item-name">{name}</div>
                          {!isAvailable && (
                            <span className="cart-warning">Unavailable / Archived — Please remove</span>
                          )}
                        </td>
                        <td>
                          {isAvailable ? (
                            `฿${price.toLocaleString()}`
                          ) : (
                            <span className="cart-warning">Unavailable</span>
                          )}
                        </td>
                        <td>
                          <div className="cart-qty-control">
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              onClick={() => updateCartQuantity(productId, quantity - 1)}
                            >
                              -
                            </button>
                            <span className="cart-qty-value">{quantity}</span>
                            <button
                              type="button"
                              className="btn btn-secondary btn-xs"
                              onClick={() => updateCartQuantity(productId, quantity + 1)}
                              disabled={!isAvailable || quantity >= product.stock}
                            >
                              +
                            </button>
                          </div>
                        </td>
                        <td className="order-total">{isAvailable ? `฿${subtotal.toLocaleString()}` : "-"}</td>
                        <td>
                          <button
                            type="button"
                            className="btn btn-danger btn-xs"
                            onClick={() => removeFromCart(productId)}
                          >
                            Remove
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="cart-summary">
                <div>
                  <span className="cart-total-label">Total Amount:</span>
                  <span className="cart-total-value">฿{cartTotal.toLocaleString()}</span>
                </div>
                <div className="cart-checkout-group">
                  {hasUnavailableCartItems && (
                    <span className="cart-warning">Remove unavailable items before checkout</span>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary btn-lg"
                    onClick={handleCheckoutCart}
                    disabled={loading || hasUnavailableCartItems}
                  >
                    {loading ? "Processing Order..." : "Place Order (Checkout)"}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Customer My Orders */}
      {activeTab === "my-orders" && currentUser?.role === "CUSTOMER" && (
        <div>
          <h2 className="section-title section-title-spaced">My Order History</h2>
          {myOrders.length === 0 ? (
            <div className="empty-state">
              <p className="empty-state-title">No past orders found.</p>
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Order ID</th>
                    <th>Date</th>
                    <th>Items</th>
                    <th>Total Amount</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {myOrders.map((order) => (
                    <tr key={order.id}>
                      <td>
                        <code className="order-id" title={order.id}>
                          {order.id}
                        </code>
                      </td>
                      <td className="order-date">{new Date(order.created_at).toLocaleString()}</td>
                      <td>
                        <div className="order-items-list">
                          {order.items.map((i) => (
                            <div key={i.id} className="order-item-line">
                              {i.product?.name || "Product"} × {i.quantity}{" "}
                              <span className="order-item-meta">(฿{i.unit_price.toLocaleString()})</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="order-total">฿{order.total_amount.toLocaleString()}</td>
                      <td>
                        {order.status === "CANCELLED" && order.payment?.status === "REFUND_REQUIRED" ? (
                          <span className="status-badge status-REFUND">CANCELLED (Refund Flagged)</span>
                        ) : (
                          <span className={`status-badge status-${order.status}`}>{order.status}</span>
                        )}
                      </td>
                      <td>
                        <div className="order-actions">
                          {order.status === "PENDING" && (
                            pendingCancelOrderId === order.id ? (
                              <div className="confirm-inline" role="group" aria-label="Confirm order cancellation">
                                <span className="confirm-inline-text">Cancel this order?</span>
                                <div className="confirm-inline-actions">
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-xs"
                                    disabled={loading}
                                    onClick={() => handleCancelOrder(order.id)}
                                  >
                                    Confirm Cancel
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-secondary btn-xs"
                                    disabled={loading}
                                    onClick={() => setPendingCancelOrderId(null)}
                                  >
                                    Keep Order
                                  </button>
                                </div>
                              </div>
                            ) : (
                              <div className="action-group">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  disabled={loading}
                                  onClick={() => setPayingOrder(order)}
                                >
                                  Pay
                                </button>
                                <button
                                  className="btn btn-danger btn-sm"
                                  type="button"
                                  disabled={loading}
                                  onClick={() => setPendingCancelOrderId(order.id)}
                                >
                                  Cancel Order
                                </button>
                              </div>
                            )
                          )}
                          <OrderTimeline key={`${token}-${order.id}-${order.status}`} orderId={order.id} token={token} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {payingOrder && token && (
        <PaymentModal
          order={payingOrder}
          token={token}
          onClose={() => setPayingOrder(null)}
          onSettled={() => {
            void loadMyOrders();
            void loadProducts();
          }}
        />
      )}
    </div>
  );
}
