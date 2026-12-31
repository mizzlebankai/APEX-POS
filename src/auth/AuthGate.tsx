import { useEffect, useState, type FormEvent } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { TenantOnboarding } from "./TenantOnboarding";

export function AuthGate({ client }: { client: SupabaseClient }) {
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
        options: { emailRedirectTo: window.location.origin },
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
      }
    } catch (signOutError) {
      setError(
        signOutError instanceof Error
          ? signOutError.message
          : "Unable to sign out. Try again.",
      );
    }
  }

  return (
    <main className={`auth-page ${session ? "auth-page-workspace" : ""}`}>
      <div className="auth-orbit auth-orbit-one" />
      <div className="auth-orbit auth-orbit-two" />
      <section className={`auth-card ${session ? "auth-card-workspace" : ""}`}>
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
        ) : session ? (
          <>
            <TenantOnboarding
              client={client}
              email={session.user.email ?? ""}
              userId={session.user.id}
            />
            {error && <p className="auth-error" role="alert">{error}</p>}
            <button className="auth-button auth-secondary" onClick={signOut}>
              Sign out
            </button>
          </>
        ) : (
          <>
            <h1>Welcome to your workspace</h1>
            <p className="auth-description">
              Enter your work email and we’ll send you a secure sign-in link.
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
