import { useEffect, useMemo, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { EncryptedOfflineStore } from "../../../../packages/sync/src/encryptedOfflineStore.mjs";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Badge, Chip, KpiCard } from "../components/M3Primitives";

type StockMovement = {
  event_id: string;
  product_id: string;
  quantity_delta: number | string;
  reason: string;
  occurred_at: string;
};

type OverviewData = {
  activeProductCount: number;
  movementCount: number;
  movements: StockMovement[];
  productNames: Map<string, string>;
};

function parseOverviewSnapshot(value: unknown): OverviewData {
  if (!value || typeof value !== "object") {
    throw new Error("The encrypted branch overview has an invalid shape.");
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.activeProductCount !== "number" ||
    typeof record.movementCount !== "number" ||
    !Array.isArray(record.movements) ||
    !Array.isArray(record.productNames)
  ) {
    throw new Error("The encrypted branch overview has an invalid shape.");
  }
  const movements = record.movements as StockMovement[];
  if (
    movements.some(
      (movement) =>
        !movement ||
        typeof movement.event_id !== "string" ||
        typeof movement.product_id !== "string" ||
        !["number", "string"].includes(typeof movement.quantity_delta) ||
        typeof movement.reason !== "string" ||
        typeof movement.occurred_at !== "string",
    )
  ) {
    throw new Error("The encrypted branch overview contains invalid activity.");
  }
  const productNames = new Map<string, string>();
  for (const pair of record.productNames) {
    if (
      !Array.isArray(pair) ||
      typeof pair[0] !== "string" ||
      typeof pair[1] !== "string"
    ) {
      throw new Error("The encrypted branch overview has invalid product names.");
    }
    productNames.set(pair[0], pair[1]);
  }
  return {
    activeProductCount: record.activeProductCount,
    movementCount: record.movementCount,
    movements,
    productNames,
  };
}

export function LiveBranchOverview({
  client,
  localVault,
  tenantId,
  branchId,
  accessibleBranchCount,
}: {
  client: SupabaseClient;
  localVault: EncryptedSessionStorage;
  tenantId: string;
  branchId: string;
  accessibleBranchCount: number;
}) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState("");
  const [cacheWarning, setCacheWarning] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const isOnline = useNetworkStatus();
  const offlineStore = useMemo(
    () => new EncryptedOfflineStore({ vault: localVault }),
    [localVault],
  );
  const scope = useMemo(
    () => ({
      tenantId,
      branchId,
      deviceId: localVault.deviceId,
    }),
    [branchId, localVault.deviceId, tenantId],
  );

  useEffect(() => {
    let active = true;
    setStatus("loading");
    setErrorMessage("");
    setCacheWarning("");

    async function loadCachedOverview() {
      const cached = await offlineStore.get(scope, "branch-overview", "current");
      if (cached === null) {
        throw new Error(
          "No encrypted overview snapshot is available. Connect and load this branch first.",
        );
      }
      const snapshot = parseOverviewSnapshot(cached);
      if (!active) return;
      setData(snapshot);
      setStatus("ready");
    }

    async function loadOverview() {
      if (!navigator.onLine) {
        try {
          await loadCachedOverview();
        } catch (error) {
          if (!active) return;
          setErrorMessage(
            error instanceof Error
              ? error.message
              : "Unable to open the encrypted branch overview.",
          );
          setStatus("error");
        }
        return;
      }

      try {
        const [productsResult, movementCountResult, movementsResult] =
          await Promise.all([
            client
              .from("products")
              .select("id", { count: "exact", head: true })
              .eq("tenant_id", tenantId)
              .eq("is_active", true),
            client
              .from("stock_movements")
              .select("event_id", { count: "exact", head: true })
              .eq("tenant_id", tenantId)
              .eq("branch_id", branchId),
            client
              .from("stock_movements")
              .select("event_id, product_id, quantity_delta, reason, occurred_at")
              .eq("tenant_id", tenantId)
              .eq("branch_id", branchId)
              .order("occurred_at", { ascending: false })
              .limit(8),
          ]);

        if (productsResult.error) {
          throw new Error(productsResult.error.message);
        }
        if (movementCountResult.error) {
          throw new Error(movementCountResult.error.message);
        }
        if (movementsResult.error) {
          throw new Error(movementsResult.error.message);
        }

        const movements = movementsResult.data ?? [];
        const productIds = [...new Set(movements.map((movement) => movement.product_id))];
        const productNames = new Map<string, string>();

        if (productIds.length > 0) {
          const { data: products, error: productError } = await client
            .from("products")
            .select("id, name")
            .in("id", productIds);

          if (productError) {
            throw new Error(productError.message);
          }

          for (const product of products ?? []) {
            productNames.set(product.id, product.name);
          }
        }

        if (!active) return;
        const overview = {
          activeProductCount: productsResult.count ?? 0,
          movementCount: movementCountResult.count ?? 0,
          movements,
          productNames,
        };
        setData(overview);
        setStatus("ready");
        try {
          await offlineStore.put(scope, "branch-overview", "current", {
            ...overview,
            productNames: [...productNames.entries()],
          });
        } catch (cacheError) {
          if (active) {
            setCacheWarning(
              cacheError instanceof Error
                ? `Live metrics loaded, but encrypted offline storage failed: ${cacheError.message}`
                : "Live metrics loaded, but encrypted offline storage failed.",
            );
          }
        }
      } catch (error) {
        if (!active) return;
        if (!navigator.onLine) {
          try {
            await loadCachedOverview();
          } catch (cacheError) {
            if (!active) return;
            setErrorMessage(
              cacheError instanceof Error
                ? cacheError.message
                : "Unable to open the encrypted branch overview.",
            );
            setStatus("error");
          }
        } else {
          setErrorMessage(
            error instanceof Error
              ? error.message
              : "Unable to load branch metrics.",
          );
          setStatus("error");
        }
      }
    }

    void loadOverview();

    return () => {
      active = false;
    };
  }, [branchId, client, offlineStore, retryCount, scope, tenantId]);

  return (
    <section className="live-overview" aria-label="Live branch overview">
      {!isOnline && (
        <p className="offline-data-note" role="status">
          {data
            ? "Offline: showing the encrypted overview snapshot for this branch. It may be stale."
            : "Offline: no encrypted overview snapshot is available for this branch."}
        </p>
      )}
      {cacheWarning && (
        <p className="offline-data-note" role="status">{cacheWarning}</p>
      )}

      {status === "loading" ? (
        <LoadingSkeleton label="Loading live metrics…" />
      ) : status === "error" ? (
        <>
          <p className="auth-error" role="alert">{errorMessage}</p>
          <button
            className="auth-button"
            disabled={!isOnline}
            onClick={() => setRetryCount((count) => count + 1)}
            type="button"
          >
            Retry metrics
          </button>
        </>
      ) : data ? (
        <>
          <div className="live-metrics">
            <KpiCard
              helper="Across this business"
              icon="products"
              label="Active products"
              value={data.activeProductCount.toLocaleString()}
            />
            <KpiCard
              helper="At this branch"
              icon="stock"
              label="Stock movements"
              tone="secondary"
              value={data.movementCount.toLocaleString()}
            />
            <KpiCard
              helper="Available to you"
              icon="overview"
              label="Accessible branches"
              tone="tertiary"
              value={accessibleBranchCount.toLocaleString()}
            />
          </div>

          <div className="live-activity-heading">
            <h3>Recent stock activity</h3>
            <span>Latest 8</span>
          </div>
          {data.movements.length > 0 ? (
            <ul className="live-activity-list">
              {data.movements.map((movement) => {
                const quantity = Number(movement.quantity_delta);
                const quantityLabel = Number.isFinite(quantity)
                  ? `${quantity > 0 ? "+" : ""}${new Intl.NumberFormat(
                      undefined,
                      { maximumFractionDigits: 3 },
                    ).format(quantity)}`
                  : String(movement.quantity_delta);
                const occurredAt = new Date(movement.occurred_at);
                const timeLabel = Number.isNaN(occurredAt.getTime())
                  ? movement.occurred_at
                  : new Intl.DateTimeFormat(undefined, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    }).format(occurredAt);

                return (
                  <li className="live-activity-item" key={movement.event_id}>
                    <Badge
                      className="movement-quantity"
                      icon={quantity >= 0 ? "plus" : "minus"}
                      tone={quantity >= 0 ? "secondary" : "error"}
                    >
                      {quantityLabel}
                    </Badge>
                    <span className="live-activity-copy">
                      <strong>
                        {data.productNames.get(movement.product_id) ??
                          "Product record"}
                      </strong>
                      <Chip
                        className="movement-reason"
                        icon="stock"
                        tone="neutral"
                      >
                        {movement.reason.replaceAll("_", " ")}
                      </Chip>
                    </span>
                    <time dateTime={movement.occurred_at}>{timeLabel}</time>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="live-empty">
              No stock movements have been recorded for this branch.
            </p>
          )}
          <p className="live-data-note">
            Completed checkout totals are available in Sales history.
          </p>
        </>
      ) : null}
    </section>
  );
}
