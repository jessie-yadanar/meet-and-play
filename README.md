# Meet & Play

Cute 2D multiplayer mini-games in ONE `index.html` file. Create a moonface avatar, see who's online, invite them, get dropped into 1 of 12 competitive mini-games. Win +10 pts, lose −10 (never below 0). Live leaderboard in the lobby.

No backend code of its own. Firebase Auth runs in the client; Realtime Database traffic is relayed through a small **Cloudflare Worker** (free tier) because some local ISPs block the RTDB domains (`*.firebasedatabase.app` / `*.firebaseio.com`) while Cloudflare and `*.googleapis.com` are reachable. The worker is a dumb relay: every request carries the end-user's own Firebase ID token, so the RTDB security rules stay the sole authority. Static hosting on **Vercel** (free tier).

## Files

| File | Purpose |
|---|---|
| `index.html` | The entire app: profile builder, lobby, invites, 12 games, netcode |
| `worker/` | Cloudflare Worker relaying RTDB REST + SSE (deploy with `npx wrangler deploy`) |
| `README.md` | This guide |

## 1. One-time Firebase setup (~3 minutes)

1. Go to https://console.firebase.google.com → **Add project** (any name, Analytics optional).
2. **Build → Realtime Database → Create Database** → location **Singapore (asia-southeast1)** → start in **test mode**.
3. **Build → Authentication → Get started → Anonymous** → enable → Save.
4. Project settings (gear) → **Your apps** → web icon `</>` → register app (no hosting needed) → copy the `firebaseConfig` object values.
5. Open `index.html`, find the CONFIG block right at the top of the `<script type="module">` section and paste your values over the `PASTE_*` placeholders (keep `databaseURL` — it appears after you created the Realtime Database; refresh the config panel if you don't see it).
6. Realtime Database → **Rules** tab → replace everything with:

```json
{
  "rules": {
    "users": {
      ".read": "auth != null",
      "$uid": { ".write": "auth != null && ($uid === auth.uid || !data.exists())" }
    },
    "invites":        { "$to": { ".read": true, ".write": true } },
    "inviteResults":  { "$from": { ".read": true, ".write": true } },
    "userPairs":      { "$uid": { ".read": true, ".write": "auth != null" } },
    "pairs":          { "$pid": { ".read": true, ".write": "auth != null" } }
  }
}
```

These are pragmatic MVP rules (any signed-in anon user can relay pair/game data; scores can only be changed by the owning device). Harden later if needed.

## 2. Deploy the relay worker (free Cloudflare account)

```bash
cd worker
npx wrangler login   # one-time, opens a browser
npx wrangler deploy
```

`wrangler deploy` prints the worker URL (like `https://meet-and-play-relay.<your-subdomain>.workers.dev`). Paste it into the `WORKER_URL` constant at the top of `index.html`'s script section, and add your deployed origin (e.g. `https://meet-and-play.vercel.app`) to `ALLOWED_ORIGINS` in `worker/wrangler.toml`, then `npx wrangler deploy` again.

## 3. Deploy to Vercel (free)

```bash
cd meet-and-play
npx vercel
```

First run asks you to log in (free account) and answer 3 prompts — defaults are fine. It prints a URL like `https://meet-and-play.vercel.app`. Every future `npx vercel` re-deploys. (GitHub-connected deploys work too: push this folder to a repo and import it at vercel.com/new.)

## 4. Test multiplayer locally / remotely

You never run a server yourself — test straight against the deployed URL:

1. Open the URL on **phone A** and **phone B** (any network, different devices or browsers). Private/incognito windows on one computer also work — they get separate profiles.
2. Each player enters a name, builds an avatar, taps **Create & Play**.
3. Player A sees Player B in the lobby (green FREE badge) and taps their card.
4. Player B accepts the invite modal → slot-machine spins → a random mini-game launches for both.
5. Finish the round → WIN/LOSE screen applies ±10 points → rematch or back to lobby. Check the leaderboard reorder.

Useful multiplayer test cases:
- Decline an invite → sender gets a declined toast.
- Close one phone's tab mid-game → after ~4s the other gets the win ("Partner disconnected").
- Lose at exactly 0 points → score stays 0, never negative.
- Clear browser storage/site data → your identity is gone; you create a fresh profile.

Note: opening several tabs in the SAME browser profile shares one localStorage identity — use incognito/profiles/devices for distinct players.

## The 12 mini-games

Quick Draw · Whack-a-Mole · Math Sprint · Color Trap · Memory Match · Simon Says · Bubble Pop · Tug of War · Traffic Crossing · Star Catcher · Flappy Duel · Ping Pong

All are one-finger touch playable, portrait-first, canvas-rendered, seeded so both players see identical layouts. Tap-based games arbitrate results server-side (Firebase transactions enforce +10/−10 with a 0 floor); physics games (Ping Pong, Flappy Duel, Traffic Crossing, Star Catcher) stream state between players with smoothing.

## Troubleshooting

- **"Firebase setup needed" overlay** — config still has `PASTE_*` values, or press "Preview without Firebase" to browse the UI offline.
- **Permission denied errors** — the Rules JSON from step 6 wasn't saved, or Anonymous auth isn't enabled.
- **Lobby empty** — open the site in a second browser context; presence requires another live session.
- **"nobody online" / stuck in preview mode** — if the worker is unreachable (wrong `WORKER_URL`, worker deleted, or its domain blocked), the app silently falls back to offline preview mode. Check the worker with `curl https://meet-and-play-relay.<subdomain>.workers.dev/` and redeploy if needed.
- **Latency** — the DB region matters; asia-southeast1 was chosen for South/Southeast Asia. Change region if your audience differs (recreate DB, update `RTDB_BASE` in `worker/wrangler.toml` and `databaseURL` in `index.html`).

Presence note: there is no `onDisconnect` over REST, so a player who closes their tab without leaving decays from the lobby within ~90 seconds (15 s heartbeat + 75 s freshness window). Mid-game, a crashed partner's win is claimed after their heartbeat goes stale (~25 s worst case).

Free tier limits (Spark plan): 100 simultaneous connections, 10 GB/month transfer — plenty for an MVP. Scaling past that is a paid-plan upgrade, not a code change.
