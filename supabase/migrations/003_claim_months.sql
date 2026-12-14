-- Chef cocks migration 003: households claim their own month
--
-- Only for a database that was set up with an older supabase/setup.sql.
-- (A new database set up with the current setup.sql already has this.)
-- Run it once: Supabase > SQL Editor > New query > paste this whole file > Run.
-- It keeps all existing months and requests, and is safe to run twice.
--
-- What changes
--   * A household claims an empty month itself (claim_month). Moving to an empty
--     month works the same way. Once every month has a dinner, any month can be
--     taken without asking.
--   * A month that is already taken (while other months are still empty) needs a
--     "move" request, which the admin accepts, or a "swap" request, which the
--     other household accepts (any member of it; the admin can too).
--   * A household can give its month up (release_month) as long as its dinner
--     isn't announced yet.
--   * When a household's month changes, its open requests become "outdated",
--     so nobody can accept a request that no longer fits.
--   * The admin can still set any month directly (Edit months / Fill empty months).

-- Who decided a request (set automatically), and the new "outdated" status.
alter table public.requests
  add column if not exists decided_by uuid references public.profiles (id) on delete set null;
alter table public.requests drop constraint if exists requests_status_check;
alter table public.requests add constraint requests_status_check
  check (status in ('pending', 'accepted', 'declined', 'withdrawn', 'outdated'));

-- Stamp who decided and when, whenever a request's status changes.
create or replace function public.requests_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    new.decided_at := now();
    new.decided_by := auth.uid();
  end if;
  return new;
end
$$;
drop trigger if exists requests_stamp on public.requests;
create trigger requests_stamp before update on public.requests
  for each row execute function public.requests_stamp();

-- A household's month changed: its open requests no longer fit.
create or replace function public.assignments_outdate_requests() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  y int  := coalesce(new.year, old.year);
  h uuid := coalesce(new.household_id, old.household_id);
begin
  if tg_op = 'UPDATE' and new.month = old.month then
    return null;
  end if;
  update public.requests set status = 'outdated'
   where status = 'pending' and year = y
     and (household_id = h or target_household_id = h);
  return null;
end
$$;
drop trigger if exists assignments_outdate_requests on public.assignments;
create trigger assignments_outdate_requests after insert or update or delete on public.assignments
  for each row execute function public.assignments_outdate_requests();

-- Stop a month change that would leave an announced dinner outside its month.
create or replace function public.app_check_dinner(y int, h uuid, m int) returns void
language plpgsql stable security definer set search_path = '' as $$
declare
  d date;
begin
  select date into d from public.events where year = y and household_id = h;
  if d is not null and (m is null or extract(month from d)::int - 1 <> m) then
    raise exception '% already announced its dinner on %. Change or cancel that dinner first.',
      coalesce(nullif((select name from public.households where id = h), ''), 'This household'),
      to_char(d, 'FMDD FMMonth');
  end if;
end
$$;

-- Claim a month for your own household (or move your household to it).
-- Allowed without asking when the month is empty, or when every month would
-- still have at least one dinner afterwards. Otherwise: send a request.
create or replace function public.claim_month(y int, m int) returns void
language plpgsql security definer set search_path = '' as $$
declare
  h   uuid := public.app_my_household();
  cur int;
  covered int;
begin
  if h is null then
    raise exception 'Choose your household under My profile first';
  end if;
  if m is null or m not between 0 and 11 or y is null or y not between 2000 and 2200 then
    raise exception 'That is not a valid month';
  end if;
  if not exists (select 1 from public.households where id = h and active) then
    raise exception 'Your household is not participating this year';
  end if;

  -- One claim at a time, so two people can't both take the same empty month.
  lock table public.assignments in share row exclusive mode;

  select month into cur from public.assignments where year = y and household_id = h;
  if cur = m then
    return;
  end if;

  if exists (select 1 from public.assignments a join public.households x on x.id = a.household_id
              where a.year = y and a.month = m and x.active and a.household_id <> h) then
    select count(distinct a.month) into covered
      from public.assignments a join public.households x on x.id = a.household_id
     where a.year = y and x.active and a.household_id <> h;
    if covered < 12 and cur is not null and not exists (
         select 1 from public.assignments a join public.households x on x.id = a.household_id
          where a.year = y and a.month = cur and x.active and a.household_id <> h) then
      raise exception 'Someone already hosts in that month, and moving would leave your month without a dinner. Send a move or swap request instead.';
    elsif covered < 12 then
      raise exception 'Someone already hosts in that month and other months are still free. Pick a free month, or send a move or swap request.';
    end if;
  end if;

  perform public.app_check_dinner(y, h, m);

  insert into public.assignments (year, household_id, month)
  values (y, h, m)
  on conflict (year, household_id) do update set month = excluded.month, updated_at = now();
end
$$;

-- Give up your household's month.
create or replace function public.release_month(y int) returns void
language plpgsql security definer set search_path = '' as $$
declare
  h uuid := public.app_my_household();
begin
  if h is null then
    raise exception 'Choose your household under My profile first';
  end if;
  perform public.app_check_dinner(y, h, null);
  delete from public.assignments where year = y and household_id = h;
end
$$;

-- Accept a request: swaps by the other household (or the admin), moves by the admin.
create or replace function public.accept_request(request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.requests;
  m_a int;
  m_b int;
begin
  select * into r from public.requests where id = request_id for update;
  if not found or r.status <> 'pending' then
    raise exception 'This request is no longer open';
  end if;
  if r.type = 'swap' then
    if not (public.app_is_admin() or r.target_household_id = public.app_my_household()) then
      raise exception 'Only the other household can accept this swap';
    end if;
  elsif not public.app_is_admin() then
    raise exception 'Only the admin can accept move requests';
  end if;

  lock table public.assignments in share row exclusive mode;

  if r.type = 'swap' then
    select month into m_a from public.assignments where year = r.year and household_id = r.household_id;
    select month into m_b from public.assignments where year = r.year and household_id = r.target_household_id;
    if m_a is null or m_b is null then
      raise exception 'One of the two households has no month any more, so this swap cannot be applied';
    end if;
    if (r.from_month is not null and m_a <> r.from_month) or (r.to_month is not null and m_b <> r.to_month) then
      raise exception 'The months changed since this swap was asked, so it no longer applies';
    end if;
    perform public.app_check_dinner(r.year, r.household_id, m_b);
    perform public.app_check_dinner(r.year, r.target_household_id, m_a);
    update public.assignments set month = m_b, updated_at = now()
     where year = r.year and household_id = r.household_id;
    update public.assignments set month = m_a, updated_at = now()
     where year = r.year and household_id = r.target_household_id;
  else
    perform public.app_check_dinner(r.year, r.household_id, r.target_month);
    insert into public.assignments (year, household_id, month)
    values (r.year, r.household_id, r.target_month)
    on conflict (year, household_id) do update set month = excluded.month, updated_at = now();
  end if;

  -- (The month change above marked this request outdated; it was accepted.)
  update public.requests set status = 'accepted' where id = request_id;
end
$$;

-- Declining: the admin any request, the other household a swap asked of them.
drop policy if exists "requests swap partner declines" on public.requests;
create policy "requests swap partner declines" on public.requests for update to authenticated
  using (type = 'swap' and status = 'pending' and target_household_id = public.app_my_household())
  with check (status = 'declined');

revoke all on function public.requests_stamp(), public.assignments_outdate_requests(),
  public.app_check_dinner(int, uuid, int), public.claim_month(int, int), public.release_month(int)
  from public, anon;
grant execute on function public.claim_month(int, int), public.release_month(int)
  to authenticated;
