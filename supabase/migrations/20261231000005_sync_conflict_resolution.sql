alter table public.sync_conflicts
  add column resolution text
    check (resolution in ('requeued', 'discarded')),
  add column resolved_by uuid references auth.users(id) on delete restrict,
  add column resolved_at timestamptz,
  add column replacement_event_id uuid,
  add constraint sync_conflicts_resolution_state_check
    check (
      (
        resolution is null
        and resolved_by is null
        and resolved_at is null
        and replacement_event_id is null
      )
      or (
        resolution = 'requeued'
        and resolved_by is not null
        and resolved_at is not null
        and replacement_event_id is not null
      )
      or (
        resolution = 'discarded'
        and resolved_by is not null
        and resolved_at is not null
        and replacement_event_id is null
      )
    );

create function public.resolve_stock_sync_conflict(
  p_conflict_id uuid,
  p_resolution text,
  p_replacement_event_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  conflict_row public.sync_conflicts%rowtype;
  clean_resolution text := btrim(p_resolution);
begin
  if actor_id is null then
    raise exception 'Authentication is required to resolve stock sync conflicts'
      using errcode = '28000';
  end if;

  select conflict.*
    into conflict_row
  from public.sync_conflicts as conflict
  where conflict.conflict_id = p_conflict_id
  for update;

  if not found then
    raise exception 'Stock sync conflict was not found'
      using errcode = 'P0002';
  end if;

  if not public.can_access_branch(
    conflict_row.tenant_id, conflict_row.branch_id
  ) or not public.has_tenant_role(
    conflict_row.tenant_id, array['owner', 'admin', 'manager']
  ) then
    raise exception 'Branch manager access is required to resolve stock sync conflicts'
      using errcode = '42501';
  end if;

  if clean_resolution is null
      or clean_resolution not in ('requeued', 'discarded') then
    raise exception 'Choose whether to requeue or discard the adjustment'
      using errcode = '22023';
  end if;

  if clean_resolution = 'requeued'
      and (
        p_replacement_event_id is null
        or p_replacement_event_id = conflict_row.event_id
      ) then
    raise exception 'Requeueing requires a new stock event id'
      using errcode = '22023';
  end if;

  if clean_resolution = 'discarded'
      and p_replacement_event_id is not null then
    raise exception 'Discarding must not include a replacement event id'
      using errcode = '22023';
  end if;

  if conflict_row.resolution is not null then
    if conflict_row.resolution = clean_resolution
        and conflict_row.replacement_event_id
          is not distinct from p_replacement_event_id then
      return pg_catalog.jsonb_build_object(
        'status', 'resolved',
        'conflict_id', conflict_row.conflict_id,
        'resolution', conflict_row.resolution,
        'replacement_event_id', conflict_row.replacement_event_id
      );
    end if;
    raise exception 'Stock sync conflict was already resolved differently'
      using errcode = '22023';
  end if;

  update public.sync_conflicts
  set resolution = clean_resolution,
      resolved_by = actor_id,
      resolved_at = pg_catalog.now(),
      replacement_event_id = p_replacement_event_id
  where conflict_id = conflict_row.conflict_id;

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
    conflict_row.tenant_id,
    conflict_row.branch_id,
    actor_id,
    'sync.conflict_resolved',
    'sync_conflict',
    conflict_row.conflict_id,
    pg_catalog.jsonb_build_object(
      'event_id', conflict_row.event_id,
      'device_id', conflict_row.device_id,
      'device_sequence', conflict_row.device_sequence,
      'conflict_type', conflict_row.conflict_type,
      'resolution', clean_resolution,
      'replacement_event_id', p_replacement_event_id
    )
  );

  return pg_catalog.jsonb_build_object(
    'status', 'resolved',
    'conflict_id', conflict_row.conflict_id,
    'resolution', clean_resolution,
    'replacement_event_id', p_replacement_event_id
  );
end;
$$;

revoke all on function public.resolve_stock_sync_conflict(uuid, text, uuid)
  from public, anon;
grant execute on function public.resolve_stock_sync_conflict(uuid, text, uuid)
  to authenticated;
