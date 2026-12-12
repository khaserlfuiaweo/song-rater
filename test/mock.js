// Fake Spotify for testing. Only test/index.html loads it; the real site never does.
// It replaces fetch() with made-up answers, so no Spotify account is needed.
// Pick a scenario in the box at the bottom left of the test page:
//   normal     50 top songs, 120 liked songs (one name tries to sneak in HTML)
//   empty      a brand-new account with no history
//   forbidden  account not added under User Management (403)
//   offline    no internet
//   ratelimit  Spotify says slow down (429)
//   rotate     refresh tokens can only be used once
(() => {
  // Keep test data apart from the real app's: both run on the same site, so they share localStorage.
  // Every "showdown.*" key the app reads or writes here becomes "test:showdown.*".
  const SP = Storage.prototype, get = SP.getItem, set = SP.setItem, del = SP.removeItem;
  const mapKey = k => String(k).startsWith('showdown.') ? 'test:' + k : k;
  SP.getItem = function(k){ return get.call(this, mapKey(k)); };
  SP.setItem = function(k, v){ return set.call(this, mapKey(k), v); };
  SP.removeItem = function(k){ return del.call(this, mapKey(k)); };
  // Log in with a fake token, so the test page skips the real Spotify login.
  if (!localStorage.getItem('showdown.token')) localStorage.setItem('showdown.token', JSON.stringify({access:'good0', refresh:'r0', exp:Date.now() + 3e6}));
  addEventListener('DOMContentLoaded', () => {
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:99;background:#fff;color:#111;border:2px solid #111;border-radius:10px;padding:6px 10px;font:13px system-ui;display:flex;gap:8px;align-items:center';
    box.innerHTML = '<b>Fake Spotify</b><select id="mockSc" aria-label="Test scenario" style="font:inherit;min-height:28px">' +
      ['normal','empty','forbidden','offline','ratelimit','rotate'].map(x => `<option${x === sc() ? ' selected' : ''}>${x}</option>`).join('') +
      '</select><button id="mockReset" style="all:revert;font:inherit;cursor:pointer">Reset test data</button>';
    document.body.append(box);
    box.querySelector('#mockSc').onchange = e => { localStorage.setItem('mock.scenario', e.target.value); location.reload(); };
    box.querySelector('#mockReset').onclick = () => { Object.keys(localStorage).filter(k => k.startsWith('test:showdown.')).forEach(k => localStorage.removeItem(k)); location.reload(); };
  });
  const sc = () => localStorage.getItem('mock.scenario') || 'normal';
  window.__calls = []; window.__refreshes = 0;
  const usedRefresh = new Set();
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
      return json({access_token:'good' + window.__refreshes, refresh_token:'r' + window.__refreshes, expires_in:3600});
    }
    const auth = (opt.headers || {}).Authorization || '';
    if (auth.endsWith('expired') || (window.__revoke && auth.endsWith(' ' + window.__revoke))) return json({error:{status:401}}, 401);
    if (sc() === 'forbidden') return json({error:{status:403, message:'User not registered in the Developer Dashboard'}}, 403);
    if (sc() === 'ratelimit') return json({error:{status:429}}, 429, {'Retry-After':'7'});
    const q = new URL(u).searchParams, o = +q.get('offset') || 0, path = new URL(u).pathname.replace('/v1', '');
    if (path === '/me') return json({id:'user1', display_name:'Test <b>User</b>'});
    if (sc() === 'empty' && path !== '/search') return json({items:[], total:0, next:null});
    if (path === '/me/top/tracks') return json({items:Array.from({length:50}, (_, k) => track(k + ({short_term:0, medium_term:10, long_term:30}[q.get('time_range')] || 0)))});
    if (path === '/me/tracks') return json(page(50, 120, o, i => ({track:track(i)})));
    if (path === '/me/albums') return json(page(50, 60, o, i => ({album:album(i)})));
    if (path === '/me/player/recently-played') return json({items:[{track:track(1)}, {track:null}, {track:{id:'ep1', type:'episode', name:'A podcast'}}, {track:{id:null, name:'Local file', is_local:true}}, {track:track(1)}, {track:{...track(2), id:'tr2-single', album:album(40)}}]});
    if (path === '/search') return json(q.get('type') === 'track' ? {tracks:{items:[track(200), track(201)]}} : {albums:{items:[album(300)]}});
    return json({}, 404);
  };
})();
