const dgram = require('dgram');

// Without administrator rights: ask for mDNS (Bonjour) names. Devices answer to the
// multicast group, which reaches this PC on the same cable even when the device's IP
// is in another subnet. There is no MAC in these answers.

function encodeName(name) {
  return Buffer.concat([...name.split('.').map((p) => Buffer.concat([Buffer.from([p.length]), Buffer.from(p)])), Buffer.from([0])]);
}
function query(names) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(names.length, 4);
  return Buffer.concat([head, ...names.map((n) => Buffer.concat([encodeName(n), Buffer.from([0x00, 0x0c, 0x00, 0x01])]))]);
}

function readName(buf, off, depth = 0) {
  const labels = [];
  let p = off;
  let jumped = false;
  let end = off;
  while (p < buf.length && depth < 20) {
    const len = buf[p];
    if (len === 0) { if (!jumped) end = p + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (!jumped) end = p + 2;
      p = ((len & 0x3f) << 8) | buf[p + 1];
      jumped = true; depth += 1; continue;
    }
    labels.push(buf.subarray(p + 1, p + 1 + len).toString('utf8'));
    p += 1 + len;
  }
  return { name: labels.join('.'), next: end };
}

// Returns [{ name, ip }] from the A records and service names in an mDNS message.
function parseMdns(buf) {
  const out = { a: [], names: [] };
  if (buf.length < 12) return out;
  const qd = buf.readUInt16BE(4); const an = buf.readUInt16BE(6) + buf.readUInt16BE(8) + buf.readUInt16BE(10);
  let p = 12;
  for (let i = 0; i < qd; i += 1) { p = readName(buf, p).next + 4; }
  for (let i = 0; i < an && p < buf.length; i += 1) {
    const n = readName(buf, p);
    p = n.next;
    const type = buf.readUInt16BE(p); const rdlen = buf.readUInt16BE(p + 8);
    const rd = p + 10;
    if (type === 1 && rdlen === 4) out.a.push({ name: n.name, ip: `${buf[rd]}.${buf[rd + 1]}.${buf[rd + 2]}.${buf[rd + 3]}` });
    if (type === 12) out.names.push(readName(buf, rd).name);
    p = rd + rdlen;
  }
  return out;
}

function listenMdns({ seconds = 8, port = 5353, group = '224.0.0.251' } = {}) {
  return new Promise((resolve) => {
    const found = new Map(); // ip -> { ip, names:Set }
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const add = (ip, name) => {
      if (!found.has(ip)) found.set(ip, { ip, names: new Set() });
      if (name) found.get(ip).names.add(name.replace(/\.local$/, ''));
    };
    const finish = () => { try { socket.close(); } catch (e) { /* closed */ } resolve([...found.values()].map((f) => ({ ip: f.ip, names: [...f.names] }))); };
    socket.on('error', finish);
    socket.on('message', (msg, rinfo) => {
      try {
        const m = parseMdns(msg);
        if (!m.a.length && !m.names.length) return;
        add(rinfo.address, '');
        m.a.forEach((r) => add(r.ip, r.name));
        m.names.slice(0, 3).forEach((n) => add(rinfo.address, n.split('._')[0]));
      } catch (e) { /* not mDNS */ }
    });
    socket.bind(port, () => {
      try { socket.addMembership(group); socket.setMulticastTTL(255); } catch (e) { /* no multicast on this adapter */ }
      const q = query(['_services._dns-sd._udp.local', '_http._tcp.local', '_device-info._tcp.local']);
      socket.send(q, port, group, () => {});
      setTimeout(() => socket.send(q, port, group, () => {}), 1500);
    });
    setTimeout(finish, seconds * 1000);
  });
}

module.exports = { listenMdns, parseMdns, query };
