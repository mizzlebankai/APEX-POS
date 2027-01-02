import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Button, KpiCard, SegmentedControl } from "../components/M3Primitives";

type Sale = {
  id: string;
  created_at: string;
  total: number | string;
  subtotal: number | string;
  currency_code: string;
  status: string;
};

type SaleItem = {
  id: string;
  sale_id: string;
  product_id: string;
  product_name: string;
  product_sku: string;
  quantity: number | string;
  selling_unit_id: string;
  unit_factor: number;
  quantity_base: number | string;
  unit_name: string;
  unit_price: number | string;
  line_total: number | string;
};

type SellingUnitOption = {
  id: string;
  product_id: string;
  unit_name: string;
  unit_role: "single" | "pack";
  conversion_factor: number;
};

type ReturnLine = {
  sale_item_id: string;
  quantity_base: number | string;
};

type SaleReturn = {
  id: string;
  sale_id: string;
  total_refund: number | string;
  refund_status: "pending" | "refunded" | "rejected";
  created_at: string;
};

type SalePayment = {
  sale_id: string;
  method: "cash" | "mobile_money" | "bank_transfer";
  amount: number | string;
  verification_status: string;
};

function localDate(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatAmount(value: number | string, currencyCode: string) {
  return `${currencyCode} ${new Intl.NumberFormat(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(Number(value) || 0)}`;
}

export function SalesHistory({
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
  const isOnline = useNetworkStatus();
  const [selectedDate, setSelectedDate] = useState(localDate(new Date()));
  const [saleQuery, setSaleQuery] = useState("");
  const [paymentFilter, setPaymentFilter] = useState<
    "all" | "cash" | "mobile_money" | "bank_transfer"
  >("all");
  const [sales, setSales] = useState<Sale[]>([]);
  const [items, setItems] = useState<SaleItem[]>([]);
  const [payments, setPayments] = useState<SalePayment[]>([]);
  const [sellingUnits, setSellingUnits] = useState<SellingUnitOption[]>([]);
  const [returnLines, setReturnLines] = useState<ReturnLine[]>([]);
  const [returns, setReturns] = useState<SaleReturn[]>([]);
  const [allowSinglePackReturns, setAllowSinglePackReturns] = useState(false);
  const [returnError, setReturnError] = useState("");
  const [returnMessage, setReturnMessage] = useState("");
  const [workingReturn, setWorkingReturn] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const canView = ["owner", "admin", "manager", "accountant", "stock_clerk", "cashier"].includes(role);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!isOnline) {
        if (active) {
          setLoading(false);
          setError("Connect to load completed sales history.");
        }
        return;
      }
      if (!canView) {
        if (active) {
          setLoading(false);
          setError("Your role does not have sales history access.");
        }
        return;
      }

      setLoading(true);
      setError("");
      try {
        const start = `${selectedDate}T00:00:00`;
        const endDate = new Date(`${selectedDate}T12:00:00`);
        endDate.setDate(endDate.getDate() + 1);
        const end = `${localDate(endDate)}T00:00:00`;

        const salesResult = await client
          .from("sales")
          .select("id, created_at, total, subtotal, currency_code, status")
          .eq("tenant_id", tenantId)
          .eq("branch_id", branchId)
          .gte("created_at", start)
          .lt("created_at", end)
          .order("created_at", { ascending: false });

        if (salesResult.error) throw new Error(salesResult.error.message);
        const nextSales = (salesResult.data ?? []) as Sale[];
        if (!active) return;
        setSales(nextSales);

        const saleIds = nextSales.map((sale) => sale.id);
        if (saleIds.length === 0) {
          setItems([]);
          setPayments([]);
          setSellingUnits([]);
          setReturnLines([]);
          setReturns([]);
          return;
        }

        const [itemsResult, paymentsResult, returnsResult] = await Promise.all([
          client
            .from("sale_items")
            .select("id, sale_id, product_id, product_name, product_sku, quantity, selling_unit_id, unit_factor, quantity_base, unit_name, unit_price, line_total")
            .eq("tenant_id", tenantId)
            .in("sale_id", saleIds),
          client
            .from("sale_payments")
            .select("sale_id, method, amount, verification_status")
            .eq("tenant_id", tenantId)
            .in("sale_id", saleIds),
          client
            .from("sale_returns")
            .select("id, sale_id, total_refund, refund_status, created_at")
            .eq("tenant_id", tenantId)
            .in("sale_id", saleIds),
        ]);
        if (itemsResult.error) throw new Error(itemsResult.error.message);
        if (paymentsResult.error) throw new Error(paymentsResult.error.message);
        if (returnsResult.error) throw new Error(returnsResult.error.message);
        if (!active) return;
        setItems((itemsResult.data ?? []) as SaleItem[]);
        setPayments((paymentsResult.data ?? []) as SalePayment[]);
        setReturns((returnsResult.data ?? []) as SaleReturn[]);
        const saleItemRows = (itemsResult.data ?? []) as SaleItem[];
        if (saleItemRows.length > 0) {
          const [unitsResult, returnLinesResult] = await Promise.all([
            client
              .from("product_selling_units")
              .select("id, product_id, unit_name, unit_role, conversion_factor")
              .eq("tenant_id", tenantId)
              .in("product_id", [...new Set(saleItemRows.map((item) => item.product_id))]),
            client
              .from("sale_return_items")
              .select("sale_item_id, quantity_base")
              .eq("tenant_id", tenantId)
              .in("sale_item_id", saleItemRows.map((item) => item.id)),
          ]);
          if (unitsResult.error) throw new Error(unitsResult.error.message);
          if (returnLinesResult.error) throw new Error(returnLinesResult.error.message);
          if (active) {
            setSellingUnits((unitsResult.data ?? []) as SellingUnitOption[]);
            setReturnLines((returnLinesResult.data ?? []) as ReturnLine[]);
          }
        } else {
          setSellingUnits([]);
          setReturnLines([]);
        }
        if (["owner", "admin"].includes(role)) {
          const { data: settings, error: settingsError } = await client
            .from("tenant_mixed_unit_settings")
            .select("allow_single_unit_pack_returns")
            .eq("tenant_id", tenantId)
            .maybeSingle();
          if (settingsError) throw new Error(settingsError.message);
          if (active) {
            setAllowSinglePackReturns(
              settings?.allow_single_unit_pack_returns === true,
            );
          }
        }
      } catch (loadError) {
        if (!active) return;
        setError(loadError instanceof Error ? loadError.message : "Unable to load sales history.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [branchId, canView, client, isOnline, reload, role, selectedDate, tenantId]);

  const filteredSales = useMemo(() => {
    const query = saleQuery.trim().toLocaleLowerCase();
    return sales.filter((sale) => {
      const matchesQuery =
        query.length === 0 ||
        sale.id.toLocaleLowerCase().includes(query) ||
        sale.id.slice(0, 8).toLocaleLowerCase().includes(query);
      const matchesPayment =
        paymentFilter === "all" ||
        payments.some(
          (payment) =>
            payment.sale_id === sale.id && payment.method === paymentFilter,
        );
      return matchesQuery && matchesPayment;
    });
  }, [paymentFilter, payments, saleQuery, sales]);

  const totals = useMemo(() => {
    const visibleSaleIds = new Set(filteredSales.map((sale) => sale.id));
    const visiblePayments = payments.filter((payment) =>
      visibleSaleIds.has(payment.sale_id),
    );
    const salesTotal = filteredSales.reduce((sum, sale) => sum + Number(sale.total), 0);
    const cash = visiblePayments
      .filter((payment) => payment.method === "cash")
      .reduce((sum, payment) => sum + Number(payment.amount), 0);
    const mobileMoney = visiblePayments
      .filter((payment) => payment.method === "mobile_money")
      .reduce((sum, payment) => sum + Number(payment.amount), 0);
    const bank = visiblePayments
      .filter((payment) => payment.method === "bank_transfer")
      .reduce((sum, payment) => sum + Number(payment.amount), 0);
    return { salesTotal, cash, mobileMoney, bank, transactionCount: filteredSales.length };
  }, [filteredSales, payments]);
  const returnedBaseBySaleItem = useMemo(() => {
    const totalsByItem = new Map<string, number>();
    for (const line of returnLines) {
      totalsByItem.set(
        line.sale_item_id,
        (totalsByItem.get(line.sale_item_id) ?? 0) +
          Number(line.quantity_base),
      );
    }
    return totalsByItem;
  }, [returnLines]);

  async function recordReturn(
    event: FormEvent<HTMLFormElement>,
    sale: Sale,
  ) {
    event.preventDefault();
    setReturnError("");
    setReturnMessage("");
    const formData = new FormData(event.currentTarget);
    const lines = items
      .filter((item) => item.sale_id === sale.id)
      .map((item) => ({
        sale_item_id: item.id,
        return_unit_id: String(formData.get(`return-unit-${item.id}`) ?? ""),
        quantity: String(formData.get(`return-quantity-${item.id}`) ?? "0"),
      }))
      .filter((line) => Number(line.quantity) > 0);
    if (
      lines.length === 0 ||
      lines.some(
        (line) =>
          !line.return_unit_id ||
          !Number.isSafeInteger(Number(line.quantity)) ||
          Number(line.quantity) < 0,
      )
    ) {
      setReturnError("Select at least one item and enter whole return quantities.");
      return;
    }
    setWorkingReturn(true);
    try {
      const { data, error: rpcError } = await client.rpc("create_sale_return", {
        p_return_id: crypto.randomUUID(),
        p_sale_id: sale.id,
        p_lines: lines,
        p_notes: String(formData.get("return-notes") ?? "").trim() || null,
      });
      if (rpcError) throw new Error(rpcError.message);
      if (
        !data ||
        typeof data !== "object" ||
        !("return_id" in data) ||
        typeof data.return_id !== "string"
      ) {
        throw new Error("The return service returned an invalid result.");
      }
      setReturnMessage(
        `Return ${data.return_id.slice(0, 8)} recorded. Refund is pending manual processing.`,
      );
      setReload((count) => count + 1);
    } catch (error) {
      setReturnError(
        error instanceof Error ? error.message : "Unable to record this return.",
      );
    } finally {
      setWorkingReturn(false);
    }
  }

  async function updateRefundStatus(returnId: string, status: "refunded" | "rejected") {
    setReturnError("");
    setReturnMessage("");
    setWorkingReturn(true);
    try {
      const { error: rpcError } = await client.rpc(
        "set_sale_return_refund_status",
        {
          p_return_id: returnId,
          p_status: status,
          p_notes: null,
        },
      );
      if (rpcError) throw new Error(rpcError.message);
      setReturnMessage(`Manual refund marked ${status}.`);
      setReload((count) => count + 1);
    } catch (error) {
      setReturnError(
        error instanceof Error
          ? error.message
          : "Unable to update manual refund status.",
      );
    } finally {
      setWorkingReturn(false);
    }
  }

  async function updatePackReturnPolicy() {
    setReturnError("");
    setReturnMessage("");
    setWorkingReturn(true);
    const nextValue = !allowSinglePackReturns;
    try {
      const { error: rpcError } = await client.rpc(
        "set_allow_single_unit_pack_returns",
        { p_tenant_id: tenantId, p_allow: nextValue },
      );
      if (rpcError) throw new Error(rpcError.message);
      setAllowSinglePackReturns(nextValue);
      setReturnMessage(
        nextValue
          ? "Single-unit returns from packs are now allowed."
          : "Returns from packs now require sealed packs.",
      );
    } catch (error) {
      setReturnError(
        error instanceof Error
          ? error.message
          : "Unable to update the pack return policy.",
      );
    } finally {
      setWorkingReturn(false);
    }
  }

  return (
    <section className="sales-history" aria-label="Sales history">
      <div className="sales-history-heading">
        <div className="sales-history-controls">
          <label>
            Find sale
            <input
              aria-label="Search sales by sale reference"
              onChange={(event) => setSaleQuery(event.target.value)}
              placeholder="Sale reference"
              type="search"
              value={saleQuery}
            />
          </label>
          <label>
            Date
            <input
              type="date"
              value={selectedDate}
              onChange={(event) => setSelectedDate(event.target.value)}
            />
          </label>
          <button
            className="catalog-refresh"
            disabled={!isOnline || loading}
            onClick={() => setReload((count) => count + 1)}
            type="button"
          >
            Refresh
          </button>
        </div>
        <SegmentedControl
          className="sales-payment-filter"
          label="Filter sales by payment method"
          onChange={setPaymentFilter}
          options={[
            { value: "all", label: "All methods" },
            { value: "cash", label: "Cash" },
            { value: "mobile_money", label: "Mobile Money" },
            { value: "bank_transfer", label: "Bank transfer" },
          ]}
          value={paymentFilter}
        />
        {["owner", "admin"].includes(role) && (
          <Button
            disabled={!isOnline || workingReturn}
            onClick={() => void updatePackReturnPolicy()}
            type="button"
            variant="outlined"
          >
            Pack returns: {allowSinglePackReturns ? "Singles allowed" : "Sealed packs"}
          </Button>
        )}
      </div>

      {error && <p className="auth-error" role="alert">{error}</p>}
      {returnError && <p className="auth-error" role="alert">{returnError}</p>}
      {returnMessage && <p className="auth-message" role="status">{returnMessage}</p>}
      {loading ? (
        <LoadingSkeleton label="Loading sales history…" />
      ) : (
        <>
          <div className="sales-history-summary">
            <KpiCard
              helper="Filtered transactions"
              icon="sales"
              label="Total sales"
              value={formatAmount(totals.salesTotal, currencyCode)}
            />
            <KpiCard
              helper="Selected date and filters"
              icon="checkout"
              label="Transactions"
              tone="secondary"
              value={totals.transactionCount.toLocaleString()}
            />
            <KpiCard
              helper="Filtered transactions"
              icon="cash"
              label="Cash"
              tone="tertiary"
              value={formatAmount(totals.cash, currencyCode)}
            />
            <KpiCard
              helper="Filtered transactions"
              icon="mobile-money"
              label="Mobile Money"
              value={formatAmount(totals.mobileMoney, currencyCode)}
            />
          </div>

          {filteredSales.length === 0 ? (
            <div className="sales-history-empty">
              <h3>{sales.length === 0 ? `No completed sales for ${selectedDate}` : "No sales match these filters"}</h3>
              <p>{sales.length === 0 ? "Sales completed in the Point of sale view will appear here." : "Adjust the sale reference or payment method to see more transactions."}</p>
              {sales.length > 0 && (
                <Button
                  onClick={() => {
                    setSaleQuery("");
                    setPaymentFilter("all");
                  }}
                  type="button"
                  variant="tonal"
                >
                  Clear filters
                </Button>
              )}
            </div>
          ) : (
            <div className="sales-history-list">
              {filteredSales.map((sale) => {
                const saleItems = items.filter((item) => item.sale_id === sale.id);
                const salePayments = payments.filter((payment) => payment.sale_id === sale.id);
                const saleTime = new Date(sale.created_at);
                return (
                  <article className="sales-history-sale" key={sale.id}>
                    <div className="sales-history-sale-heading">
                      <div>
                        <strong>Sale · {sale.id.slice(0, 8)}</strong>
                        <span>{saleTime.toLocaleString()}</span>
                      </div>
                      <strong className="sales-history-sale-total">{formatAmount(sale.total, sale.currency_code || currencyCode)}</strong>
                    </div>
                    <div className="sales-history-details">
                      <div>
                        <h4>Items</h4>
                        {saleItems.map((item, index) => (
                          <div className="sales-history-line" key={`${sale.id}-${item.product_sku}-${index}`}>
                            <span>{item.product_name} × {Number(item.quantity).toLocaleString()}</span>
                            <strong>{formatAmount(item.line_total, sale.currency_code || currencyCode)}</strong>
                          </div>
                        ))}
                      </div>
                      <div>
                        <h4>Payments</h4>
                        {salePayments.map((payment, index) => (
                          <div className="sales-history-line" key={`${sale.id}-${payment.method}-${index}`}>
                            <span>{payment.method.replaceAll("_", " ")}</span>
                            <strong>{formatAmount(payment.amount, sale.currency_code || currencyCode)}</strong>
                          </div>
                        ))}
                      </div>
                    </div>
                    <details className="sales-return-details">
                      <summary>Record return</summary>
                      <form
                        className="sales-return-form"
                        onSubmit={(event) => void recordReturn(event, sale)}
                      >
                        {saleItems.map((item) => {
                          const alreadyReturned =
                            returnedBaseBySaleItem.get(item.id) ?? 0;
                          const remainingBase = Math.max(
                            0,
                            Number(item.quantity_base) - alreadyReturned,
                          );
                          const originalUnit = sellingUnits.find(
                            (unit) => unit.id === item.selling_unit_id,
                          );
                          const availableUnits = sellingUnits.filter(
                            (unit) =>
                              unit.product_id === item.product_id &&
                              (unit.id === item.selling_unit_id ||
                                (allowSinglePackReturns &&
                                  item.unit_factor > 1 &&
                                  unit.unit_role === "single")),
                          );
                          return (
                            <div className="sales-return-line" key={item.id}>
                              <div>
                                <strong>{item.product_name}</strong>
                                <small>
                                  Sold {Number(item.quantity).toLocaleString()} {item.unit_name}
                                  {originalUnit?.unit_role === "pack"
                                    ? ` ×${item.unit_factor}`
                                    : ""} · {remainingBase.toLocaleString()} base units still returnable
                                </small>
                              </div>
                              <select
                                aria-label={`Return unit for ${item.product_name}`}
                                className="catalog-select"
                                defaultValue={
                                  availableUnits.some(
                                    (unit) => unit.id === item.selling_unit_id,
                                  )
                                    ? item.selling_unit_id
                                    : availableUnits[0]?.id
                                }
                                name={`return-unit-${item.id}`}
                              >
                                {availableUnits.map((unit) => (
                                  <option key={unit.id} value={unit.id}>
                                    {unit.unit_name}
                                    {unit.unit_role === "pack"
                                      ? ` ×${unit.conversion_factor}`
                                      : ""}
                                  </option>
                                ))}
                              </select>
                              <input
                                aria-label={`Return quantity for ${item.product_name}`}
                                defaultValue="0"
                                min="0"
                                name={`return-quantity-${item.id}`}
                                step="1"
                                type="number"
                              />
                            </div>
                          );
                        })}
                        <label>
                          Return notes
                          <input name="return-notes" maxLength={500} />
                        </label>
                        <Button disabled={!isOnline || workingReturn} type="submit">
                          {workingReturn ? "Saving return…" : "Record return"}
                        </Button>
                      </form>
                      {returns
                        .filter((saleReturn) => saleReturn.sale_id === sale.id)
                        .map((saleReturn) => (
                          <div className="sales-return-status" key={saleReturn.id}>
                            <span>
                              {saleReturn.id.slice(0, 8)} ·{" "}
                              {formatAmount(saleReturn.total_refund, sale.currency_code || currencyCode)} ·{" "}
                              {saleReturn.refund_status}
                            </span>
                            {saleReturn.refund_status === "pending" &&
                              ["owner", "admin", "manager", "accountant"].includes(role) && (
                                <div>
                                  <Button
                                    disabled={!isOnline || workingReturn}
                                    onClick={() => void updateRefundStatus(saleReturn.id, "refunded")}
                                    type="button"
                                    variant="tonal"
                                  >
                                    Mark manually refunded
                                  </Button>
                                  <Button
                                    disabled={!isOnline || workingReturn}
                                    onClick={() => void updateRefundStatus(saleReturn.id, "rejected")}
                                    type="button"
                                    variant="outlined"
                                  >
                                    Reject refund
                                  </Button>
                                </div>
                              )}
                          </div>
                        ))}
                    </details>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
}
