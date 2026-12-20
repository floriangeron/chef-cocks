// Chef cocks: emails, sent from a Gmail account dedicated to Chef cocks.
//
// 1. "New dinner": the site calls this right after a household announces its dinner.
//    Everyone who has an account gets an email, except the hosting household itself
//    and anyone who switched "Email me about new dinners" off on My profile.
// 2. "A request for you": the site calls this right after someone sends a request.
//    A swap request goes to the members of the other household; a move request goes
//    to the admin(s), who decide it. Unless they switched "Email me when a request
//    needs my answer" off.
// Each dinner and each request is emailed about once, even if the function is called again.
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

  let body: { event_id?: string; request_id?: string; unsubscribe?: string; kind?: string } = {};
  try {
    body = await req.json();
  } catch {
    return reply({ error: 'Expected JSON' }, 400);
  }
  if (body.unsubscribe) return unsubscribe(body.unsubscribe, kindOf(body.kind));
  if (body.event_id) return announceDinner(req, body.event_id);
  if (body.request_id) return announceRequest(req, body.request_id);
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
  !GMAIL_USER || !GMAIL_APP_PASSWORD || !SITE_URL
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

// Send, and if nothing at all went out, unmark the row so saving again retries.
async function sendAndReport(table: 'events' | 'requests', id: string, build: () => Promise<Mail[]>) {
  let result: { sent: number; failed: string[] };
  try {
    result = await send(await build());
  } catch (e) {
    result = { sent: 0, failed: [String((e as Error)?.message ?? e)] };
  }
  if (result.failed.length) console.error(`Some ${table} emails failed:`, result.failed);
  if (!result.sent && result.failed.length) {
    await db.from(table).update({ notified_at: null }).eq('id', id);
    return reply({ error: result.failed[0] }, 502);
  }
  return reply({ sent: result.sent, failed: result.failed.length });
}

type Person = { id: string; name: string; email: string; household_id: string | null };

// The people to email, with their unsubscribe codes. `filter` narrows the query.
// deno-lint-ignore no-explicit-any
async function recipients(kind: Kind, exceptId: string, filter: (q: any) => any): Promise<(Person & { token: string })[]> {
  const q = db.from('profiles').select('id, name, email, household_id')
    .eq('approved', true).eq(SWITCH[kind], true).neq('email', '').neq('id', exceptId);
  const { data: people, error } = await filter(q);
  if (error) throw error;
  const list = ((people ?? []) as Person[]).filter((p) => /@/.test(p.email));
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

type Mail = { to: string; subject: string; text: string; html: string; headers: Record<string, string> };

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

async function send(mails: Mail[]): Promise<{ sent: number; failed: string[] }> {
  if (!mails.length) return { sent: 0, failed: [] };
  const smtp = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: true,
    pool: true,
    maxConnections: 1,
    auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
    tls: Deno.env.get('SMTP_INSECURE_TEST') ? { rejectUnauthorized: false } : undefined,
  });
  let sent = 0;
  const failed: string[] = [];
  try {
    for (const m of mails) {
      try {
        await smtp.sendMail({ ...m, from: { name: SENDER_NAME, address: GMAIL_USER } });
        sent++;
      } catch (e) {
        failed.push(`${m.to}: ${(e as Error)?.message ?? e}`);
        // Wrong password or Gmail refusing: no point trying everyone else.
        if (!sent && failed.length === 1 && /auth|login|credentials|535|534/i.test(String((e as Error)?.message))) break;
      }
    }
  } finally {
    smtp.close();
  }
  return { sent, failed };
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
    const people = await recipients('dinners', me.id, (q) => q);
    const to = people.filter((p) => p.household_id !== ev.household_id);
    const hh = await householdName(ev.household_id);
    const [y, m, d] = ev.date.split('-').map(Number);
    const when = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
      weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
    });
    const seats = `${ev.seats} seat${ev.seats === 1 ? '' : 's'}`;
    const note = quote(ev.note);
    return to.map((p) => compose(p, 'dinners', `New dinner: ${hh.name}, ${when}`, {
      text: [`${hh.name}${hh.hosts ? ' (' + hh.hosts + ')' : ''} announced their dinner:`, `${when} at ${ev.time}, ${seats}.`, '', ...note.text],
      html: `<p><b>${esc(hh.name)}</b>${hh.hosts ? ' (' + esc(hh.hosts) + ')' : ''} announced their dinner:</p>
<p style="font-size:20px;margin:8px 0"><b>${esc(when)}</b> at ${esc(ev.time)}<br><span style="font-size:15px;color:#6b5f57">${seats}</span></p>
${note.html}`,
      button: 'Sign up on Chef cocks',
      link: `${SITE_URL}/#dinners`,
      after: 'Seats go in sign-up order; after that you join the waiting list.',
    }));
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
      const to = await recipients('requests', me.id, (q) => q.eq('household_id', r.target_household_id));
      return to.map((p) => compose(p, 'requests', `Swap request: ${from.name} asks for ${mo(r.to_month)}`, {
        text: [`${who} would like to swap months with your household for ${r.year}: they would host in ${mo(r.to_month)} and you in ${mo(r.from_month)}.`, '', ...note.text, 'Can you accept or decline it?'],
        html: `<p>${whoHtml} would like to swap months with your household for ${r.year}:</p>
<p style="font-size:18px;margin:8px 0">They host in <b>${esc(mo(r.to_month))}</b>, you host in <b>${esc(mo(r.from_month))}</b></p>
${note.html}<p>Can you accept or decline it?</p>`,
        button: 'Answer on Chef cocks', link, after,
      }));
    }
    // A move: the admin(s) decide.
    const to = await recipients('requests', me.id, (q) => q.eq('is_admin', true));
    const now = r.from_month === null || r.from_month === undefined
      ? 'They have no month yet.'
      : `They host in ${mo(r.from_month)} now, which would become free.`;
    return to.map((p) => compose(p, 'requests', `Move request: ${from.name} asks for ${mo(r.target_month)}`, {
      text: [`${who} would like to host in ${mo(r.target_month)} ${r.year}, alongside the household that already hosts then. ${now}`, '', ...note.text, 'As the admin, you decide.'],
      html: `<p>${whoHtml} would like to host in <b>${esc(mo(r.target_month))} ${r.year}</b>, alongside the household that already hosts then. ${esc(now)}</p>
${note.html}<p>As the admin, you decide.</p>`,
      button: 'Answer on Chef cocks', link, after,
    }));
  });
}
