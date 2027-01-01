import { useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";

type Sale = {
  id: string;
  created_at: string;
  total: number | string;
  subtotal: number | string;
  currency_code: string;
  status: string;
};

type SaleItem = {
  sale_id: string;
  product_name: string;
  product_sku: string;
  quantity: number | string;
  unit_price: number | string;
  line_total: number | string;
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
  const [sales, setSales] = useState<Sale[]>([]);
  const [items, setItems] = useState<SaleItem[]>([]);
  const [payments, setPayments] = useState<SalePayment[]>([]);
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
          return;
        }

        const [itemsResult, paymentsResult] = await Promise.all([
          client
            .from("sale_items")
            .select("sale_id, product_name, product_sku, quantity, unit_price, line_total")
            .eq("tenant_id", tenantId)
            .in("sale_id", saleIds),
          client
            .from("sale_payments")
            .select("sale_id, method, amount, verification_status")
            .eq("tenant_id", tenantId)
            .in("sale_id", saleIds),
        ]);
        if (itemsResult.error) throw new Error(itemsResult.error.message);
        if (paymentsResult.error) throw new Error(paymentsResult.error.message);
        if (!active) return;
        setItems((itemsResult.data ?? []) as SaleItem[]);
        setPayments((paymentsResult.data ?? []) as SalePayment[]);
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
  }, [branchId, canView, client, isOnline, reload, selectedDate, tenantId]);

  const totals = useMemo(() => {
    const salesTotal = sales.reduce((sum, sale) => sum + Number(sale.total), 0);
    const cash = payments
      .filter((payment) => payment.method === "cash")
      .reduce((sum, payment) => sum + Number(payment.amount), 0);
    const mobileMoney = payments
      .filter((payment) => payment.method === "mobile_money")
      .reduce((sum, payment) => sum + Number(payment.amount), 0);
    const bank = payments
      .filter((payment) => payment.method === "bank_transfer")
      .reduce((sum, payment) => sum + Number(payment.amount), 0);
    return { salesTotal, cash, mobileMoney, bank };
  }, [payments, sales]);

  return (
    <section className="sales-history" aria-label="Sales history">
      <div className="sales-history-heading">
        <div>
          <div className="auth-kicker">CLOSED-DAY SALES</div>
          <h2>Sales history</h2>
          <p>Completed transactions and payment totals for the selected day.</p>
        </div>
        <div className="sales-history-controls">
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
      </div>

      {error && <p className="auth-error" role="alert">{error}</p>}
      {loading ? (
        <div className="auth-loading" role="status">Loading sales history…</div>
      ) : (
        <>
          <div className="sales-history-summary">
            <article><span>Total sales</span><strong>{formatAmount(totals.salesTotal, currencyCode)}</strong></article>
            <article><span>Transactions</span><strong>{sales.length}</strong></article>
            <article><span>Cash</span><strong>{formatAmount(totals.cash, currencyCode)}</strong></article>
            <article><span>Mobile Money</span><strong>{formatAmount(totals.mobileMoney, currencyCode)}</strong></article>
          </div>

          {sales.length === 0 ? (
            <div className="sales-history-empty">
              <h3>No completed sales for {selectedDate}</h3>
              <p>Sales completed in the Point of sale view will appear here.</p>
            </div>
          ) : (
            <div className="sales-history-list">
              {sales.map((sale) => {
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
