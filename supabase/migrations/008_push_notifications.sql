-- Chef cocks migration 008: notifications on phones and browsers (web push)
--
-- Only for a database that was set up with an older supabase/setup.sql.
-- (A new database set up with the current setup.sql already has this.)
-- Run it once: Supabase > SQL Editor > New query > paste this whole file > Run.
-- It only adds things, keeps all existing data, and is safe to run twice.

-- One row per device where someone tapped "Turn on notifications" on My profile.
-- No one can read this table from the site: only the dinner-emails function can.
create table if not exists public.push_subscriptions (
  endpoint   text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 2000),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  p256dh     text not null check (char_length(p256dh) <= 200),  -- the device's keys: messages are
  auth       text not null check (char_length(auth) <= 100),    -- encrypted so only it can read them
  created_at timestamptz not null default now()
);
create index if not exists push_subscriptions_user_id_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to service_role;

-- Turn notifications on for this device. If someone else used it before, it is yours now.
create or replace function public.save_push_subscription(endpoint text, p256dh text, auth text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.app_is_member() then
    raise exception 'Sign in first';
  end if;
  insert into public.push_subscriptions as s (endpoint, user_id, p256dh, auth)
  values ($1, auth.uid(), $2, $3)
  on conflict on constraint push_subscriptions_pkey do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth;
end
$$;

-- Turn them off again for this device.
create or replace function public.remove_push_subscription(endpoint text) returns void
language sql security definer set search_path = '' as $$
  delete from public.push_subscriptions s where s.endpoint = $1 and s.user_id = auth.uid()
$$;

revoke all on function public.save_push_subscription(text, text, text), public.remove_push_subscription(text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text), public.remove_push_subscription(text) to authenticated;
