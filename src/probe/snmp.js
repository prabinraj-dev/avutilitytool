const dgram = require('dgram');

// Minimal SNMP v2c GET (read-only) — enough to read a device's system and hardware info.
// Most networked AV gear answers on UDP 161 with the "public" community.

function encLen(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const tlv = (tag, body) => Buffer.concat([Buffer.from([tag]), encLen(body.length), body]);
function encInt(n) {
  const bytes = [];
  let v = n;
  do { bytes.unshift(v & 0xff); v >>= 8; } while (v > 0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
}
function encOid(oid) {
  const parts = oid.split('.').map(Number);
  const out = [40 * parts[0] + parts[1]];
  parts.slice(2).forEach((p) => {
    const stack = [p & 0x7f];
    let v = p >> 7;
    while (v > 0) { stack.unshift((v & 0x7f) | 0x80); v >>= 7; }
    out.push(...stack);
  });
  return tlv(0x06, Buffer.from(out));
}

function buildGet(oids, community = 'public', requestId = 1) {
  const varbinds = tlv(0x30, Buffer.concat(oids.map((o) => tlv(0x30, Buffer.concat([encOid(o), Buffer.from([0x05, 0x00])])))));
  const pdu = tlv(0xa0, Buffer.concat([encInt(requestId), encInt(0), encInt(0), varbinds]));
  return tlv(0x30, Buffer.concat([encInt(1), tlv(0x04, Buffer.from(community, 'latin1')), pdu]));
}

// Reads one TLV at offset; returns { tag, value (Buffer), next }.
function readTlv(buf, off) {
  const tag = buf[off];
  let len = buf[off + 1];
  let p = off + 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    len = 0;
    for (let i = 0; i < n; i += 1) len = (len << 8) | buf[p + i];
    p += n;
  }
  if (p + len > buf.length) throw new Error('truncated');
  return { tag, value: buf.subarray(p, p + len), next: p + len };
}
function decOid(b) {
  const parts = [Math.floor(b[0] / 40), b[0] % 40];
  let v = 0;
  for (let i = 1; i < b.length; i += 1) {
    v = (v << 7) | (b[i] & 0x7f);
    if (!(b[i] & 0x80)) { parts.push(v); v = 0; }
  }
  return parts.join('.');
}
function decInt(b) { let v = 0; for (const x of b) v = v * 256 + x; return v; }

// Returns { requestId, errorStatus, values: { oid: value } } — value is a string, a number,
// or { bytes } for binary octet strings (e.g. MAC addresses). Missing objects are left out.
function parseResponse(buf) {
  const msg = readTlv(buf, 0);
  let off = 0;
  const parts = [];
  while (off < msg.value.length) { const t = readTlv(msg.value, off); parts.push(t); off = t.next; }
  const pdu = parts[2];
  if (!pdu || pdu.tag !== 0xa2) throw new Error('not a response');
  const fields = [];
  off = 0;
  while (off < pdu.value.length) { const t = readTlv(pdu.value, off); fields.push(t); off = t.next; }
  const values = {};
  const list = fields[3];
  off = 0;
  while (list && off < list.value.length) {
    const vb = readTlv(list.value, off);
    off = vb.next;
    const name = readTlv(vb.value, 0);
    const val = readTlv(vb.value, name.next);
    const oid = decOid(name.value);
    if (val.tag === 0x04) {
      const printable = val.value.length && [...val.value].every((c) => c >= 0x20 && c < 0x7f || c === 0x0a || c === 0x0d || c === 0x09);
      values[oid] = printable ? val.value.toString('latin1').trim() : (val.value.length ? { bytes: [...val.value] } : '');
    } else if ([0x02, 0x41, 0x42, 0x43].includes(val.tag)) values[oid] = decInt(val.value);
    else if (val.tag === 0x06) values[oid] = decOid(val.value);
    // 0x80/0x81/0x82 = noSuchObject / noSuchInstance / endOfMibView: skip
  }
  return { requestId: decInt(fields[0].value), errorStatus: decInt(fields[1].value), values };
}

function snmpGet(ip, oids, { community = 'public', port = 161, timeoutMs = 1500 } = {}) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    const id = Math.floor(Math.random() * 0x7fffffff);
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); try { socket.close(); } catch (e) { /* closed */ } resolve(v); };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on('error', () => finish(null));
    socket.on('message', (msg) => {
      try {
        const r = parseResponse(msg);
        if (r.requestId === id) finish(r.errorStatus ? null : r.values);
      } catch (e) { /* not for us */ }
    });
    socket.send(buildGet(oids, community, id), port, ip, (err) => { if (err) finish(null); });
  });
}

const OID = {
  sysDescr: '1.3.6.1.2.1.1.1.0', sysObjectID: '1.3.6.1.2.1.1.2.0', sysUpTime: '1.3.6.1.2.1.1.3.0',
  sysContact: '1.3.6.1.2.1.1.4.0', sysName: '1.3.6.1.2.1.1.5.0', sysLocation: '1.3.6.1.2.1.1.6.0',
  entFirmware: '1.3.6.1.2.1.47.1.1.1.1.9.1', entSoftware: '1.3.6.1.2.1.47.1.1.1.1.10.1', entSerial: '1.3.6.1.2.1.47.1.1.1.1.11.1',
  entMfg: '1.3.6.1.2.1.47.1.1.1.1.12.1', entModel: '1.3.6.1.2.1.47.1.1.1.1.13.1', entHardware: '1.3.6.1.2.1.47.1.1.1.1.8.1',
  if1Mac: '1.3.6.1.2.1.2.2.1.6.1', if2Mac: '1.3.6.1.2.1.2.2.1.6.2',
};
// Enterprise numbers of common AV brands (from sysObjectID 1.3.6.1.4.1.<n>...).
const ENTERPRISE = {
  2: 'IBM', 9: 'Cisco', 11: 'HP', 1347: 'Kyocera', 1602: 'Canon', 3764: 'Crestron', 4462: 'AMX', 6427: 'Extron', 7586: 'QSC',
  11161: 'Christie', 12612: 'Biamp', 1248: 'Epson', 236: 'Samsung', 39165: 'Hikvision', 18334: 'Sony', 3842: 'Panasonic', 5765: 'BenQ',
  12740: 'Barco', 10727: 'Kramer', 40450: 'Lightware', 23138: 'NEC',
};
const macText = (v) => (v && v.bytes && v.bytes.length === 6 && v.bytes.some((b) => b) ? v.bytes.map((b) => b.toString(16).padStart(2, '0')).join(':').toUpperCase() : '');
function upTime(ticks) {
  if (typeof ticks !== 'number') return '';
  const s = Math.floor(ticks / 100); const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60);
  return `${d ? `${d} d ` : ''}${h} h ${m} min`;
}

// Reads system + hardware details. Returns null when the device doesn't answer SNMP.
async function readSnmp(ip, options = {}) {
  const sys = await snmpGet(ip, [OID.sysDescr, OID.sysObjectID, OID.sysUpTime, OID.sysContact, OID.sysName, OID.sysLocation], options);
  if (!sys) return null;
  const hw = (await snmpGet(ip, [OID.entModel, OID.entMfg, OID.entSerial, OID.entSoftware, OID.entFirmware, OID.entHardware, OID.if1Mac, OID.if2Mac], options)) || {};
  const str = (v) => (typeof v === 'string' ? v : '');
  const enterprise = /^1\.3\.6\.1\.4\.1\.(\d+)/.exec(str(sys[OID.sysObjectID]) || '');
  const out = {
    description: str(sys[OID.sysDescr]).slice(0, 300),
    name: str(sys[OID.sysName]),
    location: str(sys[OID.sysLocation]),
    contact: str(sys[OID.sysContact]),
    uptime: upTime(sys[OID.sysUpTime]),
    manufacturer: str(hw[OID.entMfg]) || (enterprise ? ENTERPRISE[enterprise[1]] || '' : ''),
    model: str(hw[OID.entModel]),
    serial: str(hw[OID.entSerial]),
    firmware: str(hw[OID.entSoftware]) || str(hw[OID.entFirmware]),
    hardware: str(hw[OID.entHardware]),
    mac: macText(hw[OID.if1Mac]) || macText(hw[OID.if2Mac]),
  };
  Object.keys(out).forEach((k) => { if (!out[k]) delete out[k]; });
  return out;
}

module.exports = { buildGet, parseResponse, snmpGet, readSnmp, OID };
