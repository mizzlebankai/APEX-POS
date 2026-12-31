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
const { data: rpcBranchId, error: rpcBranchError } = await ownerA.client.rpc(
  "create_branch",
  {
    p_tenant_id: tenantA,
    p_code: `RPC-${randomUUID().slice(0, 6).toUpperCase()}`,
    p_name: "RPC branch",
    p_timezone: "Africa/Accra",
  },
);
assert.ifError(rpcBranchError);
assert.ok(rpcBranchId, "Tenant owner could not create a branch through the RPC.");
const { data: rpcBranch, error: rpcBranchReadError } = await ownerA.client
  .from("branches")
  .select("id")
  .eq("id", rpcBranchId)
  .single();
assert.ifError(rpcBranchReadError);
assert.equal(rpcBranch.id, rpcBranchId);
const { data: branchAudit, error: branchAuditError } = await ownerA.client
  .from("audit_events")
  .select("action")
  .eq("entity_id", rpcBranchId)
  .eq("action", "branch.created")
  .single();
assert.ifError(branchAuditError);
assert.equal(branchAudit.action, "branch.created");
const productA = await createProduct(ownerA.client, tenantA, `A-${randomUUID()}`);
const productB = await createProduct(ownerB.client, tenantB, `B-${randomUUID()}`);
const { data: pricedProduct, error: pricedProductError } =
  await ownerA.client.rpc("create_catalog_product", {
    p_tenant_id: tenantA,
    p_sku: `P-${randomUUID()}`,
    p_name: "Priced CI sample",
    p_unit_price: 12.75,
    p_description: null,
  });
assert.ifError(pricedProductError);
assert.ok(pricedProduct, "Owner could not create a priced catalog product.");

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

const { error: unauthorizedBranchRpcError } = await cashier.client.rpc(
  "create_branch",
  {
    p_tenant_id: tenantA,
    p_code: `NO-RPC-${randomUUID().slice(0, 6).toUpperCase()}`,
    p_name: "Unauthorized RPC branch",
    p_timezone: "Africa/Accra",
  },
);
assert.ok(
  unauthorizedBranchRpcError,
  "Cashiers must not create branches through the RPC.",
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

const { error: directPriceError } = await ownerA.client
  .from("products")
  .update({ unit_price: 9 })
  .eq("id", productA);
assert.ok(
  directPriceError,
  "Product prices must be changed through the permission-checked RPC.",
);

const { error: priceError } = await ownerA.client.rpc("set_product_price", {
  p_tenant_id: tenantA,
  p_product_id: productA,
  p_unit_price: 2.5,
});
assert.ifError(priceError);

const { data: priceAudit, error: priceAuditError } = await ownerA.client
  .from("audit_events")
  .select("action, details")
  .eq("entity_id", productA)
  .eq("action", "product.price_changed")
  .single();
assert.ifError(priceAuditError);
assert.equal(priceAudit.action, "product.price_changed");
assert.equal(Number(priceAudit.details.unit_price), 2.5);

const { error: cashierPriceError } = await cashier.client.rpc(
  "set_product_price",
  {
    p_tenant_id: tenantA,
    p_product_id: productA,
    p_unit_price: 1,
  },
);
assert.ok(cashierPriceError, "Cashiers must not set catalog prices.");

const { error: foreignPriceError } = await ownerB.client.rpc(
  "set_product_price",
  {
    p_tenant_id: tenantA,
    p_product_id: productA,
    p_unit_price: 1,
  },
);
assert.ok(foreignPriceError, "An owner must not set prices in another tenant.");

const adjustmentEventId = randomUUID();
const adjustment = {
  p_event_id: adjustmentEventId,
  p_tenant_id: tenantA,
  p_branch_id: branchA1,
  p_product_id: productA,
  p_quantity_delta: 5,
  p_reason: "opening_balance",
};
const { data: firstAdjustment, error: firstAdjustmentError } =
  await ownerA.client.rpc("adjust_stock", adjustment);
assert.ifError(firstAdjustmentError);
assert.equal(firstAdjustment, adjustmentEventId);

const { data: retriedAdjustment, error: retryAdjustmentError } =
  await ownerA.client.rpc("adjust_stock", adjustment);
assert.ifError(retryAdjustmentError);
assert.equal(retriedAdjustment, adjustmentEventId);

const { error: oversellError } = await ownerA.client.rpc("adjust_stock", {
  ...adjustment,
  p_event_id: randomUUID(),
  p_quantity_delta: -11,
  p_reason: "correction",
});
assert.ok(oversellError, "Stock adjustments must not reduce inventory below zero.");

const { error: cashierAdjustmentError } = await cashier.client.rpc(
  "adjust_stock",
  {
    ...adjustment,
    p_event_id: randomUUID(),
  },
);
assert.ok(cashierAdjustmentError, "Cashiers must not adjust stock.");

const { data: branchInventory, error: inventoryError } =
  await cashier.client.rpc("get_branch_inventory", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(inventoryError);
assert.equal(
  Number(
    branchInventory.find((item) => item.product_id === productA).quantity_on_hand,
  ),
  10,
  "Branch inventory did not reflect the stock ledger.",
);

const { error: unassignedInventoryError } = await cashier.client.rpc(
  "get_branch_inventory",
  { p_tenant_id: tenantA, p_branch_id: branchA2 },
);
assert.ok(unassignedInventoryError, "Cashiers must not read unassigned inventory.");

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

const { data: cashierDeviceId, error: cashierDeviceError } =
  await cashier.client.rpc("register_device", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_device_key: randomUUID(),
    p_label: "CI cashier device",
    p_platform: "desktop",
  });
assert.ifError(cashierDeviceError);
assert.ok(cashierDeviceId);

const { error: foreignDeviceError } = await ownerA.client.rpc(
  "sync_stock_adjustment",
  {
    ...adjustment,
    p_event_id: randomUUID(),
    p_device_id: cashierDeviceId,
    p_device_sequence: 1,
  },
);
assert.ok(foreignDeviceError, "A user must not submit through another user's device.");

const deviceAdjustment = {
  ...adjustment,
  p_event_id: randomUUID(),
  p_device_id: deviceId,
  p_device_sequence: 1,
  p_quantity_delta: 2,
  p_reason: "receipt",
};
const { data: firstDeviceAdjustment, error: firstDeviceAdjustmentError } =
  await ownerA.client.rpc("sync_stock_adjustment", deviceAdjustment);
assert.ifError(firstDeviceAdjustmentError);
assert.equal(firstDeviceAdjustment.status, "accepted");
assert.equal(firstDeviceAdjustment.event_id, deviceAdjustment.p_event_id);

const { data: recordedDeviceMovement, error: recordedDeviceMovementError } =
  await ownerA.client
    .from("stock_movements")
    .select("device_id, device_sequence")
    .eq("event_id", deviceAdjustment.p_event_id)
    .single();
assert.ifError(recordedDeviceMovementError);
assert.equal(recordedDeviceMovement.device_id, deviceId);
assert.equal(Number(recordedDeviceMovement.device_sequence), 1);

const { data: retriedDeviceAdjustment, error: retriedDeviceAdjustmentError } =
  await ownerA.client.rpc("sync_stock_adjustment", deviceAdjustment);
assert.ifError(retriedDeviceAdjustmentError);
assert.equal(retriedDeviceAdjustment.status, "accepted");
assert.equal(retriedDeviceAdjustment.event_id, deviceAdjustment.p_event_id);

const { error: sequenceGapError } = await ownerA.client.rpc(
  "sync_stock_adjustment",
  {
    ...deviceAdjustment,
    p_event_id: randomUUID(),
    p_device_sequence: 3,
  },
);
assert.ok(sequenceGapError, "Device events must be accepted in sequence.");

const secondDeviceAdjustment = {
  ...deviceAdjustment,
  p_event_id: randomUUID(),
  p_device_sequence: 2,
  p_quantity_delta: 1,
};
const { data: secondDeviceAdjustmentId, error: secondDeviceAdjustmentError } =
  await ownerA.client.rpc("sync_stock_adjustment", secondDeviceAdjustment);
assert.ifError(secondDeviceAdjustmentError);
assert.equal(secondDeviceAdjustmentId.status, "accepted");
assert.equal(secondDeviceAdjustmentId.event_id, secondDeviceAdjustment.p_event_id);

const { data: lateDeviceRetry, error: lateDeviceRetryError } =
  await ownerA.client.rpc("sync_stock_adjustment", deviceAdjustment);
assert.ifError(lateDeviceRetryError);
assert.equal(lateDeviceRetry.status, "accepted");
assert.equal(lateDeviceRetry.event_id, deviceAdjustment.p_event_id);

const { data: syncedInventory, error: syncedInventoryError } =
  await ownerA.client.rpc("get_branch_inventory", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(syncedInventoryError);
assert.equal(
  Number(
    syncedInventory.find((item) => item.product_id === productA).quantity_on_hand,
  ),
  13,
  "Device retries must not apply the same stock event more than once.",
);

const reusedEventPayload = { ...deviceAdjustment, p_quantity_delta: 3 };
const { data: reusedEventResult, error: reusedEventError } =
  await ownerA.client.rpc("sync_stock_adjustment", reusedEventPayload);
assert.ifError(reusedEventError);
assert.equal(reusedEventResult.status, "conflict");
assert.equal(reusedEventResult.conflict_type, "event_id_reused");
assert.ok(reusedEventResult.conflict_id);

const { data: repeatedConflict, error: repeatedConflictError } =
  await ownerA.client.rpc("sync_stock_adjustment", reusedEventPayload);
assert.ifError(repeatedConflictError);
assert.equal(repeatedConflict.conflict_id, reusedEventResult.conflict_id);

const { data: conflictRecord, error: conflictRecordError } = await ownerA.client
  .from("sync_conflicts")
  .select("conflict_type, event_id, device_sequence, attempted_payload")
  .eq("conflict_id", reusedEventResult.conflict_id)
  .single();
assert.ifError(conflictRecordError);
assert.equal(conflictRecord.conflict_type, "event_id_reused");
assert.equal(conflictRecord.event_id, deviceAdjustment.p_event_id);
assert.equal(Number(conflictRecord.device_sequence), 1);
assert.equal(Number(conflictRecord.attempted_payload.quantity_delta), 3);

const reusedSequencePayload = {
  ...secondDeviceAdjustment,
  p_event_id: randomUUID(),
  p_device_sequence: 1,
};
const { data: reusedSequenceResult, error: reusedSequenceError } =
  await ownerA.client.rpc("sync_stock_adjustment", reusedSequencePayload);
assert.ifError(reusedSequenceError);
assert.equal(reusedSequenceResult.status, "conflict");
assert.equal(reusedSequenceResult.conflict_type, "device_sequence_reused");

const { data: repeatedSequenceConflict, error: repeatedSequenceConflictError } =
  await ownerA.client.rpc("sync_stock_adjustment", reusedSequencePayload);
assert.ifError(repeatedSequenceConflictError);
assert.equal(
  repeatedSequenceConflict.conflict_id,
  reusedSequenceResult.conflict_id,
);

const { data: cashierConflicts, error: cashierConflictsError } =
  await cashier.client
    .from("sync_conflicts")
    .select("conflict_id")
    .eq("conflict_id", reusedEventResult.conflict_id);
assert.ifError(cashierConflictsError);
assert.equal(cashierConflicts.length, 0, "Cashiers must not read sync conflicts.");

const { data: foreignConflicts, error: foreignConflictsError } =
  await ownerB.client
    .from("sync_conflicts")
    .select("conflict_id")
    .eq("conflict_id", reusedEventResult.conflict_id);
assert.ifError(foreignConflictsError);
assert.equal(foreignConflicts.length, 0, "Other tenants must not read sync conflicts.");

const { data: conflictAudit, error: conflictAuditError } = await ownerA.client
  .from("audit_events")
  .select("action")
  .eq("entity_id", reusedEventResult.conflict_id)
  .eq("action", "sync.conflict_detected")
  .single();
assert.ifError(conflictAuditError);
assert.equal(conflictAudit.action, "sync.conflict_detected");

const { error: revokeError } = await ownerA.client.rpc("revoke_device", {
  p_device_id: deviceId,
});
assert.ifError(revokeError);

const revokedEventId = randomUUID();
const { error: revokedDeviceSyncError } = await ownerA.client.rpc(
  "sync_stock_adjustment",
  {
    ...deviceAdjustment,
    p_event_id: revokedEventId,
    p_device_sequence: 3,
  },
);
assert.ok(revokedDeviceSyncError, "Revoked devices must not submit new events.");

const { data: revokedDevice, error: deviceQueryError } = await ownerA.client
  .from("devices")
  .select("status, last_device_sequence")
  .eq("id", deviceId)
  .single();
assert.ifError(deviceQueryError);
assert.equal(revokedDevice.status, "revoked");
assert.equal(Number(revokedDevice.last_device_sequence), 2);

const { data: rejectedMovement, error: rejectedMovementError } = await ownerA.client
  .from("stock_movements")
  .select("event_id")
  .eq("event_id", revokedEventId)
  .maybeSingle();
assert.ifError(rejectedMovementError);
assert.equal(rejectedMovement, null, "Rejected device events must not be applied.");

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
