create type public.cash_session_status as enum (
  'open',
  'closed'
);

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
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select transfer_row.* into transfer
  from public.branch_transfers as transfer_row
  where transfer_row.id = p_transfer_id;
  if not found then
    raise exception 'Branch transfer was not found' using errcode = 'P0002';
  end if;
  if transfer.status <> 'in_transit' then
    raise exception 'This transfer cannot be received' using errcode = '22023';
  end if;
  if not public.can_access_branch(transfer.tenant_id, transfer.to_branch_id)
      or not public.has_tenant_role(
        transfer.tenant_id,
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

  for line_input in select value from pg_catalog.jsonb_array_elements(p_receipt_lines)
  loop
    v_product_id := (line_input ->> 'product_id')::uuid;
    received_now := (line_input ->> 'quantity')::numeric;
    if v_product_id = any(seen_products) or received_now < 0 then
      raise exception 'Transfer receipt quantities or duplicate products are invalid'
        using errcode = '22023';
    end if;
    seen_products := pg_catalog.array_append(seen_products, v_product_id);

    select item_row.* into item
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
    where transfer_item.tenant_id = transfer.tenant_id
      and transfer_item.transfer_id = p_transfer_id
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
    select item_row.*
    from public.branch_transfer_items as item_row
    where item_row.tenant_id = transfer.tenant_id
      and item_row.transfer_id = p_transfer_id
      and item_row.product_id <> all(seen_products)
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
        'dispatched', omitted_item.dispatched_quantity,
        'received', 0,
        'difference', -omitted_item.dispatched_quantity
      )
    );
  end loop;

  update public.branch_transfers
  set status =
        case
          when any_discrepancy then 'discrepancy'::public.transfer_status
          else 'completed'::public.transfer_status
        end,
      discrepancy = discrepancy,
      received_at = now()
  where tenant_id = transfer.tenant_id
    and id = p_transfer_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    transfer.tenant_id, transfer.to_branch_id, auth.uid(),
    'transfer.received', 'transfer', p_transfer_id,
    pg_catalog.jsonb_build_object(
      'status',
      case
        when any_discrepancy then 'discrepancy'
        else 'completed'
      end,
      'discrepancy', discrepancy
    )
  );
  return p_transfer_id;
end;
$$;

create table public.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  opened_by uuid not null references auth.users(id) on delete restrict,
  closed_by uuid references auth.users(id) on delete restrict,
  status public.cash_session_status not null default 'open',
  opening_float numeric(14, 4) not null check (opening_float >= 0),
  counted_cash numeric(14, 4),
  expected_cash numeric(14, 4),
  difference numeric(14, 4),
  notes text,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  unique (tenant_id, id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict
);

create unique index cash_session_one_open_per_branch
  on public.cash_sessions(tenant_id, branch_id)
  where status = 'open';

alter table public.sale_payments
  add column cash_session_id uuid;

alter table public.sale_payments
  add foreign key (tenant_id, cash_session_id)
    references public.cash_sessions(tenant_id, id) on delete restrict;

create function public.open_cash_session(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_opening_float numeric,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  session_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id,
        array['owner','admin','manager','cashier','accountant']
      ) then
    raise exception 'Cash session access is required' using errcode = '42501';
  end if;
  if p_opening_float is null
      or p_opening_float < 0
      or p_opening_float > 9999999999.9999
      or p_opening_float <> round(p_opening_float, 4) then
    raise exception 'Opening float is invalid' using errcode = '22023';
  end if;

  insert into public.cash_sessions (
    tenant_id, branch_id, opened_by, status, opening_float, notes
  ) values (
    p_tenant_id, p_branch_id, auth.uid(), 'open', p_opening_float,
    nullif(btrim(p_notes), '')
  ) returning id into session_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(),
    'cash_session.opened', 'cash_session', session_id,
    pg_catalog.jsonb_build_object('opening_float', p_opening_float)
  );
  return session_id;
end;
$$;

create function public.close_cash_session(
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
  session public.cash_sessions%rowtype;
  cash_sales numeric(14, 4);
  expected numeric(14, 4);
  difference numeric(14, 4);
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select session.* into session
  from public.cash_sessions as session
  where session.id = p_session_id;
  if not found then
    raise exception 'Cash session was not found' using errcode = 'P0002';
  end if;
  if session.status <> 'open' then
    raise exception 'Cash session is already closed' using errcode = '22023';
  end if;
  if not public.can_access_branch(session.tenant_id, session.branch_id)
      or not public.has_tenant_role(
        session.tenant_id,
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
  where payment.tenant_id = session.tenant_id
    and sale.branch_id = session.branch_id
    and payment.method = 'cash'
    and payment.cash_session_id = p_session_id;

  expected := session.opening_float + cash_sales;
  difference := p_counted_cash - expected;

  update public.cash_sessions
  set status = 'closed',
      counted_cash = p_counted_cash,
      expected_cash = expected,
      difference = difference,
      notes = nullif(btrim(p_notes), ''),
      closed_by = auth.uid(),
      closed_at = now()
  where tenant_id = session.tenant_id
    and id = p_session_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    session.tenant_id, session.branch_id, auth.uid(),
    'cash_session.closed', 'cash_session', p_session_id,
    pg_catalog.jsonb_build_object(
      'opening_float', session.opening_float,
      'cash_sales', cash_sales,
      'expected_cash', expected,
      'counted_cash', p_counted_cash,
      'difference', difference
    )
  );
  return p_session_id;
end;
$$;

create function public.resolve_branch_transfer(
  p_transfer_id uuid,
  p_action text,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  transfer public.branch_transfers%rowtype;
  discrepancy_row record;
  product_id uuid;
  missing_quantity numeric;
  seen_products uuid[] := array[]::uuid[];
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select transfer_row.* into transfer
  from public.branch_transfers as transfer_row
  where transfer_row.id = p_transfer_id;
  if not found then
    raise exception 'Branch transfer was not found' using errcode = 'P0002';
  end if;
  if transfer.status <> 'discrepancy' then
    raise exception 'Only discrepancy transfers can be resolved'
      using errcode = '22023';
  end if;
  if not public.can_access_branch(transfer.tenant_id, transfer.from_branch_id)
      or not public.has_tenant_role(
        transfer.tenant_id,
        array['owner','admin','manager','stock_clerk']
      ) then
    raise exception 'Transfer discrepancy access is required'
      using errcode = '42501';
  end if;
  if p_action not in ('accept_shortage','restore_missing') then
    raise exception 'Choose a supported transfer discrepancy action'
      using errcode = '22023';
  end if;

  if p_action = 'restore_missing' then
    for discrepancy_row in
      select item.key as discrepancy_key,
             item.value as discrepancy_value
      from pg_catalog.jsonb_each(transfer.discrepancy) as item
    loop
      product_id := discrepancy_row.discrepancy_key::uuid;
      missing_quantity := -(discrepancy_row.discrepancy_value ->> 'difference')::numeric;
      if missing_quantity <= 0 or product_id = any(seen_products) then
        raise exception 'Transfer discrepancy data is invalid'
          using errcode = '22023';
      end if;
      seen_products := pg_catalog.array_append(seen_products, product_id);
      insert into public.stock_movements (
        tenant_id, branch_id, product_id, quantity_delta,
        reason, reference_id
      ) values (
        transfer.tenant_id, transfer.from_branch_id, product_id,
        missing_quantity, 'transfer_discrepancy_restore', p_transfer_id
      );
    end loop;
  end if;

  update public.branch_transfers
  set status = 'completed',
      notes = concat_ws(
        E'\n',
        notes,
        nullif(btrim(p_notes), '')
      ),
      discrepancy =
        discrepancy || pg_catalog.jsonb_build_object(
          'resolution',
          pg_catalog.jsonb_build_object(
            'action', p_action,
            'resolved_by', auth.uid(),
            'resolved_at', now()
          )
        )
  where tenant_id = transfer.tenant_id
    and id = p_transfer_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    transfer.tenant_id, transfer.from_branch_id, auth.uid(),
    'transfer.discrepancy_resolved', 'transfer', p_transfer_id,
    pg_catalog.jsonb_build_object(
      'action', p_action,
      'notes', nullif(btrim(p_notes), '')
    )
  );
  return p_transfer_id;
end;
$$;

alter table public.cash_sessions enable row level security;

revoke all on table public.cash_sessions
  from public, anon, authenticated;
grant select on public.cash_sessions to authenticated;

create policy cash_sessions_select_branch
  on public.cash_sessions for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

revoke all on function public.open_cash_session(uuid, uuid, numeric, text)
  from public, anon;
revoke all on function public.close_cash_session(uuid, numeric, text)
  from public, anon;
revoke all on function public.resolve_branch_transfer(uuid, text, text)
  from public, anon;

grant execute on function public.open_cash_session(uuid, uuid, numeric, text)
  to authenticated;
grant execute on function public.close_cash_session(uuid, numeric, text)
  to authenticated;
grant execute on function public.resolve_branch_transfer(uuid, text, text)
  to authenticated;

create function public.attach_sale_to_cash_session(
  p_sale_id uuid,
  p_session_id uuid
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  sale public.sales%rowtype;
  session public.cash_sessions%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  select sale_row.* into sale
  from public.sales as sale_row
  where sale_row.id = p_sale_id;
  if not found then
    raise exception 'Sale was not found' using errcode = 'P0002';
  end if;
  select session_row.* into session
  from public.cash_sessions as session_row
  where session_row.id = p_session_id;
  if not found then
    raise exception 'Cash session was not found' using errcode = 'P0002';
  end if;
  if session.status <> 'open'
      or session.tenant_id <> sale.tenant_id
      or session.branch_id <> sale.branch_id
      or sale.created_by <> auth.uid()
      or not public.can_access_branch(session.tenant_id, session.branch_id) then
    raise exception 'Sale cannot be attached to this cash session'
      using errcode = '42501';
  end if;
  if exists (
    select 1
    from public.sale_payments as payment
    where payment.tenant_id = sale.tenant_id
      and payment.sale_id = sale.id
      and payment.method <> 'cash'
  ) then
    raise exception 'Only cash sales can be attached to a cash session'
      using errcode = '22023';
  end if;

  update public.sale_payments
  set cash_session_id = p_session_id
  where tenant_id = sale.tenant_id
    and sale_id = sale.id
    and method = 'cash';
  return p_sale_id;
end;
$$;

revoke all on function public.attach_sale_to_cash_session(uuid, uuid)
  from public, anon;
grant execute on function public.attach_sale_to_cash_session(uuid, uuid)
  to authenticated;
