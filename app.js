{
/* ================= helpers ================= */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {
  get(k){ try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k,v){ try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k){ try { localStorage.removeItem(k); } catch {} }
};
const safeUrl = u => typeof u === 'string' && u.startsWith('https://') ? u : '';

/* ================= Spotify login (Authorization Code + PKCE) ================= */
const CFG = window.SHOWDOWN_CONFIG || {};
const REDIRECT = location.origin + location.pathname.replace(/index\.html$/, '');
const SCOPES = 'user-top-read user-library-read user-read-recently-played';
const clientId = () => String(CFG.clientId || store.get('showdown.clientId') || '').trim();
let TOK = store.get('showdown.token');

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const randStr = n => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a).slice(0, n); };

async function login(){
  const verifier = randStr(64), state = randStr(16);
  store.set('showdown.pkce', {verifier, state});
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const p = new URLSearchParams({response_type:'code', client_id:clientId(), scope:SCOPES,
    code_challenge_method:'S256', code_challenge:challenge, redirect_uri:REDIRECT, state});
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}
function logout(){ TOK = null; store.del('showdown.token'); ME = null; S = null; pair = null; results = []; for (const k in pages) delete pages[k]; }

class NetError extends Error {}
class AuthError extends Error {}
const net = (u, o) => fetch(u, o).catch(() => { throw new NetError('Can’t reach Spotify. Check your internet connection and try again.'); });

async function tokenRequest(body){
  const r = await net('https://accounts.spotify.com/api/token', {method:'POST',
    headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams(body)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error_description || j.error || 'Spotify login failed.');
  TOK = {access:j.access_token, refresh:j.refresh_token || TOK?.refresh, exp:Date.now() + (j.expires_in - 60) * 1000};
  store.set('showdown.token', TOK);
}
async function handleRedirect(){
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return;
  history.replaceState(null, '', REDIRECT);
  const saved = store.get('showdown.pkce'); store.del('showdown.pkce');
  if (q.get('error')) throw new Error(q.get('error') === 'access_denied' ? 'Login was cancelled.' : 'Spotify login failed: ' + q.get('error'));
  if (!saved || saved.state !== q.get('state')) throw new Error('That login link expired. Please log in again.');
  await tokenRequest({grant_type:'authorization_code', code:q.get('code'), redirect_uri:REDIRECT,
    client_id:clientId(), code_verifier:saved.verifier});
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
async function api(path, retry = true){
  if (!TOK) throw new AuthError('Please log in first.');
  if (Date.now() > TOK.exp) await refresh();
  const used = TOK.access;
  const r = await net('https://api.spotify.com/v1' + path, {headers:{Authorization:'Bearer ' + used}});
  if (r.status === 401 && retry) { if (TOK?.access === used) await refresh(); return api(path, false); }
  if (r.status === 401) { logout(); throw new AuthError('Your session ended. Please log in again.'); }
  if (r.status === 429) throw new Error(`Spotify asked us to slow down. Try again in ${r.headers.get('Retry-After') || 'a few'} seconds.`);
  if (r.status === 403) throw new AuthError('Spotify refused this account. While the app is in Development Mode, its owner has to add your Spotify account under User Management in the Spotify developer dashboard.');
  if (!r.ok) throw new Error('Spotify error ' + r.status + '. Try again in a moment.');
  return r.status === 204 ? null : r.json();
}

/* ================= Spotify data → items ================= */
const pickImg = imgs => { const s = (imgs || []).slice().sort((a,b) => (a.width||0) - (b.width||0)); return safeUrl((s.find(i => (i.width||0) >= 280) || s[s.length-1] || {}).url); };
const names = arr => (arr || []).map(a => a.name).join(', ');
const fromTrack = t => t && t.id && t.type !== 'episode' ? {id:t.id, name:t.name, artists:names(t.artists), album:t.album?.name || '',
  albumId:t.album?.id || '', img:pickImg(t.album?.images), url:safeUrl(t.external_urls?.spotify)} : null;
const fromAlbum = a => a && a.id ? {id:a.id, name:a.name, artists:names(a.artists), img:pickImg(a.images),
  url:safeUrl(a.external_urls?.spotify), year:(a.release_date || '').slice(0,4)} : null;

const pages = {};   // offset per paged source
const top = range => api(`/me/top/tracks?time_range=${range}&limit=50`).then(j => j.items);
const paged = async (key, path, map) => {
  const o = pages[key] || 0;
  const j = await api(`${path}${path.includes('?') ? '&' : '?'}limit=50&offset=${o}`);
  pages[key] = j.next ? o + 50 : 0;
  return {list:j.items.map(map), note:`${o+1}–${o+j.items.length} of ${j.total}.` + (j.next ? ' Click again for the next 50.' : ' That’s all of them.')};
};
const SOURCES = {
  track: [
    {label:'Top songs · last month', run:() => top('short_term').then(l => l.map(fromTrack))},
    {label:'Top songs · 6 months',   run:() => top('medium_term').then(l => l.map(fromTrack))},
    {label:'Top songs · all time',   run:() => top('long_term').then(l => l.map(fromTrack))},
    {label:'Liked songs', key:'liked', run:() => paged('liked', '/me/tracks', x => fromTrack(x.track))},
    {label:'Recently played',        run:() => api('/me/player/recently-played?limit=50').then(j => j.items.map(x => fromTrack(x.track)))}
  ],
  album: [
    {label:'Saved albums', key:'albums', run:() => paged('albums', '/me/albums', x => fromAlbum(x.album))},
    {label:'Albums from my top songs',  run:() => Promise.all(['short_term','medium_term','long_term'].map(top)).then(a => a.flat().map(t => fromAlbum(t.album)))},
    {label:'Albums from recently played', run:() => api('/me/player/recently-played?limit=50').then(j => j.items.map(x => fromAlbum(x.track?.album)))},
    {label:'Albums from my ranked songs', run:async () => Object.values(S.track.items).filter(t => t.albumId).map(t => ({id:t.albumId, name:t.album, artists:t.artists, img:t.img, url:'https://open.spotify.com/album/' + t.albumId}))}
  ]
};
const uniq = list => { const seen = new Set(); return list.filter(x => x && x.name && !seen.has(x.id) && seen.add(x.id)); };

/* ================= state ================= */
const blank = () => ({items:{}, hist:[], count:0});
let ME = null, S = null, KEY = '', pair = null, lastPair = '', results = [], confirmClear = 0;
const P = () => S[S.mode];
const list = () => Object.values(P().items);
// Rebuild state from untrusted JSON (localStorage or a backup file), dropping anything malformed.
function clean(j, keepHist){
  if (!j || j.v !== 2) throw new Error('not a backup');
  const out = {v:2, mode:j.mode === 'album' ? 'album' : 'track'};
  const num = (x, d) => Number.isFinite(x) ? x : d, cnt = x => Math.max(0, Math.floor(num(x, 0)));
  for (const m of ['track','album']) {
    const src = j[m] || {}, items = {};
    for (const x of Object.values(src.items || {})) {
      if (!x || typeof x.id !== 'string' || !x.id || typeof x.name !== 'string') continue;
      items[x.id] = {id:x.id, name:x.name, artists:String(x.artists || ''), album:String(x.album || ''), albumId:String(x.albumId || ''),
        img:safeUrl(x.img), url:safeUrl(x.url), year:String(x.year || ''), r:num(x.r, 1500), n:cnt(x.n), w:cnt(x.w), l:cnt(x.l)};
    }
    const hist = keepHist && Array.isArray(src.hist) ? src.hist.filter(h => h && items[h.a] && items[h.b] && Number.isFinite(h.ra) && Number.isFinite(h.rb)) : [];
    out[m] = {items, hist, count:cnt(src.count)};
  }
  return out;
}
function loadState(){
  KEY = 'showdown.v2.' + ME.id;
  try { S = clean(store.get(KEY), true); } catch { S = {v:2, mode:'track', track:blank(), album:blank()}; }
}
const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const keyOf = r => norm(r.name) + '|' + norm(r.artists);
// The same song often exists twice on Spotify (single and album release): treat same title + artists as one song.
const has = (r, keys) => P().items[r.id] || (S.mode === 'track' && (keys || new Set(list().map(keyOf))).has(keyOf(r)));
function save(){ S.t = Date.now(); store.set(KEY, S); }

/* ================= rating ================= */
const expect = (a,b) => 1 / (1 + 10 ** ((b - a) / 400));
const kOf = n => Math.max(16, 48 / (1 + n / 8));
let busy = false;
function choose(winner){
  if (!pair || busy) return;
  const [a,b] = pair, ea = expect(a.r, b.r);
  const sa = winner === 0 ? 1 : winner === 1 ? 0 : .5;
  P().hist.push({a:a.id, b:b.id, ra:a.r, rb:b.r, s:sa});
  if (P().hist.length > 40) P().hist.shift();
  a.r += kOf(a.n) * (sa - ea); b.r += kOf(b.n) * ((1 - sa) - (1 - ea));
  a.n++; b.n++;
  if (sa === 1) { a.w++; b.l++; } else if (sa === 0) { b.w++; a.l++; }
  P().count++;
  save();
  if (winner !== null) {
    busy = true;
    document.querySelectorAll('.card')[winner]?.classList.add('win');
    setTimeout(() => { busy = false; if (S) next(); }, 180);
  } else next();
}
function undo(){
  if (busy) return;
  const h = P().hist.pop(); if (!h) return;
  const a = P().items[h.a], b = P().items[h.b];
  if (a) { a.r = h.ra; a.n--; if (h.s === 1) a.w--; else if (h.s === 0) a.l--; }
  if (b) { b.r = h.rb; b.n--; if (h.s === 0) b.w--; else if (h.s === 1) b.l--; }
  P().count = Math.max(0, P().count - 1);
  save();
  pair = a && b ? [a,b] : null;
  draw();
}
function pickPair(){
  const L = list();
  if (L.length < 2) { pair = null; return; }
  const minN = Math.min(...L.map(x => x.n));
  const pool = L.filter(x => x.n <= minN + 1);
  const a = pool[Math.floor(Math.random() * pool.length)];
  const cands = L.filter(x => x !== a).map(x => ({x, score:Math.abs(x.r - a.r) + x.n * 6 + Math.random() * 120}))
    .sort((p,q) => p.score - q.score).slice(0, 4);
  let b = cands[Math.floor(Math.random() * cands.length)].x;
  if ([a.id,b.id].sort().join('|') === lastPair && cands.length > 1) b = cands.find(c => c.x !== b).x;
  lastPair = [a.id,b.id].sort().join('|');
  pair = Math.random() < .5 ? [a,b] : [b,a];
}
function next(){ if (busy) return; pickPair(); draw(); }
function removeItem(id){
  const it = P().items[id]; if (!it) return;
  const mode = S.mode;
  delete P().items[id];
  if (pair?.some(x => x.id === id)) pair = null;
  save(); draw();
  status(`Removed “${it.name}”.`, false, {label:'Undo', fn:() => { if (S && S[mode]) { S[mode].items[id] = it; save(); draw(); status('Put back.'); } }});
}

/* ================= drawing ================= */
function hue(s){ let h = 0; for (const c of String(s)) h = (h * 31 + c.codePointAt(0)) >>> 0; return h % 360; }
const tile = it => { const h = hue(it.album || it.name); return `background:linear-gradient(140deg,hsl(${h} 75% 58%),hsl(${(h+70)%360} 65% 32%))`; };
const letter = it => esc([...String(it.name).replace(/^[^\p{L}\p{N}]+/u, '')][0] || '♪');
const artIn = it => letter(it) + (safeUrl(it.img) ? `<img src="${esc(it.img)}" alt="" loading="lazy">` : '');
const word = () => S.mode === 'track' ? 'songs' : 'albums';
const subOf = it => S.mode === 'track' ? `${esc(it.artists)}${it.album ? ' · ' + esc(it.album) : ''}` : `${esc(it.artists)}${it.year ? ' · ' + esc(it.year) : ''}`;

function stageHtml(html){ $('stage').innerHTML = html; }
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
  $('app').hidden = true; $('seg').hidden = true; $('who').innerHTML = '';
  stageHtml(`<div class="empty"><h2>Can’t reach Spotify</h2><p>${esc(msg)}</p><button class="big" id="retry">Try again</button></div>`);
  $('retry').onclick = start;
}
function drawLogin(err){
  $('app').hidden = true; $('seg').hidden = true; $('who').innerHTML = '';
  stageHtml(`<div class="empty"><h2>Which songs are really your favourites?</h2>
    <p>Log in with Spotify, then pick the better of two, again and again. Every pick sharpens your personal ranking of songs and albums.</p>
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
    <div class="meta"><span>${it.n ? `${Math.round(it.r)} pts · ${it.w}–${it.l}` : 'New'}</span><kbd>${i ? '→' : '←'}</kbd></div>
  </button>
  <div class="links">${embedId(it.id) ? `<button class="lnk" data-listen="${i}">▶ Listen</button>` : ''}${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">Open in Spotify</a>` : ''}<button class="lnk" data-drop="${i}" title="Remove it from your ranking">Don’t know it</button></div></div>`;
}
let playing = -1;
function listen(i){
  const it = pair?.[i], box = $('player'); if (!it || !box) return;
  document.querySelectorAll('[data-listen]').forEach(b => b.textContent = '▶ Listen');
  if (playing === i) { playing = -1; box.innerHTML = ''; return; }
  playing = i;
  document.querySelector(`[data-listen="${i}"]`).textContent = '■ Close player';
  const type = S.mode === 'track' ? 'track' : 'album';
  box.innerHTML = `<iframe title="Spotify player for ${esc(it.name)}" src="https://open.spotify.com/embed/${type}/${embedId(it.id)}?utm_source=generator&theme=0" height="80" loading="lazy" allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"></iframe>`;
}
function drawStage(){
  const L = list();
  if (L.length < 2) {
    stageHtml(`<div class="empty"><h2>Let’s rank your ${word()}</h2>
      <p>Start with a batch from your Spotify, or add your own from the panel below.</p>
      <button class="big" id="quick">${S.mode === 'track' ? 'Add my top 50 songs' : 'Add my saved albums'}</button></div>`);
    $('quick').onclick = async e => {
      e.target.disabled = true; e.target.textContent = 'Loading…';
      // Try the best source first, then fall back (new accounts have no top songs yet).
      const order = S.mode === 'track' ? [1, 2, 0, 3, 4] : [0, 1, 2];
      try {
        for (const i of order) { const r = await SOURCES[S.mode][i].run(); uniq(r.list || r).forEach(add); if (list().length >= 2) break; }
        save();
        if (list().length >= 2) return next();
        stageHtml(`<div class="empty"><h2>Not enough to rank yet</h2><p>Spotify doesn’t have enough listening history or saved ${word()} for you yet. Search for ${word()} in the panel below and add at least two.</p></div>`);
        drawRank();
      } catch (err) {
        if (!S) return drawLogin(err.message);
        e.target.disabled = false; e.target.textContent = 'Try again'; status(err.message, true);
        e.target.insertAdjacentHTML('afterend', `<p class="err" style="margin-top:14px">${esc(err.message)}</p>`);
      }
    };
    return;
  }
  if (!pair || !P().items[pair[0].id] || !P().items[pair[1].id]) pickPair();
  const n = L.length, goal = Math.round(n * Math.log2(n) * 1.2), done = P().count, pct = Math.min(100, done / goal * 100);
  playing = -1;
  stageHtml(`<div class="duel">${cardHtml(pair[0],0)}<div class="vs">VS</div>${cardHtml(pair[1],1)}</div><div class="player" id="player"></div>
    <div class="acts"><button id="tie">Can’t decide <kbd>T</kbd></button><button id="skip">Skip <kbd>S</kbd></button><button id="undo" ${P().hist.length ? '' : 'disabled'}>Undo <kbd>Z</kbd></button></div>
    <div class="prog">${done} of about ${goal} picks for a solid ranking of ${n} ${word()}${pct >= 100 ? ' — done, but more picks keep sharpening it' : ''}<div class="bar"><i style="width:${pct}%"></i></div></div>`);
  document.querySelectorAll('.card').forEach(c => c.onclick = () => choose(+c.dataset.i));
  document.querySelectorAll('[data-listen]').forEach(b => b.onclick = () => listen(+b.dataset.listen));
  document.querySelectorAll('[data-drop]').forEach(b => b.onclick = () => { const it = pair?.[+b.dataset.drop]; if (it && !busy) removeItem(it.id); });
  $('tie').onclick = () => choose(null); $('skip').onclick = next; $('undo').onclick = undo;
}
function drawRank(){
  $('rkTitle').textContent = `Your ${word()}, ranked`;
  const L = list().sort((a,b) => b.r - a.r);
  const f = $('filter').value.trim().toLowerCase();
  const lo = Math.min(...L.map(x => x.r)), hi = Math.max(...L.map(x => x.r));
  $('rkSub').textContent = L.length ? `${L.length} ${word()}. Ones with only a few picks are still settling.` : `Nothing here yet. Add ${word()} from the panel.`;
  $('rank').innerHTML = L.map((it,i) => ({it,i}))
    .filter(({it}) => !f || (it.name + ' ' + it.artists + ' ' + (it.album || '')).toLowerCase().includes(f))
    .map(({it,i}) => {
      const w = hi > lo ? (it.r - lo) / (hi - lo) * 100 : 50, u = safeUrl(it.url);
      return `<li><span class="no">${i+1}</span><span class="mini" style="${tile(it)}" aria-hidden="true">${artIn(it)}</span>
        <span class="nm">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(it.name)}</a>` : esc(it.name)}<small>${subOf(it)}</small><span class="rbar"><i style="width:${Math.max(4,w)}%"></i></span></span>
        <span class="sc"><b>${Math.round(it.r)}</b>${it.w}–${it.l}${it.n < 3 ? ' · settling' : ''}<br><button class="x" data-del="${esc(it.id)}" aria-label="Remove ${esc(it.name)}">Remove</button></span></li>`;
    }).join('');
}
function drawPresets(){ $('presets').innerHTML = SOURCES[S.mode].map((s,i) => `<button data-p="${i}">${s.label}${s.key && pages[s.key] ? ' · next 50' : ''}</button>`).join(''); }
function drawRes(){
  const keys = new Set(list().map(keyOf)), added = r => has(r, keys), fresh = results.filter(r => !added(r));
  $('res').innerHTML = !results.length ? '' :
    `<div class="head"><span>${results.length} found</span>${fresh.length ? `<button id="addAll">Add all ${fresh.length}</button>` : '<span>All added</span>'}</div>` +
    results.map((r,i) => `<div class="r"><span class="mini" style="${tile(r)}" aria-hidden="true">${artIn(r)}</span><span class="nm">${esc(r.name)}<small>${esc(r.artists)}</small></span>${added(r) ? '<span class="sub" style="margin:0">Added</span>' : `<button data-add="${i}">Add</button>`}</div>`).join('');
  if ($('addAll')) $('addAll').onclick = () => { const n = fresh.filter(add).length; after(); status(`Added ${n} ${word()}.`); };
}
function drawWho(){
  $('who').innerHTML = `<span>${esc(ME.display_name || ME.id)}</span><button id="logout">Log out</button>`;
  $('logout').onclick = () => { logout(); status(''); drawLogin(); };
}
function draw(){
  $('mTrack').setAttribute('aria-pressed', S.mode === 'track');
  $('mAlbum').setAttribute('aria-pressed', S.mode === 'album');
  drawStage(); drawRank(); drawRes();
}

/* ================= adding music ================= */
function add(r){ if (!r || has(r)) return false; P().items[r.id] = {...r, r:1500, n:0, w:0, l:0}; return true; }
function after(){ save(); drawRes(); draw(); }
function status(t, bad, act){
  $('status').textContent = t; $('status').className = 'status' + (bad ? ' bad' : '');
  if (act) { const b = document.createElement('button'); b.className = 'lnk'; b.textContent = act.label; b.onclick = () => { b.remove(); act.fn(); }; $('status').append(' ', b); }
}
async function runSource(i){
  const src = SOURCES[S.mode][i];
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
    const j = await api(`/search?type=${S.mode}&limit=10&q=${encodeURIComponent(q)}`);
    results = uniq(S.mode === 'track' ? j.tracks.items.map(fromTrack) : j.albums.items.map(fromAlbum));
    status(results.length ? `Top ${results.length} matches.` : 'No matches.');
    drawRes();
  } catch (e) { if (!S) return drawLogin(e.message); status(e.message, true); }
}

/* ================= events ================= */
const setMode = m => { S.mode = m; pair = null; results = []; status(''); drawPresets(); save(); draw(); };
$('mTrack').onclick = () => setMode('track');
$('mAlbum').onclick = () => setMode('album');
$('presets').onclick = e => { const b = e.target.closest('[data-p]'); if (b) runSource(+b.dataset.p); };
$('sform').onsubmit = e => { e.preventDefault(); const q = $('q').value.trim(); if (q) search(q); };
$('res').addEventListener('click', e => { const b = e.target.closest('[data-add]'); if (b) { add(results[+b.dataset.add]); after(); } });
$('rank').onclick = e => { const b = e.target.closest('[data-del]'); if (b) removeItem(b.dataset.del); };
$('filter').oninput = drawRank;
$('reset').onclick = () => { list().forEach(x => Object.assign(x, {r:1500, n:0, w:0, l:0})); P().hist = []; P().count = 0; pair = null; save(); draw(); status('Scores reset. Your list is kept.'); };
$('clear').onclick = e => {
  if (Date.now() - confirmClear > 4000) { confirmClear = Date.now(); e.target.textContent = 'Tap again to remove all'; setTimeout(() => e.target.textContent = 'Remove all', 4000); return; }
  S[S.mode] = blank(); pair = null; e.target.textContent = 'Remove all'; save(); draw();
};
$('copy').onclick = async e => {
  const txt = list().sort((a,b) => b.r - a.r).map((x,i) => `${i+1}. ${x.name} — ${x.artists}`).join('\n');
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
  try { j = clean(JSON.parse(await f.text()), false); }
  catch { return status('That file isn’t a Song showdown backup. Nothing was changed.', true); }
  const apply = () => { S = j; pair = null; save(); drawPresets(); draw(); status(`Backup restored: ${Object.keys(j.track.items).length} songs, ${Object.keys(j.album.items).length} albums.`); };
  const now = Object.keys(S.track.items).length + Object.keys(S.album.items).length;
  if (!now) return apply();
  status(`This replaces your current ${Object.keys(S.track.items).length} songs and ${Object.keys(S.album.items).length} albums.`, false, {label:'Replace them', fn:apply});
};
// Shortcuts avoid Space and the up/down arrows so the page still scrolls normally.
document.addEventListener('keydown', e => {
  if (!S || !pair || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest?.('input, textarea, select, [contenteditable]')) return;
  const k = e.key.toLowerCase();
  if (k === 'arrowleft' || k === '1') { e.preventDefault(); choose(0); }
  else if (k === 'arrowright' || k === '2') { e.preventDefault(); choose(1); }
  else if (k === 't' || k === '=') choose(null);
  else if (k === 's') next();
  else if (k === 'z') undo();
});
document.addEventListener('error', e => { if (e.target.tagName === 'IMG') e.target.remove(); }, true);

/* ================= start ================= */
async function start(){
  if (!clientId()) return drawSetup();
  try { await handleRedirect(); } catch (e) { return drawLogin(e.message); }
  if (!TOK) return drawLogin();
  try { ME = await api('/me'); }
  catch (e) { if (e instanceof NetError) return drawOffline(e.message); logout(); return drawLogin(e.message); }
  loadState();
  $('app').hidden = false; $('seg').hidden = false;
  drawWho(); drawPresets(); draw();
}
start();
}
