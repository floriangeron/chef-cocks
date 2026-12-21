-- Chef cocks migration 007: an RSVP is for 1 or 2 people, and the second person is named
--
-- Only for a database that was set up with an older supabase/setup.sql.
-- (A new database set up with the current setup.sql already has this.)
-- Run it once: Supabase > SQL Editor > New query > paste this whole file > Run.
-- It only adds things, keeps all existing data, and is safe to run twice.
-- Existing RSVPs for 3 or more people stay as they are; new and changed RSVPs must be 1 or 2.

-- The second person: an app member (their profile allergies reach the host),
-- or someone who isn't in the app, by name with their allergies.
alter table public.rsvps
  add column if not exists plus_one_id uuid references public.profiles (id) on delete set null,
  add column if not exists plus_one_name text not null default '' check (char_length(plus_one_name) <= 80),
  add column if not exists plus_one_allergies text not null default '' check (char_length(plus_one_allergies) <= 300);

-- At most 2 seats per RSVP. "not valid" leaves older, bigger RSVPs alone.
alter table public.rsvps drop constraint if exists rsvps_size_check;
alter table public.rsvps drop constraint if exists rsvps_size_1_or_2;
alter table public.rsvps add constraint rsvps_size_1_or_2 check (size between 1 and 2) not valid;

grant insert (plus_one_id, plus_one_name, plus_one_allergies),
      update (plus_one_id, plus_one_name, plus_one_allergies) on public.rsvps to authenticated;
