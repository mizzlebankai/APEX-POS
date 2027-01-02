do $$
begin
  if exists (
    select 1 from public.stock_movements
    where quantity_delta <> trunc(quantity_delta)
  ) or exists (
    select 1 from public.sale_items
    where quantity <> trunc(quantity)
  ) or exists (
    select 1 from public.purchase_order_items
    where ordered_quantity <> trunc(ordered_quantity)
       or received_quantity <> trunc(received_quantity)
  ) or exists (
    select 1 from public.branch_transfer_items
    where dispatched_quantity <> trunc(dispatched_quantity)
       or received_quantity <> trunc(received_quantity)
  ) or exists (
    select 1
    from public.momo_payments as payment
    cross join lateral jsonb_array_elements(payment.request_lines) as line(value)
    where payment.status = 'pending'
      and (line.value ->> 'quantity')::numeric
        <> trunc((line.value ->> 'quantity')::numeric)
  ) then
    raise exception
      'Mixed-unit migration stopped: fractional stock, sales, purchase, transfer, or pending MoMo quantities must be reconciled to whole units first'
      using errcode = '23514';
  end if;
end;
$$;

alter table public.products
  add column base_unit_name text not null default 'unit'
    check (length(btrim(base_unit_name)) between 1 and 40),
  add column base_unit_short text not null default 'ea'
    check (length(btrim(base_unit_short)) between 1 and 12),
  add column reorder_level_base bigint not null default 5
    check (reorder_level_base >= 0),
  add column allow_break_pack_sale boolean not null default false;

create table public.product_selling_units (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  product_id uuid not null,
  unit_name text not null check (length(btrim(unit_name)) between 1 and 60),
  unit_role text not null check (unit_role in ('single', 'pack')),
  conversion_factor integer not null check (conversion_factor >= 1),
  price numeric(14, 4) not null check (price >= 0),
  barcode text check (barcode is null or length(btrim(barcode)) between 1 and 128),
  is_default boolean not null default false,
  allow_sale boolean not null default true,
  position integer not null default 0 check (position >= 0),
  created_at timestamptz not null default now(),
  unique (tenant_id, product_id, id),
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict,
  check (
    (unit_role = 'single' and conversion_factor = 1)
    or (unit_role = 'pack' and conversion_factor >= 2)
  )
);

create unique index product_selling_units_default_idx
  on public.product_selling_units(tenant_id, product_id)
  where is_default;
create unique index product_selling_units_single_idx
  on public.product_selling_units(tenant_id, product_id)
  where unit_role = 'single';
create unique index product_selling_units_barcode_idx
  on public.product_selling_units(tenant_id, barcode)
  where barcode is not null;
create index product_selling_units_product_idx
  on public.product_selling_units(tenant_id, product_id, position, unit_name);

alter table public.product_selling_units enable row level security;
revoke all on table public.product_selling_units from public, anon, authenticated;
grant select on public.product_selling_units to authenticated;
create policy product_selling_units_select_member
  on public.product_selling_units for select to authenticated
  using (public.is_tenant_member(tenant_id));

create function public.create_default_selling_unit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.product_selling_units (
    tenant_id, product_id, unit_name, unit_role, conversion_factor,
    price, is_default, allow_sale, position
  )
  values (
    new.tenant_id, new.id, 'Single', 'single', 1,
    new.unit_price, true, true, 0
  );
  return new;
end;
$$;

create trigger products_create_default_selling_unit
after insert on public.products
for each row execute function public.create_default_selling_unit();

insert into public.product_selling_units (
  tenant_id, product_id, unit_name, unit_role, conversion_factor,
  price, is_default, allow_sale, position
)
select
  product.tenant_id, product.id, 'Single', 'single', 1,
  product.unit_price, true, true, 0
from public.products as product;

create function public.check_unit_barcode()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.barcode is null then
    return new;
  end if;
  new.barcode := btrim(new.barcode);
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('%s:%s', new.tenant_id, new.barcode),
      0
    )
  );
  if exists (
    select 1 from public.product_barcodes as barcode
    where barcode.tenant_id = new.tenant_id
      and barcode.barcode = new.barcode
  ) then
    raise exception 'Barcode is already assigned to a product'
      using errcode = '23505';
  end if;
  return new;
end;
$$;

create function public.check_legacy_barcode()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('%s:%s', new.tenant_id, new.barcode),
      0
    )
  );
  if exists (
    select 1 from public.product_selling_units as unit
    where unit.tenant_id = new.tenant_id
      and unit.barcode = new.barcode
  ) then
    raise exception 'Barcode is already assigned to a selling unit'
      using errcode = '23505';
  end if;
  return new;
end;
$$;

create trigger product_selling_units_barcode_unique
before insert or update of barcode on public.product_selling_units
for each row execute function public.check_unit_barcode();
create trigger product_barcodes_selling_unit_unique
before insert or update of barcode on public.product_barcodes
for each row execute function public.check_legacy_barcode();

alter table public.stock_movements
  add column qty_delta_base bigint,
  add column unit_sold text,
  add column unit_factor integer,
  add column unit_qty bigint;

update public.stock_movements as movement
set qty_delta_base = movement.quantity_delta::bigint,
    unit_factor = 1,
    unit_qty = abs(movement.quantity_delta)::bigint,
    unit_sold = product.base_unit_name
from public.products as product
where product.tenant_id = movement.tenant_id
  and product.id = movement.product_id;

alter table public.stock_movements
  alter column qty_delta_base set not null,
  alter column unit_sold set not null,
  alter column unit_factor set not null,
  alter column unit_qty set not null,
  add constraint stock_movements_base_qty_nonzero
    check (qty_delta_base <> 0),
  add constraint stock_movements_unit_metadata_check
    check (
      length(btrim(unit_sold)) between 1 and 100
      and unit_factor >= 1
      and unit_qty >= 1
      and quantity_delta = qty_delta_base
    );

create function public.prepare_stock_movement_base()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  legacy_delta bigint;
  base_name text;
begin
  if new.qty_delta_base is null then
    if new.quantity_delta <> trunc(new.quantity_delta) then
      raise exception 'Stock movement must use whole base units'
        using errcode = '22023';
    end if;
    legacy_delta := new.quantity_delta::bigint;
    new.qty_delta_base := legacy_delta;
    new.unit_factor := coalesce(new.unit_factor, 1);
    new.unit_qty := coalesce(new.unit_qty, abs(legacy_delta));
    if new.unit_sold is null then
      select product.base_unit_name into base_name
      from public.products as product
      where product.tenant_id = new.tenant_id
        and product.id = new.product_id;
      new.unit_sold := coalesce(base_name, 'unit');
    end if;
  elsif new.quantity_delta <> new.qty_delta_base then
    raise exception 'Legacy and base stock deltas must match'
      using errcode = '22023';
  end if;

  if new.qty_delta_base = 0
      or new.unit_sold is null
      or length(btrim(new.unit_sold)) not between 1 and 100
      or new.unit_factor is null
      or new.unit_factor < 1
      or new.unit_qty is null
      or new.unit_qty < 1 then
    raise exception 'Stock movement unit metadata is invalid'
      using errcode = '22023';
  end if;
  new.quantity_delta := new.qty_delta_base;
  return new;
end;
$$;

create trigger stock_movements_prepare_base
before insert on public.stock_movements
for each row execute function public.prepare_stock_movement_base();

alter table public.sale_items
  add column selling_unit_id uuid,
  add column unit_factor integer not null default 1,
  add column quantity_base bigint,
  add column unit_name text,
  add column unit_cost_base numeric(14, 4);

update public.sale_items as item
set selling_unit_id = unit.id,
    unit_factor = 1,
    quantity_base = item.quantity::bigint,
    unit_name = unit.unit_name
from public.product_selling_units as unit
where unit.tenant_id = item.tenant_id
  and unit.product_id = item.product_id
  and unit.unit_role = 'single';

alter table public.sale_items
  alter column selling_unit_id set not null,
  alter column quantity_base set not null,
  alter column unit_name set not null,
  drop constraint if exists sale_items_tenant_id_sale_id_product_id_key,
  add constraint sale_items_selling_unit_fk
    foreign key (tenant_id, product_id, selling_unit_id)
    references public.product_selling_units(tenant_id, product_id, id)
    on delete restrict,
  add constraint sale_items_base_quantity_check
    check (quantity_base > 0 and unit_factor >= 1);

create unique index sale_items_unit_line_idx
  on public.sale_items(tenant_id, sale_id, product_id, selling_unit_id);

create function public.prepare_sale_item_units()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  unit_row public.product_selling_units%rowtype;
  quantity_base_value bigint;
begin
  if new.selling_unit_id is null then
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = new.tenant_id
      and unit.product_id = new.product_id
      and unit.unit_role = 'single'
      and unit.allow_sale;
    if not found then
      raise exception 'A default selling unit is required'
        using errcode = '23514';
    end if;
    new.selling_unit_id := unit_row.id;
    new.unit_factor := unit_row.conversion_factor;
    new.unit_name := unit_row.unit_name;
  else
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = new.tenant_id
      and unit.product_id = new.product_id
      and unit.id = new.selling_unit_id;
    if not found then
      raise exception 'Sale selling unit does not belong to this product'
        using errcode = '23503';
    end if;
    new.unit_factor := unit_row.conversion_factor;
    new.unit_name := unit_row.unit_name;
  end if;
  if new.quantity <> trunc(new.quantity) or new.quantity <= 0 then
    raise exception 'Sale quantities must be whole selling units'
      using errcode = '22023';
  end if;
  quantity_base_value := new.quantity::bigint * new.unit_factor::bigint;
  new.quantity_base := coalesce(new.quantity_base, quantity_base_value);
  if new.quantity_base <> quantity_base_value then
    raise exception 'Sale base quantity does not match its selling unit'
      using errcode = '22023';
  end if;
  return new;
end;
$$;

create trigger sale_items_prepare_units
before insert on public.sale_items
for each row execute function public.prepare_sale_item_units();

grant select (
  selling_unit_id, unit_factor, quantity_base, unit_name, unit_cost_base
) on public.sale_items to authenticated;

alter table public.purchase_order_items
  add column ordered_unit_id uuid,
  add column ordered_unit_factor integer,
  add column ordered_unit_qty bigint,
  add column received_unit_id uuid,
  add column received_unit_factor integer,
  add column received_unit_qty bigint;

update public.purchase_order_items as item
set ordered_unit_id = unit.id,
    ordered_unit_factor = 1,
    ordered_unit_qty = item.ordered_quantity::bigint
from public.product_selling_units as unit
where unit.tenant_id = item.tenant_id
  and unit.product_id = item.product_id
  and unit.unit_role = 'single';

alter table public.purchase_order_items
  alter column ordered_unit_id set not null,
  alter column ordered_unit_factor set not null,
  alter column ordered_unit_qty set not null,
  add constraint purchase_order_items_order_unit_fk
    foreign key (tenant_id, product_id, ordered_unit_id)
    references public.product_selling_units(tenant_id, product_id, id)
    on delete restrict,
  add constraint purchase_order_items_order_unit_check
    check (ordered_unit_factor >= 1 and ordered_unit_qty > 0);

alter table public.branch_transfer_items
  add column dispatched_unit_id uuid,
  add column dispatched_unit_factor integer,
  add column dispatched_unit_qty bigint,
  add column received_unit_id uuid,
  add column received_unit_factor integer,
  add column received_unit_qty bigint;

update public.branch_transfer_items as item
set dispatched_unit_id = unit.id,
    dispatched_unit_factor = 1,
    dispatched_unit_qty = item.dispatched_quantity::bigint,
    received_unit_id = unit.id,
    received_unit_factor = 1,
    received_unit_qty = item.received_quantity::bigint
from public.product_selling_units as unit
where unit.tenant_id = item.tenant_id
  and unit.product_id = item.product_id
  and unit.unit_role = 'single';

alter table public.branch_transfer_items
  alter column dispatched_unit_id set not null,
  alter column dispatched_unit_factor set not null,
  alter column dispatched_unit_qty set not null,
  add constraint branch_transfer_items_dispatch_unit_fk
    foreign key (tenant_id, product_id, dispatched_unit_id)
    references public.product_selling_units(tenant_id, product_id, id)
    on delete restrict,
  add constraint branch_transfer_items_receive_unit_fk
    foreign key (tenant_id, product_id, received_unit_id)
    references public.product_selling_units(tenant_id, product_id, id)
    on delete restrict,
  add constraint branch_transfer_items_unit_check
    check (
      dispatched_unit_factor >= 1
      and dispatched_unit_qty > 0
      and (received_unit_factor is null or received_unit_factor >= 1)
      and (received_unit_qty is null or received_unit_qty >= 0)
    );

create table public.tenant_mixed_unit_settings (
  tenant_id uuid primary key references public.tenants(id) on delete restrict,
  allow_single_unit_pack_returns boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict
);
alter table public.tenant_mixed_unit_settings enable row level security;
revoke all on table public.tenant_mixed_unit_settings from public, anon, authenticated;
grant select on public.tenant_mixed_unit_settings to authenticated;
create policy tenant_mixed_unit_settings_select_member
  on public.tenant_mixed_unit_settings for select to authenticated
  using (public.is_tenant_member(tenant_id));

create function public.sync_legacy_single_price()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.unit_price is distinct from old.unit_price then
    update public.product_selling_units
    set price = new.unit_price
    where tenant_id = new.tenant_id
      and product_id = new.id
      and unit_role = 'single';
  end if;
  return new;
end;
$$;

create trigger products_sync_legacy_single_price
after update of unit_price on public.products
for each row execute function public.sync_legacy_single_price();

create function public.save_product_selling_units(
  p_tenant_id uuid,
  p_product_id uuid,
  p_base_unit_name text,
  p_base_unit_short text,
  p_reorder_level_base bigint,
  p_allow_break_pack_sale boolean,
  p_units jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  product_row public.products%rowtype;
  unit_input jsonb;
  unit_id uuid;
  unit_role_value text;
  unit_name_value text;
  unit_factor_value integer;
  price_value numeric(14, 4);
  barcode_value text;
  default_value boolean;
  allow_sale_value boolean;
  position_value integer;
  saved_ids uuid[] := array[]::uuid[];
  single_count integer := 0;
  default_count integer := 0;
  can_set_prices boolean;
  existing_unit public.product_selling_units%rowtype;
  default_price numeric(14, 4);
begin
  if actor_id is null then
    raise exception 'Authentication is required to manage selling units'
      using errcode = '28000';
  end if;
  if not public.has_tenant_role(
    p_tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
  ) then
    raise exception 'Catalog access is required to manage selling units'
      using errcode = '42501';
  end if;
  if p_base_unit_name is null
      or length(btrim(p_base_unit_name)) not between 1 and 40
      or p_base_unit_short is null
      or length(btrim(p_base_unit_short)) not between 1 and 12
      or p_reorder_level_base is null
      or p_reorder_level_base < 0
      or p_allow_break_pack_sale is null then
    raise exception 'Base unit, reorder level, and break-pack setting are invalid'
      using errcode = '22023';
  end if;
  if p_units is null
      or pg_catalog.jsonb_typeof(p_units) <> 'array'
      or jsonb_array_length(p_units) not between 1 and 20 then
    raise exception 'Provide between 1 and 20 selling units'
      using errcode = '22023';
  end if;
  select product.* into product_row
  from public.products as product
  where product.tenant_id = p_tenant_id
    and product.id = p_product_id
  for update;
  if not found then
    raise exception 'Product was not found'
      using errcode = 'P0002';
  end if;
  can_set_prices := public.has_tenant_role(
    p_tenant_id, array['owner', 'admin', 'manager']
  );

  for unit_input in
    select value from pg_catalog.jsonb_array_elements(p_units)
  loop
    if pg_catalog.jsonb_typeof(unit_input) is distinct from 'object'
        or unit_input ->> 'unit_role' is null
        or unit_input ->> 'unit_role' not in ('single', 'pack')
        or unit_input ->> 'unit_name' is null
        or unit_input ->> 'conversion_factor' is null
        or unit_input ->> 'conversion_factor' !~ '^[0-9]+$'
        or unit_input ->> 'price' is null
        or unit_input ->> 'price' !~ '^[0-9]+([.][0-9]{1,4})?$'
        or unit_input ->> 'is_default' is null
        or unit_input ->> 'is_default' not in ('true', 'false')
        or unit_input ->> 'allow_sale' is null
        or unit_input ->> 'allow_sale' not in ('true', 'false') then
      raise exception 'Selling unit fields are invalid'
        using errcode = '22023';
    end if;
    unit_role_value := unit_input ->> 'unit_role';
    unit_name_value := btrim(unit_input ->> 'unit_name');
    unit_factor_value := (unit_input ->> 'conversion_factor')::integer;
    price_value := (unit_input ->> 'price')::numeric;
    default_value := (unit_input ->> 'is_default')::boolean;
    allow_sale_value := (unit_input ->> 'allow_sale')::boolean;
    barcode_value := nullif(btrim(unit_input ->> 'barcode'), '');
    position_value := coalesce((unit_input ->> 'position')::integer, 0);
    if unit_name_value is null
        or length(unit_name_value) not between 1 and 60
        or (unit_role_value = 'single' and unit_factor_value <> 1)
        or (unit_role_value = 'pack' and unit_factor_value < 2)
        or price_value < 0
        or price_value > 9999999999.9999
        or position_value < 0
        or (barcode_value is not null and length(barcode_value) > 128)
        or (default_value and not allow_sale_value) then
      raise exception 'Selling unit name, factor, price, barcode, or default is invalid'
        using errcode = '22023';
    end if;
    if unit_role_value = 'single' then
      single_count := single_count + 1;
    end if;
    if default_value then
      default_count := default_count + 1;
    end if;
    if not can_set_prices then
      unit_id := nullif(unit_input ->> 'id', '')::uuid;
      if unit_id is null then
        if price_value <> 0 then
          raise exception 'Only an owner, admin, or manager can set selling prices'
            using errcode = '42501';
        end if;
      else
        select unit.* into existing_unit
        from public.product_selling_units as unit
        where unit.tenant_id = p_tenant_id
          and unit.product_id = p_product_id
          and unit.id = unit_id;
        if not found or existing_unit.price <> price_value then
          raise exception 'Only an owner, admin, or manager can change selling prices'
            using errcode = '42501';
        end if;
      end if;
    end if;
  end loop;
  if single_count > 1 or default_count <> 1 then
    raise exception 'A product may have at most one Single unit and exactly one default selling unit'
      using errcode = '22023';
  end if;

  update public.products
  set base_unit_name = btrim(p_base_unit_name),
      base_unit_short = btrim(p_base_unit_short),
      reorder_level_base = p_reorder_level_base,
      allow_break_pack_sale = p_allow_break_pack_sale
  where tenant_id = p_tenant_id and id = p_product_id;

  update public.product_selling_units
  set is_default = false
  where tenant_id = p_tenant_id and product_id = p_product_id;

  for unit_input in
    select value from pg_catalog.jsonb_array_elements(p_units)
  loop
    unit_role_value := unit_input ->> 'unit_role';
    unit_name_value := btrim(unit_input ->> 'unit_name');
    unit_factor_value := (unit_input ->> 'conversion_factor')::integer;
    price_value := (unit_input ->> 'price')::numeric;
    default_value := (unit_input ->> 'is_default')::boolean;
    allow_sale_value := (unit_input ->> 'allow_sale')::boolean;
    barcode_value := nullif(btrim(unit_input ->> 'barcode'), '');
    position_value := coalesce((unit_input ->> 'position')::integer, 0);
    unit_id := nullif(unit_input ->> 'id', '')::uuid;
    if unit_id is not null then
      update public.product_selling_units
      set unit_name = unit_name_value,
          unit_role = unit_role_value,
          conversion_factor = unit_factor_value,
          price = price_value,
          barcode = barcode_value,
          is_default = default_value,
          allow_sale = allow_sale_value,
          position = position_value
      where tenant_id = p_tenant_id
        and product_id = p_product_id
        and id = unit_id;
      if not found then
        raise exception 'Selling unit does not belong to this product'
          using errcode = '23503';
      end if;
    elsif unit_role_value = 'single' then
      select unit.id into unit_id
      from public.product_selling_units as unit
      where unit.tenant_id = p_tenant_id
        and unit.product_id = p_product_id
        and unit.unit_role = 'single'
      for update;
      if found then
        update public.product_selling_units
        set unit_name = unit_name_value,
            conversion_factor = 1,
            price = price_value,
            barcode = barcode_value,
            is_default = default_value,
            allow_sale = allow_sale_value,
            position = position_value
        where id = unit_id;
      else
        insert into public.product_selling_units (
          tenant_id, product_id, unit_name, unit_role, conversion_factor,
          price, barcode, is_default, allow_sale, position
        ) values (
          p_tenant_id, p_product_id, unit_name_value, 'single', 1,
          price_value, barcode_value, default_value, allow_sale_value,
          position_value
        ) returning id into unit_id;
      end if;
    else
      insert into public.product_selling_units (
        tenant_id, product_id, unit_name, unit_role, conversion_factor,
        price, barcode, is_default, allow_sale, position
      ) values (
        p_tenant_id, p_product_id, unit_name_value, unit_role_value,
        unit_factor_value, price_value, barcode_value, default_value,
        allow_sale_value, position_value
      ) returning id into unit_id;
    end if;
    saved_ids := pg_catalog.array_append(saved_ids, unit_id);
  end loop;

  update public.product_selling_units
  set is_default = false, allow_sale = false
  where tenant_id = p_tenant_id
    and product_id = p_product_id
    and id <> all(saved_ids);

  select unit.price into default_price
  from public.product_selling_units as unit
  where unit.tenant_id = p_tenant_id
    and unit.product_id = p_product_id
    and unit.unit_role = 'single';
  if default_price is null then
    select unit.price into default_price
    from public.product_selling_units as unit
    where unit.tenant_id = p_tenant_id
      and unit.product_id = p_product_id
      and unit.is_default;
  end if;
  update public.products
  set unit_price = coalesce(default_price, unit_price)
  where tenant_id = p_tenant_id and id = p_product_id;

  insert into public.audit_events (
    tenant_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, actor_id, 'product.selling_units_changed',
    'product', p_product_id,
    pg_catalog.jsonb_build_object(
      'base_unit_name', btrim(p_base_unit_name),
      'base_unit_short', btrim(p_base_unit_short),
      'reorder_level_base', p_reorder_level_base,
      'allow_break_pack_sale', p_allow_break_pack_sale,
      'unit_count', jsonb_array_length(p_units)
    )
  );
  return pg_catalog.jsonb_build_object(
    'product_id', p_product_id,
    'unit_count', jsonb_array_length(p_units)
  );
end;
$$;

create function public.create_catalog_product_with_units(
  p_tenant_id uuid,
  p_sku text,
  p_name text,
  p_unit_price numeric,
  p_description text,
  p_base_unit_name text,
  p_base_unit_short text,
  p_reorder_level_base bigint,
  p_allow_break_pack_sale boolean,
  p_units jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_product_id uuid;
begin
  created_product_id := public.create_catalog_product(
    p_tenant_id, p_sku, p_name, p_unit_price, p_description
  );
  perform public.save_product_selling_units(
    p_tenant_id,
    created_product_id,
    p_base_unit_name,
    p_base_unit_short,
    p_reorder_level_base,
    p_allow_break_pack_sale,
    p_units
  );
  return created_product_id;
end;
$$;

create function public.get_branch_inventory_units(
  p_tenant_id uuid,
  p_branch_id uuid
)
returns table (
  product_id uuid,
  sku text,
  name text,
  unit_price numeric(14, 4),
  average_cost numeric(14, 4),
  quantity_on_hand bigint,
  base_unit_name text,
  base_unit_short text,
  reorder_level_base bigint,
  allow_break_pack_sale boolean,
  selling_units jsonb,
  product_barcodes jsonb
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
    product.average_cost,
    coalesce(sum(movement.qty_delta_base), 0)::bigint,
    product.base_unit_name,
    product.base_unit_short,
    product.reorder_level_base,
    product.allow_break_pack_sale,
    coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', unit.id,
          'unit_name', unit.unit_name,
          'unit_role', unit.unit_role,
          'conversion_factor', unit.conversion_factor,
          'price', unit.price,
          'barcode', unit.barcode,
          'is_default', unit.is_default,
          'allow_sale', unit.allow_sale,
          'position', unit.position
        ) order by unit.position, unit.conversion_factor, unit.unit_name
      )
      from public.product_selling_units as unit
      where unit.tenant_id = product.tenant_id
        and unit.product_id = product.id
    ), '[]'::jsonb),
    coalesce((
      select jsonb_agg(barcode.barcode order by barcode.barcode)
      from public.product_barcodes as barcode
      where barcode.tenant_id = product.tenant_id
        and barcode.product_id = product.id
        and barcode.variant_id is null
    ), '[]'::jsonb)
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

revoke all on function public.save_product_selling_units(
  uuid, uuid, text, text, bigint, boolean, jsonb
) from public, anon;
revoke all on function public.create_catalog_product_with_units(
  uuid, text, text, numeric, text, text, text, bigint, boolean, jsonb
) from public, anon;
revoke all on function public.get_branch_inventory_units(uuid, uuid)
  from public, anon;
grant execute on function public.save_product_selling_units(
  uuid, uuid, text, text, bigint, boolean, jsonb
) to authenticated;
grant execute on function public.create_catalog_product_with_units(
  uuid, text, text, numeric, text, text, text, bigint, boolean, jsonb
) to authenticated;
grant execute on function public.get_branch_inventory_units(uuid, uuid)
  to authenticated;

create table public.stocktake_records (
  event_id uuid primary key,
  tenant_id uuid not null,
  branch_id uuid not null,
  product_id uuid not null,
  counted_quantity_base bigint not null check (counted_quantity_base >= 0),
  pack_unit_id uuid,
  pack_factor integer not null check (pack_factor >= 1),
  pack_quantity bigint not null check (pack_quantity >= 0),
  single_quantity bigint not null check (single_quantity >= 0),
  recorded_by uuid not null references auth.users(id) on delete restrict,
  recorded_at timestamptz not null default now(),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id, pack_unit_id)
    references public.product_selling_units(tenant_id, product_id, id)
    on delete restrict
);
alter table public.stocktake_records enable row level security;
revoke all on table public.stocktake_records from public, anon, authenticated;
grant select on table public.stocktake_records to authenticated;
create policy stocktake_records_select_branch
  on public.stocktake_records for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

create function public.adjust_stock_units(
  p_event_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_quantity_delta_base bigint,
  p_reason text,
  p_unit_sold text default null,
  p_unit_factor integer default 1,
  p_unit_qty bigint default null,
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
  clean_unit_sold text := nullif(btrim(p_unit_sold), '');
  prior public.stock_movements%rowtype;
  current_quantity bigint;
  device_last_sequence bigint;
  product_unit_name text;
begin
  if actor_id is null then
    raise exception 'Authentication is required to adjust stock'
      using errcode = '28000';
  end if;
  if p_event_id is null
      or p_quantity_delta_base is null
      or p_quantity_delta_base = 0
      or p_product_id is null
      or p_tenant_id is null
      or p_branch_id is null then
    raise exception 'Stock adjustment event, product, scope, and non-zero base quantity are required'
      using errcode = '22023';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
      ) then
    raise exception 'Stock management access is required'
      using errcode = '42501';
  end if;
  if clean_reason is null or clean_reason not in (
    'opening_balance', 'receipt', 'correction', 'damage', 'return', 'stocktake'
  ) then
    raise exception 'Choose a supported stock adjustment reason'
      using errcode = '22023';
  end if;
  if p_unit_factor is null or p_unit_factor < 1
      or (p_unit_qty is not null and p_unit_qty < 1)
      or (clean_unit_sold is not null
        and length(clean_unit_sold) not between 1 and 100) then
    raise exception 'Stock adjustment unit metadata is invalid'
      using errcode = '22023';
  end if;
  if p_unit_qty is not null
      and p_unit_qty * p_unit_factor::bigint
        <> abs(p_quantity_delta_base) then
    raise exception 'Adjustment base quantity does not match its unit quantity'
      using errcode = '22023';
  end if;
  if (p_device_id is null) <> (p_device_sequence is null)
      or (p_device_sequence is not null and p_device_sequence <= 0) then
    raise exception 'Device id and positive sequence must be provided together'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('%s:%s:%s', p_tenant_id, p_branch_id, p_product_id),
      0
    )
  );

  if p_device_id is not null then
    select device.last_device_sequence into device_last_sequence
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

  select movement.* into prior
  from public.stock_movements as movement
  where movement.event_id = p_event_id;
  if found then
    if prior.tenant_id = p_tenant_id
        and prior.branch_id = p_branch_id
        and prior.product_id = p_product_id
        and prior.qty_delta_base = p_quantity_delta_base
        and prior.reason = clean_reason
        and prior.unit_sold = coalesce(clean_unit_sold, prior.unit_sold)
        and prior.unit_factor = p_unit_factor
        and prior.unit_qty = coalesce(p_unit_qty, abs(p_quantity_delta_base))
        and prior.device_id is not distinct from p_device_id
        and prior.device_sequence is not distinct from p_device_sequence then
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

  select product.base_unit_name into product_unit_name
  from public.products as product
  where product.tenant_id = p_tenant_id
    and product.id = p_product_id
    and product.is_active
  for share;
  if not found then
    raise exception 'An active product in this business is required'
      using errcode = 'P0002';
  end if;

  select coalesce(sum(movement.qty_delta_base), 0)::bigint
    into current_quantity
  from public.stock_movements as movement
  where movement.tenant_id = p_tenant_id
    and movement.branch_id = p_branch_id
    and movement.product_id = p_product_id;
  if current_quantity + p_quantity_delta_base < 0 then
    raise exception 'Stock adjustment cannot reduce inventory below zero'
      using errcode = '22023';
  end if;

  insert into public.stock_movements (
    event_id, tenant_id, branch_id, device_id, product_id,
    quantity_delta, qty_delta_base, unit_sold, unit_factor, unit_qty,
    reason, device_sequence
  ) values (
    p_event_id, p_tenant_id, p_branch_id, p_device_id, p_product_id,
    p_quantity_delta_base, p_quantity_delta_base,
    coalesce(clean_unit_sold, product_unit_name), p_unit_factor,
    coalesce(p_unit_qty, abs(p_quantity_delta_base)),
    clean_reason, p_device_sequence
  );

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, actor_id, 'stock.adjusted',
    'stock_movement', p_event_id,
    pg_catalog.jsonb_build_object(
      'product_id', p_product_id,
      'qty_delta_base', p_quantity_delta_base,
      'reason', clean_reason,
      'unit_sold', coalesce(clean_unit_sold, product_unit_name),
      'unit_factor', p_unit_factor,
      'unit_qty', coalesce(p_unit_qty, abs(p_quantity_delta_base)),
      'device_id', p_device_id,
      'device_sequence', p_device_sequence
    )
  );

  if p_device_id is not null then
    update public.devices
    set last_device_sequence = p_device_sequence,
        last_seen_at = now()
    where id = p_device_id;
  end if;
  return p_event_id;
end;
$$;

create function public.sync_stock_adjustment_units(
  p_event_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_quantity_delta_base bigint,
  p_reason text,
  p_device_id uuid,
  p_device_sequence bigint,
  p_unit_sold text,
  p_unit_factor integer,
  p_unit_qty bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  conflict_type text;
  recorded_conflict_id uuid;
  device_last_sequence bigint;
begin
  if actor_id is null then
    raise exception 'Authentication is required to sync stock adjustments'
      using errcode = '28000';
  end if;
  if p_device_id is null or p_device_sequence is null
      or p_device_sequence <= 0 then
    raise exception 'A registered device and positive sequence are required'
      using errcode = '22023';
  end if;
  begin
    perform public.adjust_stock_units(
      p_event_id, p_tenant_id, p_branch_id, p_product_id,
      p_quantity_delta_base, p_reason, p_unit_sold, p_unit_factor,
      p_unit_qty, p_device_id, p_device_sequence
    );
    return jsonb_build_object('status', 'accepted', 'event_id', p_event_id);
  exception
    when unique_violation then
      conflict_type := 'event_id_reused';
    when invalid_parameter_value then
      select device.last_device_sequence into device_last_sequence
      from public.devices as device
      where device.id = p_device_id
        and device.tenant_id = p_tenant_id
        and device.branch_id = p_branch_id
        and device.user_id = actor_id
        and device.status = 'active';
      if not found or p_device_sequence > device_last_sequence then
        raise;
      end if;
      conflict_type := 'device_sequence_reused';
  end;

  insert into public.sync_conflicts (
    tenant_id, branch_id, device_id, actor_user_id, event_id,
    device_sequence, conflict_type, attempted_payload
  ) values (
    p_tenant_id, p_branch_id, p_device_id, actor_id, p_event_id,
    p_device_sequence, conflict_type,
    jsonb_build_object(
      'product_id', p_product_id,
      'qty_delta_base', p_quantity_delta_base,
      'reason', p_reason,
      'unit_sold', p_unit_sold,
      'unit_factor', p_unit_factor,
      'unit_qty', p_unit_qty
    )
  )
  on conflict (tenant_id, device_id, device_sequence, event_id)
  do nothing
  returning conflict_id into recorded_conflict_id;
  if recorded_conflict_id is null then
    select conflict.conflict_id into recorded_conflict_id
    from public.sync_conflicts as conflict
    where conflict.tenant_id = p_tenant_id
      and conflict.device_id = p_device_id
      and conflict.device_sequence = p_device_sequence
      and conflict.event_id = p_event_id;
  else
    insert into public.audit_events (
      tenant_id, branch_id, actor_user_id, action,
      entity_type, entity_id, details
    ) values (
      p_tenant_id, p_branch_id, actor_id, 'sync.conflict_detected',
      'sync_conflict', recorded_conflict_id,
      jsonb_build_object(
        'event_id', p_event_id,
        'device_id', p_device_id,
        'device_sequence', p_device_sequence,
        'conflict_type', conflict_type
      )
    );
  end if;

  return jsonb_build_object(
    'status', 'conflict',
    'event_id', p_event_id,
    'conflict_id', recorded_conflict_id,
    'conflict_type', conflict_type
  );
end;
$$;

create function public.record_stocktake(
  p_event_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_pack_unit_id uuid,
  p_pack_quantity bigint,
  p_single_quantity bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  pack_factor_value integer := 1;
  pack_name text;
  base_short text;
  counted_base bigint;
  current_base bigint;
  delta_base bigint;
  prior public.stocktake_records%rowtype;
  breakdown text;
begin
  if actor_id is null then
    raise exception 'Authentication is required to record a stocktake'
      using errcode = '28000';
  end if;
  if p_event_id is null
      or p_pack_quantity is null or p_pack_quantity < 0
      or p_single_quantity is null or p_single_quantity < 0 then
    raise exception 'Stocktake counts must be whole non-negative quantities'
      using errcode = '22023';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
      ) then
    raise exception 'Stocktake access is required'
      using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('%s:%s:%s', p_tenant_id, p_branch_id, p_product_id),
      0
    )
  );
  select product.base_unit_short into base_short
  from public.products as product
  where product.tenant_id = p_tenant_id
    and product.id = p_product_id
    and product.is_active
  for share;
  if not found then
    raise exception 'An active product in this business is required'
      using errcode = 'P0002';
  end if;
  if p_pack_unit_id is not null then
    select unit.conversion_factor, unit.unit_name
      into pack_factor_value, pack_name
    from public.product_selling_units as unit
    where unit.tenant_id = p_tenant_id
      and unit.product_id = p_product_id
      and unit.id = p_pack_unit_id
      and unit.unit_role = 'pack';
    if not found then
      raise exception 'Stocktake pack unit does not belong to this product'
        using errcode = '22023';
    end if;
  elsif p_pack_quantity <> 0 then
    raise exception 'Pack count requires an active pack selling unit'
      using errcode = '22023';
  end if;
  counted_base := p_pack_quantity * pack_factor_value + p_single_quantity;
  select record.* into prior
  from public.stocktake_records as record
  where record.event_id = p_event_id;
  if found then
    if prior.tenant_id = p_tenant_id
        and prior.branch_id = p_branch_id
        and prior.product_id = p_product_id
        and prior.counted_quantity_base = counted_base
        and prior.pack_unit_id is not distinct from p_pack_unit_id
        and prior.pack_quantity = p_pack_quantity
        and prior.single_quantity = p_single_quantity then
      return pg_catalog.jsonb_build_object(
        'event_id', p_event_id,
        'counted_quantity_base', counted_base,
        'movement_delta_base', (
          select movement.qty_delta_base
          from public.stock_movements as movement
          where movement.event_id = p_event_id
        )
      );
    end if;
    raise exception 'Stocktake event id was already used for another count'
      using errcode = '23505';
  end if;
  select coalesce(sum(movement.qty_delta_base), 0)::bigint
    into current_base
  from public.stock_movements as movement
  where movement.tenant_id = p_tenant_id
    and movement.branch_id = p_branch_id
    and movement.product_id = p_product_id;
  delta_base := counted_base - current_base;
  breakdown := case
    when p_pack_unit_id is null then
      pg_catalog.format('%s %s', counted_base, base_short)
    else
      pg_catalog.format(
        '%s %s + %s %s',
        p_pack_quantity,
        pack_name,
        p_single_quantity,
        base_short
      )
  end;
  insert into public.stocktake_records (
    event_id, tenant_id, branch_id, product_id, counted_quantity_base,
    pack_unit_id, pack_factor, pack_quantity, single_quantity, recorded_by
  ) values (
    p_event_id, p_tenant_id, p_branch_id, p_product_id, counted_base,
    p_pack_unit_id, pack_factor_value, p_pack_quantity, p_single_quantity,
    actor_id
  );
  if delta_base <> 0 then
    insert into public.stock_movements (
      event_id, tenant_id, branch_id, product_id,
      quantity_delta, qty_delta_base, unit_sold, unit_factor, unit_qty, reason
    ) values (
      p_event_id, p_tenant_id, p_branch_id, p_product_id,
      delta_base, delta_base,       breakdown, pack_factor_value, greatest(abs(delta_base), 1),
      'stocktake'
    );
  end if;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, actor_id, 'stocktake.recorded',
    'stocktake', p_event_id,
    pg_catalog.jsonb_build_object(
      'product_id', p_product_id,
      'counted_quantity_base', counted_base,
      'pack_quantity', p_pack_quantity,
      'single_quantity', p_single_quantity,
      'movement_delta_base', delta_base
    )
  );
  return pg_catalog.jsonb_build_object(
    'event_id', p_event_id,
    'counted_quantity_base', counted_base,
    'movement_delta_base', delta_base
  );
end;
$$;

create function public.complete_sale_with_units(
  p_sale_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_lines jsonb,
  p_payments jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  existing_sale public.sales%rowtype;
  line_input jsonb;
  payment_input jsonb;
  product_id_value uuid;
  unit_id_value uuid;
  unit_qty_value bigint;
  unit_factor_value integer;
  unit_price_value numeric(14, 4);
  line_total_value numeric(14, 4);
  subtotal numeric(14, 4) := 0;
  payment_total numeric(14, 4) := 0;
  payment_value numeric(14, 4);
  payment_method_value text;
  payment_amount_text text;
  currency_value text;
  product_row public.products%rowtype;
  unit_row public.product_selling_units%rowtype;
  current_base bigint;
  loose_base bigint;
  max_pack_factor integer;
  single_qty bigint;
  product_totals jsonb := '{}'::jsonb;
  normalized_lines jsonb := '[]'::jsonb;
  normalized_payments jsonb := '[]'::jsonb;
  seen_pairs text[] := array[]::text[];
  pair_key text;
  line_count integer;
  payment_count integer;
begin
  if actor_id is null then
    raise exception 'Authentication is required to complete a sale'
      using errcode = '28000';
  end if;
  if p_sale_id is null
      or not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner', 'admin', 'manager', 'cashier']
      ) then
    raise exception 'Checkout access is required for this branch'
      using errcode = '42501';
  end if;
  if p_lines is null
      or pg_catalog.jsonb_typeof(p_lines) <> 'array'
      or jsonb_array_length(p_lines) not between 1 and 100
      or p_payments is null
      or pg_catalog.jsonb_typeof(p_payments) <> 'array'
      or jsonb_array_length(p_payments) not between 1 and 10 then
    raise exception 'Sale lines and payment allocations are invalid'
      using errcode = '22023';
  end if;
  line_count := jsonb_array_length(p_lines);
  payment_count := jsonb_array_length(p_payments);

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
        or (line_input ->> 'quantity') !~ '^[0-9]+$' then
      raise exception 'Each sale line needs a product, selling unit, and whole quantity'
        using errcode = '22023';
    end if;
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    if unit_qty_value <= 0 then
      raise exception 'Sale quantities must be positive whole selling units'
        using errcode = '22023';
    end if;
    pair_key := product_id_value::text || ':' || unit_id_value::text;
    if pair_key = any(seen_pairs) then
      raise exception 'Combine duplicate product and selling-unit sale lines'
        using errcode = '22023';
    end if;
    seen_pairs := pg_catalog.array_append(seen_pairs, pair_key);
  end loop;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('sale:%s:%s', p_tenant_id, p_sale_id), 0
    )
  );
  select sale.* into existing_sale
  from public.sales as sale
  where sale.id = p_sale_id
  for update;
  if found then
    if existing_sale.tenant_id = p_tenant_id
        and existing_sale.branch_id = p_branch_id
        and existing_sale.created_by = actor_id
        and existing_sale.request_lines = p_lines
        and existing_sale.request_payments = p_payments then
      return p_sale_id;
    end if;
    raise exception 'Sale id was already used for a different checkout'
      using errcode = '23505';
  end if;

  for line_input in
    select value from pg_catalog.jsonb_array_elements(p_lines)
    order by (value ->> 'product_id')::uuid,
             (value ->> 'selling_unit_id')::uuid
  loop
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format('%s:%s:%s', p_tenant_id, p_branch_id, product_id_value),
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
      raise exception 'The selected selling unit is unavailable for this product'
        using errcode = 'P0002';
    end if;
    unit_factor_value := unit_row.conversion_factor;
    unit_price_value := unit_row.price;
    product_totals := jsonb_set(
      product_totals,
      array[product_id_value::text],
      to_jsonb(coalesce((product_totals ->> product_id_value::text)::bigint, 0)
        + unit_qty_value * unit_factor_value::bigint),
      true
    );
    line_total_value := round(unit_qty_value * unit_price_value, 4);
    if line_total_value > 9999999999.9999 then
      raise exception 'Sale line total exceeds the supported range'
        using errcode = '22023';
    end if;
    subtotal := subtotal + line_total_value;
    normalized_lines := normalized_lines || jsonb_build_array(
      jsonb_build_object(
        'product_id', product_id_value,
        'selling_unit_id', unit_id_value,
        'quantity', unit_qty_value,
        'unit_factor', unit_factor_value,
        'unit_name', unit_row.unit_name,
        'unit_price', unit_price_value,
        'line_total', line_total_value
      )
    );
  end loop;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    select product.* into product_row
    from public.products as product
    where product.tenant_id = p_tenant_id and product.id = product_id_value;
    select unit.* into unit_row
    from public.product_selling_units as unit
    where unit.tenant_id = p_tenant_id and unit.id = unit_id_value;
    if product_totals ->> product_id_value::text is not null then
      select coalesce(sum(movement.qty_delta_base), 0)::bigint
        into current_base
      from public.stock_movements as movement
      where movement.tenant_id = p_tenant_id
        and movement.branch_id = p_branch_id
        and movement.product_id = product_id_value;
        if current_base < (product_totals ->> product_id_value::text)::bigint then
          raise exception 'Insufficient stock for product %', product_row.sku
          using errcode = '22023';
      end if;
      select coalesce(max(selling.conversion_factor), 1)
        into max_pack_factor
      from public.product_selling_units as selling
      where selling.tenant_id = p_tenant_id
        and selling.product_id = product_id_value
        and selling.unit_role = 'pack'
        and selling.allow_sale;
      if not product_row.allow_break_pack_sale
          and unit_row.unit_role = 'single' then
        select coalesce(sum((line.value ->> 'quantity')::bigint), 0)
          into single_qty
        from pg_catalog.jsonb_array_elements(p_lines) as line(value)
        join public.product_selling_units as selling
          on selling.tenant_id = p_tenant_id
         and selling.product_id = product_id_value
         and selling.id = (line.value ->> 'selling_unit_id')::uuid
         and selling.unit_role = 'single'
        where (line.value ->> 'product_id')::uuid = product_id_value;
        loose_base := case
          when max_pack_factor > 1 then current_base % max_pack_factor
          else current_base
        end;
        if single_qty > loose_base then
          raise exception 'Only % loose % remain; selling this many singles would break a sealed pack',
            loose_base, product_row.base_unit_short
            using errcode = '22023';
        end if;
      end if;
    end if;
  end loop;

  if subtotal <= 0 or subtotal > 9999999999.9999 then
    raise exception 'Sale total is outside the supported range'
      using errcode = '22023';
  end if;
  for payment_input in select value from pg_catalog.jsonb_array_elements(p_payments)
  loop
    payment_method_value := payment_input ->> 'method';
    payment_amount_text := payment_input ->> 'amount';
    if pg_catalog.jsonb_typeof(payment_input) is distinct from 'object'
        or payment_method_value is distinct from 'cash'
        or payment_amount_text is null
        or payment_amount_text !~ '^[0-9]+([.][0-9]{1,4})?$' then
      raise exception 'Only valid cash allocations are enabled for this checkout'
        using errcode = '22023';
    end if;
    payment_value := payment_amount_text::numeric;
    if payment_value <= 0 or payment_value > 9999999999.9999 then
      raise exception 'Payment allocation is outside the supported range'
        using errcode = '22023';
    end if;
    payment_total := payment_total + payment_value;
    normalized_payments := normalized_payments || jsonb_build_array(
      jsonb_build_object('method', 'cash', 'amount', payment_value)
    );
  end loop;
  if payment_total <> subtotal then
    raise exception 'Payment allocations must equal the sale total'
      using errcode = '22023';
  end if;
  select tenant.currency_code into currency_value
  from public.tenants as tenant where tenant.id = p_tenant_id;
  if not found then
    raise exception 'Business was not found' using errcode = 'P0002';
  end if;

  insert into public.sales (
    id, tenant_id, branch_id, created_by, subtotal, total, currency_code,
    request_lines, request_payments
  ) values (
    p_sale_id, p_tenant_id, p_branch_id, actor_id, subtotal, subtotal,
    currency_value, p_lines, p_payments
  );

  for line_input in
    select value from pg_catalog.jsonb_array_elements(normalized_lines)
    order by (value ->> 'product_id')::uuid,
             (value ->> 'selling_unit_id')::uuid
  loop
    product_id_value := (line_input ->> 'product_id')::uuid;
    unit_id_value := (line_input ->> 'selling_unit_id')::uuid;
    unit_qty_value := (line_input ->> 'quantity')::bigint;
    unit_factor_value := (line_input ->> 'unit_factor')::integer;
    unit_price_value := (line_input ->> 'unit_price')::numeric;
    line_total_value := (line_input ->> 'line_total')::numeric;
    select product.* into product_row
    from public.products as product
    where product.tenant_id = p_tenant_id and product.id = product_id_value;
    insert into public.sale_items (
      tenant_id, sale_id, product_id, product_sku, product_name,
      quantity, unit_price, line_total, selling_unit_id, unit_factor,
      quantity_base, unit_name, unit_cost_base
    ) values (
      p_tenant_id, p_sale_id, product_id_value, product_row.sku,
      product_row.name, unit_qty_value, unit_price_value, line_total_value,
      unit_id_value, unit_factor_value,
      unit_qty_value * unit_factor_value::bigint,
      line_input ->> 'unit_name', product_row.average_cost
    );
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, qty_delta_base,
      unit_sold, unit_factor, unit_qty, reason, reference_id
    ) values (
      p_tenant_id, p_branch_id, product_id_value,
      -(unit_qty_value * unit_factor_value::bigint),
      -(unit_qty_value * unit_factor_value::bigint),
      line_input ->> 'unit_name', unit_factor_value, unit_qty_value,
      'sale', p_sale_id
    );
  end loop;
  for payment_input in
    select value from pg_catalog.jsonb_array_elements(normalized_payments)
  loop
    insert into public.sale_payments (
      tenant_id, sale_id, method, amount, verification_status
    ) values (
      p_tenant_id, p_sale_id, 'cash',
      (payment_input ->> 'amount')::numeric, 'verified'
    );
  end loop;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, actor_id, 'sale.completed',
    'sale', p_sale_id,
    jsonb_build_object(
      'total', subtotal,
      'currency_code', currency_value,
      'line_count', line_count,
      'payment_count', payment_count,
      'mixed_units', true
    )
  );
  return p_sale_id;
end;
$$;

revoke all on function public.adjust_stock_units(
  uuid, uuid, uuid, uuid, bigint, text, text, integer, bigint, uuid, bigint
) from public, anon;
revoke all on function public.record_stocktake(
  uuid, uuid, uuid, uuid, uuid, bigint, bigint
) from public, anon;
revoke all on function public.complete_sale_with_units(
  uuid, uuid, uuid, jsonb, jsonb
) from public, anon;
grant execute on function public.adjust_stock_units(
  uuid, uuid, uuid, uuid, bigint, text, text, integer, bigint, uuid, bigint
) to authenticated;
grant execute on function public.record_stocktake(
  uuid, uuid, uuid, uuid, uuid, bigint, bigint
) to authenticated;
grant execute on function public.complete_sale_with_units(
  uuid, uuid, uuid, jsonb, jsonb
) to authenticated;
revoke all on function public.sync_stock_adjustment_units(
  uuid, uuid, uuid, uuid, bigint, text, uuid, bigint, text, integer, bigint
) from public, anon;
grant execute on function public.sync_stock_adjustment_units(
  uuid, uuid, uuid, uuid, bigint, text, uuid, bigint, text, integer, bigint
) to authenticated;
