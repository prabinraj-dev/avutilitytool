// Reads a pcapng capture and pulls out "this MAC uses this IP" facts from the frames
// devices send on their own: ARP, DHCP, IPv4/IPv6 traffic and LLDP.

function* pcapngPackets(buf) {
  let off = 0;
  let le = true;
  const linkTypes = [];
  while (off + 12 <= buf.length) {
    let type = buf.readUInt32LE(off);
    if (type === 0x0a0d0d0a) { // section header: byte order magic decides endianness
      le = buf.readUInt32LE(off + 8) === 0x1a2b3c4d;
      linkTypes.length = 0;
    }
    const len = le ? buf.readUInt32LE(off + 4) : buf.readUInt32BE(off + 4);
    if (len < 12 || off + len > buf.length) break;
    if (!le) type = buf.readUInt32BE(off);
    const r32 = (o) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
    if (type === 1) linkTypes.push(le ? buf.readUInt16LE(off + 8) : buf.readUInt16BE(off + 8));
    else if (type === 6) { // enhanced packet block
      const ifId = r32(off + 8);
      const capLen = r32(off + 20);
      const tsHigh = r32(off + 12); const tsLow = r32(off + 16);
      yield { link: linkTypes[ifId] === undefined ? 1 : linkTypes[ifId], data: buf.subarray(off + 28, off + 28 + capLen), ts: tsHigh * 4294967296 + tsLow };
    } else if (type === 3) { // simple packet block
      const pktLen = r32(off + 8);
      yield { link: linkTypes[0] === undefined ? 1 : linkTypes[0], data: buf.subarray(off + 12, off + 12 + Math.min(pktLen, len - 16)), ts: 0 };
    }
    off += len;
  }
}

const mac = (b, o) => Array.from(b.subarray(o, o + 6)).map((x) => x.toString(16).padStart(2, '0')).join(':').toUpperCase();
const ip4 = (b, o) => `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;
const usableIp = (ip) => ip !== '0.0.0.0' && !ip.startsWith('255.') && !/^2(2[4-9]|3\d)\./.test(ip);

function dhcpOptions(b, o) {
  const out = {};
  if (b.readUInt32BE(o) !== 0x63825363) return out; // magic cookie
  let p = o + 4;
  while (p < b.length) {
    const code = b[p];
    if (code === 255) break;
    if (code === 0) { p += 1; continue; }
    const len = b[p + 1];
    const v = b.subarray(p + 2, p + 2 + len);
    if (code === 12) out.hostname = v.toString('latin1').replace(/[^\x20-\x7e]/g, '');
    if (code === 50 && len === 4) out.requestedIp = ip4(v, 0);
    if (code === 60) out.vendorClass = v.toString('latin1').replace(/[^\x20-\x7e]/g, '');
    if (code === 53) out.messageType = v[0];
    p += 2 + len;
  }
  return out;
}

function lldp(b, o) {
  const out = {};
  let p = o;
  while (p + 2 <= b.length) {
    const head = b.readUInt16BE(p);
    const type = head >> 9; const len = head & 0x1ff;
    const v = b.subarray(p + 2, p + 2 + len);
    if (type === 0) break;
    if (type === 5) out.systemName = v.toString('utf8').trim();
    if (type === 6) out.systemDescription = v.toString('utf8').trim().slice(0, 200);
    if (type === 8 && v[1] === 1 && v[0] >= 5) out.managementIp = ip4(v, 2); // IPv4 management address
    p += 2 + len;
  }
  return out;
}

// Returns Map(mac -> device facts).
function decodeCapture(buf, { ignoreMacs = [] } = {}) {
  const ignore = new Set(ignoreMacs.map((m) => m.toUpperCase()));
  const devices = new Map();
  const get = (m) => {
    if (!devices.has(m)) devices.set(m, { mac: m, ips: new Set(), via: new Set(), hostnames: new Set(), gatewayHints: new Set(), packets: 0 });
    return devices.get(m);
  };
  for (const pkt of pcapngPackets(buf)) {
    if (pkt.link !== 1 || pkt.data.length < 14) continue;
    const b = pkt.data;
    const src = mac(b, 6);
    if (ignore.has(src) || /^(FF:FF|01:00:5E|33:33)/.test(src) || src === '00:00:00:00:00:00') continue;
    let type = b.readUInt16BE(12);
    let o = 14;
    if (type === 0x8100 && b.length >= 18) { type = b.readUInt16BE(16); o = 18; }
    const d = get(src);
    d.packets += 1;
    if (type === 0x0806 && b.length >= o + 28) { // ARP
      const senderIp = ip4(b, o + 14); const targetIp = ip4(b, o + 24);
      if (usableIp(senderIp)) { d.ips.add(senderIp); d.via.add('ARP'); if (senderIp !== targetIp && usableIp(targetIp)) d.gatewayHints.add(targetIp); }
      else if (usableIp(targetIp)) { d.probing = targetIp; d.via.add('ARP probe'); } // checking that its address is free
    } else if (type === 0x0800 && b.length >= o + 20) { // IPv4
      const ihl = (b[o] & 0x0f) * 4;
      const srcIp = ip4(b, o + 12);
      if (usableIp(srcIp) && !srcIp.startsWith('0.')) { d.ips.add(srcIp); d.via.add('IP traffic'); }
      const proto = b[o + 9];
      const u = o + ihl;
      if (proto === 17 && b.length >= u + 8) {
        const sport = b.readUInt16BE(u); const dport = b.readUInt16BE(u + 2);
        if (sport === 68 && dport === 67 && b.length >= u + 8 + 240) {
          const opts = dhcpOptions(b, u + 8 + 236);
          d.via.add('DHCP request');
          d.dhcp = true;
          if (opts.hostname) d.hostnames.add(opts.hostname);
          if (opts.vendorClass) d.vendorClass = opts.vendorClass;
          if (opts.requestedIp) d.requestedIp = opts.requestedIp;
        }
      }
    } else if (type === 0x86dd) {
      d.via.add('IPv6 traffic');
    } else if (type === 0x88cc) {
      const l = lldp(b, o);
      d.via.add('LLDP');
      if (l.systemName) d.hostnames.add(l.systemName);
      if (l.systemDescription) d.lldpDescription = l.systemDescription;
      if (l.managementIp && usableIp(l.managementIp)) d.ips.add(l.managementIp);
    }
  }
  return devices;
}

// Plain objects, devices with an IP first.
function summarizeDevices(map) {
  return [...map.values()].map((d) => ({
    mac: d.mac,
    ips: [...d.ips],
    hostnames: [...d.hostnames],
    via: [...d.via],
    gatewayHints: [...d.gatewayHints],
    dhcp: !!d.dhcp,
    requestedIp: d.requestedIp || '',
    probing: d.probing || '',
    vendorClass: d.vendorClass || '',
    lldpDescription: d.lldpDescription || '',
    packets: d.packets,
  })).sort((a, b) => (b.ips.length > 0) - (a.ips.length > 0) || b.packets - a.packets);
}

module.exports = { decodeCapture, summarizeDevices, pcapngPackets };
