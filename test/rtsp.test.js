// RTSP preview: URL building, JPEG framing, and a real stream from a local ffmpeg RTSP server.
const assert = require('assert');
const { spawn, execFileSync } = require('child_process');
const {
  RtspManager, buildRtspUrl, safeUrl, explain, JpegSplitter,
} = require('../src/rtsp');

assert.strictEqual(buildRtspUrl({ ip: '192.168.1.64', port: 554, username: 'admin', password: 'p@ss:1', path: '/Streaming/Channels/101' }), 'rtsp://admin:p%40ss%3A1@192.168.1.64:554/Streaming/Channels/101');
assert.strictEqual(buildRtspUrl({ ip: '10.0.0.5', path: 'live' }), 'rtsp://10.0.0.5:554/live');
assert.strictEqual(buildRtspUrl({ url: 'rtsp://10.0.0.5/cam', username: 'u', password: 'p' }), 'rtsp://u:p@10.0.0.5/cam');
assert.throws(() => buildRtspUrl({ url: 'http://x' }), /rtsp:\/\//);
assert.throws(() => buildRtspUrl({ ip: 'bad host!' }), /IP/);
assert.strictEqual(safeUrl('rtsp://admin:secret@1.2.3.4:554/x'), 'rtsp://admin:***@1.2.3.4:554/x');
assert.match(explain('method DESCRIBE failed: 401 Unauthorized'), /user name or password/);
assert.match(explain('method DESCRIBE failed: 404 Not Found'), /stream at that path/);
assert.match(explain('Connection to tcp://1.2.3.4:554 failed: Connection refused'), /refused/);
assert.ok(!/secret/.test(explain('Something rtsp://a:secret@h/x went wrong')), 'no password in messages');

const frames = [];
const sp = new JpegSplitter((f) => frames.push(f.length));
const jpg = (n) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, 1), Buffer.from([0xff, 0xd9])]);
const stream = Buffer.concat([jpg(10), jpg(20), jpg(30)]);
sp.push(stream.subarray(0, 7)); sp.push(stream.subarray(7, 25)); sp.push(stream.subarray(25));
assert.deepStrictEqual(frames, [14, 24, 34], 'frames split correctly across chunk boundaries');
console.log('rtsp helpers ok');

(async () => {
  try { execFileSync('which', ['ffmpeg']); } catch (e) { console.log('rtsp live test skipped (no ffmpeg)'); process.exit(0); }
  const MTX = process.env.MEDIAMTX;
  if (!MTX) { console.log('rtsp live test skipped (set MEDIAMTX to an RTSP server binary)'); console.log('rtsp: all tests passed'); process.exit(0); }
  const port = 18554 + Math.floor(Math.random() * 500);
  const fs = require('fs'); const os = require('os'); const path = require('path');
  const cfgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mtx-'));
  const cfg = path.join(cfgDir, 'mediamtx.yml');
  fs.writeFileSync(cfg, `logLevel: error\nrtspAddress: 127.0.0.1:${port}\nrtmp: no\nhls: no\nwebrtc: no\nsrt: no\napi: no\nprotocols: [tcp]\npaths:\n  all_others:\n`);
  const server = spawn(MTX, [cfg], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1200));
  const pub = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-re', '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=15', '-t', '40',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-g', '15', '-f', 'rtsp', '-rtsp_transport', 'tcp', `rtsp://127.0.0.1:${port}/Streaming/Channels/101`], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 2000));

  const events = [];
  const got = [];
  const m = new RtspManager({ userData: '/tmp', send: (ch, p) => (ch === 'rtsp:frame' ? got.push(p) : events.push(p)), fetchImpl: () => { throw new Error('no'); } });
  const r = await m.start({ ip: '127.0.0.1', port, path: '/Streaming/Channels/101', username: 'admin', password: 'secret' });
  assert.ok(r.ok && !/secret/.test(r.url), 'started, password hidden');
  const t0 = Date.now();
  while (got.length < 10 && Date.now() - t0 < 15000) await new Promise((res) => setTimeout(res, 100));
  assert.ok(got.length >= 10, `frames arrived (${got.length})`);
  assert.ok(got.every((f) => f[0] === 0xff && f[1] === 0xd8 && f[f.length - 2] === 0xff && f[f.length - 1] === 0xd9), 'each frame is a whole JPEG');
  assert.ok(events.some((e) => e.state === 'playing'));
  m.stop();
  pub.kill(); server.kill();
  console.log(`rtsp live stream ok (${got.length} frames, first after ${events.find((e) => e.state === 'playing').firstFrameMs} ms)`);

  // nothing listening on that port -> clear message
  const ev2 = [];
  const m2 = new RtspManager({ userData: '/tmp', send: (ch, p) => ch === 'rtsp:status' && ev2.push(p), fetchImpl: () => { throw new Error('no'); } });
  await m2.start({ ip: '127.0.0.1', port: 9, path: '/x' });
  const t1 = Date.now();
  while (!ev2.some((e) => e.state === 'error') && Date.now() - t1 < 20000) await new Promise((res) => setTimeout(res, 100));
  const err = ev2.find((e) => e.state === 'error');
  assert.ok(err && /refused|did not answer/.test(err.message), JSON.stringify(ev2));
  console.log(`rtsp error ok: ${err.message}`);
  console.log('rtsp: all tests passed');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
