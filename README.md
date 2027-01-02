# chef-cocks

Web application for managing our chef cock dinner parties.

Each household in the group hosts one dinner a year. The app shows a twelve-month calendar of who hosts when, lets households claim a free month themselves (or ask to move into a taken month, or swap with another household), and lets everyone RSVP to announced dinners (limited seats, first come first served, then a waiting list). People sign in with their Google account.

**To set it up, follow [SETUP.md](SETUP.md).**

## Found a problem or have an idea?

[Open an issue](https://github.com/floriangeron/chef-cocks/issues/new/choose) and pick **Something is broken** or **I have an idea**. You only need a free GitHub account. Issues are public, so please leave out addresses, dietary requirements and other personal details.

## How it is built

- A static site built with [Vite](https://vite.dev) (`index.html`, `src/main.js`, `src/style.css`), hosted on Vercel.
- [Supabase](https://supabase.com) for the database, Google login and live updates. The whole database (tables, security rules, admin functions) is in [`supabase/setup.sql`](supabase/setup.sql). Changes to a database that already exists are in [`supabase/migrations/`](supabase/migrations).
- Three settings, all safe to publish: `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` and, for notifications, `VITE_VAPID_PUBLIC_KEY` (see `.env.example`).

```bash
npm install
npm run dev     # local development
npm run build   # what Vercel runs; output in dist/
```

## Home screen app

The site can be added to a phone's home screen and then opens full screen like an app, named "Chef Cocks".

- `public/manifest.webmanifest` sets the name, colours and icons; the iOS meta tags are in `index.html`.
- Icons in `public/icons/` are PNGs of the plate-and-cutlery logo from the header (`apple-touch-icon.png` 180px, 192px and 512px, plus a 512px "maskable" one with more margin for Android).
- On iPhone: open the site in Safari, tap Share, then "Add to Home Screen". The home screen app keeps its own login, separate from Safari, so you sign in with Google once more inside it.

## Emails

The site calls the Supabase Edge Function [`supabase/functions/dinner-emails`](supabase/functions/dinner-emails/index.ts), which sends from a Gmail account dedicated to Chef cocks (SMTP on port 465 with a Google app password; Supabase blocks ports 25 and 587). Setup: SETUP.md, step 8.

- **New dinner** (after a household announces): every approved member outside the hosting household. Only a member of the hosting household can trigger it.
- **A request for you** (after someone sends a request): a swap goes to the members of the target household, a move to the admin(s). Only the person who sent the request can trigger it.
- The function stamps `events.notified_at` / `requests.notified_at` first, so each dinner and request is emailed about once. If no email could be sent, the stamp is cleared; saving the dinner again retries.
- People switch each kind off on My profile (`profiles.email_dinners`, `profiles.email_requests`, both on by default) or with the link in each email (`#unsubscribe=<code>` or `#unsubscribe-requests=<code>` on the site, plus a one-click `List-Unsubscribe` header). The codes live in `email_tokens`, which only the function can read.
- Secrets: `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `SITE_URL`. Deployed with JWT verification off (the unsubscribe link works signed out).

## Notifications

Web push, for the same moments and the same people as the emails. Setup: SETUP.md, step 9. Without `VITE_VAPID_PUBLIC_KEY` the site doesn't offer it.

- **Turn on notifications** on My profile subscribes this device and stores it with `save_push_subscription`. On iPhone this only works in the home screen app (iOS 16.4 or later). Turning it off or logging out removes the device again.
- The `dinner-emails` function encrypts and sends the messages itself with the built-in Web Crypto (RFC 8291 and RFC 8292), so it needs no extra package. Secrets: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `SITE_URL`. A device that no longer exists (404 or 410) is removed.
- The email switches don't affect notifications. If every email for a dinner failed, saving the dinner again retries both; the second notification replaces the first on the device.
- `public/sw.js` shows a notification and opens the right page when it's tapped. It caches nothing. Messages use the "declarative web push" format, which iOS 18.4 and later can show without it.

## Who can do what

The rules are enforced by the database (Postgres row-level security), not only by the page.

- The first person to sign in becomes the admin. Everyone else waits until the admin lets them in (Households → People).
- Everyone who is let in can see everything and add, edit or remove households.
- A household claims a free month itself (`claim_month`), moves to a free month the same way, and can give its month up (`release_month`) until its dinner is announced. Once every month has a dinner, any month can be taken without asking.
- A month that is taken while other months are still free needs a request: a **move** (the admin accepts or declines) or a **swap** (any member of the other household accepts or declines; the admin can too). Accepting applies the change in one step (`accept_request`).
- When a household's month changes, its open requests become `outdated`. A month change that would put an announced dinner outside its month is refused.
- The admin can still set any month directly (Edit months / Fill empty months).
- You can only ask for changes for your own household, and withdraw your own requests.
- Only members of a household ("I belong to", on My profile) can announce, edit or cancel its dinner, add guests and remove people from its list.
- You can only create, change or cancel your own RSVP. The database stamps the sign-up time, so nobody can jump the queue.
- You can only edit your own profile (name, dietary requirements and the email switches). The site shows dietary requirements and RSVP notes only to the hosting household, on its "Manage your dinner" page. The database does not hide them from other members: the group agreed that's fine.

## Data model

| Table | Key | Columns |
| --- | --- | --- |
| `profiles` | user id | `name`, `email` (from Google), `household_id` ("I belong to"), `approved`, `is_admin`, `allergies` (shown as "Dietary requirements"), `email_dinners`, `email_requests` (My profile) |
| `households` | uuid | `name`, `hosts`, `address`, `active` (always true, no longer used by the site), `created_at` |
| `assignments` | `year` + `household_id` | `month` (0–11) |
| `requests` | uuid | `year`, `household_id`, `type` (`swap`/`move`), `target_household_id` or `target_month`, `from_month`, `to_month`, `note`, `created_by`, `status` (`pending`, `accepted`, `declined`, `withdrawn`, `outdated`), `created_at`, `decided_at`, `decided_by`, `notified_at` |
| `events` | uuid (one per `year` + `household_id`) | `date`, `time`, `seats`, `note`, `notified_at` (set when the "new dinner" email went out) |
| `rsvps` | uuid | `event_id`, `user_id` (empty for a guest the host added), `added_by`, `name`, `size` (1–6), `diet_notes`, `created_at` |
| `email_tokens` | user id | `token` (secret unsubscribe code; no access from the site) |
| `push_subscriptions` | `endpoint` (a device's push address) | `user_id`, `p256dh`, `auth` (the device's encryption keys), `created_at`; no access from the site |

Seats fill strictly in RSVP order; everyone after the first party that doesn't fit goes on the waiting list. Removing a household also removes its months, requests, dinners and their RSVPs.

## History

The first version ran as a claude.ai artifact; its single-file source is in the git history (commit `6cfb34b`).
