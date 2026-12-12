# Test page

`test/index.html` is the real app with a fake Spotify (`mock.js`) plugged in.
It needs no Spotify account and no login, so you can try every screen safely.

## Run it

From the main folder:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open <http://127.0.0.1:8000/test/>.

Use the **Fake Spotify** box at the bottom left to switch scenarios
(empty account, offline, rate limit and so on) or to reset the test data.

Logging in, and allowing playlists the first time you save one, goes to a fake
Spotify login page with **Agree** and **Cancel**. Saved playlists stay in the
browser: to see them, open the browser console and run `__playlists()`.
The `playlistfail` scenario makes a save fail after the first 100 songs.
The `storagefull` scenario makes the browser refuse to save the ranking: the
yellow warning bar should appear, and go away when you switch back to `normal`
and make another pick.

## After changing index.html

The test page is a copy of `index.html`. Rebuild it:

```bash
sh test/make-page.sh
```

Changes to `app.js` and `style.css` need nothing: the test page uses the real files.

## What to try after a change

- Rank a few songs with clicks and with the arrow keys; double-click a card (it should count once).
- Undo, Can't decide, Later, Re-rank, Remove and its Undo.
- Save as playlist: the first save (Agree and Cancel), saving again (it should
  update the same playlist), and more than 100 songs.
- Share top 10: the picture shows covers and trims long names; with fewer than
  10 songs ranked it says top 3, top 5 and so on.
- Reload in the middle of ranking: it should carry on where you left off.
- Each scenario in the Fake Spotify box shows a clear message, not a blank screen.
- A phone-sized window has no sideways scrolling.
