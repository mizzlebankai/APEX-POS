import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";

type ReportRow = Record<string, unknown>;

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
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const canView = ["owner", "admin", "manager", "accountant", "stock_clerk"].includes(role);
  const canConfigure = ["owner", "admin", "manager"].includes(role);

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
      try {
        if (tab === "dashboard") {
          const { data, error: rpcError } = await client.rpc("get_m5_dashboard", {
            p_tenant_id: tenantId,
            p_branch_id: branchId,
            p_start_date: startDate,
            p_end_date: endDate,
          });
          if (rpcError) throw new Error(rpcError.message);
          if (!data || typeof data !== "object") {
            throw new Error("Dashboard metrics returned an invalid response.");
          }
          if (active) setDashboard(data as DashboardMetrics);
        } else {
          const functionName =
            tab === "sales"
              ? "get_sales_report"
              : tab === "stock"
                ? "get_stock_report"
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
        if (active) setLoading(false);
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
      <div className="m5-heading">
        <div>
          <div className="auth-kicker">MILESTONE M5 · ANALYTICS</div>
          <h2>Dashboard & reports</h2>
        </div>
        {tab !== "dashboard" && (
          <button
            className="outline-button"
            disabled={!report || report.rows.length === 0}
            onClick={exportCsv}
            type="button"
          >
            Export CSV
          </button>
        )}
      </div>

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
        <div className="auth-loading" role="status">Loading reports…</div>
      ) : tab === "dashboard" && dashboard ? (
        <>
          <div className="m5-metrics">
            <article>
              <span>Sales</span>
              <strong>{currencyCode} {Number(dashboard.sales_total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</strong>
              <small>{Number(dashboard.sale_count).toLocaleString()} completed sales</small>
            </article>
            <article>
              <span>Expenses</span>
              <strong>{currencyCode} {Number(dashboard.expense_total).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}</strong>
              <small>Recorded in range</small>
            </article>
            <article>
              <span>Stock movements</span>
              <strong>{Number(dashboard.stock_movement_count).toLocaleString()}</strong>
              <small>Selected branch</small>
            </article>
            <article>
              <span>Low stock</span>
              <strong>{Number(dashboard.low_stock_count).toLocaleString()}</strong>
              <small>At or below 5 units</small>
            </article>
          </div>
          <p className="m5-data-note">
            Live branch metrics · {dashboard.start_date} to {dashboard.end_date} ·
            Net before other income: {currencyCode} {Number(dashboard.net_before_other_income).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
          </p>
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
      )}
    </section>
  );
}
