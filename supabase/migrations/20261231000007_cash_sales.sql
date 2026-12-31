create table public.sales (
  id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  branch_id uuid not null,
  created_by uuid not null references auth.users(id) on delete restrict,
  status text not null default 'completed'
    check (status in ('completed')),
  subtotal numeric(14, 4) not null check (subtotal >= 0),
  total numeric(14, 4) not null check (total >= 0),
  currency_code text not null check (currency_code ~ '^[A-Z]{3}$'),
  request_lines jsonb not null check (jsonb_typeof(request_lines) = 'array'),
  request_payments jsonb not null check (jsonb_typeof(request_payments) = 'array'),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  check (subtotal = total)
);

create table public.sale_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  sale_id uuid not null,
  product_id uuid not null,
  product_sku text not null,
  product_name text not null,
  quantity numeric(14, 3) not null check (quantity > 0),
  unit_price numeric(14, 4) not null check (unit_price >= 0),
  line_total numeric(14, 4) not null check (line_total >= 0),
  foreign key (tenant_id, sale_id)
    references public.sales(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict,
  unique (tenant_id, sale_id, product_id)
);

create table public.sale_payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  sale_id uuid not null,
  method text not null check (method in ('cash', 'mobile_money', 'bank_transfer')),
  amount numeric(14, 4) not null check (amount > 0),
  verification_status text not null
    check (verification_status in ('verified', 'pending_verification')),
  foreign key (tenant_id, sale_id)
    references public.sales(tenant_id, id) on delete restrict
);

create index sales_branch_time_idx
  on public.sales(tenant_id, branch_id, created_at desc);
create index sale_items_sale_idx on public.sale_items(tenant_id, sale_id);
create index sale_payments_sale_idx on public.sale_payments(tenant_id, sale_id);

create function public.complete_sale(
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
  line_product_id uuid;
  product_id_text text;
  quantity_text text;
  quantity numeric;
  product_price numeric(14, 4);
  product_name text;
  product_sku text;
  line_total numeric;
  current_quantity numeric;
  subtotal numeric := 0;
  payment_amount numeric;
  payment_amount_text text;
  payment_total numeric := 0;
  payment_method text;
  tenant_currency text;
  normalized_lines jsonb := '[]'::jsonb;
  normalized_payments jsonb := '[]'::jsonb;
  line_count integer;
  payment_count integer;
  seen_products uuid[] := array[]::uuid[];
  line_record record;
begin
  if actor_id is null then
    raise exception 'Authentication is required to complete a sale'
      using errcode = '28000';
  end if;

  if p_sale_id is null then
    raise exception 'A sale id is required'
      using errcode = '22023';
  end if;

  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required to complete a sale'
      using errcode = '42501';
  end if;

  if not public.has_tenant_role(
    p_tenant_id, array['owner', 'admin', 'manager', 'cashier']
  ) then
    raise exception 'Checkout access is required to complete a sale'
      using errcode = '42501';
  end if;

  if p_lines is null
      or pg_catalog.jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'Sale lines must be provided as an array'
      using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'A sale must contain between 1 and 100 product lines'
      using errcode = '22023';
  end if;

  if p_payments is null
      or pg_catalog.jsonb_typeof(p_payments) is distinct from 'array' then
    raise exception 'Payment allocations must be provided as an array'
      using errcode = '22023';
  end if;
  if jsonb_array_length(p_payments) not between 1 and 10 then
    raise exception 'A sale must contain between 1 and 10 payment allocations'
      using errcode = '22023';
  end if;

  line_count := jsonb_array_length(p_lines);
  payment_count := jsonb_array_length(p_payments);

  for line_input in
    select value from pg_catalog.jsonb_array_elements(p_lines)
  loop
    if pg_catalog.jsonb_typeof(line_input) <> 'object'
        or not (line_input ? 'product_id')
        or not (line_input ? 'quantity') then
      raise exception 'Each sale line requires a product id and quantity'
        using errcode = '22023';
    end if;

    product_id_text := line_input ->> 'product_id';
    quantity_text := line_input ->> 'quantity';
    if product_id_text is null
        or product_id_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or quantity_text is null
        or quantity_text !~ '^[0-9]+([.][0-9]{1,3})?$' then
      raise exception 'Sale product ids and quantities have an invalid format'
        using errcode = '22023';
    end if;

    line_product_id := product_id_text::uuid;
    quantity := quantity_text::numeric;
    if quantity <= 0 or quantity > 99999999999.999 then
      raise exception 'Sale quantities must be positive and within the supported range'
        using errcode = '22023';
    end if;

    if line_product_id = any(seen_products) then
      raise exception 'A product may appear only once in a sale'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, line_product_id);

    normalized_lines := normalized_lines
      || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'product_id', line_product_id,
          'quantity', quantity
        )
      );
  end loop;

  for payment_input in
    select value from pg_catalog.jsonb_array_elements(p_payments)
  loop
    if pg_catalog.jsonb_typeof(payment_input) <> 'object'
        or not (payment_input ? 'method')
        or not (payment_input ? 'amount') then
      raise exception 'Each payment allocation requires a method and amount'
        using errcode = '22023';
    end if;

    payment_method := payment_input ->> 'method';
    payment_amount_text := payment_input ->> 'amount';
    if payment_method is distinct from 'cash' then
      raise exception 'Only verified cash payments are enabled for this checkout'
        using errcode = '22023';
    end if;
    if payment_amount_text is null
        or payment_amount_text !~ '^[0-9]+([.][0-9]{1,4})?$' then
      raise exception 'Payment amounts must be positive with at most four decimals'
        using errcode = '22023';
    end if;

    payment_amount := payment_amount_text::numeric;
    if payment_amount <= 0 or payment_amount > 9999999999.9999 then
      raise exception 'Payment amounts are outside the supported range'
        using errcode = '22023';
    end if;

    payment_total := payment_total + payment_amount;
    normalized_payments := normalized_payments
      || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'method', payment_method,
          'amount', payment_amount
        )
      );
  end loop;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('sale:%s:%s', p_tenant_id, p_sale_id),
      0
    )
  );

  select sale.*
    into existing_sale
  from public.sales as sale
  where sale.id = p_sale_id;

  if found then
    if existing_sale.tenant_id = p_tenant_id
        and existing_sale.branch_id = p_branch_id
        and existing_sale.created_by = actor_id
        and existing_sale.request_lines = normalized_lines
        and existing_sale.request_payments = normalized_payments then
      return p_sale_id;
    end if;

    raise exception 'Sale id was already used for a different checkout'
      using errcode = '23505';
  end if;

  for line_record in
    select (value ->> 'product_id')::uuid as id
    from pg_catalog.jsonb_array_elements(normalized_lines)
    order by id
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format(
          '%s:%s:%s', p_tenant_id, p_branch_id, line_record.id
        ),
        0
      )
    );
  end loop;

  select tenant.currency_code
    into tenant_currency
  from public.tenants as tenant
  where tenant.id = p_tenant_id;

  if not found then
    raise exception 'Business was not found'
      using errcode = 'P0002';
  end if;

  for line_input in
    select value
    from pg_catalog.jsonb_array_elements(normalized_lines)
    order by (value ->> 'product_id')::uuid
  loop
    line_product_id := (line_input ->> 'product_id')::uuid;
    quantity := (line_input ->> 'quantity')::numeric;

    select product.unit_price, product.name, product.sku
      into product_price, product_name, product_sku
    from public.products as product
    where product.tenant_id = p_tenant_id
      and product.id = line_product_id
      and product.is_active
    for share;

    if not found then
      raise exception 'Every sale item must be an active product in this business'
        using errcode = 'P0002';
    end if;

    line_total := pg_catalog.round(quantity * product_price, 4);
    if line_total > 9999999999.9999 then
      raise exception 'Sale line total exceeds the supported range'
        using errcode = '22023';
    end if;

    select coalesce(sum(movement.quantity_delta), 0)
      into current_quantity
    from public.stock_movements as movement
    where movement.tenant_id = p_tenant_id
      and movement.branch_id = p_branch_id
      and movement.product_id = line_product_id;

    if current_quantity < quantity then
      raise exception 'Insufficient stock for product %', product_sku
        using errcode = '22023';
    end if;

    subtotal := subtotal + line_total;
    if subtotal > 9999999999.9999 then
      raise exception 'Sale total exceeds the supported range'
        using errcode = '22023';
    end if;
  end loop;

  if payment_total <> subtotal then
    raise exception 'Payment allocations must equal the sale total'
      using errcode = '22023';
  end if;
  if subtotal <= 0 then
    raise exception 'Sale total must be greater than zero'
      using errcode = '22023';
  end if;

  insert into public.sales (
    id, tenant_id, branch_id, created_by, subtotal, total, currency_code,
    request_lines, request_payments
  )
  values (
    p_sale_id, p_tenant_id, p_branch_id, actor_id, subtotal, subtotal,
    tenant_currency, normalized_lines, normalized_payments
  );

  for line_input in
    select value
    from pg_catalog.jsonb_array_elements(normalized_lines)
    order by (value ->> 'product_id')::uuid
  loop
    line_product_id := (line_input ->> 'product_id')::uuid;
    quantity := (line_input ->> 'quantity')::numeric;

    select product.unit_price, product.name, product.sku
      into product_price, product_name, product_sku
    from public.products as product
    where product.tenant_id = p_tenant_id
      and product.id = line_product_id;

    line_total := pg_catalog.round(quantity * product_price, 4);
    insert into public.sale_items (
      tenant_id, sale_id, product_id, product_sku, product_name,
      quantity, unit_price, line_total
    )
    values (
      p_tenant_id, p_sale_id, line_product_id, product_sku, product_name,
      quantity, product_price, line_total
    );

    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, reason, reference_id
    )
    values (
      p_tenant_id, p_branch_id, line_product_id, -quantity, 'sale', p_sale_id
    );
  end loop;

  for payment_input in
    select value from pg_catalog.jsonb_array_elements(normalized_payments)
  loop
    insert into public.sale_payments (
      tenant_id, sale_id, method, amount, verification_status
    )
    values (
      p_tenant_id, p_sale_id, payment_input ->> 'method',
      (payment_input ->> 'amount')::numeric, 'verified'
    );
  end loop;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  )
  values (
    p_tenant_id,
    p_branch_id,
    actor_id,
    'sale.completed',
    'sale',
    p_sale_id,
    pg_catalog.jsonb_build_object(
      'total', subtotal,
      'currency_code', tenant_currency,
      'line_count', line_count,
      'payment_count', payment_count
    )
  );

  return p_sale_id;
end;
$$;

revoke all on function public.complete_sale(uuid, uuid, uuid, jsonb, jsonb)
  from public, anon;
grant execute on function public.complete_sale(uuid, uuid, uuid, jsonb, jsonb)
  to authenticated;

alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.sale_payments enable row level security;

revoke all on table public.sales, public.sale_items, public.sale_payments
  from public, anon, authenticated;
grant select (
  id, tenant_id, branch_id, created_by, status, subtotal, total, currency_code,
  created_at
) on public.sales to authenticated;
grant select (
  id, tenant_id, sale_id, product_id, product_sku, product_name, quantity,
  unit_price, line_total
) on public.sale_items to authenticated;
grant select (
  id, tenant_id, sale_id, method, amount, verification_status
) on public.sale_payments to authenticated;

create policy sales_select_branch
  on public.sales for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

create policy sale_items_select_branch
  on public.sale_items for select to authenticated
  using (
    exists (
      select 1
      from public.sales as sale
      where sale.tenant_id = sale_items.tenant_id
        and sale.id = sale_items.sale_id
        and public.can_access_branch(sale.tenant_id, sale.branch_id)
    )
  );

create policy sale_payments_select_branch
  on public.sale_payments for select to authenticated
  using (
    exists (
      select 1
      from public.sales as sale
      where sale.tenant_id = sale_payments.tenant_id
        and sale.id = sale_payments.sale_id
        and public.can_access_branch(sale.tenant_id, sale.branch_id)
    )
  );
