create or replace function public.receive_purchase(
  p_purchase_id uuid,
  p_receipt_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  purchase public.purchase_orders%rowtype;
  line_input jsonb;
  item public.purchase_order_items%rowtype;
  v_product_id uuid;
  received_now numeric;
  remaining numeric;
  all_received boolean := true;
  seen_products uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select purchase_row.* into purchase
  from public.purchase_orders as purchase_row
  where purchase_row.id = p_purchase_id;
  if not found then
    raise exception 'Purchase order was not found' using errcode = 'P0002';
  end if;
  if not public.can_access_branch(purchase.tenant_id, purchase.branch_id)
      or not public.has_tenant_role(
        purchase.tenant_id,
        array['owner','admin','manager','stock_clerk','accountant']
      ) then
    raise exception 'Purchase receipt access is required' using errcode = '42501';
  end if;
  if purchase.status not in ('ordered','partial') then
    raise exception 'This purchase order cannot be received' using errcode = '22023';
  end if;
  if p_receipt_lines is null
      or pg_catalog.jsonb_typeof(p_receipt_lines) <> 'array'
      or jsonb_array_length(p_receipt_lines) between 1 and 100 is false then
    raise exception 'Receipt lines must contain between 1 and 100 items'
      using errcode = '22023';
  end if;

  for line_input in
    select value from pg_catalog.jsonb_array_elements(p_receipt_lines)
  loop
    v_product_id := (line_input ->> 'product_id')::uuid;
    received_now := (line_input ->> 'quantity')::numeric;
    if v_product_id = any(seen_products) then
      raise exception 'A product may appear only once in a purchase receipt'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, v_product_id);

    select item_row.* into item
    from public.purchase_order_items as item_row
    where item_row.tenant_id = purchase.tenant_id
      and item_row.purchase_id = p_purchase_id
      and item_row.product_id = v_product_id;
    if not found or received_now <= 0 then
      raise exception 'Receipt product and quantity are invalid'
        using errcode = '22023';
    end if;
    remaining := item.ordered_quantity - item.received_quantity;
    if received_now > remaining then
      raise exception 'Received quantity exceeds the remaining purchase quantity'
        using errcode = '22023';
    end if;

    update public.purchase_order_items as receipt_item
    set received_quantity = receipt_item.received_quantity + received_now
    where receipt_item.tenant_id = purchase.tenant_id
      and receipt_item.purchase_id = p_purchase_id
      and receipt_item.product_id = v_product_id;

    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, reason, reference_id
    ) values (
      purchase.tenant_id, purchase.branch_id, v_product_id,
      received_now, 'purchase_receipt', p_purchase_id
    );
  end loop;

  select bool_and(receipt_item.received_quantity >= receipt_item.ordered_quantity)
    into all_received
  from public.purchase_order_items as receipt_item
  where receipt_item.tenant_id = purchase.tenant_id
    and receipt_item.purchase_id = p_purchase_id;

  update public.purchase_orders
  set status =
        case
          when all_received then 'received'::public.purchase_status
          else 'partial'::public.purchase_status
        end,
      received_at =
        case
          when all_received then now()
          else received_at
        end
  where tenant_id = purchase.tenant_id
    and id = p_purchase_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    purchase.tenant_id, purchase.branch_id, auth.uid(),
    'purchase.received', 'purchase', p_purchase_id,
    pg_catalog.jsonb_build_object(
      'status',
      case when all_received then 'received' else 'partial' end
    )
  );
  return p_purchase_id;
end;
$$;

create or replace function public.receive_branch_transfer(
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
  line_input jsonb;
  item_row public.branch_transfer_items%rowtype;
  omitted_row public.branch_transfer_items%rowtype;
  v_product_id uuid;
  received_now numeric;
  v_discrepancy jsonb := '{}'::jsonb;
  item_discrepancy numeric;
  seen_products uuid[] := array[]::uuid[];
  any_discrepancy boolean := false;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select transfer_value.* into transfer_row
  from public.branch_transfers as transfer_value
  where transfer_value.id = p_transfer_id;
  if not found then
    raise exception 'Branch transfer was not found' using errcode = 'P0002';
  end if;
  if transfer_row.status <> 'in_transit' then
    raise exception 'This transfer cannot be received' using errcode = '22023';
  end if;
  if not public.can_access_branch(
        transfer_row.tenant_id,
        transfer_row.to_branch_id
      )
      or not public.has_tenant_role(
        transfer_row.tenant_id,
        array['owner','admin','manager','stock_clerk']
      ) then
    raise exception 'Receiving branch access is required'
      using errcode = '42501';
  end if;
  if p_receipt_lines is null
      or pg_catalog.jsonb_typeof(p_receipt_lines) <> 'array'
      or jsonb_array_length(p_receipt_lines) between 1 and 100 is false then
    raise exception 'Receipt lines must contain between 1 and 100 items'
      using errcode = '22023';
  end if;

  for line_input in
    select value from pg_catalog.jsonb_array_elements(p_receipt_lines)
  loop
    v_product_id := (line_input ->> 'product_id')::uuid;
    received_now := (line_input ->> 'quantity')::numeric;
    if v_product_id = any(seen_products) or received_now < 0 then
      raise exception 'Transfer receipt quantities or duplicate products are invalid'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, v_product_id);

    select item_value.* into item_row
    from public.branch_transfer_items as item_value
    where item_value.tenant_id = transfer_row.tenant_id
      and item_value.transfer_id = p_transfer_id
      and item_value.product_id = v_product_id;
    if not found then
      raise exception 'Receipt product was not dispatched in this transfer'
        using errcode = '22023';
    end if;
    if received_now > item_row.dispatched_quantity then
      raise exception 'Received quantity cannot exceed dispatched quantity'
        using errcode = '22023';
    end if;

    update public.branch_transfer_items as receipt_item
    set received_quantity = received_now
    where receipt_item.tenant_id = transfer_row.tenant_id
      and receipt_item.transfer_id = p_transfer_id
      and receipt_item.product_id = v_product_id;

    if received_now > 0 then
      insert into public.stock_movements (
        tenant_id, branch_id, product_id, quantity_delta,
        reason, reference_id
      ) values (
        transfer_row.tenant_id,
        transfer_row.to_branch_id,
        v_product_id,
        received_now,
        'transfer_in',
        p_transfer_id
      );
    end if;

    item_discrepancy := received_now - item_row.dispatched_quantity;
    if item_discrepancy <> 0 then
      any_discrepancy := true;
      v_discrepancy := v_discrepancy || pg_catalog.jsonb_build_object(
        v_product_id::text,
        pg_catalog.jsonb_build_object(
          'dispatched', item_row.dispatched_quantity,
          'received', received_now,
          'difference', item_discrepancy
        )
      );
    end if;
  end loop;

  for omitted_row in
    select item_value.*
    from public.branch_transfer_items as item_value
    where item_value.tenant_id = transfer_row.tenant_id
      and item_value.transfer_id = p_transfer_id
      and item_value.product_id <> all(seen_products)
  loop
    update public.branch_transfer_items as receipt_item
    set received_quantity = 0
    where receipt_item.tenant_id = transfer_row.tenant_id
      and receipt_item.transfer_id = p_transfer_id
      and receipt_item.product_id = omitted_row.product_id;
    any_discrepancy := true;
    v_discrepancy := v_discrepancy || pg_catalog.jsonb_build_object(
      omitted_row.product_id::text,
      pg_catalog.jsonb_build_object(
        'dispatched', omitted_row.dispatched_quantity,
        'received', 0,
        'difference', -omitted_row.dispatched_quantity
      )
    );
  end loop;

  update public.branch_transfers as transfer_value
  set status =
        case
          when any_discrepancy then 'discrepancy'::public.transfer_status
          else 'completed'::public.transfer_status
        end,
      discrepancy = v_discrepancy,
      received_at = now()
  where transfer_value.tenant_id = transfer_row.tenant_id
    and transfer_value.id = p_transfer_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    transfer_row.tenant_id,
    transfer_row.to_branch_id,
    auth.uid(),
    'transfer.received',
    'transfer',
    p_transfer_id,
    pg_catalog.jsonb_build_object(
      'status',
      case
        when any_discrepancy then 'discrepancy'
        else 'completed'
      end,
      'discrepancy',
      v_discrepancy
    )
  );
  return p_transfer_id;
end;
$$;

create or replace function public.close_cash_session(
  p_session_id uuid,
  p_counted_cash numeric,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  session_row public.cash_sessions%rowtype;
  cash_sales numeric(14, 4);
  expected numeric(14, 4);
  v_difference numeric(14, 4);
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select session_value.* into session_row
  from public.cash_sessions as session_value
  where session_value.id = p_session_id;
  if not found then
    raise exception 'Cash session was not found' using errcode = 'P0002';
  end if;
  if session_row.status <> 'open' then
    raise exception 'Cash session is already closed' using errcode = '22023';
  end if;
  if not public.can_access_branch(session_row.tenant_id, session_row.branch_id)
      or not public.has_tenant_role(
        session_row.tenant_id,
        array['owner','admin','manager','cashier','accountant']
      ) then
    raise exception 'Cash session access is required' using errcode = '42501';
  end if;
  if p_counted_cash is null
      or p_counted_cash < 0
      or p_counted_cash > 9999999999.9999
      or p_counted_cash <> round(p_counted_cash, 4) then
    raise exception 'Counted cash is invalid' using errcode = '22023';
  end if;

  select coalesce(sum(payment.amount), 0)
    into cash_sales
  from public.sale_payments as payment
  join public.sales as sale
    on sale.tenant_id = payment.tenant_id
   and sale.id = payment.sale_id
  where payment.tenant_id = session_row.tenant_id
    and sale.branch_id = session_row.branch_id
    and payment.method = 'cash'
    and payment.cash_session_id = p_session_id;

  expected := session_row.opening_float + cash_sales;
  v_difference := p_counted_cash - expected;

  update public.cash_sessions as session_value
  set status = 'closed',
      counted_cash = p_counted_cash,
      expected_cash = expected,
      difference = v_difference,
      notes = nullif(btrim(p_notes), ''),
      closed_by = auth.uid(),
      closed_at = now()
  where session_value.tenant_id = session_row.tenant_id
    and session_value.id = p_session_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    session_row.tenant_id,
    session_row.branch_id,
    auth.uid(),
    'cash_session.closed',
    'cash_session',
    p_session_id,
    pg_catalog.jsonb_build_object(
      'opening_float', session_row.opening_float,
      'cash_sales', cash_sales,
      'expected_cash', expected,
      'counted_cash', p_counted_cash,
      'difference', v_difference
    )
  );
  return p_session_id;
end;
$$;

create or replace function public.create_branch_transfer(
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
  v_product_id uuid;
  quantity numeric;
  current_quantity numeric;
  seen_products uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_from_branch_id)
      or not public.can_access_branch(p_tenant_id, p_to_branch_id)
      or not public.has_tenant_role(
        p_tenant_id,
        array['owner','admin','manager','stock_clerk']
      ) then
    raise exception 'Branch transfer access is required' using errcode = '42501';
  end if;
  if p_from_branch_id = p_to_branch_id then
    raise exception 'A transfer must use two different branches'
      using errcode = '22023';
  end if;
  if p_lines is null
      or pg_catalog.jsonb_typeof(p_lines) <> 'array'
      or jsonb_array_length(p_lines) between 1 and 100 is false then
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

  for line_input in
    select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    v_product_id := (line_input ->> 'product_id')::uuid;
    quantity := (line_input ->> 'quantity')::numeric;
    if v_product_id = any(seen_products)
        or quantity <= 0
        or quantity > 99999999999.999 then
      raise exception 'Transfer quantities or duplicate products are invalid'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, v_product_id);

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format(
          '%s:%s:%s',
          p_tenant_id,
          p_from_branch_id,
          v_product_id
        ),
        0
      )
    );
    select coalesce(sum(movement.quantity_delta), 0)
      into current_quantity
    from public.stock_movements as movement
    where movement.tenant_id = p_tenant_id
      and movement.branch_id = p_from_branch_id
      and movement.product_id = v_product_id;
    if current_quantity < quantity then
      raise exception 'Insufficient stock for branch transfer'
        using errcode = '22023';
    end if;

    insert into public.branch_transfer_items (
      tenant_id, transfer_id, product_id, dispatched_quantity
    ) values (
      p_tenant_id, transfer_id, v_product_id, quantity
    );
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta,
      reason, reference_id
    ) values (
      p_tenant_id, p_from_branch_id, v_product_id,
      -quantity, 'transfer_out', transfer_id
    );
  end loop;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_from_branch_id, auth.uid(),
    'transfer.dispatched', 'transfer', transfer_id,
    pg_catalog.jsonb_build_object(
      'to_branch_id', p_to_branch_id,
      'line_count', jsonb_array_length(p_lines)
    )
  );
  return transfer_id;
end;
$$;
