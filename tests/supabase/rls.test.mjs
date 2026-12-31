import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const url = process.env.SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

for (const [name, value] of [
  ["SUPABASE_URL", url],
  ["SUPABASE_ANON_KEY", anonKey],
  ["SUPABASE_SERVICE_ROLE_KEY", serviceRoleKey],
]) {
  assert.ok(value, `${name} must be provided by the local Supabase test stack.`);
}

function makeClient(key) {
  return createClient(url, key, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
  });
}

const admin = makeClient(serviceRoleKey);

async function createUser(label) {
  const email = `${label}-${randomUUID()}@example.test`;
  const password = `CI-${randomUUID()}-safe`;
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  });
  assert.ifError(error);
  assert.ok(data.user, `Expected Supabase to create ${label}.`);

  const client = makeClient(anonKey);
  const { error: signInError } = await client.auth.signInWithPassword({
    email,
    password,
  });
  assert.ifError(signInError);
  return { client, id: data.user.id };
}

async function createTenant(client, label) {
  const suffix = randomUUID().slice(0, 8);
  const { data, error } = await client.rpc("create_tenant_with_owner", {
    p_name: `${label} Business`,
    p_slug: `${label}-${suffix}`,
    p_currency_code: "GHS",
    p_timezone: "Africa/Accra",
  });
  assert.ifError(error);
  assert.ok(data, `Expected ${label} tenant creation to return an id.`);
  return data;
}

async function createBranch(client, tenantId, name, suffix) {
  const code = `${suffix}-${randomUUID().slice(0, 6).toUpperCase()}`;
  const { error } = await client
    .from("branches")
    .insert({
      tenant_id: tenantId,
      code,
      name,
    });
  assert.ifError(error);

  const { data: branch, error: readError } = await client
    .from("branches")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("code", code)
    .single();
  assert.ifError(readError);
  assert.ok(branch, "Branch insert succeeded but its owner could not read it.");
  return branch.id;
}

async function createProduct(client, tenantId, sku) {
  const { data, error } = await client
    .from("products")
    .insert({ tenant_id: tenantId, sku, name: `${sku} sample` })
    .select("id")
    .single();
  assert.ifError(error);
  return data.id;
}

const ownerA = await createUser("owner-a");
const ownerB = await createUser("owner-b");
const cashier = await createUser("cashier");
const tenantA = await createTenant(ownerA.client, "tenant-a");
const tenantB = await createTenant(ownerB.client, "tenant-b");

const { data: ownerRoleAccess, error: ownerRoleError } = await ownerA.client.rpc(
  "has_tenant_role",
  { p_tenant_id: tenantA, p_roles: ["owner", "admin"] },
);
assert.ifError(ownerRoleError);
assert.equal(ownerRoleAccess, true, "Tenant bootstrap did not grant the owner role.");

const branchA1 = await createBranch(ownerA.client, tenantA, "Branch A1", "A1");
const branchA2 = await createBranch(ownerA.client, tenantA, "Branch A2", "A2");
const branchB1 = await createBranch(ownerB.client, tenantB, "Branch B1", "B1");
const productA = await createProduct(ownerA.client, tenantA, `A-${randomUUID()}`);
const productB = await createProduct(ownerB.client, tenantB, `B-${randomUUID()}`);

const { error: memberError } = await admin.from("tenant_memberships").insert({
  tenant_id: tenantA,
  user_id: cashier.id,
  role: "cashier",
  status: "active",
});
assert.ifError(memberError);

const { error: branchMemberError } = await admin.from("branch_memberships").insert({
  tenant_id: tenantA,
  branch_id: branchA1,
  user_id: cashier.id,
  status: "active",
});
assert.ifError(branchMemberError);

const { error: unauthorizedBranchCreateError } = await cashier.client
  .from("branches")
  .insert({
    tenant_id: tenantA,
    code: `NO-${randomUUID().slice(0, 8).toUpperCase()}`,
    name: "Unauthorized branch",
  });
assert.ok(
  unauthorizedBranchCreateError,
  "Cashiers must not create tenant branches.",
);

const movementRows = [
  { tenant_id: tenantA, branch_id: branchA1, product_id: productA, quantity_delta: 5, reason: "ci_fixture" },
  { tenant_id: tenantA, branch_id: branchA2, product_id: productA, quantity_delta: 7, reason: "ci_fixture" },
];
const { error: movementError } = await admin
  .from("stock_movements")
  .insert(movementRows);
assert.ifError(movementError);

const { data: foreignTenant, error: foreignTenantError } = await ownerB.client
  .from("tenants")
  .select("id")
  .eq("id", tenantA);
assert.ifError(foreignTenantError);
assert.equal(foreignTenant.length, 0, "Tenant RLS exposed another tenant.");

const { data: foreignProduct, error: foreignProductError } = await ownerB.client
  .from("products")
  .select("id")
  .eq("id", productA);
assert.ifError(foreignProductError);
assert.equal(foreignProduct.length, 0, "Product RLS exposed another tenant.");

const { data: ownProduct, error: ownProductError } = await ownerB.client
  .from("products")
  .select("id")
  .eq("id", productB);
assert.ifError(ownProductError);
assert.equal(ownProduct.length, 1, "Tenant owner could not read their own product.");

const { data: visibleBranches, error: branchQueryError } = await cashier.client
  .from("branches")
  .select("id")
  .in("id", [branchA1, branchA2, branchB1]);
assert.ifError(branchQueryError);
assert.deepEqual(
  visibleBranches.map((branch) => branch.id),
  [branchA1],
  "Branch RLS did not restrict the cashier to the assigned branch.",
);

const { data: visibleMovements, error: movementQueryError } = await cashier.client
  .from("stock_movements")
  .select("branch_id")
  .in("branch_id", [branchA1, branchA2]);
assert.ifError(movementQueryError);
assert.deepEqual(
  visibleMovements.map((movement) => movement.branch_id),
  [branchA1],
  "Stock movement RLS exposed an unassigned branch.",
);

const deviceKey = randomUUID();
const { data: deviceId, error: registerError } = await ownerA.client.rpc(
  "register_device",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_device_key: deviceKey,
    p_label: "CI desktop",
    p_platform: "desktop",
  },
);
assert.ifError(registerError);
assert.ok(deviceId);

const { error: unauthorizedRevokeError } = await cashier.client.rpc(
  "revoke_device",
  { p_device_id: deviceId },
);
assert.ok(unauthorizedRevokeError, "Cashiers must not revoke devices.");

const { error: revokeError } = await ownerA.client.rpc("revoke_device", {
  p_device_id: deviceId,
});
assert.ifError(revokeError);

const { data: revokedDevice, error: deviceQueryError } = await ownerA.client
  .from("devices")
  .select("status")
  .eq("id", deviceId)
  .single();
assert.ifError(deviceQueryError);
assert.equal(revokedDevice.status, "revoked");

const auditEventId = randomUUID();
const { error: auditInsertError } = await admin
  .from("audit_events")
  .insert({
    event_id: auditEventId,
    tenant_id: tenantA,
    actor_user_id: ownerA.id,
    action: "ci_test",
    entity_type: "test",
  });
assert.ifError(auditInsertError);

const { error: auditUpdateError } = await ownerA.client
  .from("audit_events")
  .update({ action: "tampered" })
  .eq("event_id", auditEventId);
assert.ok(auditUpdateError, "Audit events must not be updateable.");

const { data: auditAfterUpdate, error: auditReadError } = await ownerA.client
  .from("audit_events")
  .select("action")
  .eq("event_id", auditEventId)
  .single();
assert.ifError(auditReadError);
assert.equal(auditAfterUpdate.action, "ci_test");

console.log("Supabase RLS integration tests passed.");
