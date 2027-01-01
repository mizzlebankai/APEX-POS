create type public.purchase_status as enum (
  'draft',
  'ordered',
  'partial',
  'received',
  'cancelled'
);

create type public.transfer_status as enum (
  'draft',
  'in_transit',
  'completed',
  'discrepancy',
  'cancelled'
);

alter table public.products
  add column average_cost numeric(14, 4) not null default 0
    check (average_cost >= 0);

create table public.suppliers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  code text not null check (length(btrim(code)) between 1 and 40),
  name text not null check (length(btrim(name)) between 1 and 200),
  phone text,
  email text,
  address text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, code)
);

create table public.purchase_orders (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  supplier_id uuid not null,
  status public.purchase_status not null default 'draft',
  reference text,
  notes text,
  created_by uuid not null references auth.users(id) on delete restrict,
  ordered_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, supplier_id)
    references public.suppliers(tenant_id, id) on delete restrict
);

create table public.purchase_order_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  purchase_id uuid not null,
  product_id uuid not null,
  ordered_quantity numeric(14, 3) not null check (ordered_quantity > 0),
  received_quantity numeric(14, 3) not null default 0
    check (received_quantity >= 0),
  unit_cost numeric(14, 4) not null check (unit_cost >= 0),
  unique (tenant_id, id),
  unique (tenant_id, purchase_id, product_id),
  foreign key (tenant_id, purchase_id)
    references public.purchase_orders(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict
);

create table public.branch_transfers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  from_branch_id uuid not null,
  to_branch_id uuid not null,
  status public.transfer_status not null default 'draft',
  reference text,
  notes text,
  discrepancy jsonb not null default '{}'::jsonb
    check (jsonb_typeof(discrepancy) = 'object'),
  created_by uuid not null references auth.users(id) on delete restrict,
  dispatched_at timestamptz,
  received_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, from_branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, to_branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  check (from_branch_id <> to_branch_id)
);

create table public.branch_transfer_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  transfer_id uuid not null,
  product_id uuid not null,
  dispatched_quantity numeric(14, 3) not null check (dispatched_quantity > 0),
  received_quantity numeric(14, 3) not null default 0
    check (received_quantity >= 0),
  unique (tenant_id, id),
  unique (tenant_id, transfer_id, product_id),
  foreign key (tenant_id, transfer_id)
    references public.branch_transfers(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict
);

create table public.expenses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  category text not null check (length(btrim(category)) between 1 and 80),
  description text not null check (length(btrim(description)) between 1 and 240),
  amount numeric(14, 4) not null check (amount > 0),
  expense_date date not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict
);

create index suppliers_tenant_name_idx on public.suppliers(tenant_id, name);
create index purchase_orders_tenant_branch_idx
  on public.purchase_orders(tenant_id, branch_id, created_at desc);
create index branch_transfers_tenant_idx
  on public.branch_transfers(tenant_id, from_branch_id, to_branch_id, created_at desc);
create index expenses_tenant_branch_date_idx
  on public.expenses(tenant_id, branch_id, expense_date desc);

create function public.create_supplier(
  p_tenant_id uuid,
  p_code text,
  p_name text,
  p_phone text default null,
  p_email text default null,
  p_address text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  supplier_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required' using errcode = '28000'; end if;
  if not public.has_tenant_role(p_tenant_id, array['owner','admin','manager','accountant']) then
    raise exception 'Supplier management access is required' using errcode = '42501';
  end if;
  if p_code is null or length(btrim(p_code)) not between 1 and 40
      or p_name is null or length(btrim(p_name)) not between 1 and 200 then
    raise exception 'Supplier code and name are required' using errcode = '22023';
  end if;
  insert into public.suppliers (
    tenant_id, code, name, phone, email, address
  ) values (
    p_tenant_id,
    upper(btrim(p_code)),
    btrim(p_name),
    nullif(btrim(p_phone), ''),
    nullif(btrim(p_email), ''),
    nullif(btrim(p_address), '')
  ) returning id into supplier_id;
  insert into public.audit_events (
    tenant_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, auth.uid(), 'supplier.created', 'supplier', supplier_id,
    pg_catalog.jsonb_build_object('code', upper(btrim(p_code)), 'name', btrim(p_name))
  );
  return supplier_id;
end;
$$;

create function public.create_purchase_order(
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
  v_product_id uuid;
  quantity numeric;
  unit_cost numeric;
  seen uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then raise exception 'Authentication is required' using errcode = '28000'; end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(p_tenant_id, array['owner','admin','manager','stock_clerk','accountant']) then
    raise exception 'Purchase access is required' using errcode = '42501';
  end if;
  if p_lines is null or pg_catalog.jsonb_typeof(p_lines) <> 'array'
      or jsonb_array_length(p_lines) between 1 and 100 is false then
    raise exception 'Purchase lines must contain between 1 and 100 items' using errcode = '22023';
  end if;

  insert into public.purchase_orders (
    tenant_id, branch_id, supplier_id, status, reference, notes, created_by, ordered_at
  ) values (
    p_tenant_id, p_branch_id, p_supplier_id, 'ordered',
    nullif(btrim(p_reference), ''), nullif(btrim(p_notes), ''),
    auth.uid(), now()
  ) returning id into purchase_id;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) <> 'object'
        or not (line_input ? 'product_id')
        or not (line_input ? 'quantity')
        or not (line_input ? 'unit_cost') then
      raise exception 'Each purchase line requires product_id, quantity, and unit_cost' using errcode = '22023';
    end if;
    v_product_id := (line_input ->> 'product_id')::uuid;
    quantity := (line_input ->> 'quantity')::numeric;
    unit_cost := (line_input ->> 'unit_cost')::numeric;
    if quantity <= 0 or quantity > 99999999999.999
        or unit_cost < 0 or unit_cost > 9999999999.9999
        or v_product_id = any(seen) then
      raise exception 'Purchase quantities, costs, or duplicate products are invalid' using errcode = '22023';
    end if;
    seen := pg_catalog.array_append(seen, v_product_id);
    if not exists (
      select 1 from public.products
      where tenant_id = p_tenant_id and id = v_product_id and is_active
    ) then
      raise exception 'Every purchase item must be an active product' using errcode = 'P0002';
    end if;
    insert into public.purchase_order_items (
      tenant_id, purchase_id, product_id, ordered_quantity, unit_cost
    ) values (
      p_tenant_id, purchase_id, v_product_id, quantity, unit_cost
    );
  end loop;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(), 'purchase.ordered', 'purchase', purchase_id,
    pg_catalog.jsonb_build_object('line_count', jsonb_array_length(p_lines))
  );
  return purchase_id;
end;
$$;

create function public.receive_purchase(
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
  if auth.uid() is null then raise exception 'Authentication is required' using errcode = '28000'; end if;
  select * into purchase from public.purchase_orders where id = p_purchase_id;
  if not found then raise exception 'Purchase order was not found' using errcode = 'P0002'; end if;
  if not public.can_access_branch(purchase.tenant_id, purchase.branch_id)
      or not public.has_tenant_role(purchase.tenant_id, array['owner','admin','manager','stock_clerk','accountant']) then
    raise exception 'Purchase receipt access is required' using errcode = '42501';
  end if;
  if purchase.status not in ('ordered','partial') then
    raise exception 'This purchase order cannot be received' using errcode = '22023';
  end if;
  if p_receipt_lines is null or pg_catalog.jsonb_typeof(p_receipt_lines) <> 'array'
      or jsonb_array_length(p_receipt_lines) between 1 and 100 is false then
    raise exception 'Receipt lines must contain between 1 and 100 items' using errcode = '22023';
  end if;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_receipt_lines)
  loop
    v_product_id := (line_input ->> 'product_id')::uuid;
    received_now := (line_input ->> 'quantity')::numeric;
    if v_product_id = any(seen_products) then
      raise exception 'A product may appear only once in a purchase receipt'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, v_product_id);
    select * into item
    from public.purchase_order_items
    where tenant_id = purchase.tenant_id
      and purchase_id = p_purchase_id
      and purchase_order_items.product_id = v_product_id;
    if not found or received_now <= 0 then
      raise exception 'Receipt product and quantity are invalid' using errcode = '22023';
    end if;
    remaining := item.ordered_quantity - item.received_quantity;
    if received_now > remaining then
      raise exception 'Received quantity exceeds the remaining purchase quantity' using errcode = '22023';
    end if;

    update public.purchase_order_items
    set received_quantity = received_quantity + received_now
    where tenant_id = purchase.tenant_id
      and purchase_id = p_purchase_id
      and purchase_order_items.product_id = v_product_id;

    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, reason, reference_id
    ) values (
      purchase.tenant_id, purchase.branch_id, v_product_id,
      received_now, 'purchase_receipt', p_purchase_id
    );

    update public.products
    set average_cost =
      case
        when coalesce((
          select sum(movement.quantity_delta) from public.stock_movements as movement
          where tenant_id = purchase.tenant_id
            and branch_id = purchase.branch_id
            and movement.product_id = v_product_id
        ), 0) <= received_now then item.unit_cost
        else ((average_cost * greatest(
          0,
          coalesce((
            select sum(movement.quantity_delta) from public.stock_movements as movement
            where tenant_id = purchase.tenant_id
              and branch_id = purchase.branch_id
              and movement.product_id = v_product_id
          ), 0) - received_now
        )) + (item.unit_cost * received_now)) /
          nullif((
            select sum(movement.quantity_delta) from public.stock_movements as movement
            where tenant_id = purchase.tenant_id
              and branch_id = purchase.branch_id
              and movement.product_id = v_product_id
          ), 0)
      end
    where tenant_id = purchase.tenant_id and id = v_product_id;
  end loop;

  select bool_and(received_quantity >= ordered_quantity)
    into all_received
  from public.purchase_order_items
  where tenant_id = purchase.tenant_id and purchase_id = p_purchase_id;

  update public.purchase_orders
  set status = case when all_received then 'received'::public.purchase_status else 'partial'::public.purchase_status end,
      received_at = case when all_received then now() else received_at end
  where tenant_id = purchase.tenant_id and id = p_purchase_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    purchase.tenant_id, purchase.branch_id, auth.uid(),
    'purchase.received', 'purchase', p_purchase_id,
    pg_catalog.jsonb_build_object('status', case when all_received then 'received' else 'partial' end)
  );
  return p_purchase_id;
end;
$$;

create function public.create_expense(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_category text,
  p_description text,
  p_amount numeric,
  p_expense_date date
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  expense_id uuid;
begin
  if auth.uid() is null then raise exception 'Authentication is required' using errcode = '28000'; end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(p_tenant_id, array['owner','admin','manager','accountant']) then
    raise exception 'Expense access is required' using errcode = '42501';
  end if;
  if p_category is null or length(btrim(p_category)) not between 1 and 80
      or p_description is null or length(btrim(p_description)) not between 1 and 240
      or p_amount is null or p_amount <= 0 or p_amount > 9999999999.9999
      or p_expense_date is null then
    raise exception 'Expense details are invalid' using errcode = '22023';
  end if;
  insert into public.expenses (
    tenant_id, branch_id, category, description, amount, expense_date, created_by
  ) values (
    p_tenant_id, p_branch_id, btrim(p_category), btrim(p_description),
    p_amount, p_expense_date, auth.uid()
  ) returning id into expense_id;
  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(), 'expense.created', 'expense', expense_id,
    pg_catalog.jsonb_build_object('category', btrim(p_category), 'amount', p_amount)
  );
  return expense_id;
end;
$$;

create function public.get_low_stock(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_threshold numeric default 5
)
returns table (
  product_id uuid,
  sku text,
  name text,
  quantity_on_hand numeric,
  average_cost numeric
) 
language sql
stable
security definer
set search_path = ''
as $$
  select product.id, product.sku, product.name,
         coalesce(sum(movement.quantity_delta), 0)::numeric,
         product.average_cost
  from public.products as product
  left join public.stock_movements as movement
    on movement.tenant_id = product.tenant_id
   and movement.branch_id = p_branch_id
   and movement.product_id = product.id
  where product.tenant_id = p_tenant_id
    and product.is_active
    and public.can_access_branch(p_tenant_id, p_branch_id)
  group by product.id, product.sku, product.name, product.average_cost
  having coalesce(sum(movement.quantity_delta), 0) <= p_threshold
  order by coalesce(sum(movement.quantity_delta), 0), product.name;
$$;

create function public.create_branch_transfer(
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
  if auth.uid() is null then raise exception 'Authentication is required' using errcode = '28000'; end if;
  if not public.can_access_branch(p_tenant_id, p_from_branch_id)
      or not public.can_access_branch(p_tenant_id, p_to_branch_id)
      or not public.has_tenant_role(p_tenant_id, array['owner','admin','manager','stock_clerk']) then
    raise exception 'Branch transfer access is required' using errcode = '42501';
  end if;
  if p_from_branch_id = p_to_branch_id then
    raise exception 'A transfer must use two different branches' using errcode = '22023';
  end if;
  if p_lines is null or pg_catalog.jsonb_typeof(p_lines) <> 'array'
      or jsonb_array_length(p_lines) between 1 and 100 is false then
    raise exception 'Transfer lines must contain between 1 and 100 items' using errcode = '22023';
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
    v_product_id := (line_input ->> 'product_id')::uuid;
    quantity := (line_input ->> 'quantity')::numeric;
    if v_product_id = any(seen_products) or quantity <= 0 or quantity > 99999999999.999 then
      raise exception 'Transfer quantities or duplicate products are invalid'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, v_product_id);

    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format('%s:%s:%s', p_tenant_id, p_from_branch_id, v_product_id),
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

create function public.receive_branch_transfer(
  p_transfer_id uuid,
  p_receipt_lines jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  transfer public.branch_transfers%rowtype;
  line_input jsonb;
  item public.branch_transfer_items%rowtype;
  omitted_item public.branch_transfer_items%rowtype;
  v_product_id uuid;
  received_now numeric;
  discrepancy jsonb := '{}'::jsonb;
  item_discrepancy numeric;
  seen_products uuid[] := array[]::uuid[];
  any_discrepancy boolean := false;
begin
  if auth.uid() is null then raise exception 'Authentication is required' using errcode = '28000'; end if;
  select * into transfer
  from public.branch_transfers
  where id = p_transfer_id;
  if not found then raise exception 'Branch transfer was not found' using errcode = 'P0002'; end if;
  if transfer.status <> 'in_transit' then
    raise exception 'This transfer cannot be received' using errcode = '22023';
  end if;
  if not public.can_access_branch(transfer.tenant_id, transfer.to_branch_id)
      or not public.has_tenant_role(transfer.tenant_id, array['owner','admin','manager','stock_clerk']) then
    raise exception 'Receiving branch access is required' using errcode = '42501';
  end if;
  if p_receipt_lines is null or pg_catalog.jsonb_typeof(p_receipt_lines) <> 'array'
      or jsonb_array_length(p_receipt_lines) between 1 and 100 is false then
    raise exception 'Receipt lines must contain between 1 and 100 items' using errcode = '22023';
  end if;

  for line_input in select value from pg_catalog.jsonb_array_elements(p_receipt_lines)
  loop
    v_product_id := (line_input ->> 'product_id')::uuid;
    received_now := (line_input ->> 'quantity')::numeric;
    if v_product_id = any(seen_products) or received_now < 0 then
      raise exception 'Transfer receipt quantities or duplicate products are invalid'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, v_product_id);
    select * into item
    from public.branch_transfer_items as item_row
    where item_row.tenant_id = transfer.tenant_id
      and item_row.transfer_id = p_transfer_id
      and item_row.product_id = v_product_id;
    if not found then
      raise exception 'Receipt product was not dispatched in this transfer'
        using errcode = '22023';
    end if;
    if received_now > item.dispatched_quantity then
      raise exception 'Received quantity cannot exceed dispatched quantity'
        using errcode = '22023';
    end if;

    update public.branch_transfer_items as transfer_item
    set received_quantity = received_now
    where tenant_id = transfer.tenant_id
      and transfer_id = p_transfer_id
      and transfer_item.product_id = v_product_id;

    if received_now > 0 then
      insert into public.stock_movements (
        tenant_id, branch_id, product_id, quantity_delta,
        reason, reference_id
      ) values (
        transfer.tenant_id, transfer.to_branch_id, v_product_id,
        received_now, 'transfer_in', p_transfer_id
      );
    end if;
    item_discrepancy := received_now - item.dispatched_quantity;
    if item_discrepancy <> 0 then
      any_discrepancy := true;
      discrepancy := discrepancy || pg_catalog.jsonb_build_object(
        v_product_id::text,
        pg_catalog.jsonb_build_object(
          'dispatched', item.dispatched_quantity,
          'received', received_now,
          'difference', item_discrepancy
        )
      );
    end if;
  end loop;

  for omitted_item in
    select omitted_row.*
    from public.branch_transfer_items as omitted_row
    where omitted_item.tenant_id = transfer.tenant_id
      and omitted_item.transfer_id = p_transfer_id
      and omitted_item.product_id <> all(seen_products)
  loop
    update public.branch_transfer_items as transfer_item
    set received_quantity = 0
    where transfer_item.tenant_id = transfer.tenant_id
      and transfer_item.transfer_id = p_transfer_id
      and transfer_item.product_id = omitted_item.product_id;
    any_discrepancy := true;
    discrepancy := discrepancy || pg_catalog.jsonb_build_object(
      omitted_item.product_id::text,
      pg_catalog.jsonb_build_object(
        'dispatched', item.dispatched_quantity,
        'received', 0,
        'difference', -item.dispatched_quantity
      )
    );
  end loop;

  update public.branch_transfers
  set status = case when any_discrepancy then 'discrepancy'::public.transfer_status else 'completed'::public.transfer_status end,
      discrepancy = discrepancy,
      received_at = now()
  where tenant_id = transfer.tenant_id and id = p_transfer_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    transfer.tenant_id, transfer.to_branch_id, auth.uid(),
    'transfer.received', 'transfer', p_transfer_id,
    pg_catalog.jsonb_build_object(
      'status', case when any_discrepancy then 'discrepancy' else 'completed' end,
      'discrepancy', discrepancy
    )
  );
  return p_transfer_id;
end;
$$;

alter table public.suppliers enable row level security;
alter table public.purchase_orders enable row level security;
alter table public.purchase_order_items enable row level security;
alter table public.branch_transfers enable row level security;
alter table public.branch_transfer_items enable row level security;
alter table public.expenses enable row level security;

revoke all on table
  public.suppliers,
  public.purchase_orders,
  public.purchase_order_items,
  public.branch_transfers,
  public.branch_transfer_items,
  public.expenses
from anon, authenticated;

grant select on public.suppliers to authenticated;
grant select on public.purchase_orders to authenticated;
grant select on public.purchase_order_items to authenticated;
grant select on public.branch_transfers to authenticated;
grant select on public.branch_transfer_items to authenticated;
grant select on public.expenses to authenticated;

create policy suppliers_select_tenant
  on public.suppliers for select to authenticated
  using (public.is_tenant_member(tenant_id));
create policy purchase_orders_select_branch
  on public.purchase_orders for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));
create policy purchase_items_select_branch
  on public.purchase_order_items for select to authenticated
  using (exists (
    select 1 from public.purchase_orders purchase
    where purchase.tenant_id = purchase_order_items.tenant_id
      and purchase.id = purchase_order_items.purchase_id
      and public.can_access_branch(purchase.tenant_id, purchase.branch_id)
  ));
create policy transfers_select_branch
  on public.branch_transfers for select to authenticated
  using (
    public.can_access_branch(tenant_id, from_branch_id)
    or public.can_access_branch(tenant_id, to_branch_id)
  );
create policy transfer_items_select_branch
  on public.branch_transfer_items for select to authenticated
  using (exists (
    select 1 from public.branch_transfers transfer
    where transfer.tenant_id = branch_transfer_items.tenant_id
      and transfer.id = branch_transfer_items.transfer_id
      and (
        public.can_access_branch(transfer.tenant_id, transfer.from_branch_id)
        or public.can_access_branch(transfer.tenant_id, transfer.to_branch_id)
      )
  ));
create policy expenses_select_branch
  on public.expenses for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

revoke all on function public.create_supplier(uuid, text, text, text, text, text)
  from public, anon;
revoke all on function public.create_purchase_order(uuid, uuid, uuid, text, text, jsonb)
  from public, anon;
revoke all on function public.receive_purchase(uuid, jsonb)
  from public, anon;
revoke all on function public.create_expense(uuid, uuid, text, text, numeric, date)
  from public, anon;
revoke all on function public.get_low_stock(uuid, uuid, numeric)
  from public, anon;
revoke all on function public.create_branch_transfer(uuid, uuid, uuid, text, text, jsonb)
  from public, anon;
revoke all on function public.receive_branch_transfer(uuid, jsonb)
  from public, anon;

grant execute on function public.create_supplier(uuid, text, text, text, text, text)
  to authenticated;
grant execute on function public.create_purchase_order(uuid, uuid, uuid, text, text, jsonb)
  to authenticated;
grant execute on function public.receive_purchase(uuid, jsonb)
  to authenticated;
grant execute on function public.create_expense(uuid, uuid, text, text, numeric, date)
  to authenticated;
grant execute on function public.get_low_stock(uuid, uuid, numeric)
  to authenticated;
grant execute on function public.create_branch_transfer(uuid, uuid, uuid, text, text, jsonb)
  to authenticated;
grant execute on function public.receive_branch_transfer(uuid, jsonb)
  to authenticated;
