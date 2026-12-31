alter table public.products
  add column unit_price numeric(14, 4) not null default 0
    check (unit_price >= 0);

revoke insert, update on public.products from authenticated;
grant insert (tenant_id, sku, name, description, is_active)
  on public.products to authenticated;
grant update (sku, name, description, is_active)
  on public.products to authenticated;

create function public.create_catalog_product(
  p_tenant_id uuid,
  p_sku text,
  p_name text,
  p_unit_price numeric,
  p_description text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  clean_sku text := upper(btrim(p_sku));
  clean_name text := btrim(p_name);
  clean_description text := nullif(btrim(p_description), '');
  created_product_id uuid;
begin
  if actor_id is null then
    raise exception 'Authentication is required to create a product'
      using errcode = '28000';
  end if;

  if not public.has_tenant_role(
    p_tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
  ) then
    raise exception 'Catalog access is required to create a product'
      using errcode = '42501';
  end if;

  if clean_sku is null or length(clean_sku) not between 1 and 80 then
    raise exception 'SKU must be between 1 and 80 characters'
      using errcode = '22023';
  end if;

  if clean_name is null or length(clean_name) not between 1 and 200 then
    raise exception 'Product name must be between 1 and 200 characters'
      using errcode = '22023';
  end if;

  if p_unit_price is null
      or p_unit_price < 0
      or p_unit_price > 9999999999.9999
      or p_unit_price <> round(p_unit_price, 4) then
    raise exception 'Unit price must be non-negative with at most four decimals'
      using errcode = '22023';
  end if;

  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'manager'])
      and p_unit_price <> 0 then
    raise exception 'Only an owner, admin, or manager can set product prices'
      using errcode = '42501';
  end if;

  insert into public.products (
    tenant_id, sku, name, description, unit_price
  )
  values (
    p_tenant_id, clean_sku, clean_name, clean_description, p_unit_price
  )
  returning id into created_product_id;

  return created_product_id;
end;
$$;

create function public.set_product_price(
  p_tenant_id uuid,
  p_product_id uuid,
  p_unit_price numeric
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  previous_price numeric(14, 4);
begin
  if auth.uid() is null then
    raise exception 'Authentication is required to update a product price'
      using errcode = '28000';
  end if;

  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin', 'manager'])
  then
    raise exception 'Owner, admin, or manager role is required to set prices'
      using errcode = '42501';
  end if;

  if p_unit_price is null
      or p_unit_price < 0
      or p_unit_price > 9999999999.9999
      or p_unit_price <> round(p_unit_price, 4) then
    raise exception 'Unit price must be non-negative with at most four decimals'
      using errcode = '22023';
  end if;

  select product.unit_price
    into previous_price
  from public.products as product
  where product.tenant_id = p_tenant_id
    and product.id = p_product_id
  for update;

  if not found then
    raise exception 'Product was not found'
      using errcode = 'P0002';
  end if;

  if previous_price = p_unit_price then
    return;
  end if;

  update public.products
  set unit_price = p_unit_price
  where tenant_id = p_tenant_id
    and id = p_product_id;

  insert into public.audit_events (
    tenant_id, actor_user_id, action, entity_type, entity_id, details
  )
  values (
    p_tenant_id,
    auth.uid(),
    'product.price_changed',
    'product',
    p_product_id,
    pg_catalog.jsonb_build_object(
      'previous_price', previous_price,
      'unit_price', p_unit_price
    )
  );
end;
$$;

create function public.adjust_stock(
  p_event_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_quantity_delta numeric,
  p_reason text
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
        and previous_movement.reason = clean_reason then
      return p_event_id;
    end if;

    raise exception 'Event id was already used for a different stock adjustment'
      using errcode = '23505';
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
    event_id, tenant_id, branch_id, product_id, quantity_delta, reason
  )
  values (
    p_event_id, p_tenant_id, p_branch_id, p_product_id,
    p_quantity_delta, clean_reason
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
      'reason', clean_reason
    )
  );

  return p_event_id;
end;
$$;

create function public.get_branch_inventory(
  p_tenant_id uuid,
  p_branch_id uuid
)
returns table (
  product_id uuid,
  sku text,
  name text,
  unit_price numeric(14, 4),
  quantity_on_hand numeric(14, 3)
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required to view inventory'
      using errcode = '42501';
  end if;

  return query
  select
    product.id,
    product.sku,
    product.name,
    product.unit_price,
    coalesce(sum(movement.quantity_delta), 0)::numeric(14, 3)
  from public.products as product
  left join public.stock_movements as movement
    on movement.tenant_id = product.tenant_id
    and movement.product_id = product.id
    and movement.branch_id = p_branch_id
  where product.tenant_id = p_tenant_id
    and product.is_active
  group by product.id
  order by product.name, product.sku;
end;
$$;

revoke all on function public.create_catalog_product(uuid, text, text, numeric, text)
  from public, anon;
revoke all on function public.set_product_price(uuid, uuid, numeric)
  from public, anon;
revoke all on function public.adjust_stock(uuid, uuid, uuid, uuid, numeric, text)
  from public, anon;
revoke all on function public.get_branch_inventory(uuid, uuid)
  from public, anon;

grant execute on function public.create_catalog_product(
  uuid, text, text, numeric, text
) to authenticated;
grant execute on function public.set_product_price(uuid, uuid, numeric)
  to authenticated;
grant execute on function public.adjust_stock(
  uuid, uuid, uuid, uuid, numeric, text
) to authenticated;
grant execute on function public.get_branch_inventory(uuid, uuid)
  to authenticated;
