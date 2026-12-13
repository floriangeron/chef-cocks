# chef-cocks

Web application for managing our chef cock dinner parties.

Each household in the group hosts one dinner a year. The app shows a twelve-month calendar of who hosts when, lets households ask the admin to swap or move their month, and lets everyone RSVP to announced dinners (limited seats, first come first served, then a waiting list).

## Status: artifact version

`index.html` is the current app exactly as it runs as a claude.ai artifact ("Chef cocks"). It is a single self-contained page, but it **does not run on its own**: it relies on the claude.ai artifact runtime for

- `claude.use('db')`: the shared database (Firestore-like `doc` / `collection` / `onSnapshot` API), and
- `claude.use('user')`: the signed-in user's id, name and permissions (admin = artifact owner/editor).

Opened directly in a browser, it shows the layout but cannot load or save data.

It will be ported later to a standalone site (Supabase with Google login, hosted on Vercel). That rebuild has not started yet.

## Data model (artifact database)

| Collection | Document id | Fields |
| --- | --- | --- |
| `households` | random | `name`, `hosts`, `address`, `active` (participates this year), `created` |
| `assign` | `{year}_{householdId}` | `year`, `hid`, `month` (0–11); written by the admin only |
| `requests` | random | `year`, `hid`, `type` (`swap` or `move`), `target`, `fromMonth`, `toMonth`, `note`, `by`, `status` (`pending`, `accepted`, `declined`, `withdrawn`), `at` |
| `members` | user id | `hid`: the household the user says they belong to |
| `events` | `{year}_{householdId}` | `date`, `time`, `cap` (seats), `note`, `by`, `at` |
| `rsvps` | `{eventId}__{userId}` (or `__g…` for host-added guests) | `eid`, `uid`, `name`, `size` (1–6), `at`, `byHost` |
| `settings` | `app` | `year`: the current year |

Seats fill strictly in RSVP order; everyone after the first party that doesn't fit goes on the waiting list. Only members of a household can announce its dinner and manage its guest list (enforced in the UI only).
