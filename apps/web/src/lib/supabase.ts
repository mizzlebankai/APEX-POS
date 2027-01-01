import { createClient } from "@supabase/supabase-js";

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const supabasePublishableKey =
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();
export const encryptedAuthStorageKey = "apex-pos-encrypted-auth-session-v1";

if (Boolean(supabaseUrl) !== Boolean(supabasePublishableKey)) {
  throw new Error(
    "Set both VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY to enable authentication.",
  );
}

export const supabaseConfiguration =
  supabaseUrl && supabasePublishableKey
    ? { url: supabaseUrl, publishableKey: supabasePublishableKey }
    : null;

export function getAuthRedirectUrl() {
  return (
    window.apexDesktop?.authRedirectUrl ??
    (window.location.protocol === "apex-app:"
      ? "apex-pos://auth/callback"
      : window.location.origin)
  );
}

export function legacySupabaseStorageKey(url: string) {
  const baseUrl = new URL(url);
  return `sb-${baseUrl.hostname.split(".")[0]}-auth-token`;
}

export function createSupabaseClient(
  storage: {
    getItem(key: string): Promise<string | null>;
    setItem(key: string, value: string): Promise<void>;
    removeItem(key: string): Promise<void>;
  },
) {
  if (!supabaseConfiguration) {
    throw new Error("Supabase authentication is not configured.");
  }

  return createClient(
    supabaseConfiguration.url,
    supabaseConfiguration.publishableKey,
    {
      auth: {
        autoRefreshToken: true,
        detectSessionInUrl: true,
        persistSession: true,
        storage,
        storageKey: encryptedAuthStorageKey,
      },
    },
  );
}

export async function requestMagicLink(email: string, redirectTo: string) {
  if (!supabaseConfiguration) {
    throw new Error("Supabase authentication is not configured.");
  }

  const client = createClient(
    supabaseConfiguration.url,
    supabaseConfiguration.publishableKey,
    {
      auth: {
        autoRefreshToken: false,
        detectSessionInUrl: false,
        flowType: "implicit",
        persistSession: false,
      },
    },
  );
  const { error } = await client.auth.signInWithOtp({
    email: email.trim(),
    options: { emailRedirectTo: redirectTo },
  });
  if (error) {
    throw error;
  }
}
