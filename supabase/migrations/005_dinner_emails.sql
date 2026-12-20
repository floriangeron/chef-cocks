-- Chef cocks migration 005: emails about new dinners and about requests that need an answer
--
-- Only for a database that was set up with an older supabase/setup.sql.
-- (A new database set up with the current setup.sql already has this.)
-- Run it once: Supabase > SQL Editor > New query > paste this whole file > Run.
-- It only adds things, keeps all existing data, and is safe to run twice.

-- "Email me about new dinners" on My profile. On for everyone; anyone can switch it off.
alter table public.profiles
  add column if not exists email_dinners boolean not null default true;
-- "Email me when a request needs my answer" on My profile. Also on for everyone.
alter table public.profiles
  add column if not exists email_requests boolean not null default true;
grant update (email_dinners, email_requests) on public.profiles to authenticated;

-- When the "new dinner" email went out for a dinner (null = not yet).
-- Dinners announced before this change count as done, so they never trigger an email.
alter table public.events
  add column if not exists notified_at timestamptz;
update public.events set notified_at = now() where notified_at is null;

-- The same for requests: when the "a request for you" email went out.
alter table public.requests
  add column if not exists notified_at timestamptz;
update public.requests set notified_at = now() where notified_at is null and status <> 'pending';

-- One secret unsubscribe code per person, used in the link at the bottom of each email.
-- No one can read this table from the site: only the email function (which uses the
-- secret key) can.
create table if not exists public.email_tokens (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  token      uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now()
);
alter table public.email_tokens enable row level security;
revoke all on public.email_tokens from anon, authenticated;
