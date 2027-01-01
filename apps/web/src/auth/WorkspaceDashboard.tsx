import { useEffect, useRef, useState, type FormEvent } from "react";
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

const dashboardSections: DashboardSection[] = [
  "Overview",
  "Point of sale",
  "Sales history",
  "Catalog & inventory",
  "Purchasing & operations",
  "Reports & analytics",
  "Launch readiness",
  "Offline & sync",
];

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
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [branchFormOpen, setBranchFormOpen] = useState(false);
  const [catalogCreateRequested, setCatalogCreateRequested] = useState(false);
  const [operationsTab, setOperationsTab] = useState<
    "suppliers" | "purchasing" | "transfers" | "expenses" | "reconciliation"
  >("suppliers");
  const [creatingBranch, setCreatingBranch] = useState(false);
  const [branchError, setBranchError] = useState("");
  const [branchMessage, setBranchMessage] = useState("");
  const activeBranches = tenant.branches.filter((item) => item.is_active);
  const canManageBranches = ["owner", "admin"].includes(tenant.role);
  const canManageProducts = [
    "owner",
    "admin",
    "manager",
    "stock_clerk",
  ].includes(tenant.role);
  const canManageOperations = [
    "owner",
    "admin",
    "manager",
    "accountant",
  ].includes(tenant.role);
  const canCheckout = ["owner", "admin", "manager", "cashier"].includes(
    tenant.role,
  );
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

  function navigate(
    nextSection: DashboardSection,
    options?: {
      createProduct?: boolean;
      operationsTab?: "suppliers" | "purchasing" | "transfers" | "expenses" | "reconciliation";
    },
  ) {
    setSection(nextSection);
    setMobileNavOpen(false);
    setCatalogCreateRequested(options?.createProduct ?? false);
    setOperationsTab(options?.operationsTab ?? "suppliers");
  }

  useEffect(() => {
    document.title = `APEX POS · ${section}`;
  }, [section]);

  useEffect(() => {
    function handleWorkspaceShortcut(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
        setSearchQuery("");
        setActiveSearchIndex(0);
        setActiveSearchIndex(0);
      } else if (event.key === "Escape") {
        setSearchOpen(false);
      }
    }
    window.addEventListener("keydown", handleWorkspaceShortcut);
    return () => window.removeEventListener("keydown", handleWorkspaceShortcut);
  }, []);

  useEffect(() => {
    if (searchOpen) searchInputRef.current?.focus();
  }, [searchOpen]);

  const searchResults = dashboardSections.filter((item) =>
    item.toLocaleLowerCase().includes(searchQuery.trim().toLocaleLowerCase()),
  );
  const searchShortcut = navigator.userAgent.includes("Mac") ? "⌘ K" : "Ctrl K";

  return (
    <div className="app-shell workspace-shell">
      <aside className={`sidebar ${mobileNavOpen ? "sidebar-open" : ""}`}>
        <div className="brand-lockup">
          <span className="brand-emblem" aria-hidden="true">A</span>
          <span className="brand-wordmark">
            <strong>APEX POS</strong>
            <small>APEX LABS</small>
          </span>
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
              <strong title={email}>{email}</strong>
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
            <button
              aria-haspopup="dialog"
              className="search-control workspace-search-control"
              onClick={() => {
                setSearchOpen(true);
                setSearchQuery("");
              }}
              type="button"
            >
              <BootstrapIcon name="search" />
              <span>Search workspace</span>
              <kbd>{searchShortcut}</kbd>
            </button>
            <div
              aria-label={`${tenant.name} · ${branch.name} · ${isOnline ? "online" : "offline"}`}
              className="workspace-context-pill"
              role="status"
              aria-live="polite"
            >
              <BootstrapIcon name="stock" className="workspace-context-icon" />
              <span
                className="workspace-context-name"
                title={`${tenant.name} · ${branch.name}`}
              >
                {tenant.name} · {branch.name}
              </span>
              <span className={`status-dot ${isOnline ? "" : "status-dot-offline"}`} />
              <span>{isOnline ? "Online" : "Offline"}</span>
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

        {searchOpen && (
          <div
            className="workspace-command-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) setSearchOpen(false);
            }}
          >
            <section
              aria-label="Search workspace"
              aria-modal="true"
              className="workspace-command-dialog"
              onKeyDown={(event) => {
                if (event.key !== "Tab") return;
                const focusable = Array.from(
                  event.currentTarget.querySelectorAll<HTMLElement>(
                    "input:not(:disabled), button:not(:disabled)",
                  ),
                );
                const first = focusable[0];
                const last = focusable[focusable.length - 1];
                if (event.shiftKey && document.activeElement === first) {
                  event.preventDefault();
                  last?.focus();
                } else if (!event.shiftKey && document.activeElement === last) {
                  event.preventDefault();
                  first?.focus();
                }
              }}
              role="dialog"
            >
              <label className="workspace-command-input">
                <BootstrapIcon name="search" />
                <input
                  ref={searchInputRef}
                  autoComplete="off"
                  onChange={(event) => {
                    setSearchQuery(event.target.value);
                    setActiveSearchIndex(0);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown" && searchResults.length > 0) {
                      event.preventDefault();
                      setActiveSearchIndex((index) =>
                        Math.min(index + 1, searchResults.length - 1),
                      );
                    } else if (event.key === "ArrowUp" && searchResults.length > 0) {
                      event.preventDefault();
                      setActiveSearchIndex((index) => Math.max(index - 1, 0));
                    } else if (event.key === "Enter" && searchResults[activeSearchIndex]) {
                      event.preventDefault();
                      navigate(searchResults[activeSearchIndex]);
                      setSearchOpen(false);
                    } else if (event.key === "Escape") {
                      setSearchOpen(false);
                    }
                  }}
                  placeholder="Go to a workspace area…"
                  value={searchQuery}
                />
                <kbd>Esc</kbd>
              </label>
              <div className="workspace-command-results" role="group" aria-label="Workspace areas">
                {searchResults.length === 0 ? (
                  <p>No workspace areas match “{searchQuery}”.</p>
                ) : (
                  searchResults.map((item, index) => (
                    <button
                      aria-current={section === item ? "page" : undefined}
                      className={activeSearchIndex === index ? "workspace-command-active" : ""}
                      key={item}
                      onClick={() => {
                        navigate(item);
                        setSearchOpen(false);
                      }}
                      type="button"
                    >
                      <span>{item}</span>
                      <BootstrapIcon name="arrow" />
                    </button>
                  ))
                )}
              </div>
              <div className="workspace-command-footer">
                <span><kbd>↑</kbd><kbd>↓</kbd> Navigate</span>
                <span><kbd>Enter</kbd> Open</span>
              </div>
            </section>
          </div>
        )}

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
                        : "Purchasing and operations require a live connection."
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
            {section === "Overview" && (
              <div className="workspace-header-actions">
                {canManageProducts && (
                  <button
                    className="outline-button"
                    onClick={() =>
                      navigate("Catalog & inventory", { createProduct: true })
                    }
                    type="button"
                  >
                    <BootstrapIcon name="plus" /> Add product
                  </button>
                )}
                {canManageOperations && (
                  <button
                    className="outline-button"
                    onClick={() =>
                      navigate("Purchasing & operations", {
                        operationsTab: "expenses",
                      })
                    }
                    type="button"
                  >
                    <BootstrapIcon name="finance" /> Record expense
                  </button>
                )}
                {canCheckout && (
                  <button
                    className="auth-button"
                    onClick={() => navigate("Point of sale")}
                    type="button"
                  >
                    <BootstrapIcon name="checkout" /> New sale
                  </button>
                )}
              </div>
            )}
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
                  <div className="card-kicker">SECURE OFFLINE WORKFLOW</div>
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
              startCreate={catalogCreateRequested}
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
              initialTab={operationsTab}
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
            <span>{isOnline ? "Ready to sync" : "Offline view"}</span>
          </footer>
        </div>
      </main>
    </div>
  );
}
