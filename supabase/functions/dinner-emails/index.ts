// Chef cocks: "new dinner" emails, sent from the organiser's Gmail account.
//
// The site calls this function right after a household announces its dinner.
// It emails every member who has an account, except the hosting household itself
// and anyone who switched "Email me about new dinners" off on My profile.
// Each dinner is emailed about once, even if the function is called again.
//
// It also handles the unsubscribe link at the bottom of each email.
//
// Deploy it as an Edge Function named `dinner-emails` with JWT verification OFF
// (the function checks who is calling itself). See SETUP.md, step 8.
//
// Secrets (Supabase > Edge Functions > Secrets):
//   GMAIL_USER          the Gmail address the emails come from, e.g. someone@gmail.com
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

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'Use POST' }, 405);

  // One-click unsubscribe from the mail app (List-Unsubscribe-Post): POST ?unsubscribe=TOKEN
  const url = new URL(req.url);
  const linkToken = url.searchParams.get('unsubscribe');
  if (linkToken) return unsubscribe(linkToken);

  let body: { event_id?: string; unsubscribe?: string } = {};
  try {
    body = await req.json();
  } catch {
    return reply({ error: 'Expected JSON' }, 400);
  }
  if (body.unsubscribe) return unsubscribe(body.unsubscribe);
  if (body.event_id) return announce(req, body.event_id);
  return reply({ error: 'Nothing to do' }, 400);
});

async function unsubscribe(token: string) {
  if (!UUID.test(token)) return reply({ error: 'This unsubscribe link is not valid.' }, 400);
  const { data: t, error } = await db.from('email_tokens').select('user_id').eq('token', token).maybeSingle();
  if (error) return reply({ error: error.message }, 500);
  if (!t) return reply({ error: 'This unsubscribe link is not valid.' }, 404);
  const { error: e2 } = await db.from('profiles').update({ email_dinners: false }).eq('id', t.user_id);
  if (e2) return reply({ error: e2.message }, 500);
  return reply({ ok: true });
}

async function announce(req: Request, eventId: string) {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD || !SITE_URL) {
    return reply({ error: 'Email is not set up yet: GMAIL_USER, GMAIL_APP_PASSWORD and SITE_URL are needed.' }, 503);
  }
  if (!UUID.test(eventId)) return reply({ error: 'Unknown dinner' }, 400);

  // Who is asking? Only a member of the hosting household may trigger the email.
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: auth } = jwt ? await db.auth.getUser(jwt) : { data: { user: null } };
  const uid = auth?.user?.id;
  if (!uid) return reply({ error: 'Sign in first' }, 401);

  const { data: me } = await db.from('profiles').select('approved, household_id').eq('id', uid).maybeSingle();
  const { data: ev } = await db.from('events').select('id, household_id, date, time, seats, note, notified_at').eq('id', eventId).maybeSingle();
  if (!ev) return reply({ error: 'Unknown dinner' }, 404);
  if (!me?.approved || me.household_id !== ev.household_id) {
    return reply({ error: 'Only the hosting household can do this' }, 403);
  }
  if (ev.notified_at) return reply({ sent: 0, already: true });

  // Claim the dinner so two calls can never both send.
  const { data: claimed, error: claimErr } = await db.from('events')
    .update({ notified_at: new Date().toISOString() })
    .eq('id', eventId).is('notified_at', null).select('id');
  if (claimErr) return reply({ error: claimErr.message }, 500);
  if (!claimed?.length) return reply({ sent: 0, already: true });

  let result: { sent: number; failed: string[] };
  try {
    result = await sendAll(ev, uid);
  } catch (e) {
    result = { sent: 0, failed: [String((e as Error)?.message ?? e)] };
  }
  if (result.failed.length) console.error('Some dinner emails failed:', result.failed);
  if (!result.sent && result.failed.length) {
    // Nothing went out: let the host try again by saving the dinner once more.
    await db.from('events').update({ notified_at: null }).eq('id', eventId);
    return reply({ error: result.failed[0] }, 502);
  }
  return reply({ sent: result.sent, failed: result.failed.length });
}

type Event = { id: string; household_id: string; date: string; time: string; seats: number; note: string };

async function sendAll(ev: Event, senderId: string): Promise<{ sent: number; failed: string[] }> {
  const { data: hh } = await db.from('households').select('name, hosts').eq('id', ev.household_id).maybeSingle();
  const { data: people, error } = await db.from('profiles')
    .select('id, name, email, household_id')
    .eq('approved', true).eq('email_dinners', true).neq('email', '').neq('id', senderId);
  if (error) throw error;
  const to = (people ?? []).filter((p) => p.household_id !== ev.household_id && /@/.test(p.email));
  if (!to.length) return { sent: 0, failed: [] };

  // Make sure everyone has an unsubscribe code, then read them.
  const ids = to.map((p) => p.id);
  const { error: insErr } = await db.from('email_tokens')
    .upsert(ids.map((user_id) => ({ user_id })), { onConflict: 'user_id', ignoreDuplicates: true });
  if (insErr) throw insErr;
  const { data: toks, error: tokErr } = await db.from('email_tokens').select('user_id, token').in('user_id', ids);
  if (tokErr) throw tokErr;
  const tokenOf = Object.fromEntries((toks ?? []).map((t) => [t.user_id, t.token]));

  const host = (hh?.name || 'A household').trim();
  const hosts = (hh?.hosts || '').trim();
  const [y, m, d] = ev.date.split('-').map(Number);
  const when = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
  const subject = `New dinner: ${host}, ${when}`;
  const signUp = `${SITE_URL}/#dinners`;

  const emails = to.map((p) => {
    const first = (p.name || '').trim().split(/\s+/)[0];
    const stop = `${SITE_URL}/#unsubscribe=${tokenOf[p.id]}`;
    const text = [
      `Hi${first ? ' ' + first : ''},`,
      '',
      `${host}${hosts ? ' (' + hosts + ')' : ''} announced their dinner:`,
      `${when} at ${ev.time}, ${ev.seats} seat${ev.seats === 1 ? '' : 's'}.`,
      ev.note ? `\n"${ev.note}"` : '',
      '',
      `Sign up here: ${signUp}`,
      'Seats go in sign-up order; after that you join the waiting list.',
      '',
      '--',
      'You get this email because you are a member of Chef cocks.',
      `Stop these emails: ${stop}`,
      '(or switch off "Email me about new dinners" on My profile)',
    ].join('\n');
    const html = `<div style="font-family:Georgia,serif;font-size:16px;line-height:1.5;color:#2b2420;max-width:520px">
<p>Hi${first ? ' ' + esc(first) : ''},</p>
<p><b>${esc(host)}</b>${hosts ? ' (' + esc(hosts) + ')' : ''} announced their dinner:</p>
<p style="font-size:20px;margin:8px 0"><b>${esc(when)}</b> at ${esc(ev.time)}<br><span style="font-size:15px;color:#6b5f57">${ev.seats} seat${ev.seats === 1 ? '' : 's'}</span></p>
${ev.note ? `<p style="border-left:3px solid #d9c9b8;padding-left:12px;color:#4a3f38">${esc(ev.note).replace(/\n/g, '<br>')}</p>` : ''}
<p><a href="${esc(signUp)}" style="display:inline-block;background:#b5452b;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Sign up on Chef cocks</a></p>
<p style="font-size:14px;color:#6b5f57">Seats go in sign-up order; after that you join the waiting list.</p>
<hr style="border:none;border-top:1px solid #e5dcd3;margin:24px 0 12px">
<p style="font-size:12px;color:#8a7f77">You get this email because you are a member of Chef cocks.
<a href="${esc(stop)}" style="color:#8a7f77">Stop these emails</a>, or switch off “Email me about new dinners” on My profile.</p>
</div>`;
    return {
      from: { name: SENDER_NAME, address: GMAIL_USER },
      to: p.email,
      subject,
      text,
      html,
      headers: {
        'List-Unsubscribe': `<${FUNCTION_URL}?unsubscribe=${tokenOf[p.id]}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    };
  });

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
    for (const m of emails) {
      try {
        await smtp.sendMail(m);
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
