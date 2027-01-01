create type public.launch_profile as enum (
  'retail',
  'simple_stock',
  'supermarket',
  'pharmacy',
  'restaurant',
  'hospitality'
);

create table public.tenant_launch_profiles (
  tenant_id uuid primary key references public.tenants(id) on delete restrict,
  profile public.launch_profile not null default 'retail',
  simple_stock_mode boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete restrict
);

alter table public.tenant_launch_profiles enable row level security;

revoke all on table public.tenant_launch_profiles
  from public, anon, authenticated;
grant select on public.tenant_launch_profiles to authenticated;

create policy tenant_launch_profiles_select_member
  on public.tenant_launch_profiles for select to authenticated
  using (public.is_tenant_member(tenant_id));

create function public.set_launch_profile(
  p_tenant_id uuid,
  p_profile public.launch_profile,
  p_simple_stock_mode boolean default false
)
returns public.launch_profile
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.has_tenant_role(p_tenant_id, array['owner','admin','manager']) then
    raise exception 'Launch profile access is required' using errcode = '42501';
  end if;
  insert into public.tenant_launch_profiles (
    tenant_id, profile, simple_stock_mode, updated_at, updated_by
  ) values (
    p_tenant_id, p_profile, p_simple_stock_mode, now(), auth.uid()
  )
  on conflict (tenant_id) do update
  set profile = excluded.profile,
      simple_stock_mode = excluded.simple_stock_mode,
      updated_at = excluded.updated_at,
      updated_by = excluded.updated_by;

  insert into public.audit_events (
    tenant_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, auth.uid(), 'launch_profile.updated',
    'tenant', p_tenant_id,
    pg_catalog.jsonb_build_object(
      'profile', p_profile,
      'simple_stock_mode', p_simple_stock_mode
    )
  );
  return p_profile;
end;
$$;

create function public.get_m5_dashboard(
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
  result jsonb;
  sales_total numeric := 0;
  sale_count bigint := 0;
  expense_total numeric := 0;
  stock_movement_count bigint := 0;
  low_stock_count bigint := 0;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
    raise exception 'Valid start and end dates are required'
      using errcode = '22023';
  end if;

  select coalesce(sum(sale.total), 0), count(*)
    into sales_total, sale_count
  from public.sales as sale
  where sale.tenant_id = p_tenant_id
    and sale.branch_id = p_branch_id
    and sale.created_at >= p_start_date::timestamptz
    and sale.created_at < (p_end_date + 1)::timestamptz;

  select coalesce(sum(expense.amount), 0)
    into expense_total
  from public.expenses as expense
  where expense.tenant_id = p_tenant_id
    and expense.branch_id = p_branch_id
    and expense.expense_date between p_start_date and p_end_date;

  select count(*)
    into stock_movement_count
  from public.stock_movements as movement
  where movement.tenant_id = p_tenant_id
    and movement.branch_id = p_branch_id
    and movement.occurred_at >= p_start_date::timestamptz
    and movement.occurred_at < (p_end_date + 1)::timestamptz;

  select count(*)
    into low_stock_count
  from public.get_low_stock(p_tenant_id, p_branch_id, 5);

  result := pg_catalog.jsonb_build_object(
    'currency_scope', (
      select tenant.currency_code
      from public.tenants as tenant
      where tenant.id = p_tenant_id
    ),
    'start_date', p_start_date,
    'end_date', p_end_date,
    'sales_total', sales_total,
    'sale_count', sale_count,
    'expense_total', expense_total,
    'stock_movement_count', stock_movement_count,
    'low_stock_count', low_stock_count,
    'net_before_other_income', sales_total - expense_total
  );
  return result;
end;
$$;

create function public.get_sales_report(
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
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
    raise exception 'Valid start and end dates are required'
      using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object(
    'metric', 'sales',
    'definition', 'Completed sale totals and counts in the selected branch/date range.',
    'currency_code', (
      select tenant.currency_code
      from public.tenants as tenant
      where tenant.id = p_tenant_id
    ),
    'rows', (
      select coalesce(jsonb_agg(
        pg_catalog.jsonb_build_object(
          'sale_date', row_value.sale_date,
          'sale_count', row_value.sale_count,
          'total', row_value.total
        )
        order by row_value.sale_date
      ), '[]'::jsonb)
      from (
        select sale.created_at::date as sale_date,
               count(*)::bigint as sale_count,
               sum(sale.total)::numeric(14,4) as total
        from public.sales as sale
        where sale.tenant_id = p_tenant_id
          and sale.branch_id = p_branch_id
          and sale.created_at >= p_start_date::timestamptz
          and sale.created_at < (p_end_date + 1)::timestamptz
        group by sale.created_at::date
      ) as row_value
    )
  );
end;
$$;

create function public.get_stock_report(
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
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
    raise exception 'Valid start and end dates are required'
      using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object(
    'metric', 'stock',
    'definition', 'Net stock movement by product in the selected branch/date range.',
    'rows', (
      select coalesce(jsonb_agg(
        pg_catalog.jsonb_build_object(
          'sku', row_value.sku,
          'name', row_value.name,
          'net_quantity', row_value.net_quantity,
          'movement_count', row_value.movement_count
        )
        order by row_value.name
      ), '[]'::jsonb)
      from (
        select product.sku,
               product.name,
               sum(movement.quantity_delta)::numeric(14,3) as net_quantity,
               count(*)::bigint as movement_count
        from public.stock_movements as movement
        join public.products as product
          on product.tenant_id = movement.tenant_id
         and product.id = movement.product_id
        where movement.tenant_id = p_tenant_id
          and movement.branch_id = p_branch_id
          and movement.occurred_at >= p_start_date::timestamptz
          and movement.occurred_at < (p_end_date + 1)::timestamptz
        group by product.sku, product.name
      ) as row_value
    )
  );
end;
$$;

create function public.get_expense_report(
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
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required' using errcode = '42501';
  end if;
  if p_start_date is null or p_end_date is null or p_start_date > p_end_date then
    raise exception 'Valid start and end dates are required'
      using errcode = '22023';
  end if;

  return pg_catalog.jsonb_build_object(
    'metric', 'expenses',
    'definition', 'Recorded expenses by category in the selected branch/date range.',
    'currency_code', (
      select tenant.currency_code
      from public.tenants as tenant
      where tenant.id = p_tenant_id
    ),
    'rows', (
      select coalesce(jsonb_agg(
        pg_catalog.jsonb_build_object(
          'category', row_value.category,
          'expense_count', row_value.expense_count,
          'total', row_value.total
        )
        order by row_value.category
      ), '[]'::jsonb)
      from (
        select expense.category,
               count(*)::bigint as expense_count,
               sum(expense.amount)::numeric(14,4) as total
        from public.expenses as expense
        where expense.tenant_id = p_tenant_id
          and expense.branch_id = p_branch_id
          and expense.expense_date between p_start_date and p_end_date
        group by expense.category
      ) as row_value
    )
  );
end;
$$;

revoke all on table public.tenant_launch_profiles
  from public, anon;
revoke all on function public.set_launch_profile(uuid, public.launch_profile, boolean)
  from public, anon;
revoke all on function public.get_m5_dashboard(uuid, uuid, date, date)
  from public, anon;
revoke all on function public.get_sales_report(uuid, uuid, date, date)
  from public, anon;
revoke all on function public.get_stock_report(uuid, uuid, date, date)
  from public, anon;
revoke all on function public.get_expense_report(uuid, uuid, date, date)
  from public, anon;

grant execute on function public.set_launch_profile(uuid, public.launch_profile, boolean)
  to authenticated;
grant execute on function public.get_m5_dashboard(uuid, uuid, date, date)
  to authenticated;
grant execute on function public.get_sales_report(uuid, uuid, date, date)
  to authenticated;
grant execute on function public.get_stock_report(uuid, uuid, date, date)
  to authenticated;
grant execute on function public.get_expense_report(uuid, uuid, date, date)
  to authenticated;
