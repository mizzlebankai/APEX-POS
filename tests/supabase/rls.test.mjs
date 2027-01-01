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

const { error: unauthorizedConflictResolutionError } =
  await cashier.client.rpc("resolve_stock_sync_conflict", {
    p_conflict_id: reusedEventResult.conflict_id,
    p_resolution: "discarded",
    p_replacement_event_id: null,
  });
assert.ok(
  unauthorizedConflictResolutionError,
  "Cashiers must not resolve stock sync conflicts.",
);
const { error: foreignConflictResolutionError } = await ownerB.client.rpc(
  "resolve_stock_sync_conflict",
  {
    p_conflict_id: reusedEventResult.conflict_id,
    p_resolution: "discarded",
    p_replacement_event_id: null,
  },
);
assert.ok(
  foreignConflictResolutionError,
  "Another tenant must not resolve this stock sync conflict.",
);

const replacementEventId = randomUUID();
const { data: requeuedConflict, error: requeuedConflictError } =
  await ownerA.client.rpc("resolve_stock_sync_conflict", {
    p_conflict_id: reusedSequenceResult.conflict_id,
    p_resolution: "requeued",
    p_replacement_event_id: replacementEventId,
  });
assert.ifError(requeuedConflictError);
assert.equal(requeuedConflict.status, "resolved");
assert.equal(requeuedConflict.resolution, "requeued");
assert.equal(requeuedConflict.replacement_event_id, replacementEventId);

const { data: repeatedResolution, error: repeatedResolutionError } =
  await ownerA.client.rpc("resolve_stock_sync_conflict", {
    p_conflict_id: reusedSequenceResult.conflict_id,
    p_resolution: "requeued",
    p_replacement_event_id: replacementEventId,
  });
assert.ifError(repeatedResolutionError);
assert.equal(repeatedResolution.conflict_id, reusedSequenceResult.conflict_id);

const { error: conflictingResolutionError } = await ownerA.client.rpc(
  "resolve_stock_sync_conflict",
  {
    p_conflict_id: reusedSequenceResult.conflict_id,
    p_resolution: "discarded",
    p_replacement_event_id: null,
  },
);
assert.ok(
  conflictingResolutionError,
  "A resolved conflict must not be changed to a different resolution.",
);

const { data: discardedConflict, error: discardedConflictError } =
  await ownerA.client.rpc("resolve_stock_sync_conflict", {
    p_conflict_id: reusedEventResult.conflict_id,
    p_resolution: "discarded",
    p_replacement_event_id: null,
  });
assert.ifError(discardedConflictError);
assert.equal(discardedConflict.resolution, "discarded");
assert.equal(discardedConflict.replacement_event_id, null);

const { data: conflictResolutionAudit, error: conflictResolutionAuditError } =
  await ownerA.client
    .from("audit_events")
    .select("action, details")
    .eq("entity_id", reusedSequenceResult.conflict_id)
    .eq("action", "sync.conflict_resolved")
    .single();
assert.ifError(conflictResolutionAuditError);
assert.equal(conflictResolutionAudit.action, "sync.conflict_resolved");
assert.equal(conflictResolutionAudit.details.resolution, "requeued");
assert.equal(
  conflictResolutionAudit.details.replacement_event_id,
  replacementEventId,
);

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

const recoveryArguments = {
  p_revoked_device_id: deviceId,
  p_recovery_key: randomUUID(),
  p_device_key: randomUUID(),
  p_label: "CI recovered device",
  p_platform: "desktop",
};
const { data: recoveredDeviceId, error: recoveryError } = await ownerA.client.rpc(
  "recover_revoked_device",
  recoveryArguments,
);
assert.ifError(recoveryError);
assert.ok(recoveredDeviceId);
assert.notEqual(recoveredDeviceId, deviceId);

const { data: repeatedRecoveredDeviceId, error: repeatedRecoveryError } =
  await ownerA.client.rpc("recover_revoked_device", recoveryArguments);
assert.ifError(repeatedRecoveryError);
assert.equal(
  repeatedRecoveredDeviceId,
  recoveredDeviceId,
  "Retrying recovery with the same key must return the same replacement device.",
);

const { data: replacementDevice, error: replacementDeviceError } =
  await ownerA.client
    .from("devices")
    .select("status, last_device_sequence")
    .eq("id", recoveredDeviceId)
    .single();
assert.ifError(replacementDeviceError);
assert.equal(replacementDevice.status, "active");
assert.equal(Number(replacementDevice.last_device_sequence), 0);

const { data: deviceRecoveryAudit, error: deviceRecoveryAuditError } =
  await ownerA.client
    .from("audit_events")
    .select("action, details")
    .eq("entity_id", recoveredDeviceId)
    .eq("action", "device.recovered")
    .single();
assert.ifError(deviceRecoveryAuditError);
assert.equal(deviceRecoveryAudit.action, "device.recovered");
assert.equal(deviceRecoveryAudit.details.revoked_device_id, deviceId);

const { error: foreignRecoveryError } = await ownerB.client.rpc(
  "recover_revoked_device",
  {
    ...recoveryArguments,
    p_recovery_key: randomUUID(),
    p_device_key: randomUUID(),
  },
);
assert.ok(foreignRecoveryError, "A different tenant must not recover this device.");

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

const saleId = randomUUID();
const saleArguments = {
  p_sale_id: saleId,
  p_tenant_id: tenantA,
  p_branch_id: branchA1,
  p_lines: [{ product_id: productA, quantity: "2.000" }],
  p_payments: [{ method: "cash", amount: "5.0000" }],
};
const { data: completedSale, error: completeSaleError } =
  await ownerA.client.rpc("complete_sale", saleArguments);
assert.ifError(completeSaleError);
assert.equal(completedSale, saleId);

const { data: retriedSale, error: retrySaleError } =
  await ownerA.client.rpc("complete_sale", saleArguments);
assert.ifError(retrySaleError);
assert.equal(retriedSale, saleId, "Retrying a sale must not duplicate it.");

const { error: reusedSaleError } = await ownerA.client.rpc("complete_sale", {
  ...saleArguments,
  p_lines: [{ product_id: productA, quantity: "3.000" }],
  p_payments: [{ method: "cash", amount: "7.5000" }],
});
assert.ok(reusedSaleError, "A sale id must not be reused for a different cart.");

const rejectedUnderpaidSaleId = randomUUID();
const { error: underpaidSaleError } = await ownerA.client.rpc("complete_sale", {
  ...saleArguments,
  p_sale_id: rejectedUnderpaidSaleId,
  p_payments: [{ method: "cash", amount: "4.9999" }],
});
assert.ok(underpaidSaleError, "Cash allocations must equal the sale total.");
const { data: rejectedUnderpaidSale, error: rejectedUnderpaidReadError } =
  await ownerA.client
    .from("sales")
    .select("id")
    .eq("id", rejectedUnderpaidSaleId)
    .maybeSingle();
assert.ifError(rejectedUnderpaidReadError);
assert.equal(
  rejectedUnderpaidSale,
  null,
  "A rejected checkout must not leave a partial sale record.",
);

const { error: unverifiedSaleError } = await ownerA.client.rpc("complete_sale", {
  ...saleArguments,
  p_sale_id: randomUUID(),
  p_payments: [{ method: "mobile_money", amount: "5.0000" }],
});
assert.ok(
  unverifiedSaleError,
  "Unverified Mobile Money must not be recorded as a completed cash sale.",
);

const { error: oversoldSaleError } = await ownerA.client.rpc("complete_sale", {
  ...saleArguments,
  p_sale_id: randomUUID(),
  p_lines: [{ product_id: productA, quantity: "100.000" }],
  p_payments: [{ method: "cash", amount: "250.0000" }],
});
assert.ok(oversoldSaleError, "A sale must not reduce branch stock below zero.");

const { data: saleRecord, error: saleReadError } = await ownerA.client
  .from("sales")
  .select("id, branch_id, status, subtotal, total, currency_code")
  .eq("id", saleId)
  .single();
assert.ifError(saleReadError);
assert.equal(saleRecord.status, "completed");
assert.equal(Number(saleRecord.subtotal), 5);
assert.equal(Number(saleRecord.total), 5);
assert.equal(saleRecord.currency_code, "GHS");

const { data: saleItem, error: saleItemError } = await ownerA.client
  .from("sale_items")
  .select("product_id, quantity, unit_price, line_total")
  .eq("sale_id", saleId)
  .single();
assert.ifError(saleItemError);
assert.equal(saleItem.product_id, productA);
assert.equal(Number(saleItem.quantity), 2);
assert.equal(Number(saleItem.unit_price), 2.5);
assert.equal(Number(saleItem.line_total), 5);

const { data: salePayment, error: salePaymentError } = await ownerA.client
  .from("sale_payments")
  .select("method, amount, verification_status")
  .eq("sale_id", saleId)
  .single();
assert.ifError(salePaymentError);
assert.equal(salePayment.method, "cash");
assert.equal(Number(salePayment.amount), 5);
assert.equal(salePayment.verification_status, "verified");

const { data: saleAudit, error: saleAuditError } = await ownerA.client
  .from("audit_events")
  .select("action, details")
  .eq("entity_id", saleId)
  .eq("action", "sale.completed")
  .single();
assert.ifError(saleAuditError);
assert.equal(saleAudit.action, "sale.completed");
assert.equal(Number(saleAudit.details.total), 5);

const { error: saleUpdateError } = await ownerA.client
  .from("sales")
  .update({ total: 0 })
  .eq("id", saleId);
assert.ok(saleUpdateError, "Completed sales must not be directly mutable.");

const { data: inventoryAfterSale, error: inventoryAfterSaleError } =
  await ownerA.client.rpc("get_branch_inventory", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(inventoryAfterSaleError);
assert.equal(
  Number(
    inventoryAfterSale.find((item) => item.product_id === productA)
      .quantity_on_hand,
  ),
  11,
  "Completing a sale must atomically reduce the stock ledger.",
);

const { data: cashierSale, error: cashierSaleError } = await cashier.client.rpc(
  "complete_sale",
  {
    ...saleArguments,
    p_sale_id: randomUUID(),
    p_lines: [{ product_id: productA, quantity: "1.000" }],
    p_payments: [{ method: "cash", amount: "2.5000" }],
  },
);
assert.ifError(cashierSaleError);
assert.ok(cashierSale, "An assigned cashier must be able to complete a sale.");

const momoSaleId = randomUUID();
const momoPrepareArguments = {
  p_sale_id: momoSaleId,
  p_tenant_id: tenantA,
  p_branch_id: branchA1,
  p_lines: [{ product_id: productA, quantity: "2.000" }],
};
const { error: momoPrecisionError } = await ownerA.client.rpc(
  "prepare_momo_payment",
  {
    ...momoPrepareArguments,
    p_sale_id: randomUUID(),
    p_lines: [{ product_id: productA, quantity: "1.001" }],
  },
);
assert.ok(
  momoPrecisionError,
  "MTN payments must reject totals with more than two decimal places.",
);
const { data: momoPayment, error: momoPrepareError } =
  await ownerA.client.rpc("prepare_momo_payment", momoPrepareArguments);
assert.ifError(momoPrepareError);
assert.equal(momoPayment.created, true);
assert.equal(momoPayment.sale_id, momoSaleId);
assert.equal(momoPayment.amount, "5.00");
assert.equal(momoPayment.currency_code, "GHS");
assert.equal(momoPayment.status, "pending");

const { data: pendingMomoList, error: pendingMomoListError } =
  await ownerA.client.rpc("list_pending_momo_payments", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(pendingMomoListError);
assert.ok(
  pendingMomoList.some((payment) => payment.reference_id === momoPayment.reference_id),
  "A user must be able to recover their pending payment after a reload.",
);

const { data: retriedMomoPayment, error: retryMomoError } =
  await ownerA.client.rpc("prepare_momo_payment", momoPrepareArguments);
assert.ifError(retryMomoError);
assert.equal(retriedMomoPayment.created, false);
assert.equal(
  retriedMomoPayment.reference_id,
  momoPayment.reference_id,
  "Retrying payment initiation must preserve its provider reference.",
);

const { data: momoInventoryReserved, error: momoReserveReadError } =
  await ownerA.client.rpc("get_branch_inventory", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(momoReserveReadError);
assert.equal(
  Number(
    momoInventoryReserved.find((item) => item.product_id === productA)
      .quantity_on_hand,
  ),
  8,
  "A pending Mobile Money payment must reserve stock.",
);

const { error: directMomoReadError } = await ownerA.client
  .from("momo_payments")
  .select("reference_id")
  .eq("reference_id", momoPayment.reference_id);
assert.ok(directMomoReadError, "Payment attempts must not be directly readable.");

const { error: foreignMomoReadError } = await ownerB.client.rpc(
  "get_momo_payment",
  { p_reference_id: momoPayment.reference_id },
);
assert.ok(foreignMomoReadError, "A different tenant must not read a payment.");

const { error: userSettlementError } = await ownerA.client.rpc(
  "settle_momo_payment",
  {
    p_reference_id: momoPayment.reference_id,
    p_provider_status: "SUCCESSFUL",
    p_provider_amount: "5.00",
    p_provider_currency: "GHS",
    p_provider_external_id: momoSaleId,
  },
);
assert.ok(
  userSettlementError,
  "Authenticated users must not mark provider payments successful.",
);

const { error: mismatchedMomoSettlementError } = await admin.rpc(
  "settle_momo_payment",
  {
    p_reference_id: momoPayment.reference_id,
    p_provider_status: "SUCCESSFUL",
    p_provider_amount: "50.00",
    p_provider_currency: "GHS",
    p_provider_external_id: momoSaleId,
  },
);
assert.ok(
  mismatchedMomoSettlementError,
  "Settlement must reject an amount that differs from the provider record.",
);

const { error: recordMomoRequestError } = await admin.rpc(
  "record_momo_request_state",
  {
    p_reference_id: momoPayment.reference_id,
    p_request_state: "accepted",
  },
);
assert.ifError(recordMomoRequestError);

const momoSettlementArguments = {
  p_reference_id: momoPayment.reference_id,
  p_provider_status: "SUCCESSFUL",
  p_provider_amount: "5.00",
  p_provider_currency: "GHS",
  p_provider_external_id: momoSaleId,
};
const { data: completedMomoPayment, error: completeMomoError } =
  await admin.rpc("settle_momo_payment", momoSettlementArguments);
assert.ifError(completeMomoError);
assert.deepEqual(completedMomoPayment, {
  sale_id: momoSaleId,
  status: "successful",
});
const { data: retriedMomoSettlement, error: retryMomoSettlementError } =
  await admin.rpc("settle_momo_payment", momoSettlementArguments);
assert.ifError(retryMomoSettlementError);
assert.deepEqual(
  retriedMomoSettlement,
  completedMomoPayment,
  "Repeated provider confirmations must not duplicate a sale.",
);

const { data: momoSalePayment, error: momoSalePaymentError } = await ownerA.client
  .from("sale_payments")
  .select("method, amount, verification_status")
  .eq("sale_id", momoSaleId)
  .single();
assert.ifError(momoSalePaymentError);
assert.equal(momoSalePayment.method, "mobile_money");
assert.equal(Number(momoSalePayment.amount), 5);
assert.equal(momoSalePayment.verification_status, "verified");

const { data: momoInventoryAfterSale, error: momoInventoryAfterSaleError } =
  await ownerA.client.rpc("get_branch_inventory", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(momoInventoryAfterSaleError);
assert.equal(
  Number(
    momoInventoryAfterSale.find((item) => item.product_id === productA)
      .quantity_on_hand,
  ),
  8,
  "Settling a reserved sale must consume the reserved stock exactly once.",
);

const failedMomoSaleId = randomUUID();
const { data: failedMomoPayment, error: failedMomoPrepareError } =
  await ownerA.client.rpc("prepare_momo_payment", {
    ...momoPrepareArguments,
    p_sale_id: failedMomoSaleId,
    p_lines: [{ product_id: productA, quantity: "1.000" }],
  });
assert.ifError(failedMomoPrepareError);
const { data: failedMomoSettlement, error: failedMomoSettlementError } =
  await admin.rpc("settle_momo_payment", {
    p_reference_id: failedMomoPayment.reference_id,
    p_provider_status: "FAILED",
    p_provider_amount: "2.50",
    p_provider_currency: "GHS",
    p_provider_external_id: failedMomoSaleId,
  });
assert.ifError(failedMomoSettlementError);
assert.deepEqual(failedMomoSettlement, {
  sale_id: failedMomoSaleId,
  status: "failed",
});
const { data: failedMomoSale, error: failedMomoSaleReadError } =
  await ownerA.client
    .from("sales")
    .select("id")
    .eq("id", failedMomoSaleId)
    .maybeSingle();
assert.ifError(failedMomoSaleReadError);
assert.equal(failedMomoSale, null, "Failed payments must not create sales.");
const { data: momoInventoryAfterFailure, error: momoFailureStockError } =
  await ownerA.client.rpc("get_branch_inventory", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(momoFailureStockError);
assert.equal(
  Number(
    momoInventoryAfterFailure.find((item) => item.product_id === productA)
      .quantity_on_hand,
  ),
  8,
  "A failed payment must release its stock reservation.",
);

const { error: foreignSaleError } = await ownerB.client.rpc("complete_sale", {
  ...saleArguments,
  p_sale_id: randomUUID(),
});
assert.ok(foreignSaleError, "A different tenant must not complete this sale.");

const { data: unassignedSales, error: unassignedSalesError } =
  await cashier.client
    .from("sales")
    .select("id")
    .eq("branch_id", branchA2);
assert.ifError(unassignedSalesError);
assert.equal(
  unassignedSales.length,
  0,
  "Sales RLS must restrict cashiers to assigned branches.",
);

const { error: directSaleInsertError } = await ownerA.client
  .from("sales")
  .insert({
    id: randomUUID(),
    tenant_id: tenantA,
    branch_id: branchA1,
    created_by: ownerA.id,
    subtotal: 1,
    total: 1,
    currency_code: "GHS",
    request_lines: [],
    request_payments: [],
  });
assert.ok(directSaleInsertError, "Sales must be created only through the RPC.");

const { data: supplierId, error: supplierError } = await ownerA.client.rpc(
  "create_supplier",
  {
    p_tenant_id: tenantA,
    p_code: `SUP-${randomUUID().slice(0, 6).toUpperCase()}`,
    p_name: "CI Supplier",
    p_phone: null,
    p_email: null,
    p_address: null,
  },
);
assert.ifError(supplierError);
assert.ok(supplierId);

const { error: foreignSupplierError } = await ownerB.client.rpc(
  "create_supplier",
  {
    p_tenant_id: tenantA,
    p_code: "FOREIGN",
    p_name: "Foreign Supplier",
  },
);
assert.ok(foreignSupplierError, "Another tenant must not create suppliers.");

const { data: purchaseId, error: purchaseError } = await ownerA.client.rpc(
  "create_purchase_order",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_supplier_id: supplierId,
    p_reference: "CI-PO",
    p_notes: null,
    p_lines: [{ product_id: productA, quantity: 3, unit_cost: 2 }],
  },
);
assert.ifError(purchaseError);
assert.ok(purchaseId);

const { data: receivedPurchaseId, error: partialReceiptError } =
  await ownerA.client.rpc("receive_purchase", {
    p_purchase_id: purchaseId,
    p_receipt_lines: [{ product_id: productA, quantity: 1 }],
  });
assert.ifError(partialReceiptError);
assert.equal(receivedPurchaseId, purchaseId);

const { data: purchaseStatus, error: purchaseStatusError } = await ownerA.client
  .from("purchase_orders")
  .select("status")
  .eq("id", purchaseId)
  .single();
assert.ifError(purchaseStatusError);
assert.equal(purchaseStatus.status, "partial");

const { data: transferId, error: transferError } = await ownerA.client.rpc(
  "create_branch_transfer",
  {
    p_tenant_id: tenantA,
    p_from_branch_id: branchA1,
    p_to_branch_id: branchA2,
    p_reference: "CI-TR",
    p_notes: null,
    p_lines: [{ product_id: productA, quantity: 2 }],
  },
);
assert.ifError(transferError);
assert.ok(transferId);

const { data: receivedTransferId, error: transferReceiptError } =
  await ownerA.client.rpc("receive_branch_transfer", {
    p_transfer_id: transferId,
    p_receipt_lines: [{ product_id: productA, quantity: 1 }],
  });
assert.ifError(transferReceiptError);
assert.equal(receivedTransferId, transferId);

const { data: discrepancyTransfer, error: discrepancyTransferError } =
  await ownerA.client
    .from("branch_transfers")
    .select("status, discrepancy")
    .eq("id", transferId)
    .single();
assert.ifError(discrepancyTransferError);
assert.equal(discrepancyTransfer.status, "discrepancy");

const { error: unauthorizedResolveError } = await cashier.client.rpc(
  "resolve_branch_transfer",
  {
    p_transfer_id: transferId,
    p_action: "accept_shortage",
    p_notes: null,
  },
);
assert.ok(
  unauthorizedResolveError,
  "Cashiers must not resolve branch transfer discrepancies.",
);

const { data: resolvedTransferId, error: resolveError } =
  await ownerA.client.rpc("resolve_branch_transfer", {
    p_transfer_id: transferId,
    p_action: "restore_missing",
    p_notes: "CI discrepancy restored",
  });
assert.ifError(resolveError);
assert.equal(resolvedTransferId, transferId);

const { data: sessionId, error: openSessionError } = await ownerA.client.rpc(
  "open_cash_session",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_opening_float: 100,
    p_notes: "CI session",
  },
);
assert.ifError(openSessionError);
assert.ok(sessionId);

const { error: duplicateOpenError } = await ownerA.client.rpc(
  "open_cash_session",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_opening_float: 50,
  },
);
assert.ok(duplicateOpenError, "Only one cash session may be open per branch.");

const { data: sessionSaleId, error: sessionSaleError } =
  await ownerA.client.rpc("complete_sale", {
    p_sale_id: randomUUID(),
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_lines: [{ product_id: productA, quantity: "1.000" }],
    p_payments: [{ method: "cash", amount: "2.5000" }],
  });
assert.ifError(sessionSaleError);
assert.ok(sessionSaleId);

const { data: attachedSaleId, error: attachSaleError } =
  await ownerA.client.rpc("attach_sale_to_cash_session", {
    p_sale_id: sessionSaleId,
    p_session_id: sessionId,
  });
assert.ifError(attachSaleError);
assert.equal(attachedSaleId, sessionSaleId);

const { data: closedSessionId, error: closeSessionError } =
  await ownerA.client.rpc("close_cash_session", {
    p_session_id: sessionId,
    p_counted_cash: 102.5,
    p_notes: "CI close",
  });
assert.ifError(closeSessionError);
assert.equal(closedSessionId, sessionId);

const { data: closedSession, error: closedSessionReadError } =
  await ownerA.client
    .from("cash_sessions")
    .select("status, opening_float, expected_cash, counted_cash, difference")
    .eq("id", sessionId)
    .single();
assert.ifError(closedSessionReadError);
assert.equal(closedSession.status, "closed");
assert.equal(Number(closedSession.opening_float), 100);
assert.equal(Number(closedSession.expected_cash), 102.5);
assert.equal(Number(closedSession.counted_cash), 102.5);
assert.equal(Number(closedSession.difference), 0);

const { error: foreignCashSessionError } = await ownerB.client.rpc(
  "open_cash_session",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_opening_float: 10,
  },
);
assert.ok(foreignCashSessionError, "Another tenant must not open this branch session.");

const { data: simpleProfile, error: simpleProfileError } =
  await ownerA.client.rpc("set_launch_profile", {
    p_tenant_id: tenantA,
    p_profile: "simple_stock",
    p_simple_stock_mode: true,
  });
assert.ifError(simpleProfileError);
assert.equal(simpleProfile, "simple_stock");

const { data: simpleCertification, error: simpleCertificationError } =
  await ownerA.client.rpc("certify_launch_profile", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_profile: "simple_stock",
    p_simple_stock_mode: true,
  });
assert.ifError(simpleCertificationError);
assert.equal(simpleCertification.status, "certified");

const beforeUpgrade = await ownerA.client.rpc("get_branch_inventory", {
  p_tenant_id: tenantA,
  p_branch_id: branchA1,
});
assert.ifError(beforeUpgrade.error);

const { data: upgradedProfile, error: upgradeError } =
  await ownerA.client.rpc("upgrade_simple_stock_to_full_pos", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
  });
assert.ifError(upgradeError);
assert.equal(upgradedProfile.profile, "retail");
assert.equal(upgradedProfile.simple_stock_mode, false);
assert.equal(upgradedProfile.migration_required, false);

const afterUpgrade = await ownerA.client.rpc("get_branch_inventory", {
  p_tenant_id: tenantA,
  p_branch_id: branchA1,
});
assert.ifError(afterUpgrade.error);
assert.deepEqual(
  afterUpgrade.data,
  beforeUpgrade.data,
  "Simple Stock upgrade must preserve branch inventory data.",
);

const { data: retailCertification, error: retailCertificationError } =
  await ownerA.client.rpc("certify_launch_profile", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_profile: "retail",
    p_simple_stock_mode: false,
  });
assert.ifError(retailCertificationError);
assert.equal(retailCertification.status, "certified");

const { data: specialistCertification, error: specialistCertificationError } =
  await ownerA.client.rpc("certify_launch_profile", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_profile: "pharmacy",
    p_simple_stock_mode: false,
  });
assert.ifError(specialistCertificationError);
assert.equal(specialistCertification.status, "blocked");

const { error: cashierCertificationError } = await cashier.client.rpc(
  "certify_launch_profile",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_profile: "retail",
    p_simple_stock_mode: false,
  },
);
assert.ok(
  cashierCertificationError,
  "Cashiers must not certify launch profiles.",
);

const { error: prematureGoError } = await ownerA.client.rpc(
  "update_launch_readiness",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_backup_restore: "passed",
    p_offline_sync_chaos: "passed",
    p_accessibility: "passed",
    p_incident_drill: "passed",
    p_pilot: "passed",
    p_go_no_go: "go",
  },
);
assert.ok(
  prematureGoError,
  "Go must be rejected until recorded evidence exists for every gate.",
);

const gate = "backup_restore";
const { data: evidenceId, error: evidenceError } =
  await ownerA.client.rpc("record_launch_gate_evidence", {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_gate: gate,
    p_status: "passed",
    p_evidence: "CI restore drill evidence",
    p_executor_name: "CI executor",
    p_executed_at: new Date().toISOString(),
  });
assert.ifError(evidenceError);
assert.ok(evidenceId);

const { data: evidenceRows, error: evidenceReadError } =
  await ownerA.client
    .from("launch_gate_evidence")
    .select("gate, status")
    .eq("id", evidenceId)
    .eq("tenant_id", tenantA);
assert.ifError(evidenceReadError);
assert.equal(evidenceRows.length, 1);
assert.equal(evidenceRows[0].gate, gate);
assert.equal(evidenceRows[0].status, "passed");

const { error: foreignEvidenceError } = await ownerB.client.rpc(
  "record_launch_gate_evidence",
  {
    p_tenant_id: tenantA,
    p_branch_id: branchA1,
    p_gate: "incident_drill",
    p_status: "passed",
    p_evidence: "Foreign evidence",
    p_executor_name: "Foreign executor",
  },
);
assert.ok(
  foreignEvidenceError,
  "Another tenant must not record launch evidence.",
);

console.log("Supabase RLS integration tests passed.");
