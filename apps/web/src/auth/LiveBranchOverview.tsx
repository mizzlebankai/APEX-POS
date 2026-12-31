import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";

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

export function LiveBranchOverview({
  client,
  tenantId,
  branchId,
  accessibleBranchCount,
}: {
  client: SupabaseClient;
  tenantId: string;
  branchId: string;
  accessibleBranchCount: number;
}) {
  const [data, setData] = useState<OverviewData | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorMessage, setErrorMessage] = useState("");
  const [retryCount, setRetryCount] = useState(0);
  const isOnline = useNetworkStatus();

  useEffect(() => {
    let active = true;
    setStatus("loading");
    setErrorMessage("");

    async function loadOverview() {
      if (!navigator.onLine) {
        setErrorMessage(
          "You’re offline. Branch data is not saved locally; reconnect to load metrics.",
        );
        setStatus("error");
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
        setData({
          activeProductCount: productsResult.count ?? 0,
          movementCount: movementCountResult.count ?? 0,
          movements,
          productNames,
        });
        setStatus("ready");
      } catch (error) {
        if (!active) return;
        setErrorMessage(
          !navigator.onLine
            ? "You’re offline. Branch data is not saved locally; reconnect to load metrics."
            : error instanceof Error
              ? error.message
              : "Unable to load branch metrics.",
        );
        setStatus("error");
      }
    }

    void loadOverview();

    return () => {
      active = false;
    };
  }, [branchId, client, retryCount, tenantId]);

  return (
    <section className="live-overview" aria-label="Live branch overview">
      <div className="live-overview-heading">
        <div className="auth-kicker">LIVE BRANCH OVERVIEW</div>
        <h2>Authorized workspace data</h2>
      </div>

      {!isOnline && (
        <p className="offline-data-note" role="status">
          {data
            ? "Offline: showing metrics already loaded in this tab. They may be stale."
            : "Offline: business data is not available until you reconnect."}
        </p>
      )}

      {status === "loading" ? (
        <div className="auth-loading" role="status">Loading live metrics…</div>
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
            <article className="live-metric">
              <span>Active products</span>
              <strong>{data.activeProductCount.toLocaleString()}</strong>
              <small>Across this business</small>
            </article>
            <article className="live-metric">
              <span>Stock movements</span>
              <strong>{data.movementCount.toLocaleString()}</strong>
              <small>At this branch</small>
            </article>
            <article className="live-metric">
              <span>Accessible branches</span>
              <strong>{accessibleBranchCount.toLocaleString()}</strong>
              <small>Available to you</small>
            </article>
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
                    <span
                      className={`movement-quantity ${quantity >= 0 ? "movement-positive" : "movement-negative"}`}
                    >
                      {quantityLabel}
                    </span>
                    <span className="live-activity-copy">
                      <strong>
                        {data.productNames.get(movement.product_id) ??
                          "Product record"}
                      </strong>
                      <small>{movement.reason}</small>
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
            Sales totals aren’t shown yet; the current database foundation
            doesn’t include checkout records.
          </p>
        </>
      ) : null}
    </section>
  );
}
