import { useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";

type InventoryItem = {
  product_id: string;
  sku: string;
  name: string;
  unit_price: number | string;
  quantity_on_hand: number | string;
};

function formatAmount(value: number | string, currencyCode: string) {
  const amount = Number(value);
  const formatted = Number.isFinite(amount)
    ? new Intl.NumberFormat(undefined, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      }).format(amount)
    : String(value);
  return `${currencyCode} ${formatted}`;
}

function formatQuantity(value: number | string) {
  const quantity = Number(value);
  return Number.isFinite(quantity)
    ? new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 }).format(
        quantity,
      )
    : String(value);
}

export function BranchCatalog({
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
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadError, setLoadError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [productError, setProductError] = useState("");
  const [productMessage, setProductMessage] = useState("");
  const [adjustingProduct, setAdjustingProduct] = useState<string | null>(null);
  const [adjustmentError, setAdjustmentError] = useState("");
  const [priceProduct, setPriceProduct] = useState<string | null>(null);
  const [priceError, setPriceError] = useState("");
  const [priceMessage, setPriceMessage] = useState("");
  const isOnline = useNetworkStatus();
  const canManageProducts = ["owner", "admin", "manager", "stock_clerk"].includes(
    role,
  );
  const canManagePrices = ["owner", "admin", "manager"].includes(role);
  const canWrite = isOnline && loadState === "ready";

  useEffect(() => {
    let active = true;
    setLoadState("loading");
    setLoadError("");

    async function loadInventory() {
      if (!navigator.onLine) {
        setLoadError(
          "You’re offline. Branch inventory is not saved locally; reconnect to load it.",
        );
        setLoadState("error");
        return;
      }

      try {
        const { data, error } = await client.rpc("get_branch_inventory", {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
        });

        if (error) throw new Error(error.message);
        if (!active) return;
        setInventory((data ?? []) as InventoryItem[]);
        setLoadState("ready");
      } catch (error) {
        if (!active) return;
        setLoadError(
          !navigator.onLine
            ? "You’re offline. Branch inventory is not saved locally; reconnect to load it."
            : error instanceof Error
              ? error.message
              : "Unable to load branch inventory.",
        );
        setLoadState("error");
      }
    }

    void loadInventory();
    return () => {
      active = false;
    };
  }, [branchId, client, reloadCount, tenantId]);

  async function createProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProductError("");
    setProductMessage("");
    if (!canWrite) {
      setProductError("Reconnect and load live inventory before making changes.");
      return;
    }

    const formData = new FormData(event.currentTarget);
    const form = event.currentTarget;
    const sku = String(formData.get("sku") ?? "").trim();
    const name = String(formData.get("name") ?? "").trim();
    const priceValue = String(formData.get("unit-price") ?? "0").trim();
    const unitPrice = Number(priceValue);

    if (!sku || !name || !Number.isFinite(unitPrice) || unitPrice < 0) {
      setProductError("Enter a SKU, product name, and valid non-negative price.");
      return;
    }

    setCreatingProduct(true);
    try {
      const { error } = await client.rpc("create_catalog_product", {
        p_tenant_id: tenantId,
        p_sku: sku,
        p_name: name,
        p_unit_price: canManagePrices ? unitPrice : 0,
        p_description: String(formData.get("description") ?? "").trim() || null,
      });

      if (error) throw new Error(error.message);
      form.reset();
      setProductMessage("Product added to this business catalog.");
      setReloadCount((count) => count + 1);
    } catch (error) {
      setProductError(
        error instanceof Error ? error.message : "Unable to create product.",
      );
    } finally {
      setCreatingProduct(false);
    }
  }

  async function adjustStock(
    event: FormEvent<HTMLFormElement>,
    productId: string,
  ) {
    event.preventDefault();
    setAdjustmentError("");
    if (!canWrite) {
      setAdjustmentError("Reconnect and load live inventory before making changes.");
      return;
    }

    const form = event.currentTarget;
    const formData = new FormData(form);
    const quantityDelta = Number(formData.get("quantity-delta"));
    const reason = String(formData.get("reason") ?? "");

    if (!Number.isFinite(quantityDelta) || quantityDelta === 0) {
      setAdjustmentError("Enter a non-zero stock change.");
      return;
    }

    setAdjustingProduct(productId);
    try {
      const { error } = await client.rpc("adjust_stock", {
        p_event_id: crypto.randomUUID(),
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_product_id: productId,
        p_quantity_delta: quantityDelta,
        p_reason: reason,
      });

      if (error) throw new Error(error.message);
      form.reset();
      setReloadCount((count) => count + 1);
    } catch (error) {
      setAdjustmentError(
        error instanceof Error
          ? error.message
          : "Unable to adjust stock. Refresh inventory before trying again.",
      );
      setReloadCount((count) => count + 1);
    } finally {
      setAdjustingProduct(null);
    }
  }

  async function updatePrice(
    event: FormEvent<HTMLFormElement>,
    productId: string,
  ) {
    event.preventDefault();
    setPriceError("");
    setPriceMessage("");
    if (!canWrite) {
      setPriceError("Reconnect and load live inventory before making changes.");
      return;
    }

    const formData = new FormData(event.currentTarget);
    const unitPrice = Number(formData.get("unit-price"));

    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      setPriceError("Enter a valid non-negative price.");
      return;
    }

    setPriceProduct(productId);
    try {
      const { error } = await client.rpc("set_product_price", {
        p_tenant_id: tenantId,
        p_product_id: productId,
        p_unit_price: unitPrice,
      });

      if (error) throw new Error(error.message);
      setPriceMessage("Product price updated.");
      setReloadCount((count) => count + 1);
    } catch (error) {
      setPriceError(
        error instanceof Error ? error.message : "Unable to update product price.",
      );
    } finally {
      setPriceProduct(null);
    }
  }

  return (
    <section className="branch-catalog" aria-label="Branch catalog and stock">
      <div className="branch-catalog-heading">
        <div>
          <div className="auth-kicker">CATALOG & INVENTORY</div>
          <h2>Products at this branch</h2>
        </div>
        <button
          className="catalog-refresh"
          disabled={!isOnline}
          onClick={() => setReloadCount((count) => count + 1)}
          type="button"
        >
          Refresh
        </button>
      </div>

      {!isOnline && (
        <p className="offline-data-note" role="status">
          {inventory.length > 0
            ? "Offline: showing inventory already loaded in this tab. It may be stale; changes are disabled."
            : "Offline: inventory is not saved locally and cannot be loaded."}
        </p>
      )}

      {canManageProducts && (
        <details className="catalog-create" open={inventory.length === 0}>
          <summary>Add a product</summary>
          <form className="auth-form catalog-form" onSubmit={createProduct}>
            <label htmlFor="catalog-sku">SKU</label>
            <input disabled={!canWrite} id="catalog-sku" maxLength={80} name="sku" required />
            <label htmlFor="catalog-name">Product name</label>
            <input disabled={!canWrite} id="catalog-name" maxLength={200} name="name" required />
            {canManagePrices && (
              <>
                <label htmlFor="catalog-price">
                  Selling price ({currencyCode})
                </label>
                <input
                  id="catalog-price"
                  disabled={!canWrite}
                  min="0"
                  name="unit-price"
                  required
                  step="0.0001"
                  type="number"
                />
              </>
            )}
            <label htmlFor="catalog-description">Description (optional)</label>
            <input disabled={!canWrite} id="catalog-description" maxLength={1000} name="description" />
            {productError && (
              <p className="auth-error" role="alert">{productError}</p>
            )}
            {productMessage && (
              <p className="auth-message" role="status">{productMessage}</p>
            )}
            <button className="auth-button" disabled={creatingProduct || !canWrite} type="submit">
              {creatingProduct ? "Adding product…" : "Add product"}
            </button>
          </form>
        </details>
      )}

      {loadState === "loading" ? (
        <div className="auth-loading" role="status">Loading inventory…</div>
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
      ) : inventory.length === 0 ? (
        <p className="branch-empty">No active products are in this catalog yet.</p>
      ) : (
        <div className="catalog-list">
          {inventory.map((item) => (
            <article className="catalog-item" key={item.product_id}>
              <div className="catalog-item-main">
                <div>
                  <strong>{item.name}</strong>
                  <small>{item.sku}</small>
                </div>
                <div className="catalog-item-values">
                  <span>{formatAmount(item.unit_price, currencyCode)}</span>
                  <strong>{formatQuantity(item.quantity_on_hand)} in stock</strong>
                </div>
              </div>
              {canManagePrices && (
                <details className="catalog-item-action">
                  <summary>Update price</summary>
                  <form
                    className="catalog-inline-form"
                    onSubmit={(event) => updatePrice(event, item.product_id)}
                  >
                    <label htmlFor={`price-${item.product_id}`}>
                      New price ({currencyCode})
                    </label>
                    <input
                      defaultValue={Number(item.unit_price)}
                      disabled={!canWrite}
                      id={`price-${item.product_id}`}
                      min="0"
                      name="unit-price"
                      required
                      step="0.0001"
                      type="number"
                    />
                    {priceError && (
                      <p className="auth-error" role="alert">{priceError}</p>
                    )}
                    {priceMessage && (
                      <p className="auth-message" role="status">{priceMessage}</p>
                    )}
                    <button
                      className="auth-button"
                      disabled={priceProduct === item.product_id || !canWrite}
                      type="submit"
                    >
                      {priceProduct === item.product_id ? "Saving…" : "Save price"}
                    </button>
                  </form>
                </details>
              )}
              {canManageProducts && (
                <details className="catalog-item-action">
                  <summary>Adjust stock</summary>
                  <form
                    className="catalog-inline-form"
                    onSubmit={(event) => adjustStock(event, item.product_id)}
                  >
                    <label htmlFor={`stock-delta-${item.product_id}`}>
                      Quantity change (+ receive, − remove)
                    </label>
                    <input
                      id={`stock-delta-${item.product_id}`}
                      disabled={!canWrite}
                      name="quantity-delta"
                      required
                      step="0.001"
                      type="number"
                    />
                    <label htmlFor={`stock-reason-${item.product_id}`}>Reason</label>
                    <select
                      className="catalog-select"
                      disabled={!canWrite}
                      id={`stock-reason-${item.product_id}`}
                      name="reason"
                      required
                    >
                      <option value="receipt">Stock received</option>
                      <option value="opening_balance">Opening balance</option>
                      <option value="correction">Count correction</option>
                      <option value="damage">Damaged stock</option>
                      <option value="return">Customer return</option>
                    </select>
                    {adjustmentError && (
                      <p className="auth-error" role="alert">{adjustmentError}</p>
                    )}
                    <button
                      className="auth-button"
                      disabled={adjustingProduct !== null || !canWrite}
                      type="submit"
                    >
                      {adjustingProduct === item.product_id
                        ? "Saving adjustment…"
                        : "Save adjustment"}
                    </button>
                  </form>
                </details>
              )}
            </article>
          ))}
        </div>
      )}
      {!canManageProducts && (
        <p className="live-data-note">
          Your role can view this catalog but cannot create products or adjust stock.
        </p>
      )}
      <p className="live-data-note">
        Inventory is calculated from the branch’s append-only stock ledger.
      </p>
    </section>
  );
}
