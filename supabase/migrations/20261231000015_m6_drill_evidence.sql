create type public.launch_gate as enum (
  'backup_restore',
  'offline_sync_chaos',
  'accessibility',
  'incident_drill',
  'pilot'
);

create table public.launch_gate_evidence (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  gate public.launch_gate not null,
  status public.readiness_status not null,
  evidence text not null check (length(btrim(evidence)) between 1 and 2000),
  executor_name text not null check (length(btrim(executor_name)) between 1 and 120),
  executed_at timestamptz not null default now(),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict
);

create index launch_gate_evidence_tenant_branch_idx
  on public.launch_gate_evidence(tenant_id, branch_id, gate, executed_at desc);

alter table public.launch_gate_evidence enable row level security;

revoke all on table public.launch_gate_evidence
  from public, anon, authenticated;
grant select on public.launch_gate_evidence to authenticated;

create policy launch_gate_evidence_select_branch
  on public.launch_gate_evidence for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

create function public.record_launch_gate_evidence(
  p_tenant_id uuid,
  p_branch_id uuid,
  p_gate public.launch_gate,
  p_status public.readiness_status,
  p_evidence text,
  p_executor_name text,
  p_executed_at timestamptz default now()
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  evidence_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Authentication is required' using errcode = '28000';
  end if;
  if not public.can_access_branch(p_tenant_id, p_branch_id)
      or not public.has_tenant_role(
        p_tenant_id,
        array['owner','admin','manager','accountant','stock_clerk']
      ) then
    raise exception 'Launch gate evidence access is required'
      using errcode = '42501';
  end if;
  if p_status not in ('passed','failed','blocked')
      or p_evidence is null
      or length(btrim(p_evidence)) not between 1 and 2000
      or p_executor_name is null
      or length(btrim(p_executor_name)) not between 1 and 120
      or p_executed_at is null then
    raise exception 'Launch gate evidence details are invalid'
      using errcode = '22023';
  end if;

  insert into public.launch_gate_evidence (
    tenant_id, branch_id, gate, status, evidence,
    executor_name, executed_at, created_by
  ) values (
    p_tenant_id, p_branch_id, p_gate, p_status,
    btrim(p_evidence), btrim(p_executor_name),
    p_executed_at, auth.uid()
  ) returning id into evidence_id;

  insert into public.launch_readiness (
    tenant_id, branch_id,
    backup_restore,
    offline_sync_chaos,
    accessibility,
    incident_drill,
    pilot,
    go_no_go,
    updated_by,
    updated_at
  ) values (
    p_tenant_id, p_branch_id,
    case when p_gate = 'backup_restore' then p_status else 'not_started'::public.readiness_status end,
    case when p_gate = 'offline_sync_chaos' then p_status else 'not_started'::public.readiness_status end,
    case when p_gate = 'accessibility' then p_status else 'not_started'::public.readiness_status end,
    case when p_gate = 'incident_drill' then p_status else 'not_started'::public.readiness_status end,
    case when p_gate = 'pilot' then p_status else 'not_started'::public.readiness_status end,
    'pending'::public.go_no_go_status,
    auth.uid(),
    now()
  )
  on conflict (tenant_id, branch_id) do update
  set backup_restore =
        case
          when p_gate = 'backup_restore' then p_status
          else public.launch_readiness.backup_restore
        end,
      offline_sync_chaos =
        case
          when p_gate = 'offline_sync_chaos' then p_status
          else public.launch_readiness.offline_sync_chaos
        end,
      accessibility =
        case
          when p_gate = 'accessibility' then p_status
          else public.launch_readiness.accessibility
        end,
      incident_drill =
        case
          when p_gate = 'incident_drill' then p_status
          else public.launch_readiness.incident_drill
        end,
      pilot =
        case
          when p_gate = 'pilot' then p_status
          else public.launch_readiness.pilot
        end,
      updated_by = auth.uid(),
      updated_at = now();

  insert into public.audit_events (
    tenant_id, branch_id, actor_user_id, action,
    entity_type, entity_id, details
  ) values (
    p_tenant_id, p_branch_id, auth.uid(),
    'launch_gate.evidence_recorded', 'launch_gate', evidence_id,
    pg_catalog.jsonb_build_object(
      'gate', p_gate,
      'status', p_status,
      'executor_name', p_executor_name,
      'executed_at', p_executed_at
    )
  );
  return evidence_id;
end;
$$;

revoke all on table public.launch_gate_evidence
  from public, anon;
revoke all on function public.record_launch_gate_evidence(
  uuid, uuid, public.launch_gate, public.readiness_status,
  text, text, timestamptz
) from public, anon;

grant execute on function public.record_launch_gate_evidence(
  uuid, uuid, public.launch_gate, public.readiness_status,
  text, text, timestamptz
) to authenticated;

create or replace function public.update_launch_readiness(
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

  if p_backup_restore = 'passed'
      and not exists (
        select 1
        from public.launch_gate_evidence
        where tenant_id = p_tenant_id
          and branch_id = p_branch_id
          and gate = 'backup_restore'
          and status = 'passed'
      ) then
    raise exception 'Backup/restore requires passed drill evidence'
      using errcode = '22023';
  end if;
  if p_offline_sync_chaos = 'passed'
      and not exists (
        select 1
        from public.launch_gate_evidence
        where tenant_id = p_tenant_id
          and branch_id = p_branch_id
          and gate = 'offline_sync_chaos'
          and status = 'passed'
      ) then
    raise exception 'Offline/sync chaos requires passed drill evidence'
      using errcode = '22023';
  end if;
  if p_accessibility = 'passed'
      and not exists (
        select 1
        from public.launch_gate_evidence
        where tenant_id = p_tenant_id
          and branch_id = p_branch_id
          and gate = 'accessibility'
          and status = 'passed'
      ) then
    raise exception 'Accessibility requires passed evidence'
      using errcode = '22023';
  end if;
  if p_incident_drill = 'passed'
      and not exists (
        select 1
        from public.launch_gate_evidence
        where tenant_id = p_tenant_id
          and branch_id = p_branch_id
          and gate = 'incident_drill'
          and status = 'passed'
      ) then
    raise exception 'Incident drill requires passed evidence'
      using errcode = '22023';
  end if;
  if p_pilot = 'passed'
      and not exists (
        select 1
        from public.launch_gate_evidence
        where tenant_id = p_tenant_id
          and branch_id = p_branch_id
          and gate = 'pilot'
          and status = 'passed'
      ) then
    raise exception 'Pilot requires passed sign-off evidence'
      using errcode = '22023';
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
      updated_at = excluded.updated_at;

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
