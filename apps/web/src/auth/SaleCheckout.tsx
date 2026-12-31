import { useEffect, useMemo, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";

type InventoryItem = {
  product_id: string;
  sku: string;
  name: string;
  unit_price: number | string;
  quantity_on_hand: number | string;
};

type CartLine = InventoryItem & { quantity: number };

type SaleRequest = {
  id: string;
  tenantId: string;
  branchId: string;
  currencyCode: string;
  lines: { product_id: string; quantity: string }[];
  payments: { method: "cash"; amount: string }[];
};

type MomoDraft = {
  id: string;
  tenantId: string;
  branchId: string;
  lines: { product_id: string; quantity: string }[];
  msisdn: string;
};

type PendingMomoPayment = {
  referenceId: string;
  saleId: string;
  tenantId: string;
  branchId: string;
  amount: string;
  currencyCode: string;
  requestState: "created" | "accepted" | "unknown";
  lines: { product_id: string; quantity: string }[];
};

function formatAmount(value: number, currencyCode: string) {
  return `${currencyCode} ${new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value)}`;
}

function lineTotal(line: CartLine) {
  return Math.round(line.quantity * Number(line.unit_price) * 10000) / 10000;
}

export function SaleCheckout({
  client,
  tenantId,
  branchId,
  currencyCode,
  role,
}: {
  client: SupabaseClient;
  tenantId: string;
  branchId: string;
  currencyCode: string;
  role: string;
}) {
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [search, setSearch] = useState("");
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadError, setLoadError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [pendingSale, setPendingSale] = useState<SaleRequest | null>(null);
  const [momoDraft, setMomoDraft] = useState<MomoDraft | null>(null);
  const [momoPhone, setMomoPhone] = useState("");
  const [pendingMomoPayments, setPendingMomoPayments] = useState<
    PendingMomoPayment[]
  >([]);
  const [pendingMomoState, setPendingMomoState] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [pendingMomoError, setPendingMomoError] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "mobile_money">(
    "cash",
  );
  const [submitting, setSubmitting] = useState(false);
  const [saleError, setSaleError] = useState("");
  const [saleMessage, setSaleMessage] = useState("");
  const submissionInFlight = useRef(false);
  const isOnline = useNetworkStatus();
  const canCheckout = ["owner", "admin", "manager", "cashier"].includes(role);

  useEffect(() => {
    let active = true;
    setLoadState("loading");
    setLoadError("");

    async function loadInventory() {
      if (!navigator.onLine) {
        if (active) {
          setLoadError(
            "Checkout needs a live inventory check. Offline sales are not enabled yet.",
          );
          setLoadState("error");
        }
        return;
      }

      try {
        const { data, error } = await client.rpc("get_branch_inventory", {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
        });
        if (error) throw new Error(error.message);
        if (!Array.isArray(data)) {
          throw new Error("The branch inventory response was invalid.");
        }
        const items = data.map((item: InventoryItem) => {
          if (
            typeof item.product_id !== "string" ||
            typeof item.sku !== "string" ||
            typeof item.name !== "string" ||
            !Number.isFinite(Number(item.unit_price)) ||
            !Number.isFinite(Number(item.quantity_on_hand))
          ) {
            throw new Error("The branch inventory contains an invalid product.");
          }
          return item;
        });
        if (active) {
          setInventory(items);
          setLoadState("ready");
        }
      } catch (error) {
        if (active) {
          setLoadError(
            error instanceof Error
              ? error.message
              : "Unable to load live branch inventory.",
          );
          setLoadState("error");
        }
      }
    }

    void loadInventory();
    return () => {
      active = false;
    };
  }, [branchId, client, isOnline, reloadCount, tenantId]);

  useEffect(() => {
    let active = true;
    setPendingMomoState("loading");
    setPendingMomoError("");

    async function loadPendingPayments() {
      if (!navigator.onLine) {
        if (active) setPendingMomoState("error");
        return;
      }
      try {
        const { data, error } = await client.rpc("list_pending_momo_payments", {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
        });
        if (error) throw new Error(error.message);
        if (!Array.isArray(data)) {
          throw new Error("The pending payment response was invalid.");
        }
        const payments = data.map((payment) => {
          if (
            !payment ||
            typeof payment.reference_id !== "string" ||
            typeof payment.sale_id !== "string" ||
            typeof payment.tenant_id !== "string" ||
            typeof payment.branch_id !== "string" ||
            typeof payment.amount !== "string" ||
            payment.currency_code !== "GHS" ||
            !["created", "accepted", "unknown"].includes(
              payment.request_state,
            ) ||
            !Array.isArray(payment.request_lines)
          ) {
            throw new Error("The pending payment response contained invalid data.");
          }
          const requestLines: unknown[] = payment.request_lines;
          const lines = requestLines.map((line: unknown) => {
            if (
              typeof line !== "object" ||
              line === null ||
              Array.isArray(line) ||
              !("product_id" in line) ||
              !("quantity" in line) ||
              typeof line.product_id !== "string" ||
              !["string", "number"].includes(typeof line.quantity) ||
              !Number.isFinite(Number(line.quantity)) ||
              Number(line.quantity) <= 0
            ) {
              throw new Error("A pending payment contains an invalid sale line.");
            }
            return {
              product_id: line.product_id,
              quantity: String(line.quantity),
            };
          });
          return {
            referenceId: payment.reference_id,
            saleId: payment.sale_id,
            tenantId: payment.tenant_id,
            branchId: payment.branch_id,
            amount: payment.amount,
            currencyCode: payment.currency_code,
            requestState: payment.request_state,
            lines,
          };
        });
        if (active) {
          setPendingMomoPayments(payments);
          setPendingMomoState("ready");
        }
      } catch (error) {
        if (active) {
          setPendingMomoError(
            error instanceof Error
              ? error.message
              : "Unable to load pending Mobile Money payments.",
          );
          setPendingMomoState("error");
        }
      }
    }

    void loadPendingPayments();
    return () => {
      active = false;
    };
  }, [branchId, client, isOnline, reloadCount, tenantId]);

  const filteredInventory = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return inventory
      .filter((item) => {
        const matches =
          query.length === 0 ||
          item.name.toLocaleLowerCase().includes(query) ||
          item.sku.toLocaleLowerCase().includes(query);
        return matches && Number(item.quantity_on_hand) > 0;
      })
      .slice(0, 20);
  }, [inventory, search]);

  const total = cart.reduce((sum, line) => sum + lineTotal(line), 0);
  const cartLocked =
    submitting ||
    pendingSale !== null ||
    momoDraft !== null;
  const canSubmit =
    canCheckout &&
    isOnline &&
    loadState === "ready" &&
    (paymentMethod === "cash" ||
      (pendingMomoState === "ready" && pendingMomoPayments.length === 0)) &&
    cart.length > 0 &&
    !submitting;

  function addToCart(item: InventoryItem) {
    setSaleError("");
    setSaleMessage("");
    setCart((current) => {
      const line = current.find((entry) => entry.product_id === item.product_id);
      if (line) {
        if (line.quantity + 1 > Number(item.quantity_on_hand)) return current;
        return current.map((entry) =>
          entry.product_id === item.product_id
            ? { ...entry, quantity: entry.quantity + 1 }
            : entry,
        );
      }
      return [...current, { ...item, quantity: 1 }];
    });
  }

  function updateQuantity(productId: string, quantity: number) {
    setCart((current) => {
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return current.filter((line) => line.product_id !== productId);
      }
      return current.map((line) =>
        line.product_id === productId
          ? {
              ...line,
              quantity: Math.min(
                Math.round(quantity * 1000) / 1000,
                Number(line.quantity_on_hand),
              ),
            }
          : line,
      );
    });
  }

  async function completeSale() {
    if (submissionInFlight.current) return;
    setSaleError("");
    setSaleMessage("");
    if (!canCheckout) {
      setSaleError("Your role does not have permission to complete sales.");
      return;
    }
    if (!navigator.onLine || loadState !== "ready") {
      setSaleError("Reconnect and refresh inventory before completing a sale.");
      return;
    }
    if (cart.length === 0) {
      setSaleError("Add at least one product to the sale.");
      return;
    }

    if (paymentMethod === "mobile_money") {
      await startMomoPayment();
      return;
    }

    const request =
      pendingSale ??
      ({
        id: crypto.randomUUID(),
        tenantId,
        branchId,
        currencyCode,
        lines: cart.map((line) => ({
          product_id: line.product_id,
          quantity: line.quantity.toFixed(3),
        })),
        payments: [{ method: "cash", amount: total.toFixed(4) }],
      } satisfies SaleRequest);
    submissionInFlight.current = true;
    setPendingSale(request);
    setSubmitting(true);
    let serverRejected = false;
    try {
      const { data, error } = await client.rpc("complete_sale", {
        p_sale_id: request.id,
        p_tenant_id: request.tenantId,
        p_branch_id: request.branchId,
        p_lines: request.lines,
        p_payments: request.payments,
      });
      if (error) {
        if (error.code) {
          serverRejected = true;
          setPendingSale(null);
        }
        throw new Error(error.message);
      }
      if (data !== request.id) {
        throw new Error("The server returned an unexpected sale identifier.");
      }
      setSaleMessage(
        `Sale ${request.id} completed for ${formatAmount(
          total,
          request.currencyCode,
        )}.`,
      );
      setPendingSale(null);
      setCart([]);
      setReloadCount((count) => count + 1);
    } catch (error) {
      setSaleError(
        serverRejected
          ? `The sale was rejected; no changes were saved. Correct the cart and try again. ${
              error instanceof Error ? error.message : "Checkout failed."
            }`
          : `The sale was not confirmed. Retry will reuse the same sale id. ${
              error instanceof Error ? error.message : "Checkout failed."
            }`,
      );
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  }

  async function startMomoPayment() {
    if (submissionInFlight.current) return;
    setSaleError("");
    setSaleMessage("");
    if (currencyCode !== "GHS") {
      setSaleError("MTN Ghana Mobile Money is available only for GHS sales.");
      return;
    }
    if (pendingMomoState !== "ready" || pendingMomoPayments.length > 0) {
      setSaleError("Check or resolve the pending MTN payment before starting another.");
      return;
    }
    if (!momoPhone.trim()) {
      setSaleError("Enter the Ghana mobile number that should receive the prompt.");
      return;
    }
    if (!navigator.onLine || loadState !== "ready") {
      setSaleError("Reconnect and refresh inventory before requesting payment.");
      return;
    }
    if (cart.length === 0) {
      setSaleError("Add at least one product to the sale.");
      return;
    }

    const request =
      momoDraft ??
      ({
        id: crypto.randomUUID(),
        tenantId,
        branchId,
        lines: cart.map((line) => ({
          product_id: line.product_id,
          quantity: line.quantity.toFixed(3),
        })),
        msisdn: momoPhone,
      } satisfies MomoDraft);
    submissionInFlight.current = true;
    setMomoDraft(request);
    setSubmitting(true);
    try {
      const { data, error } = await client.functions.invoke("mtn-momo", {
        body: {
          action: "start",
          saleId: request.id,
          tenantId: request.tenantId,
          branchId: request.branchId,
          lines: request.lines,
          msisdn: request.msisdn,
        },
      });
      if (error) throw new Error(error.message);
      if (
        !data ||
        typeof data !== "object" ||
        data.saleId !== request.id ||
        !["PENDING", "SUCCESSFUL", "FAILED"].includes(data.status)
      ) {
        throw new Error("The Mobile Money service returned an invalid response.");
      }

      if (data.status === "SUCCESSFUL") {
        setMomoDraft(null);
        setSaleMessage(
          `Sale ${data.saleId} completed for ${formatAmount(
            Number(data.amount ?? total),
            data.currencyCode === "GHS" ? data.currencyCode : currencyCode,
          )}.`,
        );
        setCart([]);
        setReloadCount((count) => count + 1);
        return;
      }
      if (data.status === "FAILED") {
        setMomoDraft(null);
        setSaleError(
          "MTN did not complete the payment. The stock reservation was released; you can try again.",
        );
        return;
      }
      if (
        typeof data.referenceId !== "string" ||
        typeof data.amount !== "string" ||
        data.currencyCode !== "GHS" ||
        !["accepted", "created", "unknown"].includes(data.requestState) ||
        !Number.isFinite(Number(data.amount)) ||
        Number(data.amount) <= 0
      ) {
        throw new Error("The pending Mobile Money response was incomplete.");
      }
      setMomoDraft(null);
      setPendingMomoPayments((current) => [
        {
          referenceId: data.referenceId,
          saleId: data.saleId,
          tenantId: request.tenantId,
          branchId: request.branchId,
          amount: data.amount,
          currencyCode: data.currencyCode,
          requestState: data.requestState,
          lines: request.lines,
        },
        ...current.filter(
          (payment) => payment.referenceId !== data.referenceId,
        ),
      ]);
      setSaleMessage(
        data.requestState === "accepted"
          ? `Approve the ${formatAmount(
              Number(data.amount),
              data.currencyCode,
            )} MTN prompt on the phone, then check payment status.`
          : "MTN request acknowledgement is uncertain. Check its status before starting any new payment.",
      );
    } catch (error) {
      setSaleError(
        `The request may have reached MTN. Retry the same payment safely to recover its reference. ${
          error instanceof Error ? error.message : "Payment request failed."
        }`,
      );
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  }

  async function retryPendingMomoRequest(payment: PendingMomoPayment) {
    if (submissionInFlight.current) return;
    setSaleError("");
    setSaleMessage("");
    if (!momoPhone.trim()) {
      setSaleError("Enter the Ghana mobile number that should receive the prompt.");
      return;
    }
    submissionInFlight.current = true;
    setSubmitting(true);
    try {
      const { data, error } = await client.functions.invoke("mtn-momo", {
        body: {
          action: "start",
          saleId: payment.saleId,
          tenantId: payment.tenantId,
          branchId: payment.branchId,
          lines: payment.lines,
          msisdn: momoPhone,
        },
      });
      if (error) throw new Error(error.message);
      if (
        !data ||
        typeof data !== "object" ||
        data.saleId !== payment.saleId ||
        !["PENDING", "SUCCESSFUL", "FAILED"].includes(data.status)
      ) {
        throw new Error("The Mobile Money service returned an invalid response.");
      }

      if (data.status === "PENDING") {
        if (!["accepted", "created", "unknown"].includes(data.requestState)) {
          throw new Error("The payment request state was invalid.");
        }
        setPendingMomoPayments((current) =>
          current.map((item) =>
            item.referenceId === payment.referenceId
              ? { ...item, requestState: data.requestState }
              : item,
          ),
        );
        setSaleMessage(
          data.requestState === "accepted"
            ? "The MTN prompt was sent. Approve it, then check payment status."
            : "MTN acknowledgement is uncertain. Check status before retrying.",
        );
        return;
      }

      setPendingMomoPayments((current) =>
        current.filter((item) => item.referenceId !== payment.referenceId),
      );
      setReloadCount((count) => count + 1);
      if (data.status === "SUCCESSFUL") {
        setSaleMessage(
          `Sale ${payment.saleId} completed for ${formatAmount(
            Number(payment.amount),
            payment.currencyCode,
          )}.`,
        );
        setCart([]);
      } else {
        setSaleError(
          "MTN rejected the payment request. The stock reservation was released.",
        );
      }
    } catch (error) {
      setSaleError(
        `The payment remains pending. Retry with the same reference after checking its status. ${
          error instanceof Error ? error.message : "Payment retry failed."
        }`,
      );
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  }

  async function checkMomoPayment(payment: PendingMomoPayment) {
    if (submissionInFlight.current) return;
    setSaleError("");
    setSaleMessage("");
    submissionInFlight.current = true;
    setSubmitting(true);
    try {
      const { data, error } = await client.functions.invoke("mtn-momo", {
        body: { action: "status", referenceId: payment.referenceId },
      });
      if (error) throw new Error(error.message);
      if (
        !data ||
        typeof data !== "object" ||
        data.saleId !== payment.saleId ||
        !["PENDING", "SUCCESSFUL", "FAILED"].includes(data.status)
      ) {
        throw new Error("The payment status response was invalid.");
      }
      if (data.status === "PENDING") {
        setSaleMessage("MTN still reports this payment as pending.");
        return;
      }

      setPendingMomoPayments((current) =>
        current.filter((item) => item.referenceId !== payment.referenceId),
      );
      setReloadCount((count) => count + 1);
      if (data.status === "SUCCESSFUL") {
        setSaleMessage(
          `Sale ${payment.saleId} completed for ${formatAmount(
            Number(payment.amount),
            payment.currencyCode,
          )}.`,
        );
        setCart([]);
      } else {
        setSaleError(
          "MTN declined the payment. The stock reservation was released; you can start a new sale.",
        );
      }
    } catch (error) {
      setSaleError(
        `Payment status could not be confirmed. The sale remains pending. ${
          error instanceof Error ? error.message : "Status check failed."
        }`,
      );
    } finally {
      submissionInFlight.current = false;
      setSubmitting(false);
    }
  }

  return (
    <section className="sale-checkout" aria-label="Point of sale checkout">
      <div className="sale-checkout-heading">
        <div>
          <div className="auth-kicker">MILESTONE M3 · CHECKOUT</div>
          <h2>New {paymentMethod === "cash" ? "cash" : "Mobile Money"} sale</h2>
          <p>Prices and stock are rechecked in the server transaction.</p>
        </div>
        <button
          className="catalog-refresh"
          disabled={!isOnline || submitting}
          onClick={() => setReloadCount((count) => count + 1)}
          type="button"
        >
          Refresh products
        </button>
      </div>

      {!isOnline && (
        <p className="offline-data-note" role="status">
          Offline checkout is not enabled yet. No sale has been recorded.
        </p>
      )}
      {!canCheckout && (
        <p className="auth-error" role="alert">
          Your role does not have permission to complete sales.
        </p>
      )}
      {saleError && <p className="auth-error" role="alert">{saleError}</p>}
      {saleMessage && <p className="auth-message" role="status">{saleMessage}</p>}
      {pendingMomoState === "loading" && (
        <p className="auth-loading" role="status">
          Checking for pending Mobile Money payments…
        </p>
      )}
      {pendingMomoState === "error" && (
        <p className="auth-error" role="alert">
          {pendingMomoError || "Pending Mobile Money status is unavailable."}
          {" "}Refresh to safely resume checkout.
        </p>
      )}

      <div className="sale-checkout-grid">
        <div className="sale-product-panel">
          <label className="workspace-field-label" htmlFor="sale-product-search">
            FIND A PRODUCT BY NAME OR SKU
          </label>
          <input
            autoComplete="off"
            className="sale-product-search"
            disabled={cartLocked || loadState !== "ready"}
            id="sale-product-search"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search products"
            value={search}
          />
          {loadState === "loading" ? (
            <div className="auth-loading" role="status">Loading branch products…</div>
          ) : loadState === "error" ? (
            <>
              <p className="auth-error" role="alert">{loadError}</p>
              <button
                className="auth-button"
                disabled={!isOnline}
                onClick={() => setReloadCount((count) => count + 1)}
                type="button"
              >
                Retry inventory
              </button>
            </>
          ) : filteredInventory.length === 0 ? (
            <p className="branch-empty">
              {inventory.length === 0
                ? "No active products are available at this branch."
                : "No matching in-stock products."}
            </p>
          ) : (
            <div className="sale-product-list">
              {filteredInventory.map((item) => (
                <article className="sale-product" key={item.product_id}>
                  <div>
                    <strong>{item.name}</strong>
                    <small>{item.sku} · {item.quantity_on_hand} in stock</small>
                  </div>
                  <div className="sale-product-action">
                    <span>{formatAmount(Number(item.unit_price), currencyCode)}</span>
                    <button
                      aria-label={`Add ${item.name} to sale`}
                      className="sale-add-button"
                      disabled={cartLocked}
                      onClick={() => addToCart(item)}
                      type="button"
                    >
                      Add
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="sale-cart-panel">
          <h3>Current sale</h3>
          {cart.length === 0 ? (
            <p className="branch-empty">Add products to begin checkout.</p>
          ) : (
            <div className="sale-cart-lines">
              {cart.map((line) => (
                <div className="sale-cart-line" key={line.product_id}>
                  <div>
                    <strong>{line.name}</strong>
                    <small>{formatAmount(Number(line.unit_price), currencyCode)} each</small>
                  </div>
                  <input
                    aria-label={`Quantity for ${line.name}`}
                    disabled={cartLocked}
                    max={Number(line.quantity_on_hand)}
                    min="0"
                    onChange={(event) =>
                      updateQuantity(line.product_id, Number(event.target.value))
                    }
                    step="0.001"
                    type="number"
                    value={line.quantity}
                  />
                  <strong>{formatAmount(lineTotal(line), currencyCode)}</strong>
                </div>
              ))}
            </div>
          )}
          <div className="sale-total-row">
            <span>Total · {paymentMethod === "cash" ? "cash" : "MTN Ghana MoMo"}</span>
            <strong>{formatAmount(total, currencyCode)}</strong>
          </div>
          <label className="workspace-field-label" htmlFor="sale-payment-method">
            PAYMENT METHOD
          </label>
          <select
            className="workspace-switch-select"
            disabled={cartLocked || pendingMomoState !== "ready"}
            id="sale-payment-method"
            onChange={(event) => {
              const value = event.target.value;
              if (value === "cash" || value === "mobile_money") {
                setPaymentMethod(value);
              }
            }}
            value={paymentMethod}
          >
            <option value="cash">Cash</option>
            <option disabled={currencyCode !== "GHS"} value="mobile_money">
              MTN Ghana Mobile Money
            </option>
          </select>
          {paymentMethod === "mobile_money" && (
            <>
              <label className="workspace-field-label" htmlFor="momo-phone">
                GHANA MOBILE NUMBER
              </label>
              <input
                autoComplete="tel"
                className="sale-product-search"
                disabled={cartLocked}
                id="momo-phone"
                onChange={(event) => setMomoPhone(event.target.value)}
                placeholder="024 123 4567"
                type="tel"
                value={momoPhone}
              />
              <p className="sale-checkout-note">
                A payment prompt will be sent to this number. The sale completes
                only after MTN confirms the exact amount.
              </p>
            </>
          )}
          {pendingMomoPayments.length > 0 && (
            <div className="sale-pending-payments" aria-live="polite">
              <h4>Pending MTN payments</h4>
              {pendingMomoPayments.map((payment) => (
                <div key={payment.referenceId}>
                  <span>
                    {formatAmount(Number(payment.amount), payment.currencyCode)}
                    {" · "}{payment.saleId.slice(0, 8)}
                  </span>
                  {payment.requestState === "created" ? (
                    <>
                      <input
                        aria-label="Ghana mobile number for resending pending MTN request"
                        autoComplete="tel"
                        className="sale-product-search"
                        disabled={submitting || !isOnline}
                        onChange={(event) => setMomoPhone(event.target.value)}
                        placeholder="024 123 4567"
                        type="tel"
                        value={momoPhone}
                      />
                      <button
                        className="outline-button"
                        disabled={submitting || !isOnline}
                        onClick={() => void retryPendingMomoRequest(payment)}
                        type="button"
                      >
                        {submitting ? "Resending…" : "Resume request"}
                      </button>
                    </>
                  ) : (
                    <button
                      className="outline-button"
                      disabled={submitting || !isOnline}
                      onClick={() => void checkMomoPayment(payment)}
                      type="button"
                    >
                      {submitting ? "Checking…" : "Check status"}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
          {paymentMethod === "mobile_money" &&
            pendingMomoPayments.length > 0 && (
              <p className="sale-checkout-note" role="status">
                Resolve the pending MTN payment before requesting another.
                Cash sales remain available against the reserved stock balance.
              </p>
            )}
          <button
            className="auth-button sale-complete-button"
            disabled={!canSubmit}
            onClick={() =>
              void (paymentMethod === "cash"
                ? completeSale()
                : startMomoPayment())
            }
            type="button"
          >
            {submitting
              ? paymentMethod === "cash"
                ? "Completing sale…"
                : "Requesting MTN payment…"
              : pendingSale
                ? "Retry same sale"
                : momoDraft
                  ? "Retry same payment"
                  : paymentMethod === "cash"
                    ? "Complete cash sale"
                    : "Request MTN payment"}
          </button>
          <p className="sale-checkout-note">
            Cash and verified MTN Ghana Mobile Money are available online.
            Split payments, discounts, receipts, and offline sale sync are not
            enabled yet.
          </p>
        </div>
      </div>
    </section>
  );
}
