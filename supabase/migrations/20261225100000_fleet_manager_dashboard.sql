-- Fleet Manager: additive operational assignments; no changes to existing login or QR columns.
create table if not exists public.fleet_manager_agent_assignments (
  manager_id uuid not null references auth.users(id) on delete cascade,
  agent_id uuid not null references auth.users(id) on delete cascade,
  area_name text not null default '',
  assigned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (manager_id, agent_id),
  check (manager_id <> agent_id)
);
create index if not exists fleet_manager_assignments_agent_idx on public.fleet_manager_agent_assignments(agent_id);
create table if not exists public.fleet_routes (
  id uuid primary key default gen_random_uuid(),
  manager_id uuid not null references auth.users(id) on delete cascade,
  route_name text not null,
  area_name text not null default '',
  agent_id uuid references auth.users(id) on delete set null,
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.store_orders add column if not exists assigned_agent_id uuid references auth.users(id) on delete set null;
alter table public.store_orders add column if not exists assigned_by uuid references auth.users(id) on delete set null;
alter table public.store_orders add column if not exists assigned_at timestamptz;
create index if not exists store_orders_assigned_agent_status_idx on public.store_orders(assigned_agent_id,status);
alter table public.fleet_manager_agent_assignments enable row level security;
alter table public.fleet_routes enable row level security;
revoke all on public.fleet_manager_agent_assignments, public.fleet_routes from anon, authenticated;
grant select on public.fleet_manager_agent_assignments, public.fleet_routes to authenticated;
