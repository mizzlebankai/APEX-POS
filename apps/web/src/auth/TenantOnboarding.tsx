import { useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  WorkspaceDashboard,
  type WorkspaceBranch,
  type WorkspaceTenant,
} from "./WorkspaceDashboard";
import { useNetworkStatus } from "../lib/useNetworkStatus";

type TenantSummary = WorkspaceTenant;
type BranchSummary = WorkspaceBranch;

function createSlug(value: string) {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function TenantOnboarding({
  client,
  userId,
  email,
  onSignOut,
  signOutError,
}: {
  client: SupabaseClient;
  userId: string;
  email: string;
  onSignOut: () => void;
  signOutError: string;
}) {
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [selectedTenantId, setSelectedTenantId] = useState("");
  const [selectedBranchId, setSelectedBranchId] = useState("");
  const [loadedForUser, setLoadedForUser] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [loadError, setLoadError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [businessName, setBusinessName] = useState("");
  const [businessSlug, setBusinessSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [currencyCode, setCurrencyCode] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createdMessage, setCreatedMessage] = useState("");
  const [creatingBranchFor, setCreatingBranchFor] = useState<string | null>(null);
  const [branchErrors, setBranchErrors] = useState<Record<string, string>>({});
  const [branchMessages, setBranchMessages] = useState<Record<string, string>>(
    {},
  );
  const isOnline = useNetworkStatus();

  useEffect(() => {
    let active = true;
    setLoadState("loading");
    setLoadError("");

    if (!navigator.onLine) {
      setLoadError(
        "You’re offline. Business and branch access is not saved locally; reconnect to continue.",
      );
      setLoadedForUser(userId);
      setLoadState("error");
      return () => {
        active = false;
      };
    }

    async function loadTenants() {
      try {
        const { data: memberships, error: membershipError } = await client
          .from("tenant_memberships")
          .select("tenant_id, role")
          .eq("user_id", userId);

        if (membershipError) {
          throw new Error(membershipError.message);
        }

        const membershipRows = memberships ?? [];
        if (membershipRows.length === 0) {
          if (active) {
            setTenants([]);
            setSelectedTenantId("");
            setSelectedBranchId("");
            setLoadedForUser(userId);
            setLoadState("ready");
          }
          return;
        }

        const tenantIds = membershipRows.map((membership) => membership.tenant_id);
        const { data: tenantRows, error: tenantError } = await client
          .from("tenants")
          .select("id, name, currency_code, timezone")
          .in("id", tenantIds);

        if (tenantError) {
          throw new Error(tenantError.message);
        }

        const { data: branchRows, error: branchError } = await client
          .from("branches")
          .select("id, tenant_id, code, name, timezone, is_active")
          .in("tenant_id", tenantIds);

        if (branchError) {
          throw new Error(branchError.message);
        }

        const roleByTenant = new Map(
          membershipRows.map((membership) => [
            membership.tenant_id,
            membership.role,
          ]),
        );
        const branchesByTenant = new Map<string, BranchSummary[]>();

        for (const branch of branchRows ?? []) {
          const branches = branchesByTenant.get(branch.tenant_id) ?? [];
          branches.push(branch);
          branchesByTenant.set(branch.tenant_id, branches);
        }

        if (active) {
          const nextTenants = (tenantRows ?? []).map((tenant) => ({
              ...tenant,
              role: roleByTenant.get(tenant.id) ?? "member",
              branches: branchesByTenant.get(tenant.id) ?? [],
            }));
          const firstTenant = nextTenants[0];
          setTenants(nextTenants);
          setSelectedTenantId(firstTenant?.id ?? "");
          setSelectedBranchId(
            firstTenant?.branches.find((branch) => branch.is_active)?.id ?? "",
          );
          setLoadedForUser(userId);
          setLoadState("ready");
        }
      } catch (error) {
        if (!active) return;
        setLoadError(
          !navigator.onLine
            ? "You’re offline. Business and branch access is not saved locally; reconnect to continue."
            : error instanceof Error
              ? error.message
              : "Unable to load your business memberships.",
        );
        setLoadedForUser(userId);
        setLoadState("error");
      }
    }

    void loadTenants();

    return () => {
      active = false;
    };
  }, [client, reloadCount, userId]);

  async function createBusiness(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreateError("");
    setCreatedMessage("");
    if (!isOnline) {
      setCreateError("Connect to the internet before creating a business.");
      return;
    }

    const name = businessName.trim();
    const slug = businessSlug.trim().toLowerCase();
    const currency = currencyCode.trim().toUpperCase();
    const businessTimezone = timezone.trim() || "UTC";

    if (!name) {
      setCreateError("Enter a business name.");
      return;
    }
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
      setCreateError("Use lowercase letters, numbers, and single hyphens in the URL name.");
      return;
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      setCreateError("Enter a three-letter currency code, such as GHS or USD.");
      return;
    }

    setCreating(true);
    try {
      const { data: tenantId, error } = await client.rpc(
        "create_tenant_with_owner",
        {
          p_name: name,
          p_slug: slug,
          p_currency_code: currency,
          p_timezone: businessTimezone,
        },
      );

      if (error) {
        throw new Error(error.message);
      }
      if (typeof tenantId !== "string") {
        throw new Error("Business creation returned an invalid result.");
      }

      setTenants([
        {
          id: tenantId,
          name,
          currency_code: currency,
          timezone: businessTimezone,
          role: "owner",
          branches: [],
        },
      ]);
      setSelectedTenantId(tenantId);
      setSelectedBranchId("");
      setLoadedForUser(userId);
      setLoadState("ready");
      setCreatedMessage(
        "Business created. Set up your first branch before using POS workflows.",
      );
    } catch (error) {
      setCreateError(
        error instanceof Error
          ? error.message
          : "Unable to create the business. Check your connection and try again.",
      );
    } finally {
      setCreating(false);
    }
  }

  async function createBranch(
    event: FormEvent<HTMLFormElement>,
    tenant: TenantSummary,
  ) {
    event.preventDefault();
    if (!isOnline) {
      setBranchErrors((current) => ({
        ...current,
        [tenant.id]: "Connect to the internet before creating a branch.",
      }));
      return;
    }

    const formData = new FormData(event.currentTarget);
    const code = String(formData.get("branch-code") ?? "").trim().toUpperCase();
    const name = String(formData.get("branch-name") ?? "").trim();
    const branchTimezone =
      String(formData.get("branch-timezone") ?? "").trim() || tenant.timezone;

    setBranchErrors((current) => ({ ...current, [tenant.id]: "" }));
    setBranchMessages((current) => ({ ...current, [tenant.id]: "" }));

    if (!/^[A-Z0-9][A-Z0-9_-]{0,19}$/.test(code)) {
      setBranchErrors((current) => ({
        ...current,
        [tenant.id]: "Use up to 20 uppercase letters, numbers, hyphens, or underscores.",
      }));
      return;
    }
    if (!name || name.length > 120) {
      setBranchErrors((current) => ({
        ...current,
        [tenant.id]: "Enter a branch name between 1 and 120 characters.",
      }));
      return;
    }

    setCreatingBranchFor(tenant.id);
    try {
      const { data: branchId, error } = await client.rpc("create_branch", {
        p_tenant_id: tenant.id,
        p_code: code,
        p_name: name,
        p_timezone: branchTimezone,
      });

      if (error) {
        throw new Error(error.message);
      }
      if (typeof branchId !== "string") {
        throw new Error("Branch creation returned an invalid result.");
      }

      const createdBranch: BranchSummary = {
        id: branchId,
        tenant_id: tenant.id,
        code,
        name,
        timezone: branchTimezone,
        is_active: true,
      };
      setTenants((current) =>
        current.map((business) =>
          business.id === tenant.id
            ? { ...business, branches: [...business.branches, createdBranch] }
            : business,
        ),
      );
      if (tenant.id === selectedTenantId) {
        setSelectedBranchId(createdBranch.id);
      }
      setBranchMessages((current) => ({
        ...current,
        [tenant.id]: "Branch created. It is now available to this business.",
      }));
    } catch (error) {
      setBranchErrors((current) => ({
        ...current,
        [tenant.id]:
          error instanceof Error
            ? error.message
            : "Unable to create the branch. Check your connection and try again.",
      }));
    } finally {
      setCreatingBranchFor(null);
    }
  }

  const selectedTenant =
    tenants.find((tenant) => tenant.id === selectedTenantId) ?? tenants[0];
  const activeBranches =
    selectedTenant?.branches.filter((branch) => branch.is_active) ?? [];
  const selectedBranch =
    activeBranches.find((branch) => branch.id === selectedBranchId) ??
    activeBranches[0];
  const canManageBranches =
    selectedTenant?.role === "owner" || selectedTenant?.role === "admin";

  const isLoading = loadState === "loading" || loadedForUser !== userId;

  if (
    !isLoading &&
    loadState === "ready" &&
    selectedTenant &&
    selectedBranch
  ) {
    return (
      <WorkspaceDashboard
        branch={selectedBranch}
        client={client}
        email={email}
        onBranchChange={setSelectedBranchId}
        onBranchCreated={(createdBranch) => {
          setTenants((current) =>
            current.map((business) =>
              business.id === createdBranch.tenant_id
                ? { ...business, branches: [...business.branches, createdBranch] }
                : business,
            ),
          );
          setSelectedBranchId(createdBranch.id);
        }}
        onSignOut={onSignOut}
        onTenantChange={(tenantId) => {
          const nextTenant = tenants.find((tenant) => tenant.id === tenantId);
          setSelectedTenantId(tenantId);
          setSelectedBranchId(
            nextTenant?.branches.find((branch) => branch.is_active)?.id ?? "",
          );
        }}
        signOutError={signOutError}
        tenant={selectedTenant}
        tenants={tenants}
      />
    );
  }

  return (
    <main className="auth-page">
      <div className="auth-orbit auth-orbit-one" />
      <div className="auth-orbit auth-orbit-two" />
      <section className="auth-card">
        <img
          className="auth-logo"
          src="/assets/Apex%20Labs%20Logo.jpeg"
          alt="APEX Labs"
        />
        <div className="auth-kicker">APEX POS · SECURE WORKSPACE</div>
      {isLoading ? (
        <>
          <h1>Loading your workspace</h1>
          <p className="auth-description">Checking your business access.</p>
          <div className="auth-loading" role="status">Loading businesses…</div>
        </>
      ) : loadState === "error" ? (
        <>
          <h1>Couldn’t load your workspace</h1>
          <p className="auth-description">
            Signed in as <strong>{email}</strong>. Your business access could not
            be checked.
          </p>
          <p className="auth-error" role="alert">{loadError}</p>
          <button
            className="auth-button"
            disabled={!isOnline}
            onClick={() => setReloadCount((count) => count + 1)}
            type="button"
          >
            {isOnline ? "Try again" : "Reconnect to retry"}
          </button>
        </>
      ) : tenants.length > 0 ? (
        <>
          <h1>Workspace overview</h1>
          <p className="auth-description">
            Signed in as <strong>{email}</strong>. Your data is scoped to the
            business and branch you select.
          </p>
          {tenants.length > 1 && (
            <div className="workspace-selectors">
              <label htmlFor="business-select">Business</label>
              <select
                id="business-select"
                onChange={(event) => {
                  const nextTenant = tenants.find(
                    (tenant) => tenant.id === event.target.value,
                  );
                  setSelectedTenantId(event.target.value);
                  setSelectedBranchId(
                    nextTenant?.branches.find((branch) => branch.is_active)?.id ??
                      "",
                  );
                }}
                value={selectedTenant?.id ?? ""}
              >
                {tenants.map((tenant) => (
                  <option key={tenant.id} value={tenant.id}>
                    {tenant.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {selectedTenant && (
            <article className="tenant-item">
              <strong>{selectedTenant.name}</strong>
              <span>
                {selectedTenant.role} · {selectedTenant.currency_code} ·{" "}
                {selectedTenant.timezone}
              </span>
              {branchMessages[selectedTenant.id] && (
                <p className="auth-message" role="status">
                  {branchMessages[selectedTenant.id]}
                </p>
              )}
              {selectedTenant.branches.length > 0 && (
                <ul className="branch-list">
                  {selectedTenant.branches.map((branch) => (
                    <li className="branch-item" key={branch.id}>
                      <span>
                        <strong>{branch.name}</strong>
                        <small>
                          {branch.code} · {branch.timezone ?? selectedTenant.timezone}
                        </small>
                      </span>
                      <span
                        className={`branch-status ${branch.is_active ? "" : "branch-status-inactive"}`}
                      >
                        {branch.is_active ? "Active" : "Inactive"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {canManageBranches ? (
                <details
                  className="branch-management"
                  open={selectedTenant.branches.length === 0}
                >
                  <summary>
                    {selectedTenant.branches.length === 0
                      ? "Create your first branch"
                      : "Add another branch"}
                  </summary>
                  <form
                    className="auth-form branch-form"
                    onSubmit={(event) => createBranch(event, selectedTenant)}
                  >
                    <label htmlFor={`branch-name-${selectedTenant.id}`}>
                      Branch name
                    </label>
                    <input
                      autoComplete="organization"
                      disabled={!isOnline}
                      defaultValue={
                        selectedTenant.branches.length === 0 ? "Main Branch" : ""
                      }
                      id={`branch-name-${selectedTenant.id}`}
                      maxLength={120}
                      name="branch-name"
                      required
                    />
                    <label htmlFor={`branch-code-${selectedTenant.id}`}>
                      Branch code
                    </label>
                    <input
                      autoCapitalize="characters"
                      disabled={!isOnline}
                      defaultValue={
                        selectedTenant.branches.length === 0 ? "MAIN" : ""
                      }
                      id={`branch-code-${selectedTenant.id}`}
                      maxLength={20}
                      name="branch-code"
                      pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,19}"
                      required
                      title="Use up to 20 letters, numbers, hyphens, or underscores."
                    />
                    <label htmlFor={`branch-timezone-${selectedTenant.id}`}>
                      Time zone
                    </label>
                    <input
                      defaultValue={selectedTenant.timezone}
                      disabled={!isOnline}
                      id={`branch-timezone-${selectedTenant.id}`}
                      name="branch-timezone"
                      required
                    />
                    {branchErrors[selectedTenant.id] && (
                      <p className="auth-error" role="alert">
                        {branchErrors[selectedTenant.id]}
                      </p>
                    )}
                    <button
                      className="auth-button"
                      disabled={creatingBranchFor !== null || !isOnline}
                      type="submit"
                    >
                      {creatingBranchFor === selectedTenant.id
                        ? "Creating branch…"
                        : selectedTenant.branches.length === 0
                          ? "Create first branch"
                          : "Add branch"}
                    </button>
                  </form>
                </details>
              ) : selectedTenant.branches.length === 0 ? (
                <p className="branch-empty">
                  No branches are assigned to your membership. Ask an owner or
                  admin to grant branch access.
                </p>
              ) : null}
            </article>
          )}
          {selectedTenant && activeBranches.length === 0 && (
            <p className="branch-empty">
              This business has no active branch available to your account yet.
            </p>
          )}
          {createdMessage && (
            <p className="auth-message" role="status">{createdMessage}</p>
          )}
          <p className="auth-footnote">
            Set up an active branch to open the live APEX POS dashboard.
          </p>
        </>
      ) : (
        <>
          <h1>Create your business</h1>
          <p className="auth-description">
            Signed in as <strong>{email}</strong>. You’ll be the owner of the
            business you create.
          </p>
          <form className="auth-form" onSubmit={createBusiness}>
            <label htmlFor="business-name">Business name</label>
            <input
              autoComplete="organization"
              disabled={!isOnline}
              id="business-name"
              maxLength={120}
              onChange={(event) => {
                const nextName = event.target.value;
                setBusinessName(nextName);
                if (!slugEdited) setBusinessSlug(createSlug(nextName));
              }}
              required
              value={businessName}
            />

            <label htmlFor="business-slug">Business URL name</label>
            <input
              autoCapitalize="none"
              autoComplete="off"
              disabled={!isOnline}
              id="business-slug"
              maxLength={120}
              onChange={(event) => {
                setSlugEdited(true);
                setBusinessSlug(event.target.value);
              }}
              pattern="[a-z0-9]+(-[a-z0-9]+)*"
              required
              title="Use lowercase letters, numbers, and single hyphens."
              value={businessSlug}
            />

            <label htmlFor="business-currency">Currency code</label>
            <input
              autoCapitalize="characters"
              autoComplete="off"
              disabled={!isOnline}
              id="business-currency"
              maxLength={3}
              minLength={3}
              onChange={(event) => setCurrencyCode(event.target.value)}
              placeholder="GHS"
              required
              title="Enter a three-letter currency code."
              value={currencyCode}
            />

            <label htmlFor="business-timezone">Time zone</label>
            <input
              autoComplete="off"
              disabled={!isOnline}
              id="business-timezone"
              onChange={(event) => setTimezone(event.target.value)}
              required
              value={timezone}
            />

            {createError && (
              <p className="auth-error" role="alert">{createError}</p>
            )}
            <button className="auth-button" disabled={creating || !isOnline} type="submit">
              {creating ? "Creating business…" : "Create business"}
            </button>
          </form>
          <p className="auth-footnote">
            Your business is isolated from other APEX POS workspaces. You can
            update its settings as an owner.
          </p>
        </>
      )}
        {signOutError && (
          <p className="auth-error" role="alert">{signOutError}</p>
        )}
        <button className="auth-button auth-secondary" onClick={onSignOut}>
          Sign out
        </button>
      </section>
      <p className="auth-footer">
        One platform. Multiple industries. Complete business control.
      </p>
    </main>
  );
}
