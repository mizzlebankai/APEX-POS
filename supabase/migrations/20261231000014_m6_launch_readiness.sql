create type public.readiness_status as enum (
  'not_started',
  'in_progress',
  'passed',
  'failed',
  'blocked'
);

create type public.go_no_go_status as enum (
  'pending',
  'go',
  'no_go'
);

create table public.launch_readiness (
  tenant_id uuid not null,
  branch_id uuid not null,
  backup_restore public.readiness_status not null default 'not_started',
  offline_sync_chaos public.readiness_status not null default 'not_started',
  accessibility public.readiness_status not null default 'not_started',
  incident_drill public.readiness_status not null default 'not_started',
  pilot public.readiness_status not null default 'not_started',
  go_no_go public.go_no_go_status not null default 'pending',
  notes text,
  updated_by uuid references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, branch_id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict
);

create table public.hardware_compatibility (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  category text not null check (category in ('printer','scanner','tablet')),
  manufacturer text not null check (length(btrim(manufacturer)) between 1 and 100),
  model text not null check (length(btrim(model)) between 1 and 100),
  status public.readiness_status not null default 'not_started',
  notes text,
  tested_at timestamptz,
  tested_by uuid references auth.users(id) on delete restrict,
  unique (tenant_id, category, manufacturer, model)
);

create table public.pilot_signoffs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  signer_name text not null check (length(btrim(signer_name)) between 1 and 120),
  signer_role text not null check (length(btrim(signer_role)) between 1 and 80),
  outcome public.go_no_go_status not null,
  notes text,
  signed_by uuid not null references auth.users(id) on delete restrict,
  signed_at timestamptz not null default now(),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict
);

alter table public.launch_readiness enable row level security;
alter table public.hardware_compatibility enable row level security;
alter table public.pilot_signoffs enable row level security;

revoke all on table
  public.launch_readiness,
  public.hardware_compatibility,
  public.pilot_signoffs
from public, anon, authenticated;

grant select on public.launch_readiness to authenticated;
grant select on public.hardware_compatibility to authenticated;
grant select on public.pilot_signoffs to authenticated;

create policy launch_readiness_select_branch
  on public.launch_readiness for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

create policy hardware_compatibility_select_member
  on public.hardware_compatibility for select to authenticated
  using (public.is_tenant_member(tenant_id));

create policy pilot_signoffs_select_branch
  on public.pilot_signoffs for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

create function public.update_launch_readiness(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_backup_restore public.readiness_status,
  p_offline_sync_chaos public.readiness_status,
  p_accessibility public.readiness_status,
  p_incident_drill public.readiness_status,
  p_pilot public.readiness_status,
  p_go_no_go public.go_no_go_status,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  readiness_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id,
        array['owner','admin','manager','accountant']
      ) then
    raise exception 'Launch readiness access is required'
      using errcode = '42501';
  end if;
  if p_go_no_go = 'go'
      and not (
        p_backup_restore = 'passed'
        and p_offline_sync_chaos = 'passed'
        and p_accessibility = 'passed'
        and p_incident_drill = 'passed'
        and p_pilot = 'passed'
      ) then
    raise exception 'Go requires every launch gate to pass'
      using errcode = '22023';
  end if;

  insert into public.launch_readiness (
    tenant_id, branch_id, backup_restore, offline_sync_chaos,
    accessibility, incident_drill, pilot, go_no_go, notes,
    updated_by, updated_at
  ) values (
    p_tenant_id, p_branch_id, p_backup_restore, p_offline_sync_chaos,
    p_accessibility, p_incident_drill, p_pilot, p_go_no_go,
    nullif(btrim(p_notes), ''), auth.uid(), now()
  )
  on conflict (tenant_id, branch_id) do update
  set backup_restore = excluded.backup_restore,
      offline_sync_chaos = excluded.offline_sync_chaos,
      accessibility = excluded.accessibility,
      incident_drill = excluded.incident_drill,
      pilot = excluded.pilot,
      go_no_go = excluded.go_no_go,
      notes = excluded.notes,
      updated_by = excluded.updated_by,
      updated_at = excluded.updated_at
  returning (tenant_id)::uuid into readiness_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action,
    entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(),
    'launch_readiness.updated', 'launch_readiness', p_branch_id,
    pg_catalog.jsonb_build_object(
      'backup_restore', p_backup_restore,
      'offline_sync_chaos', p_offline_sync_chaos,
      'accessibility', p_accessibility,
      'incident_drill', p_incident_drill,
      'pilot', p_pilot,
      'go_no_go', p_go_no_go
    )
  );
  return p_branch_id;
end;
$$;

create function public.record_hardware_compatibility(
  p_tenant_id uuid,
  p_category text,
  p_manufacturer text,
  p_model text,
  p_status public.readiness_status,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  hardware_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.has_tenant_role(
      p_tenant_id,
      array['owner','admin','manager','stock_clerk','accountant']
    ) then
    raise exception 'Hardware compatibility access is required'
      using errcode = '42501';
  end if;
  if p_category not in ('printer','scanner','tablet')
      or p_manufacturer is null
      or p_model is null
      or length(btrim(p_manufacturer)) not between 1 and 100
      or length(btrim(p_model)) not between 1 and 100 then
    raise exception 'Hardware compatibility details are invalid'
      using errcode = '22023';
  end if;

  insert into public.hardware_compatibility (
    tenant_id, category, manufacturer, model, status, notes,
    tested_at, tested_by
  ) values (
    p_tenant_id, p_category, btrim(p_manufacturer), btrim(p_model),
    p_status, nullif(btrim(p_notes), ''),
    case when p_status in ('passed','failed') then now() else null end,
    auth.uid()
  )
  on conflict (tenant_id, category, manufacturer, model) do update
  set status = excluded.status,
      notes = excluded.notes,
      tested_at = excluded.tested_at,
      tested_by = excluded.tested_by
  returning id into hardware_id;

  insert into public.audit_events (
    tenant_id, actor_user_id, action, entity_type, entity_id, details
  ) values (
    p_tenant_id, auth.uid(), 'hardware.compatibility_recorded',
    'hardware', hardware_id,
    pg_catalog.jsonb_build_object(
      'category', p_category,
      'manufacturer', p_manufacturer,
      'model', p_model,
      'status', p_status
    )
  );
  return hardware_id;
end;
$$;

create function public.create_pilot_signoff(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_signer_name text,
  p_signer_role text,
  p_outcome public.go_no_go_status,
  p_notes text default null
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  signoff_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id,
        array['owner','admin','manager']
      ) then
    raise exception 'Pilot sign-off access is required'
      using errcode = '42501';
  end if;
  if p_signer_name is null
      or p_signer_role is null
      or length(btrim(p_signer_name)) not between 1 and 120
      or length(btrim(p_signer_role)) not between 1 and 80
      or p_outcome = 'pending' then
    raise exception 'Pilot sign-off details are invalid'
      using errcode = '22023';
  end if;

  insert into public.pilot_signoffs (
    tenant_id, branch_id, signer_name, signer_role, outcome,
    notes, signed_by
  ) values (
    p_tenant_id, p_branch_id, btrim(p_signer_name), btrim(p_signer_role),
    p_outcome, nullif(btrim(p_notes), ''), auth.uid()
  ) returning id into signoff_id;

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action,
    entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(),
    'pilot.signoff_recorded', 'pilot_signoff', signoff_id,
    pg_catalog.jsonb_build_object(
      'signer_name', p_signer_name,
      'signer_role', p_signer_role,
      'outcome', p_outcome
    )
  );
  return signoff_id;
end;
$$;

revoke all on table
  public.launch_readiness,
  public.hardware_compatibility,
  public.pilot_signoffs
from public, anon;

revoke all on function public.update_launch_readiness(
  uuid, uuid, public.readiness_status, public.readiness_status,
  public.readiness_status, public.readiness_status,
  public.readiness_status, public.go_no_go_status, text
) from public, anon;
revoke all on function public.record_hardware_compatibility(
  uuid, text, text, text, public.readiness_status, text
) from public, anon;
revoke all on function public.create_pilot_signoff(
  uuid, uuid, text, text, public.go_no_go_status, text
) from public, anon;

grant execute on function public.update_launch_readiness(
  uuid, uuid, public.readiness_status, public.readiness_status,
  public.readiness_status, public.readiness_status,
  public.readiness_status, public.go_no_go_status, text
) to authenticated;
grant execute on function public.record_hardware_compatibility(
  uuid, text, text, text, public.readiness_status, text
) to authenticated;
grant execute on function public.create_pilot_signoff(
  uuid, uuid, text, text, public.go_no_go_status, text
) to authenticated;
