const dgram = require('dgram');
const http = require('http');

// UPnP: many displays, projectors and streamers describe themselves in an XML file.
// We ask the device directly (unicast M-SEARCH to UDP 1900), then read that XML.
const tag = (xml, name) => {
  const m = new RegExp(`<(?:\\w+:)?${name}>([^<]{0,200})</(?:\\w+:)?${name}>`, 'i').exec(xml);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim() : '';
};

function search(ip, { port = 1900, timeoutMs = 1800 } = {}) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const locations = new Set();
    let server = '';
    const finish = () => { try { socket.close(); } catch (e) { /* closed */ } resolve({ locations: [...locations], server }); };
    const timer = setTimeout(finish, timeoutMs);
    socket.on('error', () => { clearTimeout(timer); finish(); });
    socket.on('message', (msg, rinfo) => {
      if (rinfo.address !== ip) return;
      const text = msg.toString('latin1');
      const loc = /^LOCATION:\s*(\S+)/im.exec(text);
      if (loc) locations.add(loc[1]);
      const sv = /^SERVER:\s*(.+)$/im.exec(text);
      if (sv && !server) server = sv[1].trim().slice(0, 120);
    });
    const req = Buffer.from(['M-SEARCH * HTTP/1.1', `HOST: ${ip}:${port}`, 'MAN: "ssdp:discover"', 'MX: 1', 'ST: upnp:rootdevice', '', ''].join('\r\n'));
    socket.bind(0, () => {
      socket.send(req, port, ip, () => {});
      setTimeout(() => socket.send(Buffer.from(req.toString().replace('upnp:rootdevice', 'ssdp:all')), port, ip, () => {}), 150);
    });
  });
}

function fetchXml(url, ip) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch (e) { resolve(''); return; }
    if (u.protocol !== 'http:' || u.hostname !== ip) { resolve(''); return; } // only read from the device itself
    const req = http.get({ host: u.hostname, port: u.port || 80, path: u.pathname + u.search, timeout: 2500 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 131072) body += c; });
      res.on('end', () => resolve(res.statusCode === 200 ? body : ''));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(''));
  });
}

// Returns null when the device doesn't answer UPnP.
async function readUpnp(ip, options = {}) {
  const found = await search(ip, options);
  if (!found.locations.length && !found.server) return null;
  const out = { server: found.server };
  for (const loc of found.locations.slice(0, 3)) {
    // eslint-disable-next-line no-await-in-loop
    const xml = await fetchXml(loc, ip);
    if (!xml) continue;
    out.friendlyName = out.friendlyName || tag(xml, 'friendlyName');
    out.manufacturer = out.manufacturer || tag(xml, 'manufacturer');
    out.model = out.model || [tag(xml, 'modelName'), tag(xml, 'modelNumber')].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(' ');
    out.serial = out.serial || tag(xml, 'serialNumber');
    out.firmware = out.firmware || tag(xml, 'firmwareVersion') || tag(xml, 'softwareVersion');
    out.deviceType = out.deviceType || tag(xml, 'deviceType').replace(/^urn:[^:]+:device:/, '');
    out.udn = out.udn || tag(xml, 'UDN');
    if (out.manufacturer && out.model) break;
  }
  Object.keys(out).forEach((k) => { if (!out[k]) delete out[k]; });
  return Object.keys(out).length ? out : null;
}

module.exports = { readUpnp };
