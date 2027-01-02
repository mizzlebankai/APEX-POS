import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { EncryptedOfflineStore } from "../../../../packages/sync/src/encryptedOfflineStore.mjs";
import { StockAdjustmentOutbox } from "../../../../packages/sync/src/stockAdjustmentOutbox.mjs";
import { BootstrapIcon } from "../components/BootstrapIcon";
import {
  ensureRegisteredDevice,
  getCachedDeviceRegistration,
} from "../lib/registeredDevice";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Button, Chip, Drawer } from "../components/M3Primitives";
import {
  formatBaseStock,
  parseMixedInventoryItem,
  type MixedInventoryItem,
} from "../lib/mixedUnits";

type InventoryItem = MixedInventoryItem;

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

function parseInventorySnapshot(value: unknown): InventoryItem[] {
  if (!Array.isArray(value)) {
    throw new Error("The encrypted inventory snapshot has an invalid shape.");
  }

  return value.map(parseMixedInventoryItem);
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
  const [createDrawerOpen, setCreateDrawerOpen] = useState(startCreate);
  const [unitsProductId, setUnitsProductId] = useState<string | null>(null);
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
  const [stocktakeProduct, setStocktakeProduct] = useState<string | null>(null);
  const [stocktakeError, setStocktakeError] = useState("");
  const [stocktakeMessage, setStocktakeMessage] = useState("");
  const [stocktakeCounts, setStocktakeCounts] = useState<
    Record<string, { unitId: string; packs: string; singles: string }>
  >({});
  const [priceError, setPriceError] = useState("");
  const [priceMessage, setPriceMessage] = useState("");
  const isOnline = useNetworkStatus();
  useEffect(() => {
    if (startCreate) setCreateDrawerOpen(true);
  }, [startCreate]);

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
        const { data, error } = await client.rpc("get_branch_inventory_units", {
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
    const baseUnitName = String(formData.get("base-unit-name") ?? "").trim();
    const baseUnitShort = String(formData.get("base-unit-short") ?? "").trim();
    const reorderLevel = Number(formData.get("reorder-level"));
    const hasPack = formData.get("has-pack") === "on";
    const hasSingle = formData.get("has-single") === "on";
    const defaultUnit = String(formData.get("default-unit") ?? "single");
    const packName = String(formData.get("pack-name") ?? "").trim();
    const packFactor = Number(formData.get("pack-factor"));
    const packPrice = Number(formData.get("pack-price"));

    if (
      !sku ||
      !name ||
      !baseUnitName ||
      !baseUnitShort ||
      !Number.isSafeInteger(reorderLevel) ||
      reorderLevel < 0 ||
      !Number.isFinite(unitPrice) ||
      unitPrice < 0 ||
      (hasPack &&
        (!packName ||
          !Number.isSafeInteger(packFactor) ||
          packFactor < 2 ||
          !Number.isFinite(packPrice) ||
          packPrice < 0)) ||
      (!hasSingle && !hasPack) ||
      (defaultUnit === "single" && !hasSingle) ||
      (defaultUnit === "pack" && !hasPack)
    ) {
      setProductError(
        "Enter valid product, base-unit, reorder and selling-unit details.",
      );
      return;
    }

    setCreatingProduct(true);
    try {
      const units = [
        {
          unit_role: "single",
          unit_name: baseUnitName,
          conversion_factor: 1,
          price: canManagePrices ? unitPrice : 0,
          barcode: null,
          is_default: defaultUnit === "single",
          allow_sale: hasSingle,
          position: 0,
        },
        ...(hasPack
          ? [
              {
                unit_role: "pack",
                unit_name: packName,
                conversion_factor: packFactor,
                price: canManagePrices ? packPrice : 0,
                barcode:
                  String(formData.get("pack-barcode") ?? "").trim() || null,
                is_default: defaultUnit === "pack",
                allow_sale: true,
                position: 1,
              },
            ]
          : []),
      ];
      const { error } = await client.rpc("create_catalog_product_with_units", {
        p_tenant_id: tenantId,
        p_sku: sku,
        p_name: name,
        p_unit_price: canManagePrices ? unitPrice : 0,
        p_description: String(formData.get("description") ?? "").trim() || null,
        p_base_unit_name: baseUnitName,
        p_base_unit_short: baseUnitShort,
        p_reorder_level_base: reorderLevel,
        p_allow_break_pack_sale: formData.get("allow-break-pack") === "on",
        p_units: units,
      });

      if (error) throw new Error(error.message);
      form.reset();
      setProductMessage("Product added to this business catalog.");
      setCreateDrawerOpen(false);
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
      Math.abs(quantityDelta) > 99999999999 ||
      !Number.isSafeInteger(quantityDelta)
    ) {
      setAdjustmentError(
        "Enter a non-zero whole-number change in base units.",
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
          unitSold:
            inventory.find((entry) => entry.product_id === productId)
              ?.base_unit_name ?? "unit",
          unitFactor: 1,
          unitQty: Math.abs(quantityDelta),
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
      const item = inventory.find((entry) => entry.product_id === productId);
      const { error } = await client.rpc("adjust_stock_units", {
        p_event_id: crypto.randomUUID(),
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_product_id: productId,
        p_quantity_delta_base: quantityDelta,
        p_reason: reason,
        p_unit_sold: item?.base_unit_name ?? "unit",
        p_unit_factor: 1,
        p_unit_qty: Math.abs(quantityDelta),
        p_device_id: null,
        p_device_sequence: null,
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

  async function saveProductUnits(
    event: FormEvent<HTMLFormElement>,
    item: InventoryItem,
  ) {
    event.preventDefault();
    setProductError("");
    setProductMessage("");
    if (!canWrite) {
      setProductError("Reconnect and load inventory before changing selling units.");
      return;
    }
    const formData = new FormData(event.currentTarget);
    const baseUnitName = String(formData.get("edit-base-unit-name") ?? "").trim();
    const baseUnitShort = String(formData.get("edit-base-unit-short") ?? "").trim();
    const reorderLevel = Number(formData.get("edit-reorder-level"));
    const hasSingle = formData.get("edit-has-single") === "on";
    const hasPack = formData.get("edit-has-pack") === "on";
    const defaultUnit = String(formData.get("edit-default-unit") ?? "");
    const packName = String(formData.get("edit-pack-name") ?? "").trim();
    const packFactor = Number(formData.get("edit-pack-factor"));
    const singleUnit = item.selling_units.find((unit) => unit.unit_role === "single");
    const packUnit = item.selling_units.find((unit) => unit.unit_role === "pack");
    const singlePrice = canManagePrices
      ? Number(formData.get("edit-single-price"))
      : Number(singleUnit?.price ?? 0);
    const packPrice = canManagePrices
      ? Number(formData.get("edit-pack-price"))
      : Number(packUnit?.price ?? 0);
    if (
      !baseUnitName ||
      !baseUnitShort ||
      !Number.isSafeInteger(reorderLevel) ||
      reorderLevel < 0 ||
      (!hasSingle && !hasPack) ||
      (defaultUnit === "single" && !hasSingle) ||
      (defaultUnit === "pack" && !hasPack) ||
      !Number.isFinite(singlePrice) ||
      singlePrice < 0 ||
      (hasPack &&
        (!packName ||
          !Number.isSafeInteger(packFactor) ||
          packFactor < 2 ||
          !Number.isFinite(packPrice) ||
          packPrice < 0))
    ) {
      setProductError("Enter valid base-unit and selling-unit settings.");
      return;
    }
    const units = [
      ...(hasSingle
        ? [{
            ...(singleUnit ? { id: singleUnit.id } : {}),
            unit_role: "single",
            unit_name: baseUnitName,
            conversion_factor: 1,
            price: singlePrice,
            barcode: String(formData.get("edit-single-barcode") ?? "").trim() || null,
            is_default: defaultUnit === "single",
            allow_sale: true,
            position: 0,
          }]
        : []),
      ...(hasPack
        ? [{
            ...(packUnit ? { id: packUnit.id } : {}),
            unit_role: "pack",
            unit_name: packName,
            conversion_factor: packFactor,
            price: packPrice,
            barcode: String(formData.get("edit-pack-barcode") ?? "").trim() || null,
            is_default: defaultUnit === "pack",
            allow_sale: true,
            position: 1,
          }]
        : []),
    ];
    setCreatingProduct(true);
    try {
      const { error } = await client.rpc("save_product_selling_units", {
        p_tenant_id: tenantId,
        p_product_id: item.product_id,
        p_base_unit_name: baseUnitName,
        p_base_unit_short: baseUnitShort,
        p_reorder_level_base: reorderLevel,
        p_allow_break_pack_sale:
          formData.get("edit-allow-break-pack") === "on",
        p_units: units,
      });
      if (error) throw new Error(error.message);
      setProductMessage(`Selling units updated for ${item.name}.`);
      setUnitsProductId(null);
      setReloadCount((count) => count + 1);
    } catch (error) {
      setProductError(
        error instanceof Error ? error.message : "Unable to update selling units.",
      );
    } finally {
      setCreatingProduct(false);
    }
  }

  async function recordStocktake(
    event: FormEvent<HTMLFormElement>,
    item: InventoryItem,
  ) {
    event.preventDefault();
    setStocktakeError("");
    setStocktakeMessage("");
    const formData = new FormData(event.currentTarget);
    const packUnitId = String(formData.get("stocktake-pack-unit") ?? "");
    const packQuantity = Number(formData.get("stocktake-packs") ?? 0);
    const singleQuantity = Number(formData.get("stocktake-singles"));
    if (
      !Number.isSafeInteger(packQuantity) ||
      packQuantity < 0 ||
      !Number.isSafeInteger(singleQuantity) ||
      singleQuantity < 0 ||
      (packQuantity > 0 && !packUnitId)
    ) {
      setStocktakeError("Enter whole, non-negative pack and single counts.");
      return;
    }
    setStocktakeProduct(item.product_id);
    try {
      const { error } = await client.rpc("record_stocktake", {
        p_event_id: crypto.randomUUID(),
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_product_id: item.product_id,
        p_pack_unit_id: packUnitId || null,
        p_pack_quantity: packQuantity,
        p_single_quantity: singleQuantity,
      });
      if (error) throw new Error(error.message);
      setStocktakeMessage(`Count saved: ${item.name}.`);
      setReloadCount((count) => count + 1);
    } catch (error) {
      setStocktakeError(
        error instanceof Error ? error.message : "Unable to save stocktake.",
      );
    } finally {
      setStocktakeProduct(null);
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
        <div className="catalog-summary-chips">
          <Chip icon="products" tone="primary">
            {inventory.length.toLocaleString()} products
          </Chip>
          <Chip icon="warning" tone="tertiary">
            {inventory.filter((item) => Number(item.quantity_on_hand) <= item.reorder_level_base).length.toLocaleString()} low stock
          </Chip>
        </div>
        <div className="catalog-heading-actions">
          {canManageProducts && (
            <Button
              onClick={() => {
                setProductError("");
                setProductMessage("");
                setCreateDrawerOpen(true);
              }}
              type="button"
              variant="filled"
            >
              <BootstrapIcon name="plus" /> Add product
            </Button>
          )}
        <button
          aria-label="Refresh catalog"
          className="catalog-refresh"
          disabled={!isOnline}
          onClick={() => setReloadCount((count) => count + 1)}
          type="button"
        >
          Refresh
        </button>
        </div>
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
        <Drawer
          onClose={() => setCreateDrawerOpen(false)}
          open={createDrawerOpen}
          title="Add a product"
        >
          <form className="auth-form catalog-form" onSubmit={createProduct}>
            <label htmlFor="catalog-sku">SKU</label>
            <input disabled={!canWrite} id="catalog-sku" maxLength={80} name="sku" required />
            <label htmlFor="catalog-name">Product name</label>
            <input disabled={!canWrite} id="catalog-name" maxLength={200} name="name" required />
            <fieldset className="catalog-unit-editor">
              <legend>Base unit</legend>
              <label htmlFor="catalog-base-unit">Unit name</label>
              <input
                defaultValue="piece"
                disabled={!canWrite}
                id="catalog-base-unit"
                maxLength={40}
                name="base-unit-name"
                required
              />
              <label htmlFor="catalog-base-short">Short label</label>
              <input
                defaultValue="pcs"
                disabled={!canWrite}
                id="catalog-base-short"
                maxLength={12}
                name="base-unit-short"
                required
              />
              <label htmlFor="catalog-reorder">Reorder level (base units)</label>
              <input
                defaultValue="5"
                disabled={!canWrite}
                id="catalog-reorder"
                min="0"
                name="reorder-level"
                required
                step="1"
                type="number"
              />
            </fieldset>
            {canManagePrices && (
              <>
                <label htmlFor="catalog-price">
                  Single price ({currencyCode})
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
                <label htmlFor="catalog-pack-price">
                  Pack price ({currencyCode})
                </label>
                <input
                  id="catalog-pack-price"
                  disabled={!canWrite}
                  min="0"
                  name="pack-price"
                  step="0.0001"
                  type="number"
                />
              </>
            )}
            <fieldset className="catalog-unit-editor">
              <legend>Selling units</legend>
              <label className="catalog-unit-toggle">
                <input
                  defaultChecked
                  disabled={!canWrite}
                  name="has-single"
                  type="checkbox"
                />
                Sell individual base units
              </label>
              <label className="catalog-unit-toggle">
                <input disabled={!canWrite} name="has-pack" type="checkbox" />
                Sell packs
              </label>
              <label htmlFor="catalog-pack-name">Pack name</label>
              <input
                defaultValue="Pack"
                disabled={!canWrite}
                id="catalog-pack-name"
                maxLength={60}
                name="pack-name"
              />
              <label htmlFor="catalog-pack-factor">Base units per pack</label>
              <input
                disabled={!canWrite}
                id="catalog-pack-factor"
                min="2"
                name="pack-factor"
                step="1"
                type="number"
              />
              <label htmlFor="catalog-pack-barcode">Pack barcode (optional)</label>
              <input
                disabled={!canWrite}
                id="catalog-pack-barcode"
                maxLength={128}
                name="pack-barcode"
              />
              <label htmlFor="catalog-default-unit">Default selling unit</label>
              <select
                className="catalog-select"
                disabled={!canWrite}
                defaultValue="single"
                id="catalog-default-unit"
                name="default-unit"
              >
                <option value="single">Single</option>
                <option value="pack">Pack</option>
              </select>
              <label className="catalog-unit-toggle">
                <input
                  disabled={!canWrite}
                  name="allow-break-pack"
                  type="checkbox"
                />
                Allow selling singles from sealed packs
              </label>
            </fieldset>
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
        </Drawer>
      )}
      {canManageProducts &&
        (() => {
          const item = inventory.find(
            (entry) => entry.product_id === unitsProductId,
          );
          if (!item) return null;
          const singleUnit = item.selling_units.find(
            (unit) => unit.unit_role === "single",
          );
          const packUnit = item.selling_units.find(
            (unit) => unit.unit_role === "pack",
          );
          const defaultRole =
            item.selling_units.find((unit) => unit.is_default)?.unit_role ??
            "single";
          return (
            <Drawer
              onClose={() => setUnitsProductId(null)}
              open
              title={`Selling units · ${item.name}`}
            >
              <form
                className="auth-form catalog-form"
                onSubmit={(event) => void saveProductUnits(event, item)}
              >
                <fieldset className="catalog-unit-editor">
                  <legend>Base unit and reorder point</legend>
                  <label htmlFor={`edit-base-name-${item.product_id}`}>Base unit name</label>
                  <input
                    defaultValue={item.base_unit_name}
                    id={`edit-base-name-${item.product_id}`}
                    maxLength={40}
                    name="edit-base-unit-name"
                    required
                  />
                  <label htmlFor={`edit-base-short-${item.product_id}`}>Short label</label>
                  <input
                    defaultValue={item.base_unit_short}
                    id={`edit-base-short-${item.product_id}`}
                    maxLength={12}
                    name="edit-base-unit-short"
                    required
                  />
                  <label htmlFor={`edit-reorder-${item.product_id}`}>Reorder level (base units)</label>
                  <input
                    defaultValue={item.reorder_level_base}
                    id={`edit-reorder-${item.product_id}`}
                    min="0"
                    name="edit-reorder-level"
                    required
                    step="1"
                    type="number"
                  />
                </fieldset>
                <fieldset className="catalog-unit-editor">
                  <legend>Selling unit configuration</legend>
                  <label className="catalog-unit-toggle">
                    <input
                      defaultChecked={singleUnit?.allow_sale ?? false}
                      name="edit-has-single"
                      type="checkbox"
                    />
                    Sell single base units
                  </label>
                  <label htmlFor={`edit-single-price-${item.product_id}`}>Single price ({currencyCode})</label>
                  <input
                    defaultValue={Number(singleUnit?.price ?? item.unit_price)}
                    disabled={!canManagePrices}
                    id={`edit-single-price-${item.product_id}`}
                    min="0"
                    name="edit-single-price"
                    step="0.0001"
                    type="number"
                  />
                  <label htmlFor={`edit-single-barcode-${item.product_id}`}>Single barcode</label>
                  <input
                    defaultValue={singleUnit?.barcode ?? ""}
                    id={`edit-single-barcode-${item.product_id}`}
                    maxLength={128}
                    name="edit-single-barcode"
                  />
                  <label className="catalog-unit-toggle">
                    <input
                      defaultChecked={packUnit?.allow_sale ?? false}
                      name="edit-has-pack"
                      type="checkbox"
                    />
                    Sell packs
                  </label>
                  <label htmlFor={`edit-pack-name-${item.product_id}`}>Pack name</label>
                  <input
                    defaultValue={packUnit?.unit_name ?? "Pack"}
                    id={`edit-pack-name-${item.product_id}`}
                    maxLength={60}
                    name="edit-pack-name"
                  />
                  <label htmlFor={`edit-pack-factor-${item.product_id}`}>Base units per pack</label>
                  <input
                    defaultValue={packUnit?.conversion_factor ?? 12}
                    id={`edit-pack-factor-${item.product_id}`}
                    min="2"
                    name="edit-pack-factor"
                    step="1"
                    type="number"
                  />
                  <label htmlFor={`edit-pack-price-${item.product_id}`}>Pack price ({currencyCode})</label>
                  <input
                    defaultValue={Number(packUnit?.price ?? 0)}
                    disabled={!canManagePrices}
                    id={`edit-pack-price-${item.product_id}`}
                    min="0"
                    name="edit-pack-price"
                    step="0.0001"
                    type="number"
                  />
                  <label htmlFor={`edit-pack-barcode-${item.product_id}`}>Pack barcode</label>
                  <input
                    defaultValue={packUnit?.barcode ?? ""}
                    id={`edit-pack-barcode-${item.product_id}`}
                    maxLength={128}
                    name="edit-pack-barcode"
                  />
                  <label htmlFor={`edit-default-unit-${item.product_id}`}>Default selling unit</label>
                  <select
                    className="catalog-select"
                    defaultValue={defaultRole}
                    id={`edit-default-unit-${item.product_id}`}
                    name="edit-default-unit"
                  >
                    <option value="single">Single</option>
                    <option value="pack">Pack</option>
                  </select>
                  <label className="catalog-unit-toggle">
                    <input
                      defaultChecked={item.allow_break_pack_sale}
                      name="edit-allow-break-pack"
                      type="checkbox"
                    />
                    Allow selling singles from sealed packs
                  </label>
                </fieldset>
                {productError && <p className="auth-error" role="alert">{productError}</p>}
                <Button disabled={!canWrite || creatingProduct} type="submit">
                  {creatingProduct ? "Saving units…" : "Save selling units"}
                </Button>
              </form>
            </Drawer>
          );
        })()}

      {loadState === "loading" ? (
        <LoadingSkeleton label="Loading inventory…" />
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
                  <span>
                    {item.selling_units
                      .filter((unit) => unit.allow_sale)
                      .map((unit) =>
                        `${unit.unit_name}: ${formatAmount(unit.price, currencyCode)}`,
                      )
                      .join(" · ")}
                  </span>
                  <strong className={`catalog-stock-badge ${Number(item.quantity_on_hand) <= item.reorder_level_base ? "catalog-stock-low" : ""}`}>
                    {Number(item.quantity_on_hand) <= item.reorder_level_base ? "Low stock" : "In stock"} · {formatBaseStock(item)}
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
                <Button
                  onClick={() => {
                    setProductError("");
                    setProductMessage("");
                    setUnitsProductId(item.product_id);
                  }}
                  type="button"
                  variant="outlined"
                >
                  Selling units
                </Button>
              )}
              {canManageProducts && (
                <details className="catalog-item-action">
                  <summary>Adjust stock</summary>
                  <form
                    className="catalog-inline-form"
                    onSubmit={(event) => adjustStock(event, item.product_id)}
                  >
                    <label htmlFor={`stock-delta-${item.product_id}`}>
                      Change in {item.base_unit_name} (+ receive, − remove)
                    </label>
                    <input
                      id={`stock-delta-${item.product_id}`}
                      disabled={!canAdjustStock}
                      name="quantity-delta"
                      required
                      min="-99999999999"
                      step="1"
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
              {canManageProducts && (
                <details className="catalog-item-action">
                  <summary>Stocktake</summary>
                  {(() => {
                    const packUnit = item.selling_units
                      .filter((unit) => unit.unit_role === "pack")
                      .sort(
                        (left, right) =>
                          right.conversion_factor - left.conversion_factor,
                      )[0];
                    const counts = stocktakeCounts[item.product_id] ?? {
                      unitId: packUnit?.id ?? "",
                      packs: "0",
                      singles: "0",
                    };
                    const baseCount =
                      (Number(counts.packs) || 0) *
                        (packUnit?.conversion_factor ?? 1) +
                      (Number(counts.singles) || 0);
                    return (
                      <form
                        className="catalog-inline-form"
                        onSubmit={(event) => recordStocktake(event, item)}
                      >
                        {packUnit && (
                          <>
                            <label htmlFor={`stocktake-packs-${item.product_id}`}>
                              {packUnit.unit_name} count
                            </label>
                            <input
                              disabled={stocktakeProduct !== null}
                              id={`stocktake-packs-${item.product_id}`}
                              min="0"
                              name="stocktake-packs"
                              onChange={(event) =>
                                setStocktakeCounts((current) => ({
                                  ...current,
                                  [item.product_id]: {
                                    ...counts,
                                    packs: event.target.value,
                                  },
                                }))
                              }
                              step="1"
                              type="number"
                              value={counts.packs}
                            />
                            <input
                              name="stocktake-pack-unit"
                              type="hidden"
                              value={packUnit.id}
                            />
                          </>
                        )}
                        <label htmlFor={`stocktake-singles-${item.product_id}`}>
                          Singles ({item.base_unit_short})
                        </label>
                        <input
                          disabled={stocktakeProduct !== null}
                          id={`stocktake-singles-${item.product_id}`}
                          min="0"
                          name="stocktake-singles"
                          onChange={(event) =>
                            setStocktakeCounts((current) => ({
                              ...current,
                              [item.product_id]: {
                                ...counts,
                                singles: event.target.value,
                              },
                            }))
                          }
                          required
                          step="1"
                          type="number"
                          value={counts.singles}
                        />
                        <output aria-live="polite">
                          = {baseCount.toLocaleString()} {item.base_unit_short}
                        </output>
                        {stocktakeError && (
                          <p className="auth-error" role="alert">{stocktakeError}</p>
                        )}
                        {stocktakeMessage && (
                          <p className="auth-message" role="status">{stocktakeMessage}</p>
                        )}
                        <button
                          className="auth-button"
                          disabled={stocktakeProduct !== null || !isOnline}
                          type="submit"
                        >
                          {stocktakeProduct === item.product_id ? "Saving count…" : "Save stocktake"}
                        </button>
                      </form>
                    );
                  })()}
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
