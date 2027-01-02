import { createClient } from '@supabase/supabase-js';
import { inject } from '@vercel/analytics';

// Vercel Web Analytics (cookieless page views; does nothing in dev).
// Drop the query string so the Google sign-in ?code=... never leaves the browser.
inject({ beforeSend: e => { const u = new URL(e.url); u.search = ''; return { ...e, url: u.toString() }; } });

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;
const VAPID_KEY = (import.meta.env.VITE_VAPID_PUBLIC_KEY || '').trim();

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const MS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const S = {openHh:new Set(),uid:null,me:null,myName:'',admin:false,year:null,hh:[],assign:{},req:[],members:{},names:{},allergies:{},people:[],ev:{},evById:{},rsvp:[],editing:false,ready:false};
const today = new Date();
const status = t => { $('#status').textContent = t || ''; };
const VIEWS = ['calendar','dinners','households','requests','profile','manage'];

const sb = SUPABASE_URL && SUPABASE_KEY
  ? createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true } })
  : null;

/* ---------- routing ---------- */
function route(){
 const gated = !S.ready;
 document.body.classList.toggle('gated', gated);
 $('#v-gate').hidden = !gated;
 const v = VIEWS.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'calendar';
 for (const a of document.querySelectorAll('nav a')) a.toggleAttribute('aria-current', a.dataset.v === (v === 'manage' ? 'dinners' : v));
 for (const s of VIEWS) $('#v-'+s).hidden = gated || s !== v;
}
addEventListener('hashchange', route);

/* ---------- helpers ---------- */
/* Years offered in the top-right picker. To open a new year, add it here (and update DEFAULT_YEAR if it should open by default). */
const YEARS = [2027];
const DEFAULT_YEAR = 2027;
const yearOf = () => S.year;
const active = () => [...S.hh].sort((a,b) => (a.name||'').localeCompare(b.name||''));
const hName = id => { const h = S.hh.find(x => x.id === id); return h ? (h.name || 'Unnamed household') : 'Removed household'; };
const monthOf = hid => { const a = S.assign[yearOf()+'_'+hid]; return a && Number.isInteger(a.month) ? a.month : null; };
const myHid = () => S.uid ? S.members[S.uid] || '' : '';
const evOf = hid => { const e = S.ev[yearOf()+'_'+hid]; return e && e.date ? e : null; };
const dOf = e => { const [y,m,d] = e.date.split('-').map(Number); return new Date(y, m-1, d); };
const tile = e => { const d = dOf(e); return `<div class="tile"><b>${d.getDate()}</b><span>${MS[d.getMonth()]}</span></div>`; };
const ini = n => esc((String(n||'?').replace(/^(the|de|het)\s+/i,'').match(/\p{L}|\d/u) || ['?'])[0].toUpperCase());
const fmtWhen = e => dOf(e).toLocaleDateString(undefined, {weekday:'short',day:'numeric',month:'short'}) + (e.time ? ', '+e.time : '');
function lists(eid){
 const e = S.ev[eid]; const cap = e ? Math.max(0, +e.cap || 0) : 0;
 const rs = S.rsvp.filter(r => r.eid === eid).sort((a,b) => (a.at||0)-(b.at||0) || a.id.localeCompare(b.id));
 const going = [], wait = []; let used = 0;
 for (const r of rs){ const n = Math.max(1, +r.size || 1); if (!wait.length && used+n <= cap){ going.push(r); used += n; } else wait.push(r); }
 return {going, wait, used, cap};
}
/* The second seat of an RSVP: an app member (their profile allergies count) or someone named by hand. */
const plusName = r => r.plusId ? (S.names[r.plusId] || r.plusName || 'Someone') : r.plusName;
const who = r => (r.name || 'Someone') + (plusName(r) ? ' & ' + plusName(r) : '');
/* Each person behind an RSVP with their allergies, for the host. */
const heads = r => {
 const out = [{name:r.name || 'Someone', alg:r.uid ? (S.allergies[r.uid] || '') : ''}];
 if (plusName(r)) out.push({name:plusName(r), alg:r.plusId ? (S.allergies[r.plusId] || '') : r.plusAlg});
 return out;
};
/* App members already coming to a dinner, on their own RSVP or as someone's second seat. */
const coming = (eid, skipId) => { const s = new Set(); for (const r of S.rsvp) if (r.eid === eid && r.id !== skipId){ if (r.uid) s.add(r.uid); if (r.plusId) s.add(r.plusId); } return s; };
const canHost = hid => !!S.uid && !!hid && hid === myHid();
/* Month claiming. Same rule as claim_month in the database: you can take a month
   yourself if no other household hosts in it, or if every month would still have
   a dinner afterwards. Otherwise you send a move or swap request. */
const myActive = () => { const h = myHid(); return h && active().some(x => x.id === h) ? h : ''; };
const inMonth = m => active().filter(h => monthOf(h.id) === m);
function canTake(m){
 const me = myActive(); if (!me) return false;
 const others = active().filter(h => h.id !== me);
 if (!others.some(h => monthOf(h.id) === m)) return true;
 return new Set(others.map(h => monthOf(h.id)).filter(x => x !== null)).size === 12;
}
function monthAct(i){
 const me = myActive(); if (!me || monthOf(me) === i || (S.admin && S.editing)) return '';
 if (canTake(i)) return `<div class="row mact"><button class="${monthOf(me) !== null ? 'move' : 'acc'}" data-claim="${i}">${monthOf(me) !== null ? 'Move here' : 'Claim '+MONTHS[i]}</button></div>`;
 return `<div class="row mact"><button data-ask="${i}">Ask for ${MONTHS[i]}</button></div>`;
}
const ms = t => t ? new Date(t).getTime() : 0;

/* Run a Supabase call; throw its error so guard() can show it. */
async function run(q){ const {data, error} = await q; if (error) throw error; return data; }
async function guard(p, msg){
 try { return (await p) ?? true; }
 catch(e){ console.error(e); status(msg || ('Could not save: ' + (e && e.message || e))); return false; }
}

/* ---------- render ---------- */
function renderYear(){
 const sel = $('#year');
 sel.innerHTML = YEARS.map(y => `<option value="${y}"${y===S.year?' selected':''}>${y}</option>`).join('');
}
function renderMe(){
 const sel = $('#me'); if (document.activeElement === sel) return;
 sel.innerHTML = '<option value="">Choose household</option>' + active().map(h => `<option value="${esc(h.id)}"${h.id===myHid()?' selected':''}>${esc(h.name||'Unnamed household')}</option>`).join('');
 sel.disabled = !S.uid;
}
function chip(h){
 const mine = h.id === myHid();
 const pend = S.req.some(r => r.status==='pending' && r.year===yearOf() && r.hid===h.id);
 const e = evOf(h.id); const hasM = monthOf(h.id) !== null;
 const b = [];
 if (canHost(h.id)) b.push(`<button data-ev="${esc(h.id)}">${e?'Edit dinner':'Set date &amp; time'}</button>`);
 if (mine && pend) b.push('<span class="tag2">Request pending</span>');
 if (mine && hasM && !e) b.push(`<button class="ghost" data-release="1">Give up month</button>`);
 if (e && !mine) b.push(`<button data-go="${esc(h.id)}">RSVP</button>`);
 let when = '';
 if (e){ const L = lists(yearOf()+'_'+h.id); when = `<span class="when">${esc(fmtWhen(e))} · ${L.used}/${L.cap} seats${L.wait.length?' · '+L.wait.length+' waiting':''}</span>`; }
 return `<div class="chip${mine?' mine':''}"><b>${esc(h.name||'Unnamed household')}${mine?' <span class="tag2" style="display:inline">· you</span>':''}</b>${h.hosts?`<span>${esc(h.hosts)}</span>`:''}${h.address?`<span>${esc(h.address)}</span>`:''}${when}${b.length?`<div class="act row">${b.join('')}</div>`:''}</div>`;
}
function renderNext(){
 const t = today.getFullYear()+'-'+String(today.getMonth()+1).padStart(2,'0')+'-'+String(today.getDate()).padStart(2,'0');
 const all = Object.entries(S.ev).filter(([k,e]) => e && e.date && e.date >= t && S.hh.some(h => h.id===e.hid)).sort((a,b) => (a[1].date+(a[1].time||'')).localeCompare(b[1].date+(b[1].time||'')));
 const box = $('#next');
 if (!all.length){ box.innerHTML = ''; return; }
 const [eid, e] = all[0]; const h = S.hh.find(x => x.id===e.hid); const L = lists(eid); const pct = L.cap ? Math.min(100, L.used/L.cap*100) : 100;
 const mineR = S.rsvp.find(r => r.eid===eid && r.uid===S.uid); const host = e.hid === myHid();
 const days = Math.round((dOf(e) - new Date(today.getFullYear(), today.getMonth(), today.getDate()))/864e5);
 const when = days===0 ? 'Tonight' : days===1 ? 'Tomorrow' : 'In '+days+' days';
 const st = host ? 'You’re hosting' : mineR ? (L.going.includes(mineR) ? 'You’re going' : 'You’re on the waiting list') : (L.used<L.cap && !L.wait.length ? 'Seats available' : 'Full, waiting list open');
 box.innerHTML = `<div class="next">${tile(e)}<div><p class="eyebrow">Next dinner · ${esc(when)}</p><h3>${esc(h?h.name||'Unnamed household':'')}</h3><p>${esc(fmtWhen(e))}${h&&h.address?' · '+esc(h.address):''}</p></div>
 <div class="go"><div style="flex:1 1 200px"><div class="sl">${L.used} of ${L.cap} seats · ${esc(st)}</div><div class="seats" style="margin-top:6px"><i style="width:${pct}%"></i></div></div><button class="acc" data-go="1">${host||mineR?'See guest list':'RSVP'}</button></div></div>`;
}
function renderCal(){
 const y = yearOf(); $('#calTitle').textContent = 'Who hosts when in '+y;
 const hs = active();
 $('#months').innerHTML = MONTHS.map((m,i) => {
  const here = hs.filter(h => monthOf(h.id)===i);
  const now = y===today.getFullYear() && i===today.getMonth();
  if (!here.length) return `<div class="month open${now?' now':''}"><div class="mn">${MS[i]}</div><div class="list"><div class="empty">No dinner planned</div>${monthAct(i)}</div></div>`;
  return `<div class="month${now?' now':''}"><div class="mn">${MS[i]}<small>${here.length>1?here.length+' dinners':''}</small></div><div class="list">${here.map(chip).join('')}${monthAct(i)}</div></div>`;
 }).join('');
 renderNext();
 const un = hs.filter(h => monthOf(h.id)===null);
 const me = myActive();
 $('#claimHint').hidden = !me || monthOf(me) !== null;
 $('#unassignedBox').hidden = !un.length;
 $('#unassigned').innerHTML = un.map(chip).join('');
 $('#adminTools').hidden = !S.admin;
 $('#spread').disabled = !un.length;
 $('#editToggle').textContent = S.editing ? 'Done' : 'Edit months';
 $('#assignEdit').hidden = !(S.admin && S.editing);
 if (S.admin && S.editing && !$('#assignRows').contains(document.activeElement)){
  $('#assignRows').innerHTML = hs.map(h => { const mo = monthOf(h.id); return `<tr><td>${esc(h.name||'Unnamed household')}</td><td><select data-assign="${esc(h.id)}" aria-label="Month for ${esc(h.name)}"><option value="">Not assigned</option>${MONTHS.map((m,i) => `<option value="${i}"${mo===i?' selected':''}>${m}</option>`).join('')}</select></td></tr>`; }).join('') || '<tr><td colspan="2" class="empty">Add households first.</td></tr>';
 }
}
function renderHh(){
 const box = $('#hhList');
 const ae = document.activeElement;
 if (box.contains(ae) && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName)){ box.dataset.stale = '1'; }
 else {
  delete box.dataset.stale;
  const hs = [...S.hh].sort((a,b) => (a.created||0)-(b.created||0));
  box.innerHTML = hs.map(h => `<div class="hcard" data-id="${esc(h.id)}">
  <div class="hh-top"><span class="av">${ini(h.name)}</span><div><b>${esc(h.name||'New household')}</b><div class="hint" style="margin:0">${monthOf(h.id)!==null?'Hosts in '+MONTHS[monthOf(h.id)]+' '+yearOf():'No month yet'}</div></div></div>
  <div class="sum">${h.hosts?`<span>${esc(h.hosts)}</span>`:''}${h.address?`<span>${esc(h.address)}</span>`:''}</div>
  <details${S.openHh.has(h.id)||!h.name?' open':''}><summary>Edit details</summary><div class="fields">
  <label>Household name<input data-f="name" value="${esc(h.name)}" placeholder="e.g. The Jansens" maxlength="200"></label>
  <label>Hosts<input data-f="hosts" value="${esc(h.hosts)}" placeholder="e.g. Anna & Tom" maxlength="200"></label>
  <label>Address<input data-f="address" value="${esc(h.address)}" placeholder="Street, city" maxlength="200"></label>
  </div></details>
  <div class="tools"><button class="ghost" data-del="${esc(h.id)}">Remove</button></div>
  <p class="hint" style="margin:0">${(() => { const m = Object.keys(S.members).filter(u => S.members[u]===h.id); return m.length ? 'Members in the app: '+m.map(u => esc(u===S.uid ? 'you' : (S.names[u]||'someone'))).join(', ') : 'No one has joined this household in the app yet.'; })()}</p></div>`).join('') || '<div class="empty">No households yet. Add the first one.</div>';
 }
 renderPeople();
}
function renderPeople(){
 const box = $('#people');
 box.hidden = !S.admin;
 if (S.admin){
  const waiting = S.people.filter(p => !p.approved);
  const inn = S.people.filter(p => p.approved).sort((a,b) => (a.name||'').localeCompare(b.name||''));
  const row = (p, btn) => `<div class="person"><div><p><b>${esc(p.name||'(no name)')}</b>${p.is_admin?' <span class="badge" style="font-size:12px;padding:2px 8px">Admin</span>':''}</p><p class="meta">${esc(p.email)}${p.household_id?' · '+esc(hName(p.household_id)):''}</p></div>${btn}</div>`;
  box.innerHTML = `<h3>People</h3><p class="lead" style="margin:0">Only you see this. People who sign in with Google wait here until you let them in.</p>`
   + (waiting.length ? `<h4 style="margin:12px 0 0;color:var(--mute);font-weight:500">Waiting to be let in</h4>` + waiting.map(p => row(p, `<div class="row"><button class="pri" data-allow="${esc(p.id)}">Let in</button></div>`)).join('') : '<p class="empty">No one is waiting to be let in.</p>')
   + `<h4 style="margin:12px 0 0;color:var(--mute);font-weight:500">Have access (${inn.length})</h4>`
   + inn.map(p => row(p, p.id===S.uid ? '' : `<button class="ghost" data-deny="${esc(p.id)}">Remove access</button>`)).join('');
 }
 $('#acct').innerHTML = `<span>Signed in as <b>${esc(S.myName||'you')}</b>${S.me&&S.me.email?' ('+esc(S.me.email)+')':''}</span><button class="ghost" data-signout="1">Log out</button>`;
}
function reqText(r){
 const who = esc(hName(r.hid));
 if (r.type==='swap') return `<b>${who}</b> asks <b>${esc(hName(r.target))}</b> to swap months` + (r.fromMonth!=null && r.toMonth!=null ? ` (${MONTHS[r.fromMonth]} ↔ ${MONTHS[r.toMonth]})` : '');
 return `<b>${who}</b> asks to move` + (r.fromMonth!=null ? ` from ${MONTHS[r.fromMonth]}` : '') + ` to <b>${MONTHS[r.target]||'?'}</b>`;
}
/* Who decides: the admin decides moves; the other household decides swaps (the admin can too). */
const canDecide = r => r.status==='pending' && (S.admin || (r.type==='swap' && !!myHid() && r.target===myHid()));
function renderReq(){
 const y = yearOf(); const rs = S.req.filter(r => r.year===y).sort((a,b) => (b.at||0)-(a.at||0));
 const pend = rs.filter(r => r.status==='pending').sort((a,b) => canDecide(b)-canDecide(a)), done = rs.filter(r => r.status!=='pending');
 const forMe = pend.filter(canDecide).length;
 const n = $('#reqN'); n.hidden = !forMe; n.textContent = forMe;
 $('#reqPending').innerHTML = pend.map(r => {
  const mine = r.by === S.uid; const dec = canDecide(r);
  const btns = (dec ? `<button class="pri" data-acc="${esc(r.id)}">Accept</button><button data-dec="${esc(r.id)}">Decline</button>` : '') + (mine && !dec ? `<button data-wd="${esc(r.id)}">Withdraw</button>` : '');
  const wait = r.type==='swap' ? 'Waiting for '+esc(hName(r.target)) : 'Waiting for the admin';
  const ask = dec && r.type==='swap' && r.target===myHid() ? '<p class="ask">Your household is asked</p>' : '';
  return `<div class="req${dec?' forme':''}"><div>${ask}<p>${reqText(r)}</p>${r.note?`<p class="note">“${esc(r.note)}”</p>`:''}<p class="meta">Sent ${new Date(r.at).toLocaleDateString()}${r.by&&S.names[r.by]?' by '+esc(S.names[r.by]):''}${dec?' · '+wait:''}</p></div><div class="row">${btns}${dec?'':`<span class="meta">${wait}</span>`}</div></div>`;
 }).join('') || '<div class="empty">No open requests.</div>';
 const why = r => r.status==='outdated' ? 'One of the months changed before anyone answered.' : (r.decidedBy && S.names[r.decidedBy] && r.status!=='withdrawn' ? esc(r.status[0].toUpperCase()+r.status.slice(1))+' by '+esc(S.names[r.decidedBy]) : '');
 $('#reqDone').innerHTML = done.slice(0,30).map(r => `<div class="req"><div><p>${reqText(r)}</p><p class="meta">${new Date(r.at).toLocaleDateString()}${why(r)?' · '+why(r):''}</p></div><span class="st-${esc(r.status)}">${esc(r.status[0].toUpperCase()+r.status.slice(1))}</span></div>`).join('') || '<div class="empty">Nothing yet.</div>';
}
function renderDin(){
 const y = yearOf(); $('#dinTitle').textContent = 'Dinners in '+y;
 $('#noHh').hidden = !S.uid || !!myHid();
 const evs = active().map(h => ({h, e:evOf(h.id)})).filter(x => x.e).sort((a,b) => (a.e.date+(a.e.time||'')).localeCompare(b.e.date+(b.e.time||'')));
 $('#dinList').innerHTML = evs.map(({h,e}) => {
  const eid = y+'_'+h.id; const L = lists(eid); const pct = L.cap ? Math.min(100, L.used/L.cap*100) : 100;
  const mineR = S.rsvp.find(r => r.eid===eid && r.uid===S.uid);
  const host = h.id === myHid();
  const edit = canHost(h.id);
  const li = r => `<li${r.uid===S.uid?' class="me"':''}><span class="nm">${esc(who(r))}${(+r.size||1)>1&&!plusName(r)?' <span class="meta">· '+(+r.size)+' people</span>':''}${r.byHost?' <span class="meta">· added by host</span>':''}</span>${edit?`<button class="ghost kick" data-kick="${esc(r.id)}">Remove</button>`:''}</li>`;
  let you = '';
  if (host) you = `<div class="you">This is your dinner.</div>`;
  else if (mineR){ const inn = L.going.includes(mineR); you = `<div class="you ${inn?'in':'wait'}">${inn?'You’re on the guest list.':'You’re number '+(L.wait.indexOf(mineR)+1)+' on the waiting list.'}</div>`; }
  else { const by = S.rsvp.find(r => r.eid===eid && r.plusId===S.uid); if (by){ const inn = L.going.includes(by); you = `<div class="you ${inn?'in':'wait'}">${esc(by.name||'Someone')} signed you up as their +1${inn?'.':', on the waiting list.'}</div>`; } }
  let btn = '';
  if (mineR) btn = `<div class="row"><button data-rs="${esc(eid)}">Change</button><button class="ghost" data-unrs="${esc(mineR.id)}">Cancel my RSVP</button></div>`;
  else if (!host) btn = `<button class="pri" data-rs="${esc(eid)}">${L.used<L.cap&&!L.wait.length?'RSVP':'Join waiting list'}</button>`;
  if (edit) btn += `<a class="btn pri" href="#manage">Manage dinner</a><button data-ev="${esc(h.id)}">Edit dinner</button><button data-add="${esc(eid)}">Add a guest</button>`;
  const d = dOf(e);
  return `<article class="din"><div class="hd">${tile(e)}<div><h3>${esc(h.name||'Unnamed household')}</h3><p>${esc(d.toLocaleDateString(undefined,{weekday:'long'}))}${e.time?' at '+esc(e.time):''}${h.hosts?' · '+esc(h.hosts):''}</p>${h.address?`<p>${esc(h.address)}</p>`:''}</div></div>
  <div class="bd">${e.note?`<p class="note">${esc(e.note)}</p>`:''}
  <div><h4><span>${L.used} of ${L.cap} seats taken</span><span>${L.cap-L.used>0&&!L.wait.length?(L.cap-L.used)+' left':'Full'}</span></h4><div class="seats"><i style="width:${pct}%"></i></div></div>
  ${you}
  <div><h4>Guests</h4>${L.going.length?`<ol>${L.going.map(li).join('')}</ol>`:'<div class="empty">No one yet. Be the first.</div>'}</div>
  ${L.wait.length?`<div><h4>Waiting list</h4><ol>${L.wait.map(li).join('')}</ol></div>`:''}
  <div class="row">${btn}</div></div></article>`;
 }).join('') || '<div class="empty">No dinner has a date yet. Hosts set theirs from the calendar with “Set date &amp; time”.</div>';
}
/* The host's dinner party management page: everyone on the list with their allergies and notes. */
function myDinners(){
 const hid = myHid(); if (!hid) return [];
 return active().filter(h => h.id === hid);
}
function renderHostBanner(){
 const hs = myDinners().filter(h => evOf(h.id));
 $('#hostBanner').innerHTML = hs.length ? `<div class="you host-banner"><span>You’re hosting${hs.length===1?' '+esc(fmtWhen(evOf(hs[0].id))):''}. See who’s coming and their dietary requirements.</span><a class="btn pri" href="#manage">Manage your dinner</a></div>` : '';
}
function renderManage(){
 const box = $('#manage'); const y = yearOf(); const hs = myDinners();
 if (!hs.length){ box.innerHTML = '<div class="empty">Choose your household under “I belong to” on <a href="#profile">My profile</a>. Only members of the hosting household can manage its dinner.</div>'; return; }
 box.innerHTML = hs.map(h => {
  const e = evOf(h.id); const eid = y+'_'+h.id;
  if (!e) return `<div class="din"><div class="bd"><h3>${esc(h.name||'Unnamed household')}</h3><p class="empty" style="margin:0">${monthOf(h.id)!==null ? 'You haven’t announced your dinner in '+y+' yet.' : 'Your household has no month in '+y+' yet. Claim a free month on the calendar, or set your dinner date and its month is claimed for you.'}</p><div class="row"><button class="pri" data-ev="${esc(h.id)}">Set date &amp; time</button></div></div></div>`;
  const L = lists(eid);
  const all = [...L.going, ...L.wait];
  const algText = r => heads(r).filter(p => p.alg).map(p => (heads(r).length > 1 ? p.name + ': ' : '') + p.alg).join('; ');
  const diets = all.filter(r => algText(r) || r.diet);
  const row = (r, i, wait) => { const a = algText(r); return `<tr${wait?' class="wait"':''}>
   <td class="n">${wait?'W'+(i+1):i+1}</td>
   <td><b>${esc(who(r))}</b><div class="meta">${(+r.size||1)} ${(+r.size||1)>1?'people':'person'}${r.byHost?' · added by you':''}</div></td>
   <td>${a?`<span class="alg">${esc(a)}</span>`:'<span class="meta">None given</span>'}</td>
   <td>${r.diet?esc(r.diet):'<span class="meta">–</span>'}</td>
   <td><button class="ghost kick" data-kick="${esc(r.id)}">Remove</button></td></tr>`; };
  const head = '<thead><tr><th>#</th><th>Guest</th><th>Dietary requirements</th><th>Notes</th><th></th></tr></thead>';
  return `<article class="din manage-card"><div class="hd">${tile(e)}<div><h3>${esc(h.name||'Unnamed household')}</h3><p>${esc(fmtWhen(e))} · ${L.used} of ${L.cap} seats taken${L.wait.length?' · '+L.wait.length+' waiting':''}</p></div></div>
  <div class="bd">
   <div class="row"><button data-ev="${esc(h.id)}">Edit dinner</button><button data-add="${esc(eid)}">Add a guest</button></div>
   <div class="diets"><h4>Dietary requirements to keep in mind</h4>${diets.length ? `<ul>${diets.map(r => `<li><b>${esc(who(r))}</b>${L.wait.includes(r)?' <span class="meta">(waiting list)</span>':''}: ${[algText(r) && '<span class="alg">'+esc(algText(r))+'</span>', r.diet && 'Notes: '+esc(r.diet)].filter(Boolean).join(' · ')}</li>`).join('')}</ul>` : '<p class="empty" style="margin:0">No dietary requirements or notes so far.</p>'}</div>
   <div><h4>Guests</h4>${L.going.length ? `<div class="tbl"><table class="guests">${head}<tbody>${L.going.map((r,i) => row(r,i,false)).join('')}</tbody></table></div>` : '<div class="empty">No one has RSVPed yet.</div>'}</div>
   ${L.wait.length ? `<div><h4>Waiting list</h4><div class="tbl"><table class="guests">${head}<tbody>${L.wait.map((r,i) => row(r,i,true)).join('')}</tbody></table></div></div>` : ''}
   <p class="hint" style="margin:0">Dietary requirements come from each guest’s profile, or were typed in for a +1 who isn’t in the app. Check the notes too: for guests you added yourself, that’s where theirs are.</p>
  </div></article>`;
 }).join('');
}
function renderProfile(){
 const n = $('#pfName'), a = $('#pfAllergies');
 if (document.activeElement !== n) n.value = S.myName || '';
 if (document.activeElement !== a) a.value = (S.me && S.me.allergies) || '';
 $('#pfEmail').checked = !S.me || S.me.email_dinners !== false;
 $('#pfEmailReq').checked = !S.me || S.me.email_requests !== false;
 $('#pfEmailAdm').hidden = !S.admin;
 $('#pfEmailAddr').textContent = (S.me && S.me.email) || 'your Google address';
 renderPush();
}
function render(){
 route();
 if (!S.ready) return;
 $('#adminBadge').hidden = !S.admin;
 renderYear(); renderMe(); renderCal(); renderDin(); renderHostBanner(); renderManage(); renderHh(); renderReq(); renderProfile();
}

/* ---------- sign-in and waiting screens ---------- */
const G_ICON = '<svg class="g" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 13 4 4 13 4 24s9 20 20 20 20-9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
function gate(kind){
 S.ready = false; status(''); route();
 const box = $('#gate');
 if (kind === 'config') box.innerHTML = `<h2>Almost there</h2><p>This site is not connected to its database yet. Set <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_PUBLISHABLE_KEY</code> (see SETUP.md) and deploy again.</p>`;
 else if (kind === 'signin') box.innerHTML = `<h2>Welcome</h2><p>Sign in to see who hosts when and to RSVP for dinners.</p><button class="pri" data-signin="1">${G_ICON} Continue with Google</button>`;
 else box.innerHTML = `<h2>Almost in</h2><p>Thanks${S.myName?', '+esc(S.myName.split(' ')[0]):''}. The organiser needs to let you in once. This page opens by itself as soon as that’s done.</p><div class="row" style="justify-content:center"><button data-recheck="1">Check again</button><button class="ghost" data-signout="1">Log out</button></div><p class="hint">Signed in as ${esc(S.me&&S.me.email||'')}</p>`;
}
document.addEventListener('click', async e => {
 if (e.target.closest('[data-signin]')){
  const { error } = await sb.auth.signInWithOAuth({ provider:'google', options:{ redirectTo: location.origin + location.pathname } });
  if (error) status('Could not start Google sign-in: ' + error.message);
 } else if (e.target.closest('[data-signout]')){
  await pushOff().catch(err => console.warn('Could not turn notifications off:', err));
  await sb.auth.signOut({ scope:'local' }); location.hash = ''; location.reload();
 } else if (e.target.closest('[data-recheck]')){
  start(true);
 }
});

/* ---------- data ---------- */
const TABLES = ['profiles','households','assignments','requests','events','rsvps'];
const LOAD = {
 async profiles(){
  const rows = await run(sb.from('profiles').select('id,name,email,household_id,approved,is_admin,allergies,email_dinners,email_requests'));
  S.people = rows; S.members = {}; S.names = {}; S.allergies = {};
  for (const p of rows){ if (p.approved && p.household_id) S.members[p.id] = p.household_id; S.names[p.id] = p.name; S.allergies[p.id] = (p.allergies || '').trim(); }
  const me = rows.find(p => p.id === S.uid);
  if (me){ S.me = me; S.myName = me.name; S.admin = me.approved && me.is_admin; }
 },
 async households(){
  const rows = await run(sb.from('households').select('*'));
  S.hh = rows.map(h => ({id:h.id, name:h.name, hosts:h.hosts, address:h.address, created:ms(h.created_at)}));
 },
 async assignments(){
  const rows = await run(sb.from('assignments').select('year,household_id,month'));
  const o = {}; for (const a of rows) o[a.year+'_'+a.household_id] = {year:a.year, hid:a.household_id, month:a.month}; S.assign = o;
 },
 async requests(){
  const rows = await run(sb.from('requests').select('*'));
  S.req = rows.map(r => ({id:r.id, year:r.year, hid:r.household_id, type:r.type, target:r.type==='swap'?r.target_household_id:r.target_month, fromMonth:r.from_month, toMonth:r.to_month, note:r.note, by:r.created_by, status:r.status, decidedBy:r.decided_by, at:ms(r.created_at)}));
 },
 async events(){
  const rows = await run(sb.from('events').select('*'));
  const o = {}, byId = {};
  for (const e of rows){ const k = e.year+'_'+e.household_id; o[k] = {id:e.id, year:e.year, hid:e.household_id, date:e.date, time:e.time, cap:e.seats, note:e.note, notified:!!e.notified_at}; byId[e.id] = k; }
  S.ev = o; S.evById = byId;
  await LOAD.rsvps();
 },
 async rsvps(){
  const rows = await run(sb.from('rsvps').select('*'));
  S.rsvp = rows.map(r => ({id:r.id, eid:S.evById[r.event_id] || ('?'+r.event_id), uid:r.user_id, name:r.name, size:r.size, diet:(r.diet_notes || '').trim(), at:ms(r.created_at), byHost:!!r.added_by, plusId:r.plus_one_id || null, plusName:(r.plus_one_name || '').trim(), plusAlg:(r.plus_one_allergies || '').trim()}));
 },
};
async function refresh(...tables){
 try {
  for (const t of tables) await LOAD[t]();
  if (!S.ready){ if (S.me && S.me.approved) start(true); return; }
  render();
 }
 catch(e){ console.error(e); status('Could not load the latest data. Reload the page to try again.'); }
}
const pending = new Set(); let pendTimer = null;
function queue(t){ pending.add(t); clearTimeout(pendTimer); pendTimer = setTimeout(() => { const ts = [...pending]; pending.clear(); refresh(...ts); }, 150); }
let channel = null;
function subscribe(){
 if (channel) return;
 channel = sb.channel('changes');
 for (const t of TABLES) channel.on('postgres_changes', {event:'*', schema:'public', table:t}, () => queue(t));
 channel.subscribe();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.ready) refresh(...TABLES); });

let starting = false;
async function start(force){
 if (starting && !force) return; starting = true;
 try {
  const { data:{ session } } = await sb.auth.getSession();
  if (!session){ starting = false; return gate('signin'); }
  if (location.search.includes('code=')) history.replaceState(null, '', location.pathname + location.hash);
  S.uid = session.user.id;
  await LOAD.profiles();
  subscribe();
  if (!S.me || !S.me.approved){ starting = false; return gate('waiting'); }
  status('Loading…');
  await Promise.all([LOAD.households(), LOAD.assignments(), LOAD.requests(), LOAD.events()]);
  S.ready = true; status(''); render(); pushSync();
 } catch(e){
  console.error(e); status('Could not reach the database. Reload the page to try again.');
 }
 starting = false;
}

/* ---------- events ---------- */
$('#year').addEventListener('change', e => { S.year = +e.target.value; S.editing = false; render(); });
$('#me').addEventListener('change', async e => {
 if (!S.uid) return; const v = e.target.value || null;
 if (await guard(run(sb.from('profiles').update({household_id:v}).eq('id', S.uid)), 'Could not save which household you are.')) refresh('profiles');
});
async function saveProfile(field, el, max){
 const val = el.value.trim().slice(0, max);
 const cur = field === 'name' ? (S.myName || '') : ((S.me && S.me.allergies) || '');
 if (!S.uid || val === cur) return;
 if (field === 'name' && !val){ el.value = cur; return; }
 $('#pfSaved').textContent = '';
 if (await guard(run(sb.from('profiles').update({[field]:val}).eq('id', S.uid)), 'Could not save your profile.')){
  $('#pfSaved').textContent = 'Saved.'; refresh('profiles');
 }
}
$('#pfName').addEventListener('change', e => saveProfile('name', e.target, 200));
$('#pfAllergies').addEventListener('change', e => saveProfile('allergies', e.target, 300));
async function saveEmailSetting(field, el, onMsg, offMsg){
 if (!S.uid) return; const on = el.checked;
 $('#pfSaved').textContent = '';
 if (await guard(run(sb.from('profiles').update({[field]:on}).eq('id', S.uid)), 'Could not save your email setting.')){
  $('#pfSaved').textContent = on ? onMsg : offMsg; refresh('profiles');
 } else el.checked = !on;
}
$('#pfEmail').addEventListener('change', e => saveEmailSetting('email_dinners', e.target, 'Saved. You’ll get an email when a dinner is announced.', 'Saved. No more emails about new dinners.'));
$('#pfEmailReq').addEventListener('change', e => saveEmailSetting('email_requests', e.target, 'Saved. You’ll get an email when a request needs your answer.', 'Saved. No more emails about requests.'));

/* ---------- notifications (web push), per device ----------
   Turned on with a tap on My profile, because phones only allow the question after a tap.
   public/sw.js shows them; the dinner-emails function sends them (SETUP.md, step 9).
   localStorage "push" remembers who turned them on here. */
const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const INSTALLED = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const PUSH_OK = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const pushMark = {
 get(){ try { return localStorage.getItem('push'); } catch { return null; } },
 set(v){ try { v ? localStorage.setItem('push', v) : localStorage.removeItem('push'); } catch {} },
};
const pushKey = () => Uint8Array.from(atob(VAPID_KEY.replace(/-/g,'+').replace(/_/g,'/')), c => c.charCodeAt(0));
async function pushSub(){
 if (!PUSH_OK) return null;
 const reg = await navigator.serviceWorker.getRegistration('/');
 return reg ? reg.pushManager.getSubscription() : null;
}
const pushIsOn = () => PUSH_OK && Notification.permission === 'granted' && !!S.uid && pushMark.get() === S.uid;
function renderPush(msg){
 const box = $('#push'); box.hidden = !VAPID_KEY; if (!VAPID_KEY) return;
 const on = pushIsOn(), blocked = PUSH_OK && Notification.permission === 'denied';
 $('#pushText').textContent =
    !PUSH_OK && IOS && !INSTALLED ? 'On an iPhone or iPad, notifications only work in the home screen app. In Safari, tap Share and then “Add to Home Screen”. Open Chef Cocks from your home screen and come back to this page.'
  : !PUSH_OK && IOS ? 'Notifications need iOS 16.4 or later. Update your iPhone or iPad to use them.'
  : !PUSH_OK ? 'This browser can’t show notifications.'
  : blocked ? (IOS ? 'Notifications are blocked. Allow them in the Settings app under Notifications, Chef Cocks, and then open this page again.' : 'Notifications are blocked. Allow them for this site in your browser’s or phone’s settings, and then open this page again.')
  : on ? 'On for this device. You get one when a household announces its dinner and when a request needs your answer. If that’s enough for you, switch the emails off above.'
  : 'Get a message on this device when a household announces its dinner and when a request needs your answer. You turn this on once on each phone or computer.';
 $('#pushOn').hidden = !PUSH_OK || blocked || on;
 $('#pushTest').hidden = $('#pushOff').hidden = !on;
 if (msg !== undefined) $('#pushMsg').textContent = msg;
}
/* Subscribe this device and store its address. Needs the permission to be granted already. */
async function pushSubscribe(){
 const reg = await navigator.serviceWorker.register('/sw.js');
 await navigator.serviceWorker.ready;
 let sub = await reg.pushManager.getSubscription();
 const key = pushKey(), had = sub && sub.options && sub.options.applicationServerKey;
 // Made with an older key pair, which can't be used any more.
 if (had && String(new Uint8Array(had)) !== String(key)){ await sub.unsubscribe(); sub = null; }
 if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey:key });
 const { endpoint, keys } = sub.toJSON();
 await run(sb.rpc('save_push_subscription', { endpoint, p256dh:keys.p256dh, auth:keys.auth }));
 pushMark.set(S.uid);
}
async function pushOff(){
 pushMark.set(null);
 const sub = await pushSub(); if (!sub) return;
 // Unsubscribing makes the address useless, so this works even if the database can't be reached.
 await sub.unsubscribe();
 await run(sb.rpc('remove_push_subscription', { endpoint:sub.endpoint }));
}
/* On opening the site: phones sometimes change the address, so store it again.
   If someone else turned notifications on here, stop theirs. */
async function pushSync(){
 if (!VAPID_KEY || !PUSH_OK) return;
 try {
  if (pushIsOn()) await pushSubscribe();
  else if (await pushSub()) await pushOff();
 } catch(e){ console.warn('Notifications:', e); }
 renderPush();
}
$('#pushOn').addEventListener('click', async e => {
 const b = e.currentTarget; b.disabled = true; renderPush('');
 try {
  const p = await Notification.requestPermission();
  if (p === 'granted'){ await pushSubscribe(); renderPush('Notifications are on. Send a test to check that they arrive.'); }
  else renderPush(p === 'denied' ? '' : 'Notifications stay off until you choose “Allow”.');
 } catch(err){ console.error(err); renderPush('Could not turn on notifications: ' + (err && err.message || err)); }
 b.disabled = false;
});
$('#pushOff').addEventListener('click', async e => {
 const b = e.currentTarget; b.disabled = true;
 try { await pushOff(); } catch(err){ console.warn('Notifications:', err); }
 b.disabled = false; renderPush('Notifications are off on this device.');
});
$('#pushTest').addEventListener('click', async e => {
 const b = e.currentTarget; b.disabled = true; renderPush('Sending…');
 try {
  const sub = await pushSub(); if (!sub) throw new Error('turn them off and on again');
  const { data, error } = await sb.functions.invoke('dinner-emails', { body:{ test_push:sub.endpoint } });
  if (error){ let why = ''; try { why = (await error.context.json()).error; } catch {} throw new Error(why || error.message); }
  renderPush(data && data.ok ? 'Test sent. It should arrive within a minute.' : 'The test was not sent.');
 } catch(err){ console.error(err); renderPush('The test was not sent: ' + (err && err.message || err)); }
 b.disabled = false;
});
/* A tapped notification while the site is already open: go to its page. */
if ('serviceWorker' in navigator) navigator.serviceWorker.addEventListener('message', e => {
 if (e.data && VIEWS.includes(String(e.data.open).slice(1))) location.hash = e.data.open;
});

$('#editToggle').addEventListener('click', () => { S.editing = !S.editing; renderCal(); });
function setMonth(hid, m){
 const y = yearOf();
 return m === null
  ? run(sb.from('assignments').delete().eq('year', y).eq('household_id', hid))
  : run(sb.from('assignments').upsert({year:y, household_id:hid, month:m, updated_at:new Date().toISOString()}, {onConflict:'year,household_id'}));
}
$('#assignRows').addEventListener('change', async e => {
 const hid = e.target.dataset.assign; if (!hid) return;
 const v = e.target.value; if (await guard(setMonth(hid, v==='' ? null : +v))) refresh('assignments');
});
$('#spread').addEventListener('click', async () => {
 const hs = active(); const count = Array(12).fill(0);
 for (const h of hs){ const m = monthOf(h.id); if (m !== null) count[m]++; }
 const un = hs.filter(h => monthOf(h.id) === null);
 $('#spread').disabled = true;
 for (const h of un){ const min = Math.min(...count); const m = count.indexOf(min); count[m]++; if (!await guard(setMonth(h.id, m))) break; }
 refresh('assignments');
});
$('#addHh').addEventListener('click', async () => {
 const row = await guard(run(sb.from('households').insert({name:'', hosts:'', address:''}).select('id').single()));
 if (row && row.id){
  await refresh('households');
  const card = document.querySelector(`.hcard[data-id="${row.id}"]`);
  if (card){
   card.scrollIntoView({behavior:'smooth', block:'center'});
   const i = card.querySelector('input'); i && i.focus({preventScroll:true});
  }
 }
});
const hhBox = $('#hhList');
hhBox.addEventListener('change', async e => {
 const f = e.target.dataset.f; const card = e.target.closest('.hcard'); if (!f || !card) return;
 const val = e.target.value.trim().slice(0,200);
 const h = S.hh.find(x => x.id === card.dataset.id); if (h && h[f] === val) return;
 if (await guard(run(sb.from('households').update({[f]:val}).eq('id', card.dataset.id)))) refresh('households');
});
hhBox.addEventListener('toggle', e => { const c = e.target.closest && e.target.closest('.hcard'); if (c && e.target.tagName === 'DETAILS'){ e.target.open ? S.openHh.add(c.dataset.id) : S.openHh.delete(c.dataset.id); } }, true);
hhBox.addEventListener('focusout', () => setTimeout(() => { if (hhBox.dataset.stale && !hhBox.contains(document.activeElement)) renderHh(); }, 0));
hhBox.addEventListener('click', async e => {
 const b = e.target.closest('[data-del]'); if (!b) return;
 const hid = b.dataset.del;
 if (!await ask('Remove '+hName(hid)+'?', 'This deletes the household, its months, planned dinners and their RSVPs.', 'Remove household')) return;
 if (await guard(run(sb.from('households').delete().eq('id', hid)))) refresh(...TABLES);
});
$('#people').addEventListener('click', async e => {
 const a = e.target.closest('[data-allow]'), d = e.target.closest('[data-deny]');
 if (!a && !d) return;
 const id = (a||d).dataset.allow || (a||d).dataset.deny;
 if (d && !await ask('Remove access for '+(S.names[id]||'this person')+'?', 'They can no longer see or change anything. You can let them in again later.', 'Remove access')) return;
 (a||d).disabled = true;
 if (await guard(run(sb.rpc('set_approved', {target:id, allow:!!a})))) refresh('profiles');
});

/* confirm dialog */
const askDlg = $('#askDlg'); let askRes = null;
function ask(t, p, yes){
 $('#askT').textContent = t; $('#askP').textContent = p; $('#askYes').textContent = yes;
 return new Promise(r => { askRes = r; try { askDlg.showModal(); } catch { askDlg.setAttribute('open',''); } });
}
const askDone = v => { if (askRes){ const r = askRes; askRes = null; r(v); } askDlg.close(); };
$('#askForm').addEventListener('submit', e => { e.preventDefault(); askDone(true); });
$('#askNo').addEventListener('click', () => askDone(false));
askDlg.addEventListener('close', () => { if (askRes){ const r = askRes; askRes = null; r(false); } });

/* claim, move, give up, and the request dialog */
$('#v-calendar').addEventListener('click', async e => {
 const c = e.target.closest('[data-claim]'), r = e.target.closest('[data-release]'), a = e.target.closest('[data-ask]');
 const me = myActive(); if (!me || !(c || r || a)) return;
 const y = yearOf(); const cur = monthOf(me);
 if (c){
  const m = +c.dataset.claim;
  if (cur !== null && !await ask('Move to '+MONTHS[m]+'?', hName(me)+' hosts in '+MONTHS[cur]+' now. That month becomes free for others to claim.', 'Move to '+MONTHS[m])) return;
  c.disabled = true;
  if (await guard(run(sb.rpc('claim_month', {y, m})))) status(''); else c.disabled = false;
  refresh('assignments', 'requests');
 } else if (r){
  if (!await ask('Give up '+MONTHS[cur]+'?', 'Your household no longer hosts in '+MONTHS[cur]+' '+y+'. Others can claim it, and you can claim a free month later.', 'Give up month')) return;
  r.disabled = true;
  if (!await guard(run(sb.rpc('release_month', {y})))) r.disabled = false;
  refresh('assignments', 'requests');
 } else openReq(+a.dataset.ask);
});
const dlg = $('#dlg'); let reqMonth = null;
function kindUI(){ const k = document.querySelector('input[name=kind]:checked').value; $('#swapL').hidden = k!=='swap'; $('#moveHint').hidden = k!=='move'; }
for (const r of document.querySelectorAll('input[name=kind]')) r.addEventListener('change', kindUI);
function openReq(m){
 const me = myActive(); if (!me) return;
 reqMonth = m; const cur = monthOf(me);
 const here = inMonth(m).filter(h => h.id !== me);
 $('#reqT').textContent = 'Ask for '+MONTHS[m];
 $('#reqFor').textContent = MONTHS[m]+' is taken by '+here.map(h => h.name||'Unnamed household').join(' and ')+'. '+(cur!==null ? hName(me)+' hosts in '+MONTHS[cur]+' now.' : hName(me)+' has no month yet.');
 $('#moveHint').textContent = 'You host in '+MONTHS[m]+' too, alongside them'+(cur!==null ? ', and '+MONTHS[cur]+' becomes free' : '')+'. The admin decides.';
 const canSwap = cur !== null && here.length > 0;
 $('#swapOpt').hidden = !canSwap;
 $('#swapWith').innerHTML = here.map(h => `<option value="${esc(h.id)}">${esc(h.name||'Unnamed')} (you get ${MONTHS[m]}, they get ${MONTHS[cur]})</option>`).join('');
 document.querySelector('input[name=kind][value=move]').checked = true;
 $('#reqNote').value = ''; kindUI();
 try { dlg.showModal(); } catch { dlg.setAttribute('open',''); }
}
$('#dlgCancel').addEventListener('click', () => dlg.close());
$('#reqForm').addEventListener('submit', async e => {
 e.preventDefault(); const me = myActive(); if (!me || reqMonth === null) return;
 const k = document.querySelector('input[name=kind]:checked').value;
 const target = k==='swap' ? $('#swapWith').value : reqMonth;
 if (k==='swap' && !target) return;
 const data = {year:yearOf(), household_id:me, type:k, target_household_id:k==='swap'?target:null, target_month:k==='move'?target:null, from_month:monthOf(me), to_month:k==='swap'?monthOf(target):target, note:$('#reqNote').value.trim().slice(0,300)};
 const saved = await guard(run(sb.from('requests').insert(data).select('id').single()));
 if (saved){ dlg.close(); location.hash = 'requests'; refresh('requests'); if (saved.id) emailFor({ request_id:saved.id }, n => `Request sent. ${n} ${n === 1 ? 'person was' : 'people were'} told about it.`); }
});

/* dinner date dialog */
const evDlg = $('#evDlg'); let evHid = null;
const pad = n => String(n).padStart(2,'0');
function openEv(hid){
 evHid = hid; const y = yearOf(); const m = monthOf(hid); const e = evOf(hid);
 $('#evFor').textContent = hName(hid)+(m!==null ? ' hosts in '+MONTHS[m]+' '+y+'.' : ' has no month yet. Pick a date in a free month and that month is claimed for you.');
 const d = $('#evDate');
 if (m !== null){ d.min = `${y}-${pad(m+1)}-01`; d.max = `${y}-${pad(m+1)}-${pad(new Date(y,m+1,0).getDate())}`; } else { d.min = `${y}-01-01`; d.max = `${y}-12-31`; }
 d.value = e ? e.date : ''; $('#evTime').value = e && e.time || '19:00'; $('#evCap').value = e ? e.cap : 8; $('#evNote').value = e && e.note || '';
 $('#evDel').hidden = !e;
 try { evDlg.showModal(); } catch { evDlg.setAttribute('open',''); }
}
document.addEventListener('click', e => {
 const b = e.target.closest('[data-ev]'); if (b){ openEv(b.dataset.ev); return; }
 const g = e.target.closest('[data-go]'); if (g){ location.hash = 'dinners'; }
});
$('#evCancel').addEventListener('click', () => evDlg.close());
$('#evForm').addEventListener('submit', async e => {
 e.preventDefault(); if (!evHid) return;
 const y = yearOf(); const cap = Math.max(1, Math.min(60, parseInt($('#evCap').value,10) || 1));
 const data = {date:$('#evDate').value, time:$('#evTime').value.slice(0,5), seats:cap, note:$('#evNote').value.trim().slice(0,400)};
 if (!data.date) return;
 const prev = evOf(evHid);
 if (monthOf(evHid) === null){
  const m = +data.date.slice(5,7) - 1;
  if (+data.date.slice(0,4) !== y){ status('Pick a date in '+y+'.'); return; }
  if (!await guard(run(sb.rpc('claim_month', {y, m})))) return;
  await refresh('assignments');
 }
 const q = prev ? sb.from('events').update(data).eq('id', prev.id) : sb.from('events').insert({...data, year:y, household_id:evHid}).select('id').single();
 const saved = await guard(run(q));
 if (saved){ evDlg.close(); location.hash = 'dinners'; refresh('events'); const eid = prev ? prev.id : saved.id; if (eid && !(prev && prev.notified)) emailGroup(eid); }
});
/* A new dinner or request: ask the dinner-emails function to email the people concerned and
   send them a notification (see SETUP.md, steps 8 and 9).
   It does so once per dinner; if that failed, saving the dinner again retries.
   If that isn't set up yet the call fails quietly and nothing else changes. */
async function emailFor(body, msg){
 try {
  const { data, error } = await sb.functions.invoke('dinner-emails', { body });
  if (error) throw error;
  const n = data && (data.reached ?? data.sent); // people reached by email, notification or both
  if (n) status(msg(n));
 } catch(e){ console.warn('Email not sent:', e); }
}
const emailGroup = eventId => emailFor({ event_id:eventId }, n => `Dinner announced. ${n} ${n === 1 ? 'person was' : 'people were'} told about it.`);
$('#evDel').addEventListener('click', async () => {
 if (!await ask('Cancel this dinner?', 'The date is removed and everyone’s RSVP is deleted. You can announce a new date afterwards.', 'Cancel dinner')) return;
 const e = evOf(evHid); if (!e) return;
 if (await guard(run(sb.from('events').delete().eq('id', e.id)))){ evDlg.close(); refresh('events'); }
});

/* RSVP */
const rsDlg = $('#rsDlg'); let rsEid = null, rsAdd = false;
async function rsvpClick(e){
 const a = e.target.closest('[data-add]');
 if (a){
  rsEid = a.dataset.add; rsAdd = true; const ev = S.ev[rsEid];
  rsDlg.querySelector('h2').textContent = 'Add a guest';
  $('#rsFor').textContent = 'Adds someone to the end of the list for '+fmtWhen(ev)+'. Use it for guests who aren’t in the app.';
  $('#rsNameLbl').textContent = 'Guest’s name'; $('#rsName').placeholder = 'e.g. Anna'; $('#rsOne').textContent = '1 person'; $('#rsTwo').textContent = '2 people';
  $('#rsName').value = ''; setSize(1); fillPlus(null); $('#rsDiet').value = ''; $('#rsDietHint').hidden = true;
  $('#rsDietLbl').textContent = 'Guest’s dietary requirements or notes (optional)'; $('#rsDiet').placeholder = 'e.g. vegetarian, prefers mild food';
  try { rsDlg.showModal(); } catch { rsDlg.setAttribute('open',''); }
  return;
 }
 const k = e.target.closest('[data-kick]');
 if (k){
  const r = S.rsvp.find(x => x.id === k.dataset.kick);
  if (!await ask('Remove '+(r?who(r):'this guest')+'?', 'They are taken off the list. The next person on the waiting list moves up.', 'Remove')) return;
  k.disabled = true; if (await guard(run(sb.from('rsvps').delete().eq('id', k.dataset.kick)))) refresh('rsvps'); return;
 }
 const b = e.target.closest('[data-rs]');
 if (b){
  rsEid = b.dataset.rs; rsAdd = false; rsDlg.querySelector('h2').textContent = 'RSVP'; const ev = S.ev[rsEid]; const mine = S.rsvp.find(r => r.eid===rsEid && r.uid===S.uid);
  let saved = ''; try { saved = localStorage.getItem('rsName') || ''; } catch {}
  $('#rsNameLbl').textContent = 'Your name as the host will see it'; $('#rsOne').textContent = 'Just me'; $('#rsTwo').textContent = 'Me + 1';
  $('#rsName').value = mine ? mine.name : (S.myName || saved); setSize(mine && (+mine.size||1) > 1 ? 2 : 1); fillPlus(mine);
  $('#rsDiet').value = mine ? mine.diet : ''; $('#rsDietHint').hidden = false;
  $('#rsDietLbl').textContent = 'Extra notes for the host (optional)'; $('#rsDiet').placeholder = 'e.g. prefers mild food';
  const by = !mine && S.rsvp.find(r => r.eid===rsEid && r.plusId===S.uid);
  $('#rsFor').textContent = hName(ev.hid)+', '+fmtWhen(ev)+'.' + (by ? ' '+(by.name||'Someone')+' already signed you up as their +1, so you don’t need your own RSVP.' : '');
  try { rsDlg.showModal(); } catch { rsDlg.setAttribute('open',''); }
  return;
 }
 const u = e.target.closest('[data-unrs]');
 if (u){
  if (!await ask('Cancel your RSVP?', 'Your seat goes to the next person on the waiting list.', 'Cancel RSVP')) return;
  u.disabled = true; if (await guard(run(sb.from('rsvps').delete().eq('id', u.dataset.unrs)))) refresh('rsvps'); return;
 }
}
$('#dinList').addEventListener('click', rsvpClick);
$('#manage').addEventListener('click', rsvpClick);
$('#rsCancel').addEventListener('click', () => rsDlg.close());
/* Seats: 1 or 2. With 2, say who the second person is: an app member (their profile
   allergies reach the host) or someone else, by name with their allergies. */
const OTHER = '-';
const sizeVal = () => +(rsDlg.querySelector('input[name=rsSize]:checked') || {}).value || 1;
function setSize(n){ for (const i of rsDlg.querySelectorAll('input[name=rsSize]')) i.checked = +i.value === n; plusShow(); }
function fillPlus(r){
 const sel = $('#rsWho');
 if (rsAdd){ sel.innerHTML = ''; }
 else {
  const taken = coming(rsEid, r && r.id);
  const ppl = S.people.filter(p => p.approved && p.id !== S.uid && !taken.has(p.id)).sort((a,b) => (a.name||'').localeCompare(b.name||''));
  sel.innerHTML = '<option value="" disabled>Choose…</option>' + ppl.map(p => `<option value="${esc(p.id)}">${esc(p.name||'(no name)')}${p.household_id?' · '+esc(hName(p.household_id)):''}</option>`).join('') + `<option value="${OTHER}">Someone not in the app</option>`;
 }
 sel.value = r && r.plusId ? r.plusId : (r && r.plusName ? OTHER : '');
 if (r && r.plusId && sel.value !== r.plusId) sel.value = '';
 if (!sel.value && !rsAdd) sel.selectedIndex = 0;
 $('#rsPlusName').value = r ? (r.plusId ? '' : r.plusName) : ''; $('#rsPlusAlg').value = r ? (r.plusId ? '' : r.plusAlg) : '';
 plusShow();
}
function plusShow(){
 const two = sizeVal() === 2, other = rsAdd || $('#rsWho').value === OTHER;
 $('#rsPlus').hidden = !two; $('#rsWhoLbl').hidden = rsAdd;
 $('#rsPlusNameLbl').hidden = $('#rsPlusAlgLbl').hidden = !other;
 $('#rsPlusName').required = two && other; $('#rsWho').required = two && !rsAdd;
 $('#rsPlusHint').textContent = !two ? '' : other ? 'Their dietary requirements go to the host, together with yours.' : $('#rsWho').value ? 'The dietary requirements in their profile go to the host automatically.' : 'Pick someone from the app, or “Someone not in the app”. People already coming to this dinner aren’t listed.';
}
rsDlg.addEventListener('change', e => { if (e.target.name === 'rsSize' || e.target.id === 'rsWho') plusShow(); });
$('#rsForm').addEventListener('submit', async e => {
 e.preventDefault(); if (!S.uid || !rsEid) return;
 const ev = S.ev[rsEid]; if (!ev) return;
 const name = $('#rsName').value.trim().slice(0,80); if (!name) return;
 const size = sizeVal() === 2 ? 2 : 1;
 const diet_notes = $('#rsDiet').value.trim().slice(0,300);
 const pick = size === 2 && !rsAdd ? $('#rsWho').value : OTHER;
 const plus = {plus_one_id:null, plus_one_name:'', plus_one_allergies:''};
 if (size === 2){
  if (!pick) return;
  if (pick !== OTHER){ plus.plus_one_id = pick; plus.plus_one_name = (S.names[pick] || '').slice(0,80); }
  else { plus.plus_one_name = $('#rsPlusName').value.trim().slice(0,80); plus.plus_one_allergies = $('#rsPlusAlg').value.trim().slice(0,300); if (!plus.plus_one_name) return; }
 }
 if (rsAdd){
  if (!canHost(ev.hid)) return;
  if (await guard(run(sb.from('rsvps').insert({event_id:ev.id, user_id:null, added_by:S.uid, name, size, diet_notes, ...plus})))){ rsDlg.close(); refresh('rsvps'); }
  return;
 }
 try { localStorage.setItem('rsName', name); } catch {}
 const mine = S.rsvp.find(r => r.eid===rsEid && r.uid===S.uid);
 const q = mine ? sb.from('rsvps').update({name, size, diet_notes, ...plus}).eq('id', mine.id) : sb.from('rsvps').insert({event_id:ev.id, user_id:S.uid, name, size, diet_notes, ...plus});
 if (await guard(run(q))){ rsDlg.close(); refresh('rsvps'); }
});

/* requests: accept / decline / withdraw */
$('#v-requests').addEventListener('click', async e => {
 const b = e.target.closest('button'); if (!b) return;
 const id = b.dataset.acc || b.dataset.dec || b.dataset.wd; if (!id) return;
 b.disabled = true;
 let ok;
 if (b.dataset.acc) ok = await guard(run(sb.rpc('accept_request', {request_id:id})));
 else ok = await guard(run(sb.from('requests').update({status:b.dataset.dec?'declined':'withdrawn', decided_at:new Date().toISOString()}).eq('id', id)));
 if (!ok) b.disabled = false;
 refresh('requests', 'assignments');
});

/* ---------- unsubscribe link from an email: #unsubscribe=<code> (dinners) or #unsubscribe-requests=<code> ---------- */
const unsubMatch = location.hash.match(/^#unsubscribe(-requests)?=([0-9a-f-]{36})$/i);
const unsubToken = unsubMatch && unsubMatch[2], unsubKind = unsubMatch && unsubMatch[1] ? 'requests' : 'dinners';
function unsubscribePage(){
 status(''); route(); $('#v-gate').hidden = false; document.body.classList.add('gated');
 const box = $('#gate');
 const what = unsubKind === 'requests' ? 'when a request needs your answer' : 'when a household announces its dinner';
 box.innerHTML = `<h2>Stop ${unsubKind === 'requests' ? 'request' : 'dinner'} emails?</h2><p>You won’t get an email any more ${what}. You can switch them back on any time under My profile.</p><div class="row" style="justify-content:center"><button class="pri" data-unsub="1">Stop emails</button><button class="ghost" data-open="1">Keep them</button></div>`;
 box.addEventListener('click', async e => {
  if (e.target.closest('[data-open]')){ location.hash = ''; location.reload(); return; }
  const b = e.target.closest('[data-unsub]'); if (!b) return;
  b.disabled = true;
  const { data, error } = await sb.functions.invoke('dinner-emails', { body:{ unsubscribe:unsubToken, kind:unsubKind } });
  if (error || !data || !data.ok){ b.disabled = false; status('That didn’t work. You can also switch the emails off under My profile.'); return; }
  box.innerHTML = `<h2>Done</h2><p>You won’t get these emails any more. To switch them back on, go to My profile.</p><div class="row" style="justify-content:center"><button class="pri" data-open="1">Open Chef cocks</button></div>`;
 });
}

/* ---------- boot ---------- */
S.year = YEARS.includes(DEFAULT_YEAR) ? DEFAULT_YEAR : YEARS[YEARS.length-1];
if (!sb) gate('config');
else if (unsubToken) unsubscribePage();
else {
 status('Loading…');
 sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_IN' && !S.ready) setTimeout(() => start(), 0); if (ev === 'SIGNED_OUT') gate('signin'); });
 start();
 // A person waiting to be let in: notice when the admin approves them.
 setInterval(() => { if (!S.ready && S.me && !S.me.approved) start(); }, 20000);
}
