-- Protect privileged profile fields from self-escalation via profiles_self_update / profiles_self_insert.
create or replace function public.guard_profile_privilege_changes()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_is_admin boolean := false;
begin
  if v_uid is null then
    return coalesce(new,old);
  end if;
  select exists(
    select 1 from public.profiles p
    where p.id=v_uid and p.role='admin' and p.disabled=false
  ) into v_is_admin;
  if v_is_admin then
    return coalesce(new,old);
  end if;
  if tg_op='INSERT' then
    if new.id=v_uid and (new.role is distinct from 'user'
      or coalesce(new.permissions,'{}'::jsonb) <> '{}'::jsonb
      or coalesce(new.disabled,false) is true) then
      raise exception 'Users cannot self-assign privileged profile fields';
    end if;
  elsif tg_op='UPDATE' then
    if old.id=v_uid and (
      new.role is distinct from old.role
      or new.permissions is distinct from old.permissions
      or new.disabled is distinct from old.disabled
    ) then
      raise exception 'Users cannot change their own role, permissions or disabled status';
    end if;
  end if;
  return coalesce(new,old);
end;
$$;
drop trigger if exists guard_profile_privilege_changes on public.profiles;
create trigger guard_profile_privilege_changes
before insert or update on public.profiles
for each row execute function public.guard_profile_privilege_changes();
revoke all on function public.guard_profile_privilege_changes() from public,anon,authenticated;
