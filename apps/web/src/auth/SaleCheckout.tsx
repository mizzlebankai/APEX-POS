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
  const cartLocked = submitting || pendingSale !== null;
  const canSubmit =
    canCheckout &&
    isOnline &&
    loadState === "ready" &&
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

  return (
    <section className="sale-checkout" aria-label="Point of sale checkout">
      <div className="sale-checkout-heading">
        <div>
          <div className="auth-kicker">MILESTONE M3 · CHECKOUT</div>
          <h2>New cash sale</h2>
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
            <span>Total · cash</span>
            <strong>{formatAmount(total, currencyCode)}</strong>
          </div>
          <button
            className="auth-button sale-complete-button"
            disabled={!canSubmit}
            onClick={() => void completeSale()}
            type="button"
          >
            {submitting
              ? "Completing sale…"
              : pendingSale
                ? "Retry same sale"
                : "Complete cash sale"}
          </button>
          <p className="sale-checkout-note">
            Cash only in this first slice. Mobile Money verification, split
            payments, discounts, and offline sale sync are not enabled yet.
          </p>
        </div>
      </div>
    </section>
  );
}
