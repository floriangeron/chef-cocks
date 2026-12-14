-- Chef cocks: database setup for Supabase
--
-- Run this ONCE in a new, empty Supabase project:
--   Dashboard > SQL Editor > New query > paste this whole file > Run.
--
-- What it creates
--   profiles     one row per person who signed in with Google (created automatically)
--   households   the participating households (everyone can edit)
--   assignments  which month each household hosts, per year (admin only)
--   requests     swap / move requests (admin accepts or declines)
--   events       a household's dinner: date, time, seats, note (members of that household only)
--   rsvps        sign-ups for a dinner; seats fill in sign-up order, the rest is the waiting list
--
-- Who can do what (enforced by the database, not just the page)
--   * The FIRST person who signs in becomes admin and is let in automatically.
--     Everyone after that sees "waiting for the organiser" until the admin lets them in.
--   * Only people the admin let in can see or change anything.
--   * Only the admin can assign months and accept or decline requests.
--   * Only members of a household can announce, edit or cancel its dinner,
--     add guests to it and remove people from its guest list.
--   * People can only create, change and cancel their own RSVP.
--   * Sign-up order cannot be faked: the database stamps the time itself.

-------------------------------------------------------------------------------
-- Tables
-------------------------------------------------------------------------------

create table public.households (
  id         uuid primary key default gen_random_uuid(),
  name       text not null default '' check (char_length(name) <= 200),
  hosts      text not null default '' check (char_length(hosts) <= 200),
  address    text not null default '' check (char_length(address) <= 200),
  active     boolean not null default true,   -- "Participates" this year
  created_at timestamptz not null default now()
);

create table public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  name         text not null default '' check (char_length(name) <= 200),
  email        text not null default '',
  household_id uuid references public.households (id) on delete set null,  -- "I belong to"
  approved     boolean not null default false,
  is_admin     boolean not null default false,
  allergies    text not null default '' check (char_length(allergies) <= 300),  -- "My profile"
  created_at   timestamptz not null default now()
);

create table public.assignments (
  year         int  not null check (year between 2000 and 2200),
  household_id uuid not null references public.households (id) on delete cascade,
  month        int  not null check (month between 0 and 11),          -- 0 = January
  updated_at   timestamptz not null default now(),
  primary key (year, household_id)
);

create table public.requests (
  id                  uuid primary key default gen_random_uuid(),
  year                int  not null,
  household_id        uuid not null references public.households (id) on delete cascade,
  type                text not null check (type in ('swap', 'move')),
  target_household_id uuid references public.households (id) on delete cascade,  -- swap
  target_month        int check (target_month between 0 and 11),                -- move
  from_month          int check (from_month between 0 and 11),
  to_month            int check (to_month between 0 and 11),
  note                text not null default '' check (char_length(note) <= 300),
  created_by          uuid default auth.uid() references public.profiles (id) on delete set null,
  status              text not null default 'pending'
                        check (status in ('pending', 'accepted', 'declined', 'withdrawn')),
  created_at          timestamptz not null default now(),
  decided_at          timestamptz,
  check ((type = 'swap' and target_household_id is not null)
      or (type = 'move' and target_month is not null))
);

create table public.events (
  id           uuid primary key default gen_random_uuid(),
  year         int  not null,
  household_id uuid not null references public.households (id) on delete cascade,
  date         date not null,
  time         text not null default '19:00' check (time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  seats        int  not null check (seats between 1 and 60),
  note         text not null default '' check (char_length(note) <= 400),
  created_by   uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (year, household_id)
);

create table public.rsvps (
  id         uuid primary key default gen_random_uuid(),
  event_id   uuid not null references public.events (id) on delete cascade,
  user_id    uuid references public.profiles (id) on delete cascade,      -- null = guest added by host
  added_by   uuid references public.profiles (id) on delete set null,     -- set when a host added a guest
  name       text not null check (char_length(name) between 1 and 80),
  size       int  not null default 1 check (size between 1 and 6),
  diet_notes text not null default '' check (char_length(diet_notes) <= 300),
  created_at timestamptz not null default now(),                           -- sign-up order
  unique (event_id, user_id)
);

create index on public.requests (year);
create index on public.events (year);
create index on public.rsvps (event_id);

-------------------------------------------------------------------------------
-- Helper functions used by the security rules
-------------------------------------------------------------------------------

create function public.app_is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select approved from public.profiles where id = auth.uid()), false)
$$;

create function public.app_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select is_admin and approved from public.profiles where id = auth.uid()), false)
$$;

create function public.app_my_household() returns uuid
language sql stable security definer set search_path = '' as $$
  select household_id from public.profiles where id = auth.uid() and approved
$$;

create function public.app_hosts_event(eid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.events e
    where e.id = eid and e.household_id = public.app_my_household()
  )
$$;

-------------------------------------------------------------------------------
-- New Google sign-in -> profile row. First person ever becomes admin.
-------------------------------------------------------------------------------

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  first_user boolean;
begin
  first_user := not exists (select 1 from public.profiles where is_admin);
  insert into public.profiles (id, name, email, approved, is_admin)
  values (
    new.id,
    left(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', ''), 200),
    coalesce(new.email, ''),
    first_user,
    first_user
  );
  return new;
end
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-------------------------------------------------------------------------------
-- Admin actions (run as functions so they are checked and atomic)
-------------------------------------------------------------------------------

-- Let someone in (or take their access away).
create function public.set_approved(target uuid, allow boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_is_admin() then
    raise exception 'Only the admin can do this';
  end if;
  if target = auth.uid() and not allow then
    raise exception 'You cannot remove your own access';
  end if;
  update public.profiles
     set approved = allow,
         household_id = case when allow then household_id else null end
   where id = target;
end
$$;

-- Accept a request: apply the swap or move and mark it accepted, in one go.
create function public.accept_request(request_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  r public.requests;
  m_a int;
  m_b int;
begin
  if not public.app_is_admin() then
    raise exception 'Only the admin can accept requests';
  end if;
  select * into r from public.requests where id = request_id for update;
  if not found or r.status <> 'pending' then
    raise exception 'This request is no longer open';
  end if;

  if r.type = 'swap' then
    select month into m_a from public.assignments where year = r.year and household_id = r.household_id;
    select month into m_b from public.assignments where year = r.year and household_id = r.target_household_id;
    if m_a is null or m_b is null then
      raise exception 'One of the two households has no month any more, so this swap cannot be applied';
    end if;
    update public.assignments set month = m_b, updated_at = now()
     where year = r.year and household_id = r.household_id;
    update public.assignments set month = m_a, updated_at = now()
     where year = r.year and household_id = r.target_household_id;
  else
    insert into public.assignments (year, household_id, month)
    values (r.year, r.household_id, r.target_month)
    on conflict (year, household_id) do update set month = excluded.month, updated_at = now();
  end if;

  update public.requests set status = 'accepted', decided_at = now() where id = request_id;
end
$$;

-------------------------------------------------------------------------------
-- Row-level security
-------------------------------------------------------------------------------

alter table public.profiles    enable row level security;
alter table public.households  enable row level security;
alter table public.assignments enable row level security;
alter table public.requests    enable row level security;
alter table public.events      enable row level security;
alter table public.rsvps       enable row level security;

-- profiles: you always see yourself; members see everyone. You edit only your own
-- name, household and allergies (approved / is_admin can't be changed from the app).
create policy "profiles read" on public.profiles for select to authenticated
  using (id = auth.uid() or public.app_is_member());
create policy "profiles update own" on public.profiles for update to authenticated
  using (id = auth.uid() and public.app_is_member())
  with check (id = auth.uid());

-- households: any member can add, edit and remove.
create policy "households read"   on public.households for select to authenticated using (public.app_is_member());
create policy "households add"    on public.households for insert to authenticated with check (public.app_is_member());
create policy "households edit"   on public.households for update to authenticated using (public.app_is_member()) with check (public.app_is_member());
create policy "households remove" on public.households for delete to authenticated using (public.app_is_member());

-- assignments: members read, admin writes.
create policy "assignments read"   on public.assignments for select to authenticated using (public.app_is_member());
create policy "assignments add"    on public.assignments for insert to authenticated with check (public.app_is_admin());
create policy "assignments edit"   on public.assignments for update to authenticated using (public.app_is_admin()) with check (public.app_is_admin());
create policy "assignments remove" on public.assignments for delete to authenticated using (public.app_is_admin());

-- requests: members read; you can ask for your own household; the admin declines,
-- the person who asked can withdraw. (Accepting goes through accept_request.)
create policy "requests read" on public.requests for select to authenticated using (public.app_is_member());
create policy "requests add" on public.requests for insert to authenticated
  with check (public.app_is_member()
              and created_by = auth.uid()
              and status = 'pending'
              and household_id = public.app_my_household());
create policy "requests admin decides" on public.requests for update to authenticated
  using (public.app_is_admin() and status = 'pending')
  with check (status in ('declined', 'withdrawn'));
create policy "requests withdraw own" on public.requests for update to authenticated
  using (created_by = auth.uid() and status = 'pending' and public.app_is_member())
  with check (status = 'withdrawn');

-- events: members read; only members of the household write its dinner.
create policy "events read"   on public.events for select to authenticated using (public.app_is_member());
create policy "events add"    on public.events for insert to authenticated
  with check (household_id = public.app_my_household());
create policy "events edit"   on public.events for update to authenticated
  using (household_id = public.app_my_household())
  with check (household_id = public.app_my_household());
create policy "events cancel" on public.events for delete to authenticated
  using (household_id = public.app_my_household());

-- rsvps: members read; you RSVP for yourself, the host household adds guests
-- and can remove anyone from its list.
create policy "rsvps read" on public.rsvps for select to authenticated using (public.app_is_member());
create policy "rsvps add" on public.rsvps for insert to authenticated
  with check (public.app_is_member() and (
       (user_id = auth.uid() and added_by is null)
    or (user_id is null and added_by = auth.uid() and public.app_hosts_event(event_id))));
create policy "rsvps edit own" on public.rsvps for update to authenticated
  using (user_id = auth.uid() and public.app_is_member())
  with check (user_id = auth.uid());
create policy "rsvps remove" on public.rsvps for delete to authenticated
  using (public.app_is_member() and (user_id = auth.uid() or public.app_hosts_event(event_id)));

-------------------------------------------------------------------------------
-- What the app (signed-in users) may touch at all. Nothing for anonymous visitors.
-------------------------------------------------------------------------------

revoke all on public.profiles, public.households, public.assignments,
              public.requests, public.events, public.rsvps from anon, authenticated;

grant select on public.profiles to authenticated;
grant update (name, household_id, allergies) on public.profiles to authenticated;

grant select, delete on public.households to authenticated;
grant insert (name, hosts, address, active), update (name, hosts, address, active)
  on public.households to authenticated;

grant select, insert, update, delete on public.assignments to authenticated;

grant select on public.requests to authenticated;
grant insert (year, household_id, type, target_household_id, target_month, from_month, to_month, note)
  on public.requests to authenticated;
grant update (status, decided_at) on public.requests to authenticated;

grant select, delete on public.events to authenticated;
grant insert (year, household_id, date, time, seats, note) on public.events to authenticated;
grant update (date, time, seats, note) on public.events to authenticated;

grant select, delete on public.rsvps to authenticated;
grant insert (event_id, user_id, added_by, name, size, diet_notes) on public.rsvps to authenticated;
grant update (name, size, diet_notes) on public.rsvps to authenticated;

revoke all on function public.app_is_member(), public.app_is_admin(), public.app_my_household(),
  public.app_hosts_event(uuid), public.set_approved(uuid, boolean), public.accept_request(uuid),
  public.handle_new_user() from public, anon;
grant execute on function public.app_is_member(), public.app_is_admin(), public.app_my_household(),
  public.app_hosts_event(uuid), public.set_approved(uuid, boolean), public.accept_request(uuid)
  to authenticated;

-------------------------------------------------------------------------------
-- Live updates: changes made by one person show up for everyone right away.
-------------------------------------------------------------------------------

alter publication supabase_realtime add table
  public.profiles, public.households, public.assignments,
  public.requests, public.events, public.rsvps;
