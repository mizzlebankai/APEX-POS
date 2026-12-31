# Business and sync API

This package is the boundary for server-side business and synchronization
endpoints. Supabase PostgreSQL functions and row-level security currently
provide the implemented data boundary; an Express service is not implemented
yet.

## MTN Ghana MoMo Collections

The `mtn-momo` Supabase Edge Function starts and checks MTN Collections
`Request to Pay` transactions using the server-only client in
`src/payments/mtnMomo.mjs`. It defaults to the sandbox. Set
`MTN_MOMO_ENVIRONMENT=production` only after production credentials and
merchant onboarding are ready; that environment targets MTN Ghana.

Configure `MTN_MOMO_API_USER`, `MTN_MOMO_API_KEY`, and
`MTN_MOMO_SUBSCRIPTION_KEY` in Supabase Edge Function secrets. Never expose
these values in the web app, browser storage, or committed `.env` files. The
function requires an authenticated user and delegates branch authorization,
server-side pricing, and stock reservation to Postgres. The payer's phone
number is sent to MTN but is not stored by APEX POS.

Pending payments reserve stock. A sale is completed only after a server-side
status query confirms `SUCCESSFUL` and the amount, currency, and external
transaction id exactly match the pending record. A confirmed failure releases
the reservation; an ambiguous network result stays pending and must be
reconciled with the same reference id. Do not mark a payment successful from
the browser or treat the initial request acknowledgment as payment.

Apply the database migration only after CI passes and production deployment is
approved. Then configure the MTN sandbox secrets and deploy the function with
`supabase functions deploy mtn-momo`. Do not switch to production until MTN
merchant onboarding and sandbox validation are complete. See the
[MTN MoMo Collections API](https://momodeveloper.mtn.com/API-collections) for
provider onboarding and environment requirements.
