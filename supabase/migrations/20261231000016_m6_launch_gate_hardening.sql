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
    raise exception 'Pilot requires passed evidence'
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

  if p_go_no_go = 'go'
      and not exists (
        select 1
        from public.pilot_signoffs
        where tenant_id = p_tenant_id
          and branch_id = p_branch_id
          and outcome = 'go'
      ) then
    raise exception 'Go requires a pilot sign-off'
      using errcode = '22023';
  end if;

  if p_go_no_go = 'go'
      and exists (
        select category
        from (values ('printer'), ('scanner'), ('tablet')) required(category)
        where not exists (
          select 1
          from public.hardware_compatibility
          where tenant_id = p_tenant_id
            and category = required.category
            and status = 'passed'
        )
      ) then
    raise exception 'Go requires passed printer, scanner, and tablet compatibility'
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
