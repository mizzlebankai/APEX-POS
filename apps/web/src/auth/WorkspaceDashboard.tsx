import { useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { BranchCatalog } from "./BranchCatalog";
import { LiveBranchOverview } from "./LiveBranchOverview";
import { SaleCheckout } from "./SaleCheckout";
import { SyncCenter } from "./SyncCenter";
import { M4Operations } from "./M4Operations";
import { M5Reports } from "./M5Reports";
import { M6Launch } from "./M6Launch";
import { SalesHistory } from "./SalesHistory";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { BootstrapIcon } from "../components/BootstrapIcon";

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

type DashboardSection =
  | "Overview"
  | "Point of sale"
  | "Sales history"
  | "Catalog & inventory"
  | "Purchasing & operations"
  | "Reports & analytics"
  | "Launch readiness"
  | "Offline & sync";

export function WorkspaceDashboard({
  client,
  localVault,
  userId,
  email,
  tenants,
  tenant,
  branch,
  signOutError,
  workspaceCacheWarning,
  onTenantChange,
  onBranchChange,
  onBranchCreated,
  onSignOut,
}: {
  client: SupabaseClient;
  localVault: EncryptedSessionStorage;
  userId: string;
  email: string;
  tenants: WorkspaceTenant[];
  tenant: WorkspaceTenant;
  branch: WorkspaceBranch;
  signOutError: string;
  workspaceCacheWarning: string;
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
              <BootstrapIcon name="overview" className="workspace-nav-icon" />
              <span>Overview</span>
            </button>
            <button
              className={`nav-item ${section === "Point of sale" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Point of sale")}
              aria-current={section === "Point of sale" ? "page" : undefined}
              type="button"
            >
              <BootstrapIcon name="checkout" className="workspace-nav-icon" />
              <span>Point of sale</span>
            </button>
            <button
              className={`nav-item ${section === "Catalog & inventory" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Catalog & inventory")}
              aria-current={
                section === "Catalog & inventory" ? "page" : undefined
              }
              type="button"
            >
              <BootstrapIcon name="stock" className="workspace-nav-icon" />
              <span>Catalog & inventory</span>
            </button>
            <button
              className={`nav-item ${section === "Sales history" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Sales history")}
              aria-current={section === "Sales history" ? "page" : undefined}
              type="button"
            >
              <BootstrapIcon name="sales" className="workspace-nav-icon" />
              <span>Sales history</span>
            </button>
            <button
              className={`nav-item ${section === "Purchasing & operations" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Purchasing & operations")}
              aria-current={
                section === "Purchasing & operations" ? "page" : undefined
              }
              type="button"
            >
              <BootstrapIcon name="purchases" className="workspace-nav-icon" />
              <span>Purchasing & operations</span>
            </button>
            <button
              className={`nav-item ${section === "Reports & analytics" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Reports & analytics")}
              aria-current={
                section === "Reports & analytics" ? "page" : undefined
              }
              type="button"
            >
              <BootstrapIcon name="reports" className="workspace-nav-icon" />
              <span>Reports & analytics</span>
            </button>
            <button
              className={`nav-item ${section === "Launch readiness" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Launch readiness")}
              aria-current={
                section === "Launch readiness" ? "page" : undefined
              }
              type="button"
            >
              <BootstrapIcon name="rocket" className="workspace-nav-icon" />
              <span>Launch readiness</span>
            </button>
            <button
              className={`nav-item ${section === "Offline & sync" ? "nav-item-active" : ""}`}
              onClick={() => navigate("Offline & sync")}
              aria-current={section === "Offline & sync" ? "page" : undefined}
              type="button"
            >
              <BootstrapIcon name="sync" className="workspace-nav-icon" />
              <span>Offline & sync</span>
            </button>
          </div>
        </nav>

        <div className="sidebar-bottom">
          <div className="sync-card">
            <div className={`sync-indicator ${isOnline ? "" : "sync-indicator-offline"}`}><span /></div>
            <div>
              <strong>{isOnline ? "Network online" : "Offline · limited access"}</strong>
              <span>
                {isOnline
                  ? "Branch snapshots encrypted on this device"
                  : "Encrypted snapshots · stock queue"}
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
            <BootstrapIcon name="signout" />
            <span>Sign out</span>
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
            <BootstrapIcon name="menu" />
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
              {isOnline ? "Network online" : "Offline · sync queued"}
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
            You’re offline. Previously loaded branch snapshots are encrypted on
            this device and may be stale. Stock adjustments can queue only after
            branch-device registration; other changes remain disabled.
          </div>
        )}
        {workspaceCacheWarning && (
          <div className="auth-error" role="alert">{workspaceCacheWarning}</div>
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
                  : section === "Catalog & inventory"
                    ? isOnline
                      ? "Manage products, prices, and branch stock."
                      : "Encrypted branch snapshot; eligible stock changes queue for sync."
                    : section === "Point of sale"
                      ? isOnline
                        ? "Complete branch-scoped cash and verified MTN Ghana MoMo sales."
                        : "Cash checkout requires a live stock check in this first slice."
                    : section === "Sales history"
                      ? isOnline
                        ? "Review completed sales, close-of-day totals, and payment allocations."
                        : "Sales history requires a live connection."
                    : section === "Purchasing & operations"
                      ? isOnline
                        ? "Manage suppliers, purchasing, transfers, expenses, and low stock."
                        : "M4 operations require a live connection."
                    : section === "Reports & analytics"
                      ? isOnline
                        ? "Review live KPIs, reports, exports, and launch profiles."
                        : "Reports require a live connection."
                    : section === "Launch readiness"
                      ? isOnline
                        ? "Record hardening checks, hardware compatibility, and pilot sign-off."
                        : "Launch readiness requires a live connection."
                      : isOnline
                        ? "Review queued stock adjustments, retries, and conflicts."
                        : "Review encrypted local stock work; sync actions resume when online."}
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
                localVault={localVault}
                tenantId={tenant.id}
              />
              <section className="workspace-next-card">
                <div className="placeholder-mark" aria-hidden="true">▣</div>
                <div>
                  <div className="card-kicker">MILESTONE M2 · SYNC</div>
                  <h2>Encrypted stock adjustments</h2>
                  <p>
                    Branch snapshots are protected locally, and eligible stock
                    adjustments sync in device order with retry and conflict
                    review.
                  </p>
                </div>
                <button
                  className="outline-button"
                  onClick={() => navigate("Offline & sync")}
                  type="button"
                >
                  Open Sync Centre
                </button>
              </section>
            </>
          ) : section === "Catalog & inventory" ? (
            <BranchCatalog
              branchId={branch.id}
              client={client}
              currencyCode={tenant.currency_code}
              localVault={localVault}
              role={tenant.role}
              tenantId={tenant.id}
              userId={userId}
            />
          ) : section === "Point of sale" ? (
            <SaleCheckout
              branchId={branch.id}
              client={client}
              currencyCode={tenant.currency_code}
              localVault={localVault}
              role={tenant.role}
              tenantId={tenant.id}
            />
          ) : section === "Sales history" ? (
            <SalesHistory
              branchId={branch.id}
              client={client}
              currencyCode={tenant.currency_code}
              role={tenant.role}
              tenantId={tenant.id}
            />
          ) : section === "Purchasing & operations" ? (
            <M4Operations
              branchId={branch.id}
              branches={tenant.branches}
              client={client}
              currencyCode={tenant.currency_code}
              role={tenant.role}
              tenantId={tenant.id}
            />
          ) : section === "Reports & analytics" ? (
            <M5Reports
              branchId={branch.id}
              client={client}
              currencyCode={tenant.currency_code}
              role={tenant.role}
              tenantId={tenant.id}
            />
          ) : section === "Launch readiness" ? (
            <M6Launch
              branchId={branch.id}
              client={client}
              role={tenant.role}
              tenantId={tenant.id}
            />
          ) : (
            <SyncCenter
              branchId={branch.id}
              branchName={branch.name}
              client={client}
              localVault={localVault}
              role={tenant.role}
              tenantId={tenant.id}
              userId={userId}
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
