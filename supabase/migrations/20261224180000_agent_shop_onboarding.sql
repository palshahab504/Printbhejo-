-- Agent shop onboarding: separate QR aliases; never replace profiles.specific_qr_code.
create table if not exists public.shop_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  shop_name text not null,
  mobile text,
  address text,
  latitude double precision,
  longitude double precision,
  location_updated_at timestamptz,
  updated_at timestamptz not null default now()
);
create unique index if not exists shop_profiles_mobile_unique
  on public.shop_profiles (mobile) where mobile is not null and mobile <> '';

create table if not exists public.shop_qr_inventory (
  id uuid primary key default gen_random_uuid(),
  qr_code text not null unique
    check (qr_code ~ '^PB-[A-Z0-9]{10}$'),
  status text not null default 'available'
    check (status in ('available','assigned','claimed','revoked')),
  assigned_agent_id uuid references auth.users(id) on delete set null,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz,
  claimed_by uuid references auth.users(id) on delete set null,
  claimed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists shop_qr_inventory_agent_status_idx
  on public.shop_qr_inventory (assigned_agent_id,status);

create table if not exists public.agent_onboarding_audit (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid references auth.users(id) on delete set null,
  target_user_id uuid references auth.users(id) on delete set null,
  qr_code text,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.shop_profiles enable row level security;
alter table public.shop_qr_inventory enable row level security;
alter table public.agent_onboarding_audit enable row level security;
revoke all on public.shop_profiles, public.shop_qr_inventory, public.agent_onboarding_audit from anon, authenticated;
grant select on public.shop_profiles to authenticated;
-- All writes and QR claims are performed by the authenticated Edge Function using service-role,
-- after checking profiles.role and the server-side agent_onboarding permission.

create or replace function public.resolve_specific_qr(p_qr_code text)
returns table(session_id uuid)
language sql
security definer
set search_path = ''
stable
as $$
  select ts.id
  from public.transfer_sessions ts
  join public.profiles p on p.permanent_pin = ts.pin
  left join public.shop_qr_inventory q on q.claimed_by = p.id
       and q.qr_code = upper(trim(p_qr_code)) and q.status = 'claimed'
  where (p.specific_qr_code = upper(trim(p_qr_code)) or q.id is not null)
    and p.role = 'user'
    and p.disabled = false
    and ts.status = 'active'
    and ts.expires_at > now()
  limit 1;
$$;
revoke execute on function public.resolve_specific_qr(text) from public;
grant execute on function public.resolve_specific_qr(text) to anon, authenticated;
