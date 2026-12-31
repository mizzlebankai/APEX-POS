import { useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";

type TenantSummary = {
  id: string;
  name: string;
  currency_code: string;
  timezone: string;
  role: string;
};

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
}: {
  client: SupabaseClient;
  userId: string;
  email: string;
}) {
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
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

  useEffect(() => {
    let active = true;
    setLoadState("loading");
    setLoadError("");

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

        const roleByTenant = new Map(
          membershipRows.map((membership) => [
            membership.tenant_id,
            membership.role,
          ]),
        );

        if (active) {
          setTenants(
            (tenantRows ?? []).map((tenant) => ({
              ...tenant,
              role: roleByTenant.get(tenant.id) ?? "member",
            })),
          );
          setLoadedForUser(userId);
          setLoadState("ready");
        }
      } catch (error) {
        if (!active) return;
        setLoadError(
          error instanceof Error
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
        },
      ]);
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

  const isLoading = loadState === "loading" || loadedForUser !== userId;

  return (
    <>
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
            onClick={() => setReloadCount((count) => count + 1)}
            type="button"
          >
            Try again
          </button>
        </>
      ) : tenants.length > 0 ? (
        <>
          <h1>Your businesses</h1>
          <p className="auth-description">
            Signed in as <strong>{email}</strong>. These businesses are available
            to your account.
          </p>
          <div className="tenant-list">
            {tenants.map((tenant) => (
              <article className="tenant-item" key={tenant.id}>
                <strong>{tenant.name}</strong>
                <span>
                  {tenant.role} · {tenant.currency_code} · {tenant.timezone}
                </span>
              </article>
            ))}
          </div>
          {createdMessage && (
            <p className="auth-message" role="status">{createdMessage}</p>
          )}
          <p className="auth-footnote">
            Branch setup and live business data are the next workspace steps.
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
              id="business-timezone"
              onChange={(event) => setTimezone(event.target.value)}
              required
              value={timezone}
            />

            {createError && (
              <p className="auth-error" role="alert">{createError}</p>
            )}
            <button className="auth-button" disabled={creating} type="submit">
              {creating ? "Creating business…" : "Create business"}
            </button>
          </form>
          <p className="auth-footnote">
            Your business is isolated from other APEX POS workspaces. You can
            update its settings as an owner.
          </p>
        </>
      )}
    </>
  );
}
