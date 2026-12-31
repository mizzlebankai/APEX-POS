create type public.tenant_role as enum (
  'owner',
  'admin',
  'manager',
  'cashier',
  'stock_clerk',
  'accountant'
);

create type public.membership_status as enum (
  'active',
  'invited',
  'suspended'
);

create type public.device_status as enum (
  'active',
  'revoked'
);

create type public.device_platform as enum (
  'desktop',
  'web',
  'tablet',
  'mobile'
);

create table public.tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  currency_code text not null check (currency_code ~ '^[A-Z]{3}$'),
  timezone text not null default 'UTC',
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now()
);

create table public.tenant_memberships (
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  user_id uuid not null references auth.users(id) on delete restrict,
  role public.tenant_role not null,
  status public.membership_status not null default 'active',
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);

create table public.branches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  code text not null check (code ~ '^[A-Z0-9][A-Z0-9_-]{0,19}$'),
  name text not null check (length(btrim(name)) between 1 and 120),
  timezone text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, code)
);

create table public.branch_memberships (
  tenant_id uuid not null,
  branch_id uuid not null,
  user_id uuid not null,
  status public.membership_status not null default 'active',
  created_at timestamptz not null default now(),
  primary key (tenant_id, branch_id, user_id),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, user_id)
    references public.tenant_memberships(tenant_id, user_id) on delete restrict
);

create table public.devices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  user_id uuid not null references auth.users(id) on delete restrict,
  device_key uuid not null,
  label text not null check (length(btrim(label)) between 1 and 80),
  platform public.device_platform not null,
  status public.device_status not null default 'active',
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, device_key),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  check ((status = 'revoked') = (revoked_at is not null))
);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  sku text not null check (length(btrim(sku)) between 1 and 80),
  name text not null check (length(btrim(name)) between 1 and 200),
  description text,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, sku)
);

create table public.product_variants (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  product_id uuid not null,
  sku text not null check (length(btrim(sku)) between 1 and 80),
  name text not null check (length(btrim(name)) between 1 and 120),
  attributes jsonb not null default '{}'::jsonb
    check (jsonb_typeof(attributes) = 'object'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, product_id, id),
  unique (tenant_id, sku),
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict
);

create table public.product_barcodes (
  tenant_id uuid not null,
  barcode text not null check (length(btrim(barcode)) between 1 and 128),
  product_id uuid not null,
  variant_id uuid,
  created_at timestamptz not null default now(),
  primary key (tenant_id, barcode),
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id, variant_id)
    references public.product_variants(tenant_id, product_id, id)
    on delete restrict
);

create table public.audit_events (
  event_id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete restrict,
  branch_id uuid,
  actor_user_id uuid not null references auth.users(id) on delete restrict,
  action text not null check (length(btrim(action)) between 1 and 100),
  entity_type text not null check (length(btrim(entity_type)) between 1 and 100),
  entity_id uuid,
  details jsonb not null default '{}'::jsonb
    check (jsonb_typeof(details) = 'object'),
  occurred_at timestamptz not null default now(),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict
);

create table public.stock_movements (
  event_id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  branch_id uuid not null,
  device_id uuid,
  product_id uuid not null,
  variant_id uuid,
  quantity_delta numeric(14, 3) not null check (quantity_delta <> 0),
  reason text not null check (length(btrim(reason)) between 1 and 80),
  reference_id uuid,
  device_sequence bigint check (device_sequence > 0),
  occurred_at timestamptz not null default now(),
  foreign key (tenant_id, branch_id)
    references public.branches(tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id)
    references public.devices(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id)
    references public.products(tenant_id, id) on delete restrict,
  foreign key (tenant_id, product_id, variant_id)
    references public.product_variants(tenant_id, product_id, id)
    on delete restrict,
  unique (tenant_id, device_id, device_sequence),
  check ((device_id is null) = (device_sequence is null))
);

create index branches_tenant_idx on public.branches(tenant_id);
create index branch_memberships_user_idx
  on public.branch_memberships(tenant_id, user_id, status);
create index devices_branch_idx on public.devices(tenant_id, branch_id, status);
create index products_tenant_name_idx on public.products(tenant_id, name);
create index product_variants_product_idx
  on public.product_variants(tenant_id, product_id);
create index product_barcodes_product_idx
  on public.product_barcodes(tenant_id, product_id);
create index audit_events_tenant_time_idx
  on public.audit_events(tenant_id, occurred_at desc);
create index stock_movements_branch_product_time_idx
  on public.stock_movements(tenant_id, branch_id, product_id, occurred_at);

create function public.is_tenant_member(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.tenant_memberships as membership
    where membership.tenant_id = p_tenant_id
      and membership.user_id = auth.uid()
      and membership.status = 'active'
  );
$$;

create function public.has_tenant_role(
  p_tenant_id uuid,
  p_roles text[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.tenant_memberships as membership
    where membership.tenant_id = p_tenant_id
      and membership.user_id = auth.uid()
      and membership.status = 'active'
      and membership.role::text = any (p_roles)
  );
$$;

create function public.can_access_branch(
  p_tenant_id uuid,
  p_branch_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.tenant_memberships as membership
    join public.branches as branch
      on branch.tenant_id = membership.tenant_id
    where membership.tenant_id = p_tenant_id
      and branch.id = p_branch_id
      and membership.user_id = auth.uid()
      and membership.status = 'active'
      and (
        membership.role in ('owner', 'admin')
        or exists (
          select 1
          from public.branch_memberships as branch_membership
          where branch_membership.tenant_id = p_tenant_id
            and branch_membership.branch_id = p_branch_id
            and branch_membership.user_id = auth.uid()
            and branch_membership.status = 'active'
        )
      )
  );
$$;

create function public.create_tenant_with_owner(
  p_name text,
  p_slug text,
  p_currency_code text,
  p_timezone text default 'UTC'
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  created_tenant_id uuid;
  clean_name text := btrim(p_name);
  clean_slug text := lower(btrim(p_slug));
  clean_currency text := upper(btrim(p_currency_code));
  clean_timezone text := coalesce(nullif(btrim(p_timezone), ''), 'UTC');
begin
  if actor_id is null then
    raise exception 'Authentication is required to create a business'
      using errcode = '28000';
  end if;

  if clean_name is null or length(clean_name) not between 1 and 120 then
    raise exception 'Business name must be between 1 and 120 characters'
      using errcode = '22023';
  end if;

  if clean_slug is null or clean_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Business slug has an invalid format'
      using errcode = '22023';
  end if;

  if clean_currency is null or clean_currency !~ '^[A-Z]{3}$' then
    raise exception 'Currency code must be a three-letter ISO code'
      using errcode = '22023';
  end if;

  if not exists (
    select 1
    from pg_catalog.pg_timezone_names as timezone
    where timezone.name = clean_timezone
  ) then
    raise exception 'Unknown timezone'
      using errcode = '22023';
  end if;

  insert into public.tenants (name, slug, currency_code, timezone, created_by)
  values (clean_name, clean_slug, clean_currency, clean_timezone, actor_id)
  returning id into created_tenant_id;

  insert into public.tenant_memberships (tenant_id, user_id, role)
  values (created_tenant_id, actor_id, 'owner');

  return created_tenant_id;
end;
$$;

create function public.register_device(
  p_tenant_id uuid,
  p_branch_id uuid,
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
  created_device_id uuid;
  clean_label text := btrim(p_label);
begin
  if actor_id is null then
    raise exception 'Authentication is required to register a device'
      using errcode = '28000';
  end if;

  if not public.can_access_branch(p_tenant_id, p_branch_id) then
    raise exception 'Branch access is required to register a device'
      using errcode = '42501';
  end if;

  if p_device_key is null
      or clean_label is null
      or length(clean_label) not between 1 and 80
      or p_platform is null then
    raise exception 'Device key, label, and platform are required'
      using errcode = '22023';
  end if;

  insert into public.devices (
    tenant_id, branch_id, user_id, device_key, label, platform
  )
  values (
    p_tenant_id, p_branch_id, actor_id, p_device_key, clean_label, p_platform
  )
  returning id into created_device_id;

  return created_device_id;
end;
$$;

create function public.revoke_device(p_device_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  device_tenant_id uuid;
begin
  select device.tenant_id
    into device_tenant_id
  from public.devices as device
  where device.id = p_device_id;

  if not found then
    raise exception 'Device was not found'
      using errcode = 'P0002';
  end if;

  if not public.has_tenant_role(device_tenant_id, array['owner', 'admin']) then
    raise exception 'Tenant owner or admin role is required to revoke a device'
      using errcode = '42501';
  end if;

  update public.devices
  set status = 'revoked', revoked_at = now()
  where id = p_device_id
    and status = 'active';

  if not found then
    raise exception 'Device is already revoked'
      using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.is_tenant_member(uuid) from public, anon;
revoke all on function public.has_tenant_role(uuid, text[]) from public, anon;
revoke all on function public.can_access_branch(uuid, uuid) from public, anon;
revoke all on function public.create_tenant_with_owner(text, text, text, text)
  from public, anon;
revoke all on function public.register_device(
  uuid, uuid, uuid, text, public.device_platform
) from public, anon;
revoke all on function public.revoke_device(uuid) from public, anon;

alter table public.tenants enable row level security;
alter table public.tenant_memberships enable row level security;
alter table public.branches enable row level security;
alter table public.branch_memberships enable row level security;
alter table public.devices enable row level security;
alter table public.products enable row level security;
alter table public.product_variants enable row level security;
alter table public.product_barcodes enable row level security;
alter table public.audit_events enable row level security;
alter table public.stock_movements enable row level security;

revoke all on table
  public.tenants,
  public.tenant_memberships,
  public.branches,
  public.branch_memberships,
  public.devices,
  public.products,
  public.product_variants,
  public.product_barcodes,
  public.audit_events,
  public.stock_movements
from anon, authenticated;

grant usage on schema public to authenticated;
grant select on public.tenants, public.tenant_memberships to authenticated;
grant select, insert, update on public.branches to authenticated;
grant select, insert, update on public.branch_memberships to authenticated;
grant select on public.devices to authenticated;
grant select, insert, update on public.products to authenticated;
grant select, insert, update on public.product_variants to authenticated;
grant select, insert, update on public.product_barcodes to authenticated;
grant select on public.audit_events to authenticated;
grant select on public.stock_movements to authenticated;

grant execute on function public.is_tenant_member(uuid) to authenticated;
grant execute on function public.has_tenant_role(uuid, text[]) to authenticated;
grant execute on function public.can_access_branch(uuid, uuid) to authenticated;
grant execute on function public.create_tenant_with_owner(text, text, text, text)
  to authenticated;
grant execute on function public.register_device(
  uuid, uuid, uuid, text, public.device_platform
) to authenticated;
grant execute on function public.revoke_device(uuid) to authenticated;

create policy tenants_select_member
  on public.tenants for select to authenticated
  using (public.is_tenant_member(id));

create policy memberships_select_member
  on public.tenant_memberships for select to authenticated
  using (public.is_tenant_member(tenant_id));

create policy branches_select_scoped
  on public.branches for select to authenticated
  using (public.can_access_branch(tenant_id, id));

create policy branches_insert_admin
  on public.branches for insert to authenticated
  with check (public.has_tenant_role(tenant_id, array['owner', 'admin']));

create policy branches_update_admin
  on public.branches for update to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']))
  with check (public.has_tenant_role(tenant_id, array['owner', 'admin']));

create policy branch_memberships_select_scoped
  on public.branch_memberships for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));

create policy branch_memberships_insert_admin
  on public.branch_memberships for insert to authenticated
  with check (public.has_tenant_role(tenant_id, array['owner', 'admin']));

create policy branch_memberships_update_admin
  on public.branch_memberships for update to authenticated
  using (public.has_tenant_role(tenant_id, array['owner', 'admin']))
  with check (public.has_tenant_role(tenant_id, array['owner', 'admin']));

create policy devices_select_scoped
  on public.devices for select to authenticated
  using (
    public.can_access_branch(tenant_id, branch_id)
    and (
      user_id = auth.uid()
      or public.has_tenant_role(tenant_id, array['owner', 'admin'])
    )
  );

create policy products_select_member
  on public.products for select to authenticated
  using (public.is_tenant_member(tenant_id));

create policy products_insert_catalog_manager
  on public.products for insert to authenticated
  with check (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  );

create policy products_update_catalog_manager
  on public.products for update to authenticated
  using (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  )
  with check (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  );

create policy variants_select_member
  on public.product_variants for select to authenticated
  using (public.is_tenant_member(tenant_id));

create policy variants_insert_catalog_manager
  on public.product_variants for insert to authenticated
  with check (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  );

create policy variants_update_catalog_manager
  on public.product_variants for update to authenticated
  using (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  )
  with check (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  );

create policy barcodes_select_member
  on public.product_barcodes for select to authenticated
  using (public.is_tenant_member(tenant_id));

create policy barcodes_insert_catalog_manager
  on public.product_barcodes for insert to authenticated
  with check (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  );

create policy barcodes_update_catalog_manager
  on public.product_barcodes for update to authenticated
  using (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  )
  with check (
    public.has_tenant_role(
      tenant_id, array['owner', 'admin', 'manager', 'stock_clerk']
    )
  );

create policy audit_events_select_scoped
  on public.audit_events for select to authenticated
  using (
    (branch_id is null and public.is_tenant_member(tenant_id))
    or public.can_access_branch(tenant_id, branch_id)
  );

create policy stock_movements_select_branch
  on public.stock_movements for select to authenticated
  using (public.can_access_branch(tenant_id, branch_id));
