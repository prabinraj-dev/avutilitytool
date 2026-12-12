# AV Control Utility (MVP)

A desktop AV device monitoring and control app built with Electron. It covers
the three modules from the spec:

1. **Devices** — add hardware manually, or sweep a CIDR range for open ports.
   Live status (online / unresponsive / offline) via a configurable heartbeat.
2. **Command Console** — pick a device, type an ASCII/UTF-8/hex payload, pick
   a delimiter (CR / LF / CRLF / custom), and watch transmitted + received
   bytes in a live log.
3. **Control** — a day-to-day dashboard (volume up/down/mute/slider, source
   buttons) whose buttons are wired to raw commands through a per-device
   command mapping matrix (Settings → Edit command mapping).

4. **Device Test** — Teams-style pre-meeting check for USB (or built-in)
   peripherals. Pick a camera, microphone and speaker from dropdowns; see a
   live camera preview, a mic level meter, a 5-second record-and-playback, and
   a test chime (with left/right checks) played through the chosen speaker.
   Plugging a device in or out shows a notification and, by default, switches
   to the new device automatically.

## Running it

Requires [Node.js](https://nodejs.org) (18+) and npm.

```bash
npm install
npm start        # run in development
npm run dist     # build the Windows installer into dist/
```

Data (devices, mappings, heartbeat settings) is saved as JSON under Electron's
per-OS user-data directory, so it survives restarts without any extra setup.

## Project layout

```
main.js              Electron entry point — window + wiring
preload.js            contextBridge API surface exposed to the renderer
src/store.js          JSON persistence for devices / mappings / settings
src/ipc.js             ipcMain handlers tying the renderer to the net layer
src/net/tcp.js          TCP send + connect probes (used by console/heartbeat/scan)
src/net/udp.js          UDP send + best-effort reachability probe
src/net/discovery.js    CIDR parsing + concurrent port-probe subnet sweep
src/net/heartbeat.js    Periodic online/unresponsive/offline polling
src/net/encode.js       Payload + delimiter → Buffer, and Buffer → hex/ASCII views
renderer/               UI: index.html, styles.css, app.js, devices.js, console.js, control.js, devicetest.js
```

## Design notes / MVP limitations to know about

- **Discovery** uses a TCP connect probe per host/port rather than a true
  ICMP ping sweep, since raw ICMP sockets need elevated privileges on most
  OSes. This is reliable and cross-platform, but only finds hosts that have
  the probed port(s) open.
- **Heartbeat** can run over TCP (connect probe, distinguishes timeout
  "unresponsive" from refused "offline"), UDP (best-effort — there's no
  reliable way to distinguish a silent UDP device from an unresponsive one),
  or ICMP (shells out to the OS `ping` command). Pick whichever matches your
  gear from `src/net/heartbeat.js`'s `method` option — the UI currently only
  exposes the polling interval; wire a method dropdown into `app.js` if you
  want to switch it from the UI.
- **Persistence** is a single JSON file for simplicity. Swap `src/store.js`
  for a SQLite-backed version (e.g. `better-sqlite3`) if the device count or
  concurrent-write needs grow — nothing else in the app talks to storage
  directly, only through that class.
- **Command syntax** for actual hardware (Crestron, Extron, Q-SYS, Sony,
  Samsung, etc.) isn't baked in. Punch each brand's ASCII/hex strings into
  the mapping matrix per device — the console tab is also useful for probing
  a new device's protocol by hand before wiring up the control page.

## Next steps

- Add a method selector (TCP/UDP/ICMP) to the heartbeat UI.
- Persist and reopen the last-used console payload/encoding per device.
- Export/import device lists and mappings as JSON for backing up a room's config.
- Swap the JSON store for SQLite if you outgrow it.

## Device Test notes

- Uses the standard browser media APIs inside Electron, so any camera, mic or
  speaker Windows exposes works — USB, Bluetooth or built-in.
- On Windows, camera/microphone access must be enabled under
  Settings > Privacy & security > Camera / Microphone, including
  "Let desktop apps access your camera/microphone".
- Camera and mic are only opened while the Device Test tab is visible and are
  released when you switch away.

## What's new in 0.2.0

- **Control page** now has Power on / Power off, and Volume, Mute and Source
  controls are always visible. Buttons with a dashed outline have no command
  mapped yet (set them under "Edit command mapping").
- **Auto-discovery**: ports are optional. Leave the box empty and the scan
  pings every address and checks 20 common AV ports. Targets can be a CIDR
  (`192.168.1.0/24`), one IP, or a range (`192.168.1.10-40`). Results show
  hostname, MAC address, which ports answered, and can be stopped mid-scan.
  The panel can be hidden (and so can "Add device"); the choice is remembered.
- **Dark / Light theme** toggle in the sidebar, remembered between launches.
- **Software updates** (Settings tab): check, download and install new
  versions from inside the app.

## What's new in 0.3.0

- **Automatic updates.** The app checks GitHub Releases at start and every hour, downloads new versions in the background, and installs them when you close it. A banner offers "Restart now" if you don't want to wait. Devices, mappings and settings are kept.

## Get device details

On the Devices page, type an IP address and press **Get details** (or use the button on a saved device). The app reads the MAC address, open control ports and web page, then tries each built-in device profile: PJLink projectors, Epson (ESC/VP.net), Panasonic (NTCONTROL), BenQ and Barco (Pulse) projectors, Samsung displays (MDC), LG displays, Sony BRAVIA displays, QSC Q-SYS, Lightware (LW3), Hikvision cameras and recorders, Extron (SIS), Crestron and AMX consoles. A recognised device shows its model, serial number and firmware where it reports them, and its control commands are then looked up in the online protocol library and can be loaded into that device's Control buttons. If there is no internet connection the window says so; the details read from the device are still shown. If a model is not in the library, a button opens a web search for its control protocol. If the device needs a login you are asked for it; it is used for that check only and never saved. The identity checks live in `src/probe/profiles/`. The command sets are **not** built into the app: they live in the `protocols/` folder of this repository (`index.json` maps each device family and manufacturer to a file), and the app downloads only the file it needs. Add or fix commands there and push to `AV-Code`; installed apps pick them up the next time they look, with no new release. A file can hold model-specific overrides under `models`, keyed by model-name prefix.

## Automatic device details

When a device is added (by hand, from a scan, or from Get details), the app reads its details in the background and shows them in the Known devices list: manufacturer, model, firmware, serial number, MAC address and the control protocol it recognised. Sources, most specific first: the device's own control protocol, SNMP v2c (community `public`: system, hardware and MAC), UPnP device description, the device web page and its greeting on Telnet. Press **Refresh** on a device to read it again, or **Details** for everything that was found.


## Find device on network

For a device this PC can't scan, for example one still on its factory IP address in another subnet. Connect it to the PC (directly or through a switch), enter its MAC address (the full address or just the first part, such as the brand prefix `00:10:7F`) and press **Listen**, then replug or power-cycle the device. The app captures traffic with Windows' built-in Packet Monitor (`pktmon`, one administrator prompt) and reads the device's MAC and IP from the ARP, DHCP, IP and LLDP frames it sends. **Find a brand's MAC prefix** looks up a maker's prefixes in the IEEE vendor list (`protocols/oui.json`, downloaded once and kept on the PC). **Connect to it** adds a temporary second IP in the device's subnet to the chosen adapter (one administrator prompt); remove it from the same panel. Without administrator permission only devices that announce a name over mDNS are found, without their MAC. Needs Windows 10 version 2004 or later.

## RTSP camera preview (Device Test)

In Device Test, choose **RTSP stream (IP camera)** in the Camera list, pick the camera type (Hikvision, Dahua, Axis, Uniview, other path, or a full RTSP address), enter its IP, stream ID, user name and password, and press **Show stream**. The video helper (ffmpeg, about 29 MB, from the ffmpeg-static project) is downloaded on first use, checked against a fixed SHA-256 and kept on the PC. The password can be remembered (stored encrypted). Run the live test with `MEDIAMTX=/path/to/mediamtx npm test`.

## Rooms

Give each device a room when adding it (pick an existing room or type a new one), or change it later in the Known devices list. **Add room** creates an empty room. The room chips above the list show how many devices in each room are online and filter the list; **All rooms** groups the list by room.

On the Control page, pick a room instead of a single device. Each room button runs a list of steps in order, and each step sends a command to any device (usually one in the room), with an optional wait after it. Example **Power on**: display power on (wait 3 s), display input HDMI 1, switcher input 1. **Use a saved command** fills a step from that device's own Control buttons, and **Test now** runs the steps before saving. If a device does not answer, the other steps still run and the message says which one failed.

## Publishing updates

Pushing code does **not** publish. A release is created only on purpose: open the **Actions** tab, choose **Publish**, and press **Run workflow** (or push a tag such as `v1.0.0`). GitHub builds the Windows installer, numbers it automatically (`0.4.<run number>`; edit `version` in `package.json` to change the major/minor), writes release notes from the commit messages since the last release, and publishes it to GitHub Releases.

Installed copies check every hour (and when you press **Check for updates**). When a newer version exists they show the version and what changed, and ask **"Do you want to update now?"**. Only after the user agrees does the app download, install and restart. Devices, mappings and settings are kept.

The repository must stay public so installed apps can read its releases.

### Adding a device without a port
The Port in **Add device** is optional. Leave it empty when you don't know it yet: the device is saved, its status is checked by ping, and Get details looks for its control port and fills it in when the device is recognised. You can also type or change the port at any time in the device's row under Known devices.

### Searching the web for a device
In **Get details**, **Search control protocol** searches for the device's brand and model with control-protocol terms (RS-232, IP/LAN control, command list, API). **Search user manual** searches for the same brand and model's user manual.
