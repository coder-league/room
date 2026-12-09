# room

One controller for the bedroom.

- **hub/**: runs on the PC. Serves the app, talks to Home Assistant and Spotify, opens sites on the monitor, moves the mouse and types.
- **web/**: the app (phone and iPad), the monitor screens (`/tv`) and the bedside lyrics page (`/lyrics`).
- The phone app is built by GitHub on every push. Download `room.apk` from the latest release.

## Set up the PC (once)

1. Install Node.js LTS from nodejs.org.
2. Download this repo (green Code button, Download ZIP) and unzip it to `C:\room`.
3. Double click `start-hub.cmd`. The first run installs what it needs and makes `hub\config.json`.
4. In Home Assistant: your profile, Security, Long-lived access tokens, Create. Paste it into `hub\config.json` as `token`.
5. In the Spotify developer dashboard, open your app, Edit, add this redirect URI and save:
   `http://127.0.0.1:8787/spotify/callback`
6. Close the hub window and start it again. Then on the PC open `http://127.0.0.1:8787/spotify/login`.
7. Allow Node through Windows Firewall on private networks when asked.

**Start with Windows:** press Win+R, type `shell:startup`, and put a shortcut to `start-hub-hidden.vbs` there.

**Light names:** the hub window lists every light it found. To rename or reorder, fill `lights` in `hub\config.json`:

```json
"lights": [
  { "entity": "light.xxxx", "name": "table" },
  { "entity": "light.xxxx", "name": "workbench" },
  { "entity": "switch.xxxx", "name": "table lamp" },
  { "entity": "switch.xxxx", "name": "small lamp" }
]
```

## Phone

Install `room.apk` from the latest release. Type the PC address the hub window shows next to `app`.
Long press the clock to change it later.

## iPad

Open the `app` address in Safari, Share, Add to Home Screen.

## Bedside iPad

Open the `lyrics` address the hub window shows. It then follows the bedside settings in the app.
The old Vercel version keeps working on its own if the PC is off.

## Monitor

The hub opens the launcher full screen on start. Sites open in the same window, so Netflix stays signed in.
After 3 quiet minutes it shows the clock screen.
