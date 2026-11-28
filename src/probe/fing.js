const http = require('http');

// Optional: Fing's Local API (Fing Desktop, Fing Agent or Fingbox) knows the make, model
// and type of devices on the network. Enabled in Fing under Preferences > Local API.
function fingDevices({ host, port = 49090, key }, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host, port, path: `/1/devices?auth=${encodeURIComponent(key)}`, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 4 * 1024 * 1024) body += c; });
      res.on('end', () => {
        if (res.statusCode === 401 || res.statusCode === 403) { reject(new Error('Fing rejected the API key')); return; }
        if (res.statusCode !== 200) { reject(new Error(`Fing answered HTTP ${res.statusCode}`)); return; }
        try {
          const json = JSON.parse(body);
          resolve(Array.isArray(json.devices) ? json.devices : []);
        } catch (e) { reject(new Error('Fing returned unreadable data')); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Fing did not answer (is the Local API turned on?)')));
    req.on('error', (e) => reject(new Error(e.code === 'ECONNREFUSED' ? 'Fing is not reachable on that address and port' : e.message)));
  });
}

const normMac = (m) => String(m || '').replace(/[^0-9a-f]/gi, '').toUpperCase();

// Finds one device by IP (or MAC). Returns null if Fing is not set up or doesn't know it.
async function readFing(config, { ip, mac }) {
  if (!config || !config.host || !config.key) return null;
  const devices = await fingDevices(config);
  const d = devices.find((x) => (Array.isArray(x.ip) ? x.ip : [x.ip]).includes(ip))
    || (mac && devices.find((x) => normMac(x.mac) === normMac(mac)));
  if (!d) return null;
  const out = {
    name: d.name || '', make: d.make || '', model: d.model || '', type: d.type || '',
    mac: d.mac ? String(d.mac).toUpperCase() : '', state: d.state === 'UP' ? 'Online' : (d.state ? 'Offline' : ''),
    firstSeen: d.first_seen || '', lastChanged: d.last_changed || '',
  };
  Object.keys(out).forEach((k) => { if (!out[k]) delete out[k]; });
  return out;
}

module.exports = { readFing, fingDevices };
