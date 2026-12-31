create table public.momo_payments (
  reference_id uuid primary key,
  sale_id uuid not null unique,
  tenant_id uuid not null,
  branch_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  amount numeric(14, 2) not null check (amount > 0),
  currency_code text not null check (currency_code = 'GHS'),
  request_lines jsonb not null check (jsonb_typeof(request_lines) = 'array'),
  item_snapshots jsonb not null check (jsonb_typeof(item_snapshots) = 'array'),
  status text not null default 'pending'
    check (status in ('pending', 'successful', 'failed')),
  request_state text not null default 'created'
    check (request_state in ('created', 'accepted', 'unknown')),
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  check ((status = 'pending') = (settled_at is null))
);

create index momo_payments_actor_branch_idx
  on public.momo_payments(tenant_id, branch_id, status, created_at desc);

alter table public.momo_payments enable row level security;
revoke all on table public.momo_payments from public, anon, authenticated;

create function public.prepare_momo_payment(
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
  product_id_text text;
  quantity_text text;
  line_product_id uuid;
  quantity numeric;
  product_price numeric(14, 4);
  product_name text;
  product_sku text;
  line_total numeric(14, 4);
  current_quantity numeric;
  subtotal numeric(14, 4) := 0;
  payment_amount numeric(14, 2);
  new_reference_id uuid;
  tenant_currency text;
  normalized_lines jsonb := '[]'::jsonb;
  item_snapshots jsonb := '[]'::jsonb;
  seen_products uuid[] := array[]::uuid[];
  line_record record;
begin
  if actor_id is null then
    raise exception 'Authentication is required to start a Mobile Money payment'
      using errcode = '28000';
  end if;
  if p_sale_id is null then
    raise exception 'A sale id is required'
      using errcode = '22023';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner', 'admin', 'manager', 'cashier']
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

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('sale:%s:%s', p_tenant_id, p_sale_id),
      0
    )
  );

  select payment.*
    into existing_payment
  from public.momo_payments as payment
  where payment.sale_id = p_sale_id;
  if found then
    if existing_payment.tenant_id <> p_tenant_id
        or existing_payment.branch_id <> p_branch_id
        or existing_payment.actor_user_id <> actor_id
        or existing_payment.request_lines <> normalized_lines then
      raise exception 'Sale id was already used for a different checkout'
        using errcode = '23505';
    end if;
    return pg_catalog.jsonb_build_object(
      'created', false,
      'reference_id', existing_payment.reference_id,
      'sale_id', existing_payment.sale_id,
      'amount', existing_payment.amount::text,
      'currency_code', existing_payment.currency_code,
      'status', existing_payment.status,
      'request_state', existing_payment.request_state
    );
  end if;

  if exists (
    select 1 from public.sales as sale where sale.id = p_sale_id
  ) then
    raise exception 'Sale id was already used'
      using errcode = '23505';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('momo-pending:%s:%s', p_tenant_id, p_branch_id),
      0
    )
  );
  if (
    select count(*)
    from public.momo_payments as payment
    where payment.tenant_id = p_tenant_id
      and payment.branch_id = p_branch_id
      and payment.status = 'pending'
  ) >= 20 then
    raise exception 'Resolve pending Mobile Money payments before starting another'
      using errcode = '22023';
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
  if tenant_currency <> 'GHS' then
    raise exception 'MTN Ghana MoMo is available only for GHS businesses'
      using errcode = '22023';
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
    item_snapshots := item_snapshots
      || pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'product_id', line_product_id,
          'quantity', quantity,
          'unit_price', product_price,
          'product_sku', product_sku,
          'product_name', product_name,
          'line_total', line_total
        )
      );
  end loop;

  if subtotal <= 0 then
    raise exception 'Sale total must be greater than zero'
      using errcode = '22023';
  end if;
  if subtotal <> pg_catalog.round(subtotal, 2) then
    raise exception 'MTN Ghana MoMo requires a sale total with at most two decimals'
      using errcode = '22023';
  end if;
  payment_amount := subtotal;

  insert into public.momo_payments (
    reference_id, sale_id, tenant_id, branch_id, actor_user_id,
    amount, currency_code, request_lines, item_snapshots
  )
  values (
    gen_random_uuid(), p_sale_id, p_tenant_id, p_branch_id, actor_id,
    payment_amount, tenant_currency, normalized_lines, item_snapshots
  )
  returning reference_id into new_reference_id;

  for line_input in
    select value
    from pg_catalog.jsonb_array_elements(normalized_lines)
    order by (value ->> 'product_id')::uuid
  loop
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta,
      reason, reference_id
    )
    values (
      p_tenant_id,
      p_branch_id,
      (line_input ->> 'product_id')::uuid,
      -((line_input ->> 'quantity')::numeric),
      'momo_reservation',
      p_sale_id
    );
  end loop;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  )
  values (
    p_tenant_id,
    p_branch_id,
    actor_id,
    'momo.payment_initiated',
    'momo_payment',
    p_sale_id,
    pg_catalog.jsonb_build_object(
      'amount', payment_amount,
      'currency_code', tenant_currency,
      'line_count', jsonb_array_length(normalized_lines)
    )
  );

  return pg_catalog.jsonb_build_object(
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

create function public.get_momo_payment(p_reference_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  payment public.momo_payments%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required to check a Mobile Money payment'
      using errcode = '28000';
  end if;

  select stored_payment.*
    into payment
  from public.momo_payments as stored_payment
  where stored_payment.reference_id = p_reference_id
    and public.can_access_branch(
      stored_payment.tenant_id, stored_payment.branch_id
    )
    and public.has_tenant_role(
      stored_payment.tenant_id, array['owner', 'admin', 'manager', 'cashier']
    );
  if not found then
    raise exception 'Mobile Money payment was not found'
      using errcode = 'P0002';
  end if;

  return pg_catalog.jsonb_build_object(
    'reference_id', payment.reference_id,
    'sale_id', payment.sale_id,
    'amount', payment.amount::text,
    'currency_code', payment.currency_code,
    'status', payment.status,
    'request_state', payment.request_state
  );
end;
$$;

create function public.list_pending_momo_payments(
  p_tenant_id uuid,
  p_branch_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication is required to list pending Mobile Money payments'
      using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id, array['owner', 'admin', 'manager', 'cashier']
      ) then
    raise exception 'Checkout access is required for this branch'
      using errcode = '42501';
  end if;

  return coalesce(
    (
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'reference_id', payment.reference_id,
          'sale_id', payment.sale_id,
          'tenant_id', payment.tenant_id,
          'branch_id', payment.branch_id,
          'amount', payment.amount::text,
          'currency_code', payment.currency_code,
          'request_state', payment.request_state,
          'request_lines', payment.request_lines,
          'created_at', payment.created_at
        )
        order by payment.created_at desc
      )
      from (
        select stored_payment.*
        from public.momo_payments as stored_payment
        where stored_payment.tenant_id = p_tenant_id
          and stored_payment.branch_id = p_branch_id
          and stored_payment.status = 'pending'
        order by stored_payment.created_at desc
        limit 20
      ) as payment
    ),
    '[]'::jsonb
  );
end;
$$;

create function public.record_momo_request_state(
  p_reference_id uuid,
  p_request_state text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_request_state not in ('accepted', 'unknown') then
    raise exception 'Unsupported Mobile Money request state'
      using errcode = '22023';
  end if;
  update public.momo_payments
  set request_state = p_request_state
  where reference_id = p_reference_id
    and status = 'pending';
  if not found then
    raise exception 'Pending Mobile Money payment was not found'
      using errcode = 'P0002';
  end if;
end;
$$;

create function public.settle_momo_payment(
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
  line_input jsonb;
  item_input jsonb;
  product_id uuid;
  quantity numeric(14, 3);
  item_price numeric(14, 4);
  item_total numeric(14, 4);
  line_count integer;
  existing_sale public.sales%rowtype;
  payment_tenant_id uuid;
  payment_sale_id uuid;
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
    raise exception 'Mobile Money payment was not found'
      using errcode = 'P0002';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      pg_catalog.format('sale:%s:%s', payment_tenant_id, payment_sale_id),
      0
    )
  );

  select stored_payment.*
    into payment
  from public.momo_payments as stored_payment
  where stored_payment.reference_id = p_reference_id
  for update;
  if not found then
    raise exception 'Mobile Money payment was not found'
      using errcode = 'P0002';
  end if;
  if p_provider_external_id is distinct from payment.sale_id::text
      or p_provider_amount::numeric <> payment.amount then
    raise exception 'MTN payment details do not match the pending sale'
      using errcode = '22023';
  end if;

  if payment.status <> 'pending' then
    return pg_catalog.jsonb_build_object(
      'sale_id', payment.sale_id,
      'status', payment.status
    );
  end if;

  for line_input in
    select value
    from pg_catalog.jsonb_array_elements(payment.request_lines)
    order by (value ->> 'product_id')::uuid
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(
        pg_catalog.format(
          '%s:%s:%s',
          payment.tenant_id,
          payment.branch_id,
          (line_input ->> 'product_id')::uuid
        ),
        0
      )
    );
  end loop;

  if p_provider_status = 'FAILED' then
    for line_input in
      select value from pg_catalog.jsonb_array_elements(payment.request_lines)
    loop
      insert into public.stock_movements (
        tenant_id, branch_id, product_id, quantity_delta,
        reason, reference_id
      )
      values (
        payment.tenant_id,
        payment.branch_id,
        (line_input ->> 'product_id')::uuid,
        (line_input ->> 'quantity')::numeric,
        'momo_release',
        payment.sale_id
      );
    end loop;

    update public.momo_payments
    set status = 'failed', settled_at = now()
    where reference_id = p_reference_id;

    insert into public.audit_events (
      tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
    )
    values (
      payment.tenant_id,
      payment.branch_id,
      payment.actor_user_id,
      'momo.payment_failed',
      'momo_payment',
      payment.sale_id,
      pg_catalog.jsonb_build_object(
        'amount', payment.amount,
        'currency_code', payment.currency_code
      )
    );

    return pg_catalog.jsonb_build_object(
      'sale_id', payment.sale_id,
      'status', 'failed'
    );
  end if;

  select sale.*
    into existing_sale
  from public.sales as sale
  where sale.id = payment.sale_id;
  if found then
    raise exception 'Sale id was already used'
      using errcode = '23505';
  end if;

  line_count := jsonb_array_length(payment.request_lines);
  insert into public.sales (
    id, tenant_id, branch_id, created_by, subtotal, total, currency_code,
    request_lines, request_payments
  )
  values (
    payment.sale_id,
    payment.tenant_id,
    payment.branch_id,
    payment.actor_user_id,
    payment.amount,
    payment.amount,
    payment.currency_code,
    payment.request_lines,
    pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'method', 'mobile_money',
        'amount', payment.amount
      )
    )
  );

  for item_input in
    select value
    from pg_catalog.jsonb_array_elements(payment.item_snapshots)
    order by (value ->> 'product_id')::uuid
  loop
    product_id := (item_input ->> 'product_id')::uuid;
    quantity := (item_input ->> 'quantity')::numeric;
    item_price := (item_input ->> 'unit_price')::numeric;
    item_total := (item_input ->> 'line_total')::numeric;

    insert into public.sale_items (
      tenant_id, sale_id, product_id, product_sku, product_name,
      quantity, unit_price, line_total
    )
    values (
      payment.tenant_id,
      payment.sale_id,
      product_id,
      item_input ->> 'product_sku',
      item_input ->> 'product_name',
      quantity,
      item_price,
      item_total
    );

    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, reason, reference_id
    )
    values (
      payment.tenant_id,
      payment.branch_id,
      product_id,
      quantity,
      'momo_release',
      payment.sale_id
    );
    insert into public.stock_movements (
      tenant_id, branch_id, product_id, quantity_delta, reason, reference_id
    )
    values (
      payment.tenant_id,
      payment.branch_id,
      product_id,
      -quantity,
      'sale',
      payment.sale_id
    );
  end loop;

  insert into public.sale_payments (
    tenant_id, sale_id, method, amount, verification_status
  )
  values (
    payment.tenant_id,
    payment.sale_id,
    'mobile_money',
    payment.amount,
    'verified'
  );

  update public.momo_payments
  set status = 'successful', settled_at = now()
  where reference_id = p_reference_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  )
  values (
    payment.tenant_id,
    payment.branch_id,
    payment.actor_user_id,
    'sale.completed',
    'sale',
    payment.sale_id,
    pg_catalog.jsonb_build_object(
      'total', payment.amount,
      'currency_code', payment.currency_code,
      'line_count', line_count,
      'payment_count', 1,
      'payment_method', 'mobile_money'
    )
  );

  return pg_catalog.jsonb_build_object(
    'sale_id', payment.sale_id,
    'status', 'successful'
  );
end;
$$;

revoke all on function public.prepare_momo_payment(uuid, uuid, uuid, jsonb)
  from public, anon;
revoke all on function public.get_momo_payment(uuid)
  from public, anon;
revoke all on function public.list_pending_momo_payments(uuid, uuid)
  from public, anon;
revoke all on function public.record_momo_request_state(uuid, text)
  from public, anon, authenticated;
revoke all on function public.settle_momo_payment(uuid, text, text, text, text)
  from public, anon, authenticated;

grant execute on function public.prepare_momo_payment(uuid, uuid, uuid, jsonb)
  to authenticated;
grant execute on function public.get_momo_payment(uuid)
  to authenticated;
grant execute on function public.list_pending_momo_payments(uuid, uuid)
  to authenticated;
grant execute on function public.record_momo_request_state(uuid, text)
  to service_role;
grant execute on function public.settle_momo_payment(uuid, text, text, text, text)
  to service_role;
