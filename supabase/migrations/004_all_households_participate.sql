-- Chef cocks migration 004: every household participates
--
-- The "Participates" checkbox is gone from the site: every household that exists takes part.
-- Run this once only if someone ever unticked "Participates" for a household; otherwise
-- it changes nothing. Supabase > SQL Editor > New query > paste this whole file > Run.
-- It keeps all data and is safe to run twice. The site works whether or not you run it.
--
-- The households.active column stays (always true) so nothing else has to change.

update public.households set active = true where not active;
