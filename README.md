# Song showdown

Rank your Spotify songs by picking the better of two.

## How the ranking works

Your ranking is a plain ordered list. Each new song is slotted into it by
binary insertion: it's compared with a song near the middle of the list, then
near the middle of the half it belongs in, and so on until its spot is found.

- Placing a song into a list of 50 takes at most 6 picks; into 100, 7.
  Ranking 50 songs from scratch takes at most about 240 picks.
- No pick is wasted on a question your earlier answers already settle.
- Adding songs later costs a few picks each, with no starting over.
- **Can't decide** places the song right below the one it was compared with.
- **Double-check** walks down the list comparing neighbours and moves a song up
  for as long as you prefer it, fixing the odd misclick.
- **Re-rank** on any song places it again with fresh picks.
- **Save as playlist** puts your ranking (all of it, or your top 10, 25, 50 or
  100) in a Spotify playlist, best first. Saving again updates the same playlist.
- **Share top 10** makes a picture of your top 10 with their covers. On a phone it
  opens the share menu; on a computer you can copy or download it.

It's a static site (HTML, CSS, JavaScript) with no server. You log in with Spotify
using the Authorization Code + PKCE flow, so no client secret is needed. Rankings
are saved in your browser's localStorage, and you can back them up to a file.

## Set up

1. **Create a Spotify app.** Go to <https://developer.spotify.com/dashboard>,
   click *Create app*, and tick **Web API**.
2. **Add the redirect URI.** In the app's settings, add your site's address
   exactly as it will be served, including the trailing slash:
   - GitHub Pages: `https://<your-username>.github.io/<repo-name>/`
   - Local testing: `http://127.0.0.1:8000/` (Spotify doesn't allow `localhost`)
3. **Add the Client ID.** Copy it into `config.js`. A Client ID isn't a secret,
   so it's fine to commit. If you leave it empty, the site asks for it in the browser.
4. **Add the people who will use it.** In the app's *User Management*, add each
   person's name and Spotify email.

### Spotify's Development Mode limits

New Spotify apps start in Development Mode. In that mode:

- the app owner needs **Spotify Premium**
- only the owner plus **5 other users**, added by hand in User Management, can log in.
  Anyone else gets an error after logging in.

To open the app to everyone, Spotify must approve it for Extended Quota Mode,
which it only grants to established businesses.

## Run locally

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Then open <http://127.0.0.1:8000/>.

## Deploy to GitHub Pages

Push this folder to a GitHub repository. Then go to *Settings → Pages* and set
the source to **Deploy from a branch**, using `main` and the `/ (root)` folder.

## Spotify data it reads

It asks for the scopes `user-top-read`, `user-library-read` and
`user-read-recently-played` at login. The first time someone saves a playlist,
Spotify also asks them to allow `playlist-modify-private` and
`playlist-modify-public`. It uses these endpoints:

- top tracks: `/me/top/tracks`
- liked songs: `/me/tracks`
- recently played: `/me/player/recently-played`
- search: `/search`
- playlists: `POST /me/playlists`, `PUT /playlists/{id}`, and
  `POST` / `PUT /playlists/{id}/items`
