-- Fleet Manager operational scope. All reads/writes go through the authenticated Edge Function.
create table if not exists public.fleet_manager_agent_assignments (
  agent_id uuid primary key references auth.users(id) on delete cascade,
  manager_id uuid not null references auth.users(id) on delete cascade,
  area_name text not null default '',
  assigned_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (manager_id <> agent_id)
);
alter table public.fleet_manager_agent_assignments add column if not exists updated_at timestamptz not null default now();
create unique index if not exists fleet_manager_one_manager_per_agent_idx
  on public.fleet_manager_agent_assignments(agent_id);
create index if not exists fleet_manager_assignments_manager_idx
  on public.fleet_manager_agent_assignments(manager_id);
create table if not exists public.fleet_routes (
  id uuid primary key default gen_random_uuid(),
  manager_id uuid not null references auth.users(id) on delete cascade,
  agent_id uuid not null references auth.users(id) on delete cascade,
  route_name text not null,
  area_name text not null default '',
  active boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists fleet_routes_manager_idx on public.fleet_routes(manager_id,active);
alter table public.store_orders add column if not exists assigned_agent_id uuid references auth.users(id) on delete set null;
alter table public.store_orders add column if not exists assigned_by uuid references auth.users(id) on delete set null;
alter table public.store_orders add column if not exists assigned_at timestamptz;
create index if not exists store_orders_assigned_agent_status_idx
  on public.store_orders(assigned_agent_id,status);
alter table public.fleet_manager_agent_assignments enable row level security;
alter table public.fleet_routes enable row level security;
revoke all on public.fleet_manager_agent_assignments, public.fleet_routes from anon, authenticated;
