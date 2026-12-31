create table public.device_recoveries (
  tenant_id uuid not null,
  recovery_key uuid not null,
  branch_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  revoked_device_id uuid not null,
  replacement_device_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, recovery_key),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, revoked_device_id)
    references public.devices(tenant_id, id) on delete restrict,
  foreign key (tenant_id, replacement_device_id)
    references public.devices(tenant_id, id) on delete restrict
);

revoke all on table public.device_recoveries from public, anon, authenticated;

create function public.recover_revoked_device(
  p_revoked_device_id uuid,
  p_recovery_key uuid,
  p_device_key uuid,
  p_label text,
  p_platform public.device_platform
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  old_device public.devices%rowtype;
  recovery public.device_recoveries%rowtype;
  replacement_device_id uuid;
  clean_label text := btrim(p_label);
begin
  if actor_id is null then
    raise exception 'Authentication is required to recover a device'
      using errcode = '28000';
  end if;

  if p_revoked_device_id is null
      or p_recovery_key is null
      or p_device_key is null
      or clean_label is null
      or length(clean_label) not between 1 and 80
      or p_platform is null then
    raise exception 'Recovery and device details are required'
      using errcode = '22023';
  end if;

  select device.*
    into old_device
  from public.devices as device
  where device.id = p_revoked_device_id
  for update;

  if not found then
    raise exception 'The revoked device was not found'
      using errcode = 'P0002';
  end if;

  if old_device.user_id <> actor_id
      or not public.can_access_branch(old_device.tenant_id, old_device.branch_id) then
    raise exception 'The original device owner must have branch access to recover it'
      using errcode = '42501';
  end if;

  if old_device.status <> 'revoked' then
    raise exception 'Only a revoked device can be recovered'
      using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      old_device.tenant_id::text || ':' || p_recovery_key::text,
      0
    )
  );

  select request.*
    into recovery
  from public.device_recoveries as request
  where request.tenant_id = old_device.tenant_id
    and request.recovery_key = p_recovery_key
  for update;

  if found then
    if recovery.branch_id <> old_device.branch_id
        or recovery.actor_user_id <> actor_id
        or recovery.revoked_device_id <> old_device.id then
      raise exception 'Recovery key was already used for another device'
        using errcode = '23505';
    end if;
    return recovery.replacement_device_id;
  end if;

  insert into public.devices (
    tenant_id, branch_id, user_id, device_key, label, platform
  )
  values (
    old_device.tenant_id,
    old_device.branch_id,
    actor_id,
    p_device_key,
    clean_label,
    p_platform
  )
  returning id into replacement_device_id;

  insert into public.device_recoveries (
    tenant_id,
    recovery_key,
    branch_id,
    actor_user_id,
    revoked_device_id,
    replacement_device_id
  )
  values (
    old_device.tenant_id,
    p_recovery_key,
    old_device.branch_id,
    actor_id,
    old_device.id,
    replacement_device_id
  );

  insert into public.audit_events (
    tenant_id,
    branch_id,
    actor_user_id,
    action,
    entity_type,
    entity_id,
    details
  )
  values (
    old_device.tenant_id,
    old_device.branch_id,
    actor_id,
    'device.recovered',
    'device',
    replacement_device_id,
    pg_catalog.jsonb_build_object(
      'revoked_device_id', old_device.id,
      'replacement_device_id', replacement_device_id
    )
  );

  return replacement_device_id;
end;
$$;

revoke all on function public.recover_revoked_device(
  uuid, uuid, uuid, text, public.device_platform
) from public, anon;
grant execute on function public.recover_revoked_device(
  uuid, uuid, uuid, text, public.device_platform
) to authenticated;
