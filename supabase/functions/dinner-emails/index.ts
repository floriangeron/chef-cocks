// Chef cocks: emails, sent from a Gmail account dedicated to Chef cocks, and notifications
// on the phones and browsers where someone turned them on (My profile).
//
// 1. "New dinner": the site calls this right after a household announces its dinner.
//    Everyone who has an account gets an email, except the hosting household itself
//    and anyone who switched "Email me about new dinners" off on My profile.
// 2. "A request for you": the site calls this right after someone sends a request.
//    A swap request goes to the members of the other household; a move request goes
//    to the admin(s), who decide it. Unless they switched "Email me when a request
//    needs my answer" off.
// Each dinner and each request is emailed about once, even if the function is called again.
// The same people get a notification on every device where they turned notifications on;
// the email switches don't affect that.
//
// It also handles the unsubscribe links at the bottom of each email.
//
// Deploy it as an Edge Function named `dinner-emails` with JWT verification OFF
// (the function checks who is calling itself). See SETUP.md, step 8.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   GMAIL_USER          the Gmail address the emails come from: a separate account made for
//                       Chef cocks, not a personal one (an app password opens the whole mailbox)
//   GMAIL_APP_PASSWORD  a Google app password for that account (16 letters; spaces are fine)
//   SITE_URL            your site address, e.g. https://chef-cocks.vercel.app
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY   the key pair for notifications (SETUP.md, step 9).
//                       Leave both out to send emails only.
// SUPABASE_URL and the secret key are provided by Supabase automatically.
//
// Mail goes out over SMTP with TLS on port 465 (Supabase blocks ports 25 and 587).
// Gmail allows about 500 emails a day from a personal account.

import { createClient } from 'npm:@supabase/supabase-js@2';
import nodemailer from 'npm:nodemailer@6';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const GMAIL_USER = (Deno.env.get('GMAIL_USER') ?? '').trim();
const GMAIL_APP_PASSWORD = (Deno.env.get('GMAIL_APP_PASSWORD') ?? '').replace(/\s+/g, '');
const SENDER_NAME = 'Chef cocks';
// Only for testing against another mail server; normally left unset.
const SMTP_HOST = Deno.env.get('SMTP_HOST') || 'smtp.gmail.com';
const SMTP_PORT = Number(Deno.env.get('SMTP_PORT') || 465);
const SITE_URL = (Deno.env.get('SITE_URL') ?? '').replace(/\/+$/, '');
const VAPID_PUBLIC_KEY = (Deno.env.get('VAPID_PUBLIC_KEY') ?? '').trim();
const VAPID_PRIVATE_KEY = (Deno.env.get('VAPID_PRIVATE_KEY') ?? '').trim();
const MAIL_READY = !!(GMAIL_USER && GMAIL_APP_PASSWORD && SITE_URL);
const PUSH_READY = !!(VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY && SITE_URL);
const FUNCTION_URL = `${SUPABASE_URL}/functions/v1/dinner-emails`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// Older projects provide SUPABASE_SERVICE_ROLE_KEY; newer ones SUPABASE_SECRET_KEYS (JSON).
function secretKey(): string {
  const legacy = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    return keys.default ?? Object.values(keys)[0] ?? '';
  } catch {
    return '';
  }
}

const db = createClient(SUPABASE_URL, secretKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// The two kinds of email, and the profile switch that turns each off.
type Kind = 'dinners' | 'requests';
const SWITCH: Record<Kind, 'email_dinners' | 'email_requests'> = { dinners: 'email_dinners', requests: 'email_requests' };
const SWITCH_LABEL: Record<Kind, string> = {
  dinners: 'Email me about new dinners',
  requests: 'Email me when a request needs my answer',
};
const kindOf = (k: unknown): Kind => (k === 'requests' ? 'requests' : 'dinners');

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'Use POST' }, 405);

  // One-click unsubscribe from the mail app (List-Unsubscribe-Post): POST ?unsubscribe=TOKEN&kind=...
  const url = new URL(req.url);
  const linkToken = url.searchParams.get('unsubscribe');
  if (linkToken) return unsubscribe(linkToken, kindOf(url.searchParams.get('kind')));

  let body: { event_id?: string; request_id?: string; unsubscribe?: string; kind?: string; test_push?: string } = {};
  try {
    body = await req.json();
  } catch {
    return reply({ error: 'Expected JSON' }, 400);
  }
  if (body.unsubscribe) return unsubscribe(body.unsubscribe, kindOf(body.kind));
  if (body.event_id) return announceDinner(req, body.event_id);
  if (body.request_id) return announceRequest(req, body.request_id);
  if (body.test_push) return testPush(req, body.test_push);
  return reply({ error: 'Nothing to do' }, 400);
});

async function unsubscribe(token: string, kind: Kind) {
  if (!UUID.test(token)) return reply({ error: 'This unsubscribe link is not valid.' }, 400);
  const { data: t, error } = await db.from('email_tokens').select('user_id').eq('token', token).maybeSingle();
  if (error) return reply({ error: error.message }, 500);
  if (!t) return reply({ error: 'This unsubscribe link is not valid.' }, 404);
  const { error: e2 } = await db.from('profiles').update({ [SWITCH[kind]]: false }).eq('id', t.user_id);
  if (e2) return reply({ error: e2.message }, 500);
  return reply({ ok: true, kind });
}

// ---------- shared ----------

async function caller(req: Request) {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: auth } = jwt ? await db.auth.getUser(jwt) : { data: { user: null } };
  const uid = auth?.user?.id;
  if (!uid) return null;
  const { data: me } = await db.from('profiles').select('id, approved, household_id, is_admin').eq('id', uid).maybeSingle();
  return me?.approved ? me : null;
}

const notReady = () =>
  !MAIL_READY && !PUSH_READY
    ? reply({ error: 'Email is not set up yet: GMAIL_USER, GMAIL_APP_PASSWORD and SITE_URL are needed.' }, 503)
    : null;

// Mark a row as emailed about, so two calls can never both send. Returns false if it already was.
async function claim(table: 'events' | 'requests', id: string): Promise<boolean> {
  const { data, error } = await db.from(table)
    .update({ notified_at: new Date().toISOString() })
    .eq('id', id).is('notified_at', null).select('id');
  if (error) throw error;
  return !!data?.length;
}

// Send the emails and the notifications. If every email failed (or, without emails, every
// notification), unmark the row so saving again retries. A notification that is sent twice
// replaces the first one on the device, because both carry the same tag.
async function sendAndReport(table: 'events' | 'requests', id: string,
  build: () => Promise<{ people: Person[]; kind: Kind; mail: (p: Person & { token: string }) => Mail; push: Push }>) {
  let mail: Sent = { ids: [], failed: [] }, push: Sent = { ids: [], failed: [] };
  try {
    const b = await build();
    [mail, push] = await Promise.all([
      attempt(async () => MAIL_READY ? send((await withTokens(b.people, b.kind)).map(b.mail)) : { ids: [], failed: [] }),
      attempt(() => sendPush(b.people.map((p) => p.id), b.push)),
    ]);
  } catch (e) {
    mail.failed.push(String((e as Error)?.message ?? e));
  }
  if (mail.failed.length) console.error(`Some ${table} emails failed:`, mail.failed);
  if (push.failed.length) console.error(`Some ${table} notifications failed:`, push.failed);
  const reached = new Set([...mail.ids, ...push.ids]).size;
  const allFailed = (r: Sent) => !r.ids.length && r.failed.length > 0;
  if (allFailed(mail) || (!reached && allFailed(push))) {
    await db.from(table).update({ notified_at: null }).eq('id', id);
  }
  if (!reached && (mail.failed.length || push.failed.length)) return reply({ error: mail.failed[0] ?? push.failed[0] }, 502);
  return reply({ sent: mail.ids.length, pushed: push.ids.length, reached, failed: mail.failed.length + push.failed.length });
}

// Who got it (profile ids) and what went wrong.
type Sent = { ids: string[]; failed: string[] };
async function attempt(f: () => Promise<Sent>): Promise<Sent> {
  try {
    return await f();
  } catch (e) {
    return { ids: [], failed: [String((e as Error)?.message ?? e)] };
  }
}

type Person = {
  id: string; name: string; email: string; household_id: string | null;
  email_dinners: boolean; email_requests: boolean;
};

// The people to tell. `filter` narrows the query.
// deno-lint-ignore no-explicit-any
async function recipients(exceptId: string, filter: (q: any) => any): Promise<Person[]> {
  const q = db.from('profiles').select('id, name, email, household_id, email_dinners, email_requests')
    .eq('approved', true).neq('id', exceptId);
  const { data: people, error } = await filter(q);
  if (error) throw error;
  return (people ?? []) as Person[];
}

// Those of them who want this kind of email, with their unsubscribe codes.
async function withTokens(people: Person[], kind: Kind): Promise<(Person & { token: string })[]> {
  const list = people.filter((p) => p[SWITCH[kind]] && /@/.test(p.email));
  if (!list.length) return [];
  const ids = list.map((p) => p.id);
  const { error: insErr } = await db.from('email_tokens')
    .upsert(ids.map((user_id) => ({ user_id })), { onConflict: 'user_id', ignoreDuplicates: true });
  if (insErr) throw insErr;
  const { data: toks, error: tokErr } = await db.from('email_tokens').select('user_id, token').in('user_id', ids);
  if (tokErr) throw tokErr;
  const tokenOf = Object.fromEntries((toks ?? []).map((t) => [t.user_id, t.token]));
  return list.map((p) => ({ ...p, token: tokenOf[p.id] }));
}

type Mail = { id: string; to: string; subject: string; text: string; html: string; headers: Record<string, string> };

// Wrap a message in the shared layout: greeting, body, button, footer with the unsubscribe link.
function compose(p: Person & { token: string }, kind: Kind, subject: string,
  body: { text: string[]; html: string; button: string; link: string; after?: string }): Mail {
  const first = (p.name || '').trim().split(/\s+/)[0];
  const stop = `${SITE_URL}/#${kind === 'requests' ? 'unsubscribe-requests' : 'unsubscribe'}=${p.token}`;
  const why = kind === 'requests'
    ? 'You get this email because a request on Chef cocks needs your answer.'
    : 'You get this email because you are a member of Chef cocks.';
  const text = [
    `Hi${first ? ' ' + first : ''},`,
    '',
    ...body.text,
    '',
    `${body.button}: ${body.link}`,
    ...(body.after ? [body.after] : []),
    '',
    '--',
    why,
    `Stop these emails: ${stop}`,
    `(or switch off "${SWITCH_LABEL[kind]}" on My profile)`,
  ].join('\n');
  const html = `<div style="font-family:Georgia,serif;font-size:16px;line-height:1.5;color:#2b2420;max-width:520px">
<p>Hi${first ? ' ' + esc(first) : ''},</p>
${body.html}
<p><a href="${esc(body.link)}" style="display:inline-block;background:#6b1f3a;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(body.button)}</a></p>
${body.after ? `<p style="font-size:14px;color:#6b5f57">${esc(body.after)}</p>` : ''}
<hr style="border:none;border-top:1px solid #e5dcd3;margin:24px 0 12px">
<p style="font-size:12px;color:#8a7f77">${esc(why)}
<a href="${esc(stop)}" style="color:#8a7f77">Stop these emails</a>, or switch off “${esc(SWITCH_LABEL[kind])}” on My profile.</p>
</div>`;
  return {
    id: p.id,
    to: p.email,
    subject,
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${FUNCTION_URL}?unsubscribe=${p.token}&kind=${kind}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}

const quote = (note: string) => note
  ? { text: [`"${note}"`, ''], html: `<p style="border-left:3px solid #d9c9b8;padding-left:12px;color:#4a3f38">${esc(note).replace(/\n/g, '<br>')}</p>` }
  : { text: [], html: '' };

async function send(mails: Mail[]): Promise<Sent> {
  if (!mails.length) return { ids: [], failed: [] };
  const smtp = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: true,
    pool: true,
    maxConnections: 1,
    auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
    tls: Deno.env.get('SMTP_INSECURE_TEST') ? { rejectUnauthorized: false } : undefined,
  });
  const ids: string[] = [];
  const failed: string[] = [];
  try {
    for (const { id, ...m } of mails) {
      try {
        await smtp.sendMail({ ...m, from: { name: SENDER_NAME, address: GMAIL_USER } });
        ids.push(id);
      } catch (e) {
        failed.push(`${m.to}: ${(e as Error)?.message ?? e}`);
        // Wrong password or Gmail refusing: no point trying everyone else.
        if (!ids.length && failed.length === 1 && /auth|login|credentials|535|534/i.test(String((e as Error)?.message))) break;
      }
    }
  } finally {
    smtp.close();
  }
  return { ids, failed };
}

async function householdName(id: string | null) {
  if (!id) return { name: 'A household', hosts: '' };
  const { data } = await db.from('households').select('name, hosts').eq('id', id).maybeSingle();
  return { name: (data?.name || 'A household').trim(), hosts: (data?.hosts || '').trim() };
}

// ---------- 1. a new dinner ----------

async function announceDinner(req: Request, eventId: string) {
  const nr = notReady(); if (nr) return nr;
  if (!UUID.test(eventId)) return reply({ error: 'Unknown dinner' }, 400);
  const me = await caller(req);
  if (!me) return reply({ error: 'Sign in first' }, 401);
  const { data: ev } = await db.from('events').select('id, household_id, date, time, seats, note, notified_at').eq('id', eventId).maybeSingle();
  if (!ev) return reply({ error: 'Unknown dinner' }, 404);
  if (me.household_id !== ev.household_id) return reply({ error: 'Only the hosting household can do this' }, 403);
  if (ev.notified_at || !(await claim('events', eventId))) return reply({ sent: 0, already: true });

  return sendAndReport('events', eventId, async () => {
    const people = (await recipients(me.id, (q) => q)).filter((p) => p.household_id !== ev.household_id);
    const hh = await householdName(ev.household_id);
    const [y, m, d] = ev.date.split('-').map(Number);
    const when = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    });
    const seats = `${ev.seats} seat${ev.seats === 1 ? '' : 's'}`;
    const note = quote(ev.note);
    const push: Push = {
      title: `New dinner: ${hh.name}`,
      body: `${when} at ${ev.time}, ${seats}. Tap to sign up.`,
      view: 'dinners', tag: `dinner-${eventId}`,
    };
    return { people, kind: 'dinners', push, mail: (p) => compose(p, 'dinners', `New dinner: ${hh.name}, ${when}`, {
      text: [`${hh.name}${hh.hosts ? ' (' + hh.hosts + ')' : ''} announced their dinner:`, `${when} at ${ev.time}, ${seats}.`, '', ...note.text],
      html: `<p><b>${esc(hh.name)}</b>${hh.hosts ? ' (' + esc(hh.hosts) + ')' : ''} announced their dinner:</p>
<p style="font-size:20px;margin:8px 0"><b>${esc(when)}</b> at ${esc(ev.time)}<br><span style="font-size:15px;color:#6b5f57">${seats}</span></p>
${note.html}`,
      button: 'Sign up on Chef cocks',
      link: `${SITE_URL}/#dinners`,
      after: 'Seats go in sign-up order; after that you join the waiting list.',
    }) };
  });
}

// ---------- 2. a request that needs an answer ----------

async function announceRequest(req: Request, requestId: string) {
  const nr = notReady(); if (nr) return nr;
  if (!UUID.test(requestId)) return reply({ error: 'Unknown request' }, 400);
  const me = await caller(req);
  if (!me) return reply({ error: 'Sign in first' }, 401);
  const { data: r } = await db.from('requests')
    .select('id, year, household_id, type, target_household_id, target_month, from_month, to_month, note, created_by, status, notified_at')
    .eq('id', requestId).maybeSingle();
  if (!r) return reply({ error: 'Unknown request' }, 404);
  if (r.created_by !== me.id) return reply({ error: 'Only the person who asked can do this' }, 403);
  if (r.status !== 'pending') return reply({ sent: 0, closed: true });
  if (r.notified_at || !(await claim('requests', requestId))) return reply({ sent: 0, already: true });

  return sendAndReport('requests', requestId, async () => {
    const from = await householdName(r.household_id);
    const who = `${from.name}${from.hosts ? ' (' + from.hosts + ')' : ''}`;
    const whoHtml = `<b>${esc(from.name)}</b>${from.hosts ? ' (' + esc(from.hosts) + ')' : ''}`;
    const note = quote(r.note);
    const mo = (m: number | null) => (m === null || m === undefined ? '' : MONTHS[m]);
    const link = `${SITE_URL}/#requests`;
    const after = 'Nothing changes until it is accepted.';
    if (r.type === 'swap') {
      // To the members of the other household: they decide.
      const people = await recipients(me.id, (q) => q.eq('household_id', r.target_household_id));
      const push: Push = {
        title: `Swap request from ${from.name}`,
        body: `They would host in ${mo(r.to_month)}, you in ${mo(r.from_month)}. Tap to answer.`,
        view: 'requests', tag: `request-${requestId}`,
      };
      return { people, kind: 'requests', push, mail: (p) => compose(p, 'requests', `Swap request: ${from.name} asks for ${mo(r.to_month)}`, {
        text: [`${who} would like to swap months with your household for ${r.year}: they would host in ${mo(r.to_month)} and you in ${mo(r.from_month)}.`, '', ...note.text, 'Can you accept or decline it?'],
        html: `<p>${whoHtml} would like to swap months with your household for ${r.year}:</p>
<p style="font-size:18px;margin:8px 0">They host in <b>${esc(mo(r.to_month))}</b>, you host in <b>${esc(mo(r.from_month))}</b></p>
${note.html}<p>Can you accept or decline it?</p>`,
        button: 'Answer on Chef cocks', link, after,
      }) };
    }
    // A move: the admin(s) decide.
    const people = await recipients(me.id, (q) => q.eq('is_admin', true));
    const now = r.from_month === null || r.from_month === undefined
      ? 'They have no month yet.'
      : `They host in ${mo(r.from_month)} now, which would become free.`;
    const push: Push = {
      title: `Move request from ${from.name}`,
      body: `They would like to host in ${mo(r.target_month)} ${r.year}. Tap to answer.`,
      view: 'requests', tag: `request-${requestId}`,
    };
    return { people, kind: 'requests', push, mail: (p) => compose(p, 'requests', `Move request: ${from.name} asks for ${mo(r.target_month)}`, {
      text: [`${who} would like to host in ${mo(r.target_month)} ${r.year}, alongside the household that already hosts then. ${now}`, '', ...note.text, 'As the admin, you decide.'],
      html: `<p>${whoHtml} would like to host in <b>${esc(mo(r.target_month))} ${r.year}</b>, alongside the household that already hosts then. ${esc(now)}</p>
${note.html}<p>As the admin, you decide.</p>`,
      button: 'Answer on Chef cocks', link, after,
    }) };
  });
}

// ---------- notifications (web push) ----------

type Push = { title: string; body: string; view: 'dinners' | 'requests' | 'profile'; tag: string };
type Bytes = ReturnType<TextEncoder['encode']>;
type Device = { endpoint: string; user_id: string; p256dh: string; auth: string };

// Send one notification to every device of these people.
async function sendPush(userIds: string[], msg: Push): Promise<Sent> {
  if (!PUSH_READY || !userIds.length) return { ids: [], failed: [] };
  const { data, error } = await db.from('push_subscriptions').select('endpoint, user_id, p256dh, auth').in('user_id', userIds);
  if (error) throw error;
  return pushTo((data ?? []) as Device[], msg);
}

async function pushTo(devices: Device[], msg: Push): Promise<Sent> {
  // The "declarative web push" format: iPhones on iOS 18.4 and later show it and open `navigate`
  // by themselves. Everything else hands it to public/sw.js, which does the same.
  const payload = new TextEncoder().encode(JSON.stringify({
    web_push: 8030,
    notification: { title: msg.title, body: msg.body, tag: msg.tag, navigate: `${SITE_URL}/#${msg.view}` },
  }));
  const ids = new Set<string>(), failed: string[] = [];
  await Promise.all(devices.map(async (d) => {
    const service = (() => { try { return new URL(d.endpoint).host; } catch { return 'unknown'; } })();
    try {
      const res = await fetch(d.endpoint, {
        method: 'POST',
        headers: {
          Authorization: await vapidHeader(d.endpoint),
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: String(3 * 24 * 3600), // a phone that is off gets it up to 3 days later
          Urgency: 'high',
        },
        body: await encryptFor(d, payload),
        signal: AbortSignal.timeout(10000),
      });
      const text = await res.text();
      if (res.ok) ids.add(d.user_id);
      // Gone: the app was deleted, or notifications were switched off in the phone's settings.
      else if (res.status === 404 || res.status === 410) await db.from('push_subscriptions').delete().eq('endpoint', d.endpoint);
      else failed.push(`${service}: ${res.status} ${text.slice(0, 200)}`);
    } catch (e) {
      failed.push(`${service}: ${(e as Error)?.message ?? e}`);
    }
  }));
  return { ids: [...ids], failed };
}

// "Send a test" on My profile: one notification to the device that asks for it.
async function testPush(req: Request, endpoint: string) {
  if (!PUSH_READY) return reply({ error: 'Notifications are not set up yet: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and SITE_URL are needed.' }, 503);
  const me = await caller(req);
  if (!me) return reply({ error: 'Sign in first' }, 401);
  const { data, error } = await db.from('push_subscriptions').select('endpoint, user_id, p256dh, auth')
    .eq('endpoint', String(endpoint)).eq('user_id', me.id);
  if (error) return reply({ error: error.message }, 500);
  if (!data?.length) return reply({ error: 'Notifications are not on for this device' }, 404);
  const r = await pushTo(data as Device[], { title: 'It works', body: 'Chef cocks can send you notifications on this device.', view: 'profile', tag: 'test' });
  if (r.ids.length) return reply({ ok: true });
  if (r.failed.length) console.error('Test notification failed:', r.failed);
  return reply({ error: r.failed[0] ?? 'This device no longer accepts notifications. Turn them off and on again.' }, 502);
}

const b64u = (b: Bytes) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const utf8 = (s: string) => new TextEncoder().encode(s);
const join = (...parts: Bytes[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// Proves to Apple / Google / Mozilla that the message comes from this site (VAPID, RFC 8292).
// One token per push service, kept for 6 hours: Apple asks not to renew it more than hourly.
const tokens = new Map<string, { header: string; until: number }>();
async function vapidHeader(endpoint: string): Promise<string> {
  const aud = new URL(endpoint).origin;
  const known = tokens.get(aud);
  if (known && known.until > Date.now()) return known.header;
  const pub = unb64u(VAPID_PUBLIC_KEY);
  const key = await crypto.subtle.importKey('jwk', {
    kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33)), d: VAPID_PRIVATE_KEY,
  }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o: unknown) => b64u(utf8(JSON.stringify(o)));
  const unsigned = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: SITE_URL })}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned)));
  const header = `vapid t=${unsigned}.${b64u(sig)}, k=${VAPID_PUBLIC_KEY}`;
  tokens.set(aud, { header, until: Date.now() + 6 * 3600e3 });
  return header;
}

// Encrypts a message so only that device can read it (RFC 8291, aes128gcm).
async function encryptFor(d: { p256dh: string; auth: string }, message: Bytes): Promise<Bytes> {
  const theirs = unb64u(d.p256dh);
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
  const ours = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  const theirKey = await crypto.subtle.importKey('raw', theirs, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirKey }, pair.privateKey, 256));
  const hkdf = async (salt: Bytes, secret: Bytes, info: Bytes, bytes: number) => {
    const k = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8));
  };
  const secret = await hkdf(unb64u(d.auth), shared, join(utf8('WebPush: info\0'), theirs, ours), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(salt, secret, utf8('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, secret, utf8('Content-Encoding: nonce\0'), 12);
  // One record: the message, then the byte 2 ("last record"). Header: salt, record size 4096, our public key.
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(message, new Uint8Array([2]))));
  return join(salt, new Uint8Array([0, 0, 16, 0, ours.length]), ours, body);
}
