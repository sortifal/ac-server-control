# AC Server Control

[![Build & publish Docker image](https://github.com/sortifal/ac-server-control/actions/workflows/docker.yml/badge.svg)](https://github.com/sortifal/ac-server-control/actions/workflows/docker.yml)

An admin dashboard for **AssettoServer** (AI traffic, Shutoko Revival Project) running under the **Pelican** "Assetto Corsa (Freeroam + AI)" egg. Admins sign in with the same Discord account they use on Pelican.

- **Overview:** server status, drivers online, CPU, memory, uptime, network, what's running now, a quick-switch grid to load another scenario, and recent activity
- **Scenarios:** create, edit, preview, import and apply map presets (track, time, WeatherFX weather, traffic, cars and skins)
- **Content:** upload maps and cars (zip, 7z, rar or an extracted folder); only the server files are installed on the AC server. Scan tracks and cars, and check AI splines
- **Activity:** audit log of every admin action
- **Diagnostics:** checks for Pelican, Discord and the AC server

No dependencies: just Node 18+.

## How it works

The app never runs AssettoServer itself. It uses the **Pelican Client API** to:

1. read `cfg/server_cfg.ini`, `cfg/extra_cfg.yml`, `cfg/entry_list.ini`
2. back them up to `cfg/webui-backup/`
3. write the new versions for the chosen scenario
4. send **restart** to the server

What a scenario changes:

| File | Keys written | Untouched |
|---|---|---|
| `server_cfg.ini` | `TRACK`, `CONFIG_TRACK`, `CARS`, `MAX_CLIENTS`, `SUN_ANGLE`, `TIME_OF_DAY_MULT`, `[WEATHER_0] GRAPHICS` (+ ambient temp) | name, ports, passwords, everything else |
| `extra_cfg.yml` | `EnableWeatherFx`, `EnableAi`, `AiParams.MaxAiTargetCount`, `AiParams.AiPerPlayerTargetCount`, `AiParams.TwoWayTraffic`, `AiParams.TrafficDensity` (only if already in your file), plus your per-scenario overrides | comments, plugins, plugin config blocks after `---`, all your other tuning |
| `entry_list.ini` | fully generated: player cars as `AI=none`, traffic cars as `AI=fixed` | — |

**Shutoko / csp tracks:** tracks in `content/tracks/csp/<name>` are detected automatically and written as `TRACK=csp/<version>/../<name>`. The version already in your config is kept. If your config has none, the "Default CSP version" setting is used.

Time uses AssettoServer's formula (`SUN_ANGLE = 16 × (hour − 13)`), so night times like 23:30 work with WeatherFX on.

## Install on Pelican (egg + Docker image), recommended

The egg runs the Docker image `ghcr.io/sortifal/ac-server-control:latest`, which GitHub Actions builds on every push. **To update, restart the server**: Wings pulls the newest image when it starts.

1. **Import the egg:** Pelican *Admin area → Eggs → Import*. Paste the URL below, or upload `egg/egg-ac-server-control.json`:
   `https://raw.githubusercontent.com/sortifal/ac-server-control/main/egg/egg-ac-server-control.json`
2. **Create a server** with that egg. One port (e.g. 8090), 256 MB RAM and 0.5 CPU are enough. For disk, allow the size of the biggest mod archive you'll upload (e.g. 2–4 GB); 512 MB is enough if you only upload extracted folders.
3. **Fill in the Startup variables.** The secret ones are hidden from regular users, so set them from *Admin area → Servers → (this server) → Startup*:
   - **Public URL:** e.g. `https://ac.example.com`
   - **Panel URL** and **AC server ID**
   - **Client API key** (`pacc_…`, *Account → API Keys*) and **Application API key** (`papp_…`, *Admin area → API Keys*, read access to Users + Servers)
   - **Discord client ID / secret:** the same app as your panel login. Add `<Public URL>/auth/discord/callback` to its redirects.
   - **AC HTTP URL:** `http://<node-ip>:8081`
4. **Start it.** The console shows `AC Server Control <version>` and then `listening on port …`.
5. **HTTPS:** point your domain at `http://<node-ip>:<port>` with your reverse proxy or a Cloudflare Tunnel, and keep **Behind reverse proxy = 1**.

Your scenarios, audit log and settings are stored in the server's `data/` folder, so they survive updates and reinstalls.

### Updating

| You want | Do this |
|---|---|
| The newest version | Restart the server in Pelican |
| A fixed version | Server *Startup → Docker image* → set e.g. `ghcr.io/sortifal/ac-server-control:1.1` (allowed if you add it to the egg's image list) |
| The egg's new variables | Re-import the egg (Pelican can also use the egg's update URL) |

The running version is shown at the bottom of the sidebar.

## Run with Docker (without Pelican's egg)

```bash
cp .env.example .env   # fill it in
docker compose up -d   # uses ghcr.io/sortifal/ac-server-control:latest
docker compose pull && docker compose up -d   # update
```

## Releasing (maintainers)

- Every push to `main` publishes `:latest` and `:sha-<commit>`.
- A tag `v1.2.0` publishes `:1.2.0` and `:1.2`: `git tag v1.2.0 && git push --tags`
- After the **first** build, open the package on GitHub (*Profile → Packages → ac-server-control → Package settings*) and set its visibility to **Public**, so Wings can pull it without credentials.
- The egg is generated: `python3 tools/build-egg.py`

**Cars without data.acd** (shipped with an unpacked `data/` folder, e.g. "track builds"): the panel packs `data.acd` itself, like Content Manager's *Pack data*, so AssettoServer can check the car. The same `data.acd` goes into the Content Manager download. Drivers who installed the car by hand need that `data.acd` in their car folder too, or the server rejects them for a checksum mismatch.

## Scenario settings

Besides track, time, weather and cars, each scenario has **More settings** (all optional, empty = keep what `server_cfg.ini` has):

- **Difficulty and assists:** ABS, traction control, stability control, auto clutch, tyre blankets (warm tyres), virtual mirror. Presets: Casual, Realistic, Hardcore.
- **Realism:** damage, fuel use, tyre wear, wheels allowed off track, ballast, allowed tyres.
- **Track grip** (dynamic track): start grip, randomness, grip kept between sessions, laps per +1%. Presets from Optimum to Dusty.
- **Temperature and wind:** road vs air, variations, wind speed and direction.
- **Sessions:** practice, qualifying and race on/off with their length and joining rules, loop, pickup mode, jump-start rule, pit window, reverse grid…
- **Server rules:** vote quorums, vote duration, what happens to kicked players, contact limit.

## Content Manager downloads (S3 bucket)

Players who don't have a car or track get a **Download** button in Content Manager when the server publishes links in `cfg/cm_content/content.json`. The panel does it for you when an S3 bucket is configured (RustFS, MinIO, Garage, AWS…):

1. Create a bucket that allows **anonymous download** (public read) and an access key that can write to it.
2. In the panel's Startup variables set **S3 endpoint** (e.g. `https://s3.example.com`), **S3 bucket**, **S3 access key**, **S3 secret key**, and if players reach the bucket through another address, **S3 public URL**. Optional: **S3 folder**.
3. Restart the panel and run **Healthcheck**: it writes a test file, downloads it anonymously through the public URL and deletes it.

From then on, every car and track you upload is also zipped as a normal mod download (`<folder>/cars/<car>.zip`, `<folder>/tracks/<track>.zip`, the mod folder inside) and its link written to `content.json`:

- **Cars:** every published car is listed.
- **Track:** only the track the server runs. It is rewritten on every scenario apply. A track link you wrote by hand is kept and comes back when you switch to that track again.
- **Version:** taken from the mod's `ui_car.json` / `ui_track.json`. Players who already have the same mod aren't asked to download it again.
- **Folder uploads** send the whole folder (not just server files) while this is on, since the client needs everything.
- Published items show a **CM** badge in Content. Entries you add to `content.json` yourself are kept.

AssettoServer reads `content.json` when it starts: links from an upload are live after the next restart (applying a scenario restarts it).

## Leaderboard (second egg)

`AC Leaderboard` is a separate, public page with the best lap per driver for every track and layout. Laps are stored in the leaderboard server's `data/` folder, so they survive restarts, updates and track changes. It runs `ghcr.io/sortifal/ac-leaderboard:latest`.

**How it gets lap times:** it reads the AC server's live console through Pelican (the same console you see in the panel): AssettoServer logs every lap (`Lap completed by NAME, N cuts, laptime MS`) and every driver join (with Steam ID and car). The current track comes from the AC server's `server_cfg.ini`, re-read whenever the server starts. The UDP plugin interface is also supported as a second source; a lap seen by both is counted once. Only clean laps (no cuts, longer than the minimum) are ranked; the rest are kept and shown as not ranked.

**Setup**

1. **Import** `egg/egg-ac-leaderboard.json` (or its raw GitHub URL) in *Admin area → Eggs*.
2. **Create a server** with it: one port (e.g. 8090), 128 MB RAM, 256 MB disk. That one port carries both the web page (TCP) and the lap data (UDP).
3. **Point it at the AC server:** in the leaderboard server's Startup variables set **Panel URL**, **AC server ID** and **Client API key** (the same `pacc_` key as the panel). That's all it needs; the console line `Reading the AC server console through Pelican` confirms it.
4. **Official route, the AC server sends laps itself (UDP plugin):** in the AC Server Control server's Startup variables (on every apply the panel then writes `UDP_PLUGIN_ADDRESS`, `UDP_PLUGIN_LOCAL_PORT` (11000 if empty/0) and AssettoServer's `EnableLegacyPluginInterface: true`, which AssettoServer needs before it sends anything):
   - **Leaderboard UDP address:** `<node-ip>:<leaderboard port>`, e.g. `86.221.219.158:8090`
   - **Leaderboard URL:** the leaderboard's public address, linked in the panel's sidebar
   - *Optional:* **AC plugin local port**. Add a spare allocation to the AC server (e.g. 9700) and put that port here, and `<node-ip>:9700` in the leaderboard's **AC server plugin address**. This lets the leaderboard identify drivers who were already connected when it started; without it, their laps are kept but not ranked until they rejoin.
5. Restart the panel and **apply a scenario** (this writes `UDP_PLUGIN_ADDRESS` / `UDP_PLUGIN_LOCAL_PORT` into `server_cfg.ini` and restarts the AC server).
6. Drive a lap. The leaderboard's console logs every lap it receives, and the page's sidebar shows a green dot while data is coming in.

**Admin:** set **Admin password** on the leaderboard server, then use *admin* at the bottom of the page to remove a lap that shouldn't count.

## Admin login (Discord, through Pelican)

Admins click **Sign in with Discord**, which is the same login as your Pelican panel. The web UI then asks Pelican whether that person may get in:

1. Discord returns the user's Discord ID and verified e-mail.
2. Using the Pelican **Application API**, the app finds the Pelican user. It matches the linked Discord account first, then the e-mail.
3. Access is granted to **Pelican root admins**, the **server owner**, and **subusers** of the AC server who have the `control.restart` permission (change it with `ADMIN_REQUIRED_PERMISSION`).
4. Access is re-checked every 10 minutes. Remove someone as a subuser in Pelican and they are logged out of the web UI too.

Every admin action is logged under "Admin activity" with the Discord and Pelican name: logins, applies, power actions, scenario edits and settings changes.

**Setup**

- **Discord app:** go to discord.com/developers → *OAuth2*. Add the redirect `https://<your web UI>/auth/discord/callback`. You can reuse the Discord app Pelican already uses, just add this redirect.
- **Pelican Application API key:** in the Pelican *Admin area → API Keys*, create a key with **read** access to *Users* and *Servers*.
- Fill `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `PUBLIC_URL` and `PELICAN_APP_API_KEY` in `.env`.
- Leave `ADMIN_PASSWORD` empty so only Discord works, or set it as an emergency fallback.
- If a Pelican user's e-mail differs from their Discord e-mail and the link isn't visible through the API, add their Discord ID to `ADMIN_DISCORD_IDS`.

Every page requires login.

## Things to check on your AC server's egg

- **Startup variables.** Some AC eggs rewrite `server_cfg.ini` from startup variables on every start. `MAX_CLIENTS` is kept in sync automatically when a scenario is applied, as long as it's user-editable in the egg. Diagnostics flags any other variable that could overwrite the scenario (track, cars, time, weather).
- **Content.** Every car and track used must exist on the server under `content/`, including Shutoko's `ai/fast_lane.aip`. Players also need the same mods plus CSP.
- **Pit boxes.** Player slots plus traffic slots must fit within the track's pit count. Shutoko has plenty.

## Running without Pelican

Leave `PELICAN_URL` empty and set `LOCAL_SERVER_DIR=/path/to/AssettoServer`, plus `LOCAL_RESTART_CMD` (e.g. `systemctl restart assettoserver`). The command receives `AC_SIGNAL=start|stop|restart|kill`.

## Files

```
server.js          HTTP server, API, login, apply logic
lib/backends.js    Pelican Client API + local folder backends
lib/acconfig.js    INI/YAML patchers, entry list generator, validation
lib/content.js     scans content/tracks + content/cars, finds AI splines
lib/store.js       data/state.json (scenarios, history, audit log, settings)
public/            admin dashboard (SRT-B&W design system in public/srtbw/)
docker/            image entrypoint (Pelican/Wings compatible)
egg/               Pelican eggs (generated by tools/build-egg*.py)
leaderboard/       AC Leaderboard (second image, UDP plugin listener + public page)
.github/workflows/ image build → ghcr.io
```
