// Fake Spotify for testing. Only test/index.html loads it; the real site never does.
// It replaces fetch() with made-up answers, so no Spotify account is needed.
// Pick a scenario in the box at the bottom left of the test page:
//   normal     50 top songs, 120 liked songs (one name tries to sneak in HTML)
//   empty      a brand-new account with no history
//   forbidden  account not added under User Management (403)
//   offline    no internet
//   ratelimit  Spotify says slow down (429)
//   rotate     refresh tokens can only be used once
//   playlistfail  saving a playlist fails after the first 100 songs
//   storagefull   the browser refuses to save the ranking (as when storage is full)
// Logging in goes to test/fake-login.html instead of Spotify. Fake playlists are kept in
// localStorage "mock.playlists"; open the browser console and run __playlists() to see them.
(() => {
  window.SHOWDOWN_TEST = {authorize:'fake-login.html'};
  // Keep test data apart from the real app's: both run on the same site, so they share localStorage.
  // Every "showdown.*" key the app reads or writes here becomes "test:showdown.*".
  const SP = Storage.prototype, get = SP.getItem, set = SP.setItem, del = SP.removeItem;
  const mapKey = k => String(k).startsWith('showdown.') ? 'test:' + k : k;
  SP.getItem = function(k){ return get.call(this, mapKey(k)); };
  SP.setItem = function(k, v){
    if (String(k).startsWith('showdown.v3') && get.call(this, 'mock.scenario') === 'storagefull') throw new DOMException('Storage is full', 'QuotaExceededError');
    return set.call(this, mapKey(k), v);
  };
  SP.removeItem = function(k){ return del.call(this, mapKey(k)); };
  // Log in with a fake token, so the test page skips the real Spotify login.
  if (!localStorage.getItem('showdown.token')) localStorage.setItem('showdown.token', JSON.stringify({access:'good0', refresh:'r0', exp:Date.now() + 3e6}));
  addEventListener('DOMContentLoaded', () => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:99;background:#fff;color:#111;border:2px solid #111;border-radius:10px;padding:6px 10px;font:13px system-ui;display:flex;gap:8px;align-items:center';
    box.innerHTML = '<b>Fake Spotify</b><select id="mockSc" aria-label="Test scenario" style="font:inherit;min-height:28px">' +
      ['normal','empty','forbidden','offline','ratelimit','rotate','playlistfail','storagefull'].map(x => `<option${x === sc() ? ' selected' : ''}>${x}</option>`).join('') +
      '</select><button id="mockReset" style="all:revert;font:inherit;cursor:pointer">Reset test data</button>';
    document.body.append(box);
    box.querySelector('#mockSc').onchange = e => { localStorage.setItem('mock.scenario', e.target.value); location.reload(); };
    box.querySelector('#mockReset').onclick = () => { Object.keys(localStorage).filter(k => k.startsWith('test:showdown.') || k.startsWith('mock.p') || k === 'mock.scopes').forEach(k => localStorage.removeItem(k)); location.reload(); };
  });
  const sc = () => localStorage.getItem('mock.scenario') || 'normal';
  window.__calls = []; window.__refreshes = 0;
  const usedRefresh = new Set();
  // Which permissions each fake token has. Tokens not listed have the basic ones.
  const BASIC = 'user-top-read user-library-read user-read-recently-played';
  const load = k => JSON.parse(localStorage.getItem(k) || '{}'), keep = (k, v) => localStorage.setItem(k, JSON.stringify(v));
  const scopeOf = t => load('mock.scopes')[t] || BASIC;
  const lists = () => load('mock.playlists');
  window.__playlists = lists;
  const rnd = () => Math.random().toString(36).slice(2, 10);
  const H = ['9836d828dd40d7260d9b8a52','119fe70df002dbf3bef4dbb6','96497ad8dc309ae814384719','07290e75d8e12993cdd59415','a66a978c23af9ae84306ef48','3698a36d97271b8273e44262','f1b47b9d35d25234aa8a463c','489b542a70f976d6a6d4a214'];
  const album = i => ({id:'al'+i, name:'Album '+i, type:'album', artists:[{name:'Artist '+(i%7)}], release_date:(2000+i%25)+'-01-01',
    external_urls:{spotify:'https://open.spotify.com/album/al'+i},
    images: i < H.length ? [{url:'https://i.scdn.co/image/ab67616d00004851'+H[i],width:64,height:64},{url:'https://i.scdn.co/image/ab67616d00001e02'+H[i],width:300,height:300},{url:'https://i.scdn.co/image/ab67616d0000b273'+H[i],width:640,height:640}] : []});
  const track = i => ({id:i === 0 ? '02c6TSxDSThS07YCR9xJcv' : 'tr'+i, type:'track', name:i === 3 ? '<img src=x onerror=alert(1)> Song '+i : 'Song '+i, artists:[{name:'Artist '+(i%7)}],
    external_urls:{spotify:'https://open.spotify.com/track/tr'+i}, album:album(i%12)});
  const json = (b, status = 200, headers = {}) => new Response(JSON.stringify(b), {status, headers:{'Content-Type':'application/json', ...headers}});
  const page = (n, total, o, mk) => ({items:Array.from({length:Math.max(0, Math.min(n, total - o))}, (_, k) => mk(o + k)), total, next: o + n < total ? 'x' : null});
  window.fetch = async (u, opt = {}) => {
    u = String(u); window.__calls.push(u);
    await new Promise(r => setTimeout(r, 30));
    if (sc() === 'offline') throw new TypeError('Failed to fetch');
    if (u.includes('/api/token')) {
      window.__refreshes++;
      const body = new URLSearchParams(opt.body);
      if (body.get('grant_type') === 'refresh_token') {
        const rt = body.get('refresh_token');
        if (sc() === 'rotate' && usedRefresh.has(rt)) return json({error:'invalid_grant', error_description:'Refresh token revoked'}, 400);
        usedRefresh.add(rt);
      }
      const code = body.get('code') || '';
      const scope = code.startsWith('fake:') ? code.slice(5) : scopeOf(body.get('refresh_token'));
      const access = 'good' + window.__refreshes + '-' + rnd(), refresh = 'r' + window.__refreshes + '-' + rnd();
      keep('mock.scopes', {...load('mock.scopes'), [access]:scope, [refresh]:scope});
      return json({access_token:access, refresh_token:refresh, expires_in:3600, scope});
    }
    const auth = (opt.headers || {}).Authorization || '', token = auth.replace('Bearer ', '');
    if (auth.endsWith('expired') || (window.__revoke && auth.endsWith(' ' + window.__revoke))) return json({error:{status:401}}, 401);
    if (sc() === 'forbidden') return json({error:{status:403, message:'User not registered in the Developer Dashboard'}}, 403);
    if (sc() === 'ratelimit') return json({error:{status:429}}, 429, {'Retry-After':'7'});
    const q = new URL(u).searchParams, o = +q.get('offset') || 0, path = new URL(u).pathname.replace('/v1', '');
    if (path === '/me') return json({id:'user1', display_name:'Test <b>User</b>'});
    // Playlists (February 2026 endpoints)
    const method = opt.method || 'GET', body = opt.body ? JSON.parse(opt.body) : {}, has = x => scopeOf(token).split(' ').includes(x);
    const pm = path.match(/^\/playlists\/([^/]+)(\/items)?$/);
    if ((path === '/me/playlists' && method === 'POST') || (pm && method !== 'GET')) {
      const pub = pm ? lists()[pm[1]]?.public : body.public !== false;
      if (!has('playlist-modify-private') || (pub && !has('playlist-modify-public'))) return json({error:{status:403, message:'Insufficient client scope'}}, 403);
    }
    if (path === '/me/playlists' && method === 'POST') {
      if (!body.name) return json({error:{status:400, message:'Missing name'}}, 400);
      const id = 'pl' + rnd(), all = lists();
      all[id] = {name:body.name, public:body.public !== false, description:body.description || '', items:[], requests:[]};
      keep('mock.playlists', all);
      return json({id, name:body.name, external_urls:{spotify:'https://open.spotify.com/playlist/' + id}}, 201);
    }
    if (pm) {
      const all = lists(), pl = all[pm[1]];
      if (!pl) return json({error:{status:404, message:'Not found.'}}, 404);
      if (!pm[2] && method === 'PUT') { Object.assign(pl, {name:body.name ?? pl.name, public:body.public ?? pl.public, description:body.description ?? pl.description}); keep('mock.playlists', all); return new Response('', {status:200}); }
      if (pm[2] && (method === 'POST' || method === 'PUT')) {
        const uris = body.uris || [];
        if (!uris.length || uris.length > 100) return json({error:{status:400, message:'Between 1 and 100 uris'}}, 400);
        if (sc() === 'playlistfail' && pl.requests.length >= 1) return json({error:{status:500}}, 500);
        pl.requests.push(method + ' ' + uris.length);
        pl.items = method === 'PUT' ? uris.slice() : pl.items.concat(uris);
        keep('mock.playlists', all);
        return json({snapshot_id:rnd()}, method === 'POST' ? 201 : 200);
      }
    }
    if (sc() === 'empty' && path !== '/search') return json({items:[], total:0, next:null});
    if (path === '/me/top/tracks') return json({items:Array.from({length:50}, (_, k) => track(k + ({short_term:0, medium_term:10, long_term:30}[q.get('time_range')] || 0)))});
    if (path === '/me/tracks') return json(page(50, 120, o, i => ({track:track(i)})));
    if (path === '/me/albums') return json(page(50, 60, o, i => ({album:album(i)})));
    if (path === '/me/player/recently-played') return json({items:[{track:track(1)}, {track:null}, {track:{id:'ep1', type:'episode', name:'A podcast'}}, {track:{id:null, name:'Local file', is_local:true}}, {track:track(1)}, {track:{...track(2), id:'tr2-single', album:album(40)}}]});
    if (path === '/search') return json(q.get('type') === 'track' ? {tracks:{items:[track(200), track(201)]}} : {albums:{items:[album(300)]}});
    return json({}, 404);
  };
})();
