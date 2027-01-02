# Setting up Chef cocks

About 30 minutes, once. You need three free accounts: **Supabase** (database and login), **Google Cloud** (the "Sign in with Google" button) and **Vercel** (hosting). Nothing here asks you to share a password or key with anyone else.

You will copy a few values between the three sites. Keep a note open to paste them into:

| Value | Where you find it | Example |
| --- | --- | --- |
| Supabase project URL | Supabase, step 1 | `https://abcdefgh.supabase.co` |
| Supabase publishable key | Supabase, step 1 | `sb_publishable_...` (safe to put in a website) |
| Supabase callback URL | Supabase, step 3 | `https://abcdefgh.supabase.co/auth/v1/callback` |
| Google Client ID and Client secret | Google Cloud, step 4 | `1234-abc.apps.googleusercontent.com` |
| Your site address | Vercel, step 5 | `https://chef-cocks.vercel.app` |

---

## 1. Create the Supabase project

1. Go to [supabase.com/dashboard](https://supabase.com/dashboard), sign in (you can use GitHub) and click **New project**.
2. Name it `chef-cocks`, choose a database password (save it in your password manager; the app doesn't need it) and pick the region closest to you (for example *West EU*). Click **Create new project** and wait a minute.
3. Open **Project Settings** (gear icon) → **API Keys**. Copy the **Publishable key** (`sb_publishable_...`).
   *Older projects show an "anon public" key instead: that works too.*
4. Open **Project Settings** → **Data API** (or the **Connect** button at the top) and copy the **Project URL** (`https://xxxx.supabase.co`).

> Never use the **secret** / **service_role** key in the website. The app only needs the publishable one.

## 2. Create the tables and security rules

1. In Supabase open **SQL Editor** → **New query**.
2. Open [`supabase/setup.sql`](supabase/setup.sql) in this repository, copy the whole file, paste it into the editor and click **Run**. It should say *Success. No rows returned*.
3. Check **Table Editor**: you should see `profiles`, `households`, `assignments`, `requests`, `events` and `rsvps`.

Run the script once, on the empty project. (Running it a second time gives "already exists" errors and changes nothing.)

## 3. Turn on Google login in Supabase (part 1)

1. Open **Authentication** → **Sign In / Providers** and click **Google**.
2. Copy the **Callback URL (for OAuth)** shown there, `https://xxxx.supabase.co/auth/v1/callback`. Leave this tab open; you come back in step 4.6.

## 4. Create the Google sign-in client

1. Go to [console.cloud.google.com](https://console.cloud.google.com) and sign in with your Google account. Create a project (top bar → project picker → **New project**, name it `chef-cocks`).
2. Open **Google Auth Platform** (search for it in the top bar) and click **Get started**:
   - App name: `Chef cocks`; user support email: your address.
   - Audience: **External**.
   - Contact email: your address. Accept the policy and click **Create**.
3. Leave the app unpublished for now. Google only lets you publish once it knows your site's homepage and privacy policy address, and you get that address from Vercel in step 5. You publish in step 6.3.
4. Go to **Clients** → **Create client**:
   - Application type: **Web application**, name `Chef cocks`.
   - **Authorized JavaScript origins**: leave empty for now (you add your Vercel address in step 6).
   - **Authorized redirect URIs**: paste the Supabase **Callback URL** from step 3.
   - Click **Create**.
5. Copy the **Client ID** and **Client secret** from the pop-up.
6. Back in Supabase (**Authentication** → **Sign In / Providers** → **Google**): switch **Enable Sign in with Google** on, paste the Client ID and Client secret, and click **Save**.

## 5. Put the site on Vercel

1. Go to [vercel.com/new](https://vercel.com/new) and import the GitHub repository **floriangeron/chef-cocks**.
2. Vercel recognises it as a **Vite** project; keep the build settings as they are.
3. Open **Environment Variables** and add both:
   - `VITE_SUPABASE_URL` = your Supabase project URL
   - `VITE_SUPABASE_PUBLISHABLE_KEY` = your publishable key
4. Click **Deploy**. When it's done, note your address, for example `https://chef-cocks.vercel.app`.

If you add or change an environment variable later, redeploy (**Deployments** → **⋯** → **Redeploy**): the values are built into the site.

## 6. Tell Supabase and Google your site address

1. Supabase → **Authentication** → **URL Configuration**:
   - **Site URL**: your Vercel address, for example `https://chef-cocks.vercel.app`.
   - **Redirect URLs** → **Add URL**: the same address followed by `/**`, for example `https://chef-cocks.vercel.app/**`. (If you also want to run the site on your own computer, add `http://localhost:5173/**` too.)
   - Save.
2. Google Cloud → **Google Auth Platform** → **Clients** → `Chef cocks` → **Authorized JavaScript origins** → add your Vercel address (no slash at the end). Save.
3. Google Cloud → **Google Auth Platform** → **Branding**, fill in and **Save**:
   - **App name**: `Chef cocks`.
   - **User support email**: your address.
   - **Application home page**: your Vercel address, for example `https://chef-cocks.vercel.app`.
   - **Application privacy policy link**: the same address followed by `/privacy`, for example `https://chef-cocks.vercel.app/privacy`. Open it in your browser first to check it shows the privacy policy.
   - **Authorized domains**: if Google asks for one, add your site's domain without `https://`, for example `chef-cocks.vercel.app`.
   - **Developer contact information**: your address.

   Then go to **Audience** and click **Publish app** (status becomes *In production*). Otherwise only people you list as test users can sign in. The app only asks for name and email, so Google doesn't need to review it. If it still says something is missing, look for the field marked in red on **Branding**.

## 7. Sign in first, as the admin

**Be the first person to open the site and sign in.** The first account that signs in becomes the admin and is let in automatically. Everyone after that lands on an "Almost in" page until you let them in.

1. Open your site and click **Continue with Google**. You should see the calendar with the yellow **Admin** badge.
2. Go to **Households** and add the households (or let your friends do it once they're in).
3. Send your friends the link. When someone signs in, they appear under **Households** → **People** → *Waiting to be let in*. Click **Let in**; their page opens by itself within a few seconds.
4. Each person picks their household under **My profile** → **I belong to**.

That's it. The rest works as before: households claim their own month on the calendar (you can still set months with **Fill empty months** / **Edit months**), move and swap requests show up on **Requests**, and hosts announce their dinner from the calendar.

---

## 8. Emails about new dinners

The site sends two kinds of email:

- **New dinner**: when a household announces its dinner, everyone else who has an account gets an email so they can sign up in time. The hosting household itself gets none.
- **A request for you**: a swap request goes to the members of the other household, who decide it; a move request goes to you (the admin).

Each kind has its own switch under **My profile** (**Email me about new dinners**, **Email me when a request needs my answer**), and each email has a link at the bottom to stop that kind.

The emails are sent by a small Supabase function from **a Gmail account made just for Chef cocks**. No domain is needed, and Gmail allows about 500 emails a day, far more than this needs. Your friends see the emails as coming from "Chef cocks" at that address, replies land in that account's inbox, and every email sent also shows up in its **Sent** folder. Until you finish this step the site works as before and just sends no emails.

> **Use a separate Gmail account, not your personal one.** The app password below gives full access to the mailbox it belongs to (it can read mail too, not only send). With a dedicated account, a leaked password exposes nothing personal. Create one at [accounts.google.com/signup](https://accounts.google.com/signup) if you haven't yet, and do steps 2 and 3 while signed in to **that** account.

1. **Database** (only if your database existed before this feature): run [`005_dinner_emails.sql`](supabase/migrations/005_dinner_emails.sql) as described under *Updating the database later* below.
2. **Turn on 2-Step Verification** for the Chef cocks Gmail account: [myaccount.google.com/signinoptions/twosv](https://myaccount.google.com/signinoptions/twosv). Google only offers app passwords with it switched on.
3. **Create an app password** on that account: go to [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords), type the name `Chef cocks` and click **Create**. Google shows a 16-letter password once. Copy it straight into the next step; you don't need to keep it anywhere else.
   - Keep it out of the code, chats and screenshots: it only belongs in the Supabase secret. Anyone who has it can use the mailbox. Protect your Supabase account with a strong password and two-factor login too, since it holds the secret.
   - To stop it working at any time, open the same page and click the bin icon next to `Chef cocks`. Changing that account's password also cancels it. The site then simply stops sending emails until you create a new one and update the secret.
4. **Supabase secrets**: Supabase → **Edge Functions** → **Secrets**. Add these three and save:
   - `GMAIL_USER` = the Chef cocks Gmail address, for example `chefcocks@gmail.com`.
   - `GMAIL_APP_PASSWORD` = the app password from step 3 (with or without the spaces).
   - `SITE_URL` = your site address, for example `https://chef-cocks.vercel.app`. The emails link here.
5. **The email function**: Supabase → **Edge Functions** → **Deploy a new function** → **Via Editor**.
   - Name it exactly `dinner-emails`.
   - Delete the example code, then paste the whole of [`supabase/functions/dinner-emails/index.ts`](supabase/functions/dinner-emails/index.ts) from this repository.
   - Click **Deploy function**.
6. **Switch off JWT verification** for it: open the function → **Details** (or its settings) → turn **Verify JWT** off → **Save**. This is needed because the unsubscribe link must work without signing in. The function checks itself who is calling: only a member of the hosting household can trigger a dinner email, only the person who sent a request can trigger its email, and each is emailed about only once.
7. **Check it**: on the function page click **Test**, choose **POST**, use the body `{"unsubscribe":"00000000-0000-0000-0000-000000000000"}` and click **Send Request**. The answer *This unsubscribe link is not valid.* means the function is up. The real test is the next dinner someone announces or request someone sends: the site then says *… N people were told about it.*, and the emails appear in the Chef cocks Gmail **Sent** folder.

If an email didn't arrive, look in the Chef cocks Gmail **Sent** folder and inbox (a bounce message lands there), and in Supabase → **Edge Functions** → `dinner-emails` → **Logs**. *Username and Password not accepted* in the logs means the app password is wrong or was cancelled: create a new one and update `GMAIL_APP_PASSWORD`. If nothing at all went out for a dinner, the host can open the dinner and click **Save** again: that tries once more. Each dinner and each request is only ever emailed about once.

---

## 9. Notifications on phones

Optional, and free: no App Store or Apple developer account. Once this is set up, **My profile** has a **Turn on notifications** button. Each person taps it once on each phone or computer where they want notifications. They then get one at the same moments as the emails: a new dinner, and a request that needs their answer. The emails keep working as they do now; someone who doesn't need both can switch the emails off on the same page.

- **iPhone and iPad**: iOS 16.4 or later, and only in the home screen app (in Safari: Share → **Add to Home Screen**), not in Safari itself.
- **Android and computers**: in the browser or in the home screen app.

Until you finish this step the button stays hidden and nothing else changes.

1. **Database** (only if your database existed before this feature): run [`008_push_notifications.sql`](supabase/migrations/008_push_notifications.sql) as described under *Updating the database later* below.
2. **Make a pair of keys.** They prove to Apple and Google that a notification really comes from your site. On a computer, open your site in Chrome, press **F12** (Mac: **Cmd+Option+J**), choose the **Console** tab, paste this and press Enter. (Chrome may first ask you to type `allow pasting`.) The keys are made on your own computer and aren't sent anywhere.

   ```js
   (async () => {
     const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
     const pub = new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey));
     const b64 = btoa(String.fromCharCode(...pub)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
     console.log('PUBLIC KEY:  ' + b64 + '\nPRIVATE KEY: ' + (await crypto.subtle.exportKey('jwk', k.privateKey)).d);
   })();
   ```

   If you have Node.js, `npx web-push generate-vapid-keys` in a terminal gives the same kind of pair. Keep the private key out of the code, chats and screenshots. Make the pair only once: with a new pair, notifications stop on each device until its owner opens the site again.
3. **Supabase secrets**: Supabase → **Edge Functions** → **Secrets**. Add and save:
   - `VAPID_PUBLIC_KEY` = the public key (87 characters, starts with `B`).
   - `VAPID_PRIVATE_KEY` = the private key (43 characters).
   - `SITE_URL` is already there from step 8. Add it if you skipped that step.
4. **Update the function**: Supabase → **Edge Functions** → `dinner-emails` → **Code**. Replace everything with the current [`supabase/functions/dinner-emails/index.ts`](supabase/functions/dinner-emails/index.ts) and deploy. Then check that **Verify JWT** is still off (step 8.6).
5. **Vercel**: **Settings** → **Environment Variables** → add `VITE_VAPID_PUBLIC_KEY` = the same **public** key. Never put the private key here. Then redeploy (**Deployments** → **⋯** → **Redeploy**).
6. **Check it on your phone**: open Chef Cocks from your home screen, go to **My profile**, tap **Turn on notifications**, choose **Allow**, and tap **Send a test**. *It works* should appear within a minute. Tapping a notification opens the page it is about. On iPhones Apple has a known bug where it sometimes opens the app on the page you last had open instead.

If the test doesn't arrive, look at the message under the button and in Supabase → **Edge Functions** → `dinner-emails` → **Logs**. *VapidPkHashMismatch* or *BadJwtToken* means the keys in Supabase and Vercel aren't the same pair.

---

## Updating the database later

When a new feature needs a database change, it comes as a file in [`supabase/migrations/`](supabase/migrations). Run each one once, in order, in Supabase → **SQL Editor** → **New query** → paste the whole file → **Run**. They only add things and keep your data, and running one twice does no harm. Run the migration **before** the new site version goes live on Vercel, or the site can't load its data until you do.

| File | Adds |
| --- | --- |
| [`002_allergies.sql`](supabase/migrations/002_allergies.sql) | Allergies on My profile, dietary notes on RSVPs |
| [`003_claim_months.sql`](supabase/migrations/003_claim_months.sql) | Households claim their own month; swaps are decided by the other household |
| [`004_all_households_participate.sql`](supabase/migrations/004_all_households_participate.sql) | Every household participates (the "Participates" checkbox is gone). Only needed if a household was ever unticked |
| [`005_dinner_emails.sql`](supabase/migrations/005_dinner_emails.sql) | Emails about new dinners and requests: the two switches on My profile and the unsubscribe codes. Dinners announced before you run it never trigger an email. If you ran an earlier version of this file, run it again |
| [`006_service_role_grants.sql`](supabase/migrations/006_service_role_grants.sql) | Lets the email function read the tables it needs. Fixes *permission denied for table email_tokens* |
| [`007_rsvp_plus_one.sql`](supabase/migrations/007_rsvp_plus_one.sql) | RSVPs are for 1 or 2 people, and the second person is named (an app member, or a name plus their allergies) |
| [`008_push_notifications.sql`](supabase/migrations/008_push_notifications.sql) | The devices where someone turned notifications on |

*Setting up a brand new database?* `setup.sql` already includes all migrations, so skip them.

## Good to know

- **Someone else became admin by accident** (they signed in before you): in Supabase → **SQL Editor**, run

  ```sql
  update public.profiles set is_admin = (email = 'YOUR-GMAIL-ADDRESS'), approved = approved or email = 'YOUR-GMAIL-ADDRESS';
  ```

  You can add a second admin the same way with `update public.profiles set is_admin = true, approved = true where email = '...';`.
- **Remove someone completely**: Households → People → **Remove access**. To delete their account too: Supabase → **Authentication** → **Users** → ⋯ → **Delete user**.
- **Free plan pause**: Supabase pauses free projects after about a week without any visits. If the site says it can't reach the database, open the Supabase dashboard and click **Restore project**.
- **Backups**: the data lives in Supabase; **Table Editor** lets you look at and export every table.
- **"Sign in with Google" shows `xxxx.supabase.co`** on Google's screen instead of "Chef cocks". That's normal. It can be changed later with Google brand verification or a Supabase custom domain, which aren't needed for this.

## Run it on your own computer (optional)

```bash
npm install
cp .env.example .env.local   # then fill in the two values
npm run dev                  # opens http://localhost:5173
```

Add `http://localhost:5173/**` to Supabase's Redirect URLs and `http://localhost:5173` to Google's Authorized JavaScript origins so Google login works locally.
