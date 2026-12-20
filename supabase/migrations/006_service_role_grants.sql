-- Chef cocks migration 006: let the email function read and update the tables it needs
--
-- Supabase no longer gives its server-side "service_role" access to new tables automatically
-- (Supabase changelog 45329, 2026). The dinner-emails function uses that role, so without
-- these grants it fails with "permission denied for table email_tokens" (or profiles, events...).
-- Run it once: Supabase > SQL Editor > New query > paste this whole file > Run.
-- It only adds permissions, keeps all data, and is safe to run twice.
-- The site itself (signed-in users) is not affected: it never uses this role.

grant usage on schema public to service_role;
grant select, insert, update, delete on
  public.profiles, public.households, public.assignments, public.requests,
  public.events, public.rsvps, public.email_tokens
  to service_role;
