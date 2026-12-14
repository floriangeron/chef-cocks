-- Chef cocks migration 002: allergies (My profile) and dietary notes (RSVP)
--
-- Only for a database that was set up with an older supabase/setup.sql.
-- (A new database set up with the current setup.sql already has this.)
-- Run it once: Supabase > SQL Editor > New query > paste this whole file > Run.
-- It only adds things, keeps all existing data, and is safe to run twice.

-- Your allergies, entered under "My profile".
alter table public.profiles
  add column if not exists allergies text not null default '' check (char_length(allergies) <= 300);

-- Free-text dietary notes on an RSVP (for the people you sign up, or a guest the host adds).
alter table public.rsvps
  add column if not exists diet_notes text not null default '' check (char_length(diet_notes) <= 300);

-- You can edit the allergies on your own profile (the existing "profiles update own"
-- rule already limits edits to your own row). RSVP rules stay as they are.
grant update (allergies) on public.profiles to authenticated;
grant insert (diet_notes), update (diet_notes) on public.rsvps to authenticated;
