create function public.create_branch(
  p_tenant_id uuid,
  p_code text,
  p_name text,
  p_timezone text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  clean_code text := upper(btrim(p_code));
  clean_name text := btrim(p_name);
  default_timezone text;
  clean_timezone text;
  created_branch_id uuid;
begin
  if actor_id is null then
    raise exception 'Authentication is required to create a branch'
      using errcode = '28000';
  end if;

  if not exists (
    select 1
    from public.tenant_memberships as membership
    where membership.tenant_id = p_tenant_id
      and membership.user_id = actor_id
      and membership.status = 'active'
      and membership.role in ('owner', 'admin')
  ) then
    raise exception 'Tenant owner or admin role is required to create a branch'
      using errcode = '42501';
  end if;

  if clean_code is null or clean_code !~ '^[A-Z0-9][A-Z0-9_-]{0,19}$' then
    raise exception 'Branch code must use up to 20 letters, numbers, hyphens, or underscores'
      using errcode = '22023';
  end if;

  if clean_name is null or length(clean_name) not between 1 and 120 then
    raise exception 'Branch name must be between 1 and 120 characters'
      using errcode = '22023';
  end if;

  select tenant.timezone
    into default_timezone
  from public.tenants as tenant
  where tenant.id = p_tenant_id;

  if not found then
    raise exception 'Business was not found'
      using errcode = 'P0002';
  end if;

  clean_timezone := coalesce(
    nullif(btrim(p_timezone), ''),
    default_timezone,
    'UTC'
  );

  if not exists (
    select 1
    from pg_catalog.pg_timezone_names as timezone
    where timezone.name = clean_timezone
  ) then
    raise exception 'Unknown branch time zone'
      using errcode = '22023';
  end if;

  insert into public.branches (tenant_id, code, name, timezone)
  values (p_tenant_id, clean_code, clean_name, clean_timezone)
  returning id into created_branch_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action, entity_type, entity_id, details
  )
  values (
    p_tenant_id,
    created_branch_id,
    actor_id,
    'branch.created',
    'branch',
    created_branch_id,
    pg_catalog.jsonb_build_object(
      'code', clean_code,
      'name', clean_name,
      'timezone', clean_timezone
    )
  );

  return created_branch_id;
end;
$$;

revoke all on function public.create_branch(uuid, text, text, text)
  from public, anon;
grant execute on function public.create_branch(uuid, text, text, text)
  to authenticated;
