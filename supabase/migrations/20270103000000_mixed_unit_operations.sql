create function public.create_purchase_order_units(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_supplier_id uuid,
  p_reference text,
  p_notes text,
  p_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  purchase_id uuid;
  line_input jsonb;
  product_id_value uuid;
  unit_id_value uuid;
  quantity_value bigint;
  factor_value integer;
  cost_value numeric(14, 4);
  cost_base numeric(14, 4);
  unit_row public.product_selling_units%rowtype;
  seen_products uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner','admin','manager','stock_clerk','accountant']
      ) then
    raise exception 'Purchase access is required' using errcode = '42501';
  end if;
  if p_lines is null
      or pg_catalog.jsonb_typeof(p_lines) is distinct from 'array'
      or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Purchase lines must contain between 1 and 100 items'
      using errcode = '22023';
  end if;

  insert into public.purchase_orders (
    tenant_id, branch_id, supplier_id, status, reference, notes,
    created_by, ordered_at
  ) values (
    p_tenant_id, p_branch_id, p_supplier_id, 'ordered',
    nullif(btrim(p_reference), ''), nullif(btrim(p_notes), ''),
    auth.uid(), now()
  ) returning id into purchase_id;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) is distinct from 'object'
        or line_input ->> 'product_id' is null
        or (line_input ->> 'product_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'quantity' is null
        or (line_input ->> 'quantity') !~ '^[1-9][0-9]*$'
        or line_input ->> 'unit_cost' is null
        or (line_input ->> 'unit_cost') !~ '^[0-9]+([.][0-9]{1,4})?$' then
      raise exception 'Each purchase line needs a product, unit quantity, and valid cost'
        using errcode = '22023';
    end if;
    product_id_value := (line_input ->> 'product_id')::uuid;
    quantity_value := (line_input ->> 'quantity')::bigint;
    cost_value := (line_input ->> 'unit_cost')::numeric;
    unit_id_value := nullif(line_input ->> 'selling_unit_id', '')::uuid;
    if product_id_value = any(seen_products)
        or quantity_value > 99999999999
        or cost_value > 9999999999.9999 then
      raise exception 'Purchase quantity, cost, or duplicate product is invalid'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, product_id_value);
    if not exists (
      select 1 from public.products as product
      where product.tenant_id = p_tenant_id
        and product.id = product_id_value
        and product.is_active
    ) then
      raise exception 'Every purchase item must be an active product'
        using errcode = 'P0002';
    end if;
    if unit_id_value is null then
      select unit.* into unit_row
      from public.product_selling_units as unit
      where unit.tenant_id = p_tenant_id
        and unit.product_id = product_id_value
        and unit.is_default
        and unit.allow_sale;
    else
      select unit.* into unit_row
      from public.product_selling_units as unit
      where unit.tenant_id = p_tenant_id
        and unit.product_id = product_id_value
        and unit.id = unit_id_value
        and unit.allow_sale;
    end if;
    if not found then
      raise exception 'The selected purchase unit is not available for this product'
        using errcode = 'P0002';
    end if;
    factor_value := unit_row.conversion_factor;
    cost_base := round(cost_value / factor_value, 4);
    insert into public.purchase_order_items (
      tenant_id, purchase_id, product_id, ordered_quantity, unit_cost,
      ordered_unit_id, ordered_unit_factor, ordered_unit_qty
    ) values (
      p_tenant_id, purchase_id, product_id_value,
      quantity_value * factor_value::bigint, cost_base,
      unit_row.id, factor_value, quantity_value
    );
  end loop;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(), 'purchase.ordered',
    'purchase', purchase_id,
    jsonb_build_object('line_count', jsonb_array_length(p_lines), 'mixed_units', true)
  );
  return purchase_id;
end;
$$;

create function public.receive_purchase_units(
  p_purchase_id uuid,
  p_receipt_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  purchase_row public.purchase_orders%rowtype;
  item_row public.purchase_order_items%rowtype;
  product_row public.products%rowtype;
  unit_row public.product_selling_units%rowtype;
  line_input jsonb;
  product_id_value uuid;
  unit_id_value uuid;
  quantity_value bigint;
  base_quantity bigint;
  cost_value numeric(14, 4);
  cost_base numeric(14, 4);
  current_base bigint;
  all_received boolean;
  seen_products uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select purchase.* into purchase_row
  from public.purchase_orders as purchase
  where purchase.id = p_purchase_id
  for update;
  if not found then
    raise exception 'Purchase order was not found' using errcode = 'P0002';
  end if;
  if not public.can_access_branch(purchase_row.tenant_id, purchase_row.branch_id)
      or not public.has_tenant_role(
        purchase_row.tenant_id,
        array['owner','admin','manager','stock_clerk','accountant']
      ) then
    raise exception 'Purchase receipt access is required' using errcode = '42501';
  end if;
  if purchase_row.status not in ('ordered','partial') then
    raise exception 'This purchase order cannot be received' using errcode = '22023';
  end if;
  if p_receipt_lines is null
      or pg_catalog.jsonb_typeof(p_receipt_lines) is distinct from 'array'
      or jsonb_array_length(p_receipt_lines) not between 1 and 100 then
    raise exception 'Receipt lines must contain between 1 and 100 items'
      using errcode = '22023';
  end if;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_receipt_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) is distinct from 'object'
        or line_input ->> 'product_id' is null
        or (line_input ->> 'product_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'selling_unit_id' is null
        or (line_input ->> 'selling_unit_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'quantity' is null
        or (line_input ->> 'quantity') !~ '^[1-9][0-9]*$'
        or line_input ->> 'unit_cost' is null
        or (line_input ->> 'unit_cost') !~ '^[0-9]+([.][0-9]{1,4})?$' then
      raise exception 'Each receipt line needs a product, selling unit, whole quantity, and cost'
        using errcode = '22023';
    end if;
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    quantity_value := (line_input ->> 'quantity')::bigint;
    cost_value := (line_input ->> 'unit_cost')::numeric;
    if product_id_value = any(seen_products) or cost_value > 9999999999.9999 then
      raise exception 'Receipt contains a duplicate product or invalid cost'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, product_id_value);
    select item.* into item_row
    from public.purchase_order_items as item
    where item.tenant_id = purchase_row.tenant_id
      and item.purchase_id = p_purchase_id
      and item.product_id = product_id_value
    for update;
    if not found then
      raise exception 'Receipt product was not ordered' using errcode = '22023';
    end if;
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = purchase_row.tenant_id
      and unit.product_id = product_id_value
      and unit.id = unit_id_value;
    if not found then
      raise exception 'Receipt unit does not belong to the ordered product'
        using errcode = '22023';
    end if;
    base_quantity := quantity_value * unit_row.conversion_factor::bigint;
    if base_quantity > item_row.ordered_quantity - item_row.received_quantity then
      raise exception 'Received quantity exceeds the remaining base-unit order'
        using errcode = '22023';
    end if;
    cost_base := round(cost_value / unit_row.conversion_factor, 4);
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format('%s:%s:%s', purchase_row.tenant_id,
          purchase_row.branch_id, product_id_value), 0
      )
    );
    select coalesce(sum(movement.qty_delta_base), 0)::bigint
      into current_base
    from public.stock_movements as movement
    where movement.tenant_id = purchase_row.tenant_id
      and movement.branch_id = purchase_row.branch_id
      and movement.product_id = product_id_value;
    select product.* into product_row
    from public.products as product
    where product.tenant_id = purchase_row.tenant_id
      and product.id = product_id_value
    for update;
    update public.purchase_order_items as receipt_item
    set received_quantity = receipt_item.received_quantity + base_quantity,
        received_unit_id = unit_row.id,
        received_unit_factor = unit_row.conversion_factor,
        received_unit_qty = quantity_value
    where receipt_item.tenant_id = purchase_row.tenant_id
      and receipt_item.purchase_id = p_purchase_id
      and receipt_item.product_id = product_id_value;
    update public.products
    set average_cost = case
      when current_base + base_quantity > 0 then
        round(
          (
            current_base * product_row.average_cost
            + base_quantity * cost_base
          ) / (current_base + base_quantity),
          4
        )
      else cost_base
    end
    where tenant_id = purchase_row.tenant_id
      and id = product_id_value;
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
      unit_sold, unit_factor, unit_qty, reason, reference_id
    ) values (
      purchase_row.tenant_id, purchase_row.branch_id, product_id_value,
      base_quantity, base_quantity, unit_row.unit_name,
      unit_row.conversion_factor, quantity_value,
      'purchase_receipt', p_purchase_id
    );
  end loop;

  select bool_and(item.received_quantity >= item.ordered_quantity)
    into all_received
  from public.purchase_order_items as item
  where item.tenant_id = purchase_row.tenant_id
    and item.purchase_id = p_purchase_id;
  update public.purchase_orders
  set status = case
        when all_received then 'received'::public.purchase_status
        else 'partial'::public.purchase_status
      end,
      received_at = case when all_received then now() else received_at end
  where tenant_id = purchase_row.tenant_id
    and id = p_purchase_id;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    purchase_row.tenant_id, purchase_row.branch_id, auth.uid(),
    'purchase.received', 'purchase', p_purchase_id,
    jsonb_build_object('status', case when all_received then 'received' else 'partial' end,
      'mixed_units', true)
  );
  return p_purchase_id;
end;
$$;

create function public.create_branch_transfer_units(
  p_tenant_id uuid,
  p_from_branch_id uuid,
  p_to_branch_id uuid,
  p_reference text,
  p_notes text,
  p_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  transfer_id uuid;
  line_input jsonb;
  product_row public.products%rowtype;
  unit_row public.product_selling_units%rowtype;
  product_id_value uuid;
  unit_id_value uuid;
  quantity_value bigint;
  base_quantity bigint;
  current_base bigint;
  seen_products uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_from_branch_id)
      or not public.can_access_branch(p_tenant_id, p_to_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner','admin','manager','stock_clerk']
      ) then
    raise exception 'Branch transfer access is required' using errcode = '42501';
  end if;
  if p_from_branch_id = p_to_branch_id then
    raise exception 'A transfer must use two different branches' using errcode = '22023';
  end if;
  if p_lines is null
      or pg_catalog.jsonb_typeof(p_lines) is distinct from 'array'
      or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Transfer lines must contain between 1 and 100 items'
      using errcode = '22023';
  end if;
  insert into public.branch_transfers (
    tenant_id, from_branch_id, to_branch_id, status, reference, notes,
    created_by, dispatched_at
  ) values (
    p_tenant_id, p_from_branch_id, p_to_branch_id, 'in_transit',
    nullif(btrim(p_reference), ''), nullif(btrim(p_notes), ''),
    auth.uid(), now()
  ) returning id into transfer_id;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) is distinct from 'object'
        or line_input ->> 'product_id' is null
        or (line_input ->> 'product_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'selling_unit_id' is null
        or (line_input ->> 'selling_unit_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'quantity' is null
        or (line_input ->> 'quantity') !~ '^[1-9][0-9]*$' then
      raise exception 'Each transfer line needs a product, selling unit, and whole quantity'
        using errcode = '22023';
    end if;
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    quantity_value := (line_input ->> 'quantity')::bigint;
    if product_id_value = any(seen_products) or quantity_value > 99999999999 then
      raise exception 'Transfer contains an invalid quantity or duplicate product'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, product_id_value);
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format('%s:%s:%s', p_tenant_id, p_from_branch_id, product_id_value),
        0
      )
    );
    select product.* into product_row
    from public.products as product
    where product.tenant_id = p_tenant_id
      and product.id = product_id_value
      and product.is_active
    for share;
    if not found then
      raise exception 'Transfer item must be an active product' using errcode = 'P0002';
    end if;
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = p_tenant_id
      and unit.product_id = product_id_value
      and unit.id = unit_id_value
      and unit.allow_sale
    for share;
    if not found then
      raise exception 'Transfer selling unit is unavailable' using errcode = 'P0002';
    end if;
    base_quantity := quantity_value * unit_row.conversion_factor::bigint;
    select coalesce(sum(movement.qty_delta_base), 0)::bigint
      into current_base
    from public.stock_movements as movement
    where movement.tenant_id = p_tenant_id
      and movement.branch_id = p_from_branch_id
      and movement.product_id = product_id_value;
    if current_base < base_quantity then
      raise exception 'Insufficient stock for branch transfer'
        using errcode = '22023';
    end if;
    insert into public.branch_transfer_items (
      tenant_id, transfer_id, product_id, dispatched_quantity,
      dispatched_unit_id, dispatched_unit_factor, dispatched_unit_qty
    ) values (
      p_tenant_id, transfer_id, product_id_value, base_quantity,
      unit_id_value, unit_row.conversion_factor, quantity_value
    );
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
      unit_sold, unit_factor, unit_qty, reason, reference_id
    ) values (
      p_tenant_id, p_from_branch_id, product_id_value,
      -base_quantity, -base_quantity, unit_row.unit_name,
      unit_row.conversion_factor, quantity_value,
      'transfer_out', transfer_id
    );
  end loop;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_from_branch_id, auth.uid(), 'transfer.dispatched',
    'transfer', transfer_id,
    jsonb_build_object('to_branch_id', p_to_branch_id,
      'line_count', jsonb_array_length(p_lines), 'mixed_units', true)
  );
  return transfer_id;
end;
$$;

create function public.receive_branch_transfer_units(
  p_transfer_id uuid,
  p_receipt_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  transfer_row public.branch_transfers%rowtype;
  item_row public.branch_transfer_items%rowtype;
  unit_row public.product_selling_units%rowtype;
  line_input jsonb;
  product_id_value uuid;
  unit_id_value uuid;
  quantity_value bigint;
  base_quantity bigint;
  discrepancy_value jsonb := '{}'::jsonb;
  any_discrepancy boolean := false;
  seen_products uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select transfer.* into transfer_row
  from public.branch_transfers as transfer
  where transfer.id = p_transfer_id
  for update;
  if not found then
    raise exception 'Branch transfer was not found' using errcode = 'P0002';
  end if;
  if transfer_row.status <> 'in_transit'
      or not public.can_access_branch(transfer_row.tenant_id, transfer_row.to_branch_id)
      or not public.has_tenant_role(
        transfer_row.tenant_id, array['owner','admin','manager','stock_clerk']
      ) then
    raise exception 'Receiving branch access is required for an in-transit transfer'
      using errcode = '42501';
  end if;
  if p_receipt_lines is null
      or pg_catalog.jsonb_typeof(p_receipt_lines) is distinct from 'array'
      or jsonb_array_length(p_receipt_lines) not between 1 and 100 then
    raise exception 'Receipt lines must contain between 1 and 100 items'
      using errcode = '22023';
  end if;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_receipt_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) is distinct from 'object'
        or line_input ->> 'product_id' is null
        or (line_input ->> 'product_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'selling_unit_id' is null
        or (line_input ->> 'selling_unit_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'quantity' is null
        or (line_input ->> 'quantity') !~ '^(0|[1-9][0-9]*)$' then
      raise exception 'Each transfer receipt needs a product, unit, and non-negative whole quantity'
        using errcode = '22023';
    end if;
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    quantity_value := (line_input ->> 'quantity')::bigint;
    if product_id_value = any(seen_products) then
      raise exception 'A transfer receipt may list each product only once'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, product_id_value);
    select item.* into item_row
    from public.branch_transfer_items as item
    where item.tenant_id = transfer_row.tenant_id
      and item.transfer_id = p_transfer_id
      and item.product_id = product_id_value
    for update;
    if not found then
      raise exception 'Receipt product was not dispatched in this transfer'
        using errcode = '22023';
    end if;
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = transfer_row.tenant_id
      and unit.product_id = product_id_value
      and unit.id = unit_id_value;
    if not found then
      raise exception 'Receipt unit does not belong to the dispatched product'
        using errcode = '22023';
    end if;
    base_quantity := quantity_value * unit_row.conversion_factor::bigint;
    if base_quantity > item_row.dispatched_quantity then
      raise exception 'Received base quantity cannot exceed dispatched quantity'
        using errcode = '22023';
    end if;
    update public.branch_transfer_items as transfer_item
    set received_quantity = base_quantity,
        received_unit_id = unit_id_value,
        received_unit_factor = unit_row.conversion_factor,
        received_unit_qty = quantity_value
    where transfer_item.tenant_id = transfer_row.tenant_id
      and transfer_item.transfer_id = p_transfer_id
      and transfer_item.product_id = product_id_value;
    if base_quantity > 0 then
      insert into public.stock_movements (
        tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
        unit_sold, unit_factor, unit_qty, reason, reference_id
      ) values (
        transfer_row.tenant_id, transfer_row.to_branch_id, product_id_value,
        base_quantity, base_quantity, unit_row.unit_name,
        unit_row.conversion_factor, quantity_value,
        'transfer_in', p_transfer_id
      );
    end if;
    if base_quantity <> item_row.dispatched_quantity then
      any_discrepancy := true;
      discrepancy_value := discrepancy_value || jsonb_build_object(
        product_id_value::text,
        jsonb_build_object(
          'dispatched', item_row.dispatched_quantity,
          'received', base_quantity,
          'difference', base_quantity - item_row.dispatched_quantity
        )
      );
    end if;
  end loop;

  for item_row in
    select item.*
    from public.branch_transfer_items as item
    where item.tenant_id = transfer_row.tenant_id
      and item.transfer_id = p_transfer_id
      and item.product_id <> all(seen_products)
    for update
  loop
    update public.branch_transfer_items as transfer_item
    set received_quantity = 0,
        received_unit_id = item_row.dispatched_unit_id,
        received_unit_factor = item_row.dispatched_unit_factor,
        received_unit_qty = 0
    where transfer_item.tenant_id = transfer_row.tenant_id
      and transfer_item.transfer_id = p_transfer_id
      and transfer_item.product_id = item_row.product_id;
    any_discrepancy := true;
    discrepancy_value := discrepancy_value || jsonb_build_object(
      item_row.product_id::text,
      jsonb_build_object(
        'dispatched', item_row.dispatched_quantity,
        'received', 0,
        'difference', -item_row.dispatched_quantity
      )
    );
  end loop;
  update public.branch_transfers as transfer
  set status = case when any_discrepancy
        then 'discrepancy'::public.transfer_status
        else 'completed'::public.transfer_status end,
      discrepancy = discrepancy_value,
      received_at = now()
  where transfer.tenant_id = transfer_row.tenant_id
    and transfer.id = p_transfer_id;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    transfer_row.tenant_id, transfer_row.to_branch_id, auth.uid(),
    'transfer.received', 'transfer', p_transfer_id,
    jsonb_build_object(
      'status', case when any_discrepancy then 'discrepancy' else 'completed' end,
      'discrepancy_base_units', discrepancy_value,
      'mixed_units', true
    )
  );
  return p_transfer_id;
end;
$$;

revoke all on function public.create_purchase_order_units(
  uuid, uuid, uuid, text, text, jsonb
) from public, anon;
revoke all on function public.receive_purchase_units(uuid, jsonb)
  from public, anon;
revoke all on function public.create_branch_transfer_units(
  uuid, uuid, uuid, text, text, jsonb
) from public, anon;
revoke all on function public.receive_branch_transfer_units(uuid, jsonb)
  from public, anon;
grant execute on function public.create_purchase_order_units(
  uuid, uuid, uuid, text, text, jsonb
) to authenticated;
grant execute on function public.receive_purchase_units(uuid, jsonb)
  to authenticated;
grant execute on function public.create_branch_transfer_units(
  uuid, uuid, uuid, text, text, jsonb
) to authenticated;
grant execute on function public.receive_branch_transfer_units(uuid, jsonb)
  to authenticated;

create or replace function public.prepare_momo_payment(
  p_sale_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  existing_payment public.momo_payments%rowtype;
  line_input jsonb;
  product_row public.products%rowtype;
  unit_row public.product_selling_units%rowtype;
  product_id_value uuid;
  unit_id_value uuid;
  unit_qty_value bigint;
  base_qty_value bigint;
  unit_factor_value integer;
  unit_price_value numeric(14, 4);
  line_total_value numeric(14, 4);
  current_base bigint;
  loose_base bigint;
  max_pack_factor integer;
  single_qty bigint;
  product_sku_value text;
  subtotal numeric(14, 4) := 0;
  payment_amount numeric(14, 2);
  new_reference_id uuid;
  tenant_currency text;
  normalized_lines jsonb := '[]'::jsonb;
  legacy_lines jsonb := '[]'::jsonb;
  item_snapshots jsonb := '[]'::jsonb;
  seen_pairs text[] := array[]::text[];
  pair_key text;
  line_record record;
begin
  if actor_id is null then
    raise exception 'Authentication is required to start a Mobile Money payment'
      using errcode = '28000';
  end if;
  if p_sale_id is null
      or not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner','admin','manager','cashier']
      ) then
    raise exception 'Checkout access is required for this branch'
      using errcode = '42501';
  end if;
  if p_lines is null
      or pg_catalog.jsonb_typeof(p_lines) is distinct from 'array'
      or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'A sale must contain between 1 and 100 product lines'
      using errcode = '22023';
  end if;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) is distinct from 'object'
        or line_input ->> 'product_id' is null
        or (line_input ->> 'product_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'quantity' is null
        or (line_input ->> 'quantity') !~ '^[1-9][0-9]*$'
        or (line_input ? 'selling_unit_id'
          and (line_input ->> 'selling_unit_id') !~*
            '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
      raise exception 'Sale lines require a product, optional selling unit, and whole quantity'
        using errcode = '22023';
    end if;
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    unit_id_value := nullif(line_input ->> 'selling_unit_id', '')::uuid;
    pair_key := product_id_value::text || ':' ||
      coalesce(unit_id_value::text, 'default');
    if pair_key = any(seen_pairs) then
      raise exception 'Combine duplicate product and selling-unit lines'
        using errcode = '22023';
    end if;
    seen_pairs := pg_catalog.array_append(seen_pairs, pair_key);
  end loop;

  seen_pairs := array[]::text[];
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('sale:%s:%s', p_tenant_id, p_sale_id), 0
    )
  );
  for line_record in
    select distinct (value ->> 'product_id')::uuid as id
    from pg_catalog.jsonb_array_elements(p_lines)
    order by id
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format('%s:%s:%s', p_tenant_id, p_branch_id, line_record.id),
        0
      )
    );
  end loop;

  select tenant.currency_code into tenant_currency
  from public.tenants as tenant
  where tenant.id = p_tenant_id;
  if not found then
    raise exception 'Business was not found' using errcode = 'P0002';
  end if;
  if tenant_currency <> 'GHS' then
    raise exception 'MTN Ghana MoMo is available only for GHS businesses'
      using errcode = '22023';
  end if;

  for line_input in
    select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    unit_id_value := nullif(line_input ->> 'selling_unit_id', '')::uuid;
    if unit_id_value is null then
      select unit.* into unit_row
      from public.product_selling_units as unit
      where unit.tenant_id = p_tenant_id
        and unit.product_id = product_id_value
        and unit.unit_role = 'single'
        and unit.allow_sale;
    else
      select unit.* into unit_row
      from public.product_selling_units as unit
      where unit.tenant_id = p_tenant_id
        and unit.product_id = product_id_value
        and unit.id = unit_id_value;
    end if;
    if not found then
      raise exception 'The selected selling unit was not found'
        using errcode = 'P0002';
    end if;
    unit_id_value := unit_row.id;
    pair_key := product_id_value::text || ':' || unit_id_value::text;
    if pair_key = any(seen_pairs) then
      raise exception 'Combine duplicate product and selling-unit lines'
        using errcode = '22023';
    end if;
    seen_pairs := pg_catalog.array_append(seen_pairs, pair_key);
    normalized_lines := normalized_lines || jsonb_build_array(
      jsonb_build_object(
        'product_id', product_id_value,
        'selling_unit_id', unit_id_value,
        'quantity', unit_qty_value
      )
    );
    legacy_lines := legacy_lines || jsonb_build_array(
      jsonb_build_object(
        'product_id', product_id_value,
        'quantity', unit_qty_value
      )
    );
  end loop;

  select payment.* into existing_payment
  from public.momo_payments as payment
  where payment.sale_id = p_sale_id
  for update;
  if found then
    if existing_payment.tenant_id <> p_tenant_id
        or existing_payment.branch_id <> p_branch_id
        or existing_payment.actor_user_id <> actor_id
        or (
          existing_payment.request_lines <> normalized_lines
          and existing_payment.request_lines <> legacy_lines
        ) then
      raise exception 'Sale id was already used for a different checkout'
        using errcode = '23505';
    end if;
    return jsonb_build_object(
      'created', false,
      'reference_id', existing_payment.reference_id,
      'sale_id', existing_payment.sale_id,
      'amount', existing_payment.amount::text,
      'currency_code', existing_payment.currency_code,
      'status', existing_payment.status,
      'request_state', existing_payment.request_state
    );
  end if;
  if exists (select 1 from public.sales as sale where sale.id = p_sale_id) then
    raise exception 'Sale id was already used' using errcode = '23505';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('momo-pending:%s:%s', p_tenant_id, p_branch_id), 0
    )
  );
  if (
    select count(*) from public.momo_payments as payment
    where payment.tenant_id = p_tenant_id
      and payment.branch_id = p_branch_id
      and payment.status = 'pending'
  ) >= 20 then
    raise exception 'Resolve pending Mobile Money payments before starting another'
      using errcode = '22023';
  end if;

  for line_input in
    select value from pg_catalog.jsonb_array_elements(normalized_lines)
    order by (value ->> 'product_id')::uuid,
             (value ->> 'selling_unit_id')::uuid
  loop
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    select product.* into product_row
    from public.products as product
    where product.tenant_id = p_tenant_id
      and product.id = product_id_value
      and product.is_active
    for share;
    if not found then
      raise exception 'Every sale item must be an active product in this business'
        using errcode = 'P0002';
    end if;
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = p_tenant_id
      and unit.product_id = product_id_value
      and unit.id = unit_id_value
      and unit.allow_sale
    for share;
    if not found then
      raise exception 'The selected selling unit is unavailable'
        using errcode = 'P0002';
    end if;
    unit_factor_value := unit_row.conversion_factor;
    unit_price_value := unit_row.price;
    base_qty_value := unit_qty_value * unit_factor_value::bigint;
    line_total_value := round(unit_qty_value * unit_price_value, 4);
    if line_total_value > 9999999999.9999 then
      raise exception 'Sale line total exceeds the supported range'
        using errcode = '22023';
    end if;
    subtotal := subtotal + line_total_value;
    if subtotal > 9999999999.9999 then
      raise exception 'Sale total exceeds the supported range'
        using errcode = '22023';
    end if;
    item_snapshots := item_snapshots || jsonb_build_array(
      jsonb_build_object(
        'product_id', product_id_value,
        'selling_unit_id', unit_id_value,
        'quantity', unit_qty_value,
        'quantity_base', base_qty_value,
        'unit_factor', unit_factor_value,
        'unit_name', unit_row.unit_name,
        'unit_price', unit_price_value,
        'unit_cost_base', product_row.average_cost,
        'product_sku', product_row.sku,
        'product_name', product_row.name,
        'line_total', line_total_value
      )
    );
  end loop;
  if subtotal <= 0 or subtotal <> round(subtotal, 2) then
    raise exception 'MTN Ghana MoMo requires a positive total with at most two decimals'
      using errcode = '22023';
  end if;
  payment_amount := subtotal;

  for line_input in
    select value from pg_catalog.jsonb_array_elements(normalized_lines)
    order by (value ->> 'product_id')::uuid
  loop
    product_id_value := (line_input ->> 'product_id')::uuid;
    select coalesce(sum(movement.qty_delta_base), 0)::bigint
      into current_base
    from public.stock_movements as movement
    where movement.tenant_id = p_tenant_id
      and movement.branch_id = p_branch_id
      and movement.product_id = product_id_value;
    select coalesce(sum((snapshot.value ->> 'quantity_base')::bigint), 0)
      into base_qty_value
    from pg_catalog.jsonb_array_elements(item_snapshots) as snapshot(value)
    where (snapshot.value ->> 'product_id')::uuid = product_id_value;
    if current_base < base_qty_value then
      select product.sku into product_sku_value
      from public.products as product
      where product.tenant_id = p_tenant_id and product.id = product_id_value;
      raise exception 'Insufficient stock for product %', product_sku_value
        using errcode = '22023';
    end if;
    select coalesce(max(unit.conversion_factor), 1)
      into max_pack_factor
    from public.product_selling_units as unit
    where unit.tenant_id = p_tenant_id
      and unit.product_id = product_id_value
      and unit.unit_role = 'pack'
      and unit.allow_sale;
    select coalesce(sum((snapshot.value ->> 'quantity')::bigint), 0)
      into single_qty
    from pg_catalog.jsonb_array_elements(item_snapshots) as snapshot(value)
    join public.product_selling_units as unit
      on unit.tenant_id = p_tenant_id
     and unit.product_id = product_id_value
     and unit.id = (snapshot.value ->> 'selling_unit_id')::uuid
     and unit.unit_role = 'single'
    where (snapshot.value ->> 'product_id')::uuid = product_id_value;
    select product.* into product_row
    from public.products as product
    where product.tenant_id = p_tenant_id
      and product.id = product_id_value;
    loose_base := case when max_pack_factor > 1
      then current_base % max_pack_factor else current_base end;
    if not product_row.allow_break_pack_sale and single_qty > loose_base then
      raise exception 'Only % loose % remain; selling this many singles would break a sealed pack',
        loose_base, product_row.base_unit_short
        using errcode = '22023';
    end if;
  end loop;

  insert into public.momo_payments (
    reference_id, sale_id, tenant_id, branch_id, actor_user_id,
    amount, currency_code, request_lines, item_snapshots
  ) values (
    gen_random_uuid(), p_sale_id, p_tenant_id, p_branch_id, actor_id,
    payment_amount, tenant_currency, normalized_lines, item_snapshots
  ) returning reference_id into new_reference_id;

  for line_input in
    select value from pg_catalog.jsonb_array_elements(item_snapshots)
    order by (value ->> 'product_id')::uuid,
             (value ->> 'selling_unit_id')::uuid
  loop
    base_qty_value := (line_input ->> 'quantity_base')::bigint;
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
      unit_sold, unit_factor, unit_qty, reason, reference_id
    ) values (
      p_tenant_id, p_branch_id,
      (line_input ->> 'product_id')::uuid,
      -base_qty_value, -base_qty_value,
      line_input ->> 'unit_name',
      (line_input ->> 'unit_factor')::integer,
      (line_input ->> 'quantity')::bigint,
      'momo_reservation', p_sale_id
    );
  end loop;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, actor_id, 'momo.payment_initiated',
    'momo_payment', p_sale_id,
    jsonb_build_object(
      'amount', payment_amount,
      'currency_code', tenant_currency,
      'line_count', jsonb_array_length(normalized_lines),
      'mixed_units', true
    )
  );
  return jsonb_build_object(
    'created', true,
    'reference_id', new_reference_id,
    'sale_id', p_sale_id,
    'amount', payment_amount::text,
    'currency_code', tenant_currency,
    'status', 'pending',
    'request_state', 'created'
  );
end;
$$;

create or replace function public.settle_momo_payment(
  p_reference_id uuid,
  p_provider_status text,
  p_provider_amount text,
  p_provider_currency text,
  p_provider_external_id text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  payment public.momo_payments%rowtype;
  item_input jsonb;
  product_row public.products%rowtype;
  product_id_value uuid;
  unit_id_value uuid;
  unit_qty_value bigint;
  unit_factor_value integer;
  base_qty_value bigint;
  unit_name_value text;
  unit_price_value numeric(14, 4);
  line_total_value numeric(14, 4);
  line_count integer;
  existing_sale public.sales%rowtype;
  payment_tenant_id uuid;
  payment_sale_id uuid;
  line_record record;
begin
  if p_provider_status not in ('SUCCESSFUL', 'FAILED')
      or p_provider_amount is null
      or p_provider_amount !~ '^[0-9]+([.][0-9]{1,2})?$'
      or p_provider_currency is distinct from 'GHS'
      or p_provider_external_id is null then
    raise exception 'Invalid MTN payment settlement details'
      using errcode = '22023';
  end if;
  select stored_payment.tenant_id, stored_payment.sale_id
    into payment_tenant_id, payment_sale_id
  from public.momo_payments as stored_payment
  where stored_payment.reference_id = p_reference_id;
  if not found then
    raise exception 'Mobile Money payment was not found' using errcode = 'P0002';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('sale:%s:%s', payment_tenant_id, payment_sale_id), 0
    )
  );
  select stored_payment.* into payment
  from public.momo_payments as stored_payment
  where stored_payment.reference_id = p_reference_id
  for update;
  if not found then
    raise exception 'Mobile Money payment was not found' using errcode = 'P0002';
  end if;
  if p_provider_external_id is distinct from payment.sale_id::text
      or p_provider_amount::numeric <> payment.amount then
    raise exception 'MTN payment details do not match the pending sale'
      using errcode = '22023';
  end if;
  if payment.status <> 'pending' then
    return jsonb_build_object('sale_id', payment.sale_id, 'status', payment.status);
  end if;
  for line_record in
    select distinct (value ->> 'product_id')::uuid as id
    from pg_catalog.jsonb_array_elements(payment.request_lines)
    order by id
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format(
          '%s:%s:%s', payment.tenant_id, payment.branch_id, line_record.id
        ), 0
      )
    );
  end loop;

  if p_provider_status = 'FAILED' then
    for item_input in
      select value from pg_catalog.jsonb_array_elements(payment.item_snapshots)
    loop
      product_id_value := (item_input ->> 'product_id')::uuid;
      unit_qty_value := coalesce(
        nullif(item_input ->> 'quantity', '')::bigint,
        nullif(item_input ->> 'quantity_base', '')::bigint
      );
      unit_factor_value := coalesce(
        nullif(item_input ->> 'unit_factor', '')::integer, 1
      );
      base_qty_value := coalesce(
        nullif(item_input ->> 'quantity_base', '')::bigint,
        unit_qty_value * unit_factor_value::bigint
      );
      select product.base_unit_name into unit_name_value
      from public.products as product
      where product.tenant_id = payment.tenant_id
        and product.id = product_id_value;
      insert into public.stock_movements (
        tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
        unit_sold, unit_factor, unit_qty, reason, reference_id
      ) values (
        payment.tenant_id, payment.branch_id, product_id_value,
        base_qty_value, base_qty_value,
        coalesce(item_input ->> 'unit_name', unit_name_value),
        unit_factor_value, unit_qty_value,
        'momo_release', payment.sale_id
      );
    end loop;
    update public.momo_payments
    set status = 'failed', settled_at = now()
    where reference_id = p_reference_id;
    insert into public.audit_events (
      tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
    ) values (
      payment.tenant_id, payment.branch_id, payment.actor_user_id,
      'momo.payment_failed', 'momo_payment', payment.sale_id,
      jsonb_build_object(
        'amount', payment.amount,
        'currency_code', payment.currency_code,
        'mixed_units', true
      )
    );
    return jsonb_build_object('sale_id', payment.sale_id, 'status', 'failed');
  end if;

  select sale.* into existing_sale
  from public.sales as sale
  where sale.id = payment.sale_id;
  if found then
    raise exception 'Sale id was already used' using errcode = '23505';
  end if;
  line_count := jsonb_array_length(payment.request_lines);
  insert into public.sales (
    id, tenant_id, branch_id, created_by, subtotal, total, currency_code,
    request_lines, request_payments
  ) values (
    payment.sale_id, payment.tenant_id, payment.branch_id,
    payment.actor_user_id, payment.amount, payment.amount,
    payment.currency_code, payment.request_lines,
    jsonb_build_array(jsonb_build_object(
      'method', 'mobile_money', 'amount', payment.amount
    ))
  );
  for item_input in
    select value from pg_catalog.jsonb_array_elements(payment.item_snapshots)
    order by (value ->> 'product_id')::uuid,
             coalesce(value ->> 'selling_unit_id', '')
  loop
    product_id_value := (item_input ->> 'product_id')::uuid;
    unit_id_value := nullif(item_input ->> 'selling_unit_id', '')::uuid;
    unit_qty_value := (item_input ->> 'quantity')::bigint;
    unit_factor_value := coalesce(
      nullif(item_input ->> 'unit_factor', '')::integer, 1
    );
    base_qty_value := coalesce(
      nullif(item_input ->> 'quantity_base', '')::bigint,
      unit_qty_value * unit_factor_value::bigint
    );
    unit_name_value := item_input ->> 'unit_name';
    unit_price_value := (item_input ->> 'unit_price')::numeric;
    line_total_value := (item_input ->> 'line_total')::numeric;
    select product.* into product_row
    from public.products as product
    where product.tenant_id = payment.tenant_id
      and product.id = product_id_value;
    insert into public.sale_items (
      tenant_id, sale_id, product_id, product_sku, product_name,
      quantity, unit_price, line_total, selling_unit_id, unit_factor,
      quantity_base, unit_name, unit_cost_base
    ) values (
      payment.tenant_id, payment.sale_id, product_id_value,
      item_input ->> 'product_sku',
      item_input ->> 'product_name',
      unit_qty_value, unit_price_value, line_total_value,
      unit_id_value, unit_factor_value, base_qty_value,
      coalesce(unit_name_value, product_row.base_unit_name),
      coalesce(
        nullif(item_input ->> 'unit_cost_base', '')::numeric,
        product_row.average_cost
      )
    );
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
      unit_sold, unit_factor, unit_qty, reason, reference_id
    ) values (
      payment.tenant_id, payment.branch_id, product_id_value,
      base_qty_value, base_qty_value,
      coalesce(unit_name_value, product_row.base_unit_name),
      unit_factor_value, unit_qty_value,
      'momo_release', payment.sale_id
    );
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
      unit_sold, unit_factor, unit_qty, reason, reference_id
    ) values (
      payment.tenant_id, payment.branch_id, product_id_value,
      -base_qty_value, -base_qty_value,
      coalesce(unit_name_value, product_row.base_unit_name),
      unit_factor_value, unit_qty_value,
      'sale', payment.sale_id
    );
  end loop;
  insert into public.sale_payments (
    tenant_id, sale_id, method, amount, verification_status
  ) values (
    payment.tenant_id, payment.sale_id, 'mobile_money', payment.amount, 'verified'
  );
  update public.momo_payments
  set status = 'successful', settled_at = now()
  where reference_id = p_reference_id;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    payment.tenant_id, payment.branch_id, payment.actor_user_id,
    'sale.completed', 'sale', payment.sale_id,
    jsonb_build_object(
      'total', payment.amount,
      'currency_code', payment.currency_code,
      'line_count', line_count,
      'payment_count', 1,
      'payment_method', 'mobile_money',
      'mixed_units', true
    )
  );
  return jsonb_build_object('sale_id', payment.sale_id, 'status', 'successful');
end;
$$;

create unique index sale_items_tenant_id_idx
  on public.sale_items(tenant_id, id);

create table public.sale_returns (
  id uuid primary key,
  tenant_id uuid not null,
  branch_id uuid not null,
  sale_id uuid not null,
  total_refund numeric(14, 4) not null check (total_refund >= 0),
  refund_status text not null default 'pending'
    check (refund_status in ('pending', 'refunded', 'rejected')),
  request_lines jsonb not null check (jsonb_typeof(request_lines) = 'array'),
  notes text,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  refunded_by uuid references auth.users(id) on delete restrict,
  refunded_at timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, sale_id)
    references public.sales(tenant_id, id) on delete restrict,
  check (
    (refund_status = 'pending' and refunded_by is null and refunded_at is null)
    or (refund_status <> 'pending' and refunded_by is not null and refunded_at is not null)
  )
);

create table public.sale_return_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  return_id uuid not null,
  sale_item_id uuid not null,
  product_id uuid not null,
  return_unit_id uuid not null,
  unit_name text not null,
  unit_factor integer not null check (unit_factor >= 1),
  unit_qty bigint not null check (unit_qty > 0),
  quantity_base bigint not null check (quantity_base > 0),
  refund_total numeric(14, 4) not null check (refund_total >= 0),
  unit_cost_base numeric(14, 4) check (unit_cost_base >= 0),
  unique (tenant_id, id),
  unique (tenant_id, return_id, sale_item_id),
  foreign key (tenant_id, return_id)
    references public.sale_returns(tenant_id, id) on delete restrict,
  foreign key (tenant_id, sale_item_id)
    references public.sale_items(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id, return_unit_id)
    references public.product_selling_units(tenant_id, product_id, id)
    on delete restrict
);

alter table public.sale_returns enable row level security;
alter table public.sale_return_items enable row level security;
revoke all on table public.sale_returns, public.sale_return_items
  from public, anon, authenticated;
grant select on table public.sale_returns, public.sale_return_items
  to authenticated;
create policy sale_returns_select_branch
  on public.sale_returns for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));
create policy sale_return_items_select_branch
  on public.sale_return_items for select to authenticated
  using (exists (
    select 1 from public.sale_returns as sale_return
    where sale_return.tenant_id = sale_return_items.tenant_id
      and sale_return.id = sale_return_items.return_id
      and public.can_access_branch(
        sale_return.tenant_id, sale_return.branch_id
      )
  ));

create function public.set_allow_single_unit_pack_returns(
  p_tenant_id uuid,
  p_allow boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if p_allow is null
      or not public.has_tenant_role(p_tenant_id, array['owner','admin']) then
    raise exception 'Only a business owner or admin can change the pack return policy'
      using errcode = '42501';
  end if;
  insert into public.tenant_mixed_unit_settings (
    tenant_id, allow_single_unit_pack_returns, updated_at, updated_by
  ) values (
    p_tenant_id, p_allow, now(), auth.uid()
  )
  on conflict (tenant_id) do update
  set allow_single_unit_pack_returns = excluded.allow_single_unit_pack_returns,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by;
  insert into public.audit_events (
    tenant_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, auth.uid(), 'returns.pack_policy_changed',
    'tenant', p_tenant_id,
    jsonb_build_object('allow_single_unit_pack_returns', p_allow)
  );
end;
$$;

create function public.create_sale_return(
  p_return_id uuid,
  p_sale_id uuid,
  p_lines jsonb,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  sale_row public.sales%rowtype;
  sale_item_row public.sale_items%rowtype;
  unit_row public.product_selling_units%rowtype;
  line_input jsonb;
  existing_return public.sale_returns%rowtype;
  sale_item_id_value uuid;
  unit_id_value uuid;
  unit_qty_value bigint;
  base_qty_value bigint;
  previously_returned bigint;
  remaining_base bigint;
  line_refund numeric(14, 4);
  refund_total numeric(14, 4) := 0;
  seen_items uuid[] := array[]::uuid[];
begin
  if actor_id is null then
    raise exception 'Authentication is required to record a return'
      using errcode = '28000';
  end if;
  if p_return_id is null or p_sale_id is null
      or p_lines is null
      or pg_catalog.jsonb_typeof(p_lines) is distinct from 'array'
      or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Return id, sale, and at least one return line are required'
      using errcode = '22023';
  end if;
  select sale.* into sale_row
  from public.sales as sale
  where sale.id = p_sale_id;
  if not found then
    raise exception 'Completed sale was not found' using errcode = 'P0002';
  end if;
  if not public.can_access_branch(sale_row.tenant_id, sale_row.branch_id)
      or not public.has_tenant_role(
        sale_row.tenant_id,
        array['owner','admin','manager','cashier','accountant']
      ) then
    raise exception 'Sales return access is required' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('sale:%s:%s', sale_row.tenant_id, p_sale_id), 0
    )
  );
  select sale_return.* into existing_return
  from public.sale_returns as sale_return
  where sale_return.id = p_return_id
  for update;
  if found then
    if existing_return.tenant_id = sale_row.tenant_id
        and existing_return.sale_id = p_sale_id
        and existing_return.created_by = actor_id
        and existing_return.request_lines = p_lines then
      return jsonb_build_object(
        'return_id', p_return_id,
        'refund_status', existing_return.refund_status,
        'total_refund', existing_return.total_refund
      );
    end if;
    raise exception 'Return id was already used for another request'
      using errcode = '23505';
  end if;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) is distinct from 'object'
        or line_input ->> 'sale_item_id' is null
        or (line_input ->> 'sale_item_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'return_unit_id' is null
        or (line_input ->> 'return_unit_id') !~*
          '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or line_input ->> 'quantity' is null
        or (line_input ->> 'quantity') !~ '^[1-9][0-9]*$' then
      raise exception 'Return lines require a sale item, return unit, and whole quantity'
        using errcode = '22023';
    end if;
    sale_item_id_value := (line_input ->> 'sale_item_id')::uuid;
    unit_id_value := (line_input ->> 'return_unit_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    if sale_item_id_value = any(seen_items) then
      raise exception 'A sale item may appear only once in a return'
        using errcode = '22023';
    end if;
    seen_items := pg_catalog.array_append(seen_items, sale_item_id_value);
    select item.* into sale_item_row
    from public.sale_items as item
    where item.tenant_id = sale_row.tenant_id
      and item.sale_id = p_sale_id
      and item.id = sale_item_id_value;
    if not found then
      raise exception 'Return item does not belong to the original sale'
        using errcode = '22023';
    end if;
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = sale_row.tenant_id
      and unit.product_id = sale_item_row.product_id
      and unit.id = unit_id_value;
    if not found then
      raise exception 'Return unit does not belong to the original product'
        using errcode = '22023';
    end if;
    if unit_row.id is distinct from sale_item_row.selling_unit_id then
      if sale_item_row.unit_factor <= 1 or unit_row.unit_role <> 'single' then
        raise exception 'A return must use the original sale unit'
          using errcode = '22023';
      end if;
      if not coalesce((
        select settings.allow_single_unit_pack_returns
        from public.tenant_mixed_unit_settings as settings
        where settings.tenant_id = sale_row.tenant_id
      ), false) then
        raise exception 'This business accepts sealed-pack returns only'
          using errcode = '22023';
      end if;
    end if;
    base_qty_value := unit_qty_value * unit_row.conversion_factor::bigint;
    select coalesce(sum(return_item.quantity_base), 0)::bigint
      into previously_returned
    from public.sale_return_items as return_item
    join public.sale_returns as prior_return
      on prior_return.tenant_id = return_item.tenant_id
     and prior_return.id = return_item.return_id
    where return_item.tenant_id = sale_row.tenant_id
      and return_item.sale_item_id = sale_item_id_value;
    remaining_base := sale_item_row.quantity_base - previously_returned;
    if base_qty_value > remaining_base then
      raise exception 'Return quantity exceeds the unreturned sold quantity'
        using errcode = '22023';
    end if;
    line_refund := round(
      base_qty_value * sale_item_row.unit_price / sale_item_row.unit_factor,
      4
    );
    refund_total := refund_total + line_refund;
  end loop;
  if refund_total > 9999999999.9999 then
    raise exception 'Return refund exceeds the supported amount'
      using errcode = '22023';
  end if;

  insert into public.sale_returns (
    id, tenant_id, branch_id, sale_id, total_refund, request_lines,
    notes, created_by
  ) values (
    p_return_id, sale_row.tenant_id, sale_row.branch_id, p_sale_id,
    refund_total, p_lines, nullif(btrim(p_notes), ''), actor_id
  );
  for line_input in select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    sale_item_id_value := (line_input ->> 'sale_item_id')::uuid;
    unit_id_value := (line_input ->> 'return_unit_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    select item.* into sale_item_row
    from public.sale_items as item
    where item.tenant_id = sale_row.tenant_id and item.id = sale_item_id_value;
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = sale_row.tenant_id
      and unit.product_id = sale_item_row.product_id
      and unit.id = unit_id_value;
    base_qty_value := unit_qty_value * unit_row.conversion_factor::bigint;
    line_refund := round(
      base_qty_value * sale_item_row.unit_price / sale_item_row.unit_factor,
      4
    );
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format('%s:%s:%s', sale_row.tenant_id,
          sale_row.branch_id, sale_item_row.product_id), 0
      )
    );
    insert into public.sale_return_items (
      tenant_id, return_id, sale_item_id, product_id, return_unit_id,
      unit_name, unit_factor, unit_qty, quantity_base, refund_total,
      unit_cost_base
    ) values (
      sale_row.tenant_id, p_return_id, sale_item_id_value,
      sale_item_row.product_id, unit_id_value, unit_row.unit_name,
      unit_row.conversion_factor, unit_qty_value, base_qty_value,
      line_refund, sale_item_row.unit_cost_base
    );
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
      unit_sold, unit_factor, unit_qty, reason, reference_id
    ) values (
      sale_row.tenant_id, sale_row.branch_id, sale_item_row.product_id,
      base_qty_value, base_qty_value, unit_row.unit_name,
      unit_row.conversion_factor, unit_qty_value,
      'return', p_return_id
    );
  end loop;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    sale_row.tenant_id, sale_row.branch_id, actor_id, 'sale.return_recorded',
    'sale_return', p_return_id,
    jsonb_build_object(
      'sale_id', p_sale_id,
      'total_refund', refund_total,
      'refund_status', 'pending',
      'manual_refund', true,
      'line_count', jsonb_array_length(p_lines)
    )
  );
  return jsonb_build_object(
    'return_id', p_return_id,
    'refund_status', 'pending',
    'total_refund', refund_total
  );
end;
$$;

create function public.set_sale_return_refund_status(
  p_return_id uuid,
  p_status text,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  return_row public.sale_returns%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if p_status is null or p_status not in ('refunded', 'rejected') then
    raise exception 'Choose refunded or rejected status' using errcode = '22023';
  end if;
  select sale_return.* into return_row
  from public.sale_returns as sale_return
  where sale_return.id = p_return_id
  for update;
  if not found then
    raise exception 'Sale return was not found' using errcode = 'P0002';
  end if;
  if not public.can_access_branch(return_row.tenant_id, return_row.branch_id)
      or not public.has_tenant_role(
        return_row.tenant_id, array['owner','admin','manager','accountant']
      ) then
    raise exception 'Only an authorized manager can update manual refund status'
      using errcode = '42501';
  end if;
  if return_row.refund_status <> 'pending' then
    if return_row.refund_status = p_status then return p_return_id; end if;
    raise exception 'A resolved manual refund cannot be changed'
      using errcode = '22023';
  end if;
  update public.sale_returns
  set refund_status = p_status,
      notes = coalesce(nullif(btrim(p_notes), ''), notes),
      refunded_by = auth.uid(),
      refunded_at = now()
  where id = p_return_id;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    return_row.tenant_id, return_row.branch_id, auth.uid(),
    'sale.return_refund_status_changed', 'sale_return', p_return_id,
    jsonb_build_object(
      'refund_status', p_status,
      'manual_refund', true,
      'notes', nullif(btrim(p_notes), '')
    )
  );
  return p_return_id;
end;
$$;

revoke all on function public.set_allow_single_unit_pack_returns(uuid, boolean)
  from public, anon;
revoke all on function public.create_sale_return(uuid, uuid, jsonb, text)
  from public, anon;
revoke all on function public.set_sale_return_refund_status(uuid, text, text)
  from public, anon;
grant execute on function public.set_allow_single_unit_pack_returns(uuid, boolean)
  to authenticated;
grant execute on function public.create_sale_return(uuid, uuid, jsonb, text)
  to authenticated;
grant execute on function public.set_sale_return_refund_status(uuid, text, text)
  to authenticated;

create function public.get_mixed_unit_stock_report(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_start_date date,
  p_end_date date
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  report_rows jsonb;
begin
  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required to view mixed-unit reports'
      using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null
      or p_end_date < p_start_date
      or p_end_date - p_start_date > 366 then
    raise exception 'Report dates must be valid and within a 367-day range'
      using errcode = '22023';
  end if;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'sku', product.sku,
        'name', product.name,
        'base_unit_name', product.base_unit_name,
        'base_unit_short', product.base_unit_short,
        'reorder_level_base', product.reorder_level_base,
        'stock_on_hand_base', stock.quantity_base,
        'below_reorder', stock.quantity_base <= product.reorder_level_base,
        'pack_name', pack.unit_name,
        'pack_factor', pack.conversion_factor,
        'pack_count', case when pack.conversion_factor > 1
          then stock.quantity_base / pack.conversion_factor else 0 end,
        'single_count', case when pack.conversion_factor > 1
          then stock.quantity_base % pack.conversion_factor
          else stock.quantity_base end,
        'stock_value', stock.quantity_base * product.average_cost,
        'average_cost_base', product.average_cost,
        'unit_sales', coalesce(sales.unit_sales, '[]'::jsonb),
        'base_units_sold', coalesce(sales.base_units_sold, 0),
        'revenue', coalesce(sales.revenue, 0),
        'cogs', case when sales.revenue is null then 0 else sales.cogs end,
        'gross_profit', case
          when sales.revenue is null then 0 else sales.gross_profit end,
        'cost_complete', coalesce(sales.cost_complete, true)
      )
      order by coalesce(sales.revenue, 0) desc, product.name
    ),
    '[]'::jsonb
  )
  into report_rows
  from public.products as product
  cross join lateral (
    select coalesce(sum(movement.qty_delta_base), 0)::bigint as quantity_base
    from public.stock_movements as movement
    where movement.tenant_id = product.tenant_id
      and movement.branch_id = p_branch_id
      and movement.product_id = product.id
  ) as stock
  left join lateral (
    select unit.unit_name, unit.conversion_factor
    from public.product_selling_units as unit
    where unit.tenant_id = product.tenant_id
      and unit.product_id = product.id
      and unit.unit_role = 'pack'
      and unit.allow_sale
    order by unit.conversion_factor desc, unit.position
    limit 1
  ) as pack on true
  left join lateral (
    select
      jsonb_agg(
        jsonb_build_object(
          'unit_name', activity.unit_name,
          'unit_count', activity.unit_count,
          'base_units', activity.base_units
        )
        order by activity.unit_name
      ) as unit_sales,
      sum(activity.base_units)::bigint as base_units_sold,
      sum(activity.revenue)::numeric(14, 4) as revenue,
      case when bool_and(activity.cost_complete)
        then sum(activity.cogs)::numeric(14, 4) else null end as cogs,
      case when bool_and(activity.cost_complete)
        then (sum(activity.revenue) - sum(activity.cogs))::numeric(14, 4)
        else null end as gross_profit,
      bool_and(activity.cost_complete) as cost_complete
    from (
      select
        item.unit_name,
        sum(item.quantity)::bigint as unit_count,
        sum(item.quantity_base)::bigint as base_units,
        sum(item.line_total)::numeric(14, 4) as revenue,
        coalesce(bool_and(item.unit_cost_base is not null), false) as cost_complete,
        coalesce(sum(item.quantity_base * item.unit_cost_base), 0)::numeric(14, 4) as cogs
      from public.sale_items as item
      join public.sales as sale
        on sale.tenant_id = item.tenant_id
       and sale.id = item.sale_id
      where item.tenant_id = product.tenant_id
        and item.product_id = product.id
        and sale.branch_id = p_branch_id
        and sale.created_at >= p_start_date::timestamptz
        and sale.created_at < (p_end_date + 1)::timestamptz
      group by item.unit_name
    ) as activity
  ) as sales on true
  where product.tenant_id = p_tenant_id
    and product.is_active;

  return jsonb_build_object(
    'metric', 'mixed unit inventory, sales, valuation and margin',
    'definition',
      'Stock and sold quantities are in base units; stock value uses current average cost per base unit. Gross profit is omitted where historical line cost is unavailable.',
    'rows', report_rows
  );
end;
$$;

revoke all on function public.get_mixed_unit_stock_report(
  uuid, uuid, date, date
) from public, anon;
grant execute on function public.get_mixed_unit_stock_report(
  uuid, uuid, date, date
) to authenticated;
