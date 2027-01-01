import { useEffect, useState, type FormEvent } from "react";
import { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { EncryptedOfflineStore } from "../../../../packages/sync/src/encryptedOfflineStore.mjs";
import { AuthGate } from "./AuthGate";
import {
  createSupabaseClient,
  getAuthRedirectUrl,
  legacySupabaseStorageKey,
  requestMagicLink,
  supabaseConfiguration,
} from "../lib/supabase";

type AuthMode = "email" | "passphrase";

const deviceIdStorageKey = "apex-pos-device-id-v1";
const vaultDescriptorKey = "apex-pos-auth-vault-v1";
const encryptedSessionKey = "apex-pos-auth-session-v1";

function hasAuthCallback() {
  const search = new URLSearchParams(window.location.search);
  return (
    search.has("code") ||
    search.has("token_hash") ||
    window.location.hash.includes("access_token=")
  );
}

function getDeviceId(storage: Storage) {
  const existingId = storage.getItem(deviceIdStorageKey);
  if (existingId) {
    return existingId;
  }

  const deviceId = crypto.randomUUID();
  storage.setItem(deviceIdStorageKey, deviceId);
  return deviceId;
}

function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Unable to initialize protected sign-in on this device.";
}

export function AuthBootstrap() {
  const [sessionStorage, setSessionStorage] =
    useState<EncryptedSessionStorage | null>(null);
  const [client, setClient] = useState<ReturnType<
    typeof createSupabaseClient
  > | null>(null);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [mode, setMode] = useState<AuthMode>("email");
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [email, setEmail] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [showPassphrase, setShowPassphrase] = useState(false);
  const [resetRequested, setResetRequested] = useState(false);
  const [resettingProtection, setResettingProtection] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    try {
      if (!supabaseConfiguration) {
        throw new Error("Supabase authentication is not configured.");
      }

      const deviceId = getDeviceId(window.localStorage);
      const authScope = {
        tenantId: `auth-session:${new URL(supabaseConfiguration.url).origin}`,
        branchId: "supabase-session",
        deviceId,
      };
      const adapter = new EncryptedSessionStorage({
        storage: window.localStorage,
        scope: authScope,
        descriptorKey: vaultDescriptorKey,
        sessionKey: encryptedSessionKey,
        legacySessionKey: legacySupabaseStorageKey(
          supabaseConfiguration.url,
        ),
      });

      setSessionStorage(adapter);
      setNeedsSetup(!adapter.hasVault);
      setMode(
        hasAuthCallback() || adapter.hasVault ? "passphrase" : "email",
      );
    } catch (initializationError) {
      setError(errorMessage(initializationError));
    } finally {
      setLoading(false);
    }
  }, []);

  async function unlockOrInitialize(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sessionStorage) {
      return;
    }

    setError("");
    setMessage("");
    setWorking(true);
    try {
      if (needsSetup) {
        if (passphrase !== confirmation) {
          throw new Error("The passphrases do not match.");
        }
        await sessionStorage.initialize(passphrase);
        setNeedsSetup(false);
      } else {
        await sessionStorage.unlock(passphrase);
      }
      setClient(createSupabaseClient(sessionStorage));
      setPassphrase("");
      setConfirmation("");
    } catch (unlockError) {
      sessionStorage.lock();
      setError(errorMessage(unlockError));
    } finally {
      setWorking(false);
      setPassphrase("");
      setConfirmation("");
    }
  }

  async function sendMagicLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSendingEmail(true);
    try {
      await requestMagicLink(email, getAuthRedirectUrl());
      setMessage(
        `A secure sign-in link has been sent to ${email.trim()}. After opening it, unlock or set up this device to continue.`,
      );
    } catch (signInError) {
      setError(errorMessage(signInError));
    } finally {
      setSendingEmail(false);
    }
  }

  function lockAfterSignOut() {
    sessionStorage?.lock();
    setClient(null);
    setPassphrase("");
    setConfirmation("");
  }

  async function resetDeviceProtection() {
    if (!sessionStorage) return;
    setResettingProtection(true);
    try {
      const offlineStore = new EncryptedOfflineStore({ vault: sessionStorage });
      await offlineStore.clearDevice(sessionStorage.deviceId);
      sessionStorage.reset();
      setNeedsSetup(true);
      setMode("email");
      setResetRequested(false);
      setError("");
    } catch (resetError) {
      setError(errorMessage(resetError));
    } finally {
      setResettingProtection(false);
    }
  }

  if (client && sessionStorage?.isUnlocked) {
    return (
      <AuthGate
        client={client}
        localVault={sessionStorage}
        onLocked={lockAfterSignOut}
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
        <div className="auth-kicker">APEX POS · DEVICE PROTECTION</div>
        {loading ? (
          <>
            <h1>Preparing secure sign-in</h1>
            <p className="auth-description">Checking this device’s protected session.</p>
            <div className="auth-loading" role="status">Loading security settings…</div>
          </>
        ) : !sessionStorage ? (
          <>
            <h1>Protected sign-in unavailable</h1>
            <p className="auth-error" role="alert">{error}</p>
          </>
        ) : (
          <>
            <div className="auth-mode-nav" role="group" aria-label="Sign-in method">
              <button
                aria-pressed={mode === "email"}
                className={mode === "email" ? "auth-mode-active" : ""}
                onClick={() => {
                  setMode("email");
                  setError("");
                  setMessage("");
                }}
                type="button"
              >
                Email magic link
              </button>
              <button
                aria-pressed={mode === "passphrase"}
                className={mode === "passphrase" ? "auth-mode-active" : ""}
                onClick={() => {
                  setMode("passphrase");
                  setError("");
                  setMessage("");
                }}
                type="button"
              >
                Passphrase
              </button>
            </div>
            {mode === "email" ? (
              <>
                <h1>Sign in with email</h1>
                <p className="auth-description">
                  The secure link verifies your account. Your offline passphrase
                  only unlocks this device’s saved session; it is not an
                  alternative account password.
                </p>
                <form className="auth-form" onSubmit={sendMagicLink}>
                  <label htmlFor="auth-email-bootstrap">Work email</label>
                  <input
                    autoComplete="email"
                    id="auth-email-bootstrap"
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="you@business.com"
                    required
                    type="email"
                    value={email}
                  />
                  {error && <p className="auth-error" role="alert">{error}</p>}
                  {message && <p className="auth-message" role="status">{message}</p>}
                  <button
                    className="auth-button"
                    disabled={sendingEmail}
                    type="submit"
                  >
                    {sendingEmail ? "Sending secure link…" : "Email me a sign-in link"}
                  </button>
                </form>
                <p className="auth-footnote">
                  After opening the link, unlock an existing device vault or
                  create a passphrase to protect the saved session.
                </p>
              </>
            ) : (
              <>
                <h1>{needsSetup ? "Protect this device" : "Unlock this device"}</h1>
                <p className="auth-description">
                  {needsSetup
                    ? "Create a separate, unique offline passphrase to encrypt the saved sign-in session. It does not authenticate your account."
                    : "Enter the offline passphrase to decrypt the saved sign-in session before connecting to your workspace."}
                </p>
                <form className="auth-form" onSubmit={unlockOrInitialize}>
                  <label htmlFor="offline-passphrase">Offline passphrase</label>
                  <div className="auth-password-field">
                    <input
                      autoComplete={needsSetup ? "new-password" : "current-password"}
                      id="offline-passphrase"
                      minLength={16}
                      onChange={(event) => setPassphrase(event.target.value)}
                      required
                      type={showPassphrase ? "text" : "password"}
                      value={passphrase}
                    />
                    <button
                      aria-label={showPassphrase ? "Hide passphrase" : "Show passphrase"}
                      aria-pressed={showPassphrase}
                      className="auth-password-toggle"
                      onClick={() => setShowPassphrase(!showPassphrase)}
                      type="button"
                    >
                      {showPassphrase ? "Hide" : "Show"}
                    </button>
                  </div>
                  {needsSetup && (
                    <>
                      <label htmlFor="offline-passphrase-confirm">
                        Confirm offline passphrase
                      </label>
                      <input
                        autoComplete="new-password"
                        id="offline-passphrase-confirm"
                        minLength={16}
                        onChange={(event) => setConfirmation(event.target.value)}
                        required
                        type={showPassphrase ? "text" : "password"}
                        value={confirmation}
                      />
                    </>
                  )}
                  {error && <p className="auth-error" role="alert">{error}</p>}
                  <button className="auth-button" disabled={working} type="submit">
                    {working
                      ? "Unlocking secure storage…"
                      : needsSetup
                        ? "Protect device and continue"
                        : "Unlock and continue"}
                  </button>
                </form>
                {!needsSetup && !resetRequested && (
                  <button
                    className="outline-button auth-reset-button"
                    onClick={() => setResetRequested(true)}
                    type="button"
                  >
                    Forgot passphrase?
                  </button>
                )}
                {resetRequested && (
                  <div className="auth-reset-confirmation">
                    <p className="auth-error" role="alert">
                      Resetting permanently deletes this device’s encrypted
                      workspace snapshots and pending stock adjustments, along
                      with their encryption key. This data cannot be recovered
                      or synced afterward. You will need a new sign-in link and
                      passphrase.
                    </p>
                    <button
                      className="outline-button auth-reset-button"
                      onClick={() => setResetRequested(false)}
                      type="button"
                    >
                      Keep current protection
                    </button>
                    <button
                      className="auth-button"
                      disabled={resettingProtection}
                      onClick={resetDeviceProtection}
                      type="button"
                    >
                      {resettingProtection
                        ? "Deleting encrypted local data…"
                        : "Delete encrypted data and reset protection"}
                    </button>
                  </div>
                )}
                <p className="auth-footnote">
                  Use a unique passphrase of four or more randomly chosen words.
                  The saved sign-in session cannot be restored without it.
                  Encrypted snapshots and queued stock adjustments also cannot
                  be restored without it.
                </p>
              </>
            )}
          </>
        )}
      </section>
      <p className="auth-footer">Your local session stays encrypted while stored.</p>
    </main>
  );
}
