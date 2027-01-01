import { useEffect, useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import type { EncryptedSessionStorage } from "../../../../packages/sync/src/encryptedSessionStorage.mjs";
import { TenantOnboarding } from "./TenantOnboarding";
import { getAuthRedirectUrl } from "../lib/supabase";

export function AuthGate({
  client,
  localVault,
  onLocked,
}: {
  client: SupabaseClient;
  localVault: EncryptedSessionStorage;
  onLocked: () => void;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    const {
      data: { subscription },
    } = client.auth.onAuthStateChange((_event, nextSession) => {
      if (active) {
        setSession(nextSession);
        setLoading(false);
      }
    });

    client.auth.getSession().then(
      ({ data, error: sessionError }) => {
        if (!active) return;
        if (sessionError) {
          setError(sessionError.message);
        } else {
          setSession(data.session);
        }
        setLoading(false);
      },
      (sessionError: unknown) => {
        if (!active) return;
        setError(
          sessionError instanceof Error
            ? sessionError.message
            : "Unable to check the current sign-in session.",
        );
        setLoading(false);
      },
    );

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [client]);

  async function sendSignInLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setSending(true);

    try {
      const { error: signInError } = await client.auth.signInWithOtp({
        email: email.trim(),
        options: { emailRedirectTo: getAuthRedirectUrl() },
      });

      if (signInError) {
        setError(signInError.message);
      } else {
        setMessage(`A secure sign-in link has been sent to ${email.trim()}.`);
      }
    } catch (signInError) {
      setError(
        signInError instanceof Error
          ? signInError.message
          : "Unable to send the sign-in link. Check your connection and try again.",
      );
    } finally {
      setSending(false);
    }
  }

  async function signOut() {
    setError("");
    try {
      const { error: signOutError } = await client.auth.signOut();
      if (signOutError) {
        setError(signOutError.message);
      } else {
        onLocked();
      }
    } catch (signOutError) {
      setError(
        signOutError instanceof Error
          ? signOutError.message
          : "Unable to sign out. Try again.",
      );
    }
  }

  if (session) {
    return (
      <TenantOnboarding
        client={client}
        email={session.user.email ?? ""}
        localVault={localVault}
        onSignOut={signOut}
        signOutError={error}
        userId={session.user.id}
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
        {loading ? (
          <>
            <h1>Checking your session</h1>
            <p className="auth-description">Connecting securely to your workspace.</p>
            <div className="auth-loading" role="status">Loading account…</div>
          </>
        ) : (
          <>
            <h1>Welcome to your workspace</h1>
            <p className="auth-description">
              Enter your work email to verify your account. The offline
              passphrase only unlocks this device’s saved session.
            </p>
            <form className="auth-form" onSubmit={sendSignInLink}>
              <label htmlFor="auth-email">Work email</label>
              <input
                autoComplete="email"
                id="auth-email"
                name="email"
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@business.com"
                required
                type="email"
                value={email}
              />
              {error && <p className="auth-error" role="alert">{error}</p>}
              {message && <p className="auth-message" role="status">{message}</p>}
              <button className="auth-button" disabled={sending} type="submit">
                {sending ? "Sending secure link…" : "Email me a sign-in link"}
              </button>
            </form>
            <button
              className="outline-button auth-reset-button"
              onClick={onLocked}
              type="button"
            >
              Back to sign-in options
            </button>
            <p className="auth-footnote">
              Authentication is handled by your configured Supabase project.
            </p>
          </>
        )}
      </section>
      <p className="auth-footer">One platform. Multiple industries. Complete business control.</p>
    </main>
  );
}
