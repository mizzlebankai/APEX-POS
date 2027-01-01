create type public.profile_certification_status as enum (
  'pending',
  'certified',
  'blocked'
);

create table public.profile_certifications (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  branch_id uuid not null,
  profile public.launch_profile not null,
  simple_stock_mode boolean not null default false,
  status public.profile_certification_status not null default 'pending',
  acceptance_results jsonb not null default '{}'::jsonb
    check (jsonb_typeof(acceptance_results) = 'object'),
  certified_by uuid references auth.users(id) on delete restrict,
  certified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, branch_id, profile, simple_stock_mode)
);

alter table public.profile_certifications
  add foreign key (tenant_id, branch_id)
  references public.branches(tenant_id, id) on delete restrict;

create index profile_certifications_tenant_branch_idx
  on public.profile_certifications(tenant_id, branch_id, created_at desc);

alter table public.profile_certifications enable row level security;

revoke all on table public.profile_certifications
  from public, anon, authenticated;
grant select on public.profile_certifications to authenticated;

create policy profile_certifications_select_member
  on public.profile_certifications for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

create function public.certify_launch_profile(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_profile public.launch_profile,
  p_simple_stock_mode boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  active_product_count bigint;
  stock_movement_count bigint;
  completed_sale_count bigint;
  certified boolean;
  blocked_reason text := null;
  result jsonb;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id,
        array['owner','admin','manager','accountant','stock_clerk']
      ) then
    raise exception 'Profile acceptance access is required'
      using errcode = '42501';
  end if;

  select count(*)
    into active_product_count
  from public.products
  where tenant_id = p_tenant_id
    and is_active;

  select count(*)
    into stock_movement_count
  from public.stock_movements
  where tenant_id = p_tenant_id
    and branch_id = p_branch_id;

  select count(*)
    into completed_sale_count
  from public.sales
  where tenant_id = p_tenant_id
    and branch_id = p_branch_id
    and status = 'completed';

  if p_profile in ('pharmacy','restaurant','hospitality') then
    certified := false;
    blocked_reason := 'Specialist profile beta is staged after core Release 1.';
  elsif p_profile = 'simple_stock' or p_simple_stock_mode then
    certified :=
      active_product_count >= 1
      and stock_movement_count >= 1;
    if not certified then
      blocked_reason :=
        'Simple Stock acceptance requires at least one active product and one stock movement.';
    end if;
  elsif p_profile in ('retail','supermarket') then
    certified :=
      active_product_count >= 1
      and stock_movement_count >= 1
      and completed_sale_count >= 1;
    if not certified then
      blocked_reason :=
        'Retail acceptance requires an active product, stock ledger movement, and completed sale.';
    end if;
  else
    certified := false;
    blocked_reason := 'Unsupported launch profile.';
  end if;

  result := pg_catalog.jsonb_build_object(
    'profile', p_profile,
    'simple_stock_mode', p_simple_stock_mode,
    'status', case when certified then 'certified' else 'blocked' end,
    'active_product_count', active_product_count,
    'branch_stock_movement_count', stock_movement_count,
    'completed_sale_count', completed_sale_count,
    'blocked_reason', blocked_reason
  );

  insert into public.profile_certifications (
    tenant_id, branch_id, profile, simple_stock_mode, status,
    acceptance_results, certified_by, certified_at
  ) values (
    p_tenant_id, p_branch_id, p_profile, p_simple_stock_mode,
    case
      when certified then 'certified'::public.profile_certification_status
      else 'blocked'::public.profile_certification_status
    end,
    result,
    case when certified then auth.uid() else null end,
    case when certified then now() else null end
  )
  on conflict (tenant_id, branch_id, profile, simple_stock_mode) do update
  set status = excluded.status,
      acceptance_results = excluded.acceptance_results,
      certified_by = excluded.certified_by,
      certified_at =
        case
          when excluded.status = 'certified'::public.profile_certification_status
          then now()
          else null
        end;

  if certified then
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
      tenant_id, branch_id, actor_user_id, action,
      entity_type, entity_id, details
    ) values (
      p_tenant_id, p_branch_id, auth.uid(),
      'launch_profile.certified', 'profile', p_branch_id,
      result
    );
  end if;

  return result;
end;
$$;

create function public.upgrade_simple_stock_to_full_pos(
  p_tenant_id uuid,
  p_branch_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  existing_profile public.tenant_launch_profiles%rowtype;
  active_product_count bigint;
  stock_movement_count bigint;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id,
        array['owner','admin','manager']
      ) then
    raise exception 'Launch profile upgrade access is required'
      using errcode = '42501';
  end if;

  select profile_row.* into existing_profile
  from public.tenant_launch_profiles as profile_row
  where profile_row.tenant_id = p_tenant_id;
  if not found or not existing_profile.simple_stock_mode then
    raise exception 'The tenant is not in Simple Stock Mode'
      using errcode = '22023';
  end if;

  select count(*) into active_product_count
  from public.products
  where tenant_id = p_tenant_id
    and is_active;

  select count(*) into stock_movement_count
  from public.stock_movements
  where tenant_id = p_tenant_id
    and branch_id = p_branch_id;

  update public.tenant_launch_profiles
  set profile = 'retail',
      simple_stock_mode = false,
      updated_at = now(),
      updated_by = auth.uid()
  where tenant_id = p_tenant_id;

  insert into public.profile_certifications (
    tenant_id, branch_id, profile, simple_stock_mode, status,
    acceptance_results, certified_by, certified_at
  ) values (
    p_tenant_id, p_branch_id, 'retail', false,
    'certified'::public.profile_certification_status,
    pg_catalog.jsonb_build_object(
      'profile', 'retail',
      'simple_stock_mode', false,
      'status', 'certified',
      'upgrade', 'no_data_migration',
      'active_product_count', active_product_count,
      'branch_stock_movement_count', stock_movement_count
    ),
    auth.uid(),
    now()
  )
  on conflict (tenant_id, branch_id, profile, simple_stock_mode) do update
  set status = excluded.status,
      acceptance_results = excluded.acceptance_results,
      certified_by = excluded.certified_by,
      certified_at = now();

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action,
    entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(),
    'launch_profile.upgraded', 'tenant', p_tenant_id,
    pg_catalog.jsonb_build_object(
      'from_profile', 'simple_stock',
      'to_profile', 'retail',
      'migration_required', false,
      'active_product_count', active_product_count,
      'branch_stock_movement_count', stock_movement_count
    )
  );

  return pg_catalog.jsonb_build_object(
    'profile', 'retail',
    'simple_stock_mode', false,
    'migration_required', false,
    'active_product_count', active_product_count,
    'branch_stock_movement_count', stock_movement_count
  );
end;
$$;

revoke all on table public.profile_certifications
  from public, anon;
revoke all on function public.certify_launch_profile(
  uuid, uuid, public.launch_profile, boolean
) from public, anon;
revoke all on function public.upgrade_simple_stock_to_full_pos(
  uuid, uuid
) from public, anon;

grant execute on function public.certify_launch_profile(
  uuid, uuid, public.launch_profile, boolean
) to authenticated;
grant execute on function public.upgrade_simple_stock_to_full_pos(
  uuid, uuid
) to authenticated;
