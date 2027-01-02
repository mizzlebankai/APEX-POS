import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { EncryptedOfflineStore } from "../../../../packages/sync/src/encryptedOfflineStore.mjs";
import { SaleOutbox } from "../../../../packages/sync/src/saleOutbox.mjs";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { BootstrapIcon } from "../components/BootstrapIcon";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Badge, Button, SegmentedControl } from "../components/M3Primitives";
import {
  formatBaseStock,
  parseMixedInventoryItem,
  saleUnits,
  type MixedInventoryItem,
  type SellingUnit,
} from "../lib/mixedUnits";

type InventoryItem = MixedInventoryItem;

type CartLine = InventoryItem & {
  quantity: number;
  selling_unit_id: string;
  selling_unit_name: string;
  selling_unit_role: SellingUnit["unit_role"];
  unit_factor: number;
  unit_price: number | string;
};

type SaleRequest = {
  id: string;
  tenantId: string;
  branchId: string;
  currencyCode: string;
  lines: {
    product_id: string;
    selling_unit_id?: string;
    quantity: string;
  }[];
  payments: { method: "cash"; amount: string }[];
};

type MomoDraft = {
  id: string;
  tenantId: string;
  branchId: string;
  lines: {
    product_id: string;
    selling_unit_id?: string;
    quantity: string;
  }[];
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
  lines: {
    product_id: string;
    selling_unit_id?: string;
    quantity: string;
  }[];
};

type Receipt = {
  saleId: string;
  currencyCode: string;
  lines: CartLine[];
  payments: { method: string; amount: number }[];
  total: number;
  createdAt: string;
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

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function SaleCheckout({
  client,
  localVault,
  tenantId,
  branchId,
  currencyCode,
  role,
}: {
  client: SupabaseClient;
  localVault: EncryptedSessionStorage;
  tenantId: string;
  branchId: string;
  currencyCode: string;
  role: string;
}) {
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [barcodeSelection, setBarcodeSelection] =
    useState<InventoryItem | null>(null);
  const [search, setSearch] = useState("");
  const [stockFilter, setStockFilter] = useState<"all" | "low" | "healthy">("all");
  const searchInputRef = useRef<HTMLInputElement>(null);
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
  const [splitCash, setSplitCash] = useState(false);
  const [cashTender1, setCashTender1] = useState("");
  const [cashTender2, setCashTender2] = useState("");
  const [queuedSales, setQueuedSales] = useState<
    { saleId: string; createdAt: string; lastError: string | null }[]
  >([]);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [openCashSessionId, setOpenCashSessionId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [saleError, setSaleError] = useState("");
  const [saleMessage, setSaleMessage] = useState("");
  const submissionInFlight = useRef(false);
  const isOnline = useNetworkStatus();
  const canCheckout = ["owner", "admin", "manager", "cashier"].includes(role);

  useEffect(() => {
    function focusProductSearch(event: globalThis.KeyboardEvent) {
      if (
        event.key !== "/" ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest("input, textarea, select, [contenteditable='true']"))
      ) {
        return;
      }
      event.preventDefault();
      searchInputRef.current?.focus();
    }

    window.addEventListener("keydown", focusProductSearch);
    return () => window.removeEventListener("keydown", focusProductSearch);
  }, []);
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
  const saleOutbox = useMemo(
    () =>
      lockManager
        ? new SaleOutbox({ store: offlineStore, scope, lockManager })
        : null,
    [lockManager, offlineStore, scope],
  );

  useEffect(() => {
    let active = true;
    setLoadState("loading");
    setLoadError("");

    async function loadInventory() {
      if (!navigator.onLine) {
        try {
          const cached = await offlineStore.get(
            scope,
            "branch-inventory",
            "current",
          );
          if (cached === null) {
            throw new Error(
              "No encrypted inventory snapshot is available. Connect once and refresh inventory.",
            );
          }
          if (!Array.isArray(cached)) {
            throw new Error("The encrypted inventory snapshot is invalid.");
          }
          const cachedItems = cached.map(parseMixedInventoryItem);
          const queued = saleOutbox ? await saleOutbox.load() : [];
          const reserved = new Map<string, number>();
          queued.forEach((sale) =>
            sale.lines.forEach((line) => {
              const product = cachedItems.find(
                (item) => item.product_id === line.product_id,
              );
              const unit =
                product?.selling_units.find(
                  (sellingUnit) => sellingUnit.id === line.selling_unit_id,
                ) ??
                product?.selling_units.find(
                  (sellingUnit) => sellingUnit.is_default,
                );
              reserved.set(
                line.product_id,
                (reserved.get(line.product_id) ?? 0) +
                  Number(line.quantity) * (unit?.conversion_factor ?? 1),
              );
            }),
          );
          const items = cachedItems.map((item) => ({
            ...item,
            quantity_on_hand: Math.max(
              0,
              Number(item.quantity_on_hand) -
                (reserved.get(item.product_id) ?? 0),
            ),
          }));
          if (active) {
            setInventory(items);
            setLoadState("ready");
          }
        } catch (error) {
          if (active) {
            setLoadError(
              error instanceof Error
                ? error.message
                : "Unable to load encrypted inventory.",
            );
            setLoadState("error");
          }
        }
        return;
      }

      try {
        const { data, error } = await client.rpc("get_branch_inventory_units", {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
        });
        if (error) throw new Error(error.message);
        if (!Array.isArray(data)) {
          throw new Error("The branch inventory response was invalid.");
        }
        const items = data.map(parseMixedInventoryItem);
        if (active) {
          setInventory(items);
          setLoadState("ready");
        }
        try {
          await offlineStore.put(
            scope,
            "branch-inventory",
            "current",
            items,
          );
        } catch {
          // Checkout remains usable online if cache persistence fails.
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
  }, [
    branchId,
    client,
    isOnline,
    offlineStore,
    reloadCount,
    saleOutbox,
    scope,
    tenantId,
  ]);

  useEffect(() => {
    let active = true;

    async function reconcileQueue() {
      if (!saleOutbox) {
        if (active) setQueuedSales([]);
        return;
      }
      try {
        const queue = await saleOutbox.load();
        if (active) {
          setQueuedSales(
            queue.map((sale) => ({
              saleId: sale.saleId,
              createdAt: sale.createdAt,
              lastError: sale.lastError,
            })),
          );
        }
        if (!navigator.onLine) return;
        for (const sale of queue) {
          if (!active) return;
          try {
            const mixedUnits = sale.lines.every(
              (line) => typeof line.selling_unit_id === "string" && line.selling_unit_id.length > 0,
            );
            const { data, error } = mixedUnits
              ? await client.rpc("complete_sale_with_units", {
                  p_sale_id: sale.saleId,
                  p_tenant_id: sale.tenantId,
                  p_branch_id: sale.branchId,
                  p_lines: sale.lines,
                  p_payments: sale.payments,
                })
              : await client.rpc("complete_sale", {
                  p_sale_id: sale.saleId,
                  p_tenant_id: sale.tenantId,
                  p_branch_id: sale.branchId,
                  p_lines: sale.lines.map(({ product_id, quantity }) => ({
                    product_id,
                    quantity,
                  })),
                  p_payments: sale.payments,
                });
            if (error) throw new Error(error.message);
            if (data !== sale.saleId) {
              throw new Error("The server returned an unexpected sale identifier.");
            }
            if (openCashSessionId) {
              const { error: attachError } = await client.rpc(
                "attach_sale_to_cash_session",
                {
                  p_sale_id: sale.saleId,
                  p_session_id: openCashSessionId,
                },
              );
              if (attachError) throw new Error(attachError.message);
            }
            await saleOutbox.remove(sale.saleId);
          } catch (syncError) {
            await saleOutbox.markError(
              sale.saleId,
              syncError instanceof Error
                ? syncError.message
                : "The queued sale could not be synchronized.",
            );
          }
        }
        if (active) {
          const remaining = await saleOutbox.load();
          setQueuedSales(
            remaining.map((sale) => ({
              saleId: sale.saleId,
              createdAt: sale.createdAt,
              lastError: sale.lastError,
            })),
          );
          if (queue.length > 0 && remaining.length < queue.length) {
            setReloadCount((count) => count + 1);
            setSaleMessage("Queued offline sales were synchronized.");
          }
        }
      } catch (error) {
        if (active) {
          setSaleError(
            error instanceof Error
              ? error.message
              : "The offline sale queue could not be opened.",
          );
        }
      }
    }

    void reconcileQueue();
    return () => {
      active = false;
    };
  }, [client, isOnline, openCashSessionId, reloadCount, saleOutbox]);

  useEffect(() => {
    let active = true;

    async function loadOpenSession() {
      if (!navigator.onLine) return;
      try {
        const { data, error } = await client
          .from("cash_sessions")
          .select("id")
          .eq("tenant_id", tenantId)
          .eq("branch_id", branchId)
          .eq("status", "open")
          .maybeSingle();
        if (error) throw new Error(error.message);
        if (active) setOpenCashSessionId(data?.id ?? null);
      } catch {
        if (active) setOpenCashSessionId(null);
      }
    }

    void loadOpenSession();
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
              ...("selling_unit_id" in line &&
              typeof line.selling_unit_id === "string"
                ? { selling_unit_id: line.selling_unit_id }
                : {}),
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
          item.sku.toLocaleLowerCase().includes(query) ||
          item.product_barcodes.some((barcode) =>
            barcode.toLocaleLowerCase().includes(query),
          ) ||
          item.selling_units.some((unit) =>
            (unit.barcode ?? "").toLocaleLowerCase().includes(query),
          );
        const quantity = Number(item.quantity_on_hand);
        const matchesStock =
          stockFilter === "all" ||
          (stockFilter === "low" &&
            quantity > 0 &&
            quantity <= item.reorder_level_base) ||
          (stockFilter === "healthy" &&
            quantity > item.reorder_level_base);
        return matches && quantity > 0 && matchesStock;
      })
      .slice(0, 20);
  }, [inventory, search, stockFilter]);

  const total = cart.reduce((sum, line) => sum + lineTotal(line), 0);
  const cartLocked =
    submitting ||
    pendingSale !== null ||
    momoDraft !== null;
  const canSubmit =
    canCheckout &&
    loadState === "ready" &&
    (isOnline || saleOutbox !== null) &&
    (paymentMethod !== "cash" ? isOnline : true) &&
    (paymentMethod === "cash" ||
      (pendingMomoState === "ready" && pendingMomoPayments.length === 0)) &&
    cart.length > 0 &&
    !submitting;

  function addToCart(item: InventoryItem, unit: SellingUnit) {
    setSaleError("");
    setSaleMessage("");
    const usedBase = cart
      .filter((line) => line.product_id === item.product_id)
      .reduce((sum, line) => sum + line.quantity * line.unit_factor, 0);
    if (
      usedBase + unit.conversion_factor >
      Number(item.quantity_on_hand)
    ) {
      setSaleError(`Not enough ${item.base_unit_short} in stock for that unit.`);
      return;
    }
    if (!item.allow_break_pack_sale && unit.unit_role === "single") {
      const packFactor = saleUnits(item)
        .filter((sellingUnit) => sellingUnit.unit_role === "pack")
        .reduce(
          (largest, sellingUnit) =>
            Math.max(largest, sellingUnit.conversion_factor),
          1,
        );
      const looseStock =
        packFactor > 1
          ? Number(item.quantity_on_hand) % packFactor
          : Number(item.quantity_on_hand);
      const singlesInCart = cart
        .filter(
          (line) =>
            line.product_id === item.product_id &&
            line.selling_unit_role === "single",
        )
        .reduce((sum, line) => sum + line.quantity, 0);
      if (singlesInCart + 1 > looseStock) {
        setSaleError(
          `Only ${looseStock} loose ${item.base_unit_short} remain; this product does not allow breaking sealed packs.`,
        );
        return;
      }
    }
    const lineKey = `${item.product_id}:${unit.id || "legacy-single"}`;
    setCart((current) => {
      const line = current.find(
        (entry) =>
          `${entry.product_id}:${entry.selling_unit_id || "legacy-single"}` ===
          lineKey,
      );
      if (line) {
        return current.map((entry) =>
          entry === line
            ? { ...entry, quantity: entry.quantity + 1 }
            : entry,
        );
      }
      return [
        ...current,
        {
          ...item,
          quantity: 1,
          selling_unit_id: unit.id,
          selling_unit_name: unit.unit_name,
          selling_unit_role: unit.unit_role,
          unit_factor: unit.conversion_factor,
          unit_price: unit.price,
        },
      ];
    });
  }

  function updateQuantity(
    productId: string,
    sellingUnitId: string,
    quantity: number,
  ) {
    const target = cart.find(
      (line) =>
        line.product_id === productId &&
        line.selling_unit_id === sellingUnitId,
    );
    if (!target) return;
    setSaleError("");
    const otherBase = cart
      .filter((line) => line.product_id === productId && line !== target)
      .reduce((sum, line) => sum + line.quantity * line.unit_factor, 0);
    const maxQuantity = Math.floor(
      Math.max(0, Number(target.quantity_on_hand) - otherBase) /
        target.unit_factor,
    );
    if (quantity > 0 && target.selling_unit_role === "single") {
      const product = inventory.find((item) => item.product_id === productId);
      if (product && !product.allow_break_pack_sale) {
        const packFactor = saleUnits(product)
          .filter((unit) => unit.unit_role === "pack")
          .reduce(
            (largest, unit) => Math.max(largest, unit.conversion_factor),
            1,
          );
        const looseStock =
          packFactor > 1
            ? Number(target.quantity_on_hand) % packFactor
            : Number(target.quantity_on_hand);
        const otherSingles = cart
          .filter(
            (line) =>
              line.product_id === productId &&
              line !== target &&
              line.selling_unit_role === "single",
          )
          .reduce((sum, line) => sum + line.quantity, 0);
        if (Math.trunc(quantity) + otherSingles > looseStock) {
          setSaleError(
            `Only ${looseStock} loose ${product.base_unit_short} remain; this product does not allow breaking sealed packs.`,
          );
          return;
        }
      }
    }
    if (quantity > maxQuantity) {
      setSaleError(
        `Only ${maxQuantity} ${target.selling_unit_name} available for ${target.name}.`,
      );
      if (maxQuantity === 0) {
        setCart((current) => current.filter((line) => line !== target));
        return;
      }
    }
    setCart((current) => {
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return current.filter((line) => line !== target);
      }
      return current.map((line) =>
        line === target
          ? {
              ...line,
              quantity: Math.min(Math.trunc(quantity), maxQuantity),
            }
          : line,
      );
    });
  }

  function handleBarcodeSearch(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Enter") return;
    const barcode = search.trim().toLocaleLowerCase();
    if (!barcode) return;
    const unitMatch = inventory
      .flatMap((item) =>
        item.selling_units.map((unit) => ({ item, unit })),
      )
      .find(({ unit }) => unit.barcode?.toLocaleLowerCase() === barcode);
    if (unitMatch) {
      addToCart(unitMatch.item, unitMatch.unit);
      setSearch("");
      return;
    }
    const productMatch = inventory.find((item) =>
      item.product_barcodes.some(
        (productBarcode) => productBarcode.toLocaleLowerCase() === barcode,
      ),
    );
    if (productMatch) {
      const units = saleUnits(productMatch);
      if (units.length === 1) addToCart(productMatch, units[0]);
      else setBarcodeSelection(productMatch);
      setSearch("");
    }
  }

  async function completeSale() {
    if (submissionInFlight.current) return;
    setSaleError("");
    setSaleMessage("");
    if (!canCheckout) {
      setSaleError("Your role does not have permission to complete sales.");
      return;
    }
    if (loadState !== "ready") {
      setSaleError("Load the live or cached inventory before completing a sale.");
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

    let payments: { method: "cash"; amount: string }[];
    if (splitCash) {
      const first = Number(cashTender1);
      const second = Number(cashTender2);
      if (
        !Number.isFinite(first) ||
        !Number.isFinite(second) ||
        first < 0 ||
        second < 0 ||
        Math.round((first + second) * 10000) / 10000 !==
          Math.round(total * 10000) / 10000
      ) {
        setSaleError(
          "Split cash allocations must equal the sale total.",
        );
        return;
      }
      payments = [
        { method: "cash" as const, amount: first.toFixed(4) },
        { method: "cash" as const, amount: second.toFixed(4) },
      ].filter((payment) => Number(payment.amount) > 0);
    } else {
      payments = [{ method: "cash", amount: total.toFixed(4) }];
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
          ...(line.selling_unit_id
            ? { selling_unit_id: line.selling_unit_id }
            : {}),
          quantity: String(line.quantity),
        })),
        payments,
      } satisfies SaleRequest);
    submissionInFlight.current = true;
    setPendingSale(request);
    setSubmitting(true);
    let serverRejected = false;
    try {
      if (!navigator.onLine) {
        if (!saleOutbox) {
          throw new Error(
            "Cross-tab locking is unavailable, so this sale cannot be queued safely.",
          );
        }
        await saleOutbox.enqueue({
          saleId: request.id,
          tenantId: request.tenantId,
          branchId: request.branchId,
          currencyCode: request.currencyCode,
          lines: request.lines,
          payments: request.payments,
          createdAt: new Date().toISOString(),
        });
        setReceipt({
          saleId: request.id,
          currencyCode: request.currencyCode,
          lines: cart.map((line) => ({ ...line })),
          payments: request.payments.map((payment) => ({
            method: payment.method,
            amount: Number(payment.amount),
          })),
          total,
          createdAt: new Date().toISOString(),
        });
        setSaleMessage(
          `Sale ${request.id} queued offline for ${formatAmount(
            total,
            request.currencyCode,
          )}. It will sync when this branch is online.`,
        );
        setPendingSale(null);
        setCart([]);
        setCashTender1("");
        setCashTender2("");
        setReloadCount((count) => count + 1);
        return;
      }
      const unitAware = request.lines.every(
        (line) => typeof line.selling_unit_id === "string",
      );
      const { data, error } = unitAware
        ? await client.rpc("complete_sale_with_units", {
            p_sale_id: request.id,
            p_tenant_id: request.tenantId,
            p_branch_id: request.branchId,
            p_lines: request.lines,
            p_payments: request.payments,
          })
        : await client.rpc("complete_sale", {
            p_sale_id: request.id,
            p_tenant_id: request.tenantId,
            p_branch_id: request.branchId,
            p_lines: request.lines.map(({ product_id, quantity }) => ({
              product_id,
              quantity,
            })),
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
      if (openCashSessionId) {
        const { error: attachError } = await client.rpc(
          "attach_sale_to_cash_session",
          {
            p_sale_id: request.id,
            p_session_id: openCashSessionId,
          },
        );
        if (attachError) throw new Error(attachError.message);
      }
      setReceipt({
        saleId: request.id,
        currencyCode: request.currencyCode,
        lines: cart.map((line) => ({ ...line })),
        payments: request.payments.map((payment) => ({
          method: payment.method,
          amount: Number(payment.amount),
        })),
        total,
        createdAt: new Date().toISOString(),
      });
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
          ...(line.selling_unit_id
            ? { selling_unit_id: line.selling_unit_id }
            : {}),
          quantity: String(line.quantity),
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
          <div className="auth-kicker">SECURE CHECKOUT</div>
          <h2>New {paymentMethod === "cash" ? "cash" : "Mobile Money"} sale</h2>
          <p>Prices and stock are rechecked in the server transaction.</p>
        </div>
        <Button
          className="catalog-refresh"
          disabled={!isOnline || submitting}
          onClick={() => setReloadCount((count) => count + 1)}
          type="button"
          variant="outlined"
        >
          Refresh products
        </Button>
      </div>

      {!isOnline && (
        <p className="offline-data-note" role="status">
          Cached checkout is active. Cash sales are encrypted locally and sync
          automatically when this branch reconnects.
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
        <LoadingSkeleton label="Checking for pending Mobile Money payments…" />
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
            SCAN BARCODE OR SEARCH PRODUCTS
          </label>
          <div className="sale-search-field">
            <BootstrapIcon name="scan" className="sale-search-icon" />
            <input
              ref={searchInputRef}
              autoComplete="off"
              className="sale-product-search"
              disabled={cartLocked || loadState !== "ready"}
              id="sale-product-search"
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={handleBarcodeSearch}
              placeholder="Scan barcode, enter SKU, or search by name"
              value={search}
            />
            <kbd>/</kbd>
          </div>
          <SegmentedControl
            className="sale-stock-filters"
            label="Filter products by stock"
            onChange={setStockFilter}
            options={[
              {
                value: "all",
                label: <>All items <Badge>{inventory.filter((item) => Number(item.quantity_on_hand) > 0).length}</Badge></>,
              },
              {
                value: "low",
                label: <>Low stock <Badge>{inventory.filter((item) => Number(item.quantity_on_hand) > 0 && Number(item.quantity_on_hand) <= 5).length}</Badge></>,
              },
              {
                value: "healthy",
                label: <>Healthy stock <Badge>{inventory.filter((item) => Number(item.quantity_on_hand) > 5).length}</Badge></>,
              },
            ]}
            value={stockFilter}
          />
          {barcodeSelection && (
            <div className="sale-unit-selector" role="group" aria-label={`Choose a selling unit for ${barcodeSelection.name}`}>
              <strong>Choose a unit for {barcodeSelection.name}</strong>
              {saleUnits(barcodeSelection).map((unit) => (
                <Button
                  key={unit.id || unit.unit_name}
                  onClick={() => {
                    addToCart(barcodeSelection, unit);
                    setBarcodeSelection(null);
                  }}
                  type="button"
                  variant="tonal"
                >
                  {unit.unit_name}
                  {unit.unit_role === "pack"
                    ? ` ×${unit.conversion_factor}`
                    : ""} · {formatAmount(Number(unit.price), currencyCode)}
                </Button>
              ))}
            </div>
          )}
          {loadState === "loading" ? (
            <LoadingSkeleton label="Loading branch products…" />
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
                  <div className="sale-product-main">
                    <span className="sale-product-mark" aria-hidden="true">
                      <BootstrapIcon name="products" />
                    </span>
                    <div className="sale-product-copy">
                      <strong>{item.name}</strong>
                      <small>SKU {item.sku}</small>
                      <span className={`sale-stock-badge ${Number(item.quantity_on_hand) <= item.reorder_level_base ? "sale-stock-low" : ""}`}>
                            {Number(item.quantity_on_hand) <= item.reorder_level_base ? "Low stock" : "In stock"} · {formatBaseStock(item)}
                      </span>
                    </div>
                  </div>
                  <div className="sale-product-action">
                    <div className="sale-product-unit-actions">
                      {saleUnits(item).map((unit) => (
                        <Button
                          aria-label={`Add ${item.name} ${unit.unit_name} to sale`}
                          className="sale-add-button"
                          disabled={cartLocked}
                          key={unit.id || unit.unit_name}
                          onClick={() => addToCart(item, unit)}
                          type="button"
                          variant="tonal"
                        >
                          {unit.unit_name}
                          {unit.unit_role === "pack"
                            ? ` ×${unit.conversion_factor}`
                            : ""} · {formatAmount(Number(unit.price), currencyCode)}
                        </Button>
                      ))}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>

        <div className="sale-cart-panel">
          <div className="sale-cart-heading">
            <div>
              <span className="card-kicker">CHECKOUT</span>
              <h3>Current sale</h3>
            </div>
            <span className="sale-cart-count">{cart.length} item{cart.length === 1 ? "" : "s"}</span>
          </div>
          {cart.length === 0 ? (
            <div className="sale-cart-empty">
              <span><BootstrapIcon name="checkout" size={22} /></span>
              <strong>Add products to begin checkout</strong>
              <small>Scan a barcode or choose an item from the catalog.</small>
            </div>
          ) : (
            <div className="sale-cart-lines">
              {cart.map((line) => {
                const otherBase = cart
                  .filter(
                    (other) =>
                      other.product_id === line.product_id && other !== line,
                  )
                  .reduce(
                    (sum, other) => sum + other.quantity * other.unit_factor,
                    0,
                  );
                const maxQuantity = Math.floor(
                  Math.max(
                    0,
                    Number(line.quantity_on_hand) - otherBase,
                  ) / line.unit_factor,
                );
                return (
                <div className="sale-cart-line" key={`${line.product_id}:${line.selling_unit_id || "legacy-single"}`}>
                  <div className="sale-cart-item-copy">
                    <strong>{line.name}</strong>
                    <small>{formatAmount(Number(line.unit_price), currencyCode)} each</small>
                    <span className={`sale-unit-chip ${line.selling_unit_role === "pack" ? "sale-unit-chip-pack" : ""}`}>
                      {line.selling_unit_name}{line.selling_unit_role === "pack" ? ` ×${line.unit_factor}` : ""}
                    </span>
                  </div>
                  <div className="sale-quantity-stepper">
                    <button
                      aria-label={`Decrease quantity for ${line.name}`}
                      disabled={cartLocked || line.quantity <= 1}
                      onClick={() => updateQuantity(line.product_id, line.selling_unit_id, line.quantity - 1)}
                      type="button"
                    >
                      <BootstrapIcon name="minus" size={12} />
                    </button>
                    <input
                      aria-label={`Quantity for ${line.name}`}
                      disabled={cartLocked}
                      max={maxQuantity}
                      min="1"
                      onChange={(event) =>
                        updateQuantity(line.product_id, line.selling_unit_id, Number(event.target.value))
                      }
                      step="1"
                      type="number"
                      value={line.quantity}
                    />
                    <button
                      aria-label={`Increase quantity for ${line.name}`}
                      disabled={cartLocked || line.quantity >= maxQuantity}
                      onClick={() => updateQuantity(line.product_id, line.selling_unit_id, line.quantity + 1)}
                      type="button"
                    >
                      <BootstrapIcon name="plus" size={12} />
                    </button>
                  </div>
                  <strong>{formatAmount(lineTotal(line), currencyCode)}</strong>
                  <button
                    aria-label={`Remove ${line.name} from sale`}
                    className="sale-remove-line"
                    disabled={cartLocked}
                    onClick={() =>
                      setCart((current) =>
                        current.filter((entry) => entry !== line),
                      )
                    }
                    type="button"
                  >
                    <BootstrapIcon name="remove" size={13} />
                  </button>
                </div>
                );
              })}
            </div>
          )}
          <div className="sale-total-breakdown">
            <div><span>Subtotal</span><strong>{formatAmount(total, currencyCode)}</strong></div>
            <div className="sale-grand-total"><span>Total due</span><strong>{formatAmount(total, currencyCode)}</strong></div>
          </div>
          <span className="workspace-field-label">PAYMENT METHOD</span>
          <div className="sale-payment-options" role="group" aria-label="Payment method">
            <button
              aria-pressed={paymentMethod === "cash" && !splitCash}
              className={`sale-payment-tile ${paymentMethod === "cash" && !splitCash ? "sale-payment-tile-active" : ""}`}
              disabled={cartLocked}
              onClick={() => {
                setPaymentMethod("cash");
                setSplitCash(false);
                setCashTender1("");
                setCashTender2("");
              }}
              type="button"
            >
              <BootstrapIcon name="cash" size={18} />
              <span><strong>Cash</strong><small>Pay at counter</small></span>
            </button>
            <button
              aria-pressed={paymentMethod === "mobile_money"}
              className={`sale-payment-tile ${paymentMethod === "mobile_money" ? "sale-payment-tile-active" : ""}`}
              disabled={cartLocked || currencyCode !== "GHS" || pendingMomoState !== "ready"}
              onClick={() => {
                setPaymentMethod("mobile_money");
                setSplitCash(false);
              }}
              type="button"
            >
              <BootstrapIcon name="mobile-money" size={18} />
              <span><strong>MoMo</strong><small>MTN Ghana</small></span>
            </button>
            <button
              aria-pressed={paymentMethod === "cash" && splitCash}
              className={`sale-payment-tile ${paymentMethod === "cash" && splitCash ? "sale-payment-tile-active" : ""}`}
              disabled={cartLocked}
              onClick={() => {
                setPaymentMethod("cash");
                setSplitCash(true);
                setCashTender1("");
                setCashTender2("");
              }}
              type="button"
            >
              <BootstrapIcon name="split" size={18} />
              <span><strong>Split</strong><small>Two cash tenders</small></span>
            </button>
          </div>
          {paymentMethod === "cash" && (
            <>
              {splitCash && (
                <div className="sale-split-payments">
                  <label className="workspace-field-label" htmlFor="cash-tender-1">
                    CASH TENDER 1
                  </label>
                  <input
                    className="sale-product-search"
                    disabled={cartLocked}
                    id="cash-tender-1"
                    min="0"
                    onChange={(event) => setCashTender1(event.target.value)}
                    step="0.0001"
                    type="number"
                    value={cashTender1}
                  />
                  <label className="workspace-field-label" htmlFor="cash-tender-2">
                    CASH TENDER 2
                  </label>
                  <input
                    className="sale-product-search"
                    disabled={cartLocked}
                    id="cash-tender-2"
                    min="0"
                    onChange={(event) => setCashTender2(event.target.value)}
                    step="0.0001"
                    type="number"
                    value={cashTender2}
                  />
                  <small>
                    Remaining:{" "}
                    {formatAmount(
                      Math.max(
                        0,
                        Math.round(
                          (total -
                            (Number(cashTender1) || 0) -
                            (Number(cashTender2) || 0)) *
                            10000,
                        ) / 10000,
                      ),
                      currencyCode,
                    )}
                  </small>
                </div>
              )}
            </>
          )}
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
          {queuedSales.length > 0 && (
            <div className="sale-pending-payments" aria-live="polite">
              <h4>{queuedSales.length} offline sale{queuedSales.length === 1 ? "" : "s"} queued</h4>
              {queuedSales.map((sale) => (
                <div key={sale.saleId}>
                  <span>
                    {sale.saleId.slice(0, 8)} · {new Date(sale.createdAt).toLocaleString()}
                  </span>
                  {sale.lastError && (
                    <small>Sync failed: {sale.lastError}</small>
                  )}
                </div>
              ))}
            </div>
          )}
          {receipt && (
            <div className="sale-receipt" aria-label="Sale receipt">
              <h4>Receipt · {receipt.saleId.slice(0, 8)}</h4>
              <small>{new Date(receipt.createdAt).toLocaleString()}</small>
              {receipt.lines.map((line) => (
                <div className="sale-receipt-line" key={line.product_id}>
                  <span>{line.quantity} × {line.name}</span>
                  <strong>{formatAmount(lineTotal(line), receipt.currencyCode)}</strong>
                </div>
              ))}
              <div className="sale-receipt-total">
                <span>Total</span>
                <strong>{formatAmount(receipt.total, receipt.currencyCode)}</strong>
              </div>
              {receipt.payments.map((payment, index) => (
                <div className="sale-receipt-line" key={`${payment.method}-${index}`}>
                  <span>{payment.method === "cash" ? "Cash" : payment.method}</span>
                  <span>{formatAmount(payment.amount, receipt.currencyCode)}</span>
                </div>
              ))}
              <Button
                onClick={() => {
                  const printWindow = window.open("", "_blank", "width=420,height=700");
                  if (!printWindow) return;
                  const rows = receipt.lines
                    .map(
                      (line) =>
                        `<tr><td>${line.quantity} × ${escapeHtml(line.name)}</td><td>${formatAmount(
                          lineTotal(line),
                          receipt.currencyCode,
                        )}</td></tr>`,
                    )
                    .join("");
                  const payments = receipt.payments
                    .map(
                      (payment) =>
                        `<tr><td>${payment.method === "cash" ? "Cash" : payment.method}</td><td>${formatAmount(
                          payment.amount,
                          receipt.currencyCode,
                        )}</td></tr>`,
                    )
                    .join("");
                  printWindow.document.write(
                    `<html><head><title>Receipt ${receipt.saleId}</title></head><body><h2>APEX POS</h2><p>${receipt.saleId}</p><p>${new Date(
                      receipt.createdAt,
                    ).toLocaleString()}</p><table>${rows}<tr><td><strong>Total</strong></td><td><strong>${formatAmount(
                      receipt.total,
                      receipt.currencyCode,
                    )}</strong></td></tr>${payments}</table><script>window.onload=()=>window.print()<\\/script></body></html>`,
                  );
                  printWindow.document.close();
                }}
                type="button"
                variant="outlined"
              >
                Print / reprint receipt
              </Button>
            </div>
          )}
          <Button
            className="sale-complete-button"
            disabled={!canSubmit}
            onClick={() =>
              void (paymentMethod === "cash"
                ? completeSale()
                : startMomoPayment())
            }
            type="button"
            variant="filled"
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
                    ? `Complete sale · ${formatAmount(total, currencyCode)}`
                    : `Request MoMo · ${formatAmount(total, currencyCode)}`}
          </Button>
          <p className="sale-checkout-note">
            Cash, split-cash allocations, printable/reprintable receipts, and
            encrypted offline cash-sale sync are available. MTN Ghana Mobile
            Money remains online-only.
          </p>
        </div>
      </div>
    </section>
  );
}
