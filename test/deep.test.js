// Deeper details: SNMP, UPnP and Telnet banner, using small fake devices.
const assert = require('assert');
const dgram = require('dgram');
const http = require('http');
const net = require('net');
const { parseResponse, OID } = require('../src/probe/snmp');
const { getDetails } = require('../src/probe');

// --- build an SNMP response the way a device would ---
function encLen(n) { if (n < 0x80) return Buffer.from([n]); const b = []; while (n > 0) { b.unshift(n & 0xff); n >>= 8; } return Buffer.from([0x80 | b.length, ...b]); }
const tlv = (t, body) => Buffer.concat([Buffer.from([t]), encLen(body.length), body]);
const int = (n) => { const b = []; let v = n; do { b.unshift(v & 0xff); v >>= 8; } while (v > 0); if (b[0] & 0x80) b.unshift(0); return tlv(0x02, Buffer.from(b)); };
function oidBytes(oid) { const p = oid.split('.').map(Number); const out = [40 * p[0] + p[1]]; p.slice(2).forEach((x) => { const st = [x & 0x7f]; let v = x >> 7; while (v > 0) { st.unshift((v & 0x7f) | 0x80); v >>= 7; } out.push(...st); }); return tlv(0x06, Buffer.from(out)); }
function readReq(buf) { // -> { id, oids }
  const rd = (b, o) => { let len = b[o + 1]; let p = o + 2; if (len & 0x80) { const n = len & 0x7f; len = 0; for (let i = 0; i < n; i += 1) len = (len << 8) | b[p + i]; p += n; } return { tag: b[o], v: b.subarray(p, p + len), next: p + len }; };
  const msg = rd(buf, 0); const ver = rd(msg.v, 0); const com = rd(msg.v, ver.next); const pdu = rd(msg.v, com.next);
  const rid = rd(pdu.v, 0); const es = rd(pdu.v, rid.next); const ei = rd(pdu.v, es.next); const vbl = rd(pdu.v, ei.next);
  const oids = []; let o = 0;
  while (o < vbl.v.length) { const vb = rd(vbl.v, o); o = vb.next; const name = rd(vb.v, 0); const b = name.v; const parts = [Math.floor(b[0] / 40), b[0] % 40]; let v = 0; for (let i = 1; i < b.length; i += 1) { v = (v << 7) | (b[i] & 0x7f); if (!(b[i] & 0x80)) { parts.push(v); v = 0; } } oids.push(parts.join('.')); }
  let id = 0; for (const x of rid.v) id = id * 256 + x;
  return { id, oids, community: com.v.toString() };
}
function snmpResponse(id, values, oids) {
  const vbs = oids.map((o) => {
    const v = values[o];
    let enc;
    if (v === undefined) enc = Buffer.from([0x80, 0x00]); // noSuchObject
    else if (Buffer.isBuffer(v)) enc = tlv(0x04, v);
    else if (typeof v === 'number') enc = tlv(0x43, int(v).subarray(2));
    else if (/^\d+(\.\d+)+$/.test(v)) enc = oidBytes(v);
    else enc = tlv(0x04, Buffer.from(v));
    return tlv(0x30, Buffer.concat([oidBytes(o), enc]));
  });
  const pdu = tlv(0xa2, Buffer.concat([int(id), int(0), int(0), tlv(0x30, Buffer.concat(vbs))]));
  return tlv(0x30, Buffer.concat([int(1), tlv(0x04, Buffer.from('public')), pdu]));
}

(async () => {
  // ---------- SNMP agent ----------
  const AGENT = {
    [OID.sysDescr]: 'Extron IN1608 xi Firmware 1.07', [OID.sysObjectID]: '1.3.6.1.4.1.6427.1.1', [OID.sysUpTime]: 9000000,
    [OID.sysName]: 'IN1608-Boardroom', [OID.sysLocation]: 'Boardroom', [OID.entSerial]: 'A1B2C3D4', [OID.entModel]: 'IN1608 xi',
    [OID.entSoftware]: Buffer.from('1.07.0001'), [OID.if1Mac]: Buffer.from([0x00, 0x05, 0xa6, 0x12, 0x34, 0x56]),
  };
  const agent = dgram.createSocket('udp4');
  const communities = [];
  agent.on('message', (m, r) => { const q = readReq(m); communities.push(q.community); agent.send(snmpResponse(q.id, AGENT, q.oids), r.port, r.address); });
  await new Promise((r) => agent.bind(0, '127.0.0.1', r));

  // parser on its own
  const parsed = parseResponse(snmpResponse(7, AGENT, [OID.sysName, OID.if1Mac, OID.entMfg]));
  assert.deepStrictEqual([parsed.requestId, parsed.values[OID.sysName], parsed.values[OID.if1Mac].bytes.length, OID.entMfg in parsed.values], [7, 'IN1608-Boardroom', 6, false]);

  // ---------- UPnP device ----------
  const xml = '<?xml version="1.0"?><root><device><deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType><friendlyName>Lobby Display</friendlyName><manufacturer>Samsung Electronics</manufacturer><modelName>QM55R</modelName><serialNumber>0ABC3HDN123456</serialNumber><UDN>uuid:1234</UDN></device></root>';
  const web = http.createServer((req, res) => { res.writeHead(req.url === '/desc.xml' ? 200 : 404); res.end(req.url === '/desc.xml' ? xml : ''); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const ssdp = dgram.createSocket('udp4');
  ssdp.on('message', (m, r) => {
    if (!/M-SEARCH/.test(m.toString())) return;
    ssdp.send(Buffer.from(`HTTP/1.1 200 OK\r\nLOCATION: http://127.0.0.1:${web.address().port}/desc.xml\r\nSERVER: Linux/4.1 UPnP/1.0 Samsung/1.0\r\nST: upnp:rootdevice\r\n\r\n`), r.port, r.address);
  });
  await new Promise((r) => ssdp.bind(0, '127.0.0.1', r));

  // ---------- an unknown Telnet device with a greeting ----------
  const tel = net.createServer((s) => { s.on('error', () => {}); s.write('Welcome to Kramer VS-88UT\r\nFW 2.10\r\n'); });
  await new Promise((r) => tel.listen(0, '127.0.0.1', r));

  const r = await getDetails({
    ip: '127.0.0.1', skipSystem: true, portOverride: { 23: tel.address().port }, udpPortOverride: { 161: agent.address().port, 1900: ssdp.address().port },
  });
  assert.strictEqual(r.snmp.serial, 'A1B2C3D4');
  assert.strictEqual(r.snmp.manufacturer, 'Extron', 'manufacturer from sysObjectID enterprise number');
  assert.strictEqual(r.snmp.mac, '00:05:A6:12:34:56');
  assert.strictEqual(r.snmp.uptime, '1 d 1 h 0 min');
  assert.strictEqual(communities[0], 'public');
  assert.deepStrictEqual([r.upnp.manufacturer, r.upnp.model, r.upnp.serial, r.upnp.friendlyName, r.upnp.deviceType], ['Samsung Electronics', 'QM55R', '0ABC3HDN123456', 'Lobby Display', 'MediaRenderer:1']);
  assert.ok(/Kramer VS-88UT/.test(r.banner.text), 'telnet greeting recorded');
  assert.deepStrictEqual([r.summary.model, r.summary.serial, r.summary.firmware, r.summary.mac, r.summary.manufacturer], ['IN1608 xi', 'A1B2C3D4', '1.07.0001', '00:05:A6:12:34:56', 'Extron'], 'SNMP wins over UPnP when no protocol match');

  // nothing answers SNMP/UPnP: quick, and no crash
  const t = Date.now();
  const quiet = await getDetails({ ip: '127.0.0.1', skipSystem: true, portOverride: { 23: tel.address().port }, udpPortOverride: { 161: 1, 1900: 1 } });
  assert.ok(!quiet.snmp && !quiet.upnp && Date.now() - t < 9000);

  agent.close(); ssdp.close(); web.close(); tel.close();
  console.log('deep details: all tests passed');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
