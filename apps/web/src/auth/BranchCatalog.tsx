import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { EncryptedOfflineStore } from "../../../../packages/sync/src/encryptedOfflineStore.mjs";
import { StockAdjustmentOutbox } from "../../../../packages/sync/src/stockAdjustmentOutbox.mjs";
import {
  ensureRegisteredDevice,
  getCachedDeviceRegistration,
} from "../lib/registeredDevice";
import { useNetworkStatus } from "../lib/useNetworkStatus";

type InventoryItem = {
  product_id: string;
  sku: string;
  name: string;
  unit_price: number | string;
  quantity_on_hand: number | string;
};

type BrowserDeviceRegistration = {
  userId: string;
  tenantId: string;
  branchId: string;
  deviceId: string;
  deviceKey: string;
  lastSequence: number;
  status: "active" | "revoked";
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

function parseInventorySnapshot(value: unknown): InventoryItem[] {
  if (!Array.isArray(value)) {
    throw new Error("The encrypted inventory snapshot has an invalid shape.");
  }

  return value.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      typeof item.product_id !== "string" ||
      typeof item.sku !== "string" ||
      typeof item.name !== "string" ||
      !["number", "string"].includes(typeof item.unit_price) ||
      !["number", "string"].includes(typeof item.quantity_on_hand)
    ) {
      throw new Error("The encrypted inventory snapshot contains an invalid item.");
    }
    return {
      product_id: item.product_id,
      sku: item.sku,
      name: item.name,
      unit_price: item.unit_price,
      quantity_on_hand: item.quantity_on_hand,
    };
  });
}

export function BranchCatalog({
  client,
  localVault,
  userId,
  tenantId,
  branchId,
  currencyCode,
  role,
  startCreate = false,
}: {
  client: SupabaseClient;
  localVault: EncryptedSessionStorage;
  userId: string;
  tenantId: string;
  branchId: string;
  currencyCode: string;
  role: string;
  startCreate?: boolean;
}) {
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadError, setLoadError] = useState("");
  const [cacheWarning, setCacheWarning] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [creatingProduct, setCreatingProduct] = useState(false);
  const [productError, setProductError] = useState("");
  const [productMessage, setProductMessage] = useState("");
  const [adjustingProduct, setAdjustingProduct] = useState<string | null>(null);
  const [adjustmentError, setAdjustmentError] = useState("");
  const [adjustmentMessage, setAdjustmentMessage] = useState("");
  const [syncError, setSyncError] = useState("");
  const [syncMessage, setSyncMessage] = useState("");
  const [deviceError, setDeviceError] = useState("");
  const [deviceRegistration, setDeviceRegistration] =
    useState<BrowserDeviceRegistration | null>(null);
  const handledConflictIds = useRef(new Set<string>());
  const [priceProduct, setPriceProduct] = useState<string | null>(null);
  const [priceError, setPriceError] = useState("");
  const [priceMessage, setPriceMessage] = useState("");
  const isOnline = useNetworkStatus();
  const offlineStore = useMemo(
    () => new EncryptedOfflineStore({ vault: localVault }),
    [localVault],
  );
  const scope = useMemo(
    () => ({
      tenantId,
      branchId,
      deviceId: localVault.deviceId,
    }),
    [branchId, localVault.deviceId, tenantId],
  );
  const lockManager =
    typeof navigator === "undefined" ? undefined : navigator.locks;
  const currentDeviceRegistration =
    deviceRegistration?.userId === userId &&
    deviceRegistration.tenantId === tenantId &&
    deviceRegistration.branchId === branchId
      ? deviceRegistration
      : null;
  const outbox = useMemo(() => {
    if (!currentDeviceRegistration) return null;
    return new StockAdjustmentOutbox({
      store: offlineStore,
      scope,
      deviceId: currentDeviceRegistration.deviceId,
      lastServerSequence: currentDeviceRegistration.lastSequence,
      lockManager,
    });
  }, [currentDeviceRegistration, lockManager, offlineStore, scope]);
  const canManageProducts = ["owner", "admin", "manager", "stock_clerk"].includes(
    role,
  );
  const canManagePrices = ["owner", "admin", "manager"].includes(role);
  const canWrite = isOnline && loadState === "ready";
  const canAdjustStock =
    loadState === "ready" &&
    currentDeviceRegistration?.status !== "revoked" &&
    (isOnline || (outbox !== null && lockManager !== undefined));

  useEffect(() => {
    let active = true;
    setDeviceError("");

    async function prepareDevice() {
      try {
        if (!navigator.locks) {
          const cached = getCachedDeviceRegistration(userId, tenantId, branchId);
          if (!active) return;
          setDeviceRegistration(
            cached ? { ...cached, userId, tenantId, branchId } : null,
          );
          setDeviceError(
            cached
              ? "Cross-tab locking is unavailable; queued adjustments can be viewed, but stock writes and sync are disabled."
              : "Cross-tab locking is unavailable; this browser cannot safely register or sync stock adjustments.",
          );
          return;
        }

        if (!navigator.onLine) {
          const cached = getCachedDeviceRegistration(userId, tenantId, branchId);
          if (!active) return;
          setDeviceRegistration(
            cached ? { ...cached, userId, tenantId, branchId } : null,
          );
          if (!cached) {
            setDeviceError(
              "Connect while online once to register this device before queuing stock adjustments.",
            );
          } else if (cached.status === "revoked") {
            setDeviceError(
              "This sync device is revoked. Its encrypted queued adjustments are preserved, but new stock changes are disabled.",
            );
          }
          return;
        }

        const registration = await ensureRegisteredDevice(
          client,
          userId,
          tenantId,
          branchId,
        );
        if (active) {
          setDeviceRegistration({
            ...registration,
            userId,
            tenantId,
            branchId,
          });
          if (registration.status === "revoked") {
            setDeviceError(
              "This sync device has been revoked. Its encrypted queued adjustments are preserved and cannot be sent from this device.",
            );
          }
        }
      } catch (error) {
        if (!active) return;
        setDeviceError(
          error instanceof Error
            ? error.message
            : "Unable to register this device for stock synchronization.",
        );
      }
    }

    void prepareDevice();
    return () => {
      active = false;
    };
  }, [branchId, client, isOnline, tenantId, userId]);

  async function applyPendingAdjustments(items: InventoryItem[]) {
    if (!outbox) return items;
    const pending = (await outbox.list()).filter(
      (event) => event.status === "pending",
    );
    const deltas = new Map<string, number>();
    for (const event of pending) {
      deltas.set(
        event.productId,
        (deltas.get(event.productId) ?? 0) + event.quantityDelta,
      );
    }
    return items.map((item) => ({
      ...item,
      quantity_on_hand:
        Number(item.quantity_on_hand) + (deltas.get(item.product_id) ?? 0),
    }));
  }

  useEffect(() => {
    let active = true;
    setLoadState("loading");
    setLoadError("");
    setCacheWarning("");

    async function loadCachedInventory() {
      const cached = await offlineStore.get(
        scope,
        "branch-inventory",
        "current",
      );
      if (cached === null) {
        throw new Error(
          "No encrypted inventory snapshot is available. Connect and load this branch first.",
        );
      }
      const items = await applyPendingAdjustments(
        parseInventorySnapshot(cached),
      );
      if (!active) return;
      setInventory(items);
      setLoadState("ready");
    }

    async function loadInventory() {
      if (!navigator.onLine) {
        try {
          await loadCachedInventory();
        } catch (error) {
          if (!active) return;
          setLoadError(
            error instanceof Error
              ? error.message
              : "Unable to open the encrypted inventory snapshot.",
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
        if (!active) return;
        const items = parseInventorySnapshot(data ?? []);
        const visibleItems = await applyPendingAdjustments(items);
        if (!active) return;
        setInventory(visibleItems);
        setLoadState("ready");
        try {
          await offlineStore.put(scope, "branch-inventory", "current", items);
        } catch (cacheError) {
          if (active) {
            setCacheWarning(
              cacheError instanceof Error
                ? `Live inventory loaded, but encrypted offline storage failed: ${cacheError.message}`
                : "Live inventory loaded, but encrypted offline storage failed.",
            );
          }
        }
      } catch (error) {
        if (!active) return;
        if (!navigator.onLine) {
          try {
            await loadCachedInventory();
          } catch (cacheError) {
            if (!active) return;
            setLoadError(
              cacheError instanceof Error
                ? cacheError.message
                : "Unable to open the encrypted inventory snapshot.",
            );
            setLoadState("error");
          }
        } else {
          setLoadError(
            error instanceof Error
              ? error.message
              : "Unable to load branch inventory.",
          );
          setLoadState("error");
        }
      }
    }

    void loadInventory();
    return () => {
      active = false;
    };
  }, [branchId, client, offlineStore, outbox, reloadCount, scope, tenantId]);

  useEffect(() => {
    if (!isOnline || !outbox || !lockManager || loadState !== "ready") return;
    const pendingOutbox = outbox;
    let active = true;

    async function synchronizePending() {
      try {
        const pending = await pendingOutbox.list();
        if (!active || pending.length === 0) return;
        const result = await pendingOutbox.synchronize(
          client,
          () => navigator.onLine,
        );
        if (!active) return;
        if (result.conflict) {
          setSyncError(
            `Stock adjustment ${result.conflict.eventId} needs conflict review. It remains safely encrypted on this device.`,
          );
          if (!handledConflictIds.current.has(result.conflict.eventId)) {
            handledConflictIds.current.add(result.conflict.eventId);
            setReloadCount((count) => count + 1);
          }
        } else if (result.synced > 0) {
          setAdjustmentError("");
          setSyncError("");
          setSyncMessage(
            `${result.synced} queued stock adjustment${result.synced === 1 ? "" : "s"} synced.`,
          );
          setReloadCount((count) => count + 1);
        }
      } catch (error) {
        if (!active) return;
        setSyncError(
          `Pending stock adjustments remain encrypted on this device. ${
            error instanceof Error ? error.message : "Synchronization failed."
          }`,
        );
      }
    }

    void synchronizePending();
    return () => {
      active = false;
    };
  }, [client, isOnline, loadState, lockManager, outbox]);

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
    setAdjustmentMessage("");
    setSyncError("");
    setSyncMessage("");
    if (!canAdjustStock) {
      setAdjustmentError(
        "Connect and register this device before queuing stock adjustments.",
      );
      return;
    }

    const form = event.currentTarget;
    const formData = new FormData(form);
    const quantityDelta = Number(formData.get("quantity-delta"));
    const reason = String(formData.get("reason") ?? "");

    if (
      !Number.isFinite(quantityDelta) ||
      quantityDelta === 0 ||
      Math.abs(quantityDelta) > 99999999999.999 ||
      Math.round(quantityDelta * 1000) / 1000 !== quantityDelta
    ) {
      setAdjustmentError(
        "Enter a non-zero stock change within the supported range and with at most three decimals.",
      );
      return;
    }
    if (!["opening_balance", "receipt", "correction", "damage", "return"].includes(reason)) {
      setAdjustmentError("Choose a supported stock adjustment reason.");
      return;
    }
    if (!isOnline) {
      const item = inventory.find((entry) => entry.product_id === productId);
      if (!item) {
        setAdjustmentError("The selected product is no longer available.");
        return;
      }
      if (Number(item.quantity_on_hand) + quantityDelta < 0) {
        setAdjustmentError("Stock cannot be reduced below zero.");
        return;
      }
    }

    setAdjustingProduct(productId);
    let queued = false;
    try {
      if (outbox && lockManager) {
        const event = await outbox.enqueue({
          productId,
          quantityDelta,
          reason,
        });
        queued = true;
        form.reset();

        if (!isOnline) {
          const item = inventory.find((entry) => entry.product_id === productId);
          if (!item) {
            throw new Error("The selected product is no longer available.");
          }
          const nextQuantity = Number(item.quantity_on_hand) + quantityDelta;
          setInventory((current) =>
            current.map((entry) =>
              entry.product_id === productId
                ? { ...entry, quantity_on_hand: nextQuantity }
                : entry,
            ),
          );
          setAdjustmentMessage(
            `Adjustment ${event.eventId} is encrypted and queued for sync when online.`,
          );
          return;
        }

        const result = await outbox.synchronize(
          client,
          () => navigator.onLine,
        );
        if (result.conflict) {
          handledConflictIds.current.add(result.conflict.eventId);
          setSyncError(
            `Stock adjustment ${event.eventId} conflicts with server state and remains encrypted on this device.`,
          );
          setAdjustmentError(
            `Adjustment ${event.eventId} was not accepted (${result.conflict.conflictType ?? "server conflict"}). The encrypted conflict is retained for review.`,
          );
          setReloadCount((count) => count + 1);
        } else if (result.synced > 0) {
          setAdjustmentMessage("Stock adjustment synced.");
          setSyncMessage("Stock adjustment synced.");
          setReloadCount((count) => count + 1);
        } else {
          setAdjustmentMessage(
            `Adjustment ${event.eventId} is encrypted and queued for sync.`,
          );
        }
        return;
      }

      if (!isOnline) {
        throw new Error(
          "Offline stock adjustments require a registered sync device and cross-tab locking.",
        );
      }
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
      setAdjustmentMessage("Stock adjustment saved.");
      setReloadCount((count) => count + 1);
    } catch (error) {
      setAdjustmentError(
        queued
          ? `Adjustment is encrypted and remains queued for synchronization. ${
              error instanceof Error ? error.message : "Synchronization failed."
            }`
          : error instanceof Error
            ? error.message
            : "Unable to adjust stock. Refresh inventory before trying again.",
      );
      if (queued) {
        setSyncError(
          `Adjustment remains encrypted and queued. ${
            error instanceof Error ? error.message : "Synchronization failed."
          }`,
        );
      }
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
            ? currentDeviceRegistration?.status === "revoked"
              ? "Offline: this device was revoked. Its encrypted queued adjustments are preserved, but new stock changes are disabled."
              : outbox && lockManager
              ? "Offline: showing the encrypted inventory snapshot. Stock adjustments are queued locally and will sync when reconnected."
              : outbox
                ? "Offline: showing the encrypted inventory snapshot and saved adjustments. This browser cannot safely queue or sync further stock changes."
                : "Offline: showing the encrypted inventory snapshot for this branch. It may be stale; stock changes are disabled."
            : "Offline: no encrypted inventory snapshot is available for this branch."}
        </p>
      )}
      {deviceError && (
        <p className="auth-error" role="alert">{deviceError}</p>
      )}
      {syncError && (
        <p className="auth-error" role="alert">{syncError}</p>
      )}
      {syncMessage && (
        <p className="auth-message" role="status">{syncMessage}</p>
      )}
      {cacheWarning && (
        <p className="offline-data-note" role="status">{cacheWarning}</p>
      )}

      {canManageProducts && (
        <details
          className="catalog-create"
          open={startCreate || inventory.length === 0}
        >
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
                  <strong className={`catalog-stock-badge ${Number(item.quantity_on_hand) <= 5 ? "catalog-stock-low" : ""}`}>
                    {Number(item.quantity_on_hand) <= 5 ? "Low stock" : "In stock"} · {formatQuantity(item.quantity_on_hand)}
                  </strong>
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
                      disabled={!canAdjustStock}
                      name="quantity-delta"
                      required
                      step="0.001"
                      type="number"
                    />
                    <label htmlFor={`stock-reason-${item.product_id}`}>Reason</label>
                    <select
                      className="catalog-select"
                      disabled={!canAdjustStock}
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
                    {adjustmentMessage && (
                      <p className="auth-message" role="status">{adjustmentMessage}</p>
                    )}
                    <button
                      className="auth-button"
                      disabled={adjustingProduct !== null || !canAdjustStock}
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
