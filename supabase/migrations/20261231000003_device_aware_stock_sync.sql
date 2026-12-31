alter table public.devices
  add column last_device_sequence bigint not null default 0
  check (last_device_sequence >= 0);

drop function public.adjust_stock(
  uuid, uuid, uuid, uuid, numeric, text
);

create function public.adjust_stock(
  p_event_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_quantity_delta numeric,
  p_reason text,
  p_device_id uuid default null,
  p_device_sequence bigint default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  clean_reason text := btrim(p_reason);
  previous_movement public.stock_movements%rowtype;
  product_is_active boolean;
  current_quantity numeric(14, 3);
  device_last_sequence bigint;
begin
  if actor_id is null then
    raise exception 'Authentication is required to adjust stock'
      using errcode = '28000';
  end if;

  if p_event_id is null then
    raise exception 'An event id is required for a stock adjustment'
      using errcode = '22023';
  end if;

  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required to adjust stock'
      using errcode = '42501';
  end if;

  if not public.has_tenant_role(
    p_tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
  ) then
    raise exception 'Stock management access is required'
      using errcode = '42501';
  end if;

  if p_quantity_delta is null
      or p_quantity_delta = 0
      or p_quantity_delta <> trunc(p_quantity_delta, 3)
      or abs(p_quantity_delta) > 99999999999.999 then
    raise exception 'Stock adjustment must be non-zero with at most three decimals'
      using errcode = '22023';
  end if;

  if clean_reason is null
      or clean_reason not in (
        'opening_balance', 'receipt', 'correction', 'damage', 'return'
      ) then
    raise exception 'Choose a supported stock adjustment reason'
      using errcode = '22023';
  end if;

  if (p_device_id is null) <> (p_device_sequence is null) then
    raise exception 'Device id and sequence must be provided together'
      using errcode = '22023';
  end if;

  if p_device_sequence is not null and p_device_sequence <= 0 then
    raise exception 'Device sequence must be positive'
      using errcode = '22023';
  end if;

  if p_device_id is not null then
    select device.last_device_sequence
      into device_last_sequence
    from public.devices as device
    where device.id = p_device_id
      and device.tenant_id = p_tenant_id
      and device.branch_id = p_branch_id
      and device.user_id = actor_id
      and device.status = 'active'
    for update;

    if not found then
      raise exception 'An active device registered to this user and branch is required'
        using errcode = '42501';
    end if;
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format(
        '%s:%s:%s', p_tenant_id, p_branch_id, p_product_id
      ),
      0
    )
  );

  select movement.*
    into previous_movement
  from public.stock_movements as movement
  where movement.event_id = p_event_id;

  if found then
    if previous_movement.tenant_id = p_tenant_id
        and previous_movement.branch_id = p_branch_id
        and previous_movement.product_id = p_product_id
        and previous_movement.quantity_delta = p_quantity_delta
        and previous_movement.reason = clean_reason
        and previous_movement.device_id is not distinct from p_device_id
        and previous_movement.device_sequence is not distinct from p_device_sequence then
      return p_event_id;
    end if;

    raise exception 'Event id was already used for a different stock adjustment'
      using errcode = '23505';
  end if;

  if p_device_id is not null
      and p_device_sequence <> device_last_sequence + 1 then
    raise exception 'Device event sequence is out of order; expected %',
      device_last_sequence + 1
      using errcode = '22023';
  end if;

  select product.is_active
    into product_is_active
  from public.products as product
  where product.tenant_id = p_tenant_id
    and product.id = p_product_id
  for share;

  if not found or not product_is_active then
    raise exception 'An active product in this business is required'
      using errcode = 'P0002';
  end if;

  select coalesce(sum(movement.quantity_delta), 0)
    into current_quantity
  from public.stock_movements as movement
  where movement.tenant_id = p_tenant_id
    and movement.branch_id = p_branch_id
    and movement.product_id = p_product_id;

  if current_quantity + p_quantity_delta < 0 then
    raise exception 'Stock adjustment cannot reduce inventory below zero'
      using errcode = '22023';
  end if;

  insert into public.stock_movements (
    event_id,
    tenant_id,
    branch_id,
    device_id,
    product_id,
    quantity_delta,
    reason,
    device_sequence
  )
  values (
    p_event_id,
    p_tenant_id,
    p_branch_id,
    p_device_id,
    p_product_id,
    p_quantity_delta,
    clean_reason,
    p_device_sequence
  );

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  )
  values (
    p_tenant_id,
    p_branch_id,
    actor_id,
    'stock.adjusted',
    'stock_movement',
    p_event_id,
    pg_catalog.jsonb_build_object(
      'product_id', p_product_id,
      'quantity_delta', p_quantity_delta,
      'reason', clean_reason,
      'device_id', p_device_id,
      'device_sequence', p_device_sequence
    )
  );

  if p_device_id is not null then
    update public.devices
    set last_device_sequence = p_device_sequence,
        last_seen_at = pg_catalog.now()
    where id = p_device_id;
  end if;

  return p_event_id;
end;
$$;

revoke all on function public.adjust_stock(
  uuid, uuid, uuid, uuid, numeric, text, uuid, bigint
) from public, anon;
grant execute on function public.adjust_stock(
  uuid, uuid, uuid, uuid, numeric, text, uuid, bigint
) to authenticated;
