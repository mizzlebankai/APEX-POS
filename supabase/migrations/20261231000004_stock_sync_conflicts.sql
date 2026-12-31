create table public.sync_conflicts (
  conflict_id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  device_id uuid not null,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  event_id uuid not null,
  device_sequence bigint not null check (device_sequence > 0),
  conflict_type text not null
    check (conflict_type in ('event_id_reused', 'device_sequence_reused')),
  attempted_payload jsonb not null
    check (jsonb_typeof(attempted_payload) = 'object'),
  created_at timestamptz not null default now(),
  unique (tenant_id, device_id, device_sequence, event_id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id)
    references public.devices(tenant_id, id) on delete restrict
);

alter table public.sync_conflicts enable row level security;
revoke all on table public.sync_conflicts from anon, authenticated;
grant select on table public.sync_conflicts to authenticated;

create policy sync_conflicts_select_admin
  on public.sync_conflicts for select to authenticated
  using (
    public.can_access_branch(tenant_id, branch_id)
    and public.has_tenant_role(tenant_id, array['owner', 'admin'])
  );

create function public.sync_stock_adjustment(
  p_event_id uuid,
  p_tenant_id uuid,
  p_branch_id uuid,
  p_product_id uuid,
  p_quantity_delta numeric,
  p_reason text,
  p_device_id uuid,
  p_device_sequence bigint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  clean_reason text := btrim(p_reason);
  conflict_type text;
  recorded_conflict_id uuid;
  device_last_sequence bigint;
begin
  if actor_id is null then
    raise exception 'Authentication is required to sync stock adjustments'
      using errcode = '28000';
  end if;

  if p_device_id is null or p_device_sequence is null then
    raise exception 'Device id and sequence are required for sync'
      using errcode = '22023';
  end if;

  if p_device_sequence <= 0 then
    raise exception 'Device sequence must be positive'
      using errcode = '22023';
  end if;

  if p_event_id is null or p_product_id is null then
    raise exception 'Event and product ids are required for stock sync'
      using errcode = '22023';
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

  begin
    perform public.adjust_stock(
      p_event_id,
      p_tenant_id,
      p_branch_id,
      p_product_id,
      p_quantity_delta,
      clean_reason,
      p_device_id,
      p_device_sequence
    );

    return pg_catalog.jsonb_build_object(
      'status', 'accepted',
      'event_id', p_event_id
    );
  exception
    when unique_violation then
      conflict_type := 'event_id_reused';
    when invalid_parameter_value then
      select device.last_device_sequence
        into device_last_sequence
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
    tenant_id,
    branch_id,
    device_id,
    actor_user_id,
    event_id,
    device_sequence,
    conflict_type,
    attempted_payload
  )
  values (
    p_tenant_id,
    p_branch_id,
    p_device_id,
    actor_id,
    p_event_id,
    p_device_sequence,
    conflict_type,
    pg_catalog.jsonb_build_object(
      'product_id', p_product_id,
      'quantity_delta', p_quantity_delta,
      'reason', clean_reason
    )
  )
  on conflict (tenant_id, device_id, device_sequence, event_id)
  do nothing
  returning conflict_id into recorded_conflict_id;

  if recorded_conflict_id is null then
    select conflict.conflict_id
      into recorded_conflict_id
    from public.sync_conflicts as conflict
    where conflict.tenant_id = p_tenant_id
      and conflict.device_id = p_device_id
      and conflict.device_sequence = p_device_sequence
      and conflict.event_id = p_event_id;
  else
    insert into public.audit_events (
      tenant_id, branch_id, actor_user_id, action,
      entity_type, entity_id, details
    )
    values (
      p_tenant_id,
      p_branch_id,
      actor_id,
      'sync.conflict_detected',
      'sync_conflict',
      recorded_conflict_id,
      pg_catalog.jsonb_build_object(
        'event_id', p_event_id,
        'device_id', p_device_id,
        'device_sequence', p_device_sequence,
        'conflict_type', conflict_type
      )
    );
  end if;

  return pg_catalog.jsonb_build_object(
    'status', 'conflict',
    'event_id', p_event_id,
    'conflict_id', recorded_conflict_id,
    'conflict_type', conflict_type
  );
end;
$$;

revoke all on function public.sync_stock_adjustment(
  uuid, uuid, uuid, uuid, numeric, text, uuid, bigint
) from public, anon;
grant execute on function public.sync_stock_adjustment(
  uuid, uuid, uuid, uuid, numeric, text, uuid, bigint
) to authenticated;
