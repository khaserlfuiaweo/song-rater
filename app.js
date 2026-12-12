{
/* ================= helpers ================= */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k,v){ try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k){ try { localStorage.removeItem(k); } catch {} }
};
const safeUrl = u => typeof u === 'string' && u.startsWith('https://') ? u : '';

/* ================= Spotify login (Authorization Code + PKCE) ================= */
const CFG = window.SHOWDOWN_CONFIG || {};
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const SCOPES = 'user-top-read user-library-read user-read-recently-played';
const PL_SCOPES = 'playlist-modify-private playlist-modify-public';   // asked for only when saving a playlist
// The test page swaps in a fake Spotify login (test/fake-login.html).
const AUTHORIZE = window.SHOWDOWN_TEST?.authorize || 'https://accounts.spotify.com/authorize';
const clientId = () => String(CFG.clientId || store.get('showdown.clientId') || '').trim();
let TOK = store.get('showdown.token');

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const randStr = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a).slice(0, n); };

async function login(playlists){
  const verifier = randStr(64), state = randStr(16);
  store.set('showdown.pkce', {verifier, state});
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  // Once someone has allowed playlists, keep asking for it so they aren't asked again after logging out.
  const scope = SCOPES + (playlists || store.get('showdown.plScope') ? ' ' + PL_SCOPES : '');
  const p = new URLSearchParams({response_type:'code', client_id:clientId(), scope,
    code_challenge_method:'S256', code_challenge:challenge, redirect_uri:REDIRECT, state});
  location.href = AUTHORIZE + '?' + p;
}
const granted = sc => sc.split(' ').every(x => (TOK?.scope || '').split(' ').includes(x));
function logout(){ TOK = null; store.del('showdown.token'); store.del('showdown.pending'); ME = null; S = null; pair = null; results = []; H = []; lastPlaced = null; for (const k in pages) delete pages[k]; }

class NetError extends Error {}
class AuthError extends Error {}
class ScopeError extends Error {}
const net = (u, o) => fetch(u, o).catch(() => { throw new NetError('Can’t reach Spotify. Check your internet connection and try again.'); });

async function tokenRequest(body){
  const r = await net('https://accounts.spotify.com/api/token', {method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || 'Spotify login failed.');
  TOK = {access:j.access_token, refresh:j.refresh_token || TOK?.refresh, exp:Date.now() + (j.expires_in - 60) * 1000,
    scope:typeof j.scope === 'string' ? j.scope : TOK?.scope || ''};
  store.set('showdown.token', TOK);
  if (granted(PL_SCOPES)) store.set('showdown.plScope', true);
}
async function handleRedirect(){
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return false;
  history.replaceState(null, '', REDIRECT);
  const saved = store.get('showdown.pkce'); store.del('showdown.pkce');
  if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? 'Login was cancelled.' : 'Spotify login failed: ' + q.get('error'));
  if (!saved || saved.state !== q.get('state')) throw new Error('That login link expired. Please log in again.');
  await tokenRequest({grant_type:'authorization_code', code:q.get('code'), redirect_uri:REDIRECT,
    client_id:clientId(), code_verifier:saved.verifier});
  return true;
}
// One refresh at a time: Spotify rotates refresh tokens, so parallel refreshes would revoke each other.
let refreshing = null;
function refresh(){
  refreshing ||= (async () => {
    if (!TOK?.refresh) { logout(); throw new AuthError('Your session ended. Please log in again.'); }
    try { await tokenRequest({grant_type:'refresh_token', refresh_token:TOK.refresh, client_id:clientId()}); }
    catch (e) { if (e instanceof NetError) throw e; logout(); throw new AuthError('Your session ended. Please log in again.'); }
  })().finally(() => { refreshing = null; });
  return refreshing;
}
// opts: {method, body}. A body is sent as JSON.
async function api(path, opts = {}, retry = true){
  if (!TOK) throw new AuthError('Please log in first.');
  if (Date.now() > TOK.exp) await refresh();
  const used = TOK.access, headers = {Authorization:'Bearer ' + used};
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await net('https://api.spotify.com/v1' + path, {method:opts.method || 'GET', headers,
    body:opts.body === undefined ? undefined : JSON.stringify(opts.body)});
  if (r.status === 401 && retry) { if (TOK?.access === used) await refresh(); return api(path, opts, false); }
  if (r.status === 401) { logout(); throw new AuthError('Your session ended. Please log in again.'); }
  if (r.status === 429) throw new Error(`Spotify asked us to slow down. Try again in ${r.headers.get('Retry-After') || 'a few'} seconds.`);
  const j = await r.text().then(t => t ? JSON.parse(t) : null).catch(() => null);
  if (r.status === 403 && /scope/i.test(j?.error?.message || '')) throw new ScopeError('Spotify needs your OK before this app can make playlists.');
  if (r.status === 403) throw new AuthError('Spotify refused this account. While the app is on Spotify’s Personal tier (Development Mode), its owner has to add your Spotify account under User Management in the Spotify developer dashboard.');
  if (!r.ok) { const e = new Error('Spotify error ' + r.status + '. Try again in a moment.'); e.status = r.status; throw e; }
  return j;
}

/* ================= Spotify data → songs ================= */
const pickImg = imgs => { const s = (imgs || []).slice().sort((a,b) => (a.width||0) - (b.width||0)); return safeUrl((s.find(i => (i.width||0) >= 280) || s[s.length-1] || {}).url); };
const names = arr => (arr || []).map(a => a.name).join(', ');
const fromTrack = t => t && t.id && t.type !== 'episode' ? {id:t.id, name:t.name, artists:names(t.artists), album:t.album?.name || '',
  albumId:t.album?.id || '', img:pickImg(t.album?.images), url:safeUrl(t.external_urls?.spotify)} : null;

const pages = {};   // offset per paged source
const top = range => api(`/me/top/tracks?time_range=${range}&limit=50`).then(j => j.items);
const paged = async (key, path, map) => {
  const o = pages[key] || 0;
  const j = await api(`${path}${path.includes('?') ? '&' : '?'}limit=50&offset=${o}`);
  pages[key] = j.next ? o + 50 : 0;
  return {list:j.items.map(map), note:`${o+1}–${o+j.items.length} of ${j.total}.` + (j.next ? ' Click again for the next 50.' : ' That’s all of them.')};
};
const SOURCES = [
  {label:'Top songs · last month', run:() => top('short_term').then(l => l.map(fromTrack))},
  {label:'Top songs · 6 months',   run:() => top('medium_term').then(l => l.map(fromTrack))},
  {label:'Top songs · all time',   run:() => top('long_term').then(l => l.map(fromTrack))},
  {label:'Liked songs', key:'liked', run:() => paged('liked', '/me/tracks', x => fromTrack(x.track))},
  {label:'Recently played',        run:() => api('/me/player/recently-played?limit=50').then(j => j.items.map(x => fromTrack(x.track)))}
];
const uniq = list => { const seen = new Set(); return list.filter(x => x && x.name && !seen.has(x.id) && seen.add(x.id)); };

/* ================= state =================
   S.order  ranked song ids, best first
   S.queue  song ids waiting to be ranked
   S.job    the song being ranked now: it belongs somewhere between order[lo] and order[hi],
            and is being compared with order[mid] (binary insertion)
   S.check  a double-check pass: compares neighbours order[i] and order[i+1]; f is how far it got */
const blank = () => ({v:3, items:{}, order:[], queue:[], job:null, check:null, picks:0});
let ME = null, S = null, KEY = '', pair = null, results = [], H = [], lastPlaced = null, busy = false;

// Rebuild state from untrusted JSON (localStorage or a backup file), dropping anything malformed.
function clean(j){
  if (!j || typeof j !== 'object') throw new Error('not a backup');
  const ok = x => x && typeof x.id === 'string' && x.id && typeof x.name === 'string';
  if (j.v === 2) {
    // The older Elo version: songs it had compared become the starting order, the rest wait.
    const src = Object.values(j.track?.items || {}).filter(ok), r = x => Number.isFinite(x.r) ? x.r : 1500, seen = x => Number.isFinite(x.n) && x.n > 0;
    j = {v:3, items:Object.fromEntries(src.map(x => [x.id, x])), order:src.filter(seen).sort((a,b) => r(b) - r(a)).map(x => x.id),
      queue:src.filter(x => !seen(x)).map(x => x.id), picks:j.track?.count};
  }
  if (j.v !== 3) throw new Error('not a backup');
  const out = blank(), isInt = Number.isInteger;
  for (const x of Object.values(j.items || {})) if (ok(x))
    out.items[x.id] = {id:x.id, name:x.name, artists:String(x.artists || ''), album:String(x.album || ''), albumId:String(x.albumId || ''), img:safeUrl(x.img), url:safeUrl(x.url)};
  const used = new Set(), ids = a => (Array.isArray(a) ? a : []).filter(id => typeof id === 'string' && out.items[id] && !used.has(id) && used.add(id));
  out.order = ids(j.order);
  const jb = j.job, n = out.order.length;
  if (jb && typeof jb.id === 'string' && out.items[jb.id] && !used.has(jb.id)) {
    used.add(jb.id);
    if (isInt(jb.lo) && isInt(jb.hi) && isInt(jb.mid) && 0 <= jb.lo && jb.lo <= jb.mid && jb.mid < jb.hi && jb.hi <= n)
      out.job = {id:jb.id, lo:jb.lo, hi:jb.hi, mid:jb.mid, flip:!!jb.flip};
    else out.queue.push(jb.id);
  }
  out.queue.push(...ids(j.queue));
  out.queue.push(...Object.keys(out.items).filter(id => !used.has(id)));   // in neither list: wait to be ranked
  const c = j.check;
  if (!out.job && c && isInt(c.i) && isInt(c.f) && 0 <= c.i && c.i <= c.f && c.f + 1 < n)
    out.check = {i:c.i, f:c.f, moved:isInt(c.moved) && c.moved > 0 ? c.moved : 0, flip:!!c.flip};
  out.picks = Number.isFinite(j.picks) && j.picks > 0 ? Math.floor(j.picks) : 0;
  const pl = j.playlist;   // the Spotify playlist this ranking was last saved to
  if (pl && typeof pl.id === 'string' && /^[A-Za-z0-9]{1,64}$/.test(pl.id) && typeof pl.name === 'string')
    out.playlist = {id:pl.id, name:pl.name.slice(0, 100), url:safeUrl(pl.url), pub:!!pl.pub, at:Number.isFinite(pl.at) ? pl.at : 0};
  return out;
}
function loadState(){
  KEY = 'showdown.v3.' + ME.id;
  let raw = store.get(KEY), old = false;
  if (!raw) { raw = store.get('showdown.v2.' + ME.id); old = !!raw; }
  try { S = clean(raw); } catch { S = blank(); old = false; }
  H = []; lastPlaced = null; pair = null;
  ensureJob();
  if (old) { save(); if (S.order.length > 1) snack('Your earlier picks are now your starting order. Run a double-check to tidy it up.'); }
}
const count = () => Object.keys(S.items).length;
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const keyOf = r => norm(r.name) + '|' + norm(r.artists);
// The same song often exists twice on Spotify (single and album release): treat same title + artists as one song.
const has = (r, keys) => S.items[r.id] || (keys || new Set(Object.values(S.items).map(keyOf))).has(keyOf(r));
// The browser can refuse to save (storage full, or blocked). Then a warning stays up until saving works again.
let saveOk = true;
function save(){
  S.t = Date.now();
  const ok = store.set(KEY, S);
  if (ok === saveOk) return;
  saveOk = ok; $('saveWarn').hidden = ok;
  if (ok) snack('Saving works again. Your ranking is safe.');
}

/* ================= ranking ================= */
const steps = n => Math.ceil(Math.log2(n + 1));     // most picks needed to slot one song into a list of n
const coin = () => Math.random() < .5;
// Compare with the middle of the remaining range, nudged a little so the same song isn't always the yardstick.
const pickMid = (lo, hi) => { const n = hi - lo; return lo + (n < 6 ? n >> 1 : Math.floor(n * (.4 + Math.random() * .2))); };
function ensureJob(){
  if (S.job || S.check) return;
  while (S.queue.length) {
    const id = S.queue.shift();
    if (!S.items[id] || S.order.includes(id)) continue;
    if (!S.order.length) { S.order.push(id); continue; }   // the first song needs no picks
    S.job = {id, lo:0, hi:S.order.length, mid:pickMid(0, S.order.length), flip:coin()};
    return;
  }
}
function place(at){ const id = S.job.id; S.order.splice(at, 0, id); S.job = null; lastPlaced = id; ensureJob(); }
function picksLeft(){
  let n = S.order.length, t = 0;
  if (S.job) { t += steps(S.job.hi - S.job.lo); n++; }
  for (let k = 0; k < S.queue.length; k++) t += steps(n + k);
  return t;
}
const picksFor = N => { let t = 0; for (let k = 1; k < N; k++) t += steps(k); return t; };

// Undo keeps snapshots in memory only.
function snap(){ H.push(JSON.stringify({order:S.order, queue:S.queue, job:S.job, check:S.check, picks:S.picks, last:lastPlaced})); if (H.length > 100) H.shift(); }
function undo(){
  if (!S || busy || !H.length) return;
  const h = JSON.parse(H.pop()), known = new Set([...h.order, ...h.queue, h.job?.id]);
  // Songs added since that snapshot go back in line instead of vanishing.
  const added = [...S.order, S.job?.id, ...S.queue].filter(id => id && !known.has(id) && S.items[id]);
  Object.assign(S, {order:h.order, queue:[...h.queue, ...added], job:h.job, check:h.check, picks:h.picks});
  lastPlaced = h.last;
  ensureJob(); save(); draw();
}
function choose(side){     // side: 0 or 1 for a card, null for "can't decide"
  if (!pair || busy || !(S.job || S.check)) return;
  snap();
  const win = side === null ? null : pair[side].id;
  if (S.job) {
    const j = S.job;
    if (win === null) place(j.mid + 1);                     // a tie goes right below the song it was compared with
    else {
      if (win === j.id) j.hi = j.mid; else j.lo = j.mid + 1;
      if (j.lo >= j.hi) place(j.lo); else { j.mid = pickMid(j.lo, j.hi); j.flip = coin(); }
    }
  } else {
    const c = S.check;
    if (win === S.order[c.i + 1]) {                          // the lower song wins: swap, then keep moving it up
      [S.order[c.i], S.order[c.i + 1]] = [S.order[c.i + 1], S.order[c.i]];
      c.moved++;
      if (c.i > 0) c.i--; else c.i = ++c.f;
    } else c.i = ++c.f;                                      // order holds: carry on down the list
    c.flip = coin();
    if (c.i + 1 >= S.order.length) finishCheck();
  }
  S.picks++; save();
  if (side === null) return draw();
  busy = true;
  document.querySelectorAll('.card')[side]?.classList.add('win');
  setTimeout(() => { busy = false; if (S) draw(); }, 180);
}
function later(){
  if (!S?.job || busy) return;
  if (!S.queue.length) return snack('No other songs are waiting.');
  snap(); S.queue.push(S.job.id); S.job = null; ensureJob(); save(); draw();
}
function startCheck(){
  if (busy || S.job || S.queue.length || S.order.length < 2) return;
  snap(); S.check = {i:0, f:0, moved:0, flip:coin()}; save(); draw(); toStage();
}
function stopCheck(){
  if (!S.check || busy) return;
  snap(); S.check = null; ensureJob(); save(); draw(); snack('Stopped the double-check. Changes so far are kept.');
}
function finishCheck(){
  const m = S.check.moved; S.check = null; ensureJob();
  snack(m ? `Double-check done: ${m} ${m === 1 ? 'change' : 'changes'}.` : 'Double-check done: your order held up.');
}

// Keep the song being ranked and the double-check pointing at the right songs when the list changes under them.
function fixMid(ref){
  const j = S.job; if (j.lo >= j.hi) return place(j.lo);
  const m = S.order.indexOf(ref); j.mid = m >= j.lo && m < j.hi ? m : pickMid(j.lo, j.hi);
}
function takeFromOrder(id){
  const r = S.order.indexOf(id); if (r < 0) return -1;
  const ref = S.job && S.order[S.job.mid];
  S.order.splice(r, 1);
  if (S.job) { const j = S.job; if (r < j.lo) { j.lo--; j.hi--; } else if (r < j.hi) j.hi--; fixMid(ref); }
  if (S.check) { const c = S.check; if (r <= c.f) c.f = Math.max(0, c.f - 1); c.i = c.f; if (c.f + 1 >= S.order.length) S.check = null; }
  return r;
}
function putInOrder(id, at){
  at = Math.max(0, Math.min(at, S.order.length));
  const ref = S.job && S.order[S.job.mid];
  S.order.splice(at, 0, id);
  if (S.job) { const j = S.job; if (at < j.lo) { j.lo++; j.hi++; } else if (at <= j.hi) j.hi++; fixMid(ref); }
  if (S.check) { if (at <= S.check.f) S.check.f++; S.check.i = S.check.f; }
}
function removeItem(id){
  const it = S.items[id]; if (!it || busy) return;
  let where;
  if (S.job?.id === id) { S.job = null; where = {q:0}; }
  else if (S.order.includes(id)) where = {o:takeFromOrder(id)};
  else { const q = S.queue.indexOf(id); S.queue.splice(q, 1); where = {q}; }
  delete S.items[id]; H = []; if (lastPlaced === id) lastPlaced = null;
  ensureJob(); save(); draw();
  const k = KEY;
  snack(`Removed “${it.name}”.`, {label:'Undo', fn:() => {
    if (!S || KEY !== k || S.items[id]) return;
    S.items[id] = it;
    if ('o' in where) putInOrder(id, where.o); else S.queue.splice(Math.min(where.q, S.queue.length), 0, id);
    H = []; ensureJob(); save(); draw();
  }});
}
function rerankOne(id){
  const it = S.items[id]; if (!it || busy || !S.order.includes(id)) return;
  S.check = null; takeFromOrder(id); S.queue.unshift(id); H = [];
  if (lastPlaced === id) lastPlaced = null;
  const next = !S.job; ensureJob(); save(); draw();
  if (next) toStage(); else snack(`“${it.name}” is next, after the song you’re ranking now.`);
}
function replaceAll(fn, msg){
  const prev = JSON.stringify(S), k = KEY;
  fn(); H = []; lastPlaced = null; ensureJob(); save(); draw();
  snack(msg, {label:'Undo', fn:() => { if (!S || KEY !== k) return; S = clean(JSON.parse(prev)); H = []; ensureJob(); save(); draw(); }});
}
function shuffle(a){ for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

/* ================= drawing ================= */
function hue(s){ let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) >>> 0; return h % 360; }
const tile = it => { const h = hue(it.album || it.name); return `background:linear-gradient(140deg,hsl(${h} 75% 58%),hsl(${(h+70)%360} 65% 32%))`; };
const firstChar = it => [...String(it.name).replace(/^[^\p{L}\p{N}]+/u, '')][0] || '♪';
const letter = it => esc(firstChar(it));
const artIn = it => letter(it) + (safeUrl(it.img) ? `<img src="${esc(it.img)}" alt="" loading="lazy">` : '');
const subOf = it => `${esc(it.artists)}${it.album ? ' · ' + esc(it.album) : ''}`;
const mini = it => `<span class="mini" style="${tile(it)}" aria-hidden="true">${artIn(it)}</span>`;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const bar = pct => `<div class="bar"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i></div>`;
const toStage = () => window.scrollTo({top:0, behavior:'smooth'});

let playingId = null;
function stopPlayer(){ playingId = null; $('player').innerHTML = ''; }
function stageHtml(html, foot = '', keepPlayer = false){
  $('stage').innerHTML = html; $('stageFoot').innerHTML = foot;
  if (!keepPlayer) stopPlayer();
}
function drawSetup(err){
  stageHtml(`<div class="empty"><h2>One-time setup</h2>
    <p>This app talks to Spotify with your own free Spotify developer app. It takes about two minutes.</p>
    <ol>
      <li>Open the <a href="https://developer.spotify.com/dashboard" target="_blank" rel="noopener">Spotify developer dashboard</a> and create an app. Tick “Web API”.</li>
      <li>Add this Redirect URI to it exactly: <code>${esc(REDIRECT)}</code></li>
      <li>Copy the app’s Client ID and paste it below (or put it in <code>config.js</code> so nobody else needs this step).</li>
    </ol>
    <form class="row" id="cidForm"><input id="cid" placeholder="Client ID" aria-label="Spotify Client ID" autocomplete="off"><button class="big">Save</button></form>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}</div>`);
  $('cidForm').onsubmit = e => { e.preventDefault(); const v = $('cid').value.trim(); if (/^[0-9a-f]{32}$/i.test(v)) { store.set('showdown.clientId', v); start(); } else drawSetup('That doesn’t look like a Client ID (32 letters and numbers).'); };
}
function drawOffline(msg){
  $('app').hidden = true; $('who').innerHTML = '';
  stageHtml(`<div class="empty"><h2>Can’t reach Spotify</h2><p>${esc(msg)}</p><button class="big" id="retry">Try again</button></div>`);
  $('retry').onclick = start;
}
function drawLogin(err){
  $('app').hidden = true; $('who').innerHTML = '';
  stageHtml(`<div class="empty"><h2>Which songs are really your favourites?</h2>
    <p>Log in with Spotify and pick the better of two songs. Each song finds its spot in your ranking in a handful of picks.</p>
    <button class="big" id="login">Log in with Spotify</button>
    ${err ? `<p class="err" style="margin-top:16px">${esc(err)}</p>` : ''}
    ${CFG.clientId ? '' : '<p style="margin-top:18px;font-size:14px"><button id="chg" style="min-height:36px;background:transparent;color:#cdb9d6;border-color:#ffffff33">Change Client ID</button></p>'}</div>`);
  $('login').onclick = login;
  if ($('chg')) $('chg').onclick = () => { store.del('showdown.clientId'); drawSetup(); };
}
const embedId = id => /^[A-Za-z0-9]{10,40}$/.test(id) ? id : '';
function cardHtml(it, i){
  const u = safeUrl(it.url);
  return `<div class="side"><button class="card" data-i="${i}" aria-label="Pick ${esc(it.name)}">
    <div class="art" style="${tile(it)}" aria-hidden="true">${artIn(it)}</div>
    <div><h2>${esc(it.name)}</h2><p>${subOf(it)}</p></div>
    <div class="meta"><kbd>${i ? '→' : '←'}</kbd></div>
  </button>
  <div class="links">${embedId(it.id) ? `<button class="lnk" data-listen="${i}">▶ Listen</button>` : ''}${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">Open in Spotify</a>` : ''}<button class="lnk" data-drop="${i}" title="Remove it from your ranking">Don’t know it</button></div></div>`;
}
function markListen(){ document.querySelectorAll('[data-listen]').forEach(b => b.textContent = pair?.[+b.dataset.listen]?.id === playingId ? '■ Close player' : '▶ Listen'); }
function listen(i){
  const it = pair?.[i]; if (!it) return;
  if (playingId === it.id) stopPlayer();
  else {
    playingId = it.id;
    $('player').innerHTML = `<iframe title="Spotify player for ${esc(it.name)}" src="https://open.spotify.com/embed/track/${embedId(it.id)}?utm_source=generator&theme=0" height="80" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>`;
  }
  markListen();
}
function drawStage(){
  pair = null;
  if (S.job || S.check) return drawDuel();
  if (S.order.length >= 2) return drawDone();
  drawStart();
}
function drawStart(){
  stageHtml(`<div class="empty"><h2>Let’s rank your songs</h2>
    <p>Start with your top 50 from Spotify, or add songs from the panel below. Then just pick the one you like more, two at a time.</p>
    <button class="big" id="quick">Add my top 50 songs</button></div>`);
  $('quick').onclick = async e => {
    e.target.disabled = true; e.target.textContent = 'Loading…';
    try {
      // Try the best source first, then fall back (new accounts have no top songs yet).
      for (const i of [1, 2, 0, 3, 4]) { const r = await SOURCES[i].run(); uniq(r.list || r).forEach(add); if (count() >= 2) break; }
      ensureJob(); save();
      if (count() >= 2) return draw();
      stageHtml(`<div class="empty"><h2>Not enough to rank yet</h2><p>Spotify doesn’t have enough listening history or liked songs for you yet. Search for songs in the panel below and add at least two.</p></div>`);
      drawRank();
    } catch (err) {
      if (!S) return drawLogin(err.message);
      e.target.disabled = false; e.target.textContent = 'Try again'; status(err.message, true);
      e.target.insertAdjacentHTML('afterend', `<p class="err" style="margin-top:14px">${esc(err.message)}</p>`);
    }
  };
}
function drawDuel(){
  let a, b, lead, acts, prog;
  if (S.job) {
    const j = S.job, N = count(), total = picksFor(N), left = picksLeft(), li = S.order.indexOf(lastPlaced);
    a = S.items[j.id]; b = S.items[S.order[j.mid]];
    pair = j.flip ? [b, a] : [a, b];
    lead = 'Which do you like more?';
    acts = `<button id="tie">Can’t decide <kbd>T</kbd></button><button id="later" title="Rank this song later">Later <kbd>S</kbd></button>`;
    prog = `${S.order.length} of ${plural(N, 'song')} ranked · about ${plural(left, 'pick')} left` + bar(total ? (total - left) / total * 100 : 0) +
      (li >= 0 ? `<p class="last">“${esc(S.items[lastPlaced].name)}” is now #${li + 1}</p>` : '');
  } else {
    const c = S.check, n = S.order.length;
    a = S.items[S.order[c.i]]; b = S.items[S.order[c.i + 1]];
    pair = c.flip ? [b, a] : [a, b];
    lead = 'Double-check · which do you like more?';
    acts = `<button id="tie">Can’t decide <kbd>T</kbd></button><button id="stop">Stop checking</button>`;
    prog = `Checked ${c.f} of ${plural(n - 1, 'pair')} · ${plural(c.moved, 'change')}` + bar(c.f / (n - 1) * 100);
  }
  stageHtml(`<p class="lead">${lead}</p><div class="duel">${cardHtml(pair[0],0)}<div class="vs">VS</div>${cardHtml(pair[1],1)}</div>`,
    `<div class="acts">${acts}<button id="undo" ${H.length ? '' : 'disabled'}>Undo <kbd>Z</kbd></button></div><div class="prog">${prog}</div>`,
    pair.some(x => x.id === playingId));
  markListen();
  document.querySelectorAll('.card').forEach(c => c.onclick = () => choose(+c.dataset.i));
  document.querySelectorAll('[data-listen]').forEach(b => b.onclick = () => listen(+b.dataset.listen));
  document.querySelectorAll('[data-drop]').forEach(b => b.onclick = () => { const it = pair?.[+b.dataset.drop]; if (it) removeItem(it.id); });
  $('tie').onclick = () => choose(null); $('undo').onclick = undo;
  if ($('later')) $('later').onclick = later;
  if ($('stop')) $('stop').onclick = stopCheck;
}
function drawDone(){
  const n = S.order.length, best = S.order.slice(0, 3).map(id => S.items[id]);
  stageHtml(`<div class="empty done"><h2>All ${n} songs ranked</h2>
    <p>Your top ${best.length}. The full list is below.</p>
    <ol class="podium">${best.map((it, i) => `<li><span class="art" style="${tile(it)}" aria-hidden="true">${artIn(it)}</span><span class="pn">#${i + 1}</span><b>${esc(it.name)}</b><small>${esc(it.artists)}</small></li>`).join('')}</ol>
    <div class="row"><button class="big" id="share2">Share my top ${Math.min(10, n)}</button><button class="ghost" id="dc">Double-check the order</button><button class="ghost" id="savePl2">${S.playlist ? 'Update my Spotify playlist' : 'Save as Spotify playlist'}</button><button class="ghost" id="more">Add more songs</button></div>
    <p class="hint">Double-check goes down your list comparing neighbours (at least ${plural(n - 1, 'pick')}) and fixes any you disagree with.${H.length ? ' <button class="lnk" id="undoLast">Undo last pick</button>' : ''}</p></div>`);
  $('dc').onclick = startCheck; $('savePl2').onclick = () => openPlaylist(); $('share2').onclick = openShare;
  $('more').onclick = () => { $('panel').scrollIntoView({behavior:'smooth', block:'start'}); $('q').focus({preventScroll:true}); };
  if ($('undoLast')) $('undoLast').onclick = undo;
}
const nameHtml = (it, tag) => { const u = safeUrl(it.url);
  return `<span class="nm">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(it.name)}</a>` : esc(it.name)}${tag ? ` <em>${tag}</em>` : ''}<small>${subOf(it)}</small></span>`; };
const reBtn = it => `<button class="x" data-re="${esc(it.id)}" aria-label="Re-rank ${esc(it.name)}" title="Rank this song again with a few new picks"><span aria-hidden="true">↻</span><span class="tx">Re-rank</span></button>`;
const delBtn = it => `<button class="x" data-del="${esc(it.id)}" aria-label="Remove ${esc(it.name)}" title="Remove"><span aria-hidden="true">✕</span><span class="tx">Remove</span></button>`;
// Long lists are drawn 200 rows at a time, and only redrawn when something in them changed,
// so picking stays quick with thousands of songs.
const PAGE = 200;
let rankKey = '', shown = PAGE;
function drawRank(){
  const f = $('filter').value.trim().toLowerCase(), waiting = [S.job?.id, ...S.queue].filter(Boolean), n = S.order.length;
  const key = [KEY, S.order.join(), waiting.join(), lastPlaced, f, shown, !!S.check, S.playlist?.name, S.playlist?.at].join('|');
  if (key === rankKey) return;
  rankKey = key;
  $('rkSub').textContent = n ? `${plural(n, 'song')} ranked, best first.${waiting.length ? ` ${waiting.length} more waiting.` : ''}`
    : waiting.length ? `${plural(waiting.length, 'song')} waiting to be ranked.` : 'Nothing here yet. Add songs from the panel.';
  const rows = S.order.map((id, i) => [S.items[id], i]).filter(([it]) => !f || (it.name + ' ' + it.artists + ' ' + it.album).toLowerCase().includes(f));
  $('rank').innerHTML = rows.slice(0, shown).map(([it, i]) => `<li${it.id === lastPlaced ? ' class="just"' : ''}><span class="no">${i + 1}</span>${mini(it)}${nameHtml(it)}
    <span class="ops">${reBtn(it)}${delBtn(it)}</span></li>`).join('')
    || (f && n ? `<li class="none">No ranked songs match “${esc(f)}”.</li>` : '');
  const rest = rows.length - shown;
  $('rkMore').hidden = rest <= 0;
  $('rkNext').textContent = `Show ${Math.min(PAGE, rest)} more`;
  $('rkAll').textContent = `Show all ${rows.length}`; $('rkAll').hidden = rest <= PAGE;
  $('waitBox').hidden = !waiting.length;
  $('waitSum').textContent = `Waiting to be ranked (${waiting.length})`;
  $('wait').innerHTML = waiting.slice(0, PAGE).map(id => S.items[id]).map(it => `<li>${mini(it)}${nameHtml(it, it.id === S.job?.id ? 'ranking now' : '')}
    <span class="ops">${delBtn(it)}</span></li>`).join('') + (waiting.length > PAGE ? `<li class="none">…and ${waiting.length - PAGE} more.</li>` : '');
  $('dcheck').hidden = !(n >= 2 && !waiting.length && !S.check);
  const pl = S.playlist;
  $('plInfo').innerHTML = pl ? `Last saved to the Spotify playlist ${pl.url ? `<a href="${esc(pl.url)}" target="_blank" rel="noopener">${esc(pl.name)}</a>` : esc(pl.name)}${pl.at ? ' on ' + esc(new Date(pl.at).toLocaleDateString(undefined, {dateStyle:'medium'})) : ''}.` : '';
}
function drawPresets(){ $('presets').innerHTML = SOURCES.map((s,i) => `<button data-p="${i}">${s.label}${s.key && pages[s.key] ? ' · next 50' : ''}</button>`).join(''); }
function drawRes(){
  if (!results.length) { $('res').innerHTML = ''; return; }
  const keys = new Set(Object.values(S.items).map(keyOf)), added = r => has(r, keys), fresh = results.filter(r => !added(r));
  $('res').innerHTML = !results.length ? '' :
    `<div class="head"><span>${results.length} found</span>${fresh.length ? `<button id="addAll">Add all ${fresh.length}</button>` : '<span>All added</span>'}</div>` +
    results.map((r,i) => `<div class="r">${mini(r)}<span class="nm">${esc(r.name)}<small>${esc(r.artists)}</small></span>${added(r) ? '<span class="sub" style="margin:0">Added</span>' : `<button data-add="${i}">Add</button>`}</div>`).join('');
  if ($('addAll')) $('addAll').onclick = () => { const n = fresh.filter(add).length; after(); status(`Added ${plural(n, 'song')}.`); };
}
function drawWho(){
  $('who').innerHTML = `<span>${esc(ME.display_name || ME.id)}</span><button id="logout">Log out</button>`;
  $('logout').onclick = () => { logout(); status(''); drawLogin(); };
}
function draw(){ drawStage(); drawRank(); drawRes(); }

/* ================= adding music ================= */
function add(r){
  if (!r || has(r)) return false;
  S.items[r.id] = {id:r.id, name:r.name, artists:r.artists, album:r.album, albumId:r.albumId, img:r.img, url:r.url};
  S.queue.push(r.id);
  return true;
}
function after(){
  ensureJob(); save(); draw();
  if (S.check) snack('New songs get ranked after the double-check. Stop it to rank them now.');
}
function status(t, bad, act){
  $('status').textContent = t; $('status').className = 'status' + (bad ? ' bad' : '');
  if (act) { const b = document.createElement('button'); b.className = 'lnk'; b.textContent = act.label; b.onclick = () => { b.remove(); act.fn(); }; $('status').append(' ', b); }
}
let snackT = 0;
function snack(t, act){
  const el = $('snack'); el.textContent = t; el.classList.add('on');
  if (act) { const b = document.createElement('button'); b.className = 'lnk'; b.textContent = act.label; b.onclick = () => { el.classList.remove('on'); act.fn(); }; el.append(' ', b); }
  clearTimeout(snackT); snackT = setTimeout(() => el.classList.remove('on'), act ? 8000 : 4500);
}
async function runSource(i){
  const src = SOURCES[i];
  status('Loading ' + src.label.toLowerCase() + '…'); results = []; drawRes();
  try {
    const r = await src.run();
    results = uniq(r.list || r);
    status(results.length ? (r.note || `Found ${results.length}.`) + ' Add the ones you want to rank.' : 'Nothing found there yet.');
    drawPresets(); drawRes();
  } catch (e) { if (!S) return drawLogin(e.message); status(e.message, true); }
}
async function search(q){
  status('Searching…'); results = []; drawRes();
  try {
    const j = await api(`/search?type=track&limit=10&q=${encodeURIComponent(q)}`);
    results = uniq(j.tracks.items.map(fromTrack));
    status(results.length ? `Top ${results.length} matches.` : 'No matches.');
    drawRes();
  } catch (e) { if (!S) return drawLogin(e.message); status(e.message, true); }
}

/* ================= save as a Spotify playlist ================= */
const trackUri = id => /^[A-Za-z0-9]{1,40}$/.test(id) ? 'spotify:track:' + id : '';
const plStatus = (t, bad) => { $('plStatus').textContent = t; $('plStatus').className = 'status' + (bad ? ' bad' : ''); };
function drawPlMode(mode){
  const pl = S.playlist;
  $('plMode').innerHTML = pl ? `<label class="chk"><input type="radio" name="plm" value="update"${mode !== 'new' ? ' checked' : ''}> Update “${esc(pl.name)}”</label>
    <label class="chk"><input type="radio" name="plm" value="new"${mode === 'new' ? ' checked' : ''}> Make a new playlist</label>` : '';
}
function setPlButton(){
  const ok = granted(PL_SCOPES);
  $('plGo').textContent = ok ? 'Save to Spotify' : 'Continue to Spotify';
  $('plAsk').hidden = ok;
}
function openPlaylist(o = {}, auto = false){
  const n = S.order.length; if (!n) return snack('Rank a few songs first.');
  const waiting = (S.job ? 1 : 0) + S.queue.length, pl = S.playlist;
  $('plSub').textContent = `Your ${plural(n, 'ranked song')}, best first.` + (waiting ? ` The ${waiting} still waiting are left out.` : '');
  drawPlMode(o.mode);
  $('plName').value = o.name || pl?.name || 'My song ranking';
  const tops = [10, 25, 50, 100].filter(c => c < n), want = Math.min(o.count || n, n);
  $('plCount').innerHTML = tops.map(c => `<option value="${c}">Top ${c}</option>`).join('') + `<option value="${n}">All ${n}</option>`;
  $('plCount').value = String(tops.includes(want) ? want : n);
  $('plPublic').checked = !!(o.pub ?? pl?.pub);
  plStatus(''); setPlButton();
  if (!$('pl').open) $('pl').showModal();
  if (auto) savePlaylist();
}
let saving = false;
async function savePlaylist(){
  if (saving || !S) return;
  const o = {mode:document.querySelector('input[name=plm]:checked')?.value || 'new', name:$('plName').value.trim().slice(0, 100),
    count:+$('plCount').value, pub:$('plPublic').checked};
  if (!o.name) return plStatus('Give the playlist a name.', true);
  // First time: Spotify has to allow this app to make playlists. Remember what to save, then come back.
  if (!granted(PL_SCOPES)) { store.set('showdown.pending', {user:ME.id, opts:o}); return login(true); }
  const uris = S.order.slice(0, o.count).map(trackUri).filter(Boolean);
  if (!uris.length) return plStatus('None of these songs can go in a playlist.', true);
  const k = KEY, date = new Date().toLocaleDateString(undefined, {dateStyle:'medium'});
  const details = {name:o.name, public:o.pub, description:`My favourite songs, best first. Ranked with Song showdown, ${date}.`};
  let pl = o.mode === 'update' ? S.playlist : null, fresh = false, done = 0;
  saving = true; $('plGo').disabled = true; plStatus('Saving…');
  try {
    if (pl) {
      try { await api(`/playlists/${pl.id}`, {method:'PUT', body:details}); }
      catch (e) { if (e.status !== 404) throw e; pl = null; }          // gone from Spotify: make a new one
    }
    if (!pl) {
      const j = await api('/me/playlists', {method:'POST', body:details});
      if (!j?.id) throw new Error('Spotify didn’t make the playlist. Try again in a moment.');
      pl = {id:j.id, url:safeUrl(j.external_urls?.spotify)}; fresh = true;
    }
    pl = {...pl, name:o.name, pub:o.pub, at:Date.now()};
    if (KEY === k) { S.playlist = pl; save(); }
    // Spotify takes 100 songs per request. On an existing playlist the first request replaces what was there.
    for (let i = 0; i < uris.length; i += 100) {
      const part = uris.slice(i, i + 100);
      await api(`/playlists/${pl.id}/items`, {method:i === 0 && !fresh ? 'PUT' : 'POST', body:{uris:part}});
      done += part.length; plStatus(`Saving… ${done} of ${uris.length} songs`);
    }
    $('pl').close();
    if (S) draw();
    snack(`Saved “${o.name}” to Spotify: ${plural(uris.length, 'song')}.`, pl.url ? {label:'Open it', fn:() => window.open(pl.url, '_blank', 'noopener')} : null);
  } catch (e) {
    if (!S) { $('pl').close(); return drawLogin(e.message); }
    if (e instanceof ScopeError) { TOK.scope = ''; store.set('showdown.token', TOK); setPlButton(); return plStatus(e.message, true); }
    if (fresh && S.playlist) drawPlMode('update');   // a retry finishes this playlist instead of making another
    plStatus((done ? `Saved ${done} of ${uris.length} songs, then this went wrong: ` : '') + e.message, true);
  } finally { saving = false; $('plGo').disabled = false; }
}

/* ================= share a top 10 picture ================= */
let shareBlob = null, shareUrl = '', shareRun = 0;
const SITE = location.host + location.pathname.replace(/index\.html$/, '').replace(/\/$/, '');
const topN = () => Math.min(10, S.order.length);
const shareName = () => `my-top-${topN()}-songs.png`;
const shareText = () => `My top ${topN()} songs, ranked on Song showdown: https://${SITE}/`;
const shStatus = (t, bad) => { $('shStatus').textContent = t; $('shStatus').className = 'status' + (bad ? ' bad' : ''); };
// Spotify's image server allows use in a canvas (CORS); a cover that won't load gets the colour tile instead.
const loadImg = src => new Promise(res => {
  if (!safeUrl(src)) return res(null);
  const im = new Image(), t = setTimeout(() => res(null), 6000);
  im.crossOrigin = 'anonymous';
  im.onload = () => { clearTimeout(t); res(im); };
  im.onerror = () => { clearTimeout(t); res(null); };
  im.src = src;
});
const clipText = (x, text, max) => {
  if (x.measureText(text).width <= max) return text;
  const ch = [...text]; while (ch.length && x.measureText(ch.join('') + '…').width > max) ch.pop();
  return ch.join('').trimEnd() + '…';
};
async function drawTopPicture(){
  const songs = S.order.slice(0, 10).map(id => S.items[id]), n = songs.length;
  const W = 1080, PAD = 72, ROW = 94, TOP = 296, H = TOP + n * ROW + 124, F = 'Archivo, system-ui, sans-serif';
  await Promise.all(['900 76px', '800 34px', '500 26px'].map(f => document.fonts?.load(`${f} Archivo`)?.catch(() => {})));
  const imgs = await Promise.all(songs.map(it => loadImg(it.img)));
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d'), box = (a, b, w, h, r) => { x.beginPath(); x.roundRect ? x.roundRect(a, b, w, h, r) : x.rect(a, b, w, h); };
  let g = x.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#2b1342'); g.addColorStop(1, '#12081a');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  g = x.createRadialGradient(W - 110, 40, 0, W - 110, 40, 640); g.addColorStop(0, 'rgba(255,106,69,.30)'); g.addColorStop(1, 'rgba(255,106,69,0)');
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = '#ff6a45'; x.font = `800 26px ${F}`; x.letterSpacing = '5px'; x.fillText('SONG SHOWDOWN', PAD, 108); x.letterSpacing = '0px';
  x.fillStyle = '#f6ecf9'; x.font = `900 76px ${F}`; x.fillText(n === 1 ? 'My top song' : `My top ${n} songs`, PAD, 192);
  x.fillStyle = '#b7a4bf'; x.font = `500 28px ${F}`; x.fillText(`Picked two at a time · ${new Date().toLocaleDateString(undefined, {dateStyle:'long'})}`, PAD, 242);
  songs.forEach((it, i) => {
    const cs = 74, cx = PAD + 78, cy = TOP + i * ROW, tx = cx + cs + 26, tw = W - PAD - tx;
    x.fillStyle = i < 3 ? '#ff6a45' : '#8f7a99'; x.font = `900 40px ${F}`; x.textAlign = 'right'; x.fillText(String(i + 1), PAD + 54, cy + 52); x.textAlign = 'left';
    x.save(); box(cx, cy, cs, cs, 12); x.clip();
    if (imgs[i]) x.drawImage(imgs[i], cx, cy, cs, cs);
    else {
      const h = hue(it.album || it.name), t = x.createLinearGradient(cx, cy, cx + cs, cy + cs);
      t.addColorStop(0, `hsl(${h} 75% 58%)`); t.addColorStop(1, `hsl(${(h + 70) % 360} 65% 32%)`);
      x.fillStyle = t; x.fillRect(cx, cy, cs, cs);
      x.fillStyle = 'rgba(255,255,255,.85)'; x.font = `900 36px ${F}`; x.textAlign = 'center'; x.fillText(firstChar(it), cx + cs / 2, cy + cs / 2 + 13); x.textAlign = 'left';
    }
    x.restore();
    x.fillStyle = '#f6ecf9'; x.font = `800 34px ${F}`; x.fillText(clipText(x, it.name, tw), tx, cy + 34);
    x.fillStyle = '#b7a4bf'; x.font = `500 26px ${F}`; x.fillText(clipText(x, it.artists, tw), tx, cy + 68);
  });
  x.fillStyle = 'rgba(255,255,255,.14)'; x.fillRect(PAD, H - 92, W - 2 * PAD, 2);
  x.fillStyle = '#b7a4bf'; x.font = `500 24px ${F}`; x.fillText('Rank your own songs', PAD, H - 44);
  x.fillStyle = '#f6ecf9'; x.font = `800 24px ${F}`; x.textAlign = 'right'; x.fillText(SITE, W - PAD, H - 44); x.textAlign = 'left';
  return new Promise(res => c.toBlob(res, 'image/png'));
}
async function openShare(){
  const n = topN(); if (!n) return snack('Rank a few songs first.');
  const run = ++shareRun, waiting = (S.job ? 1 : 0) + S.queue.length;
  $('shTitle').textContent = n === 1 ? 'Share your top song' : `Share your top ${n}`;
  $('shSub').textContent = waiting ? `${plural(waiting, 'song')} still waiting to be ranked, so this could change.` : 'Send it to friends or save the picture.';
  $('shShot').innerHTML = '';
  ['shGo', 'shCopy', 'shSave'].forEach(id => $(id).disabled = true);
  shStatus('Making your picture…');
  if (!$('share').open) $('share').showModal();
  let blob = null; try { blob = await drawTopPicture(); } catch {}
  if (run !== shareRun || !S) return;
  if (!blob) return shStatus('Couldn’t make the picture. Try again.', true);
  shareBlob = blob; URL.revokeObjectURL(shareUrl); shareUrl = URL.createObjectURL(blob);
  const img = new Image(); img.src = shareUrl;
  img.alt = `My top ${n} songs: ` + S.order.slice(0, n).map((id, i) => `${i + 1}. ${S.items[id].name} by ${S.items[id].artists}`).join('; ');
  $('shShot').append(img);
  let canShare = false; try { canShare = !!navigator.canShare?.({files:[new File([blob], shareName(), {type:'image/png'})]}); } catch {}
  $('shGo').hidden = !canShare;
  $('shCopy').hidden = !(window.ClipboardItem && navigator.clipboard?.write);
  ['shGo', 'shCopy', 'shSave'].forEach(id => $(id).disabled = false);
  shStatus('');
}

/* ================= events ================= */
$('presets').onclick = e => { const b = e.target.closest('[data-p]'); if (b) runSource(+b.dataset.p); };
$('sform').onsubmit = e => { e.preventDefault(); const q = $('q').value.trim(); if (q) search(q); };
$('res').addEventListener('click', e => { const b = e.target.closest('[data-add]'); if (b) { add(results[+b.dataset.add]); after(); } });
$('rank').onclick = e => { const b = e.target.closest('[data-del],[data-re]'); if (!b) return; if (b.dataset.del) removeItem(b.dataset.del); else rerankOne(b.dataset.re); };
$('wait').onclick = e => { const b = e.target.closest('[data-del]'); if (b) removeItem(b.dataset.del); };
$('filter').oninput = () => { shown = PAGE; drawRank(); };
$('rkNext').onclick = () => { shown += PAGE; drawRank(); };
$('rkAll').onclick = () => { shown = Infinity; drawRank(); };
$('warnBackup').onclick = () => $('export').click();
$('dcheck').onclick = startCheck;
$('savePl').onclick = () => openPlaylist();
$('shareBtn').onclick = openShare;
$('shClose').onclick = () => $('share').close();
$('shSave').onclick = () => { if (!shareBlob) return; const a = document.createElement('a'); a.href = shareUrl; a.download = shareName(); a.click(); };
$('shCopy').onclick = async () => {
  try { await navigator.clipboard.write([new ClipboardItem({'image/png':shareBlob})]); shStatus('Picture copied. Paste it into a chat or post.'); }
  catch { shStatus('Couldn’t copy it. Use Download instead.', true); }
};
$('shGo').onclick = async () => {
  try { await navigator.share({files:[new File([shareBlob], shareName(), {type:'image/png'})], text:shareText()}); }
  catch (e) { if (e.name !== 'AbortError') shStatus('Sharing didn’t work here. Use Download instead.', true); }
};
$('plForm').onsubmit = e => { e.preventDefault(); savePlaylist(); };
$('plCancel').onclick = () => { if (!saving) $('pl').close(); };
$('pl').addEventListener('cancel', e => { if (saving) e.preventDefault(); });
function twoTap(btn, fn){
  const label = btn.textContent; let armed = 0, t = 0;
  btn.onclick = () => {
    clearTimeout(t);
    if (Date.now() - armed > 4000) { armed = Date.now(); btn.textContent = 'Tap again to confirm'; t = setTimeout(() => btn.textContent = label, 4000); return; }
    armed = 0; btn.textContent = label; fn();
  };
}
twoTap($('rerank'), () => {
  if (count() < 2) return status('Add at least two songs first.', true);
  replaceAll(() => Object.assign(S, {order:[], queue:shuffle([...S.order, S.job?.id, ...S.queue].filter(Boolean)), job:null, check:null, picks:0}),
    'Starting your ranking over. Your songs are kept.');
  toStage();
});
twoTap($('clear'), () => { if (count()) replaceAll(() => { S = blank(); }, 'Removed all songs.'); });
$('copy').onclick = async e => {
  const txt = S.order.map((id, i) => `${i + 1}. ${S.items[id].name} — ${S.items[id].artists}`).join('\n');
  if (!txt) { e.target.textContent = 'Nothing ranked yet'; return setTimeout(() => e.target.textContent = 'Copy ranking', 1800); }
  try { await navigator.clipboard.writeText(txt); e.target.textContent = 'Copied'; } catch { e.target.textContent = 'Copy failed'; }
  setTimeout(() => e.target.textContent = 'Copy ranking', 1800);
};
$('export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(S)], {type:'application/json'}));
  a.download = 'song-showdown-backup.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('restore').onclick = () => $('import').click();
$('import').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let j;
  try { j = clean(JSON.parse(await f.text())); }
  catch { return status('That file isn’t a Song showdown backup. Nothing was changed.', true); }
  const got = Object.keys(j.items).length;
  if (!got) return status('That backup has no songs in it. Nothing was changed.', true);
  const k = KEY;
  const apply = () => { if (!S || KEY !== k) return; S = j; H = []; lastPlaced = null; ensureJob(); save(); draw(); status(`Backup restored: ${plural(got, 'song')}.`); };
  const now = count();
  if (!now) return apply();
  status(`This replaces your current ${plural(now, 'song')} with the ${got} in the backup.`, false, {label:'Replace them', fn:apply});
};
// Shortcuts avoid Space and the up/down arrows so the page still scrolls normally.
document.addEventListener('keydown', e => {
  if (!S || e.repeat || e.metaKey || e.ctrlKey || e.altKey || $('pl').open || $('share').open) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const k = e.key.toLowerCase();
  if (k === 'z') return undo();
  if (!pair) return;
  if (k === 'arrowleft' || k === '1') { e.preventDefault(); choose(0); }
  else if (k === 'arrowright' || k === '2') { e.preventDefault(); choose(1); }
  else if (k === 't' || k === '=') choose(null);
  else if (k === 's') later();
});
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);

/* ================= start ================= */
async function start(){
  if (!clientId()) return drawSetup();
  // Set when the user left for Spotify to allow playlists; finish that save when they come back.
  const pending = store.get('showdown.pending'); store.del('showdown.pending');
  let back = false, note = '';
  try { back = await handleRedirect(); }
  catch (e) {
    if (!TOK || !pending) return drawLogin(e.message);
    note = e.message === 'Login was cancelled.' ? 'Playlist not saved: Spotify’s permission wasn’t given.' : e.message;
  }
  if (!TOK) return drawLogin();
  try { ME = await api('/me'); }
  catch (e) { if (e instanceof NetError) return drawOffline(e.message); logout(); return drawLogin(e.message); }
  loadState();
  $('app').hidden = false;
  drawWho(); drawPresets(); draw();
  if (note) snack(note);
  if (back && pending?.user === ME.id && S.order.length) openPlaylist(pending.opts, granted(PL_SCOPES));
}
start();
}
