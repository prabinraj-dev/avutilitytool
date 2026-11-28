// "Find device on network": capture decoding, partial MAC matching, mDNS parsing, capture script.
const assert = require('assert');
const dgram = require('dgram');
const { decodeCapture, summarizeDevices } = require('../src/finder/decode');
const { parseMacQuery, matchesPrefix, vendorOf, prefixesForBrand } = require('../src/finder/mac');
const { parseMdns, listenMdns } = require('../src/finder/listen');
const { captureScript } = require('../src/finder/capture');
const OUI = require('../protocols/oui.json');

// ---- build a pcapng file like pktmon etl2pcap writes ----
const block = (type, body) => { const len = 12 + body.length + ((4 - (body.length % 4)) % 4); const b = Buffer.alloc(len); b.writeUInt32LE(type, 0); b.writeUInt32LE(len, 4); body.copy(b, 8); b.writeUInt32LE(len, len - 4); return b; };
function shb() { const body = Buffer.alloc(16); body.writeUInt32LE(0x1a2b3c4d, 0); body.writeUInt16LE(1, 4); body.writeBigInt64LE(-1n, 8); return block(0x0a0d0d0a, body); }
function idb() { const body = Buffer.alloc(8); body.writeUInt16LE(1, 0); body.writeUInt32LE(65535, 4); return block(1, body); }
function epb(frame) { const body = Buffer.alloc(20 + frame.length + ((4 - (frame.length % 4)) % 4)); body.writeUInt32LE(0, 0); body.writeUInt32LE(frame.length, 12); body.writeUInt32LE(frame.length, 16); frame.copy(body, 20); return block(6, body); }
const macB = (m) => Buffer.from(m.split(':').map((x) => parseInt(x, 16)));
const ipB = (ip) => Buffer.from(ip.split('.').map(Number));
const eth = (dst, src, type, payload) => Buffer.concat([macB(dst), macB(src), Buffer.from([type >> 8, type & 0xff]), payload]);
function arp(senderMac, senderIp, targetIp, op = 1) {
  return eth('FF:FF:FF:FF:FF:FF', senderMac, 0x0806, Buffer.concat([Buffer.from([0, 1, 8, 0, 6, 4, 0, op]), macB(senderMac), ipB(senderIp), Buffer.alloc(6), ipB(targetIp)]));
}
function ipv4(src, srcIp, dstIp, proto, payload) {
  const h = Buffer.alloc(20); h[0] = 0x45; h.writeUInt16BE(20 + payload.length, 2); h[8] = 64; h[9] = proto; ipB(srcIp).copy(h, 12); ipB(dstIp).copy(h, 16);
  return eth('FF:FF:FF:FF:FF:FF', src, 0x0800, Buffer.concat([h, payload]));
}
function dhcpDiscover(mac, hostname, vendor) {
  const bootp = Buffer.alloc(236); bootp[0] = 1; bootp[1] = 1; bootp[2] = 6; macB(mac).copy(bootp, 28);
  const opts = Buffer.concat([Buffer.from([0x63, 0x82, 0x53, 0x63, 53, 1, 1, 12, hostname.length]), Buffer.from(hostname), Buffer.from([60, vendor.length]), Buffer.from(vendor), Buffer.from([255])]);
  const udp = Buffer.alloc(8); udp.writeUInt16BE(68, 0); udp.writeUInt16BE(67, 2); udp.writeUInt16BE(8 + bootp.length + opts.length, 4);
  return ipv4(mac, '0.0.0.0', '255.255.255.255', 17, Buffer.concat([udp, bootp, opts]));
}
function lldpFrame(mac, name, mgmtIp) {
  const tlv = (t, v) => Buffer.concat([Buffer.from([(t << 1) | (v.length >> 8), v.length & 0xff]), v]);
  const mgmt = Buffer.concat([Buffer.from([5, 1]), ipB(mgmtIp), Buffer.from([2, 0, 0, 0, 1, 0])]);
  return eth('01:80:C2:00:00:0E', mac, 0x88cc, Buffer.concat([tlv(5, Buffer.from(name)), tlv(6, Buffer.from('Crestron CP4 Control System')), tlv(8, mgmt), Buffer.from([0, 0])]));
}

const LAPTOP = 'AA:AA:AA:AA:AA:01';
const frames = [
  arp('00:10:7F:8A:12:34', '192.168.1.239', '192.168.1.1'), // Crestron on a factory IP asking for its gateway
  arp('00:10:7F:8A:12:34', '192.168.1.239', '192.168.1.1'),
  arp('00:05:A6:11:22:33', '0.0.0.0', '192.168.254.254'), // Extron probing its default address
  dhcpDiscover('00:60:74:AB:CD:EF', 'QSYS-Core110f', 'QSC'), // QSC in DHCP mode, no address yet
  lldpFrame('C4:42:68:01:02:03', 'CP4-BOARDROOM', '10.10.0.50'),
  ipv4('A8:D2:36:00:00:09', '172.16.5.20', '172.16.5.255', 17, Buffer.alloc(8)), // Lightware sending traffic
  arp(LAPTOP, '169.254.10.10', '169.254.1.1'), // this PC itself: ignored
];
const file = Buffer.concat([shb(), idb(), ...frames.map(epb)]);

const devices = summarizeDevices(decodeCapture(file, { ignoreMacs: [LAPTOP] }));
const by = Object.fromEntries(devices.map((d) => [d.mac, d]));
assert.ok(!by[LAPTOP], "this PC's own MAC is left out");
assert.deepStrictEqual(by['00:10:7F:8A:12:34'].ips, ['192.168.1.239']);
assert.deepStrictEqual(by['00:10:7F:8A:12:34'].gatewayHints, ['192.168.1.1']);
assert.strictEqual(by['00:10:7F:8A:12:34'].packets, 2);
assert.strictEqual(by['00:05:A6:11:22:33'].probing, '192.168.254.254');
assert.deepStrictEqual([by['00:60:74:AB:CD:EF'].dhcp, by['00:60:74:AB:CD:EF'].hostnames[0], by['00:60:74:AB:CD:EF'].vendorClass, by['00:60:74:AB:CD:EF'].ips.length], [true, 'QSYS-Core110f', 'QSC', 0]);
assert.deepStrictEqual([by['C4:42:68:01:02:03'].hostnames[0], by['C4:42:68:01:02:03'].ips[0]], ['CP4-BOARDROOM', '10.10.0.50']);
assert.deepStrictEqual(by['A8:D2:36:00:00:09'].ips, ['172.16.5.20']);
assert.ok(devices[0].ips.length > 0, 'devices with an IP are listed first');
console.log('capture decoding ok');

// ---- partial MAC ----
assert.deepStrictEqual(parseMacQuery('00:10:7f'), { prefix: '00107F', valid: true });
assert.deepStrictEqual(parseMacQuery(' 00-10-7F-8A '), { prefix: '00107F8A', valid: true });
assert.strictEqual(parseMacQuery('00:10:7G').valid, false);
assert.strictEqual(parseMacQuery('00:11:22:33:44:55:66').valid, false);
assert.ok(matchesPrefix('00:10:7F:8A:12:34', '00107F') && !matchesPrefix('00:05:A6:11:22:33', '00107F'));
assert.ok(matchesPrefix('00:10:7F:8A:12:34', '00107F8A12'));
const crestronOnly = devices.filter((d) => matchesPrefix(d.mac, parseMacQuery('00:10:7F').prefix));
assert.deepStrictEqual(crestronOnly.map((d) => d.mac), ['00:10:7F:8A:12:34']);
assert.strictEqual(vendorOf(OUI, '00:10:7F:8A:12:34'), 'CRESTRON ELECTRONICS, INC.');
assert.strictEqual(vendorOf(OUI, '00-05-A6-11-22-33'), 'Extron Electronics');
const crestronPrefixes = prefixesForBrand(OUI, 'crestron').map((p) => p.prefix);
assert.ok(crestronPrefixes.includes('00:10:7F') && crestronPrefixes.includes('C4:42:68'));
assert.deepStrictEqual(prefixesForBrand(OUI, 'x'), []);
console.log('partial MAC ok');

// ---- capture script ----
const sc = captureScript({ base: "C:\\Temp\\it's\\cap", seconds: 45, stopFile: 'C:\\T\\stop', doneFile: 'C:\\T\\done' });
assert.ok(/pktmon start --capture --comp nics --pkt-size 0 --file-name \$etl/.test(sc));
assert.ok(/pktmon etl2pcap \$etl --out \$out/.test(sc) && /pktmon pcapng \$etl/.test(sc), 'both converter spellings');
assert.ok(/-lt 45;/.test(sc) && /'C:\\Temp\\it''s\\cap.etl'/.test(sc), 'duration and quoted paths');

(async () => {
  // ---- mDNS answers from a device on another subnet ----
  const answer = (() => {
    const head = Buffer.alloc(12); head.writeUInt16BE(0x8400, 2); head.writeUInt16BE(1, 6);
    const name = Buffer.concat([Buffer.from([6]), Buffer.from('cp4-rm'), Buffer.from([5]), Buffer.from('local'), Buffer.from([0])]);
    const rr = Buffer.alloc(10); rr.writeUInt16BE(1, 0); rr.writeUInt16BE(1, 2); rr.writeUInt32BE(120, 4); rr.writeUInt16BE(4, 8);
    return Buffer.concat([head, name, rr, ipB('192.168.1.239')]);
  })();
  assert.deepStrictEqual(parseMdns(answer).a, [{ name: 'cp4-rm.local', ip: '192.168.1.239' }]);
  const port = 45000 + Math.floor(Math.random() * 1000);
  const listening = listenMdns({ seconds: 2, port, group: '224.0.0.251' });
  const sender = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  setTimeout(() => sender.send(answer, port, '127.0.0.1', () => sender.close()), 400);
  const heard = await listening;
  assert.ok(heard.some((h) => h.ip === '192.168.1.239' && h.names.includes('cp4-rm')), JSON.stringify(heard));
  console.log('mDNS ok');
  console.log('finder: all tests passed');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
