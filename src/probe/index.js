const http = require('http');
const https = require('https');
const { Session } = require('./session');
const { readSnmp } = require('./snmp');
const { readUpnp } = require('./upnp');
const { readBanner } = require('./banner');
const { readFing } = require('./fing');
const { pingHost, readArpTable } = require('../net/ping');
const {
  probePorts, reverseLookup, DEFAULT_PORTS, SERVICE_NAMES, isValidIp,
} = require('../net/discovery');

const PROFILES = [
  require('./profiles/pjlink'),
  require('./profiles/epson'),
  require('./profiles/panasonic'),
  require('./profiles/benq'),
  require('./profiles/barco'),
  require('./profiles/samsung'),
  require('./profiles/qsys'),
  require('./profiles/lightware'),
  require('./profiles/lg'),
  require('./profiles/hikvision'),
  require('./profiles/sony'),
  require('./profiles/extron'),
  require('./profiles/crestron'),
  require('./profiles/amx'),
];

// First three bytes of the MAC address -> maker (AV brands only; others show as unknown).
const OUI = { '00:10:7F': 'Crestron', 'C4:42:68': 'Crestron', '00:05:A6': 'Extron', '00:60:74': 'QSC', '58:85:6E': 'QSC' };

const withTimeout = (promise, ms, label) => Promise.race([
  promise,
  new Promise((_, reject) => { setTimeout(() => reject(new Error(`${label} timed out`)), ms); }),
]);

// Reads the device's own web page: server software, page title, whether it wants a login.
function httpInfo(ip, port, creds) {
  return new Promise((resolve) => {
    const secure = port === 443 || port === 8443;
    const headers = { 'User-Agent': 'AV-Control-Utility' };
    if (creds.username || creds.password) headers.Authorization = `Basic ${Buffer.from(`${creds.username || ''}:${creds.password || ''}`).toString('base64')}`;
    const req = (secure ? https : http).request({
      host: ip, port, path: '/', method: 'GET', headers, timeout: 3000, rejectUnauthorized: false,
    }, (res) => {
      let body = '';
      res.setEncoding('latin1');
      res.on('data', (c) => { if (body.length < 65536) body += c; });
      res.on('end', () => {
        const title = (/<title[^>]*>([^<]{1,120})/i.exec(body) || [])[1];
        resolve({
          port,
          status: res.statusCode,
          server: String(res.headers.server || '').slice(0, 80),
          title: title ? title.replace(/\s+/g, ' ').trim() : '',
          needsLogin: res.statusCode === 401,
          realm: (/realm="([^"]+)"/i.exec(String(res.headers['www-authenticate'] || '')) || [])[1] || '',
        });
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

// Plain HTTP(S) GET for profiles that use a device's web API. Resolves null if nothing answers.
function rawHttp(ip, port, secure, path, headers) {
  return new Promise((resolve) => {
    const req = (secure ? https : http).request({
      host: ip, port, path, method: 'GET', headers: { 'User-Agent': 'AV-Control-Utility', ...headers }, timeout: 3000, rejectUnauthorized: false,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 65536) body += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

// Gathers everything we can learn about one IP address.
// creds: { username, password } typed by the user for this request only (never stored).
async function getDetails({
  ip, port, creds = {}, onProgress = () => {}, sessionFactory, skipSystem = false, portOverride, udpPortOverride = {}, fing = null, vendorOf = null,
}) {
  if (!isValidIp(ip)) throw new Error('Enter a valid IP address, for example 192.168.1.50');
  const result = {
    ip, mac: '', vendor: '', hostname: '', reachable: false, openPorts: [], web: [], matches: [], needsLogin: false, checkedAt: Date.now(),
  };

  onProgress({ step: 'Checking the network…' });
  const extraPorts = PROFILES.flatMap((p) => p.ports);
  const ports = [...new Set([...DEFAULT_PORTS, ...extraPorts, ...(Number(port) ? [Number(port)] : [])])];
  const scan = portOverride ? Promise.resolve(Object.keys(portOverride).map(Number)) : probePorts(ip, ports, 900);
  const [alive, open, hostname] = await Promise.all([
    skipSystem ? false : pingHost(ip, 1200).catch(() => false),
    scan,
    skipSystem ? '' : reverseLookup(ip),
  ]);
  result.openPorts = open.sort((a, b) => a - b).map((p) => ({ port: p, service: SERVICE_NAMES[p] || '' }));
  result.reachable = !!alive || open.length > 0;
  result.hostname = hostname;
  if (!skipSystem) {
    const arp = await readArpTable().catch(() => ({}));
    result.mac = arp[ip] || '';
    result.vendor = (vendorOf && result.mac && vendorOf(result.mac)) || OUI[result.mac.slice(0, 8)] || '';
  }
  if (!result.reachable) return result;

  const openList = result.openPorts.map((p) => p.port);
  const real = (p) => (portOverride && portOverride[p]) || p; // tests map well-known ports to local fakes

  onProgress({ step: 'Reading system information (web page, SNMP, UPnP)…' });
  const webPorts = openList.filter((p) => [80, 443, 8080].includes(p));
  // SNMP and UPnP run in the background while the protocol checks below talk to the device.
  const systemInfo = Promise.all([
    readSnmp(ip, { port: udpPortOverride[161] || 161 }).catch(() => null),
    readUpnp(ip, { port: udpPortOverride[1900] || 1900 }).catch(() => null),
  ]);
  const web = await Promise.all(webPorts.map((p) => httpInfo(ip, real(p), creds)));
  result.web = web.filter(Boolean).map((w, i) => ({ ...w, port: webPorts[i] }));

  for (const profile of PROFILES) {
    if (!profile.ports.some((p) => openList.includes(p))) continue;
    onProgress({ step: `Asking: ${profile.name}…` });
    try {
      const open1 = (p, options) => (sessionFactory || Session.open)(ip, real(p), 2500, options);
      const request = (p, path, headers) => rawHttp(ip, real(p), p === 443 || p === 8443, path, headers);
      const found = await withTimeout(profile.identify({ open: open1, request, creds, openPorts: openList }), 15000, profile.name);
      if (!found || !found.matched) continue;
      result.matches.push({
        profileId: profile.id,
        name: profile.name,
        port: found.port || profile.ports.find((p) => openList.includes(p)),
        protocol: profile.protocol,
        fields: found.fields || {},
        raw: found.raw || [],
        needsLogin: !!found.needsLogin,
        loginFailed: !!found.loginFailed,
        loginHint: profile.loginHint || '',
        context: found.context || {},
      });
    } catch (e) { /* this profile didn't answer; try the next */ }
  }

  [result.snmp, result.upnp] = await systemInfo;
  if (fing) {
    try { result.fing = await readFing(fing, { ip, mac: result.mac }); } catch (e) { result.fingError = e.message; }
  }

  // Unknown device with a text control port: record what it says when we connect.
  if (!result.matches.length) {
    const textPort = [23, 5000, 4999, 2001, 10001, 50000].find((p) => openList.includes(p));
    if (textPort) result.banner = await readBanner(ip, textPort, { realPort: real(textPort) });
  }

  // Details learned from the device itself win over the generic ones.
  const best = result.matches.find((m) => !m.needsLogin) || result.matches[0];
  if (best) {
    if (best.fields.mac && !result.mac) result.mac = best.fields.mac;
    if (best.fields.manufacturer && !result.vendor) result.vendor = best.fields.manufacturer;
    if (best.fields.hostname && !result.hostname) result.hostname = best.fields.hostname;
  }
  result.summary = summarize(result, best);
  result.needsLogin = result.matches.some((m) => m.needsLogin) || (!result.matches.length && result.web.some((w) => w.needsLogin));
  return result;
}

// One line per fact, taking the most specific source first:
// the device's own protocol, then SNMP, then UPnP, then the network.
function summarize(result, best) {
  const f = (best && best.fields) || {};
  const sn = result.snmp || {};
  const up = result.upnp || {};
  const fg = result.fing || {};
  const pick = (...vals) => vals.find((v) => v && String(v).trim()) || '';
  const web = result.web.find((w) => w.title) || {};
  return {
    manufacturer: pick(f.manufacturer, sn.manufacturer, fg.make, up.manufacturer, result.vendor),
    model: pick(f.model, sn.model, fg.model, up.model),
    serial: pick(f.serial, sn.serial, up.serial),
    firmware: pick(f.firmware, sn.firmware, up.firmware),
    name: pick(f.name, fg.name, up.friendlyName, sn.name, result.hostname),
    type: pick(fg.type, up.deviceType),
    mac: pick(result.mac, f.mac, sn.mac, fg.mac),
    ip: result.ip,
    protocol: best ? best.name : '',
    profileId: best ? best.profileId : '',
    controlPort: best ? best.port : null,
    description: pick(sn.description, result.banner && result.banner.text, web.title),
    needsLogin: !!result.needsLogin,
    reachable: !!result.reachable,
    checkedAt: result.checkedAt,
  };
}

// Merges a downloaded command set into a device's saved buttons without
// overwriting anything the user already entered.
function mergeCommands(existing, template) {
  const mapping = JSON.parse(JSON.stringify(existing || {}));
  const has = (c) => !!(c && c.payload && String(c.payload).trim());
  let added = 0;

  ['powerOn', 'powerOff', 'volumeUp', 'volumeDown', 'mute', 'volumeSet'].forEach((key) => {
    if (!template[key] || has(mapping[key])) return;
    const { label, ...command } = template[key];
    mapping[key] = { ...(mapping[key] || {}), ...command, ...(label ? { label } : {}) };
    added += 1;
  });
  ['sources', 'custom'].forEach((kind) => {
    const incoming = template[kind] || [];
    if (!incoming.length) return;
    const kept = (Array.isArray(mapping[kind]) ? mapping[kind] : []).filter(has); // drop empty placeholders
    const labels = new Set(kept.map((c) => c.label));
    incoming.forEach((c) => { if (!labels.has(c.label)) { kept.push({ ...c }); added += 1; } });
    mapping[kind] = kept;
  });
  if (!Array.isArray(mapping.custom)) mapping.custom = [];
  for (let i = mapping.custom.length; i < 12; i += 1) {
    mapping.custom.push({ label: `Button ${i + 1}`, payload: '', encoding: 'ascii', delimiter: 'crlf', delimiterCustom: '', delimiterEncoding: 'text' });
  }
  return { mapping, added };
}

module.exports = { getDetails, mergeCommands, PROFILES };
