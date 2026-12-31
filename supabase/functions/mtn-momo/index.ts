import { createClient } from "npm:@supabase/supabase-js@2";
import { createMtnMomoClient } from "../../../apps/api/src/payments/mtnMomo.mjs";
import { createMtnMomoHandler } from "../../../apps/api/src/payments/mtnMomoHandler.mjs";

function requiredEnvironmentValue(name: string) {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is required to start mtn-momo.`);
  return value;
}

const supabaseUrl = requiredEnvironmentValue("SUPABASE_URL");
const anonKey = requiredEnvironmentValue("SUPABASE_ANON_KEY");
const serviceRoleKey = requiredEnvironmentValue("SUPABASE_SERVICE_ROLE_KEY");

const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
  auth: {
    autoRefreshToken: false,
    detectSessionInUrl: false,
    persistSession: false,
  },
});
const paymentClient = createMtnMomoClient({
  env: {
    MTN_MOMO_API_KEY: Deno.env.get("MTN_MOMO_API_KEY"),
    MTN_MOMO_API_USER: Deno.env.get("MTN_MOMO_API_USER"),
    MTN_MOMO_ENVIRONMENT: Deno.env.get("MTN_MOMO_ENVIRONMENT"),
    MTN_MOMO_SUBSCRIPTION_KEY: Deno.env.get("MTN_MOMO_SUBSCRIPTION_KEY"),
  },
});

Deno.serve(
  createMtnMomoHandler({
    createAuthenticatedClient: (authorization: string) =>
      createClient(supabaseUrl, anonKey, {
        global: { headers: { Authorization: authorization } },
        auth: {
          autoRefreshToken: false,
          detectSessionInUrl: false,
          persistSession: false,
        },
      }),
    serviceClient,
    paymentClient,
  }),
);
