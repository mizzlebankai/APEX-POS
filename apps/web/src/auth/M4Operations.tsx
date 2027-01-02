import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { BootstrapIcon } from "../components/BootstrapIcon";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Button, Chip, Drawer } from "../components/M3Primitives";
import {
  formatBaseStock,
  parseMixedInventoryItem,
  type MixedInventoryItem,
} from "../lib/mixedUnits";

const operationTabIcons = {
  suppliers: "customers",
  purchasing: "purchases",
  transfers: "arrow",
  expenses: "finance",
  reconciliation: "reports",
} as const;

type Supplier = {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
};

type InventoryItem = MixedInventoryItem;

function parseProductUnitSelection(value: string) {
  const [productId, unitId] = value.split("|");
  return { productId: productId ?? "", unitId: unitId ?? "" };
}

function parseTransferDiscrepancy(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  return Object.entries(value).flatMap(([productId, entry]) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return [];
    const quantities = entry as Record<string, unknown>;
    const dispatched = Number(quantities.dispatched);
    const received = Number(quantities.received);
    const difference = Number(quantities.difference);
    if (
      !Number.isSafeInteger(dispatched) ||
      !Number.isSafeInteger(received) ||
      !Number.isSafeInteger(difference)
    ) {
      return [];
    }
    return [{ productId, dispatched, received, difference }];
  });
}

type LowStockItem = {
  product_id: string;
  sku: string;
  name: string;
  quantity_on_hand: number | string;
  average_cost: number | string;
};

type Expense = {
  id: string;
  category: string;
  description: string;
  amount: number | string;
  expense_date: string;
};

type PurchaseOrder = {
  id: string;
  status: "draft" | "ordered" | "partial" | "received" | "cancelled";
  reference: string | null;
  created_at: string;
};

type Transfer = {
  id: string;
  status: "draft" | "in_transit" | "completed" | "discrepancy" | "cancelled";
  reference: string | null;
  discrepancy: unknown;
  created_at: string;
};

type CashSession = {
  id: string;
  status: "open" | "closed";
  opening_float: number | string;
  counted_cash: number | string | null;
  expected_cash: number | string | null;
  difference: number | string | null;
  opened_at: string;
};

export function M4Operations({
  client,
  tenantId,
  branchId,
  currencyCode,
  role,
  branches,
  initialTab = "suppliers",
}: {
  client: SupabaseClient;
  tenantId: string;
  branchId: string;
  currencyCode: string;
  role: string;
  branches: { id: string; name: string; code: string; is_active: boolean }[];
  initialTab?: "suppliers" | "purchasing" | "transfers" | "expenses" | "reconciliation";
}) {
  const isOnline = useNetworkStatus();
  const [tab, setTab] = useState<"suppliers" | "purchasing" | "transfers" | "expenses" | "reconciliation">(
    initialTab,
  );
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [inventory, setInventory] = useState<InventoryItem[]>([]);
  const [lowStock, setLowStock] = useState<LowStockItem[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [purchases, setPurchases] = useState<PurchaseOrder[]>([]);
  const [transfers, setTransfers] = useState<Transfer[]>([]);
  const [cashSessions, setCashSessions] = useState<CashSession[]>([]);
  const [reloadCount, setReloadCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [supplierDrawerOpen, setSupplierDrawerOpen] = useState(false);
  const canManage = ["owner", "admin", "manager", "stock_clerk", "accountant"].includes(role);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!isOnline) {
        if (active) {
          setLoading(false);
          setError("Connect to load purchasing and operations.");
        }
        return;
      }
      setLoading(true);
      setError("");
      try {
        const [
          suppliersResult,
          inventoryResult,
          expensesResult,
          purchasesResult,
          transfersResult,
          sessionsResult,
        ] = await Promise.all([
          client
            .from("suppliers")
            .select("id, code, name, phone, email")
            .eq("tenant_id", tenantId)
            .eq("is_active", true)
            .order("name"),
          client.rpc("get_branch_inventory_units", {
            p_tenant_id: tenantId,
            p_branch_id: branchId,
          }),
          client
            .from("expenses")
            .select("id, category, description, amount, expense_date")
            .eq("tenant_id", tenantId)
            .eq("branch_id", branchId)
            .order("expense_date", { ascending: false })
            .limit(50),
          client
            .from("purchase_orders")
            .select("id, status, reference, created_at")
            .eq("tenant_id", tenantId)
            .eq("branch_id", branchId)
            .in("status", ["ordered", "partial"])
            .order("created_at", { ascending: false }),
          client
            .from("branch_transfers")
            .select("id, status, reference, discrepancy, created_at")
            .eq("tenant_id", tenantId)
            .or(`from_branch_id.eq.${branchId},to_branch_id.eq.${branchId}`)
            .order("created_at", { ascending: false })
            .limit(50),
          client
            .from("cash_sessions")
            .select("id, status, opening_float, counted_cash, expected_cash, difference, opened_at")
            .eq("tenant_id", tenantId)
            .eq("branch_id", branchId)
            .order("opened_at", { ascending: false })
            .limit(20),
        ]);
        if (suppliersResult.error) throw new Error(suppliersResult.error.message);
        if (inventoryResult.error) throw new Error(inventoryResult.error.message);
        if (expensesResult.error) throw new Error(expensesResult.error.message);
        if (purchasesResult.error) throw new Error(purchasesResult.error.message);
        if (transfersResult.error) throw new Error(transfersResult.error.message);
        if (sessionsResult.error) throw new Error(sessionsResult.error.message);
        if (active) {
          const inventoryItems = Array.isArray(inventoryResult.data)
            ? inventoryResult.data.map(parseMixedInventoryItem)
            : [];
          setSuppliers(Array.isArray(suppliersResult.data) ? suppliersResult.data : []);
          setInventory(inventoryItems);
          setLowStock(
            inventoryItems
              .filter(
                (item) =>
                  Number(item.quantity_on_hand) <= item.reorder_level_base,
              )
              .map((item) => ({
                product_id: item.product_id,
                sku: item.sku,
                name: item.name,
                quantity_on_hand: item.quantity_on_hand,
                average_cost: item.average_cost,
              })),
          );
          setExpenses(Array.isArray(expensesResult.data) ? expensesResult.data : []);
          setPurchases(Array.isArray(purchasesResult.data) ? purchasesResult.data : []);
          setTransfers(Array.isArray(transfersResult.data) ? transfersResult.data : []);
          setCashSessions(Array.isArray(sessionsResult.data) ? sessionsResult.data : []);
        }
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : "Unable to load operations.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [branchId, client, isOnline, reloadCount, tenantId]);

  async function createSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      const { data: supplierId, error: rpcError } = await client.rpc("create_supplier", {
        p_tenant_id: tenantId,
        p_code: String(data.get("supplier-code") ?? "").trim(),
        p_name: String(data.get("supplier-name") ?? "").trim(),
        p_phone: String(data.get("supplier-phone") ?? "").trim(),
        p_email: String(data.get("supplier-email") ?? "").trim(),
        p_address: String(data.get("supplier-address") ?? "").trim(),
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof supplierId !== "string") throw new Error("Supplier creation returned an invalid result.");
      form.reset();
      setMessage("Supplier created.");
      setSupplierDrawerOpen(false);
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to create supplier.");
    } finally {
      setWorking(false);
    }
  }

  async function createExpense(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const amount = Number(data.get("expense-amount"));
    if (!Number.isFinite(amount) || amount <= 0) {
      setError("Enter a valid expense amount.");
      return;
    }
    setWorking(true);
    try {
      const { data: expenseId, error: rpcError } = await client.rpc("create_expense", {
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_category: String(data.get("expense-category") ?? "").trim(),
        p_description: String(data.get("expense-description") ?? "").trim(),
        p_amount: amount,
        p_expense_date: String(data.get("expense-date") ?? ""),
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof expenseId !== "string") throw new Error("Expense creation returned an invalid result.");
      form.reset();
      setMessage("Expense recorded.");
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to create expense.");
    } finally {
      setWorking(false);
    }
  }

  async function createPurchase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const supplierId = String(data.get("purchase-supplier") ?? "");
    const { productId, unitId } = parseProductUnitSelection(
      String(data.get("purchase-product-unit") ?? ""),
    );
    const quantity = Number(data.get("purchase-quantity"));
    const unitCost = Number(data.get("purchase-cost"));
    if (!supplierId || !productId || !unitId || !Number.isSafeInteger(quantity) || quantity <= 0
        || !Number.isFinite(unitCost) || unitCost < 0) {
      setError("Choose a supplier and product, then enter valid quantity and cost.");
      return;
    }
    setWorking(true);
    try {
      const { data: purchaseId, error: rpcError } = await client.rpc("create_purchase_order_units", {
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_supplier_id: supplierId,
        p_reference: String(data.get("purchase-reference") ?? "").trim(),
        p_notes: String(data.get("purchase-notes") ?? "").trim(),
        p_lines: [{
          product_id: productId,
          selling_unit_id: unitId,
          quantity: String(quantity),
          unit_cost: String(unitCost),
        }],
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof purchaseId !== "string") throw new Error("Purchase order returned an invalid result.");
      form.reset();
      setMessage("Purchase order created and ready for partial receiving.");
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to create purchase.");
    } finally {
      setWorking(false);
    }
  }

  const activeBranches = useMemo(
    () => branches.filter((item) => item.is_active && item.id !== branchId),
    [branchId, branches],
  );

  async function createTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const toBranchId = String(data.get("transfer-to") ?? "");
    const { productId, unitId } = parseProductUnitSelection(
      String(data.get("transfer-product-unit") ?? ""),
    );
    const quantity = Number(data.get("transfer-quantity"));
    if (!toBranchId || !productId || !unitId || !Number.isSafeInteger(quantity) || quantity <= 0) {
      setError("Choose a destination branch and product, then enter a valid quantity.");
      return;
    }
    setWorking(true);
    try {
      const { data: transferId, error: rpcError } = await client.rpc("create_branch_transfer_units", {
        p_tenant_id: tenantId,
        p_from_branch_id: branchId,
        p_to_branch_id: toBranchId,
        p_reference: String(data.get("transfer-reference") ?? "").trim(),
        p_notes: String(data.get("transfer-notes") ?? "").trim(),
        p_lines: [{
          product_id: productId,
          selling_unit_id: unitId,
          quantity: String(quantity),
        }],
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof transferId !== "string") throw new Error("Transfer returned an invalid result.");
      form.reset();
      setMessage("Transfer dispatched. Source stock was deducted atomically.");
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to dispatch transfer.");
    } finally {
      setWorking(false);
    }
  }

  async function receivePurchase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const purchaseId = String(data.get("receipt-purchase") ?? "");
    const { productId, unitId } = parseProductUnitSelection(
      String(data.get("receipt-product-unit") ?? ""),
    );
    const quantity = Number(data.get("receipt-quantity"));
    const unitCost = Number(data.get("receipt-cost"));
    if (!purchaseId || !productId || !unitId || !Number.isSafeInteger(quantity) || quantity <= 0
        || !Number.isFinite(unitCost) || unitCost < 0) {
      setError("Choose a purchase and product, then enter a received quantity.");
      return;
    }
    setWorking(true);
    try {
      const { data: receiptId, error: rpcError } = await client.rpc("receive_purchase_units", {
        p_purchase_id: purchaseId,
        p_receipt_lines: [{
          product_id: productId,
          selling_unit_id: unitId,
          quantity: String(quantity),
          unit_cost: String(unitCost),
        }],
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof receiptId !== "string") throw new Error("Purchase receipt returned an invalid result.");
      form.reset();
      setMessage("Purchase receipt applied to the immutable stock ledger.");
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to receive purchase.");
    } finally {
      setWorking(false);
    }
  }

  async function receiveTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const transferId = String(data.get("receipt-transfer") ?? "");
    const { productId, unitId } = parseProductUnitSelection(
      String(data.get("receipt-transfer-product-unit") ?? ""),
    );
    const quantity = Number(data.get("receipt-transfer-quantity"));
    if (!transferId || !productId || !unitId || !Number.isSafeInteger(quantity) || quantity < 0) {
      setError("Choose a transfer and product, then enter the quantity received.");
      return;
    }
    setWorking(true);
    try {
      const { data: resultId, error: rpcError } = await client.rpc("receive_branch_transfer_units", {
        p_transfer_id: transferId,
        p_receipt_lines: [{
          product_id: productId,
          selling_unit_id: unitId,
          quantity: String(quantity),
        }],
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof resultId !== "string") throw new Error("Transfer receipt returned an invalid result.");
      form.reset();
      setMessage("Branch transfer receipt applied; discrepancies are flagged for review.");
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to receive transfer.");
    } finally {
      setWorking(false);
    }
  }

  async function resolveTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const transferId = String(data.get("resolve-transfer") ?? "");
    const action = String(data.get("resolve-action") ?? "");
    if (!transferId || !action) {
      setError("Choose a discrepancy and resolution.");
      return;
    }
    setWorking(true);
    try {
      const { data: resultId, error: rpcError } = await client.rpc("resolve_branch_transfer", {
        p_transfer_id: transferId,
        p_action: action,
        p_notes: String(data.get("resolve-notes") ?? "").trim(),
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof resultId !== "string") throw new Error("Discrepancy resolution returned an invalid result.");
      form.reset();
      setMessage("Transfer discrepancy resolved.");
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to resolve discrepancy.");
    } finally {
      setWorking(false);
    }
  }

  async function openCashSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const openingFloat = Number(data.get("opening-float"));
    if (!Number.isFinite(openingFloat) || openingFloat < 0) {
      setError("Enter a valid opening float.");
      return;
    }
    setWorking(true);
    try {
      const { data: sessionId, error: rpcError } = await client.rpc("open_cash_session", {
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_opening_float: openingFloat,
        p_notes: String(data.get("cash-notes") ?? "").trim(),
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof sessionId !== "string") throw new Error("Cash session returned an invalid result.");
      form.reset();
      setMessage("Cash session opened.");
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to open cash session.");
    } finally {
      setWorking(false);
    }
  }

  async function closeCashSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const sessionId = String(data.get("cash-session") ?? "");
    const countedCash = Number(data.get("counted-cash"));
    if (!sessionId || !Number.isFinite(countedCash) || countedCash < 0) {
      setError("Choose an open session and enter counted cash.");
      return;
    }
    setWorking(true);
    try {
      const { data: resultId, error: rpcError } = await client.rpc("close_cash_session", {
        p_session_id: sessionId,
        p_counted_cash: countedCash,
        p_notes: String(data.get("close-notes") ?? "").trim(),
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof resultId !== "string") throw new Error("Cash session close returned an invalid result.");
      form.reset();
      setMessage("Cash session closed and reconciled.");
      setReloadCount((count) => count + 1);
    } catch (operationError) {
      setError(operationError instanceof Error ? operationError.message : "Unable to close cash session.");
    } finally {
      setWorking(false);
    }
  }

  return (
    <section className="m4-operations" aria-label="Purchasing and operations">
      <div className="m4-heading">
        <button
          aria-label="Refresh purchasing and operations"
          className="catalog-refresh"
          disabled={!isOnline || loading || working}
          onClick={() => setReloadCount((count) => count + 1)}
          type="button"
        >
          Refresh
        </button>
      </div>
      {!canManage && (
        <p className="auth-error" role="alert">Your role does not have access to purchasing and operations.</p>
      )}
      {error && <p className="auth-error" role="alert">{error}</p>}
      {message && <p className="auth-message" role="status">{message}</p>}
      <div className="m4-tabs" role="tablist" aria-label="Operations">
        {(["suppliers", "purchasing", "transfers", "expenses", "reconciliation"] as const).map((item) => (
          <button
            aria-selected={tab === item}
            className={tab === item ? "m4-tab m4-tab-active" : "m4-tab"}
            key={item}
            onClick={() => setTab(item)}
            role="tab"
            type="button"
          >
            <BootstrapIcon name={operationTabIcons[item]} />
            {item === "suppliers"
              ? "Suppliers"
              : item === "purchasing"
                ? "Purchasing"
                : item === "transfers"
                  ? "Transfers"
                  : item === "expenses"
                    ? "Expenses"
                    : "Reconciliation"}
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingSkeleton label="Loading operations…" />
      ) : tab === "suppliers" ? (
        <div className="m4-supplier-view">
          <div className="m4-supplier-toolbar">
            <Chip icon="customers" tone="primary">
              {suppliers.length.toLocaleString()} suppliers
            </Chip>
            {canManage && (
              <Button
                onClick={() => setSupplierDrawerOpen(true)}
                type="button"
                variant="filled"
              >
                <BootstrapIcon name="plus" /> New supplier
              </Button>
            )}
          </div>
          <div className="m4-panel">
            <div className="m4-panel-heading">
              <div>
                <h3>Suppliers</h3>
                <p>Approved suppliers for purchasing and stock receipts.</p>
              </div>
            </div>
            {suppliers.length === 0 ? (
              <p className="branch-empty">No suppliers yet.</p>
            ) : (
              suppliers.map((supplier) => (
                <article className="m4-list-row" key={supplier.id}>
                  <div><strong>{supplier.name}</strong><small>{supplier.code}</small></div>
                  <small>{supplier.phone || supplier.email || "No contact"}</small>
                </article>
              ))
            )}
          </div>
          <Drawer
            onClose={() => setSupplierDrawerOpen(false)}
            open={supplierDrawerOpen}
            title="New supplier"
          >
            <form className="m4-panel m4-form-panel m4-supplier-form" onSubmit={createSupplier}>
              <label>Code<input name="supplier-code" required /></label>
              <label>Name<input name="supplier-name" required /></label>
              <label>Phone<input name="supplier-phone" /></label>
              <label>Email<input name="supplier-email" type="email" /></label>
              <label>Address<textarea name="supplier-address" /></label>
              <Button disabled={!isOnline || !canManage || working} type="submit">
                {working ? "Creating supplier…" : "Create supplier"}
              </Button>
            </form>
          </Drawer>
        </div>
      ) : tab === "purchasing" ? (
        <div className="m4-grid">
          <form className="m4-panel m4-form-panel" onSubmit={createPurchase}>
            <h3>Create purchase order</h3>
            <label>Supplier
              <select name="purchase-supplier" required>
                <option value="">Choose supplier</option>
                {suppliers.map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>{supplier.name}</option>
                ))}
              </select>
            </label>
            <label>Product and order unit
              <select name="purchase-product-unit" required>
                <option value="">Choose product</option>
                {inventory.flatMap((item) => item.selling_units.map((unit) => (
                  <option key={`${item.product_id}:${unit.id}`} value={`${item.product_id}|${unit.id}`}>
                    {item.name} · {unit.unit_name}{unit.unit_role === "pack" ? ` ×${unit.conversion_factor}` : ""} ({item.sku})
                  </option>
                )))}
              </select>
            </label>
            <label>Unit quantity<input min="1" name="purchase-quantity" step="1" type="number" required /></label>
            <label>Cost per chosen unit ({currencyCode})<input min="0" name="purchase-cost" step="0.0001" type="number" required /></label>
            <label>Reference<input name="purchase-reference" /></label>
            <label>Notes<textarea name="purchase-notes" /></label>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Create order
            </button>
          </form>
          <div className="m4-panel">
            <h3>Low stock</h3>
            {lowStock.length === 0 ? (
              <p className="branch-empty">No products are below their reorder levels.</p>
            ) : (
              lowStock.map((item) => (
                <article className="m4-list-row" key={item.product_id}>
                  <div><strong>{item.name}</strong><small>{item.sku}</small></div>
                  <strong>
                    {(() => {
                      const product = inventory.find(
                        (entry) => entry.product_id === item.product_id,
                      );
                      return product
                        ? formatBaseStock(product, item.quantity_on_hand)
                        : `${item.quantity_on_hand} base units`;
                    })()}
                  </strong>
                </article>
              ))
            )}
          </div>
          <form className="m4-panel m4-form-panel" onSubmit={receivePurchase}>
            <h3>Receive purchase</h3>
            <label>Purchase order
              <select name="receipt-purchase" required>
                <option value="">Choose purchase</option>
                {purchases.map((purchase) => (
                  <option key={purchase.id} value={purchase.id}>
                    {purchase.reference || purchase.id.slice(0, 8)} · {purchase.status}
                  </option>
                ))}
              </select>
            </label>
            <label>Product and receiving unit
              <select name="receipt-product-unit" required>
                <option value="">Choose product</option>
                {inventory.flatMap((item) => item.selling_units.map((unit) => (
                  <option key={`${item.product_id}:${unit.id}`} value={`${item.product_id}|${unit.id}`}>
                    {item.name} · {unit.unit_name}{unit.unit_role === "pack" ? ` ×${unit.conversion_factor}` : ""}
                  </option>
                )))}
              </select>
            </label>
            <label>Received unit quantity<input min="1" name="receipt-quantity" step="1" type="number" required /></label>
            <label>Cost per received unit ({currencyCode})<input min="0" name="receipt-cost" step="0.0001" type="number" required /></label>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Apply receipt
            </button>
          </form>
        </div>
      ) : tab === "transfers" ? (
        <div className="m4-grid">
          <form className="m4-panel m4-form-panel m4-panel-wide" onSubmit={createTransfer}>
            <h3>Dispatch branch transfer</h3>
            <div className="m4-form-grid">
              <label>Destination branch
                <select name="transfer-to" required>
                  <option value="">Choose branch</option>
                  {activeBranches.map((item) => (
                    <option key={item.id} value={item.id}>{item.name} ({item.code})</option>
                  ))}
                </select>
              </label>
              <label>Product and dispatch unit
                <select name="transfer-product-unit" required>
                  <option value="">Choose product</option>
                  {inventory.flatMap((item) => item.selling_units.map((unit) => (
                    <option key={`${item.product_id}:${unit.id}`} value={`${item.product_id}|${unit.id}`}>
                      {item.name} · {unit.unit_name}{unit.unit_role === "pack" ? ` ×${unit.conversion_factor}` : ""} · {formatBaseStock(item)} available
                    </option>
                  )))}
                </select>
              </label>
              <label>Dispatch unit quantity<input min="1" name="transfer-quantity" step="1" type="number" required /></label>
              <label>Reference<input name="transfer-reference" /></label>
              <label>Notes<textarea name="transfer-notes" /></label>
            </div>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Dispatch transfer
            </button>
          </form>
          <form className="m4-panel m4-form-panel" onSubmit={receiveTransfer}>
            <h3>Receive transfer</h3>
            <label>Transfer
              <select name="receipt-transfer" required>
                <option value="">Choose transfer</option>
                {transfers.filter((transfer) => transfer.status === "in_transit").map((transfer) => (
                  <option key={transfer.id} value={transfer.id}>{transfer.reference || transfer.id.slice(0, 8)}</option>
                ))}
              </select>
            </label>
            <label>Product and receiving unit
              <select name="receipt-transfer-product-unit" required>
                <option value="">Choose product</option>
                {inventory.flatMap((item) => item.selling_units.map((unit) => (
                  <option key={`${item.product_id}:${unit.id}`} value={`${item.product_id}|${unit.id}`}>
                    {item.name} · {unit.unit_name}{unit.unit_role === "pack" ? ` ×${unit.conversion_factor}` : ""}
                  </option>
                )))}
              </select>
            </label>
            <label>Received unit quantity<input min="0" name="receipt-transfer-quantity" step="1" type="number" required /></label>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Receive transfer
            </button>
          </form>
          <form className="m4-panel m4-form-panel" onSubmit={resolveTransfer}>
            <h3>Resolve discrepancy</h3>
            <label>Transfer
              <select name="resolve-transfer" required>
                <option value="">Choose discrepancy</option>
                {transfers.filter((transfer) => transfer.status === "discrepancy").map((transfer) => (
                  <option key={transfer.id} value={transfer.id}>{transfer.reference || transfer.id.slice(0, 8)}</option>
                ))}
              </select>
            </label>
            <label>Resolution
              <select name="resolve-action" required>
                <option value="">Choose action</option>
                <option value="accept_shortage">Accept shortage</option>
                <option value="restore_missing">Restore missing stock to source branch</option>
              </select>
            </label>
            <label>Notes<textarea name="resolve-notes" /></label>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Resolve discrepancy
            </button>
          </form>
          <div className="m4-panel">
            <h3>Transfer discrepancies</h3>
            {transfers.filter((transfer) => transfer.status === "discrepancy").length === 0 ? (
              <p className="branch-empty">No transfer discrepancies to review.</p>
            ) : (
              transfers
                .filter((transfer) => transfer.status === "discrepancy")
                .map((transfer) => (
                  <article className="m4-list-row" key={transfer.id}>
                    <div>
                      <strong>{transfer.reference || transfer.id.slice(0, 8)}</strong>
                      {parseTransferDiscrepancy(transfer.discrepancy).map((row) => {
                        const product = inventory.find(
                          (item) => item.product_id === row.productId,
                        );
                        const formatQuantity = (quantity: number) =>
                          product
                            ? formatBaseStock(product, quantity)
                            : `${quantity.toLocaleString()} base units`;
                        const difference =
                          row.difference === 0
                            ? formatQuantity(0)
                            : `${row.difference < 0 ? "−" : "+"}${formatQuantity(Math.abs(row.difference))}`;
                        return (
                          <small key={row.productId}>
                            {product?.name ?? row.productId}: dispatched{" "}
                            {formatQuantity(row.dispatched)}, received{" "}
                            {formatQuantity(row.received)}, difference {difference}
                          </small>
                        );
                      })}
                    </div>
                  </article>
                ))
            )}
          </div>
        </div>
      ) : tab === "expenses" ? (
        <div className="m4-grid">
          <form className="m4-panel m4-form-panel" onSubmit={createExpense}>
            <h3>Record expense</h3>
            <label>Category<input name="expense-category" required /></label>
            <label>Description<input name="expense-description" required /></label>
            <label>Amount ({currencyCode})<input min="0.0001" name="expense-amount" step="0.0001" type="number" required /></label>
            <label>Date<input name="expense-date" type="date" required /></label>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Record expense
            </button>
          </form>
          <div className="m4-panel">
            <h3>Recent expenses</h3>
            {expenses.length === 0 ? (
              <p className="branch-empty">No expenses recorded.</p>
            ) : (
              expenses.map((expense) => (
                <article className="m4-list-row" key={expense.id}>
                  <div><strong>{expense.category}</strong><small>{expense.expense_date} · {expense.description}</small></div>
                  <strong>{currencyCode} {Number(expense.amount).toFixed(4)}</strong>
                </article>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="m4-grid">
          <form className="m4-panel m4-form-panel" onSubmit={openCashSession}>
            <h3>Open cash session</h3>
            <label>Opening float ({currencyCode})<input min="0" name="opening-float" step="0.0001" type="number" required /></label>
            <label>Notes<textarea name="cash-notes" /></label>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Open session
            </button>
          </form>
          <form className="m4-panel m4-form-panel" onSubmit={closeCashSession}>
            <h3>Close & reconcile</h3>
            <label>Open cash session
              <select name="cash-session" required>
                <option value="">Choose session</option>
                {cashSessions.filter((session) => session.status === "open").map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.id.slice(0, 8)} · float {Number(session.opening_float).toFixed(4)}
                  </option>
                ))}
              </select>
            </label>
            <label>Counted cash ({currencyCode})<input min="0" name="counted-cash" step="0.0001" type="number" required /></label>
            <label>Notes<textarea name="close-notes" /></label>
            <button className="auth-button" disabled={!isOnline || !canManage || working} type="submit">
              Close & reconcile
            </button>
          </form>
          <div className="m4-panel">
            <h3>Recent cash sessions</h3>
            {cashSessions.length === 0 ? (
              <p className="branch-empty">No cash sessions recorded.</p>
            ) : (
              cashSessions.map((session) => (
                <article className="m4-list-row" key={session.id}>
                  <div>
                    <strong>{session.status} · {session.id.slice(0, 8)}</strong>
                    <small>{new Date(session.opened_at).toLocaleString()}</small>
                  </div>
                  {session.status === "closed" ? (
                    <strong>
                      Difference {currencyCode} {Number(session.difference ?? 0).toFixed(4)}
                    </strong>
                  ) : (
                    <strong>Float {currencyCode} {Number(session.opening_float).toFixed(4)}</strong>
                  )}
                </article>
              ))
            )}
          </div>
        </div>
      )}
    </section>
  );
}
