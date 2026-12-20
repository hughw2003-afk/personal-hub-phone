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
    let out = nl.filter(x => x).map(x => { have.add(x.id); const o = om.get(x.id); return o && (o._m||0) > (x._m||0) ? o : x; });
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
