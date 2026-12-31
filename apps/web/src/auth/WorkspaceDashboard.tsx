import { useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { BranchCatalog } from "./BranchCatalog";
import { LiveBranchOverview } from "./LiveBranchOverview";
import { useNetworkStatus } from "../lib/useNetworkStatus";

export type WorkspaceBranch = {
  id: string;
  tenant_id: string;
  code: string;
  name: string;
  timezone: string | null;
  is_active: boolean;
};

export type WorkspaceTenant = {
  id: string;
  name: string;
  currency_code: string;
  timezone: string;
  role: string;
  branches: WorkspaceBranch[];
};

type DashboardSection = "Overview" | "Catalog & inventory";

export function WorkspaceDashboard({
  client,
  email,
  tenants,
  tenant,
  branch,
  signOutError,
  onTenantChange,
  onBranchChange,
  onBranchCreated,
  onSignOut,
}: {
  client: SupabaseClient;
  email: string;
  tenants: WorkspaceTenant[];
  tenant: WorkspaceTenant;
  branch: WorkspaceBranch;
  signOutError: string;
  onTenantChange: (tenantId: string) => void;
  onBranchChange: (branchId: string) => void;
  onBranchCreated: (branch: WorkspaceBranch) => void;
  onSignOut: () => void;
}) {
  const [section, setSection] = useState<DashboardSection>("Overview");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [branchFormOpen, setBranchFormOpen] = useState(false);
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [branchError, setBranchError] = useState("");
  const [branchMessage, setBranchMessage] = useState("");
  const activeBranches = tenant.branches.filter((item) => item.is_active);
  const canManageBranches = ["owner", "admin"].includes(tenant.role);
  const isOnline = useNetworkStatus();
  const initials = email
    .split("@")[0]
    .split(/[._-]/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0].toUpperCase())
    .join("");

  async function createBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBranchError("");
    setBranchMessage("");
    if (!isOnline) {
      setBranchError("Connect to the internet before creating a branch.");
      return;
    }

    const form = event.currentTarget;
    const formData = new FormData(form);
    const code = String(formData.get("branch-code") ?? "").trim().toUpperCase();
    const name = String(formData.get("branch-name") ?? "").trim();
    const timezone =
      String(formData.get("branch-timezone") ?? "").trim() || tenant.timezone;

    if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(code)) {
      setBranchError(
        "Use up to 20 uppercase letters, numbers, hyphens, or underscores.",
      );
      return;
    }
    if (!name || name.length > 120) {
      setBranchError("Enter a branch name between 1 and 120 characters.");
      return;
    }

    setCreatingBranch(true);
    try {
      const { data: branchId, error } = await client.rpc("create_branch", {
        p_tenant_id: tenant.id,
        p_code: code,
        p_name: name,
        p_timezone: timezone,
      });

      if (error) throw new Error(error.message);
      if (typeof branchId !== "string") {
        throw new Error("Branch creation returned an invalid result.");
      }

      const createdBranch: WorkspaceBranch = {
        id: branchId,
        tenant_id: tenant.id,
        code,
        name,
        timezone,
        is_active: true,
      };
      onBranchCreated(createdBranch);
      form.reset();
      setBranchMessage(`${name} is ready and selected.`);
      setBranchFormOpen(false);
    } catch (error) {
      setBranchError(
        error instanceof Error
          ? error.message
          : "Unable to create the branch. Check your connection and try again.",
      );
    } finally {
      setCreatingBranch(false);
    }
  }

  function navigate(nextSection: DashboardSection) {
    setSection(nextSection);
    setMobileNavOpen(false);
  }

  return (
    <div className="app-shell workspace-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <img src="/assets/Apex%20Labs%20Logo.jpeg" alt="APEX Labs" />
          <span className="brand-product">POINT OF SALE</span>
        </div>

        <div className="workspace-switchers">
          <label className="workspace-field-label" htmlFor="business-select">
            BUSINESS
          </label>
          {tenants.length > 1 ? (
            <select
              className="workspace-switch-select"
              disabled={!isOnline}
              id="business-select"
              onChange={(event) => onTenantChange(event.target.value)}
              value={tenant.id}
            >
              {tenants.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="workspace-business-name">{tenant.name}</div>
          )}
          <label className="workspace-field-label" htmlFor="branch-select">
            ACTIVE BRANCH
          </label>
          <select
            className="workspace-switch-select"
            disabled={!isOnline}
            id="branch-select"
            onChange={(event) => onBranchChange(event.target.value)}
            value={branch.id}
          >
            {activeBranches.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.code})
              </option>
            ))}
          </select>
          <span className="workspace-role-label">
            {tenant.role} · {tenant.currency_code}
          </span>
        </div>

        <nav className="primary-nav" aria-label="Main navigation">
          <div className="nav-group">
            <span className="nav-group-label">Workspace</span>
            <button
              className={`nav-item ${section === "Overview" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Overview")}
              aria-current={section === "Overview" ? "page" : undefined}
              type="button"
            >
              <span className="workspace-nav-icon" aria-hidden="true">▦</span>
              <span>Overview</span>
            </button>
            <button
              className={`nav-item ${section === "Catalog & inventory" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Catalog & inventory")}
              aria-current={
                section === "Catalog & inventory" ? "page" : undefined
              }
              type="button"
            >
              <span className="workspace-nav-icon" aria-hidden="true">◈</span>
              <span>Catalog & inventory</span>
            </button>
            <div className="nav-item nav-item-disabled" aria-disabled="true">
              <span className="workspace-nav-icon" aria-hidden="true">↻</span>
              <span>Offline & sync · M2</span>
            </div>
          </div>
        </nav>

        <div className="sidebar-bottom">
          <div className="sync-card">
            <div className={`sync-indicator ${isOnline ? "" : "sync-indicator-offline"}`}><span /></div>
            <div>
              <strong>{isOnline ? "Network online" : "Offline · view only"}</strong>
              <span>
                {isOnline
                  ? "Cloud requests checked when used"
                  : "No business data is stored offline"}
              </span>
            </div>
          </div>
          <div className="user-profile">
            <div className="user-avatar">{initials || "U"}</div>
            <div className="user-meta">
              <strong>{email}</strong>
              <span>{tenant.role}</span>
            </div>
          </div>
          <button
            className="workspace-signout"
            onClick={onSignOut}
            type="button"
          >
            Sign out
          </button>
        </div>
      </aside>

      {mobileNavOpen && (
        <button
          className="scrim"
          aria-label="Close navigation"
          onClick={() => setMobileNavOpen(false)}
          type="button"
        />
      )}

      <main className="main-content">
        <header className="topbar">
          <button
            className="icon-button mobile-menu"
            aria-label="Open navigation"
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen(true)}
            type="button"
          >
            <span aria-hidden="true">☰</span>
          </button>
          <div className="breadcrumb">
            <span>Workspace</span>
            <span className="breadcrumb-slash">/</span>
            <strong>{section}</strong>
          </div>
          <div className="topbar-actions">
            <div
              className={`online-status ${isOnline ? "" : "offline-status"}`}
              role="status"
              aria-live="polite"
            >
              <span className="status-dot" />
              {isOnline ? "Network online" : "Offline · view only"}
            </div>
            {canManageBranches && (
              <button
                className="outline-button"
                disabled={!isOnline}
                onClick={() => {
                  setBranchFormOpen((open) => !open);
                  setBranchError("");
                  setBranchMessage("");
                }}
                type="button"
              >
                {branchFormOpen ? "Close branch form" : "Add branch"}
              </button>
            )}
          </div>
        </header>

        {!isOnline && (
          <div className="offline-notice" role="status">
            You’re offline. Only data already loaded in this tab is available;
            business data is not saved locally. Changes are disabled.
          </div>
        )}

        <div className="page-content workspace-content">
          <section className="welcome-row">
            <div>
              <div className="date-line">
                <span className="date-spark">✳</span>
                APEX POS <span className="date-separator">·</span>{" "}
                {tenant.name} <span className="date-separator">·</span>{" "}
                {branch.name}
              </div>
              <h1>{section}</h1>
              <p className="welcome-subtitle">
                {section === "Overview"
                  ? isOnline
                    ? "Business data, scoped to your selected branch."
                    : "Offline view of data already loaded in this tab."
                  : isOnline
                    ? "Manage products, prices, and branch stock."
                    : "Offline view only; reconnect to make changes."}
              </p>
            </div>
          </section>

          {(signOutError || branchError || branchMessage) && (
            <div
              className={branchError || signOutError ? "auth-error" : "auth-message"}
              role={branchError || signOutError ? "alert" : "status"}
            >
              {signOutError || branchError || branchMessage}
            </div>
          )}

          {branchFormOpen && canManageBranches && (
            <section className="workspace-branch-form-panel">
              <div>
                <div className="card-kicker">BRANCH MANAGEMENT</div>
                <h2>Add a branch</h2>
                <p>New branches are restricted to active tenant owners and admins.</p>
              </div>
              <form className="auth-form workspace-branch-form" onSubmit={createBranch}>
                <label htmlFor="dashboard-branch-name">Branch name</label>
                <input
                  autoComplete="organization"
                  disabled={!isOnline}
                  id="dashboard-branch-name"
                  maxLength={120}
                  name="branch-name"
                  required
                />
                <label htmlFor="dashboard-branch-code">Branch code</label>
                <input
                  autoCapitalize="characters"
                  disabled={!isOnline}
                  id="dashboard-branch-code"
                  maxLength={20}
                  name="branch-code"
                  pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,19}"
                  required
                />
                <label htmlFor="dashboard-branch-timezone">Time zone</label>
                <input
                  defaultValue={tenant.timezone}
                  disabled={!isOnline}
                  id="dashboard-branch-timezone"
                  name="branch-timezone"
                  required
                />
                {branchError && (
                  <p className="auth-error" role="alert">{branchError}</p>
                )}
                <button
                  className="auth-button"
                  disabled={creatingBranch || !isOnline}
                  type="submit"
                >
                  {creatingBranch ? "Creating branch…" : "Create branch"}
                </button>
              </form>
            </section>
          )}

          {section === "Overview" ? (
            <>
              <section className="snapshot-bar" aria-label="Selected business context">
                <div className="snapshot-main">
                  <div className="branch-mark">
                    {branch.code.slice(0, 2)}
                  </div>
                  <div>
                    <span className="eyebrow">ACTIVE BRANCH</span>
                    <strong>{branch.name}</strong>
                  </div>
                </div>
                <div className="snapshot-divider" />
                <div className="snapshot-detail">
                  <span className="eyebrow">BUSINESS CURRENCY</span>
                  <strong>{tenant.currency_code}</strong>
                </div>
                <div className="snapshot-divider snapshot-hide-mobile" />
                <div className="snapshot-detail snapshot-hide-mobile">
                  <span className="eyebrow">TIME ZONE</span>
                  <strong>{branch.timezone ?? tenant.timezone}</strong>
                </div>
              </section>
              <LiveBranchOverview
                accessibleBranchCount={activeBranches.length}
                branchId={branch.id}
                client={client}
                tenantId={tenant.id}
              />
              <section className="workspace-next-card">
                <div className="placeholder-mark" aria-hidden="true">▣</div>
                <div>
                  <div className="card-kicker">NEXT MILESTONE · M2</div>
                  <h2>Offline engine and synchronization</h2>
                  <p>
                    The next phase adds durable local work and safe synchronization.
                    Checkout follows in M3 and will use this foundation for
                    offline sales.
                  </p>
                </div>
                <button
                  className="outline-button"
                  onClick={() => navigate("Catalog & inventory")}
                  type="button"
                >
                  View catalog
                </button>
              </section>
            </>
          ) : (
            <BranchCatalog
              branchId={branch.id}
              client={client}
              currencyCode={tenant.currency_code}
              role={tenant.role}
              tenantId={tenant.id}
            />
          )}

          <footer className="workspace-footer">
            <span>
              APEX POS <i />{" "}
              {isOnline ? "Tenant and branch data" : "Data shown from this tab only"}
            </span>
            <span>{tenant.name} · {branch.code}</span>
          </footer>
        </div>
      </main>
    </div>
  );
}
