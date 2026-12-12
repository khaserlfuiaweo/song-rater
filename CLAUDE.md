# Song showdown

A website that ranks your Spotify songs. It shows two songs, you pick the one you
like more, and each song finds its place in your ranking.
Live at https://khaserlfuiaweo.github.io/song-rater/ (GitHub Pages, branch `main`).

The owner is new to coding. Explain changes in plain words, and show what changed
on screen rather than in code terms.

## How it's built

- Static site: `index.html`, `style.css`, `app.js`, `config.js`. No build step, no
  framework, no dependencies, no server. Keep it that way.
- `app.js` is one block. Sections, in order: helpers, Spotify login, Spotify data → songs,
  state, ranking, drawing, adding music, events, start.
- `config.js` holds the Spotify Client ID. It is not a secret. There is no client
  secret and there must never be one (the login uses PKCE).
- `.nojekyll` stops GitHub Pages from processing the files.

## Ranking model (app.js "state" and "ranking")

The ranking is binary insertion, not scores. State `S` (version 3):

- `items`: song id → song. `order`: ranked ids, best first. `queue`: ids waiting.
- `job`: the song being placed, which belongs between `order[lo]` and `order[hi]`
  and is being compared with `order[mid]`. `pickMid` jitters the middle (40–60%)
  so the same song isn't the yardstick every time.
- `check`: Double-check pass over neighbours (an insertion sort with adjacent
  comparisons). `f` is how far it got; `i` moves up while a song bubbles up.
- Every id is in exactly one of `order`, `job`, `queue`. `job` and `check` never
  exist together. Check these after any change to the ranking code.
- Changing `order` while a job or check runs must go through `takeFromOrder` /
  `putInOrder`, which keep `lo`, `hi`, `mid` and `f` pointing at the right songs.
- Undo uses in-memory snapshots (`snap`, `H`), not saved. Removing songs clears them.
- `busy` blocks input for 180 ms after a pick, so a double-click counts once.

## Data and safety

- Saved in localStorage as `showdown.v3.<spotify user id>`. Also `showdown.token`,
  `showdown.pkce`, `showdown.clientId`. Older `showdown.v2.*` (Elo) data is migrated
  by `clean()`.
- `save()` notices when the browser refuses to store the ranking (full or blocked)
  and shows the yellow warning bar until a save works again. Each song takes about
  350 characters, so a few thousand songs fit; don't add big fields per song.
- `drawRank()` skips work when nothing in the list changed (`rankKey`) and draws
  200 rows at a time. Keep it that way: it is what keeps picks fast with 5,000 songs.
- Everything loaded from storage or a backup file goes through `clean()`, which
  rebuilds and validates it. If you change the shape of `S`, bump `v` and teach
  `clean()` to convert the old shape.
- The share picture is drawn on a canvas (`drawTopPicture`). Covers load with
  `crossOrigin = 'anonymous'`: Spotify's image server allows it. Without that the
  canvas can't be exported.
- Spotify text goes into HTML only through `esc()`. URLs only through `safeUrl()`.
  Song ids in embed URLs only through `embedId()`.
- Keyboard shortcuts: ← → pick, T can't decide, S later, Z undo. Don't use Space
  or ↑ ↓: they scroll the page.

## Spotify rules (they bite)

- The app is on the Personal tier (called Development Mode before Dec 2026): the
  owner needs Premium, and only the owner plus 5 users added under User Management
  in the Spotify dashboard can log in.
- Since Feb 2026: `/search` returns at most 10 results, and playlists use new paths:
  create with `POST /me/playlists` (not `/users/{id}/playlists`), and add or replace
  songs with `POST` / `PUT /playlists/{id}/items` (not `/tracks`), 100 songs per
  request. Check the changelog at developer.spotify.com before adding endpoints:
  Spotify changed things again in March, May, July and December 2026.
- Redirect URIs must match exactly, including the trailing slash. Local ones must
  use `http://127.0.0.1:PORT/`, never `localhost`.
- Refresh tokens rotate (each works once), so `refresh()` is single-flight.
- Scopes: `SCOPES` at login. The playlist scopes (`PL_SCOPES`) are asked for only
  when someone first saves a playlist: `savePlaylist` stores what to save in
  `showdown.pending`, sends them to Spotify with `login(true)`, and `start()`
  finishes the save when they return. `TOK.scope` holds what Spotify granted.
  Asking for any other new scope means users have to log in again.

## Testing

`test/index.html` is the app with a fake Spotify (`test/mock.js`). No login needed.
See `test/README.md`. Logging in on the test page goes to `test/fake-login.html`:
`mock.js` sets `window.SHOWDOWN_TEST.authorize`, which `app.js` uses instead of
Spotify's login address. Fake playlists are in localStorage `mock.playlists`.

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Open http://127.0.0.1:8000/test/. The Fake Spotify box switches scenarios
(normal, empty, forbidden, offline, ratelimit, rotate, playlistfail) and resets test data.
The test page stores its data as `test:showdown.*`, apart from the real app's.

- After editing `index.html`, run `sh test/make-page.sh` to rebuild the test page.
- After a change: run the checks in `test/README.md`, at desktop width and at
  375 px wide, and look at the browser console for errors.
- The real Spotify login can't be tested here; say so when it matters.

## Shipping

Pushing to `main` publishes the site within about a minute. Ask the owner before
every push. Commit each working step with a message that says what changed for
the user.
