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
  select sq.session_id
  from public.profiles p
  join public.specific_qr_sessions sq on sq.user_id = p.id
  join public.transfer_sessions ts on ts.id = sq.session_id
  left join public.shop_qr_inventory q on q.claimed_by = p.id
       and q.qr_code = upper(trim(p_qr_code)) and q.status = 'claimed'
  where (p.specific_qr_code = upper(trim(p_qr_code)) or q.id is not null)
    and p.role = 'user'
    and p.disabled = false
    and ts.status = 'active'
    and ts.expires_at > now()
    and sq.updated_at > now() - interval '10 minutes'
  limit 1;
$$;
revoke execute on function public.resolve_specific_qr(text) from public;
grant execute on function public.resolve_specific_qr(text) to anon, authenticated;


-- Atomic, service-role-only QR batch assignment and shop QR claiming.
create or replace function public.assign_shop_qr_batch(
  p_agent_id uuid, p_admin_id uuid, p_codes text[]
) returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_expected integer;
  v_available integer;
  v_updated integer;
  v_role text;
  v_disabled boolean;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'service role required';
  end if;
  select role, disabled into v_role, v_disabled from public.profiles where id = p_admin_id;
  if v_role <> 'admin' or v_disabled is distinct from false then raise exception 'Active admin required'; end if;
  if p_codes is null or cardinality(p_codes) < 1 or cardinality(p_codes) > 500 then
    raise exception 'QR batch must contain 1 to 500 codes';
  end if;
  select count(distinct code) into v_expected from unnest(p_codes) as u(code);
  if v_expected <> cardinality(p_codes) then raise exception 'Duplicate QR codes in batch'; end if;
  select role, disabled into v_role, v_disabled from public.profiles where id = p_agent_id;
  if v_role <> 'staff' or v_disabled is distinct from false then raise exception 'Active staff agent required'; end if;
  select count(*) into v_available from public.shop_qr_inventory
    where qr_code = any(p_codes) and status = 'available';
  if v_available <> cardinality(p_codes) then raise exception 'Some QR codes are unavailable'; end if;
  update public.shop_qr_inventory
    set status='assigned', assigned_agent_id=p_agent_id, assigned_by=p_admin_id, assigned_at=now()
    where qr_code = any(p_codes) and status='available';
  get diagnostics v_updated = row_count;
  if v_updated <> cardinality(p_codes) then raise exception 'Concurrent QR assignment conflict'; end if;
  insert into public.agent_onboarding_audit(agent_id, action, details)
    values(p_admin_id, 'assign_batch', jsonb_build_object('agent_id',p_agent_id,'count',v_updated));
  return v_updated;
end;
$$;

create or replace function public.claim_shop_qr(
  p_agent_id uuid, p_target_user_id uuid, p_qr_code text,
  p_shop_name text, p_mobile text, p_address text,
  p_latitude double precision, p_longitude double precision,
  p_created_account boolean
) returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_qr_id uuid;
  v_role text;
  v_disabled boolean;
  v_permissions jsonb;
begin
  if coalesce(current_setting('request.jwt.claim.role', true), '') <> 'service_role' then
    raise exception 'service role required';
  end if;
  if p_qr_code !~ '^PB-[A-Z0-9]{10}
  if p_latitude is null or p_longitude is null or abs(p_latitude)>90 or abs(p_longitude)>180 then
    raise exception 'Invalid shop GPS location';
  end if;
  select role, disabled, permissions into v_role, v_disabled, v_permissions
    from public.profiles where id=p_agent_id;
  if v_role not in ('admin','staff') or v_disabled is distinct from false then
    raise exception 'Active admin or agent required';
  end if;
  if v_role = 'staff' and coalesce(v_permissions->>'agent_onboarding','false') <> 'true' then
    raise exception 'Agent onboarding permission is required';
  end if;
  select role, disabled into v_role, v_disabled from public.profiles where id=p_target_user_id;
  if v_role <> 'user' or v_disabled is distinct from false then raise exception 'Active user account required'; end if;
  update public.shop_qr_inventory
    set status='claimed', claimed_by=p_target_user_id, claimed_at=now()
    where qr_code=p_qr_code and status='assigned' and assigned_agent_id=p_agent_id
    returning id into v_qr_id;
  if v_qr_id is null then raise exception 'QR is not assigned to this agent or has already been claimed'; end if;
  insert into public.shop_profiles(user_id,shop_name,mobile,address,latitude,longitude,location_updated_at,updated_at)
    values(p_target_user_id,p_shop_name,p_mobile,p_address,p_latitude,p_longitude,now(),now())
    on conflict(user_id) do update set
      shop_name=excluded.shop_name,mobile=excluded.mobile,address=excluded.address,
      latitude=excluded.latitude,longitude=excluded.longitude,
      location_updated_at=now(),updated_at=now();
  insert into public.agent_onboarding_audit(agent_id,target_user_id,qr_code,action,details)
    values(p_agent_id,p_target_user_id,p_qr_code,'claim_qr',
      jsonb_build_object('created_account',p_created_account,'latitude',p_latitude,'longitude',p_longitude));
  return v_qr_id;
end;
$$;

revoke all on function public.assign_shop_qr_batch(uuid,uuid,text[]) from public, anon, authenticated;
revoke all on function public.claim_shop_qr(uuid,uuid,text,text,text,text,double precision,double precision,boolean) from public, anon, authenticated;
grant execute on function public.assign_shop_qr_batch(uuid,uuid,text[]) to service_role;
grant execute on function public.claim_shop_qr(uuid,uuid,text,text,text,text,double precision,double precision,boolean) to service_role;
 then raise exception 'Invalid QR code'; end if;
  if p_latitude is null or p_longitude is null or abs(p_latitude)>90 or abs(p_longitude)>180 then
    raise exception 'Invalid shop GPS location';
  end if;
  select role, disabled into v_role, v_disabled from public.profiles where id=p_agent_id;
  if v_role <> 'staff' or v_disabled is distinct from false then raise exception 'Active agent required'; end if;
  if not exists (select 1 from public.profiles where id=p_agent_id and permissions->>'agent_onboarding'='true') then
    raise exception 'Agent onboarding permission is required';
  end if;
  select role, disabled into v_role, v_disabled from public.profiles where id=p_target_user_id;
  if v_role <> 'user' or v_disabled is distinct from false then raise exception 'Active user account required'; end if;
  update public.shop_qr_inventory
    set status='claimed', claimed_by=p_target_user_id, claimed_at=now()
    where qr_code=p_qr_code and status='assigned' and assigned_agent_id=p_agent_id
    returning id into v_qr_id;
  if v_qr_id is null then raise exception 'QR is not assigned to this agent or has already been claimed'; end if;
  insert into public.shop_profiles(user_id,shop_name,mobile,address,latitude,longitude,location_updated_at,updated_at)
    values(p_target_user_id,p_shop_name,p_mobile,p_address,p_latitude,p_longitude,now(),now())
    on conflict(user_id) do update set
      shop_name=excluded.shop_name,mobile=excluded.mobile,address=excluded.address,
      latitude=excluded.latitude,longitude=excluded.longitude,
      location_updated_at=now(),updated_at=now();
  insert into public.agent_onboarding_audit(agent_id,target_user_id,qr_code,action,details)
    values(p_agent_id,p_target_user_id,p_qr_code,'claim_qr',
      jsonb_build_object('created_account',p_created_account,'latitude',p_latitude,'longitude',p_longitude));
  return v_qr_id;
end;
$$;

revoke all on function public.assign_shop_qr_batch(uuid,uuid,text[]) from public, anon, authenticated;
revoke all on function public.claim_shop_qr(uuid,uuid,text,text,text,text,double precision,double precision,boolean) from public, anon, authenticated;
grant execute on function public.assign_shop_qr_batch(uuid,uuid,text[]) to service_role;
grant execute on function public.claim_shop_qr(uuid,uuid,text,text,text,text,double precision,double precision,boolean) to service_role;
