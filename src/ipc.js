const { ipcMain, app } = require('electron');
const { sendTcp } = require('./net/tcp');
const { sendUdp } = require('./net/udp');
const { scanRange, localNetworks } = require('./net/discovery');
const { buildFrame, toHexView, toAsciiView } = require('./net/encode');

async function transmit(device, params) {
  const frame = buildFrame(params);
  const sender = device.protocol === 'udp' ? sendUdp : sendTcp;
  const result = await sender({ ip: device.ip, port: device.port, data: frame });
  return {
    ...result,
    sentHex: toHexView(frame),
    sentAscii: toAsciiView(frame),
    responseHex: toHexView(result.response),
    responseAscii: toAsciiView(result.response),
    timestamp: Date.now(),
  };
}

// Only these settings can be changed from the renderer.
const EDITABLE_SETTINGS = ['autoCheckUpdates']; // the update source is built in, not editable

const { LinkManager } = require('./link');
const fs = require('fs');
const path = require('path');
const { net, shell, safeStorage } = require('electron');
const { fingDevices } = require('./probe/fing');
const os = require('os');
const { Capture, changeAddress } = require('./finder/capture');
const { RtspManager } = require('./rtsp');
const { decodeCapture, summarizeDevices } = require('./finder/decode');
const { listenMdns } = require('./finder/listen');
const {
  parseMacQuery, matchesPrefix, vendorOf, prefixesForBrand,
} = require('./finder/mac');
const { getDetails, mergeCommands } = require('./probe');
const { createLibrary, prepareCommands, countCommands, OfflineError } = require('./probe/library');

// Where the online protocol library lives (the repo built into the app; not shown in the UI).
function libraryBaseUrl() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'update-config.json'), 'utf8'));
    if (/^[\w.-]+\/[\w.-]+$/.test(cfg.repo || '')) return `https://raw.githubusercontent.com/${cfg.repo}/${cfg.libraryBranch || 'AV-Code'}/protocols/`;
  } catch (e) { /* not configured */ }
  return '';
}

function registerIpcHandlers({
  send, store, heartbeat, updater, applyTheme,
}) {
  // --- Theme (sync read so the page can paint in the right theme immediately) ---
  ipcMain.on('theme:getSync', (event) => {
    // eslint-disable-next-line no-param-reassign
    event.returnValue = store.getSettings().theme === 'light' ? 'light' : 'dark';
  });
  ipcMain.handle('theme:set', (_e, theme) => {
    const applied = applyTheme(theme);
    store.setSettings({ theme: applied });
    return applied;
  });

  // --- Devices -------------------------------------------------------
  ipcMain.handle('devices:list', () => store.listDevices());
  ipcMain.handle('devices:add', (_e, device) => {
    const record = store.addDevice(device);
    // Read its model, firmware, serial number, MAC and protocol in the background.
    setTimeout(() => refreshDevice(record.id), 50);
    return record;
  });
  ipcMain.handle('devices:update', (_e, { id, patch }) => store.updateDevice(id, patch));
  ipcMain.handle('devices:remove', (_e, id) => {
    store.removeDevice(id);
    return true;
  });

  // --- Discovery -------------------------------------------------------
  let activeScan = null;
  ipcMain.handle('discovery:localNetworks', () => localNetworks());
  ipcMain.handle('discovery:cancel', () => {
    if (activeScan) activeScan.cancelled = true;
    return true;
  });
  ipcMain.handle('discovery:scan', async (_e, { target, ports }) => {
    if (activeScan) throw new Error('A scan is already running');
    const token = { cancelled: false };
    activeScan = token;
    try {
      return await scanRange({
        target,
        ports,
        shouldCancel: () => token.cancelled,
        onProgress: (progress) => send('discovery:progress', progress),
        onFound: (result) => send('discovery:found', result),
      });
    } finally {
      activeScan = null;
    }
  });

  // --- Heartbeat -------------------------------------------------------
  ipcMain.handle('heartbeat:start', () => { heartbeat.start(); return true; });
  ipcMain.handle('heartbeat:stop', () => { heartbeat.stop(); return true; });
  ipcMain.handle('heartbeat:configure', (_e, { intervalMs, method }) => {
    heartbeat.configure({ intervalMs, method });
    store.setSettings({ heartbeatInterval: heartbeat.intervalMs, heartbeatMethod: heartbeat.method });
    return { intervalMs: heartbeat.intervalMs, method: heartbeat.method };
  });
  heartbeat.on('status', ({ id, status, lastSeen }) => {
    store.updateDevice(id, { status, lastSeen });
    send('devices:statusUpdate', { id, status, lastSeen });
  });

  // --- Manual command console -------------------------------------------------------
  ipcMain.handle('console:send', async (_e, params) => {
    const device = store.listDevices().find((d) => d.id === params.deviceId);
    if (!device) return { success: false, error: 'Device not found' };
    try {
      return await transmit(device, params);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // --- Live connection (TCP client / UDP / Serial) for the console -------------------
  const link = new LinkManager({ emit: send });
  app.once('before-quit', () => { link.close(); });
  ipcMain.handle('link:open', (_e, cfg) => link.open(cfg || {}));
  ipcMain.handle('link:close', () => link.close());
  ipcMain.handle('link:status', () => link.status);
  ipcMain.handle('link:serialList', () => link.listSerial());
  ipcMain.handle('link:setLine', (_e, { line, on }) => link.setLine(line, on));
  ipcMain.handle('link:send', async (_e, params) => {
    try {
      return await link.send(buildFrame(params || {}));
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // --- Get details: identify a device by IP (login is used for this request only, never stored) ---
  const vendorLookup = async () => { const o = await loadOui().catch(() => null); return o ? (m) => vendorOf(o, m) : null; };

  // --- Optional Fing Local API (the key is kept encrypted with the OS keychain when available) ---
  const fingConfig = () => {
    const st = store.getSettings();
    if (!st.fingHost || !st.fingKey) return null;
    let key = '';
    try {
      key = st.fingKey.startsWith('enc:') && safeStorage.isEncryptionAvailable()
        ? safeStorage.decryptString(Buffer.from(st.fingKey.slice(4), 'base64'))
        : st.fingKey.replace(/^plain:/, '');
    } catch (e) { return null; }
    return { host: st.fingHost, port: Number(st.fingPort) || 49090, key };
  };
  ipcMain.handle('fing:set', (_e, { host, port, key }) => {
    const patch = { fingHost: String(host || '').trim().slice(0, 120), fingPort: Number(port) || 49090 };
    if (typeof key === 'string' && key.trim()) {
      const k = key.trim();
      patch.fingKey = safeStorage.isEncryptionAvailable() ? `enc:${safeStorage.encryptString(k).toString('base64')}` : `plain:${k}`;
    }
    if (!patch.fingHost) patch.fingKey = '';
    store.setSettings(patch);
    return true;
  });
  ipcMain.handle('fing:test', async () => {
    const cfg = fingConfig();
    if (!cfg) return { success: false, error: 'Enter the Fing address and API key first.' };
    try {
      const devices = await fingDevices(cfg);
      return { success: true, count: devices.length };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle('probe:details', async (_e, { ip, port, username, password }) => {
    try {
      const result = await getDetails({
        ip: String(ip || '').trim(),
        port,
        creds: { username: username || '', password: password || '' },
        fing: fingConfig(),
        vendorOf: await vendorLookup(),
        onProgress: (progress) => send('probe:progress', progress),
      });
      return { success: true, result };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // Reads a saved device's details in the background and keeps a summary on the device.
  const refreshing = new Set();
  async function refreshDevice(deviceId) {
    const device = store.listDevices().find((d) => d.id === deviceId);
    if (!device || refreshing.has(deviceId)) return;
    refreshing.add(deviceId);
    store.updateDevice(deviceId, { info: { ...(device.info || {}), reading: true } });
    send('devices:infoUpdate', { id: deviceId });
    try {
      const result = await getDetails({ ip: device.ip, port: device.port, fing: fingConfig(), vendorOf: await vendorLookup() });
      const still = store.listDevices().find((d) => d.id === deviceId);
      if (still) store.updateDevice(deviceId, { info: { ...(result.summary || { reachable: false, checkedAt: Date.now() }), reading: false } });
    } catch (e) {
      const still = store.listDevices().find((d) => d.id === deviceId);
      if (still) store.updateDevice(deviceId, { info: { ...(still.info || {}), reading: false, error: e.message, checkedAt: Date.now() } });
    } finally {
      refreshing.delete(deviceId);
      send('devices:infoUpdate', { id: deviceId });
    }
  }
  ipcMain.handle('probe:refreshDevice', (_e, deviceId) => { refreshDevice(deviceId); return true; });
  // Looks up a device's control commands in the online protocol library.
  const library = createLibrary({
    baseUrl: libraryBaseUrl(),
    fetchText: async (url) => {
      const res = await net.fetch(url, { cache: 'no-store' });
      return { status: res.status, text: await res.text() };
    },
  });
  const lookupCommands = async ({ profileId, manufacturer, model, context }) => {
    if (!libraryBaseUrl()) return { online: true, found: false };
    try {
      const entry = await library.lookup({ profileId, manufacturer, model });
      if (!entry) return { online: true, found: false };
      const commands = prepareCommands(entry.commands, context);
      return {
        online: true, found: true, entry, commands, count: countCommands(commands),
      };
    } catch (err) {
      if (err instanceof OfflineError) return { online: false, found: false };
      return { online: true, found: false, error: err.message };
    }
  };
  // MAC vendor list (IEEE): downloaded from the protocol library once, then kept on this PC.
  const ouiPath = path.join(app.getPath('userData'), 'mac-vendors.json');
  let ouiCache = null;
  async function loadOui() {
    if (ouiCache) return ouiCache;
    let stale = true;
    try {
      const st = fs.statSync(ouiPath);
      ouiCache = JSON.parse(fs.readFileSync(ouiPath, 'utf8'));
      stale = Date.now() - st.mtimeMs > 30 * 24 * 3600 * 1000;
    } catch (e) { ouiCache = null; }
    if (ouiCache && !stale) return ouiCache;
    const base = libraryBaseUrl();
    if (!base) return ouiCache;
    try {
      const res = await net.fetch(`${base}oui.json`, { cache: 'no-store' });
      if (res.status === 200) {
        const text = await res.text();
        const data = JSON.parse(text);
        if (data && typeof data === 'object' && Object.keys(data).length > 1000) {
          ouiCache = data;
          fs.writeFile(ouiPath, text, () => {});
        }
      }
    } catch (e) { /* offline: keep the copy we have, if any */ }
    return ouiCache;
  }

  ipcMain.handle('probe:lookup', async (_e, params) => {
    const r = await lookupCommands(params || {});
    return {
      online: r.online, found: r.found, error: r.error || '', count: r.count || 0,
      note: r.found ? r.entry.note : '', port: r.found ? r.entry.port : null, matchedModel: r.found ? r.entry.matchedModel : '',
    };
  });
  // Loads the looked-up commands into that device's Control buttons.
  ipcMain.handle('probe:applyCommands', async (_e, {
    deviceId, profileId, manufacturer, model, context, port,
  }) => {
    try {
      const device = store.listDevices().find((d) => d.id === deviceId);
      if (!device) return { success: false, error: 'Device not found' };
      const r = await lookupCommands({ profileId, manufacturer, model, context });
      if (!r.online) return { success: false, error: 'No internet connection. Connect to the internet and try again.' };
      if (!r.found) return { success: false, error: r.error || 'No commands for this device in the protocol library yet.' };
      const { mapping, added } = mergeCommands(store.getMapping(deviceId), r.commands);
      store.setMapping(deviceId, mapping);
      const usePort = Number(r.entry.port) || Number(port) || device.port;
      const protocol = r.entry.protocol === 'udp' ? 'udp' : 'tcp';
      let portChanged = false;
      if (Number(device.port) !== usePort || device.protocol !== protocol) {
        store.updateDevice(deviceId, { port: usePort, protocol });
        portChanged = true;
      }
      return {
        success: true, added, portChanged, port: usePort,
      };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });
  // Opens a web search for the device's control protocol in the user's browser.
  ipcMain.handle('probe:searchWeb', (_e, { text }) => {
    const q = String(text || '').replace(/[^\w .+\-/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!q) return false;
    shell.openExternal(`https://www.google.com/search?q=${encodeURIComponent(`${q} RS232 LAN control protocol commands`)}`);
    return true;
  });

  // --- Find device on network (partial MAC search) ---------------------------------
  const capture = new Capture();
  const ownMacs = () => Object.values(os.networkInterfaces()).flat().map((i) => (i.mac || '').toUpperCase()).filter((m) => m && m !== '00:00:00:00:00:00');
  ipcMain.handle('finder:adapters', () => Object.entries(os.networkInterfaces())
    .map(([name, list]) => ({ name, addresses: list.filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ ip: i.address, mask: i.netmask })) }))
    .filter((a) => a.addresses.length));
  ipcMain.handle('finder:vendors', async () => ({ ready: !!(await loadOui()) }));
  ipcMain.handle('finder:brand', async (_e, text) => {
    const o = await loadOui();
    return o ? { online: true, prefixes: prefixesForBrand(o, text) } : { online: false, prefixes: [] };
  });
  ipcMain.handle('finder:stop', () => { capture.stop(); return true; });
  ipcMain.handle('finder:start', async (_e, { mac, seconds = 30, admin = true }) => {
    const q = parseMacQuery(mac);
    if (!q.valid) return { ok: false, error: q.message };
    const secs = Math.min(120, Math.max(10, Number(seconds) || 30));
    const oui = await loadOui().catch(() => null);
    const tick = (left) => send('finder:progress', { left, total: secs });
    const [cap, mdns] = await Promise.all([
      admin ? capture.run({ seconds: secs, onTick: tick }) : Promise.resolve({ ok: false, skipped: true }),
      listenMdns({ seconds: admin ? Math.min(secs, 12) : Math.min(secs, 15) }).catch(() => []),
    ]);
    let devices = [];
    if (cap.ok) {
      devices = summarizeDevices(decodeCapture(cap.data, { ignoreMacs: ownMacs() }))
        .map((d) => ({ ...d, vendor: vendorOf(oui, d.mac), match: !!q.prefix && matchesPrefix(d.mac, q.prefix) }));
      if (q.prefix) devices.sort((a, b) => b.match - a.match);
    }
    return {
      ok: true,
      captured: !!cap.ok,
      declined: !!cap.declined,
      captureError: cap.ok || cap.skipped ? '' : (cap.declined ? '' : cap.error || ''),
      prefix: q.prefix,
      vendorsReady: !!oui,
      devices,
      matches: devices.filter((d) => d.match).length,
      mdns,
    };
  });
  // Temporary second IP on this PC, in the device's subnet (kept in settings so it can be removed later).
  ipcMain.handle('finder:connect', async (_e, { adapter, deviceIp }) => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(deviceIp || ''));
    if (!m) return { ok: false, error: 'Invalid device address' };
    const net24 = `${m[1]}.${m[2]}.${m[3]}`;
    const iface = (os.networkInterfaces()[adapter] || []).filter((i) => i.family === 'IPv4');
    if (iface.some((i) => i.address.startsWith(`${net24}.`))) return { ok: true, already: true };
    const last = Number(m[4]);
    const pick = [250, 251, 249, 248, 252].find((n) => n !== last) || 247;
    const ip = `${net24}.${pick}`;
    const r = await changeAddress({ action: 'add', adapter, ip });
    if (r.ok) {
      const list = (store.getSettings().tempAddresses || []).filter((a) => !(a.adapter === adapter && a.ip === ip));
      store.setSettings({ tempAddresses: [...list, { adapter, ip, deviceIp, addedAt: Date.now() }] });
    }
    return { ...r, ip };
  });
  ipcMain.handle('finder:tempAddresses', () => store.getSettings().tempAddresses || []);
  ipcMain.handle('finder:disconnect', async (_e, { adapter, ip }) => {
    const r = await changeAddress({ action: 'remove', adapter, ip });
    if (r.ok || /not found|element not found/i.test(r.error || '')) {
      store.setSettings({ tempAddresses: (store.getSettings().tempAddresses || []).filter((a) => !(a.adapter === adapter && a.ip === ip)) });
      return { ok: true };
    }
    return r;
  });

  // --- RTSP (IP camera) preview on the Device Test page ---------------------------------
  const rtsp = new RtspManager({ userData: app.getPath('userData'), send, fetchImpl: (u) => net.fetch(u) });
  app.once('before-quit', () => rtsp.stop());
  const encrypt = (text) => (safeStorage.isEncryptionAvailable() ? `enc:${safeStorage.encryptString(text).toString('base64')}` : `plain:${text}`);
  const decrypt = (stored) => {
    try {
      if (!stored) return '';
      if (stored.startsWith('enc:')) return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
      return stored.replace(/^plain:/, '');
    } catch (e) { return ''; }
  };
  ipcMain.handle('rtsp:hasPassword', () => !!store.getSettings().rtspPassword);
  ipcMain.handle('rtsp:start', async (_e, params = {}) => {
    try {
      let { password } = params;
      if (params.remember && password) store.setSettings({ rtspPassword: encrypt(password) });
      if (params.remember === false) store.setSettings({ rtspPassword: '' });
      if (!password && params.useSaved) password = decrypt(store.getSettings().rtspPassword);
      return await rtsp.start({ ...params, password });
    } catch (err) {
      send('rtsp:status', { state: 'error', message: err.message });
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle('rtsp:stop', () => { rtsp.stop(); send('rtsp:status', { state: 'stopped' }); return true; });

  // --- Command mapping matrix -------------------------------------------------------
  ipcMain.handle('mappings:get', (_e, deviceId) => store.getMapping(deviceId));
  ipcMain.handle('mappings:set', (_e, { deviceId, mapping }) => store.setMapping(deviceId, mapping));

  // --- Rooms -----------------------------------------------------------------------
  ipcMain.handle('rooms:list', () => store.listRooms());
  ipcMain.handle('rooms:add', (_e, name) => store.addRoom(name));
  ipcMain.handle('rooms:get', (_e, name) => store.getRoomControl(String(name || '')));
  ipcMain.handle('rooms:set', (_e, { name, mapping }) => {
    const n = String(name || '').trim();
    if (!n) return null;
    return store.setRoomControl(n, mapping);
  });

  // --- Control page (reuses the same transmit pipeline as the console) -------------
  ipcMain.handle('control:trigger', async (_e, { deviceId, command }) => {
    const device = store.listDevices().find((d) => d.id === deviceId);
    if (!device) return { success: false, error: 'Device not found' };
    if (!command || !command.payload) return { success: false, error: 'No command mapped to this button yet \u2014 open "Edit command mapping"' };
    try {
      return await transmit(device, command);
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // --- Settings / app info -------------------------------------------------------
  ipcMain.handle('settings:get', () => {
    const { fingKey, rtspPassword, ...rest } = store.getSettings();
    return { ...rest, fingKeySet: !!fingKey };
  });
  ipcMain.handle('settings:set', (_e, patch) => {
    const clean = {};
    EDITABLE_SETTINGS.forEach((key) => { if (key in patch) clean[key] = patch[key]; });
    return store.setSettings(clean);
  });
  ipcMain.handle('app:info', () => ({ version: app.getVersion(), packaged: app.isPackaged, name: app.getName()}));

  // --- Updates -------------------------------------------------------
  ipcMain.handle('updater:status', () => updater.state);
  ipcMain.handle('updater:check', () => updater.check({ manual: true }));
  ipcMain.handle('updater:download', () => updater.download());
  ipcMain.handle('updater:install', () => { updater.install(); return true; });
}

module.exports = { registerIpcHandlers };
