# Song showdown

Rank your Spotify songs and albums by picking the better of two, over and over.
Each pick updates an Elo rating, and your ranking sorts itself as you go.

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
`user-read-recently-played`, and uses these endpoints:

- top tracks: `/me/top/tracks`
- liked songs: `/me/tracks`
- saved albums: `/me/albums`
- recently played: `/me/player/recently-played`
- search: `/search`
