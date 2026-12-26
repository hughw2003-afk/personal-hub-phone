/* ============ sync core (shared by the PC app and the iPhone app) ============ */
// Two copies merge item by item. Each item carries _m (when it last changed). The newer change wins;
// deleted items are remembered in `deleted` so they don't come back.
const COLL = [['tasks'],['workstreams'],['links'],['events'],['radar','cards'],['radar','rules']];
const getColl = (d, p) => p.length === 1 ? (d[p[0]]||[]) : ((d[p[0]]||{})[p[1]]||[]);
function setColl(d, p, v){ if (p.length === 1) d[p[0]] = v; else { d[p[0]] = d[p[0]] || {}; d[p[0]][p[1]] = v; } }
function allIds(d){ const s = new Set(); COLL.forEach(p => getColl(d, p).forEach(x => x && x.id && s.add(x.id))); return s; }
const itemKey = x => { const c = Object.assign({}, x); delete c._m; return JSON.stringify(c); };
let PREV_IDS = null, PREV_ITEMS = null;
// Call on every save: records deletions and stamps changed items.
function trackChanges(d){
  const now = Date.now(); d.deleted = d.deleted || {};
  const cur = allIds(d), items = new Map();
  COLL.forEach(p => getColl(d, p).forEach(x => { if (!x || !x.id) return; const k = itemKey(x); items.set(x.id, k);
    if (PREV_ITEMS && PREV_ITEMS.get(x.id) !== k) x._m = now; }));
  if (PREV_IDS) PREV_IDS.forEach(id => { if (!cur.has(id)) d.deleted[id] = now; });
  cur.forEach(id => { if (d.deleted[id]) delete d.deleted[id]; });
  Object.keys(d.deleted).forEach(id => { if (now - d.deleted[id] > 120*864e5) delete d.deleted[id]; });
  PREV_IDS = cur; PREV_ITEMS = items;
}
// Remember the current state without stamping anything (after loading or merging).
function rememberState(d){ PREV_IDS = allIds(d); PREV_ITEMS = new Map(); COLL.forEach(p => getColl(d, p).forEach(x => x && x.id && PREV_ITEMS.set(x.id, itemKey(x)))); }
const canon = d => { const c = Object.assign({}, d); delete c.savedAt; return JSON.stringify(c); };
function mergeData(a, b){
  if (!a) return b; if (!b) return a;
  const newer = (b.savedAt||0) > (a.savedAt||0) ? b : a, older = newer === a ? b : a;
  const m = JSON.parse(JSON.stringify(newer));
  const del = Object.assign({}, older.deleted||{});
  Object.entries(newer.deleted||{}).forEach(([k,v]) => { del[k] = Math.max(del[k]||0, v); });
  COLL.forEach(p => {
    const nl = getColl(newer, p), ol = getColl(older, p);
    const om = new Map(ol.filter(x => x && x.id).map(x => [x.id, x]));
    const have = new Set();
    let out = nl.filter(x => x).map(x => { have.add(x.id); const o = om.get(x.id); const win = o && (o._m||0) > (x._m||0) ? o : x;
      return o && p[0] === 'workstreams' ? keepAsks(win, win === o ? x : o) : win; });
    out = out.concat(ol.filter(x => x && !have.has(x.id)));
    // A deleted item stays deleted, unless it was changed after it was deleted.
    out = out.filter(x => !del[x.id] || (x._m||0) > del[x.id]);
    out.forEach(x => { if (del[x.id]) delete del[x.id]; });
    setColl(m, p, JSON.parse(JSON.stringify(out)));
  });
  m.deleted = del;
  if (newer.radar || older.radar){
    const seen = new Set(), fb = [];
    getColl(newer, ['radar','feedback']).concat(getColl(older, ['radar','feedback'])).forEach(f => { const k = f.at+'|'+f.card+'|'+f.act; if (!seen.has(k)){ seen.add(k); fb.push(f); } });
    fb.sort((x,y) => x.at - y.at);
    setColl(m, ['radar','feedback'], JSON.parse(JSON.stringify(fb.slice(-1000))));
  }
  // Calendar and coursework come from online refreshes: keep whichever copy refreshed last.
  ['calendar','coursework'].forEach(k => { const x = a[k], y = b[k]; if (x || y){ const pick = !x ? y : !y ? x : ((y.syncedAt||0) > (x.syncedAt||0) ? y : x); m[k] = JSON.parse(JSON.stringify(pick)); } });
  m.savedAt = Math.max(a.savedAt||0, b.savedAt||0);
  return m;
}

/* ---- Ask Claude: a next step can be sent to Claude as a prompt ----
   On a step: ask = 'queued' | 'working' | 'done' | 'needs' | 'failed' | '' (cancelled); askAt = when it changed in the app;
   reply = Claude's answer and replyAt = when, both written into the sync file by the scheduled Claude run. */
const ASK_PREFIX = /^\s*(?:@claude\b|ask claude\b|claude\s*[:,])\s*[:,-]?\s*/i;
// "@claude find three examples" -> "find three examples"; anything else -> null.
function askFromText(t){ const m = String(t||'').match(ASK_PREFIX); const rest = m ? String(t).slice(m[0].length).trim() : ''; return rest || null; }
function askQueue(s){ s.ask = 'queued'; s.askAt = Date.now(); delete s.reply; delete s.replyAt; delete s.askWhere; }
function askCancel(s){ s.ask = ''; s.askAt = Date.now(); }
const ASK_LABEL = {queued:'Waiting for Claude', working:'Claude is on it', done:'Claude replied', needs:'Claude needs you', failed:'Claude couldn’t do it'};
// Where and when Claude last worked on a step, e.g. "Ran online, 22:03" (askWhere is written by tools/claude_asks.py).
function askRan(s){
  if (!s.replyAt) return '';
  const w = s.askWhere ? (s.askWhere === 'online' ? ' online' : ' on '+s.askWhere) : '';
  const verb = s.ask === 'working' ? 'Started' : w ? 'Ran' : 'Replied';
  const d = ymd(new Date(s.replyAt));
  return verb + w + ', ' + (d === today() ? '' : dayLabel(d) + ' ') + timeOf(s.replyAt);
}
const askStamp = s => Math.max(s.askAt||0, s.replyAt||0);
// Two copies of one workstream: keep the newest Claude status on each step, whichever copy won.
function keepAsks(win, lose){
  const ls = new Map(((lose||{}).steps||[]).map(s => [s.id, s]));
  if (!(win.steps||[]).some(s => { const o = ls.get(s.id); return o && askStamp(o) > askStamp(s); })) return win;
  win = JSON.parse(JSON.stringify(win));
  win.steps.forEach(s => { const o = ls.get(s.id); if (o && askStamp(o) > askStamp(s)) ['ask','askAt','reply','replyAt','askLink','askWhere'].forEach(k => { if (o[k] === undefined) delete s[k]; else s[k] = o[k]; }); });
  return win;
}

/* ---- GitHub sync: one private file both apps read and write when online ---- */
const GH = {
  get token(){ try { return localStorage.getItem('hub-gh-token') || ''; } catch(_){ return ''; } },
  get repo(){ try { return localStorage.getItem('hub-gh-repo') || 'hughw2003-afk/personal-hub-sync'; } catch(_){ return 'hughw2003-afk/personal-hub-sync'; } },
  path: 'hub-data.json', busy: false, last: 0, error: ''
};
const b64e = s => { const u = new TextEncoder().encode(s); let b = ''; for (let i = 0; i < u.length; i += 0x8000) b += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(b); };
const b64d = s => new TextDecoder().decode(Uint8Array.from(atob(String(s).replace(/\s/g,'')), c => c.charCodeAt(0)));
async function ghCall(method, body){
  const r = await fetch('https://api.github.com/repos/'+GH.repo+'/contents/'+GH.path+(method === 'GET' ? '?t='+Date.now() : ''), {
    method, cache: 'no-store',
    headers: Object.assign({'Authorization':'Bearer '+GH.token, 'Accept':'application/vnd.github+json', 'X-GitHub-Api-Version':'2022-11-28'}, body ? {'Content-Type':'application/json'} : {}),
    body: body ? JSON.stringify(body) : undefined
  });
  return r;
}
function ghErr(r){
  if (r.status === 401) return 'The GitHub key isn’t valid any more. Paste a new one in Sync.';
  if (r.status === 403) return 'GitHub refused the key. Check it can read and write the sync repo.';
  if (r.status === 404) return 'Can’t find the sync repo '+GH.repo+'. Check the name in Sync.';
  return 'GitHub said '+r.status;
}
// Pull the shared copy, merge it in, push back if ours has anything new. Returns 'merged', 'same', 'off' or throws.
// local(): returns our data. adopt(merged): takes the merged data in (and saves it).
async function ghSync(local, adopt){
  if (!GH.token || GH.busy) return 'off';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Offline: will sync when you’re back online');
  GH.busy = true;
  try {
    for (let attempt = 0; attempt < 3; attempt++){
      const r = await ghCall('GET');
      let remote = null, sha = undefined;
      if (r.ok){ const j = await r.json(); sha = j.sha; remote = JSON.parse(b64d(j.content)); }
      else if (r.status !== 404) throw new Error(ghErr(r));
      const mine = local();
      const merged = remote ? mergeData(mine, remote) : mine;
      if (remote && canon(merged) !== canon(mine)) adopt(merged);
      const now = local();
      if (remote && canon(now) === canon(remote)){ GH.last = Date.now(); GH.error = ''; return 'same'; }
      const w = await ghCall('PUT', {message: 'Sync from '+(typeof HUB_DEVICE !== 'undefined' ? HUB_DEVICE : 'app'), content: b64e(JSON.stringify(now)), sha});
      if (w.ok){ GH.last = Date.now(); GH.error = ''; return 'merged'; }
      if (w.status === 409 || w.status === 422) continue; // someone else wrote first: fetch again and re-merge
      throw new Error(ghErr(w));
    }
    throw new Error('GitHub kept changing while syncing. Will try again shortly.');
  } catch(e){ GH.error = String(e.message || e); throw e; }
  finally { GH.busy = false; }
}

/* ============ Radar: auto-dismiss unseen cards whose date has passed (shared by the PC app and the iPhone app) ============ */
// A card still marked "new" (never looked at) whose date is before today is dismissed once, automatically.
// The date is the card's own date ("when"); if it has none, it is read from the title and summary
// ("today", "this Saturday", "1 week to go", "until November 30"...), counted from the day the card arrived.
// It is not counted as "Dismissed by you", so Radar doesn't learn to show fewer like it. "Bring back" keeps it back.
const RX_MON = {jan:0,feb:1,mar:2,apr:3,may:4,jun:5,jul:6,aug:7,sep:8,oct:9,nov:10,dec:11};
const RX_DOW = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
function rxYmd(d){ return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0'); }
function rxDate(s){ const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s||'')); return m ? new Date(+m[1], +m[2]-1, +m[3]) : null; }
function radarEndDay(c){
  if (c.when) return String(c.when).slice(0, 10);
  const t = (' '+(c.title||'')+' . '+(c.why||'')+' ').replace(/&#39;|&rsquo;|\u2019/g, "'").replace(/&amp;/g, '&').toLowerCase();
  // Explicit date: "30 November", "November 30", "6th June 2027"
  let m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+(\d{4}))?\b/);
  let day = 0, mon = null, yr = 0;
  if (m){ day = +m[1]; mon = RX_MON[m[2]]; yr = +(m[3]||0); }
  else if ((m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:,?\s+(\d{4}))?/))){ day = +m[2]; mon = RX_MON[m[1]]; yr = +(m[3]||0); }
  const base = rxDate(c.date) || (c.added ? new Date(new Date(c.added).getFullYear(), new Date(c.added).getMonth(), new Date(c.added).getDate()) : null);
  if (day && day <= 31 && mon != null){
    if (yr) return rxYmd(new Date(yr, mon, day));
    if (!base) return '';
    let d = new Date(base.getFullYear(), mon, day);
    if ((base - d) / 864e5 > 60) d = new Date(base.getFullYear()+1, mon, day); // e.g. a December email about "January 13"
    return rxYmd(d);
  }
  if (!base) return '';
  const plus = n => rxYmd(new Date(base.getFullYear(), base.getMonth(), base.getDate()+n));
  if (/\b(today|tonight|live now|happening now|starts now|ends today|last day|final day)\b/.test(t)) return plus(0);
  if (/\b(tomorrow|tmrw)\b/.test(t)) return plus(1);
  if ((m = t.match(/\b(\d{1,2}|one|two|three)\s+(day|days|week|weeks)\s+(to go|away|left)\b/))){
    const n = {one:1,two:2,three:3}[m[1]] || +m[1]; return plus(n * (/week/.test(m[2]) ? 7 : 1));
  }
  if ((m = t.match(/\b(?:this|next|on)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/)) || (m = t.match(/\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)'s\b/))){
    let n = (RX_DOW.indexOf(m[1]) - base.getDay() + 7) % 7; if (/\bnext\s/.test(m[0]) && n === 0) n = 7; return plus(n);
  }
  return '';
}
// Returns how many cards it dismissed. `td` is today's date as YYYY-MM-DD.
function expireRadar(d, td){
  let n = 0;
  (((d||{}).radar||{}).cards||[]).forEach(c => {
    if (!c || c.status !== 'new' || c.autoDismissed) return;
    const end = radarEndDay(c);
    if (end && end < td){ c.status = 'dismissed'; c.autoDismissed = td; c.passedOn = end; n++; }
  });
  return n;
}
