import { useEffect, useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useNetworkStatus } from "../lib/useNetworkStatus";
import { supabaseConfiguration } from "../lib/supabase";
import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Badge } from "../components/M3Primitives";

type Readiness = {
  backup_restore: string;
  offline_sync_chaos: string;
  accessibility: string;
  incident_drill: string;
  pilot: string;
  go_no_go: string;
  notes: string | null;
};

type Hardware = {
  id: string;
  category: string;
  manufacturer: string;
  model: string;
  status: string;
  notes: string | null;
};

type PilotSignoff = {
  id: string;
  signer_name: string;
  signer_role: string;
  outcome: string;
  notes: string | null;
  signed_at: string;
};

type GateEvidence = {
  id: string;
  gate: string;
  status: string;
  evidence: string;
  executor_name: string;
  executed_at: string;
};

function localDateTimeInput(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

export function M6Launch({
  client,
  tenantId,
  branchId,
  role,
}: {
  client: SupabaseClient;
  tenantId: string;
  branchId: string;
  role: string;
}) {
  const isOnline = useNetworkStatus();
  const [readiness, setReadiness] = useState<Readiness | null>(null);
  const [hardware, setHardware] = useState<Hardware[]>([]);
  const [signoffs, setSignoffs] = useState<PilotSignoff[]>([]);
  const [gateEvidence, setGateEvidence] = useState<GateEvidence[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [reload, setReload] = useState(0);
  const canManage = ["owner", "admin", "manager", "accountant"].includes(role);
  const projectRef = supabaseConfiguration?.url.match(
    /^https:\/\/([^.]+)\.supabase\.co(?:\/|$)/,
  )?.[1];
  const backupSettingsUrl = projectRef
    ? `https://supabase.com/dashboard/project/${projectRef}/database/backups`
    : null;

  useEffect(() => {
    let active = true;
    async function load() {
      if (!isOnline) {
        if (active) {
          setLoading(false);
          setError("Connect to load launch readiness.");
        }
        return;
      }
      setLoading(true);
      setError("");
      try {
        const [readinessResult, hardwareResult, signoffsResult, evidenceResult] =
          await Promise.all([
            client
              .from("launch_readiness")
              .select(
                "backup_restore, offline_sync_chaos, accessibility, incident_drill, pilot, go_no_go, notes",
              )
              .eq("tenant_id", tenantId)
              .eq("branch_id", branchId)
              .maybeSingle(),
            client
              .from("hardware_compatibility")
              .select("id, category, manufacturer, model, status, notes")
              .eq("tenant_id", tenantId)
              .order("category")
              .order("manufacturer"),
            client
              .from("pilot_signoffs")
              .select("id, signer_name, signer_role, outcome, notes, signed_at")
              .eq("tenant_id", tenantId)
              .eq("branch_id", branchId)
              .order("signed_at", { ascending: false }),
            client
              .from("launch_gate_evidence")
              .select("id, gate, status, evidence, executor_name, executed_at")
              .eq("tenant_id", tenantId)
              .eq("branch_id", branchId)
              .order("executed_at", { ascending: false }),
          ]);
        if (readinessResult.error) throw new Error(readinessResult.error.message);
        if (hardwareResult.error) throw new Error(hardwareResult.error.message);
        if (signoffsResult.error) throw new Error(signoffsResult.error.message);
        if (evidenceResult.error) throw new Error(evidenceResult.error.message);
        if (active) {
          setReadiness(readinessResult.data as Readiness | null);
          setHardware(Array.isArray(hardwareResult.data) ? hardwareResult.data : []);
          setSignoffs(Array.isArray(signoffsResult.data) ? signoffsResult.data : []);
          setGateEvidence(
            Array.isArray(evidenceResult.data) ? evidenceResult.data : [],
          );
        }
      } catch (loadError) {
        if (active) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Unable to load launch readiness.",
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
  }, [branchId, client, isOnline, reload, tenantId]);

  async function saveReadiness(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      const { error: rpcError } = await client.rpc("update_launch_readiness", {
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_backup_restore: String(data.get("backup_restore")),
        p_offline_sync_chaos: String(data.get("offline_sync_chaos")),
        p_accessibility: String(data.get("accessibility")),
        p_incident_drill: String(data.get("incident_drill")),
        p_pilot: String(data.get("pilot")),
        p_go_no_go: String(data.get("go_no_go")),
        p_notes: String(data.get("notes") ?? "").trim(),
      });
      if (rpcError) throw new Error(rpcError.message);
      setMessage("Launch readiness updated.");
      setReload((value) => value + 1);
    } catch (updateError) {
      setError(
        updateError instanceof Error
          ? updateError.message
          : "Unable to update launch readiness.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function saveHardware(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      const { error: rpcError } = await client.rpc(
        "record_hardware_compatibility",
        {
          p_tenant_id: tenantId,
          p_category: String(data.get("category")),
          p_manufacturer: String(data.get("manufacturer") ?? "").trim(),
          p_model: String(data.get("model") ?? "").trim(),
          p_status: String(data.get("status")),
          p_notes: String(data.get("notes") ?? "").trim(),
        },
      );
      if (rpcError) throw new Error(rpcError.message);
      form.reset();
      setMessage("Hardware compatibility recorded.");
      setReload((value) => value + 1);
    } catch (hardwareError) {
      setError(
        hardwareError instanceof Error
          ? hardwareError.message
          : "Unable to record hardware compatibility.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function saveSignoff(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    setWorking(true);
    try {
      const { error: rpcError } = await client.rpc("create_pilot_signoff", {
        p_tenant_id: tenantId,
        p_branch_id: branchId,
        p_signer_name: String(data.get("signer_name") ?? "").trim(),
        p_signer_role: String(data.get("signer_role") ?? "").trim(),
        p_outcome: String(data.get("outcome")),
        p_notes: String(data.get("notes") ?? "").trim(),
      });
      if (rpcError) throw new Error(rpcError.message);
      form.reset();
      setMessage("Pilot sign-off recorded.");
      setReload((value) => value + 1);
    } catch (signoffError) {
      setError(
        signoffError instanceof Error
          ? signoffError.message
          : "Unable to record pilot sign-off.",
      );
    } finally {
      setWorking(false);
    }
  }

  async function saveEvidence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const form = event.currentTarget;
    const data = new FormData(form);
    const executedAt = String(data.get("executed_at") ?? "");
    const executedDate = new Date(executedAt);
    if (Number.isNaN(executedDate.getTime())) {
      setError("Enter a valid execution date and time.");
      return;
    }
    setWorking(true);
    try {
      const { error: rpcError } = await client.rpc(
        "record_launch_gate_evidence",
        {
          p_tenant_id: tenantId,
          p_branch_id: branchId,
          p_gate: String(data.get("gate")),
          p_status: String(data.get("status")),
          p_evidence: String(data.get("evidence") ?? "").trim(),
          p_executor_name: String(data.get("executor_name") ?? "").trim(),
          p_executed_at: executedDate.toISOString(),
        },
      );
      if (rpcError) throw new Error(rpcError.message);
      form.reset();
      setMessage("Launch gate evidence recorded.");
      setReload((value) => value + 1);
    } catch (evidenceError) {
      setError(
        evidenceError instanceof Error
          ? evidenceError.message
          : "Unable to record launch gate evidence.",
      );
    } finally {
      setWorking(false);
    }
  }

  const defaultReadiness = readiness ?? {
    backup_restore: "not_started",
    offline_sync_chaos: "not_started",
    accessibility: "not_started",
    incident_drill: "not_started",
    pilot: "not_started",
    go_no_go: "pending",
    notes: "",
  };
  const passedGates = [
    "backup_restore",
    "offline_sync_chaos",
    "accessibility",
    "incident_drill",
    "pilot",
  ] as const;
  const passedGateEvidence = passedGates.every((gate) =>
    gateEvidence.some((item) => item.gate === gate && item.status === "passed"),
  );
  const passedPilotSignoff = signoffs.some((item) => item.outcome === "go");
  const passedHardware = ["printer", "scanner", "tablet"].every((category) =>
    hardware.some((item) => item.category === category && item.status === "passed"),
  );
  const launchGatesPassed = passedGates.every(
    (gate) => defaultReadiness[gate] === "passed",
  );
  const latestBackupEvidence = gateEvidence.find(
    (item) => item.gate === "backup_restore",
  );
  const canGo =
    launchGatesPassed &&
    passedGateEvidence &&
    passedPilotSignoff &&
    passedHardware;
  const passedPrerequisiteCount = [
    launchGatesPassed,
    passedGateEvidence,
    passedPilotSignoff,
    passedHardware,
  ].filter(Boolean).length;

  return (
    <section className="m6-launch" aria-label="Launch readiness">
      <div className="m6-heading">
        <button
          aria-label="Refresh launch readiness"
          className="catalog-refresh"
          disabled={!isOnline || loading || working}
          onClick={() => setReload((value) => value + 1)}
          type="button"
        >
          Refresh
        </button>
      </div>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {message && <p className="auth-message" role="status">{message}</p>}
      {!canManage && (
        <p className="auth-error" role="alert">
          Your role does not have launch readiness access.
        </p>
      )}
      {loading ? (
        <LoadingSkeleton label="Loading readiness…" />
      ) : (
        <div className="m6-grid">
          <div className={`m6-panel m6-go-eligibility ${canGo ? "m6-go-ready" : ""}`}>
            <h3>Go eligibility</h3>
            <p>
              {canGo
                ? "Every launch prerequisite is recorded."
                : "Go remains blocked until the remaining prerequisites are passed."}
            </p>
            <div className="m6-readiness-progress">
              <div
                aria-label={`${passedPrerequisiteCount} of 4 launch prerequisites passed`}
                aria-valuemax={4}
                aria-valuemin={0}
                aria-valuenow={passedPrerequisiteCount}
                className="m6-progress-track"
                role="progressbar"
              >
                <span style={{ width: `${(passedPrerequisiteCount / 4) * 100}%` }} />
              </div>
              <Badge tone={canGo ? "secondary" : "tertiary"}>
                {passedPrerequisiteCount} of 4 prerequisites
              </Badge>
            </div>
            <ul>
              <li className={launchGatesPassed ? "m6-prerequisite-passed" : ""}>
                Five launch gates passed
              </li>
              <li className={passedGateEvidence ? "m6-prerequisite-passed" : ""}>
                Passed evidence for every gate
              </li>
              <li className={passedPilotSignoff ? "m6-prerequisite-passed" : ""}>
                Go pilot sign-off
              </li>
              <li className={passedHardware ? "m6-prerequisite-passed" : ""}>
                Printer, scanner, and tablet passed
              </li>
            </ul>
          </div>

          <section className="m6-panel m6-backup-panel" aria-labelledby="m6-backup-title">
            <div className="m6-backup-heading">
              <div>
                <div className="card-kicker">RECOVERY DRILL</div>
                <h3 id="m6-backup-title">Backup &amp; restore</h3>
              </div>
              <span className={`m6-evidence-status m6-evidence-${latestBackupEvidence?.status ?? "not_started"}`}>
                {latestBackupEvidence?.status ?? "not started"}
              </span>
            </div>
            <p className="m6-backup-safety">
              This screen guides and records the drill; it does not run a backup
              or restore. Restore only into an isolated project or branch, never
              over production.
            </p>
            <div className="m6-backup-workflow">
              <div className="m6-backup-steps">
                <h4>Run the drill</h4>
                <ol>
                  <li>Create a Supabase backup and note its timestamp.</li>
                  <li>Restore it to an isolated project or branch.</li>
                  <li>Verify migrations, tenant, branch, product, stock movement, and completed sale.</li>
                  <li>Record the evidence location and outcome.</li>
                </ol>
                {backupSettingsUrl ? (
                  <a
                    className="outline-button m6-backup-link"
                    href={backupSettingsUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Open Supabase backup settings
                  </a>
                ) : (
                  <p className="m6-backup-safety">
                    Open this project’s Database → Backups page in the Supabase dashboard.
                  </p>
                )}
                {latestBackupEvidence && (
                  <p className="m6-backup-last-result">
                    Latest: {latestBackupEvidence.executor_name} ·{" "}
                    {new Date(latestBackupEvidence.executed_at).toLocaleString()}
                    {" — "}{latestBackupEvidence.evidence}
                  </p>
                )}
              </div>
              <form className="m6-backup-evidence" onSubmit={saveEvidence}>
                <input name="gate" type="hidden" value="backup_restore" />
                <h4>Record drill result</h4>
                <label>
                  Result
                  <select name="status" defaultValue="passed">
                    <option value="passed">Passed</option>
                    <option value="failed">Failed</option>
                    <option value="blocked">Blocked</option>
                  </select>
                </label>
                <label>
                  Executor name
                  <input autoComplete="name" name="executor_name" required />
                </label>
                <label>
                  Executed at
                  <input
                    defaultValue={localDateTimeInput(new Date())}
                    name="executed_at"
                    type="datetime-local"
                    required
                  />
                </label>
                <label>
                  Evidence / restore checks
                  <textarea
                    name="evidence"
                    placeholder="Backup timestamp, isolated restore project, migrations and records verified, evidence link"
                    required
                  />
                </label>
                <button
                  className="auth-button"
                  disabled={!isOnline || !canManage || working}
                  type="submit"
                >
                  Record backup &amp; restore result
                </button>
              </form>
            </div>
          </section>

          <form className="m6-panel" onSubmit={saveReadiness}>
            <h3>Launch gates</h3>
            {([
              ["backup_restore", "Backup / restore"],
              ["offline_sync_chaos", "Offline / sync chaos"],
              ["accessibility", "WCAG accessibility"],
              ["incident_drill", "Incident drill"],
              ["pilot", "Pilot"],
            ] as const).map(([name, label]) => (
              <label key={name}>
                {label}
                <select
                  name={name}
                  defaultValue={defaultReadiness[name]}
                >
                  <option value="not_started">Not started</option>
                  <option value="in_progress">In progress</option>
                  <option value="passed">Passed</option>
                  <option value="failed">Failed</option>
                  <option value="blocked">Blocked</option>
                </select>
              </label>
            ))}
            <label>
              Go / no-go
              <select name="go_no_go" defaultValue={defaultReadiness.go_no_go}>
                <option value="pending">Pending</option>
                <option value="go" disabled={!canGo}>
                  Go{canGo ? "" : " — evidence and sign-off required"}
                </option>
                <option value="no_go">No-go</option>
              </select>
            </label>
            <label>
              Notes
              <textarea name="notes" defaultValue={defaultReadiness.notes ?? ""} />
            </label>
            <button
              className="auth-button"
              disabled={!isOnline || !canManage || working}
              type="submit"
            >
              Save readiness
            </button>
          </form>

          <form className="m6-panel" onSubmit={saveHardware}>
            <h3>Hardware compatibility</h3>
            <label>
              Category
              <select name="category" required>
                <option value="printer">Printer</option>
                <option value="scanner">Scanner</option>
                <option value="tablet">Tablet</option>
              </select>
            </label>
            <label>Manufacturer<input name="manufacturer" required /></label>
            <label>Model<input name="model" required /></label>
            <label>
              Status
              <select name="status" defaultValue="not_started">
                <option value="not_started">Not started</option>
                <option value="in_progress">In progress</option>
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
                <option value="blocked">Blocked</option>
              </select>
            </label>
            <label>Notes<textarea name="notes" /></label>
            <button
              className="auth-button"
              disabled={!isOnline || !canManage || working}
              type="submit"
            >
              Record hardware
            </button>
          </form>

          <form className="m6-panel" onSubmit={saveSignoff}>
            <h3>Pilot sign-off</h3>
            <label>Signer name<input name="signer_name" required /></label>
            <label>Signer role<input name="signer_role" required /></label>
            <label>
              Outcome
              <select name="outcome" defaultValue="pending">
                <option value="pending">Pending</option>
                <option value="go">Go</option>
                <option value="no_go">No-go</option>
              </select>
            </label>
            <label>Notes<textarea name="notes" /></label>
            <button
              className="auth-button"
              disabled={!isOnline || !canManage || working}
              type="submit"
            >
              Record sign-off
            </button>
          </form>

          <form className="m6-panel" onSubmit={saveEvidence}>
            <h3>Other gate evidence</h3>
            <label>
              Gate
              <select name="gate" required>
                <option value="offline_sync_chaos">Offline / sync chaos</option>
                <option value="accessibility">Accessibility</option>
                <option value="incident_drill">Incident drill</option>
                <option value="pilot">Pilot</option>
              </select>
            </label>
            <label>
              Result
              <select name="status" defaultValue="passed">
                <option value="passed">Passed</option>
                <option value="failed">Failed</option>
                <option value="blocked">Blocked</option>
              </select>
            </label>
            <label>Executor name<input name="executor_name" required /></label>
            <label>Executed at<input name="executed_at" type="datetime-local" required /></label>
            <label>Evidence / result<textarea name="evidence" required /></label>
            <button
              className="auth-button"
              disabled={!isOnline || !canManage || working}
              type="submit"
            >
              Record evidence
            </button>
          </form>

          <div className="m6-panel">
            <h3>Readiness inventory</h3>
            <h4>Hardware</h4>
            {hardware.length === 0 ? (
              <p className="branch-empty">No compatibility records.</p>
            ) : hardware.map((item) => (
              <article className="m6-list-row" key={item.id}>
                <div>
                  <strong>{item.manufacturer} · {item.model}</strong>
                  <small>{item.category}</small>
                </div>
                <span>{item.status}</span>
              </article>
            ))}
            <h4>Pilot sign-offs</h4>
            {signoffs.length === 0 ? (
              <p className="branch-empty">No pilot sign-offs.</p>
            ) : signoffs.map((item) => (
              <article className="m6-list-row" key={item.id}>
                <div>
                  <strong>{item.signer_name}</strong>
                  <small>{item.signer_role}</small>
                </div>
                <span>{item.outcome}</span>
              </article>
            ))}
            <h4>Gate evidence</h4>
            {gateEvidence.length === 0 ? (
              <p className="branch-empty">No drill evidence recorded.</p>
            ) : gateEvidence.map((item) => (
              <article className="m6-list-row" key={item.id}>
                <div>
                  <strong>{item.gate.replaceAll("_", " ")}</strong>
                  <small>{item.executor_name} · {new Date(item.executed_at).toLocaleString()}</small>
                </div>
                <span>{item.status}</span>
              </article>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
