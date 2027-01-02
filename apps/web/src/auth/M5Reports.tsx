import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { BootstrapIcon } from "../components/BootstrapIcon";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Chip, KpiCard } from "../components/M3Primitives";

type ReportRow = Record<string, unknown>;
type SalesTrendPoint = { date: string; count: number; total: number };
type StockActivityPoint = {
  sku: string;
  name: string;
  netQuantity: number;
  movementCount: number;
};
type PaymentMix = { cash: number; mobileMoney: number; bankTransfer: number };
type MixedUnitTotals = {
  stockValue: number;
  grossProfit: number | null;
  baseUnitsSold: number;
  lowStockCount: number;
};
type MixedTopProduct = {
  sku: string;
  name: string;
  unitCounts: string;
  baseUnitsSold: number;
  revenue: number;
};

type DashboardMetrics = {
  currency_scope: string;
  start_date: string;
  end_date: string;
  sales_total: number | string;
  sale_count: number | string;
  expense_total: number | string;
  stock_movement_count: number | string;
  low_stock_count: number | string;
  net_before_other_income: number | string;
};

function isoDate(value: Date) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function csvEscape(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

function reportRows(data: unknown, label: string): ReportRow[] {
  if (
    !data ||
    typeof data !== "object" ||
    !Array.isArray((data as { rows?: unknown }).rows)
  ) {
    throw new Error(`${label} returned an invalid response.`);
  }
  const rows = (data as { rows: unknown[] }).rows;
  if (
    rows.some(
      (row) => !row || typeof row !== "object" || Array.isArray(row),
    )
  ) {
    throw new Error(`${label} contains an invalid row.`);
  }
  return rows as ReportRow[];
}

export function M5Reports({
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
  const today = useMemo(() => new Date(), []);
  const monthStart = useMemo(() => {
    const value = new Date(today);
    value.setDate(1);
    return isoDate(value);
  }, [today]);
  const [startDate, setStartDate] = useState(monthStart);
  const [endDate, setEndDate] = useState(isoDate(today));
  const [tab, setTab] = useState<"dashboard" | "sales" | "stock" | "expenses">(
    "dashboard",
  );
  const [dashboard, setDashboard] = useState<DashboardMetrics | null>(null);
  const [salesTrend, setSalesTrend] = useState<SalesTrendPoint[]>([]);
  const [stockActivity, setStockActivity] = useState<StockActivityPoint[]>([]);
  const [paymentMix, setPaymentMix] = useState<PaymentMix>({
    cash: 0,
    mobileMoney: 0,
    bankTransfer: 0,
  });
  const [mixedUnitTotals, setMixedUnitTotals] =
    useState<MixedUnitTotals | null>(null);
  const [mixedTopProducts, setMixedTopProducts] = useState<MixedTopProduct[]>([]);
  const [report, setReport] = useState<{
    metric: string;
    definition: string;
    rows: ReportRow[];
  } | null>(null);
  const [profile, setProfile] = useState("retail");
  const [simpleStock, setSimpleStock] = useState(false);
  const [certification, setCertification] = useState<
    Record<string, unknown> | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [chartLoading, setChartLoading] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [chartError, setChartError] = useState("");
  const [message, setMessage] = useState("");
  const canView = ["owner", "admin", "manager", "accountant", "stock_clerk"].includes(role);
  const canConfigure = ["owner", "admin", "manager"].includes(role);
  const maxSalesTrend = salesTrend.reduce(
    (maximum, point) => Math.max(maximum, point.total),
    1,
  );
  const maxStockActivity = stockActivity.reduce(
    (maximum, item) => Math.max(maximum, item.movementCount),
    1,
  );
  const totalPaymentAmount =
    paymentMix.cash + paymentMix.mobileMoney + paymentMix.bankTransfer;

  useEffect(() => {
    let active = true;
    async function loadProfile() {
      if (!isOnline) return;
      const { data, error: profileError } = await client
        .from("tenant_launch_profiles")
        .select("profile, simple_stock_mode")
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (profileError) {
        if (active) setError(profileError.message);
        return;
      }
      if (active && data) {
        setProfile(data.profile);
        setSimpleStock(data.simple_stock_mode);
      }
    }
    void loadProfile();
    return () => {
      active = false;
    };
  }, [client, isOnline, tenantId]);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!isOnline) {
        if (active) {
          setLoading(false);
          setError("Connect to load live reports.");
        }
        return;
      }
      if (!canView) {
        if (active) {
          setLoading(false);
          setError("Your role does not have report access.");
        }
        return;
      }
      setLoading(true);
      setError("");
      setChartError("");
      setChartLoading(false);
      try {
        if (tab === "dashboard") {
          const { data: dashboardData, error: dashboardError } = await client.rpc(
            "get_m5_dashboard",
            {
              p_tenant_id: tenantId,
              p_branch_id: branchId,
              p_start_date: startDate,
              p_end_date: endDate,
            },
          );
          if (dashboardError) throw new Error(dashboardError.message);
          if (!dashboardData || typeof dashboardData !== "object") {
            throw new Error("Dashboard metrics returned an invalid response.");
          }
          if (active) {
            setDashboard(dashboardData as DashboardMetrics);
            setLoading(false);
            setChartLoading(true);
          }
          try {
            const [salesResult, stockResult, paymentResult, mixedResult] = await Promise.all([
              client.rpc("get_sales_report", {
                p_tenant_id: tenantId,
                p_branch_id: branchId,
                p_start_date: startDate,
                p_end_date: endDate,
              }),
              client.rpc("get_stock_report", {
                p_tenant_id: tenantId,
                p_branch_id: branchId,
                p_start_date: startDate,
                p_end_date: endDate,
              }),
              client.rpc("get_mixed_unit_stock_report", {
                p_tenant_id: tenantId,
                p_branch_id: branchId,
                p_start_date: startDate,
                p_end_date: endDate,
              }),
              client
                .from("sale_payments")
                .select("method, amount, sales!inner(branch_id, created_at, status)")
                .eq("tenant_id", tenantId)
                .eq("sales.branch_id", branchId)
                .eq("sales.status", "completed")
                .gte("sales.created_at", `${startDate}T00:00:00.000Z`)
                .lt(
                  "sales.created_at",
                  (() => {
                    const endExclusive = new Date(`${endDate}T00:00:00.000Z`);
                    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);
                    return endExclusive.toISOString();
                  })(),
                ),
            ]);
            if (salesResult.error) throw new Error(salesResult.error.message);
            if (stockResult.error) throw new Error(stockResult.error.message);
            if (paymentResult.error) throw new Error(paymentResult.error.message);
            if (mixedResult.error) throw new Error(mixedResult.error.message);

            const nextSalesTrend = reportRows(
              salesResult.data,
              "Sales trend",
            ).map((row) => {
              const date = row.sale_date;
              const count = Number(row.sale_count);
              const total = Number(row.total);
              if (
                typeof date !== "string" ||
                !Number.isFinite(count) ||
                !Number.isFinite(total)
              ) {
                throw new Error("Sales trend contains an invalid data point.");
              }
              return { date, count, total };
            });
            const nextStockActivity = reportRows(
              stockResult.data,
              "Stock activity",
            ).map((row) => {
              const sku = row.sku;
              const name = row.name;
              const netQuantity = Number(row.net_quantity);
              const movementCount = Number(row.movement_count);
              if (
                typeof sku !== "string" ||
                typeof name !== "string" ||
                !Number.isFinite(netQuantity) ||
                !Number.isFinite(movementCount)
              ) {
                throw new Error("Stock activity contains an invalid data point.");
              }
              return { sku, name, netQuantity, movementCount };
            });
            const mixedRows = reportRows(
              mixedResult.data,
              "Mixed-unit inventory report",
            );
            const stockValue = mixedRows.reduce(
              (sum, row) => sum + Number(row.stock_value),
              0,
            );
            const baseUnitsSold = mixedRows.reduce(
              (sum, row) => sum + Number(row.base_units_sold),
              0,
            );
            const completeCosts = mixedRows.every(
              (row) => row.cost_complete === true,
            );
            const lowStockCount = mixedRows.filter(
              (row) => row.below_reorder === true,
            ).length;
            const grossProfit = completeCosts
              ? mixedRows.reduce(
                  (sum, row) => sum + Number(row.gross_profit),
                  0,
                )
              : null;
            const topProducts = mixedRows
              .map((row) => {
                if (
                  typeof row.sku !== "string" ||
                  typeof row.name !== "string" ||
                  !Array.isArray(row.unit_sales)
                ) {
                  throw new Error("Mixed-unit report contains an invalid top product.");
                }
                const unitCounts = row.unit_sales.map((unit: unknown) => {
                  if (
                    !unit ||
                    typeof unit !== "object" ||
                    !("unit_name" in unit) ||
                    !("unit_count" in unit) ||
                    typeof unit.unit_name !== "string"
                  ) {
                    throw new Error("Mixed-unit report contains invalid unit counts.");
                  }
                  return `${unit.unit_count} ${unit.unit_name}`;
                });
                return {
                  sku: row.sku,
                  name: row.name,
                  unitCounts: unitCounts.join(" · "),
                  baseUnitsSold: Number(row.base_units_sold),
                  revenue: Number(row.revenue),
                };
              })
              .filter((item) => item.baseUnitsSold > 0)
              .slice(0, 5);
            if (!Number.isFinite(stockValue) || !Number.isFinite(baseUnitsSold)) {
              throw new Error("Mixed-unit report contains an invalid total.");
            }
            if (!Array.isArray(paymentResult.data)) {
              throw new Error("Payment mix returned an invalid response.");
            }
            const nextPaymentMix: PaymentMix = {
              cash: 0,
              mobileMoney: 0,
              bankTransfer: 0,
            };
            for (const payment of paymentResult.data) {
              const amount = Number(payment.amount);
              if (!Number.isFinite(amount)) {
                throw new Error("Payment mix contains an invalid amount.");
              }
              if (payment.method === "cash") nextPaymentMix.cash += amount;
              else if (payment.method === "mobile_money") {
                nextPaymentMix.mobileMoney += amount;
              } else if (payment.method === "bank_transfer") {
                nextPaymentMix.bankTransfer += amount;
              } else {
                throw new Error("Payment mix contains an unsupported method.");
              }
            }
            if (active) {
              setSalesTrend(nextSalesTrend);
              setStockActivity(nextStockActivity);
              setPaymentMix(nextPaymentMix);
              setMixedUnitTotals({
                stockValue,
                grossProfit:
                  grossProfit !== null && Number.isFinite(grossProfit)
                    ? grossProfit
                    : null,
                baseUnitsSold,
                lowStockCount,
              });
              setMixedTopProducts(topProducts);
              setChartError("");
            }
          } catch (chartLoadError) {
            if (active) {
              setSalesTrend([]);
              setStockActivity([]);
              setPaymentMix({ cash: 0, mobileMoney: 0, bankTransfer: 0 });
              setMixedUnitTotals(null);
              setMixedTopProducts([]);
              setChartError(
                chartLoadError instanceof Error
                  ? chartLoadError.message
                  : "Visual reports could not be loaded.",
              );
            }
          } finally {
            if (active) setChartLoading(false);
          }
        } else {
          const functionName =
            tab === "sales"
              ? "get_sales_report"
              : tab === "stock"
                ? "get_mixed_unit_stock_report"
                : "get_expense_report";
          const { data, error: rpcError } = await client.rpc(functionName, {
            p_tenant_id: tenantId,
            p_branch_id: branchId,
            p_start_date: startDate,
            p_end_date: endDate,
          });
          if (rpcError) throw new Error(rpcError.message);
          if (
            !data ||
            typeof data !== "object" ||
            !Array.isArray((data as { rows?: unknown }).rows)
          ) {
            throw new Error("Report returned an invalid response.");
          }
          if (active) {
            setReport({
              metric: String((data as { metric?: unknown }).metric ?? tab),
              definition: String(
                (data as { definition?: unknown }).definition ?? "",
              ),
              rows: (data as { rows: ReportRow[] }).rows,
            });
          }
        }
      } catch (loadError) {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load reports.",
          );
        }
      } finally {
        if (active) {
          setLoading(false);
          setChartLoading(false);
        }
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [branchId, canView, client, endDate, isOnline, startDate, tab, tenantId]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setWorking(true);
    try {
      const { data, error: rpcError } = await client.rpc("set_launch_profile", {
        p_tenant_id: tenantId,
        p_profile: profile,
        p_simple_stock_mode: simpleStock,
      });
      if (rpcError) throw new Error(rpcError.message);
      if (typeof data !== "string") {
        throw new Error("Launch profile update returned an invalid result.");
      }
      setMessage(`Launch profile saved: ${data.replaceAll("_", " ")}.`);
    } catch (profileError) {
      setError(
        profileError instanceof Error
          ? profileError.message
          : "Unable to save launch profile.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function certifyProfile() {
    setError("");
    setMessage("");
    setWorking(true);
    try {
      const { data, error: rpcError } = await client.rpc(
        "certify_launch_profile",
        {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
          p_profile: profile,
          p_simple_stock_mode: simpleStock,
        },
      );
      if (rpcError) throw new Error(rpcError.message);
      if (!data || typeof data !== "object") {
        throw new Error("Profile acceptance returned an invalid response.");
      }
      const result = data as Record<string, unknown>;
      setCertification(result);
      setMessage(
        result.status === "certified"
          ? "Launch profile certified."
          : `Launch profile blocked: ${String(
              result.blocked_reason ?? "Acceptance requirements were not met.",
            )}`,
      );
    } catch (profileError) {
      setError(
        profileError instanceof Error
          ? profileError.message
          : "Unable to certify launch profile.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function upgradeFromSimpleStock() {
    setError("");
    setMessage("");
    setWorking(true);
    try {
      const { data, error: rpcError } = await client.rpc(
        "upgrade_simple_stock_to_full_pos",
        {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
        },
      );
      if (rpcError) throw new Error(rpcError.message);
      if (!data || typeof data !== "object") {
        throw new Error("Simple Stock upgrade returned an invalid response.");
      }
      setProfile("retail");
      setSimpleStock(false);
      setCertification(data as Record<string, unknown>);
      setMessage(
        "Upgrade complete: existing products and stock movements were preserved.",
      );
    } catch (upgradeError) {
      setError(
        upgradeError instanceof Error
          ? upgradeError.message
          : "Unable to upgrade Simple Stock.",
      );
    } finally {
      setWorking(false);
    }
  }

  function exportCsv() {
    if (!report || report.rows.length === 0) {
      setError("No report rows are available to export.");
      return;
    }
    const columns = Object.keys(report.rows[0]);
    const csv = [
      columns.map(csvEscape).join(","),
      ...report.rows.map((row) =>
        columns.map((column) => csvEscape(row[column])).join(","),
      ),
    ].join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `apex-${report.metric}-${startDate}-to-${endDate}.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <section className="m5-reports" aria-label="Reports and dashboard">
      {tab !== "dashboard" && (
        <div className="m5-heading">
          <button
            className="outline-button"
            disabled={!report || report.rows.length === 0}
            onClick={exportCsv}
            type="button"
          >
            Export CSV
          </button>
        </div>
      )}

      <div className="m5-filter-row">
        <label>
          Start date
          <input
            type="date"
            value={startDate}
            onChange={(event) => setStartDate(event.target.value)}
          />
        </label>
        <label>
          End date
          <input
            type="date"
            value={endDate}
            onChange={(event) => setEndDate(event.target.value)}
          />
        </label>
      </div>

      {error && <p className="auth-error" role="alert">{error}</p>}
      {message && <p className="auth-message" role="status">{message}</p>}
      <div className="m5-tabs" role="tablist" aria-label="Analytics reports">
        {(["dashboard", "sales", "stock", "expenses"] as const).map((item) => (
          <button
            aria-selected={tab === item}
            className={tab === item ? "m5-tab m5-tab-active" : "m5-tab"}
            key={item}
            onClick={() => setTab(item)}
            role="tab"
            type="button"
          >
            {item[0].toUpperCase() + item.slice(1)}
          </button>
        ))}
      </div>

      {loading ? (
        <LoadingSkeleton label="Loading reports…" />
      ) : tab === "dashboard" && dashboard ? (
        <>
          <div className="m5-metrics">
            <KpiCard
              helper={`${Number(dashboard.sale_count).toLocaleString()} completed sales`}
              icon="sales"
              label="Sales"
              value={`${currencyCode} ${Number(dashboard.sales_total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}
            />
            <KpiCard
              helper="Recorded in range"
              icon="finance"
              label="Expenses"
              tone="tertiary"
              value={`${currencyCode} ${Number(dashboard.expense_total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}
            />
            <KpiCard
              helper="Selected branch"
              icon="stock"
              label="Stock movements"
              tone="secondary"
              value={Number(dashboard.stock_movement_count).toLocaleString()}
            />
            <KpiCard
              helper="At or below configured reorder level"
              icon="warning"
              label="Low stock"
              tone="error"
              value={(mixedUnitTotals?.lowStockCount ?? Number(dashboard.low_stock_count)).toLocaleString()}
            />
            {mixedUnitTotals && (
              <>
                <KpiCard
                  helper="Current stock × average base-unit cost"
                  icon="stock"
                  label="Stock valuation"
                  tone="secondary"
                  value={`${currencyCode} ${mixedUnitTotals.stockValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`}
                />
                <KpiCard
                  helper="Sales less base-unit COGS"
                  icon="finance"
                  label="Gross profit"
                  tone="tertiary"
                  value={
                    mixedUnitTotals.grossProfit === null
                      ? "Incomplete cost history"
                      : `${currencyCode} ${mixedUnitTotals.grossProfit.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`
                  }
                />
                <KpiCard
                  helper="All selected unit quantities converted to base"
                  icon="products"
                  label="Base units sold"
                  value={mixedUnitTotals.baseUnitsSold.toLocaleString()}
                />
              </>
            )}
          </div>
          <p className="m5-data-note">
            Live branch metrics · {dashboard.start_date} to {dashboard.end_date} ·
            {" "}
            <Chip icon="finance" tone="secondary">
              Net before other income: {currencyCode} {Number(dashboard.net_before_other_income).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
            </Chip>
          </p>
          {chartError && (
            <p className="auth-error" role="alert">
              Visual reports unavailable: {chartError} Dashboard metrics remain available.
            </p>
          )}
          {chartLoading ? (
            <LoadingSkeleton label="Loading visual reports…" />
          ) : (
          <div className="m5-chart-grid">
            <article className="m5-chart-card">
              <div className="m5-chart-heading">
                <div><h3>Sales trend</h3><p>Daily completed sales</p></div>
                <strong>{currencyCode} {salesTrend.reduce((sum, point) => sum + point.total, 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</strong>
              </div>
              {salesTrend.length === 0 ? (
                <p className="branch-empty">No sales in this date range.</p>
              ) : (
                <div
                  className="m5-sales-bars"
                  role="list"
                  aria-label="Daily sales trend values"
                >
                  {salesTrend.slice(-14).map((point) => {
                    const height = Math.max(4, (point.total / maxSalesTrend) * 100);
                    return (
                      <div className="m5-sales-bar-item" key={point.date} role="listitem" title={`${point.date}: ${currencyCode} ${point.total.toFixed(2)} · ${point.count} sales`}>
                        <span aria-hidden="true" style={{ height: `${height}%` }} />
                        <small>{point.date.slice(5)}</small>
                        <span className="screen-reader-only">
                          {point.date}: {currencyCode} {point.total.toFixed(2)} from {point.count} sales
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </article>
            <article className="m5-chart-card">
              <div className="m5-chart-heading">
                <div><h3>Top products</h3><p>Sales count and total base units</p></div>
              </div>
              {mixedTopProducts.length === 0 ? (
                <p className="branch-empty">No unit sales in this date range.</p>
              ) : (
                <div className="m5-stock-bars" role="list" aria-label="Top products by base units sold">
                  {mixedTopProducts.map((product) => (
                    <div className="m5-stock-row" key={product.sku} role="listitem">
                      <div>
                        <strong>{product.name}</strong>
                        <span>
                          {product.sku} · {product.unitCounts || "0 units"} ·{" "}
                          {product.baseUnitsSold.toLocaleString()} base units
                        </span>
                      </div>
                      <small>
                        {currencyCode} {product.revenue.toLocaleString(undefined, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 4,
                        })}
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </article>
            <article className="m5-chart-card">
              <div className="m5-chart-heading">
                <div><h3>Payment mix</h3><p>Completed payment allocations</p></div>
                <strong>{currencyCode}</strong>
              </div>
              {(() => {
                const total = totalPaymentAmount;
                if (total === 0) {
                  return <p className="branch-empty">No payments in this date range.</p>;
                }
                const cashStop = (paymentMix.cash / total) * 100;
                const mobileStop = cashStop + (paymentMix.mobileMoney / total) * 100;
                return (
                  <div className="m5-payment-mix">
                    <div
                      className="m5-payment-donut"
                      role="img"
                      aria-label={`Payment mix: cash ${cashStop.toFixed(0)} percent, mobile money ${((paymentMix.mobileMoney / total) * 100).toFixed(0)} percent, bank transfer ${((paymentMix.bankTransfer / total) * 100).toFixed(0)} percent`}
                      style={{ background: `conic-gradient(#0f6cbd 0 ${cashStop}%, #22b8e6 ${cashStop}% ${mobileStop}%, #14a38b ${mobileStop}% 100%)` }}
                    >
                      <span>{currencyCode}<strong>{total.toLocaleString(undefined, { maximumFractionDigits: 0 })}</strong></span>
                    </div>
                    <div className="m5-payment-legend">
                      {([
                        ["Cash", paymentMix.cash, "#0f6cbd"],
                        ["Mobile Money", paymentMix.mobileMoney, "#22b8e6"],
                        ["Bank transfer", paymentMix.bankTransfer, "#14a38b"],
                      ] as const).map(([label, amount, color]) => (
                        <div key={label}>
                          <i style={{ background: color }} />
                          <span>{label}</span>
                          <strong>{((amount / total) * 100).toFixed(0)}%</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </article>
            <article className="m5-chart-card">
              <div className="m5-chart-heading">
                <div><h3>Stock activity</h3><p>Most active products by movement count</p></div>
                <strong>{stockActivity.reduce((sum, item) => sum + item.movementCount, 0)} movements</strong>
              </div>
              {stockActivity.length === 0 ? (
                <p className="branch-empty">No stock movements in this date range.</p>
              ) : (
                <div className="m5-stock-bars" role="list" aria-label="Stock activity by product">
                  {stockActivity
                    .slice()
                    .sort((left, right) => right.movementCount - left.movementCount)
                    .slice(0, 5)
                    .map((item) => {
                      return (
                        <div className="m5-stock-row" key={`${item.sku}:${item.name}`} role="listitem">
                          <div><strong>{item.name}</strong><span>{item.sku} · {item.netQuantity > 0 ? "+" : ""}{item.netQuantity} net units</span></div>
                          <span className="m5-stock-track"><i style={{ width: `${Math.max(4, (item.movementCount / maxStockActivity) * 100)}%` }} /></span>
                          <small>{item.movementCount}</small>
                        </div>
                      );
                    })}
                </div>
              )}
            </article>
          </div>
          )}
        </>
      ) : report ? (
        <div className="m5-report-panel">
          <div className="m5-report-heading">
            <h3>{report.metric[0].toUpperCase() + report.metric.slice(1)} report</h3>
            <p>{report.definition}</p>
          </div>
          {report.rows.length === 0 ? (
            <p className="branch-empty">No rows match this branch and date range.</p>
          ) : (
            <div className="m5-table-wrap">
              <table className="m5-table">
                <thead>
                  <tr>
                    {Object.keys(report.rows[0]).map((column) => (
                      <th key={column}>{column.replaceAll("_", " ")}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row, index) => (
                    <tr key={index}>
                      {Object.keys(report.rows[0]).map((column) => (
                        <td key={column}>
                          {typeof row[column] === "object"
                            ? JSON.stringify(row[column])
                            : String(row[column] ?? "")}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {canConfigure && (
        <details className="m5-admin-disclosure">
          <summary>
            <span>
              <strong>Admin &amp; readiness</strong>
              <small>Business profile and acceptance checks</small>
            </span>
            <BootstrapIcon name="chevron" />
          </summary>
          <form className="m5-profile-panel" onSubmit={saveProfile}>
            <div>
              <h3>Launch profile</h3>
              <p>Certify the current branch business profile and stock-only launch mode.</p>
            </div>
            <label>
              Profile
              <select value={profile} onChange={(event) => setProfile(event.target.value)}>
                <option value="retail">Retail</option>
                <option value="simple_stock">Simple Stock</option>
                <option value="supermarket">Supermarket</option>
                <option value="pharmacy">Pharmacy</option>
                <option value="restaurant">Restaurant</option>
                <option value="hospitality">Hospitality</option>
              </select>
            </label>
            <label className="m5-checkbox">
              <input
                type="checkbox"
                checked={simpleStock}
                onChange={(event) => setSimpleStock(event.target.checked)}
              />
              Simple Stock Mode
            </label>
            <button className="auth-button" disabled={!isOnline || working} type="submit">
              Save profile
            </button>
            <div className="m5-profile-actions">
              <button
                className="outline-button"
                disabled={!isOnline || working}
                onClick={() => void certifyProfile()}
                type="button"
              >
                Run acceptance
              </button>
              {simpleStock && (
                <button
                  className="outline-button"
                  disabled={!isOnline || working}
                  onClick={() => void upgradeFromSimpleStock()}
                  type="button"
                >
                  Upgrade to full POS
                </button>
              )}
            </div>
            {certification && (
              <p className="m5-certification-status" role="status">
                {String(certification.status ?? "pending")} ·{" "}
                {String(certification.migration_required === false
                  ? "No data migration required"
                  : certification.blocked_reason ?? "Acceptance result available")}
              </p>
            )}
          </form>
        </details>
      )}
    </section>
  );
}
